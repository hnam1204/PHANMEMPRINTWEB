import { deviceLabel, parseUserAgent } from "./ua";
import { authenticatedAccessEmail, isAccessConfigured, isAdminEmail } from "./access";
import { hmacHex, validPairSecret } from "./pair-codes";
import { errorResponse, jsonResponse, readJsonObject } from "./http";
import { hashToken, newId, newOpaqueToken } from "./security";
import {
  DEVICE_STALE_RECLAIM_SECONDS,
  MAX_TOTAL_DEVICES,
  type DevicePrincipal,
  type DeviceRow,
  type Env,
} from "./types";

export const DEVICE_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
const COOKIE_RENEW_THRESHOLD_SECONDS = 300 * 24 * 60 * 60;
const COOKIE_RENEW_INTERVAL_SECONDS = 24 * 60 * 60;
const MAX_DEVICES = MAX_TOTAL_DEVICES;
const DEVICE_INIT_LIMIT = 20;
const DEVICE_INIT_WINDOW_SECONDS = 60 * 60;

function deviceCookieName(request: Request, env: Env): string {
  const url = new URL(request.url);
  return env.ENVIRONMENT === "development" && url.protocol === "http:" && url.hostname === "127.0.0.1"
    ? "etp_dev"
    : "__Host-etp_dev";
}

function makeDeviceCookie(request: Request, env: Env, token: string): string {
  const isLocal = deviceCookieName(request, env) === "etp_dev";
  const secure = isLocal ? "" : "; Secure";
  return `${deviceCookieName(request, env)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}${secure}`;
}

function extractTouchPoints(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 64) return 0;
  return value;
}

function readDeviceHeaders(request: Request, touchPoints: number) {
  return parseUserAgent({
    platform: request.headers.get("Sec-CH-UA-Platform"),
    mobile: request.headers.get("Sec-CH-UA-Mobile"),
    brands: request.headers.get("Sec-CH-UA"),
    userAgent: request.headers.get("User-Agent"),
    touchPoints,
  });
}

