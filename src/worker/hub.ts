import { DurableObject } from "cloudflare:workers";
import { getFileStorage } from "./file-storage";
import { updateRotatingHostCode } from "./pair-codes";
import { connectPostgres } from "./postgres";
import { HOST_IDLE_ROTATE_SECONDS, MAX_CONNECTED_SENDERS, type ConnectedSenderInfo, type Env, type HostPrinterOption, type PrinterHostRow } from "./types";

export interface HubEvent {
  type: "job:queued" | "job:updated" | "job:purged" | "host:status" | "host:code-rotated" | "host:printers" | "senders:count";
  jobId?: string;
  status?: string;
  active?: boolean;
  hostName?: string;
  code?: string;
  idleRotateAt?: number | null;
  reason?: string;
  count?: number;
  senders?: ConnectedSenderInfo[];
  printers?: HostPrinterOption[];
}

export interface PurgeTask {
  jobId: string;
  expiresAt: number;
  fileKey: string;
  senderSessionId: string;
  hostId: string;
}

export interface IdleWatchTask {
  hostId: string;
  expectedCode: string;
  rotateAt: number;
}

interface IdleHostState {
  hostId: string;
  expectedCode: string;
}

interface HubNotifyPayload {
  target: "printer" | "device" | "senders" | "all";
  deviceId?: string;
  event: HubEvent;
  schedulePurge?: PurgeTask;
  idleWatch?: IdleWatchTask;
  clearIdleWatch?: boolean;
  disconnectSenders?: boolean;
  setPrinters?: HostPrinterOption[];
}

const IDLE_HOST_KEY = "idle:host";
const IDLE_ROTATE_KEY = "idle:rotate";
const HOST_PRINTERS_KEY = "host:printers";

export class PrintHub extends DurableObject<Env> {
  private collectConnectedSenders(exclude?: WebSocket): { count: number; senders: ConnectedSenderInfo[] } {
    const byDevice = new Map<string, ConnectedSenderInfo>();
    let anonymousSockets = 0;
    for (const socket of this.ctx.getWebSockets("role:sender")) {
      if (socket === exclude) continue;
      const tags = this.ctx.getTags(socket);
      const deviceTag = tags.find((tag) => tag.startsWith("device:"));
      if (!deviceTag) {
        anonymousSockets += 1;
        continue;
      }
      const id = deviceTag.slice("device:".length);
      let attached: Partial<ConnectedSenderInfo> | null = null;
      try {
        attached = socket.deserializeAttachment() as Partial<ConnectedSenderInfo> | null;
      } catch {
        attached = null;
      }
      const existing = byDevice.get(id);
      const info: ConnectedSenderInfo = {
        id,
        label: typeof attached?.label === "string" && attached.label ? attached.label : existing?.label ?? id,
        os: typeof attached?.os === "string" ? attached.os : existing?.os ?? null,
        browser: typeof attached?.browser === "string" ? attached.browser : existing?.browser ?? null,
        deviceType: attached?.deviceType ?? existing?.deviceType ?? "unknown",
        connectedAt: typeof attached?.connectedAt === "number" ? attached.connectedAt : existing?.connectedAt ?? Math.floor(Date.now() / 1000),
      };
      byDevice.set(id, info);
    }
    const senders = [...byDevice.values()].sort((a, b) => a.connectedAt - b.connectedAt);
    return { count: byDevice.size + anonymousSockets, senders };
  }

  private countSenderDevices(exclude?: WebSocket): number {
    return this.collectConnectedSenders(exclude).count;
  }

  private async openAlarmDatabase(): Promise<{
    db?: D1Database;
    pgDb?: Awaited<ReturnType<typeof connectPostgres>>;
  }> {
    if (this.env.ENVIRONMENT === "development" && this.env.D1_TEST_MODE === "true") {
      return { db: this.env.DB };
    }
    const connectionString = this.env.ENVIRONMENT === "development"
      ? this.env.DATABASE_URL ?? this.env.HYPERDRIVE?.connectionString
      : this.env.HYPERDRIVE?.connectionString;
    if (!connectionString) return {};
    const pgDb = await connectPostgres(connectionString).catch(() => undefined);
    return { db: pgDb, pgDb };
  }

