import { detectPrintFileType, isBrowserPrintable } from "../shared/magic";
import type { JobStatus } from "../shared/domain";
import { errorResponse, jsonResponse, securityHeaders } from "./http";
import { notifyHub } from "./hub";
import { normalizePairCode } from "./pair-codes";
import { hashToken, newId } from "./security";
import { transitionJob } from "./state";
import { JOB_TTL_SECONDS, type Env, type JobRow, type DevicePrincipal, type PrinterHostRow } from "./types";
import { getFileStorage, type FileStorage } from "./file-storage";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;

export interface PrintSettings {
  printerName?: string;
  paperSize: "A3" | "A4" | "A5" | "Letter" | "Legal";
  pageRange: "all" | "odd" | "even" | "custom";
  pageRangeText: string;
  pagesPerSheet: 1 | 2 | 4 | 6 | 9;
  margin: "default" | "none" | "minimum" | "custom";
  marginMm: number;
  scaleMode: "default" | "fit-printable" | "fit-page" | "custom";
  scalePercent: number;
  duplex: "one-sided" | "long-edge" | "short-edge";
}

interface PrintOptions {
  copies: number;
  paperSize: "A4" | "Letter";
  orientation: "PORTRAIT" | "LANDSCAPE";
  colorMode: "MONO" | "COLOR";
  printSettings: PrintSettings;
}

export interface PublicJob {
  id: string;
  hostName: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  copies: number;
  paperSize: string;
  orientation: string;
  colorMode: string;
  printSettings: PrintSettings;
  status: JobStatus;
  attemptCount: number;
  createdAt: number;
  expiresAt: number;
  claimedAt: number | null;
  leaseExpiresAt: number | null;
}

const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  paperSize: "A4",
  pageRange: "all",
  pageRangeText: "",
  pagesPerSheet: 1,
  margin: "default",
  marginMm: 10,
  scaleMode: "default",
  scalePercent: 100,
  duplex: "one-sided",
};

function parseStoredPrintSettings(raw: string | null | undefined, fallbackPaperSize: string): PrintSettings {
  const base: PrintSettings = {
    ...DEFAULT_PRINT_SETTINGS,
    paperSize: fallbackPaperSize === "Letter" ? "Letter" : "A4",
  };
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<PrintSettings>;
    return {
      ...base,
      ...(parsed && typeof parsed === "object" ? parsed : {}),
    };
  } catch {
    return base;
  }
}

export function publicJob(job: JobRow): PublicJob {
  const printSettings = parseStoredPrintSettings(job.print_settings, job.paper_size);
  return {
    id: job.id,
    hostName: job.host_name,
    fileName: job.file_name,
    contentType: job.content_type,
    sizeBytes: job.size_bytes,
    copies: job.copies,
    paperSize: printSettings.paperSize,
    orientation: job.orientation,
    colorMode: job.color_mode,
    printSettings,
    status: job.status,
    attemptCount: job.attempt_count,
    createdAt: job.created_at,
    expiresAt: job.expires_at,
    claimedAt: job.claimed_at,
    leaseExpiresAt: job.lease_expires_at,
  };
}

function safeFileName(name: string, extension: string): string {
  const cleaned = (name.split(/[\\/]/).pop() ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .trim()
    .slice(0, 200);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return `document.${extension}`;
  }
  return cleaned;
}

const EXTENDED_PAPERS = new Set(["A3", "A4", "A5", "Letter", "Legal"]);
const PAGE_RANGES = new Set(["all", "odd", "even", "custom"]);
const PAGES_PER_SHEET = new Set([1, 2, 4, 6, 9]);
const MARGINS = new Set(["default", "none", "minimum", "custom"]);
const SCALE_MODES = new Set(["default", "fit-printable", "fit-page", "custom"]);
const DUPLEX_MODES = new Set(["one-sided", "long-edge", "short-edge"]);

