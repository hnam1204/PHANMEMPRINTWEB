import { errorResponse, jsonResponse } from "./http";
import { requireAdmin } from "./access";
import { normalizePairCode } from "./pair-codes";
import {
  authenticatePrinter,
  claimNextJob,
  heartbeatPrinter,
  printerJobFile,
  printerQueue,
  registerPrinter,
  rotateHostCode,
  updatePrinterJobStatus,
} from "./printer";
import { cancelSenderJob, createJob, getSenderJob, listSenderJobs } from "./jobs";
import { getCurrentDevice, initializeDevice } from "./devices";
import { authenticateDevice } from "./devices";
import { handlePairingApi } from "./pairing";
import type { Env, PrinterHostRow } from "./types";

export async function handleApi(request: Request, env: Env): Promise<Response> {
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
      if (!code) return jsonResponse({ active: false, printer_host: null, code: null });
      const host = await env.DB.prepare(
        "SELECT code, host_name, lease_expires_at FROM printer_hosts WHERE code = ? LIMIT 1",
      ).bind(code).first<Pick<PrinterHostRow, "code" | "host_name" | "lease_expires_at">>();
      if (!host) return jsonResponse({ active: false, printer_host: null, code: null });
      return jsonResponse({
        active: host.lease_expires_at > now,
        printer_host: host.host_name,
        code: host.code,
      });
    }
    const host = await env.DB.prepare(
      "SELECT code, host_name FROM printer_hosts WHERE lease_expires_at > ? ORDER BY lease_expires_at DESC LIMIT 1",
    ).bind(now).first<Pick<PrinterHostRow, "code" | "host_name">>();
    return jsonResponse({ active: Boolean(host), printer_host: host?.host_name ?? null, code: host?.code ?? null });
  }
  if (url.pathname === "/api/device/init" && request.method === "POST") {
    return initializeDevice(request, env);
  }
  if (url.pathname === "/api/me" && request.method === "GET") {
    return getCurrentDevice(request, env);
  }
  const pairingResponse = await handlePairingApi(request, env);
  if (pairingResponse) return pairingResponse;
  if (url.pathname === "/api/health" && request.method === "GET") {
    return jsonResponse({ status: "ok" });
  }
  if (url.pathname === "/api/printer/register" && request.method === "POST") {
    return registerPrinter(request, env);
  }
  if (url.pathname === "/api/printer/rotate-code" && request.method === "POST") {
    return rotateHostCode(request, env);
  }
  if (url.pathname === "/api/printer/heartbeat" && request.method === "POST") {
    return heartbeatPrinter(request, env);
  }
  if (url.pathname === "/api/printer/claim" && request.method === "POST") {
    return claimNextJob(request, env);
  }
  if (url.pathname === "/api/printer/queue" && request.method === "GET") {
    return printerQueue(request, env);
  }
  if (url.pathname === "/api/jobs" && request.method === "POST") {
    const device = await authenticateDevice(request, env);
    if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
    return createJob(request, env, device);
  }
  if (url.pathname === "/api/jobs" && request.method === "GET") {
    const device = await authenticateDevice(request, env);
    if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
    return listSenderJobs(env, device);
  }

  let match = /^\/api\/jobs\/([^/]+)(?:\/(cancel))?$/.exec(url.pathname);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const device = await authenticateDevice(request, env);
    if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
    if (request.method === "POST" && match[2] === "cancel") return cancelSenderJob(env, device, id);
    if (request.method === "GET" && !match[2]) return getSenderJob(env, device, id);
  }

  match = /^\/api\/printer\/jobs\/([^/]+)\/file$/.exec(url.pathname);
  if (match && request.method === "GET") {
    return printerJobFile(request, env, decodeURIComponent(match[1]));
  }
  match = /^\/api\/printer\/jobs\/([^/]+)\/status$/.exec(url.pathname);
  if (match && request.method === "POST") {
    return updatePrinterJobStatus(request, env, decodeURIComponent(match[1]));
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
      return errorResponse("INVALID_CONTENT_TYPE", "Yêu cầu phải dùng application/json.", 415);
    }
  }
  return null;
}