  private async scheduleNextAlarm(): Promise<void> {
    const [purgeEntries, idleRotate] = await Promise.all([
      this.ctx.storage.list<PurgeTask>({ prefix: "purge:" }),
      this.ctx.storage.get<IdleWatchTask>(IDLE_ROTATE_KEY),
    ]);
    let nextAt: number | null = null;
    for (const [, task] of purgeEntries) {
      if (nextAt === null || task.expiresAt < nextAt) nextAt = task.expiresAt;
    }
    if (idleRotate && (nextAt === null || idleRotate.rotateAt < nextAt)) {
      nextAt = idleRotate.rotateAt;
    }
    if (nextAt !== null) {
      await this.ctx.storage.setAlarm(nextAt * 1000);
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  private async getIdleRotateAt(): Promise<number | null> {
    if (this.countSenderDevices() > 0) return null;
    const task = await this.ctx.storage.get<IdleWatchTask>(IDLE_ROTATE_KEY);
    return task?.rotateAt ?? null;
  }

  private async pushSenderCount(exclude?: WebSocket, overrideIdleRotateAt?: number | null): Promise<void> {
    const { count, senders } = this.collectConnectedSenders(exclude);
    const idleRotateAt = overrideIdleRotateAt !== undefined
      ? overrideIdleRotateAt
      : count > 0
        ? null
        : (await this.ctx.storage.get<IdleWatchTask>(IDLE_ROTATE_KEY))?.rotateAt ?? null;
    this.broadcast("printer", undefined, {
      type: "senders:count",
      count,
      senders,
      idleRotateAt,
    });
  }

  private async handleSenderDisconnect(ws: WebSocket): Promise<void> {
    const remaining = this.countSenderDevices(ws);
    let idleRotateAt: number | null = null;
    if (remaining === 0) {
      const host = await this.ctx.storage.get<IdleHostState>(IDLE_HOST_KEY);
      if (host) {
        const rotateAt = Math.floor(Date.now() / 1000) + HOST_IDLE_ROTATE_SECONDS;
        await this.ctx.storage.put<IdleWatchTask>(IDLE_ROTATE_KEY, {
          hostId: host.hostId,
          expectedCode: host.expectedCode,
          rotateAt,
        });
        idleRotateAt = rotateAt;
        await this.scheduleNextAlarm();
      }
    }
    await this.pushSenderCount(ws, idleRotateAt);
  }

  private broadcast(target: HubNotifyPayload["target"], deviceId: string | undefined, event: HubEvent): void {
    const serialized = JSON.stringify(event);
    let sockets: WebSocket[];
    if (target === "printer") {
      sockets = this.ctx.getWebSockets("role:printer");
    } else if (target === "senders") {
      sockets = this.ctx.getWebSockets("role:sender");
    } else if (target === "device" && deviceId) {
      sockets = this.ctx.getWebSockets(`device:${deviceId}`);
    } else {
      sockets = this.ctx.getWebSockets();
    }
    for (const socket of sockets) {
      try {
        socket.send(serialized);
      } catch {
        try { socket.close(1011, "Send failed"); } catch { /* Ignore closed socket. */ }
      }
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const role = url.searchParams.get("role") === "printer" ? "printer" : "sender";
      const deviceId = url.searchParams.get("deviceId") ?? "";
      if (role === "sender") {
        const alreadyConnected = deviceId ? this.ctx.getWebSockets(`device:${deviceId}`).length > 0 : false;
        if (!alreadyConnected && this.countSenderDevices() >= MAX_CONNECTED_SENDERS) {
          return new Response(JSON.stringify({
            error: {
              code: "SENDER_LIMIT_REACHED",
              message: `Quá tải máy con: chỉ cho phép tối đa ${MAX_CONNECTED_SENDERS} máy con kết nối cùng lúc.`,
            },
          }), { status: 429, headers: { "Content-Type": "application/json; charset=utf-8" } });
        }
      }
      const tags = [`role:${role}`];
      if (deviceId) tags.push(`device:${deviceId}`);

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      if (role === "sender" && deviceId) {
        const rawType = url.searchParams.get("deviceType");
        const deviceType = rawType === "desktop" || rawType === "mobile" || rawType === "tablet" ? rawType : "unknown";
        server.serializeAttachment({
          id: deviceId,
          label: url.searchParams.get("label") ?? deviceId,
          os: url.searchParams.get("os") || null,
          browser: url.searchParams.get("browser") || null,
          deviceType,
          connectedAt: Math.floor(Date.now() / 1000),
        } satisfies ConnectedSenderInfo);
      }
      this.ctx.acceptWebSocket(server, tags);
      if (role === "printer") {
        const hostId = url.searchParams.get("hostId") ?? "";
        const hostCode = url.searchParams.get("code") ?? "";
        if (hostId && hostCode) {
          await this.ctx.storage.put<IdleHostState>(IDLE_HOST_KEY, { hostId, expectedCode: hostCode });
          if (this.countSenderDevices() === 0) {
            const existing = await this.ctx.storage.get<IdleWatchTask>(IDLE_ROTATE_KEY);
            if (!existing || existing.hostId !== hostId || existing.expectedCode !== hostCode) {
              await this.ctx.storage.put<IdleWatchTask>(IDLE_ROTATE_KEY, {
                hostId,
                expectedCode: hostCode,
                rotateAt: Math.floor(Date.now() / 1000) + HOST_IDLE_ROTATE_SECONDS,
              });
              await this.scheduleNextAlarm();
            }
          }
        }
        try {
          const { count, senders } = this.collectConnectedSenders();
          const idleRotateAt = await this.getIdleRotateAt();
          const printers = (await this.ctx.storage.get<HostPrinterOption[]>(HOST_PRINTERS_KEY)) ?? [];
          server.send(JSON.stringify({ type: "senders:count", count, senders, idleRotateAt } satisfies HubEvent));
          server.send(JSON.stringify({ type: "host:printers", printers } satisfies HubEvent));
        } catch {
          // Ignore send failure on newly opened socket.
        }
      } else {
        await this.ctx.storage.delete(IDLE_ROTATE_KEY);
        await this.scheduleNextAlarm();
        await this.pushSenderCount(undefined, null);
        try {
          const printers = (await this.ctx.storage.get<HostPrinterOption[]>(HOST_PRINTERS_KEY)) ?? [];
          server.send(JSON.stringify({ type: "host:printers", printers } satisfies HubEvent));
        } catch {
          // Ignore send failure on newly opened socket.
        }
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === "GET" && url.pathname === "/senders-count") {
      const { count, senders } = this.collectConnectedSenders();
      const [idleRotateAt, printers] = await Promise.all([
        count > 0 ? Promise.resolve(null) : this.getIdleRotateAt(),
        this.ctx.storage.get<HostPrinterOption[]>(HOST_PRINTERS_KEY),
      ]);
      return new Response(JSON.stringify({ count, senders, idleRotateAt, printers: printers ?? [] }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    if (request.method === "POST" && url.pathname === "/notify") {
      const payload = (await request.json()) as HubNotifyPayload;
      if (payload.setPrinters !== undefined) {
        await this.ctx.storage.put<HostPrinterOption[]>(HOST_PRINTERS_KEY, payload.setPrinters);
      }
      this.broadcast(payload.target, payload.deviceId, payload.event);

      if (payload.disconnectSenders) {
        for (const socket of this.ctx.getWebSockets("role:sender")) {
          try { socket.close(1000, "Host code rotated"); } catch { /* Ignore closed socket. */ }
        }
        this.broadcast("printer", undefined, {
          type: "senders:count",
          count: 0,
          senders: [],
          idleRotateAt: payload.idleWatch?.rotateAt ?? null,
        });
      }

      if (payload.clearIdleWatch) {
        await this.ctx.storage.delete([IDLE_HOST_KEY, IDLE_ROTATE_KEY]);
      } else if (payload.idleWatch) {
        await this.ctx.storage.put<IdleHostState>(IDLE_HOST_KEY, {
          hostId: payload.idleWatch.hostId,
          expectedCode: payload.idleWatch.expectedCode,
        });
        if (payload.disconnectSenders || this.countSenderDevices() === 0) {
          await this.ctx.storage.put<IdleWatchTask>(IDLE_ROTATE_KEY, payload.idleWatch);
        } else {
          await this.ctx.storage.delete(IDLE_ROTATE_KEY);
        }
      } else if (payload.event.type === "job:queued" && this.countSenderDevices() === 0) {
        const existing = await this.ctx.storage.get<IdleWatchTask>(IDLE_ROTATE_KEY);
        if (existing) {
          await this.ctx.storage.put<IdleWatchTask>(IDLE_ROTATE_KEY, {
            ...existing,
            rotateAt: Math.floor(Date.now() / 1000) + HOST_IDLE_ROTATE_SECONDS,
          });
        }
      }

      if (payload.schedulePurge) {
        const task = payload.schedulePurge;
        await this.ctx.storage.put(`purge:${task.jobId}`, task);
      }
      if (payload.clearIdleWatch || payload.idleWatch || payload.schedulePurge || payload.event.type === "job:queued") {
        await this.scheduleNextAlarm();
      }
      return new Response("ok");
    }

    return new Response("Not found", { status: 404 });
  }

  async processIdleRotation(now = Math.floor(Date.now() / 1000)): Promise<string | null> {
    const task = await this.ctx.storage.get<IdleWatchTask>(IDLE_ROTATE_KEY);
    if (!task || task.rotateAt > now) return null;

    if (this.countSenderDevices() > 0) {
      await this.ctx.storage.delete(IDLE_ROTATE_KEY);
      return null;
    }

    const { db, pgDb } = await this.openAlarmDatabase();
    if (!db) return null;

    try {
      const host = await db.prepare(
        "SELECT id, code, lease_expires_at FROM printer_hosts WHERE id = ? LIMIT 1",
      ).bind(task.hostId).first<Pick<PrinterHostRow, "id" | "code" | "lease_expires_at">>();

      if (!host || host.lease_expires_at <= now) {
        await this.ctx.storage.delete([IDLE_HOST_KEY, IDLE_ROTATE_KEY]);
        return null;
      }

      if (host.code !== task.expectedCode) {
        const nextRotateAt = now + HOST_IDLE_ROTATE_SECONDS;
        await this.ctx.storage.put<IdleHostState>(IDLE_HOST_KEY, { hostId: host.id, expectedCode: host.code });
        await this.ctx.storage.put<IdleWatchTask>(IDLE_ROTATE_KEY, {
          hostId: host.id,
          expectedCode: host.code,
          rotateAt: nextRotateAt,
        });
        return null;
      }

      const activeJob = await db.prepare(
        "SELECT id FROM print_jobs WHERE host_id = ? AND status IN ('QUEUED', 'CLAIMED', 'PRINTING') AND expires_at > ? LIMIT 1",
      ).bind(host.id, now).first<{ id: string }>();

      if (activeJob) {
        const deferredAt = now + HOST_IDLE_ROTATE_SECONDS;
        await this.ctx.storage.put<IdleWatchTask>(IDLE_ROTATE_KEY, {
          hostId: host.id,
          expectedCode: host.code,
          rotateAt: deferredAt,
        });
        this.broadcast("printer", undefined, {
          type: "senders:count",
          count: 0,
          idleRotateAt: deferredAt,
        });
        return null;
      }

      const nextCode = await updateRotatingHostCode(db, host.id, { kind: "code", expectedCode: task.expectedCode });
      if (!nextCode) return null;

      const nextRotateAt = now + HOST_IDLE_ROTATE_SECONDS;
      await this.ctx.storage.put<IdleHostState>(IDLE_HOST_KEY, { hostId: host.id, expectedCode: nextCode });
      await this.ctx.storage.put<IdleWatchTask>(IDLE_ROTATE_KEY, {
        hostId: host.id,
        expectedCode: nextCode,
        rotateAt: nextRotateAt,
      });
      this.broadcast("printer", undefined, {
        type: "host:code-rotated",
        code: nextCode,
        idleRotateAt: nextRotateAt,
        reason: "idle",
      });
      return nextCode;
    } finally {
      if (pgDb) await pgDb.close().catch(() => undefined);
    }
  }

  override async alarm(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const entries = await this.ctx.storage.list<PurgeTask>({ prefix: "purge:" });

    const due: [string, PurgeTask][] = [];
    for (const [key, task] of entries) {
      if (task.expiresAt <= now) {
        due.push([key, task]);
      }
    }

    if (due.length > 0) {
      const { db, pgDb } = await this.openAlarmDatabase();
      const completedKeys: string[] = [];
      try {
        const storage = (() => {
          try { return getFileStorage(this.env); } catch { return null; }
        })();

        for (const [key, task] of due) {
          let storageCleaned = true;
          if (storage) {
            try {
              await storage.delete(task.fileKey);
            } catch {
              storageCleaned = false;
            }
          }
          if (!storageCleaned) {
            console.error(JSON.stringify({ level: "error", code: "HUB_PURGE_DEFERRED", jobId: task.jobId }));
            if (db) {
              await db.prepare(
                "UPDATE print_jobs SET status = 'EXPIRED', lease_expires_at = NULL WHERE id = ? AND status <> 'EXPIRED'",
              ).bind(task.jobId).run().catch(() => undefined);
            }
            await this.ctx.storage.put<PurgeTask>(key, { ...task, expiresAt: now + 60 });
            continue;
          }
          if (db) {
            await db.prepare("DELETE FROM print_jobs WHERE id = ?").bind(task.jobId).run().catch(() => undefined);
          }
          completedKeys.push(key);
          const event: HubEvent = { type: "job:purged", jobId: task.jobId };
          this.broadcast("printer", undefined, event);
          this.broadcast("device", task.senderSessionId, event);
        }
      } finally {
        if (pgDb) await pgDb.close().catch(() => undefined);
      }

      if (completedKeys.length > 0) {
        await this.ctx.storage.delete(completedKeys);
      }
    }

    await this.processIdleRotation(now);
    await this.scheduleNextAlarm();
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      try { ws.send("pong"); } catch { /* Ignore closed socket. */ }
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try { ws.close(code, reason); } catch { /* Ignore already closed socket. */ }
    if (this.ctx.getTags(ws).includes("role:sender")) {
      await this.handleSenderDisconnect(ws);
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try { ws.close(1011, "Socket error"); } catch { /* Ignore already closed socket. */ }
    if (this.ctx.getTags(ws).includes("role:sender")) {
      await this.handleSenderDisconnect(ws);
    }
  }
}

export function notifyHub(
  env: Env,
  hostId: string | null | undefined,
  payload: HubNotifyPayload,
  ctx?: ExecutionContext,
): void {
  if (!env.PRINT_HUB || !hostId) return;
  const run = async () => {
    try {
      const stub = env.PRINT_HUB!.get(env.PRINT_HUB!.idFromName(hostId));
      await stub.fetch("https://hub.internal/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      // Realtime push is best-effort; fallback polling guarantees consistency.
    }
  };
  if (ctx) {
    ctx.waitUntil(run());
  } else {
    void run();
  }
}
