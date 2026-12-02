import { deviceLabel, parseUserAgent } from "./ua";
import { authenticatedAccessEmail, isAdminEmail } from "./access";
import { hmacHex, validPairSecret } from "./pair-codes";
import { errorResponse, jsonResponse, readJsonObject } from "./http";
import { hashToken, newId, newOpaqueToken } from "./security";
import type { DevicePrincipal, DeviceRow, Env } from "./types";

export const DEVICE_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
const COOKIE_RENEW_THRESHOLD_SECONDS = 300 * 24 * 60 * 60;
const COOKIE_RENEW_INTERVAL_SECONDS = 24 * 60 * 60;
const MAX_DEVICES = 500;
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
         WHEN locked_until > ? THEN count
         WHEN window_start + ? <= ? THEN 1
         ELSE count + 1
       END,
       window_start = CASE
         WHEN locked_until > ? THEN window_start
         WHEN window_start + ? <= ? THEN ?
         ELSE window_start
       END,
       locked_until = CASE
         WHEN locked_until > ? THEN locked_until
         WHEN window_start + ? <= ? THEN NULL
         WHEN count >= ? THEN window_start + ?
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

async function getDeviceByToken(request: Request, env: Env): Promise<{ token: string; row: DeviceRow } | null> {
  const cookieName = deviceCookieName(request, env);
  const token = request.headers.get("Cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) ?? "";
  if (!/^[a-f0-9]{64}$/i.test(token)) return null;
  const tokenHash = await hashToken(token);
  const row = await env.DB.prepare("SELECT * FROM devices WHERE token_hash = ? LIMIT 1")
    .bind(tokenHash)
    .first<DeviceRow>();
  if (!row || row.cookie_expires_at <= Math.floor(Date.now() / 1000)) return null;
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

export function isSupportedPrinter(device: Pick<DevicePrincipal, "deviceType" | "browser">): boolean {
  return device.deviceType === "desktop" && (device.browser === "Chrome" || device.browser === "Edge");
}

async function refreshDeviceMetadata(env: Env, row: DeviceRow, request: Request, touchPoints: number, now: number): Promise<DeviceRow> {
  const browserInfo = readDeviceHeaders(request, touchPoints);
  const autoLabel = deviceLabel(row.seq, browserInfo);
  return (await env.DB.prepare(
    `UPDATE devices SET
       auto_label = ?,
       label = CASE WHEN label = auto_label THEN ? ELSE label END,
       os = ?, browser = ?, device_type = ?, last_seen = ?
     WHERE id = ? RETURNING *`,
  ).bind(autoLabel, autoLabel, browserInfo.os, browserInfo.browser, browserInfo.device_type, now, row.id).first<DeviceRow>()) ?? row;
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
  const existing = await getDeviceByToken(request, env);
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
  const row = await env.DB.prepare(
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
  if (!row) return errorResponse("DEVICE_LIMIT_REACHED", "Đã đạt giới hạn số thiết bị.", 429);

  const response = jsonResponse({ initialized: true }, 201);
  response.headers.append("Set-Cookie", makeDeviceCookie(request, env, token));
  return response;
}

export async function authenticateDevice(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<DevicePrincipal | null> {
  const existing = await getDeviceByToken(request, env);
  if (!existing) return null;
  await env.DB.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").bind(now, existing.row.id).run();
  return principalFromRow(existing.row);
}

export async function getCurrentDevice(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const device = await authenticateDevice(request, env, now);
  if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy cookie thiết bị. Hãy bật cookie rồi tải lại trang.", 401);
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
    isAdmin: isAdminEmail(env, await authenticatedAccessEmail(request, env)),
    inApp: readDeviceHeaders(request, device.deviceType === "tablet" ? 5 : 0).in_app,
    printerSupported: isSupportedPrinter(device) && readDeviceHeaders(request, device.deviceType === "tablet" ? 5 : 0).chromium,
  });
  const row = await env.DB.prepare("SELECT cookie_expires_at, cookie_refreshed_at FROM devices WHERE id = ?")
    .bind(device.id)
    .first<Pick<DeviceRow, "cookie_expires_at" | "cookie_refreshed_at">>();
  const cookie = await getDeviceByToken(request, env);
  if (row && cookie && row.cookie_expires_at - now < COOKIE_RENEW_THRESHOLD_SECONDS &&
    row.cookie_refreshed_at <= now - COOKIE_RENEW_INTERVAL_SECONDS && validPairSecret(env.PAIR_CODE_SECRET)) {
    const renewed = await env.DB.prepare(
      `UPDATE devices SET cookie_expires_at = ?, cookie_refreshed_at = ?
       WHERE id = ? AND cookie_expires_at - ? < ? AND cookie_refreshed_at <= ? RETURNING id`,
    ).bind(now + DEVICE_COOKIE_MAX_AGE_SECONDS, now, device.id, now, COOKIE_RENEW_THRESHOLD_SECONDS, now - COOKIE_RENEW_INTERVAL_SECONDS)
      .first<{ id: string }>();
    if (renewed) response.headers.append("Set-Cookie", makeDeviceCookie(request, env, cookie.token));
  }
  return response;
}