async function consumeLimit(
  env: Env,
  key: string,
  now: number,
  maximum: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; retryAfter: number }> {
  const limit = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, window_start, locked_until)
     VALUES (?, 1, ?, NULL)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE
         WHEN rate_limits.locked_until > ? THEN rate_limits.count
         WHEN rate_limits.window_start + ? <= ? THEN 1
         ELSE rate_limits.count + 1
       END,
       window_start = CASE
         WHEN rate_limits.locked_until > ? THEN rate_limits.window_start
         WHEN rate_limits.window_start + ? <= ? THEN ?
         ELSE rate_limits.window_start
       END,
       locked_until = CASE
         WHEN rate_limits.locked_until > ? THEN rate_limits.locked_until
         WHEN rate_limits.window_start + ? <= ? THEN NULL
         WHEN rate_limits.count >= ? THEN rate_limits.window_start + ?
         ELSE NULL
       END
     RETURNING count, window_start, locked_until`,
  ).bind(
    key,
    now,
    now,
    windowSeconds,
    now,
    now,
    windowSeconds,
    now,
    now,
    now,
    windowSeconds,
    now,
    maximum,
    windowSeconds,
  ).first<{ count: number; window_start: number; locked_until: number | null }>();
  if (!limit) return { allowed: false, retryAfter: windowSeconds };
  if (limit.locked_until !== null && limit.locked_until > now) {
    return { allowed: false, retryAfter: limit.locked_until - now };
  }
  return { allowed: limit.count <= maximum, retryAfter: Math.max(1, limit.window_start + windowSeconds - now) };
}

function rateLimitResponse(retryAfter: number): Response {
  const response = errorResponse("DEVICE_INIT_LIMITED", "Thiết bị đã vượt giới hạn đăng ký. Hãy thử lại sau.", 429);
  response.headers.set("Retry-After", String(Math.max(1, retryAfter)));
  return response;
}

async function getDeviceByToken(
  request: Request,
  env: Env,
  now = Math.floor(Date.now() / 1000),
): Promise<{ token: string; row: DeviceRow } | null> {
  const cookieName = deviceCookieName(request, env);
  const token = request.headers.get("Cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? "";
  if (!/^[a-f0-9]{64}$/i.test(token)) return null;
  const tokenHash = await hashToken(token);
  const row = await env.DB.prepare(
    "UPDATE devices SET last_seen = ? WHERE token_hash = ? AND cookie_expires_at > ? RETURNING *",
  ).bind(now, tokenHash, now).first<DeviceRow>();
  if (!row) return null;
  return { token, row };
}

function principalFromRow(row: DeviceRow): DevicePrincipal {
  return {
    id: row.id,
    seq: row.seq,
    label: row.label,
    autoLabel: row.auto_label,
    os: row.os,
    browser: row.browser,
    deviceType: row.device_type,
    printerPaired: row.printer_paired === 1,
    tokenHash: row.token_hash,
  };
}

export function isSupportedPrinter(device: Pick<DevicePrincipal, "deviceType">): boolean {
  return device.deviceType === "desktop";
}

async function refreshDeviceMetadata(env: Env, row: DeviceRow, request: Request, touchPoints: number, now: number): Promise<DeviceRow> {
  const browserInfo = readDeviceHeaders(request, touchPoints);
  const autoLabel = deviceLabel(row.seq, browserInfo);
  return (await env.DB.prepare(
    `UPDATE devices SET
       auto_label = ?,
       os = ?, browser = ?, device_type = ?, last_seen = ?
     WHERE id = ? RETURNING *`,
  ).bind(autoLabel, browserInfo.os, browserInfo.browser, browserInfo.device_type, now, row.id).first<DeviceRow>()) ?? row;
}

export async function initializeDevice(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  if (!validPairSecret(env.PAIR_CODE_SECRET)) {
    return errorResponse("CONFIGURATION_ERROR", "Thiếu cấu hình mã ghép nối.", 503);
  }
  const body = await readJsonObject(request);
  if (!body) return errorResponse("INVALID_REQUEST", "Thông tin thiết bị không hợp lệ.", 400);
  if (body.touch_points !== undefined && (typeof body.touch_points !== "number" || !Number.isInteger(body.touch_points) || body.touch_points < 0 || body.touch_points > 64)) {
    return errorResponse("INVALID_REQUEST", "Thông tin thiết bị không hợp lệ.", 400);
  }
  const touchPoints = extractTouchPoints(body.touch_points);
  const existing = await getDeviceByToken(request, env, now);
  if (existing) {
    await refreshDeviceMetadata(env, existing.row, request, touchPoints, now);
    return jsonResponse({ initialized: true });
  }

  const ipAddress = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const ipHash = await hmacHex(env.PAIR_CODE_SECRET, `device-init-ip:${ipAddress}`);
  const rate = await consumeLimit(env, `device:${ipHash}`, now, DEVICE_INIT_LIMIT, DEVICE_INIT_WINDOW_SECONDS);
  if (!rate.allowed) return rateLimitResponse(rate.retryAfter);

  const token = newOpaqueToken();
  const tokenHash = await hashToken(token);
  const id = newId();
  const firstEmail = await authenticatedAccessEmail(request, env);
  const browserInfo = readDeviceHeaders(request, touchPoints);
  const insertDevice = () => env.DB.prepare(
    `INSERT INTO devices (
       id, token_hash, label, auto_label, os, browser, device_type,
       printer_paired, first_email, first_seen, last_seen, cookie_expires_at, cookie_refreshed_at
     )
     SELECT ?, ?, '', '', ?, ?, ?, 0, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM devices) < ?
     RETURNING *`,
  ).bind(
    id,
    tokenHash,
    browserInfo.os,
    browserInfo.browser,
    browserInfo.device_type,
    firstEmail,
    now,
    now,
    now + DEVICE_COOKIE_MAX_AGE_SECONDS,
    now,
    MAX_DEVICES,
  ).first<DeviceRow>();

  let row = await insertDevice();
  if (!row) {
    const staleCutoff = now - DEVICE_STALE_RECLAIM_SECONDS;
    const stale = await env.DB.prepare(
      `SELECT id FROM devices
       WHERE printer_paired = 0
         AND last_seen <= ?
         AND id NOT IN (SELECT device_id FROM printer_hosts WHERE lease_expires_at > ?)
         AND id NOT IN (SELECT device_id FROM print_jobs WHERE device_id IS NOT NULL AND expires_at > ?)
       ORDER BY last_seen ASC
       LIMIT 1`,
    ).bind(staleCutoff, now, now).first<{ id: string }>();
    if (stale) {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM printer_hosts WHERE device_id = ? AND lease_expires_at <= ?").bind(stale.id, now),
        env.DB.prepare("DELETE FROM devices WHERE id = ? AND last_seen <= ?").bind(stale.id, staleCutoff),
      ]);
      row = await insertDevice();
    }
  }
  if (!row) return errorResponse("DEVICE_LIMIT_REACHED", "Quá tải thiết bị: tối đa 10 thiết bị (gồm 1 máy chủ và 9 máy con).", 429);

  const response = jsonResponse({ initialized: true }, 201);
  response.headers.append("Set-Cookie", makeDeviceCookie(request, env, token));
  return response;
}

export async function authenticateDevice(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<DevicePrincipal | null> {
  const existing = await getDeviceByToken(request, env, now);
  return existing ? principalFromRow(existing.row) : null;
}

export async function getCurrentDevice(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const existing = await getDeviceByToken(request, env, now);
  if (!existing) return errorResponse("NO_DEVICE", "Không tìm thấy cookie thiết bị. Hãy bật cookie rồi tải lại trang.", 401);
  const device = principalFromRow(existing.row);
  const headerInfo = readDeviceHeaders(request, device.deviceType === "tablet" ? 5 : 0);
  const response = jsonResponse({
    device: {
      id: device.id,
      seq: device.seq,
      label: device.label,
      autoLabel: device.autoLabel,
      os: device.os,
      browser: device.browser,
      deviceType: device.deviceType,
      printerPaired: device.printerPaired,
    },
    isAdmin: !isAccessConfigured(env) || isAdminEmail(env, await authenticatedAccessEmail(request, env)),
    inApp: headerInfo.in_app,
    printerSupported: isSupportedPrinter(device),
  });
  const { cookie_expires_at: cookieExpiresAt, cookie_refreshed_at: cookieRefreshedAt } = existing.row;
  if (cookieExpiresAt - now < COOKIE_RENEW_THRESHOLD_SECONDS &&
    cookieRefreshedAt <= now - COOKIE_RENEW_INTERVAL_SECONDS && validPairSecret(env.PAIR_CODE_SECRET)) {
    const renewed = await env.DB.prepare(
      `UPDATE devices SET cookie_expires_at = ?, cookie_refreshed_at = ?
       WHERE id = ? AND cookie_expires_at - ? < ? AND cookie_refreshed_at <= ? RETURNING id`,
    ).bind(now + DEVICE_COOKIE_MAX_AGE_SECONDS, now, device.id, now, COOKIE_RENEW_THRESHOLD_SECONDS, now - COOKIE_RENEW_INTERVAL_SECONDS)
      .first<{ id: string }>();
    if (renewed) response.headers.append("Set-Cookie", makeDeviceCookie(request, env, existing.token));
  }
  return response;
}

export function sanitizeDeviceLabel(raw: unknown): { ok: true; label: string } | { ok: false; status: 400 | 422; code: string; message: string } {
  if (typeof raw !== "string") {
    return { ok: false, status: 400, code: "INVALID_REQUEST", message: "Tên thiết bị không hợp lệ." };
  }
  const label = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
  if (label.length < 1 || [...label].length > 40) {
    return { ok: false, status: 422, code: "INVALID_LABEL", message: "Tên thiết bị phải dài từ 1 đến 40 ký tự." };
  }
  return { ok: true, label };
}

export async function updateCurrentDeviceLabel(
  request: Request,
  env: Env,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const existing = await getDeviceByToken(request, env, now);
  if (!existing) return errorResponse("NO_DEVICE", "Không tìm thấy cookie thiết bị. Hãy bật cookie rồi tải lại trang.", 401);
  const body = await readJsonObject(request);
  const parsed = sanitizeDeviceLabel(body?.label);
  if (!parsed.ok) return errorResponse(parsed.code, parsed.message, parsed.status);
  const updated = await env.DB.prepare("UPDATE devices SET label = ? WHERE id = ? RETURNING id, label")
    .bind(parsed.label, existing.row.id)
    .first<{ id: string; label: string }>();
  if (!updated) return errorResponse("NOT_FOUND", "Không tìm thấy thiết bị.", 404);
  await env.DB.batch([
    env.DB.prepare("UPDATE printer_hosts SET host_name = ? WHERE device_id = ?").bind(parsed.label, existing.row.id),
    env.DB.prepare("UPDATE printer_lock SET holder_host = ? WHERE holder_device_id = ?").bind(parsed.label, existing.row.id),
  ]);
  return jsonResponse({ device: updated });
}