function parseOptions(form: Record<string, unknown>): PrintOptions | null {
  const copies = Number(form.copies);
  const rawPaperSize = form.paperSize;
  const orientation = form.orientation;
  const colorMode = form.colorMode;
  if (!Number.isInteger(copies) || copies < 1 || copies > 99) return null;
  if (typeof rawPaperSize !== "string" || !EXTENDED_PAPERS.has(rawPaperSize)) return null;
  if (orientation !== "PORTRAIT" && orientation !== "LANDSCAPE") return null;
  if (colorMode !== "MONO" && colorMode !== "COLOR") return null;

  const extra = (form.printSettings && typeof form.printSettings === "object" && !Array.isArray(form.printSettings)
    ? form.printSettings
    : {}) as Record<string, unknown>;
  const pageRange = typeof extra.pageRange === "string" && PAGE_RANGES.has(extra.pageRange)
    ? (extra.pageRange as PrintSettings["pageRange"])
    : "all";
  const pageRangeText = pageRange === "custom" && typeof extra.pageRangeText === "string"
    ? extra.pageRangeText.replace(/[^\d,\s-]/g, "").trim().slice(0, 64)
    : "";
  if (pageRange === "custom" && !pageRangeText) return null;

  const rawPps = extra.pagesPerSheet === undefined ? 1 : Number(extra.pagesPerSheet);
  if (!PAGES_PER_SHEET.has(rawPps)) return null;

  const margin = typeof extra.margin === "string" && MARGINS.has(extra.margin)
    ? (extra.margin as PrintSettings["margin"])
    : "default";
  const rawMarginMm = extra.marginMm === undefined ? 10 : Number(extra.marginMm);
  if (!Number.isFinite(rawMarginMm) || rawMarginMm < 0 || rawMarginMm > 50) return null;

  const scaleMode = typeof extra.scaleMode === "string" && SCALE_MODES.has(extra.scaleMode)
    ? (extra.scaleMode as PrintSettings["scaleMode"])
    : "default";
  const rawScalePercent = extra.scalePercent === undefined ? 100 : Number(extra.scalePercent);
  if (!Number.isInteger(rawScalePercent) || rawScalePercent < 25 || rawScalePercent > 200) return null;

  const duplex = typeof extra.duplex === "string" && DUPLEX_MODES.has(extra.duplex)
    ? (extra.duplex as PrintSettings["duplex"])
    : "one-sided";
  const printerName = typeof extra.printerName === "string"
    ? extra.printerName.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 80) || undefined
    : undefined;

  const legacyPaperSize: "A4" | "Letter" = rawPaperSize === "Letter" || rawPaperSize === "Legal" ? "Letter" : "A4";
  return {
    copies,
    paperSize: legacyPaperSize,
    orientation,
    colorMode,
    printSettings: {
      ...(printerName ? { printerName } : {}),
      paperSize: rawPaperSize as PrintSettings["paperSize"],
      pageRange,
      pageRangeText,
      pagesPerSheet: rawPps as PrintSettings["pagesPerSheet"],
      margin,
      marginMm: Math.round(rawMarginMm),
      scaleMode,
      scalePercent: rawScalePercent,
      duplex,
    },
  };
}

const BASE64_TABLE = (() => {
  const table = new Int8Array(128).fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let index = 0; index < alphabet.length; index += 1) {
    table[alphabet.charCodeAt(index)] = index;
  }
  return table;
})();

function decodeBase64Bytes(input: string): Uint8Array | "too-large" | null {
  let cleanLength = 0;
  let padding = 0;
  let seenPadding = false;
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    if (code === 32 || code === 9 || code === 10 || code === 12 || code === 13) continue;
    if (code === 61) {
      seenPadding = true;
      padding += 1;
      if (padding > 2) return null;
      cleanLength += 1;
      continue;
    }
    if (seenPadding || code >= 128 || BASE64_TABLE[code] < 0) return null;
    cleanLength += 1;
  }
  if (cleanLength === 0) return new Uint8Array(0);
  const remainder = cleanLength % 4;
  if (remainder === 1) return null;
  if (padding > 0 && remainder !== 0) return null;

  const outputLength = padding > 0
    ? (cleanLength / 4) * 3 - padding
    : Math.floor(cleanLength / 4) * 3 + (remainder === 2 ? 1 : remainder === 3 ? 2 : 0);
  if (outputLength > MAX_FILE_BYTES) return "too-large";

  const output = new Uint8Array(outputLength);
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    if (code === 32 || code === 9 || code === 10 || code === 12 || code === 13 || code === 61) continue;
    buffer = (buffer << 6) | BASE64_TABLE[code];
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output[outIndex] = (buffer >> bits) & 0xff;
      outIndex += 1;
    }
  }
  return output;
}

