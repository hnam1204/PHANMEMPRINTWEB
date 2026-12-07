import { errorResponse, jsonResponse, readJsonObject, securityHeaders } from "./http";
import { notifyHub } from "./hub";
import { cookieValue, hashToken, newId, newOpaqueToken, sessionCookie } from "./security";
import { parseUserAgent } from "./ua";
import { authenticateDevice, isSupportedPrinter } from "./devices";
import { findJob, deleteJobFile, publicJob, buildJobFileResponse, purgeExpiredJob } from "./jobs";
import { generatePairCode, updateRotatingHostCode } from "./pair-codes";
import { transitionJob } from "./state";
import { HOST_IDLE_ROTATE_SECONDS, PRINTER_LEASE_SECONDS, type ConnectedSenderInfo, type Env, type HostPrinterOption, type JobRow, type PrinterHostRow } from "./types";

const SESSION_ID_PATTERN = /^[a-f0-9]{32,64}$/i;

export async function registerPrinter(
  request: Request,
  env: Env,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body || typeof body.session_id !== "string" || !SESSION_ID_PATTERN.test(body.session_id)) {
    return errorResponse("INVALID_REQUEST", "Phiên máy chủ không hợp lệ.", 400);
  }
  const device = await authenticateDevice(request, env, now);
  if (!device) return errorResponse("NO_DEVICE", "Không tìm thấy thiết bị.", 401);
  if (!isSupportedPrinter(device)) {
    return errorResponse("PRINTER_UNSUPPORTED_BROWSER", "Máy chủ cần mở trên trình duyệt máy tính.", 403);
  }
  const info = parseUserAgent({
    userAgent: request.headers.get("User-Agent"),
    platform: request.headers.get("Sec-CH-UA-Platform"),
    brands: request.headers.get("Sec-CH-UA"),
    mobile: request.headers.get("Sec-CH-UA-Mobile"),
  });
  if (info.device_type !== "desktop") {
    return errorResponse("PRINTER_UNSUPPORTED_BROWSER", "Máy chủ cần mở trên trình duyệt máy tính.", 403);
  }

  const token = newOpaqueToken();
  const tokenHash = await hashToken(token);
  const leaseExpiresAt = now + PRINTER_LEASE_SECONDS;

  const otherActive = await env.DB.prepare(
    "SELECT id, host_name FROM printer_hosts WHERE device_id != ? AND lease_expires_at > ? ORDER BY lease_expires_at DESC LIMIT 1",
  ).bind(device.id, now).first<{ id: string; host_name: string }>();
  if (otherActive) {
    return new Response(JSON.stringify({
      error: {
        code: "PRINTER_BUSY",
        message: `Hệ thống chỉ cho phép 1 máy chủ hoạt động. Máy chủ đang mở: ${otherActive.host_name}.`,
        holderHost: otherActive.host_name,
      },
    }), { status: 409, headers: { ...securityHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  }

  const existing = await env.DB.prepare(
    "SELECT * FROM printer_hosts WHERE device_id = ? LIMIT 1",
  ).bind(device.id).first<PrinterHostRow>();

  let host: PrinterHostRow | null = null;
  const force = body.force === true;
  if (existing) {
    host = await env.DB.prepare(
      `UPDATE printer_hosts
       SET host_name = ?, token_hash = ?, session_id = ?, lease_expires_at = ?
       WHERE id = ? AND (? = 1 OR lease_expires_at <= ? OR session_id = ?)
       RETURNING *`,
    ).bind(device.label, tokenHash, body.session_id, leaseExpiresAt, existing.id, force ? 1 : 0, now, body.session_id)
      .first<PrinterHostRow>();
    if (!host) {
      return new Response(JSON.stringify({
        error: {
          code: "PRINTER_BUSY",
          message: "Máy chủ này đang mở ở một tab khác.",
          holderHost: existing.host_name,
        },
      }), { status: 409, headers: { ...securityHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
  } else {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generatePairCode();
      const id = newId();
      try {
        host = await env.DB.prepare(
          `INSERT INTO printer_hosts (id, code, device_id, host_name, token_hash, session_id, lease_expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING *`,
        ).bind(id, code, device.id, device.label, tokenHash, body.session_id, leaseExpiresAt, now).first<PrinterHostRow>();
        if (host) break;
      } catch {
        // Retry if generated 6-character code collides with an existing host row.
      }
    }
  }

  if (!host) {
    return errorResponse("INTERNAL_ERROR", "Không thể khởi tạo mã máy chủ.", 500);
  }

  const idleRotateAt = now + HOST_IDLE_ROTATE_SECONDS;
  notifyHub(env, host.id, {
    target: "senders",
    event: { type: "host:status", active: true, hostName: host.host_name },
    idleWatch: { hostId: host.id, expectedCode: host.code, rotateAt: idleRotateAt },
  }, ctx);
  const response = jsonResponse({
    hostId: host.id,
    code: host.code,
    label: host.host_name,
    leaseExpiresAt,
    idleRotateAt,
  }, 201);
  response.headers.append("Set-Cookie", sessionCookie("printer_session", token, request, PRINTER_LEASE_SECONDS));
  return response;
}

export interface PrinterAuth {
  hostId: string;
  code: string;
  tokenHash: string;
  holderHost: string;
  leaseExpiresAt: number;
}

export async function authenticatePrinterHost(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<PrinterAuth | null> {
  const device = await authenticateDevice(request, env, now);
  const sessionId = request.headers.get("X-Printer-Session") ?? new URL(request.url).searchParams.get("session_id");
  const token = cookieValue(request, "printer_session");
  if (!token || !device || !isSupportedPrinter(device) || !sessionId || !SESSION_ID_PATTERN.test(sessionId)) return null;
  const tokenHash = await hashToken(token);
  const host = await env.DB.prepare(
    `SELECT id, code, host_name, lease_expires_at
     FROM printer_hosts
     WHERE device_id = ? AND token_hash = ? AND session_id = ? AND lease_expires_at > ?
     LIMIT 1`,
  ).bind(device.id, tokenHash, sessionId, now).first<Pick<PrinterHostRow, "id" | "code" | "host_name" | "lease_expires_at">>();
  if (!host) return null;
  return {
    hostId: host.id,
    code: host.code,
    tokenHash,
    holderHost: host.host_name,
    leaseExpiresAt: host.lease_expires_at,
  };
}

export async function authenticatePrinter(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<string | null> {
  return (await authenticatePrinterHost(request, env, now))?.tokenHash ?? null;
}

export async function rotateHostCode(
  request: Request,
  env: Env,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  const auth = await authenticatePrinterHost(request, env, now);
  if (!auth) return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);
  const newCode = await updateRotatingHostCode(env.DB, auth.hostId, { kind: "token", tokenHash: auth.tokenHash });
  if (newCode) {
    const idleRotateAt = now + HOST_IDLE_ROTATE_SECONDS;
    notifyHub(env, auth.hostId, {
      target: "senders",
      event: { type: "host:status", active: false, hostName: auth.holderHost },
      disconnectSenders: true,
      idleWatch: { hostId: auth.hostId, expectedCode: newCode, rotateAt: idleRotateAt },
    }, ctx);
    return jsonResponse({ code: newCode, idleRotateAt });
  }
  return errorResponse("INTERNAL_ERROR", "Không thể đổi mã máy chủ.", 500);
}

export async function heartbeatPrinter(request: Request, env: Env, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const token = cookieValue(request, "printer_session");
  const auth = await authenticatePrinterHost(request, env, now);
  if (!token || !auth) return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);
  const leaseExpiresAt = now + PRINTER_LEASE_SECONDS;
  const host = await env.DB.prepare(
    `UPDATE printer_hosts SET lease_expires_at = ?
     WHERE id = ? AND token_hash = ? AND lease_expires_at > ?
     RETURNING id`,
  ).bind(leaseExpiresAt, auth.hostId, auth.tokenHash, now).first<{ id: string }>();
  if (!host) return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);
  await env.DB.prepare(
    `UPDATE print_jobs SET lease_expires_at = ?
     WHERE host_id = ? AND status IN ('CLAIMED', 'PRINTING') AND lease_expires_at > ?`,
  ).bind(leaseExpiresAt, auth.hostId, now).run();
  const response = jsonResponse({ leaseExpiresAt, code: auth.code });
  response.headers.append("Set-Cookie", sessionCookie("printer_session", token, request, PRINTER_LEASE_SECONDS));
  return response;
}

export async function releasePrinter(
  request: Request,
  env: Env,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  const body = await readJsonObject(request).catch(() => null);
  const sessionId = request.headers.get("X-Printer-Session")
    ?? new URL(request.url).searchParams.get("session_id")
    ?? (body && typeof body.session_id === "string" ? body.session_id : null);
  const device = await authenticateDevice(request, env, now);
  const token = cookieValue(request, "printer_session");
  let released = false;
  if (device && token && sessionId && SESSION_ID_PATTERN.test(sessionId)) {
    const tokenHash = await hashToken(token);
    const host = await env.DB.prepare(
      `UPDATE printer_hosts SET lease_expires_at = ?
       WHERE device_id = ? AND token_hash = ? AND session_id = ? AND lease_expires_at > ?
       RETURNING id, host_name`,
    ).bind(now, device.id, tokenHash, sessionId, now).first<Pick<PrinterHostRow, "id" | "host_name">>();
    if (host) {
      released = true;
      notifyHub(env, host.id, {
        target: "senders",
        event: { type: "host:status", active: false, hostName: host.host_name },
        clearIdleWatch: true,
      }, ctx);
    }
  }
  const response = jsonResponse({ released });
  response.headers.append("Set-Cookie", sessionCookie("printer_session", "", request, 0));
  return response;
}

export async function claimNextJob(
  request: Request,
  env: Env,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  const auth = await authenticatePrinterHost(request, env, now);
  if (!auth) return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);
  const result = await transitionJob(env, { kind: "claim", now, printerTokenHash: auth.tokenHash, hostId: auth.hostId });
  if (result.kind === "ok") {
    notifyHub(env, auth.hostId, {
      target: "device",
      deviceId: result.job.sender_session_id,
      event: { type: "job:updated", jobId: result.job.id, status: result.job.status },
    }, ctx);
  }
  return jsonResponse({ job: result.kind === "ok" ? publicJob(result.job) : null });
}

export async function getHubSenderState(
  env: Env,
  hostId: string,
): Promise<{ count: number; senders: ConnectedSenderInfo[]; idleRotateAt: number | null; printers: HostPrinterOption[] }> {
  if (!env.PRINT_HUB) return { count: 0, senders: [], idleRotateAt: null, printers: [] };
  try {
    const stub = env.PRINT_HUB.get(env.PRINT_HUB.idFromName(hostId));
    const response = await stub.fetch("https://hub.internal/senders-count");
    if (!response.ok) return { count: 0, senders: [], idleRotateAt: null, printers: [] };
    const body = (await response.json()) as {
      count?: number;
      senders?: ConnectedSenderInfo[];
      idleRotateAt?: number | null;
      printers?: HostPrinterOption[];
    };
    return {
      count: typeof body.count === "number" && Number.isFinite(body.count) ? Math.max(0, body.count) : 0,
      senders: Array.isArray(body.senders) ? body.senders : [],
      idleRotateAt: typeof body.idleRotateAt === "number" && Number.isFinite(body.idleRotateAt) ? body.idleRotateAt : null,
      printers: Array.isArray(body.printers) ? body.printers : [],
    };
  } catch {
    return { count: 0, senders: [], idleRotateAt: null, printers: [] };
  }
}

export function sanitizePrinters(raw: unknown): HostPrinterOption[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const clean: HostPrinterOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawName = typeof rec.name === "string"
      ? rec.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim()
      : "";
    if (!rawName || [...rawName].length > 80) continue;
    const key = rawName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const status = typeof rec.status === "string"
      ? rec.status.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 40) || null
      : null;
    clean.push({
      name: rawName,
      isDefault: Boolean(rec.isDefault),
      status,
    });
    if (clean.length >= 20) break;
  }
  return clean;
}

export async function updateHostPrinters(
  request: Request,
  env: Env,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const auth = await authenticatePrinterHost(request, env, now);
  if (!auth) return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);
  const body = await readJsonObject(request);
  const printers = sanitizePrinters(body?.printers);
  if (!printers) {
    return errorResponse("INVALID_REQUEST", "Danh sách máy in không hợp lệ.", 400);
  }
  if (env.PRINT_HUB) {
    const stub = env.PRINT_HUB.get(env.PRINT_HUB.idFromName(auth.hostId));
    await stub.fetch("https://hub.internal/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: "all",
        setPrinters: printers,
        event: { type: "host:printers", printers },
      }),
    }).catch(() => undefined);
  }
  return jsonResponse({ printers });
}

