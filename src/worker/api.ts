import { errorResponse, jsonResponse } from "./http";
import { requireAdmin } from "./access";
import { normalizePairCode } from "./pair-codes";
import {
  authenticatePrinter,
  authenticatePrinterHost,
  claimNextJob,
  getHubSenderState,
  heartbeatPrinter,
  printerJobFile,
  printerQueue,
  registerPrinter,
  releasePrinter,
  rotateHostCode,
  syncPrinter,
  updateHostPrinters,
  updatePrinterJobStatus,
} from "./printer";
import { cancelSenderJob, createJob, getSenderJob, getSenderJobFile, listSenderJobs } from "./jobs";
import { authenticateDevice, getCurrentDevice, initializeDevice, updateCurrentDeviceLabel } from "./devices";
import { getFileStorage } from "./file-storage";
import { handlePairingApi } from "./pairing";
import type { Env, PrinterHostRow } from "./types";

export async function handleApi(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/admin/")) {
    if (!env.ADMIN_AUTH) {
      const admin = await requireAdmin(request, env);
      if (admin instanceof Response) return admin;
    }
  }
  if (url.pathname === "/api/status" && request.method === "GET") {
    const now = Math.floor(Date.now() / 1000);
    const rawCode = url.searchParams.get("code");
    if (rawCode !== null) {
      const code = normalizePairCode(rawCode);
      if (!code) return jsonResponse({ active: false, printer_host: null, code: null, printers: [] });
      const host = await env.DB.prepare(
        "SELECT id, code, host_name, lease_expires_at FROM printer_hosts WHERE code = ? LIMIT 1",
      ).bind(code).first<Pick<PrinterHostRow, "id" | "code" | "host_name" | "lease_expires_at">>();
      if (!host) return jsonResponse({ active: false, printer_host: null, code: null, printers: [] });
      const hubState = await getHubSenderState(env, host.id);
      return jsonResponse({
        active: host.lease_expires_at > now,
        printer_host: host.host_name,
        code: host.code,
        printers: hubState.printers,
      });
    }
    const host = await env.DB.prepare(
      "SELECT host_name FROM printer_hosts WHERE lease_expires_at > ? ORDER BY lease_expires_at DESC LIMIT 1",
    ).bind(now).first<Pick<PrinterHostRow, "host_name">>();
    return jsonResponse({ active: Boolean(host), printer_host: host?.host_name ?? null });
  }
  if (url.pathname === "/api/device/init" && request.method === "POST") {
    return initializeDevice(request, env);
  }
  if (url.pathname === "/api/me" && request.method === "GET") {
    return getCurrentDevice(request, env);
  }
  if (url.pathname === "/api/me" && request.method === "PATCH") {
    return updateCurrentDeviceLabel(request, env);
  }
  const pairingResponse = await handlePairingApi(request, env);
  if (pairingResponse) return pairingResponse;
  if (url.pathname === "/api/ws" && request.method === "GET") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return errorResponse("INVALID_REQUEST", "Yêu cầu kết nối WebSocket.", 426);
    }
    if (!env.PRINT_HUB) return errorResponse("UNAVAILABLE", "WebSocket chưa sẵn sàng.", 503);
    const role = url.searchParams.get("role");
    if (role === "printer") {
      const auth = await authenticatePrinterHost(request, env);
      if (!auth) return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);
      const stub = env.PRINT_HUB.get(env.PRINT_HUB.idFromName(auth.hostId));
      return stub.fetch(
        new Request(
          `https://hub.internal/?role=printer&hostId=${encodeURIComponent(auth.hostId)}&code=${encodeURIComponent(auth.code)}`,
          { headers: request.headers, method: "GET" },
        ),
      );
    }
    const device = await authenticateDevice(request, env);
    if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
    const code = normalizePairCode(url.searchParams.get("code"));
    if (!code) return errorResponse("INVALID_HOST_CODE", "Mã máy chủ không hợp lệ.", 422);
    const host = await env.DB.prepare("SELECT id FROM printer_hosts WHERE code = ? LIMIT 1")
      .bind(code).first<{ id: string }>();
    if (!host) return errorResponse("HOST_NOT_FOUND", "Không tìm thấy máy chủ.", 404);
    const stub = env.PRINT_HUB.get(env.PRINT_HUB.idFromName(host.id));
    const hubParams = new URLSearchParams({
      role: "sender",
      deviceId: device.id,
      label: device.label,
      os: device.os ?? "",
      browser: device.browser ?? "",
      deviceType: device.deviceType,
    });
    return stub.fetch(new Request(`https://hub.internal/?${hubParams.toString()}`, { headers: request.headers, method: "GET" }));
  }
  if ((url.pathname === "/api/health" || url.pathname === "/api/ready") && request.method === "GET") {
    if (url.pathname === "/api/ready" || url.searchParams.get("ready") === "1") {
      try {
        await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
        getFileStorage(env);
        return jsonResponse({ status: "ready", db: "ok", storage: "ok" });
      } catch {
        return errorResponse("SERVICE_UNAVAILABLE", "Cơ sở dữ liệu hoặc kho lưu trữ chưa sẵn sàng.", 503);
      }
    }
    return jsonResponse({ status: "ok" });
  }
  if (url.pathname === "/api/printer/register" && request.method === "POST") {
    return registerPrinter(request, env, undefined, ctx);
  }
  if (url.pathname === "/api/printer/release" && request.method === "POST") {
    return releasePrinter(request, env, undefined, ctx);
  }
  if (url.pathname === "/api/printer/rotate-code" && request.method === "POST") {
    return rotateHostCode(request, env, undefined, ctx);
  }
  if (url.pathname === "/api/printer/printers" && request.method === "POST") {
    return updateHostPrinters(request, env);
  }
  if (url.pathname === "/api/printer/heartbeat" && request.method === "POST") {
    return heartbeatPrinter(request, env);
  }
  if (url.pathname === "/api/printer/claim" && request.method === "POST") {
    return claimNextJob(request, env, undefined, ctx);
  }
  if (url.pathname === "/api/printer/queue" && request.method === "GET") {
    return printerQueue(request, env, undefined, ctx);
  }
  if (url.pathname === "/api/printer/sync" && request.method === "POST") {
    return syncPrinter(request, env, undefined, ctx);
  }
  if (url.pathname === "/api/jobs" && request.method === "POST") {
    const device = await authenticateDevice(request, env);
    if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
    return createJob(request, env, device, undefined, ctx);
  }
  if (url.pathname === "/api/jobs" && request.method === "GET") {
    const device = await authenticateDevice(request, env);
    if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
    return listSenderJobs(env, device, undefined, ctx);
  }

  let match = /^\/api\/jobs\/([^/]+)(?:\/(cancel|file))?$/.exec(url.pathname);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const device = await authenticateDevice(request, env);
    if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
    if (request.method === "POST" && match[2] === "cancel") return cancelSenderJob(env, device, id, undefined, ctx);
    if (request.method === "GET" && match[2] === "file") {
      return getSenderJobFile(env, device, id, undefined, ctx, url.searchParams.get("download") === "1");
    }
    if (request.method === "GET" && !match[2]) return getSenderJob(env, device, id, undefined, ctx);
  }

  match = /^\/api\/printer\/jobs\/([^/]+)\/file$/.exec(url.pathname);
  if (match && request.method === "GET") {
    return printerJobFile(request, env, decodeURIComponent(match[1]), undefined, ctx);
  }
  match = /^\/api\/printer\/jobs\/([^/]+)\/status$/.exec(url.pathname);
  if (match && request.method === "POST") {
    return updatePrinterJobStatus(request, env, decodeURIComponent(match[1]), undefined, ctx);
  }

  if (request.method === "GET" && url.pathname === "/api/printer/session") {
    const tokenHash = await authenticatePrinter(request, env);
    if (!tokenHash) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
    return jsonResponse({ active: true });
  }
  return errorResponse("NOT_FOUND", "Không tìm thấy API.", 404);
}

export function validateApiRequest(request: Request): Response | null {
  const url = new URL(request.url);
  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    const origin = request.headers.get("Origin");
    if (!origin || origin !== url.origin) {
      return errorResponse("INVALID_ORIGIN", "Nguồn yêu cầu không hợp lệ.", 403);
    }
    if (request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      return errorResponse("INVALID_CONTENT_TYPE", "Định dạng dữ liệu gửi lên không hợp lệ.", 415);
    }
  }
  return null;
}
