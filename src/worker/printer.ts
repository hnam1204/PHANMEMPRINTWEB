import { errorResponse, jsonResponse, readJsonObject, securityHeaders } from "./http";
import { cookieValue, hashToken, newOpaqueToken, normalizeHostName, sessionCookie, verifySecret } from "./security";
import { findJob, deleteJobFile, publicJob } from "./jobs";
import { transitionJob } from "./state";
import { PRINTER_LEASE_SECONDS, type Env, type JobRow } from "./types";

export async function activatePrinter(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) return errorResponse("INVALID_REQUEST", "Thông tin máy in không hợp lệ.", 400);
  const hostName = normalizeHostName(body.hostName);
  if (!hostName) return errorResponse("INVALID_HOST", "Tên máy là bắt buộc.", 422);

  const code = typeof body.code === "string" && body.code.length <= 128 ? body.code : "";
  const address = request.headers.get("CF-Connecting-IP") ?? "local-development";
  const addressHash = await hashToken(address);
  const attempt = await env.DB.prepare(
    "SELECT blocked_until FROM printer_admin_attempts WHERE address_hash = ? LIMIT 1",
  ).bind(addressHash).first<{ blocked_until: number }>();
  if (attempt && attempt.blocked_until > now) {
    return errorResponse("RATE_LIMITED", "Đã vượt số lần thử mã quản trị. Hãy thử lại sau.", 429);
  }
  if (!env.PRINTER_ADMIN_CODE || !(await verifySecret(code, env.PRINTER_ADMIN_CODE))) {
    const rateLimit = await env.DB.prepare(
      `INSERT INTO printer_admin_attempts (address_hash, failure_count, window_started_at, blocked_until)
       VALUES (?, 1, ?, 0)
       ON CONFLICT(address_hash) DO UPDATE SET
         failure_count = CASE WHEN window_started_at <= ? THEN 1 ELSE failure_count + 1 END,
         window_started_at = CASE WHEN window_started_at <= ? THEN ? ELSE window_started_at END,
         blocked_until = CASE WHEN (CASE WHEN window_started_at <= ? THEN 1 ELSE failure_count + 1 END) >= 5 THEN ? ELSE 0 END
       RETURNING blocked_until`,
    ).bind(addressHash, now, now - 900, now - 900, now, now - 900, now + 900)
      .first<{ blocked_until: number }>();
    if (rateLimit?.blocked_until && rateLimit.blocked_until > now) {
      return errorResponse("RATE_LIMITED", "Đã vượt số lần thử mã quản trị. Hãy thử lại sau.", 429);
    }
    return errorResponse("INVALID_ADMIN_CODE", "Mã xác nhận quản trị không hợp lệ.", 403);
  }
  await env.DB.prepare("DELETE FROM printer_admin_attempts WHERE address_hash = ?").bind(addressHash).run();

  const token = newOpaqueToken();
  const tokenHash = await hashToken(token);
  const leaseExpiresAt = now + PRINTER_LEASE_SECONDS;
  const lock = await env.DB.prepare(
    "UPDATE printer_lock SET host_name = ?, token_hash = ?, lease_expires_at = ? WHERE singleton = 1 AND (lease_expires_at IS NULL OR lease_expires_at <= ?) RETURNING singleton",
  ).bind(hostName, tokenHash, leaseExpiresAt, now).first<{ singleton: number }>();
  if (!lock) return errorResponse("PRINTER_BUSY", "Đã có máy in khác đang hoạt động.", 409);

  const response = jsonResponse({ hostName, leaseExpiresAt }, 201);
  response.headers.append("Set-Cookie", sessionCookie("printer_session", token, request, PRINTER_LEASE_SECONDS));
  return response;
}

