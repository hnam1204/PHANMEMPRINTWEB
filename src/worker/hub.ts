import { DurableObject } from "cloudflare:workers";
import type { Env } from "./types";

export interface HubEvent {
  type: "job:queued" | "job:updated" | "host:status";
  jobId?: string;
  status?: string;
  active?: boolean;
  hostName?: string;
}

interface HubNotifyPayload {
  target: "printer" | "device" | "senders" | "all";
  deviceId?: string;
  event: HubEvent;
}

export class PrintHub extends DurableObject {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const role = url.searchParams.get("role") === "printer" ? "printer" : "sender";
      const deviceId = url.searchParams.get("deviceId") ?? "";
      const tags = [`role:${role}`];
      if (deviceId) tags.push(`device:${deviceId}`);

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server, tags);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === "POST" && url.pathname === "/notify") {
      const payload = (await request.json()) as HubNotifyPayload;
      const serialized = JSON.stringify(payload.event);
      let sockets: WebSocket[];
      if (payload.target === "printer") {
        sockets = this.ctx.getWebSockets("role:printer");
      } else if (payload.target === "senders") {
        sockets = this.ctx.getWebSockets("role:sender");
      } else if (payload.target === "device" && payload.deviceId) {
        sockets = this.ctx.getWebSockets(`device:${payload.deviceId}`);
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
      return new Response("ok");
    }

    return new Response("Not found", { status: 404 });
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      try { ws.send("pong"); } catch { /* Ignore closed socket. */ }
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
