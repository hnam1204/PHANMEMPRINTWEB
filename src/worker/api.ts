import { errorResponse, jsonResponse, readJsonObject } from "./http";
import { authenticateSender, createSenderSession, updateSenderHostName } from "./sessions";
import {
  activatePrinter,
  authenticatePrinter,
  claimNextJob,
  heartbeatPrinter,
  printerJobFile,
  printerQueue,
  updatePrinterJobStatus,
  updatePrinterHostName,
} from "./printer";
import { cancelSenderJob, createJob, getSenderJob, listSenderJobs } from "./jobs";
import type { Env } from "./types";

export async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) {
      return errorResponse("INVALID_ORIGIN", "Nguồn yêu cầu không hợp lệ.", 403);
    }
  }
  if (url.pathname === "/api/health" && request.method === "GET") {
    return jsonResponse({ status: "ok" });
  }
  if (url.pathname === "/api/sessions" && request.method === "POST") {
    return createSenderSession(request, env);
  }
  if (url.pathname === "/api/printer/activate" && request.method === "POST") {
    return activatePrinter(request, env);
  }
  if (url.pathname === "/api/printer/heartbeat" && request.method === "POST") {
    return heartbeatPrinter(request, env);
  }
  if (url.pathname === "/api/settings/host" && request.method === "POST") {
    const body = await readJsonObject(request);
    if (!body) return errorResponse("INVALID_REQUEST", "Thông tin cài đặt không hợp lệ.", 400);
    const sender = await authenticateSender(request, env);
    if (sender) return updateSenderHostName(env, sender, body.hostName);
    return updatePrinterHostName(request, env, body.hostName);
  }
  if (url.pathname === "/api/printer/claim" && request.method === "POST") {
    return claimNextJob(request, env);
  }
  if (url.pathname === "/api/printer/queue" && request.method === "GET") {
    return printerQueue(request, env);
  }
  if (url.pathname === "/api/jobs" && request.method === "POST") {
    const sender = await authenticateSender(request, env);
    if (!sender) return errorResponse("UNAUTHORIZED", "Phiên gửi đã hết hạn.", 401);
    return createJob(request, env, sender);
  }
  if (url.pathname === "/api/jobs" && request.method === "GET") {
    const sender = await authenticateSender(request, env);
    if (!sender) return errorResponse("UNAUTHORIZED", "Phiên gửi đã hết hạn.", 401);
    return listSenderJobs(env, sender);
  }

  let match = /^\/api\/jobs\/([^/]+)(?:\/(cancel))?$/.exec(url.pathname);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const sender = await authenticateSender(request, env);
    if (!sender) return errorResponse("UNAUTHORIZED", "Phiên gửi đã hết hạn.", 401);
    if (request.method === "POST" && match[2] === "cancel") return cancelSenderJob(env, sender, id);
    if (request.method === "GET" && !match[2]) return getSenderJob(env, sender, id);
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