export async function authenticatePrinter(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<string | null> {
  const token = cookieValue(request, "printer_session");
  if (!token) return null;
  const tokenHash = await hashToken(token);
  const lock = await env.DB.prepare(
    "SELECT singleton FROM printer_lock WHERE singleton = 1 AND token_hash = ? AND lease_expires_at > ? LIMIT 1",
  ).bind(tokenHash, now).first<{ singleton: number }>();
  return lock ? tokenHash : null;
}

export async function heartbeatPrinter(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const token = cookieValue(request, "printer_session");
  if (!token) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  const tokenHash = await hashToken(token);
  const leaseExpiresAt = now + PRINTER_LEASE_SECONDS;
  const lock = await env.DB.prepare(
    "UPDATE printer_lock SET lease_expires_at = ? WHERE singleton = 1 AND token_hash = ? AND lease_expires_at > ? RETURNING singleton",
  ).bind(leaseExpiresAt, tokenHash, now).first<{ singleton: number }>();
  if (!lock) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  await env.DB.prepare(
    "UPDATE print_jobs SET lease_expires_at = ? WHERE status IN ('CLAIMED', 'PRINTING') AND lease_expires_at > ? AND EXISTS (SELECT 1 FROM printer_lock WHERE singleton = 1 AND token_hash = ? AND lease_expires_at = ?)",
  ).bind(leaseExpiresAt, now, tokenHash, leaseExpiresAt).run();
  const response = jsonResponse({ leaseExpiresAt });
  response.headers.append("Set-Cookie", sessionCookie("printer_session", token, request, PRINTER_LEASE_SECONDS));
  return response;
}

export async function updatePrinterHostName(
  request: Request,
  env: Env,
  value: unknown,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const tokenHash = await authenticatePrinter(request, env, now);
  if (!tokenHash) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  const hostName = normalizeHostName(value);
  if (!hostName) return errorResponse("INVALID_HOST", "Tên máy là bắt buộc.", 422);
  const updated = await env.DB.prepare(
    "UPDATE printer_lock SET host_name = ? WHERE singleton = 1 AND token_hash = ? AND lease_expires_at > ? RETURNING host_name",
  ).bind(hostName, tokenHash, now).first<{ host_name: string }>();
  if (!updated) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  return jsonResponse({ hostName: updated.host_name });
}

export async function claimNextJob(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const tokenHash = await authenticatePrinter(request, env, now);
  if (!tokenHash) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  const result = await transitionJob(env, { kind: "claim", now, printerTokenHash: tokenHash });
  return jsonResponse({ job: result.kind === "ok" ? publicJob(result.job) : null });
}

export async function printerQueue(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const tokenHash = await authenticatePrinter(request, env, now);
  if (!tokenHash) return errorResponse("UNAUTHORIZED", "Phiên máy in đã hết hạn.", 401);
  const lock = await env.DB.prepare(
    "SELECT host_name, lease_expires_at FROM printer_lock WHERE singleton = 1 AND token_hash = ? LIMIT 1",
  ).bind(tokenHash).first<{ host_name: string; lease_expires_at: number }>();
  const vietnamOffsetSeconds = 7 * 60 * 60;
  const dayStart = Math.floor((now + vietnamOffsetSeconds) / 86_400) * 86_400 - vietnamOffsetSeconds;
  const counts = await env.DB.prepare(
    `SELECT
      SUM(CASE WHEN status = 'QUEUED' THEN 1 ELSE 0 END) AS queued,
      SUM(CASE WHEN status IN ('FAILED', 'UNCERTAIN') THEN 1 ELSE 0 END) AS attention,
      SUM(CASE WHEN status = 'COMPLETED' AND completed_at >= ? THEN 1 ELSE 0 END) AS completedToday
     FROM print_jobs WHERE expires_at > ? OR status IN ('COMPLETED', 'CANCELLED', 'EXPIRED')`,
  ).bind(dayStart, now).first<{ queued: number | null; attention: number | null; completedToday: number | null }>();
  const rows = await env.DB.prepare(
    "SELECT * FROM print_jobs ORDER BY created_at DESC LIMIT 20",
  ).all<JobRow>();
  return jsonResponse({
    hostName: lock?.host_name ?? "",
    leaseExpiresAt: lock?.lease_expires_at ?? 0,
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
    await deleteJobFile(env, result.job, now);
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
    await deleteJobFile(env, job, now);
    return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 20 phút.", 410);
  }
  if (job.status !== "CLAIMED" && job.status !== "PRINTING") {
    return errorResponse("JOB_CONFLICT", "Lệnh chưa được máy in nhận.", 409);
  }
  const object = await env.FILES.get(job.file_key);
  if (!object) return errorResponse("FILE_GONE", "Tệp tạm thời không còn tồn tại.", 410);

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
  return new Response(object.body, { headers });
}