async function digestHex(bytes: Uint8Array): Promise<string> {
  const input = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : bytes.slice().buffer;
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function findIdempotentJob(env: Env, sessionId: string, key: string): Promise<JobRow | null> {
  return env.DB.prepare(
    "SELECT * FROM print_jobs WHERE sender_session_id = ? AND idempotency_key = ? LIMIT 1",
  ).bind(sessionId, key).first<JobRow>();
}

async function readUpload(request: Request): Promise<Record<string, unknown> | "too-large" | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 131072) {
        await reader.cancel();
        return "too-large";
      }
      parts.push(decoder.decode(part.value, { stream: true }));
    }
    parts.push(decoder.decode());
    const text = parts.join("");
    parts.length = 0;
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
  finally { reader.releaseLock(); }
}

export async function createJob(
  request: Request,
  env: Env,
  sender: DevicePrincipal,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
  if (!IDEMPOTENCY_PATTERN.test(idempotencyKey)) {
    return errorResponse("INVALID_IDEMPOTENCY_KEY", "Mã gửi lặp không hợp lệ.", 400);
  }
  const declaredLength = Number(request.headers.get("Content-Length") ?? 0);
  if (declaredLength > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 131_072) {
    return errorResponse("FILE_TOO_LARGE", "Tệp vượt quá giới hạn 20 MB.", 413);
  }

  const form = await readUpload(request);
  if (form === "too-large") {
    return errorResponse("FILE_TOO_LARGE", "Tệp vượt quá giới hạn 20 MB.", 413);
  }
  if (!form) {
    return errorResponse("INVALID_REQUEST", "Dữ liệu gửi lên không hợp lệ, vui lòng thử lại.", 400);
  }
  const options = parseOptions(form);
  if (!options || typeof form.fileName !== "string" || form.fileName.length > 512 || typeof form.fileBase64 !== "string") {
    return errorResponse("INVALID_REQUEST", "Tệp hoặc tùy chọn in không hợp lệ.", 422);
  }
  if (form.fileBase64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 256) {
    return errorResponse("FILE_TOO_LARGE", "Tệp vượt quá giới hạn 20 MB.", 413);
  }
  const bytes = decodeBase64Bytes(form.fileBase64);
  form.fileBase64 = "";
  if (bytes === "too-large") return errorResponse("FILE_TOO_LARGE", "Tệp vượt quá giới hạn 20 MB.", 413);
  if (!bytes) return errorResponse("INVALID_REQUEST", "Nội dung tệp không hợp lệ.", 422);
  if (!bytes.length) return errorResponse("EMPTY_FILE", "Tệp không có nội dung.", 422);

  const fileType = detectPrintFileType(bytes.subarray(0, 16), form.fileName);
  if (!fileType) return errorResponse("EMPTY_FILE", "Tệp không có nội dung.", 422);

  const hostCode = normalizePairCode(form.hostCode);
  if (!hostCode) {
    return errorResponse("INVALID_HOST_CODE", "Mã máy chủ phải gồm 6 ký tự chữ và số.", 422);
  }
  const host = await env.DB.prepare(
    "SELECT id, host_name, lease_expires_at FROM printer_hosts WHERE code = ? LIMIT 1",
  ).bind(hostCode).first<Pick<PrinterHostRow, "id" | "host_name" | "lease_expires_at">>();
  if (!host) {
    return errorResponse("HOST_NOT_FOUND", "Không tìm thấy máy chủ với mã này.", 404);
  }
  if (host.lease_expires_at <= now) {
    return errorResponse("HOST_OFFLINE", "Máy chủ hiện không hoạt động. Hãy kiểm tra màn hình Máy chủ.", 409);
  }

  const fileName = safeFileName(form.fileName, fileType.extension);
  const fileHash = await digestHex(bytes);
  const payloadHash = await hashToken(JSON.stringify({ fileHash, fileName, hostId: host.id, ...options }));
  const existing = await findIdempotentJob(env, sender.id, idempotencyKey);
  if (existing) {
    if (existing.payload_hash !== payloadHash) {
      return errorResponse("IDEMPOTENCY_CONFLICT", "Yêu cầu bị trùng mã với một tệp khác, vui lòng bấm gửi lại.", 409);
    }
    if (existing.expires_at <= now) return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 5 phút.", 410);
    return jsonResponse({ job: publicJob(existing) });
  }

  const id = newId();
  const expiresAt = now + JOB_TTL_SECONDS;
  const fileKey = `jobs/${String(expiresAt).padStart(10, "0")}/${id}`;
  let fileStorage: FileStorage;
  try {
    fileStorage = getFileStorage(env);
  } catch {
    return errorResponse("STORAGE_UNAVAILABLE", "Không thể lưu tệp tạm thời.", 503);
  }
  try {
    await fileStorage.put(fileKey, bytes, fileType.contentType);
  } catch {
    return errorResponse("STORAGE_UNAVAILABLE", "Không thể lưu tệp tạm thời.", 503);
  }

  let job: JobRow | null = null;
  try {
    job = await env.DB.prepare(
      `INSERT INTO print_jobs (
        id, sender_session_id, idempotency_key, payload_hash, host_name, file_key, file_name,
        content_type, size_bytes, copies, paper_size, orientation, color_mode, status,
        created_at, expires_at, device_id, host_id, print_settings
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?, ?, ?)
      RETURNING *`,
    ).bind(
      id, sender.id, idempotencyKey, payloadHash, sender.label, fileKey, fileName,
      fileType.contentType, bytes.length, options.copies, options.paperSize, options.orientation,
      options.colorMode, now, expiresAt, sender.id, host.id, JSON.stringify(options.printSettings),
    ).first<JobRow>();
  } catch {
    await fileStorage.delete(fileKey).catch(() => {
      console.error(JSON.stringify({ level: "error", code: "ORPHAN_FILE_CLEANUP_FAILED" }));
    });
    let concurrent: JobRow | null;
    try {
      concurrent = await findIdempotentJob(env, sender.id, idempotencyKey);
    } catch {
      return errorResponse("STORAGE_UNAVAILABLE", "Không thể tạo lệnh in.", 503);
    }
    if (concurrent?.payload_hash === payloadHash && concurrent.expires_at > now) {
      return jsonResponse({ job: publicJob(concurrent) });
    }
    if (concurrent) return errorResponse("IDEMPOTENCY_CONFLICT", "Mã gửi lặp đã được dùng cho nội dung khác.", 409);
    return errorResponse("STORAGE_UNAVAILABLE", "Không thể tạo lệnh in.", 503);
  }

  if (!job) {
    await fileStorage.delete(fileKey).catch(() => undefined);
    return errorResponse("INTERNAL_ERROR", "Không thể đọc lệnh vừa tạo.", 500);
  }
  notifyHub(env, host.id, {
    target: "printer",
    event: { type: "job:queued", jobId: job.id },
    schedulePurge: {
      jobId: job.id,
      expiresAt: job.expires_at,
      fileKey: job.file_key,
      senderSessionId: job.sender_session_id,
      hostId: host.id,
    },
  }, ctx);
  return jsonResponse({ job: publicJob(job) }, 201);
}

