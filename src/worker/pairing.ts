import { authenticatedAccessEmail, requireAdmin } from "./access";
import { authenticateDevice } from "./devices";
import { errorResponse, jsonResponse, readJsonObject } from "./http";
import { constantTimeHexEqual, generatePairCode, hmacHex, normalizePairCode, validPairSecret } from "./pair-codes";
import { newId } from "./security";
import type { DeviceRow, Env } from "./types";

const FAILURE_LIMIT = 5;
const FAILURE_WINDOW_SECONDS = 10 * 60;
const FAILURE_LOCK_SECONDS = 15 * 60;
export const USED_PAIR_CODE_RETENTION_SECONDS = 7 * 24 * 60 * 60;

export const DEFAULT_PAIR_CODE_TTL_MS = 10 * 60 * 1000;

function pairTtlSeconds(env: Env): number {
  const configured = Number(env.PAIR_CODE_TTL_MS ?? DEFAULT_PAIR_CODE_TTL_MS);
  if (!Number.isSafeInteger(configured) || configured < 60_000 || configured > 24 * 60 * 60 * 1000) return DEFAULT_PAIR_CODE_TTL_MS / 1000;
  return Math.floor(configured / 1000);
}

function pairCodeInvalid(): Response {
  return errorResponse("PAIR_CODE_INVALID", "Mã ghép nối không hợp lệ. Nhờ quản trị viên tạo mã mới.", 401);
}

function lockResponse(retryAfter: number): Response {
  const response = errorResponse("PAIR_LOCKED", "Đã thử ghép nối quá nhiều lần. Vui lòng chờ trước khi thử lại.", 429);
  response.headers.set("Retry-After", String(Math.max(1, retryAfter)));
  return response;
}

async function pairRateKey(secret: string, request: Request, deviceId: string): Promise<[string, string]> {
  const remoteIp = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const ipHash = await hmacHex(secret, `pair-ip:${remoteIp}`);
  return [`ip:${ipHash}`, `dev:${deviceId}`];
}

async function pairLockRemaining(env: Env, keys: [string, string], now: number): Promise<number> {
  const records = await env.DB.prepare("SELECT locked_until FROM rate_limits WHERE key = ? OR key = ?")
    .bind(keys[0], keys[1])
    .all<{ locked_until: number | null }>();
  return records.results.reduce((remaining, record) => Math.max(remaining, (record.locked_until ?? 0) - now), 0);
}

async function recordPairFailure(env: Env, keys: [string, string], now: number): Promise<number> {
  let retryAfter = 0;
  for (const key of keys) {
    const result = await env.DB.prepare(
      `INSERT INTO rate_limits (key, count, window_start, locked_until)
       VALUES (?, 1, ?, NULL)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.locked_until > ? THEN rate_limits.count WHEN rate_limits.window_start + ? <= ? OR rate_limits.locked_until <= ? THEN 1 ELSE rate_limits.count + 1 END,
         window_start = CASE WHEN rate_limits.locked_until > ? THEN rate_limits.window_start WHEN rate_limits.window_start + ? <= ? OR rate_limits.locked_until <= ? THEN ? ELSE rate_limits.window_start END,
         locked_until = CASE
           WHEN rate_limits.locked_until > ? THEN rate_limits.locked_until
           WHEN rate_limits.window_start + ? <= ? OR rate_limits.locked_until <= ? THEN NULL
           WHEN rate_limits.count >= ? THEN ?
           ELSE rate_limits.locked_until
         END
       RETURNING locked_until`,
    ).bind(
      key,
      now,
      now,
      FAILURE_WINDOW_SECONDS,
      now,
      now,
      now,
      FAILURE_WINDOW_SECONDS,
      now,
      now,
      now,
      now,
      FAILURE_WINDOW_SECONDS,
      now,
      now,
      FAILURE_LIMIT - 1,
      now + FAILURE_LOCK_SECONDS,
    ).first<{ locked_until: number | null }>();
    retryAfter = Math.max(retryAfter, (result?.locked_until ?? 0) - now);
  }
  return retryAfter;
}

