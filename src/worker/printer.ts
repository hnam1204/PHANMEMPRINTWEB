import { errorResponse, jsonResponse, readJsonObject, securityHeaders } from "./http";
import { cookieValue, hashToken, newOpaqueToken, sessionCookie } from "./security";
import { parseUserAgent } from "./ua";
import { authenticateDevice, isSupportedPrinter } from "./devices";
import { findJob, deleteJobFile, publicJob } from "./jobs";
import { transitionJob } from "./state";
import { PRINTER_LEASE_SECONDS, type Env, type JobRow } from "./types";
import { getFileStorage } from "./file-storage";

const SESSION_ID_PATTERN = /^[a-f0-9]{32,64}$/i;

export async function registerPrinter(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body || typeof body.session_id !== "string" || !SESSION_ID_PATTERN.test(body.session_id)) {
    return errorResponse("INVALID_REQUEST", "Phiên máy in không hợp lệ.", 400);
  }
  const device = await authenticateDevice(request, env, now);
  if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
  if (!device.printerPaired) return errorResponse("PRINTER_NOT_PAIRED", "Thiết bị này chưa được ghép nối với máy in.", 403);
  if (!isSupportedPrinter(device)) {
    return errorResponse("PRINTER_UNSUPPORTED_BROWSER", "Máy in cần Chrome hoặc Edge trên máy tính.", 403);
  }
  const info = parseUserAgent({ userAgent: request.headers.get("User-Agent"), platform: request.headers.get("Sec-CH-UA-Platform"), brands: request.headers.get("Sec-CH-UA"), mobile: request.headers.get("Sec-CH-UA-Mobile") });
  if (info.device_type !== "desktop" || !info.chromium || !["Chrome", "Edge"].includes(info.browser ?? "")) return errorResponse("PRINTER_UNSUPPORTED_BROWSER", "Máy in cần Chrome hoặc Edge trên máy tính.", 403);
  const token = newOpaqueToken();
  const tokenHash = await hashToken(token);
  const leaseExpiresAt = now + PRINTER_LEASE_SECONDS;
  const lock = await env.DB.prepare(
    `UPDATE printer_lock
     SET host_name = ?, token_hash = ?, lease_expires_at = ?,
         holder_device_id = ?, holder_host = ?, session_id = ?
     WHERE singleton = 1 AND (
       lease_expires_at IS NULL OR lease_expires_at <= ? OR
       (holder_device_id = ? AND session_id = ?)
     )
       AND EXISTS (
         SELECT 1 FROM devices
         WHERE id = ? AND printer_paired = 1 AND device_type = 'desktop' AND browser IN ('Chrome', 'Edge')
       )
     RETURNING singleton`,
  ).bind(
    device.label,
    tokenHash,
    leaseExpiresAt,
    device.id,
    device.label,
    body.session_id,
    now,
    device.id,
    body.session_id,
    device.id,
  ).first<{ singleton: number }>();
  if (!lock) {
    const current = await env.DB.prepare(
      "SELECT holder_host FROM printer_lock WHERE singleton = 1 AND lease_expires_at > ? LIMIT 1",
    ).bind(now).first<{ holder_host: string | null }>();
    if (current) {
      return new Response(JSON.stringify({ error: {
        code: "PRINTER_BUSY",
        message: "Đã có máy in khác đang hoạt động.",
        holderHost: current.holder_host ?? "",
      } }), { status: 409, headers: { ...securityHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    return errorResponse("PRINTER_NOT_PAIRED", "Thiết bị này không còn quyền nhận lệnh in.", 403);
  }

  const response = jsonResponse({ label: device.label, leaseExpiresAt }, 201);
  response.headers.append("Set-Cookie", sessionCookie("printer_session", token, request, PRINTER_LEASE_SECONDS));
  return response;
}

interface PrinterAuth {
  tokenHash: string;
  holderHost: string;
  leaseExpiresAt: number;
}

async function authenticatePrinterLock(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<PrinterAuth | null> {
  const device = await authenticateDevice(request, env, now);
  const sessionId = request.headers.get("X-Printer-Session") ?? new URL(request.url).searchParams.get("session_id");
  const token = cookieValue(request, "printer_session");
  if (!token || !device || !device.printerPaired || !sessionId || !SESSION_ID_PATTERN.test(sessionId)) return null;
  const tokenHash = await hashToken(token);
  const lock = await env.DB.prepare(
    `SELECT printer_lock.holder_host, printer_lock.lease_expires_at FROM printer_lock
     JOIN devices ON devices.id = printer_lock.holder_device_id
     WHERE printer_lock.singleton = 1 AND printer_lock.token_hash = ? AND printer_lock.lease_expires_at > ?
       AND devices.printer_paired = 1 AND devices.device_type = 'desktop'
       AND devices.browser IN ('Chrome', 'Edge') AND devices.id = ? AND printer_lock.session_id = ? LIMIT 1`,
  ).bind(tokenHash, now, device.id, sessionId).first<{ holder_host: string | null; lease_expires_at: number | null }>();
  if (!lock) return null;
  return {
    tokenHash,
    holderHost: lock.holder_host ?? "",
    leaseExpiresAt: lock.lease_expires_at ?? 0,
  };
}

export async function authenticatePrinter(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<string | null> {
  return (await authenticatePrinterLock(request, env, now))?.tokenHash ?? null;
}

export async function heartbeatPrinter(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const token = cookieValue(request, "printer_session");
  const tokenHash = await authenticatePrinter(request, env, now);
  if (!token || !tokenHash) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  const leaseExpiresAt = now + PRINTER_LEASE_SECONDS;
  const lock = await env.DB.prepare(
    `UPDATE printer_lock SET lease_expires_at = ? WHERE singleton = 1 AND token_hash = ? AND lease_expires_at > ?
       AND EXISTS (
         SELECT 1 FROM devices WHERE devices.id = printer_lock.holder_device_id
           AND devices.printer_paired = 1 AND devices.device_type = 'desktop'
           AND devices.browser IN ('Chrome', 'Edge')
       ) RETURNING singleton`,
  ).bind(leaseExpiresAt, tokenHash, now).first<{ singleton: number }>();
  if (!lock) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  await env.DB.prepare(
    "UPDATE print_jobs SET lease_expires_at = ? WHERE status IN ('CLAIMED', 'PRINTING') AND lease_expires_at > ? AND EXISTS (SELECT 1 FROM printer_lock WHERE singleton = 1 AND token_hash = ? AND lease_expires_at = ?)",
  ).bind(leaseExpiresAt, now, tokenHash, leaseExpiresAt).run();
  const response = jsonResponse({ leaseExpiresAt });
  response.headers.append("Set-Cookie", sessionCookie("printer_session", token, request, PRINTER_LEASE_SECONDS));
  return response;
}

export async function claimNextJob(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const tokenHash = await authenticatePrinter(request, env, now);
  if (!tokenHash) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  const result = await transitionJob(env, { kind: "claim", now, printerTokenHash: tokenHash });
  return jsonResponse({ job: result.kind === "ok" ? publicJob(result.job) : null });
}

export async function printerQueue(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const lock = await authenticatePrinterLock(request, env, now);
  if (!lock) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  const vietnamOffsetSeconds = 7 * 60 * 60;
  const dayStart = Math.floor((now + vietnamOffsetSeconds) / 86_400) * 86_400 - vietnamOffsetSeconds;
  const counts = await env.DB.prepare(
    `SELECT
      SUM(CASE WHEN status = 'QUEUED' THEN 1 ELSE 0 END) AS queued,
      SUM(CASE WHEN status IN ('FAILED', 'UNCERTAIN') THEN 1 ELSE 0 END) AS attention,
      SUM(CASE WHEN status = 'COMPLETED' AND completed_at >= ? THEN 1 ELSE 0 END) AS "completedToday"
     FROM print_jobs WHERE expires_at > ? OR status IN ('COMPLETED', 'CANCELLED', 'EXPIRED')`,
  ).bind(dayStart, now).first<{ queued: number | null; attention: number | null; completedToday: number | null }>();
  const rows = await env.DB.prepare(
    "SELECT * FROM print_jobs ORDER BY created_at DESC LIMIT 50",
  ).all<JobRow>();
  return jsonResponse({
    hostName: lock.holderHost,
    leaseExpiresAt: lock.leaseExpiresAt,
    queued: counts?.queued ?? 0,
    attention: counts?.attention ?? 0,
    completedToday: counts?.completedToday ?? 0,
    jobs: rows.results.map(publicJob),
  });
}

const allowedPrinterStatuses = new Set(["PRINTING", "COMPLETED", "FAILED", "UNCERTAIN"]);

export async function updatePrinterJobStatus(
  request: Request,
  env: Env,
  id: string,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const tokenHash = await authenticatePrinter(request, env, now);
  if (!tokenHash) {
    return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  }
  const body = await readJsonObject(request);
  if (!body || typeof body.status !== "string" || !allowedPrinterStatuses.has(body.status)) {
    return errorResponse("INVALID_REQUEST", "Trạng thái lệnh in không hợp lệ.", 400);
  }
  const job = await findJob(env, id);
  if (!job) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  const result = await transitionJob(env, {
    kind: "move",
    jobId: id,
    to: body.status as JobRow["status"],
    now,
    printerTokenHash: tokenHash,
  });
  if (result.kind === "expired") return errorResponse("JOB_EXPIRED", "Lệnh in đã hết hạn.", 410);
  if (result.kind === "not_found") return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  if (result.kind !== "ok") return errorResponse("JOB_CONFLICT", "Không thể đổi trạng thái lệnh in.", 409);
  if (result.job.status === "COMPLETED" || result.job.status === "CANCELLED") {
    await deleteJobFile(env, result.job, now).catch(() => {
      console.error(JSON.stringify({ level: "error", code: "JOB_FILE_DELETE_DEFERRED" }));
    });
  }
  return jsonResponse({ job: publicJob(result.job) });
}

export async function printerJobFile(
  request: Request,
  env: Env,
  id: string,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  if (!(await authenticatePrinter(request, env, now))) {
    return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  }
  const job = await findJob(env, id);
  if (!job) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  if (job.expires_at <= now) {
    if (job.status !== "COMPLETED" && job.status !== "CANCELLED" && job.status !== "EXPIRED") {
      await transitionJob(env, { kind: "move", jobId: id, to: "EXPIRED", now });
    }
    await deleteJobFile(env, job, now).catch(() => undefined);
    return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 20 phút.", 410);
  }
  if (job.status !== "CLAIMED" && job.status !== "PRINTING") {
    return errorResponse("JOB_CONFLICT", "Lệnh chưa được máy in nhận.", 409);
  }
  let file: ReadableStream<Uint8Array> | null;
  try {
    file = await getFileStorage(env).get(job.file_key);
  } catch {
    return errorResponse("STORAGE_UNAVAILABLE", "Không thể đọc tệp tạm thời.", 503);
  }
  if (!file) return errorResponse("FILE_GONE", "Tệp tạm thời không còn tồn tại.", 410);

  const headers = new Headers({
    ...securityHeaders,
    "Content-Type": job.content_type,
    "Content-Length": String(job.size_bytes),
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(job.file_name)}`,
    "Cache-Control": "no-store, private, max-age=0",
    "X-Frame-Options": "SAMEORIGIN",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  return new Response(file, { headers });
}