async function loadPrinterOverview(env: Env, auth: PrinterAuth, now: number, ctx?: ExecutionContext) {
  const expired = await env.DB.prepare(
    "SELECT * FROM print_jobs WHERE host_id = ? AND expires_at <= ? LIMIT 50",
  ).bind(auth.hostId, now).all<JobRow>();
  for (const job of expired.results) {
    await purgeExpiredJob(env, job, now, ctx);
  }
  const vietnamOffsetSeconds = 7 * 60 * 60;
  const dayStart = Math.floor((now + vietnamOffsetSeconds) / 86_400) * 86_400 - vietnamOffsetSeconds;
  const [counts, rows, hubState] = await Promise.all([
    env.DB.prepare(
      `SELECT
        SUM(CASE WHEN status = 'QUEUED' THEN 1 ELSE 0 END) AS queued,
        SUM(CASE WHEN status IN ('FAILED', 'UNCERTAIN') THEN 1 ELSE 0 END) AS attention,
        SUM(CASE WHEN status = 'COMPLETED' AND completed_at >= ? THEN 1 ELSE 0 END) AS "completedToday"
       FROM print_jobs
       WHERE host_id = ? AND expires_at > ?`,
    ).bind(dayStart, auth.hostId, now).first<{ queued: number | null; attention: number | null; completedToday: number | null }>(),
    env.DB.prepare(
      "SELECT * FROM print_jobs WHERE host_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 50",
    ).bind(auth.hostId, now).all<JobRow>(),
    getHubSenderState(env, auth.hostId),
  ]);
  let connectedSendersList = hubState.senders;
  if (connectedSendersList.length > 0) {
    const placeholders = connectedSendersList.map(() => "?").join(", ");
    const liveDevices = await env.DB.prepare(
      `SELECT id, label, os, browser, device_type FROM devices WHERE id IN (${placeholders})`,
    ).bind(...connectedSendersList.map((s) => s.id)).all<{
      id: string;
      label: string;
      os: string | null;
      browser: string | null;
      device_type: ConnectedSenderInfo["deviceType"];
    }>();
    const byId = new Map(liveDevices.results.map((d) => [d.id, d]));
    connectedSendersList = connectedSendersList.map((item) => {
      const fresh = byId.get(item.id);
      return fresh
        ? { ...item, label: fresh.label, os: fresh.os, browser: fresh.browser, deviceType: fresh.device_type }
        : item;
    });
  }
  return {
    code: auth.code,
    hostName: auth.holderHost,
    leaseExpiresAt: auth.leaseExpiresAt,
    queued: counts?.queued ?? 0,
    attention: counts?.attention ?? 0,
    completedToday: counts?.completedToday ?? 0,
    connectedSenders: hubState.count,
    senders: connectedSendersList,
    idleRotateAt: hubState.idleRotateAt,
    printers: hubState.printers,
    jobs: rows.results.map(publicJob),
  };
}