export type PurgeJobOutcome = "deleted" | "already_deleted" | "deferred";

export async function purgeExpiredJob(
  env: Env,
  job: JobRow,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<PurgeJobOutcome> {
  const wasDeleted = job.file_deleted_at !== null;
  if (!wasDeleted) {
    try {
      await deleteJobFile(env, job, now);
    } catch {
      console.error(JSON.stringify({ level: "error", code: "JOB_FILE_DELETE_DEFERRED", jobId: job.id }));
      await env.DB.prepare(
        "UPDATE print_jobs SET status = 'EXPIRED', lease_expires_at = NULL WHERE id = ? AND status <> 'EXPIRED'",
      ).bind(job.id).run().catch(() => undefined);
      return "deferred";
    }
  }
  await env.DB.prepare("DELETE FROM print_jobs WHERE id = ?").bind(job.id).run();
  notifyHub(env, job.host_id, {
    target: "printer",
    event: { type: "job:purged", jobId: job.id },
  }, ctx);
  notifyHub(env, job.host_id, {
    target: "device",
    deviceId: job.sender_session_id,
    event: { type: "job:purged", jobId: job.id },
  }, ctx);
  return wasDeleted ? "already_deleted" : "deleted";
}

export async function listSenderJobs(
  env: Env,
  sender: DevicePrincipal,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  const expired = await env.DB.prepare(
    "SELECT * FROM print_jobs WHERE sender_session_id = ? AND expires_at <= ? LIMIT 50",
  ).bind(sender.id, now).all<JobRow>();
  for (const job of expired.results) {
    await purgeExpiredJob(env, job, now, ctx);
  }
  const rows = await env.DB.prepare(
    "SELECT * FROM print_jobs WHERE sender_session_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 100",
  ).bind(sender.id, now).all<JobRow>();
  return jsonResponse({ jobs: rows.results.map(publicJob) });
}

export async function getSenderJob(
  env: Env,
  sender: DevicePrincipal,
  id: string,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  if (!JOB_ID_PATTERN.test(id)) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  const job = await env.DB.prepare(
    "SELECT * FROM print_jobs WHERE id = ? AND sender_session_id = ? LIMIT 1",
  ).bind(id, sender.id).first<JobRow>();
  if (!job) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  if (job.expires_at <= now) {
    await purgeExpiredJob(env, job, now, ctx);
    return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 5 phút.", 410);
  }
  return jsonResponse({ job: publicJob(job) });
}

export async function getSenderJobFile(
  env: Env,
  sender: DevicePrincipal,
  id: string,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
  forceDownload = false,
): Promise<Response> {
  if (!JOB_ID_PATTERN.test(id)) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  const job = await env.DB.prepare(
    "SELECT * FROM print_jobs WHERE id = ? AND sender_session_id = ? LIMIT 1",
  ).bind(id, sender.id).first<JobRow>();
  if (!job) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  if (job.expires_at <= now) {
    await purgeExpiredJob(env, job, now, ctx);
    return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 5 phút.", 410);
  }
  if (job.file_deleted_at !== null || job.status === "COMPLETED" || job.status === "CANCELLED" || job.status === "EXPIRED") {
    return errorResponse("FILE_GONE", "Tệp tạm thời không còn tồn tại.", 410);
  }
  return buildJobFileResponse(env, job, forceDownload);
}

export async function buildJobFileResponse(env: Env, job: JobRow, forceDownload = false): Promise<Response> {
  let file: ReadableStream<Uint8Array> | null;
  try {
    file = await getFileStorage(env).get(job.file_key);
  } catch {
    return errorResponse("STORAGE_UNAVAILABLE", "Không thể đọc tệp tạm thời.", 503);
  }
  if (!file) return errorResponse("FILE_GONE", "Tệp tạm thời không còn tồn tại.", 410);

  const dispositionType = !forceDownload && isBrowserPrintable(job.content_type) ? "inline" : "attachment";
  const encodedFileName = encodeURIComponent(job.file_name).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const headers = new Headers({
    ...securityHeaders,
    "Content-Type": job.content_type,
    "Content-Length": String(job.size_bytes),
    "Content-Disposition": `${dispositionType}; filename*=UTF-8''${encodedFileName}`,
    "Cache-Control": "no-store, private, max-age=0",
    "X-Frame-Options": "SAMEORIGIN",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  return new Response(file, { headers });
}

export async function cancelSenderJob(
  env: Env,
  sender: DevicePrincipal,
  id: string,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
): Promise<Response> {
  if (!JOB_ID_PATTERN.test(id)) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  const current = await env.DB.prepare(
    "SELECT * FROM print_jobs WHERE id = ? AND sender_session_id = ? LIMIT 1",
  ).bind(id, sender.id).first<JobRow>();
  if (!current) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  const result = await transitionJob(env, { kind: "move", jobId: id, to: "CANCELLED", now });
  if (result.kind === "expired") return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 5 phút.", 410);
  if (result.kind !== "ok") return errorResponse("JOB_CONFLICT", "Không thể hủy lệnh đang được xử lý.", 409);
  await deleteJobFile(env, result.job, now).catch(() => {
    console.error(JSON.stringify({ level: "error", code: "JOB_FILE_DELETE_DEFERRED" }));
  });
  notifyHub(env, result.job.host_id, {
    target: "printer",
    event: { type: "job:updated", jobId: result.job.id, status: "CANCELLED" },
  }, ctx);
  return jsonResponse({ job: publicJob(result.job) });
}

export async function findJob(env: Env, id: string): Promise<JobRow | null> {
  if (!JOB_ID_PATTERN.test(id)) return null;
  return env.DB.prepare("SELECT * FROM print_jobs WHERE id = ? LIMIT 1").bind(id).first<JobRow>();
}

export async function deleteJobFile(env: Env, job: JobRow, now = Math.floor(Date.now() / 1000)): Promise<void> {
  if (job.file_deleted_at !== null) return;
  await getFileStorage(env).delete(job.file_key);
  await env.DB.prepare("UPDATE print_jobs SET file_deleted_at = ? WHERE id = ? AND file_deleted_at IS NULL")
    .bind(now, job.id)
    .run();
}
