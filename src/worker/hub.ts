import { DurableObject } from "cloudflare:workers";
import { getFileStorage } from "./file-storage";
import { connectPostgres } from "./postgres";
import { MAX_CONNECTED_SENDERS, type Env } from "./types";

export interface HubEvent {
  type: "job:queued" | "job:updated" | "job:purged" | "host:status" | "senders:count";
  jobId?: string;
  status?: string;
  active?: boolean;
  hostName?: string;
  count?: number;
}

export interface PurgeTask {
  jobId: string;
  expiresAt: number;
  fileKey: string;
  senderSessionId: string;
  hostId: string;
}

interface HubNotifyPayload {
  target: "printer" | "device" | "senders" | "all";
  deviceId?: string;
  event: HubEvent;
  schedulePurge?: PurgeTask;
  disconnectSenders?: boolean;
}

export class PrintHub extends DurableObject<Env> {
  private countSenderDevices(exclude?: WebSocket): number {
    const uniqueDevices = new Set<string>();
    let anonymousSockets = 0;
    for (const socket of this.ctx.getWebSockets("role:sender")) {
      if (socket === exclude) continue;
      const tags = this.ctx.getTags(socket);
      const deviceTag = tags.find((tag) => tag.startsWith("device:"));
      if (deviceTag) {
        uniqueDevices.add(deviceTag);
      } else {
        anonymousSockets += 1;
      }
    }
    return uniqueDevices.size + anonymousSockets;
  }

  private pushSenderCount(exclude?: WebSocket): void {
    this.broadcast("printer", undefined, {
      type: "senders:count",
      count: this.countSenderDevices(exclude),
    });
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
      this.ctx.acceptWebSocket(server, tags);
      if (role === "printer") {
        try {
          server.send(JSON.stringify({ type: "senders:count", count: this.countSenderDevices() } satisfies HubEvent));
        } catch {
          // Ignore send failure on newly opened socket.
        }
      } else {
        this.pushSenderCount();
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === "GET" && url.pathname === "/senders-count") {
      return new Response(JSON.stringify({ count: this.countSenderDevices() }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    if (request.method === "POST" && url.pathname === "/notify") {
      const payload = (await request.json()) as HubNotifyPayload;
      this.broadcast(payload.target, payload.deviceId, payload.event);

      if (payload.disconnectSenders) {
        for (const socket of this.ctx.getWebSockets("role:sender")) {
          try { socket.close(1000, "Host code rotated"); } catch { /* Ignore closed socket. */ }
        }
        this.broadcast("printer", undefined, { type: "senders:count", count: 0 });
      }

      if (payload.schedulePurge) {
        const task = payload.schedulePurge;
        await this.ctx.storage.put(`purge:${task.jobId}`, task);
        const alarmAt = task.expiresAt * 1000;
        const currentAlarm = await this.ctx.storage.getAlarm();
        if (!currentAlarm || alarmAt < currentAlarm) {
          await this.ctx.storage.setAlarm(alarmAt);
        }
      }
      return new Response("ok");
    }

    return new Response("Not found", { status: 404 });
  }

  override async alarm(): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const entries = await this.ctx.storage.list<PurgeTask>({ prefix: "purge:" });
    if (entries.size === 0) return;

    const due: [string, PurgeTask][] = [];
    let nextExpiresAt: number | null = null;
    for (const [key, task] of entries) {
      if (task.expiresAt <= now) {
        due.push([key, task]);
      } else if (nextExpiresAt === null || task.expiresAt < nextExpiresAt) {
        nextExpiresAt = task.expiresAt;
      }
    }

    if (due.length > 0) {
      let db: D1Database | undefined;
      let pgDb: Awaited<ReturnType<typeof connectPostgres>> | undefined;
      if (this.env.ENVIRONMENT === "development" && this.env.D1_TEST_MODE === "true") {
        db = this.env.DB;
      } else {
        const connectionString = this.env.ENVIRONMENT === "development"
          ? this.env.DATABASE_URL ?? this.env.HYPERDRIVE?.connectionString
          : this.env.HYPERDRIVE?.connectionString;
        if (connectionString) {
          pgDb = await connectPostgres(connectionString).catch(() => undefined);
          db = pgDb;
        }
      }

      try {
        const storage = (() => {
          try { return getFileStorage(this.env); } catch { return null; }
        })();

        for (const [, task] of due) {
          if (storage) {
            await storage.delete(task.fileKey).catch(() => undefined);
          }
          if (db) {
            await db.prepare("DELETE FROM print_jobs WHERE id = ?").bind(task.jobId).run().catch(() => undefined);
          }
          const event: HubEvent = { type: "job:purged", jobId: task.jobId };
          this.broadcast("printer", undefined, event);
          this.broadcast("device", task.senderSessionId, event);
        }
      } finally {
        if (pgDb) await pgDb.close().catch(() => undefined);
      }

      await this.ctx.storage.delete(due.map(([key]) => key));
    }

    if (nextExpiresAt !== null) {
      await this.ctx.storage.setAlarm(nextExpiresAt * 1000);
    }
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      try { ws.send("pong"); } catch { /* Ignore closed socket. */ }
    }
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try { ws.close(code, reason); } catch { /* Ignore already closed socket. */ }
    if (this.ctx.getTags(ws).includes("role:sender")) {
      this.pushSenderCount(ws);
    }
  }

  override webSocketError(ws: WebSocket): void {
    try { ws.close(1011, "Socket error"); } catch { /* Ignore already closed socket. */ }
    if (this.ctx.getTags(ws).includes("role:sender")) {
      this.pushSenderCount(ws);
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