export async function printerQueue(request: Request, env: Env, now = Math.floor(Date.now() / 1000), ctx?: ExecutionContext): Promise<Response> {
  const auth = await authenticatePrinterHost(request, env, now);
  if (!auth) return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);
  return jsonResponse(await loadPrinterOverview(env, auth, now, ctx));
}

export async function syncPrinter(
  request: Request,
  env: Env,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  const auth = await authenticatePrinterHost(request, env, now);
  if (!auth) return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);

  let claimedJob: ReturnType<typeof publicJob> | null = null;
  const active = await env.DB.prepare(
    "SELECT id FROM print_jobs WHERE host_id = ? AND status IN ('CLAIMED', 'PRINTING') AND expires_at > ? LIMIT 1",
  ).bind(auth.hostId, now).first<{ id: string }>();
  if (!active) {
    const claimed = await transitionJob(env, { kind: "claim", now, printerTokenHash: auth.tokenHash, hostId: auth.hostId });
    if (claimed.kind === "ok") {
      claimedJob = publicJob(claimed.job);
      notifyHub(env, auth.hostId, {
        target: "device",
        deviceId: claimed.job.sender_session_id,
        event: { type: "job:updated", jobId: claimed.job.id, status: claimed.job.status },
      }, ctx);
    }
  }
  const overview = await loadPrinterOverview(env, auth, now, ctx);
  return jsonResponse({ ...overview, claimedJob });
}

