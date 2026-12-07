import { useEffect, useRef, useState } from "react";
import type { ConnectedSenderInfo, HostPrinterOption } from "./types";

export interface HubSocketEvent {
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

export function useHubSocket(
  wsPath: string | null,
  onEvent: (event: HubSocketEvent) => void,
): boolean {
  const [connected, setConnected] = useState(false);
  const eventHandlerRef = useRef(onEvent);
  eventHandlerRef.current = onEvent;

  useEffect(() => {
    if (!wsPath || typeof WebSocket === "undefined") {
      setConnected(false);
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;

    const clearTimers = () => {
      if (reconnectTimer !== null) { window.clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (pingTimer !== null) { window.clearInterval(pingTimer); pingTimer = null; }
    };

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}${wsPath}`);
      socket = ws;

      ws.onopen = () => {
        if (disposed) { ws.close(); return; }
        attempt = 0;
        setConnected(true);
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send("ping");
        }, 25_000);
      };

      ws.onmessage = (message) => {
        if (typeof message.data !== "string" || message.data === "pong") return;
        try {
          const parsed = JSON.parse(message.data) as HubSocketEvent;
          if (parsed && typeof parsed.type === "string") {
            eventHandlerRef.current(parsed);
          }
        } catch {
          // Ignore malformed frame.
        }
      };

      ws.onclose = () => {
        setConnected(false);
        clearTimers();
        if (disposed) return;
        const delay = Math.min(5000, 500 * Math.pow(2, attempt));
        attempt += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();
    return () => {
      disposed = true;
      clearTimers();
      setConnected(false);
      socket?.close();
    };
  }, [wsPath]);

  return connected;
}