export async function createPairCode(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const admin = await requireAdmin(request, env);
  if (admin instanceof Response) return admin;
  if (!validPairSecret(env.PAIR_CODE_SECRET)) {
    return errorResponse("CONFIGURATION_ERROR", "Thiếu cấu hình mã ghép nối.", 503);
  }
  const code = generatePairCode();
  const codeHash = await hmacHex(env.PAIR_CODE_SECRET, code);
  const id = newId();
  const expiresAt = now + pairTtlSeconds(env);
  await env.DB.batch([
    env.DB.prepare("UPDATE pair_codes SET used_at = COALESCE(used_at, ?) WHERE used_at IS NULL").bind(now),
    env.DB.prepare("INSERT INTO pair_codes (id, code_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, codeHash, admin, now, expiresAt),
  ]);
  return jsonResponse({ code, expiresAt, ttlSeconds: expiresAt - now }, 201);
}

export async function revokePairCode(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const admin = await requireAdmin(request, env);
  if (admin instanceof Response) return admin;
  const result = await env.DB.prepare("UPDATE pair_codes SET used_at = COALESCE(used_at, ?) WHERE used_at IS NULL RETURNING id")
    .bind(now)
    .all<{ id: string }>();
  return jsonResponse({ revoked: result.results.length });
}

export async function pairCurrentDevice(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const device = await authenticateDevice(request, env, now);
  if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
  if (!validPairSecret(env.PAIR_CODE_SECRET)) {
    return errorResponse("CONFIGURATION_ERROR", "Thiếu cấu hình mã ghép nối.", 503);
  }
  const keys = await pairRateKey(env.PAIR_CODE_SECRET, request, device.id);
  const remaining = await pairLockRemaining(env, keys, now);
  if (remaining > 0) return lockResponse(remaining);
  const body = await readJsonObject(request);
  const code = normalizePairCode(body?.code);
  let codeHash = "";
  if (code) codeHash = await hmacHex(env.PAIR_CODE_SECRET, code);
  const match = codeHash
    ? await env.DB.prepare("SELECT id, code_hash, expires_at, used_at FROM pair_codes WHERE code_hash = ? LIMIT 1")
      .bind(codeHash)
      .first<{ id: string; code_hash: string; expires_at: number; used_at: number | null }>()
    : null;
  if (!match || !constantTimeHexEqual(match.code_hash, codeHash) || match.expires_at <= now || match.used_at !== null) {
    const retryAfter = await recordPairFailure(env, keys, now);
    return retryAfter > 0 ? lockResponse(retryAfter) : pairCodeInvalid();
  }
  // D1 batches are transactional; changes() ties the second write to this consumption.
  const [consumed, paired] = await env.DB.batch([
    env.DB.prepare(`UPDATE pair_codes SET used_at = ?, used_by_device = ?
      WHERE id = ? AND used_at IS NULL AND expires_at > ?
      AND EXISTS (SELECT 1 FROM devices WHERE id = ?) RETURNING id`)
      .bind(now, device.id, match.id, now, device.id),
    env.DB.prepare("UPDATE devices SET printer_paired = 1, last_seen = ? WHERE id = ? AND changes() = 1 RETURNING label")
      .bind(now, device.id),
  ]);
  if (!consumed.results.length) {
    const retryAfter = await recordPairFailure(env, keys, now);
    return retryAfter > 0 ? lockResponse(retryAfter) : pairCodeInvalid();
  }
  if (!paired.results.length) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
  return jsonResponse({ printerPaired: true });
}

async function listDevices(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const admin = await requireAdmin(request, env);
  if (admin instanceof Response) return admin;
  const rows = await env.DB.prepare(
    `SELECT id, seq, label, auto_label, os, browser, device_type, printer_paired,
       first_email, first_seen, last_seen
     FROM devices ORDER BY seq`,
  ).all<Omit<DeviceRow, "token_hash" | "cookie_expires_at" | "cookie_refreshed_at">>();
  const activeCode = await env.DB.prepare(
    "SELECT expires_at FROM pair_codes WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
  ).bind(now).first<{ expires_at: number }>();
  return jsonResponse({ devices: rows.results, activePairCodeExpiresAt: activeCode?.expires_at ?? null });
}

async function updateDeviceLabel(request: Request, env: Env, id: string): Promise<Response> {
  const admin = await requireAdmin(request, env);
  if (admin instanceof Response) return admin;
  const body = await readJsonObject(request);
  if (!body || typeof body.label !== "string") return errorResponse("INVALID_REQUEST", "Tên thiết bị không hợp lệ.", 400);
  const label = body.label.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
  if (label.length < 1 || [...label].length > 40) return errorResponse("INVALID_LABEL", "Tên thiết bị phải dài từ 1 đến 40 ký tự.", 422);
  const updated = await env.DB.prepare("UPDATE devices SET label = ? WHERE id = ? RETURNING id, label")
    .bind(label, id)
    .first<{ id: string; label: string }>();
  if (!updated) return errorResponse("NOT_FOUND", "Không tìm thấy thiết bị.", 404);
  await env.DB.prepare("UPDATE printer_lock SET holder_host = ? WHERE holder_device_id = ?")
    .bind(label, id)
    .run();
  return jsonResponse({ device: updated });
}

async function unpairDevice(request: Request, env: Env, id: string): Promise<Response> {
  const admin = await requireAdmin(request, env);
  if (admin instanceof Response) return admin;
  const changed = await env.DB.prepare("UPDATE devices SET printer_paired = 0 WHERE id = ? RETURNING id")
    .bind(id)
    .first<{ id: string }>();
  if (!changed) return errorResponse("NOT_FOUND", "Không tìm thấy thiết bị.", 404);
  await env.DB.prepare(
    `UPDATE printer_lock SET host_name = NULL, token_hash = NULL, lease_expires_at = NULL,
      holder_device_id = NULL, holder_host = NULL, session_id = NULL
     WHERE singleton = 1 AND holder_device_id = ?`,
  ).bind(id).run();
  return jsonResponse({ unpaired: true });
}

async function deleteDevice(request: Request, env: Env, id: string): Promise<Response> {
  const admin = await requireAdmin(request, env);
  if (admin instanceof Response) return admin;
  const removed = await env.DB.batch([
    env.DB.prepare("UPDATE print_jobs SET device_id = NULL WHERE device_id = ?").bind(id),
    env.DB.prepare("UPDATE pair_codes SET used_by_device = NULL WHERE used_by_device = ?").bind(id),
    env.DB.prepare(
      `UPDATE printer_lock SET host_name = NULL, token_hash = NULL, lease_expires_at = NULL,
        holder_device_id = NULL, holder_host = NULL, session_id = NULL
       WHERE singleton = 1 AND holder_device_id = ?`,
    ).bind(id),
    env.DB.prepare("DELETE FROM devices WHERE id = ? RETURNING id").bind(id),
  ]);
  const deleted = removed[removed.length - 1] as D1Result<{ id: string }>;
  if (!deleted.results.length) return errorResponse("NOT_FOUND", "Không tìm thấy thiết bị.", 404);
  return jsonResponse({ deleted: true });
}

export async function handlePairingApi(request: Request, env: Env): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/printer/pair") return request.method === "POST" ? pairCurrentDevice(request, env) : null;
  if (pathname === "/api/admin/pair-codes") {
    if (request.method === "POST") return createPairCode(request, env);
    if (request.method === "DELETE") return revokePairCode(request, env);
    return null;
  }
  if (pathname === "/api/admin/devices" && request.method === "GET") return listDevices(request, env);
  const match = /^\/api\/admin\/devices\/([^/]+)(?:\/(unpair))?$/.exec(pathname);
  if (!pathname.startsWith("/api/admin/devices/")) return null;
  if (!match) return errorResponse("NOT_FOUND", "Không tìm thấy API.", 404);
  let id: string;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    return errorResponse("NOT_FOUND", "Không tìm thấy thiết bị.", 404);
  }
  if (request.method === "PATCH" && !match[2]) return updateDeviceLabel(request, env, id);
  if (request.method === "POST" && match[2] === "unpair") return unpairDevice(request, env, id);
  if (request.method === "DELETE" && !match[2]) return deleteDevice(request, env, id);
  return errorResponse("NOT_FOUND", "Không tìm thấy API.", 404);
}

export async function authenticateAdminEmail(request: Request, env: Env): Promise<string | null> {
  return authenticatedAccessEmail(request, env);
}