const allowedPrinterStatuses = new Set(["PRINTING", "COMPLETED", "FAILED", "UNCERTAIN"]);

export async function updatePrinterJobStatus(
  request: Request,
  env: Env,
  id: string,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  const auth = await authenticatePrinterHost(request, env, now);
  if (!auth) {
    return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);
  }
  const body = await readJsonObject(request);
  if (!body || typeof body.status !== "string" || !allowedPrinterStatuses.has(body.status)) {
    return errorResponse("INVALID_REQUEST", "Trạng thái lệnh in không hợp lệ.", 400);
  }
  const job = await findJob(env, id);
  if (!job || job.host_id !== auth.hostId) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  const result = await transitionJob(env, {
    kind: "move",
    jobId: id,
    to: body.status as JobRow["status"],
    now,
    printerTokenHash: auth.tokenHash,
  });
  if (result.kind === "expired") return errorResponse("JOB_EXPIRED", "Lệnh in đã hết hạn.", 410);
  if (result.kind === "not_found") return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  if (result.kind !== "ok") return errorResponse("JOB_CONFLICT", "Không thể đổi trạng thái lệnh in.", 409);
  if (result.job.status === "COMPLETED" || result.job.status === "CANCELLED") {
    await deleteJobFile(env, result.job, now).catch(() => {
      console.error(JSON.stringify({ level: "error", code: "JOB_FILE_DELETE_DEFERRED" }));
    });
  }
  notifyHub(env, auth.hostId, {
    target: "device",
    deviceId: result.job.sender_session_id,
    event: { type: "job:updated", jobId: result.job.id, status: result.job.status },
  }, ctx);
  return jsonResponse({ job: publicJob(result.job) });
}

export async function printerJobFile(
  request: Request,
  env: Env,
  id: string,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  const auth = await authenticatePrinterHost(request, env, now);
  if (!auth) {
    return errorResponse("UNAUTHORIZED", "Phiên máy chủ đã hết hạn.", 401);
  }
  const job = await findJob(env, id);
  if (!job || job.host_id !== auth.hostId) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  if (job.expires_at <= now) {
    await purgeExpiredJob(env, job, now, ctx);
    return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 5 phút.", 410);
  }
  if (job.status !== "CLAIMED" && job.status !== "PRINTING" && job.status !== "UNCERTAIN") {
    return errorResponse("JOB_CONFLICT", "Lệnh chưa được máy chủ nhận.", 409);
  }
  const forceDownload = new URL(request.url).searchParams.get("download") === "1";
  return buildJobFileResponse(env, job, forceDownload);
}
