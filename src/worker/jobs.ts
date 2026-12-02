import { detectPrintFileType } from "../shared/magic";
import type { JobStatus } from "../shared/domain";
import { errorResponse, jsonResponse } from "./http";
import { hashToken, newId } from "./security";
import { transitionJob } from "./state";
import { JOB_TTL_SECONDS, type Env, type JobRow, type DevicePrincipal } from "./types";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;

interface PrintOptions {
  copies: number;
  paperSize: "A4" | "Letter";
  orientation: "PORTRAIT" | "LANDSCAPE";
  colorMode: "MONO" | "COLOR";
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
  status: JobStatus;
  attemptCount: number;
  createdAt: number;
  expiresAt: number;
  claimedAt: number | null;
  leaseExpiresAt: number | null;
}

export function publicJob(job: JobRow): PublicJob {
  return {
    id: job.id,
    hostName: job.host_name,
    fileName: job.file_name,
    contentType: job.content_type,
    sizeBytes: job.size_bytes,
    copies: job.copies,
    paperSize: job.paper_size,
    orientation: job.orientation,
    colorMode: job.color_mode,
    status: job.status,
    attemptCount: job.attempt_count,
    createdAt: job.created_at,
    expiresAt: job.expires_at,
    claimedAt: job.claimed_at,
    leaseExpiresAt: job.lease_expires_at,
  };
}

function safeFileName(name: string, extension: string): string {
  const basename = name.split(/[\\/]/).pop() ?? "";
  const stem = basename
    .replace(/\.[^.]*$/, "")
    .replace(/[^\p{L}\p{N} _.-]/gu, "_")
    .trim()
    .slice(0, 80);
  return `${stem || "document"}.${extension}`;
}

function parseOptions(form: Record<string, unknown>): PrintOptions | null {
  const copies = Number(form.copies);
  const paperSize = form.paperSize;
  const orientation = form.orientation;
  const colorMode = form.colorMode;
  if (!Number.isInteger(copies) || copies < 1 || copies > 99) return null;
  if (paperSize !== "A4" && paperSize !== "Letter") return null;
  if (orientation !== "PORTRAIT" && orientation !== "LANDSCAPE") return null;
  if (colorMode !== "MONO" && colorMode !== "COLOR") return null;
  return { copies, paperSize, orientation, colorMode };
}

async function digestHex(bytes: Uint8Array): Promise<string> {
  const ownedBytes = new Uint8Array(bytes.byteLength);
  ownedBytes.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", ownedBytes.buffer);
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
  let text = "";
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
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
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
    return errorResponse("INVALID_REQUEST", "Không đọc được biểu mẫu gửi tệp.", 400);
  }
  const options = parseOptions(form);
  if (!options || typeof form.fileName !== "string" || form.fileName.length > 512 || typeof form.fileBase64 !== "string") {
    return errorResponse("INVALID_REQUEST", "Tệp hoặc tùy chọn in không hợp lệ.", 422);
  }
  if (form.fileBase64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) return errorResponse("FILE_TOO_LARGE", "Tệp vượt quá giới hạn 20 MB.", 413);
  let bytes: Uint8Array;
  try {
    const binary = atob(form.fileBase64);
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  } catch { return errorResponse("INVALID_REQUEST", "Nội dung tệp không hợp lệ.", 422); }
  if (!bytes.length) return errorResponse("EMPTY_FILE", "Tệp không có nội dung.", 422);
  if (bytes.length > MAX_FILE_BYTES) return errorResponse("FILE_TOO_LARGE", "Tệp vượt quá giới hạn 20 MB.", 413);

  const fileType = detectPrintFileType(bytes.subarray(0, 16));
  if (!fileType) return errorResponse("UNSUPPORTED_FILE", "Chỉ nhận tệp PDF, JPG hoặc PNG hợp lệ.", 415);

  const fileName = safeFileName(form.fileName, fileType.extension);
  const fileHash = await digestHex(bytes);
  const payloadHash = await hashToken(JSON.stringify({ fileHash, fileName, ...options }));
  const existing = await findIdempotentJob(env, sender.id, idempotencyKey);
  if (existing) {
    if (existing.payload_hash !== payloadHash) {
      return errorResponse("IDEMPOTENCY_CONFLICT", "Mã gửi lặp đã được dùng cho nội dung khác.", 409);
    }
    if (existing.expires_at <= now) return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 20 phút.", 410);
    return jsonResponse({ job: publicJob(existing) });
  }

  const id = newId();
  const fileKey = `jobs/${id}`;
  const expiresAt = now + JOB_TTL_SECONDS;
  try {
    await env.FILES.put(fileKey, bytes, { httpMetadata: { contentType: fileType.contentType } });
  } catch {
    return errorResponse("STORAGE_UNAVAILABLE", "Không thể lưu tệp tạm thời.", 503);
  }

  try {
    await env.DB.prepare(
      `INSERT INTO print_jobs (
        id, sender_session_id, idempotency_key, payload_hash, host_name, file_key, file_name,
        content_type, size_bytes, copies, paper_size, orientation, color_mode, status,
        created_at, expires_at, device_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)`,
    ).bind(
      id, sender.id, idempotencyKey, payloadHash, sender.label, fileKey, fileName,
      fileType.contentType, bytes.length, options.copies, options.paperSize, options.orientation,
      options.colorMode, now, expiresAt, sender.id,
    ).run();
  } catch {
    const concurrent = await findIdempotentJob(env, sender.id, idempotencyKey);
    await env.FILES.delete(fileKey).catch(() => {
      console.error(JSON.stringify({ level: "error", code: "ORPHAN_FILE_CLEANUP_FAILED" }));
    });
    if (concurrent?.payload_hash === payloadHash && concurrent.expires_at > now) {
      return jsonResponse({ job: publicJob(concurrent) });
    }
    if (concurrent) return errorResponse("IDEMPOTENCY_CONFLICT", "Mã gửi lặp đã được dùng cho nội dung khác.", 409);
    return errorResponse("STORAGE_UNAVAILABLE", "Không thể tạo lệnh in.", 503);
  }

  const job = await env.DB.prepare("SELECT * FROM print_jobs WHERE id = ? LIMIT 1").bind(id).first<JobRow>();
  if (!job) {
    await env.FILES.delete(fileKey).catch(() => undefined);
    return errorResponse("INTERNAL_ERROR", "Không thể đọc lệnh vừa tạo.", 500);
  }
  return jsonResponse({ job: publicJob(job) }, 201);
}

export async function listSenderJobs(env: Env, sender: DevicePrincipal): Promise<Response> {
  const rows = await env.DB.prepare(
    "SELECT * FROM print_jobs WHERE sender_session_id = ? ORDER BY created_at DESC LIMIT 100",
  ).bind(sender.id).all<JobRow>();
  return jsonResponse({ jobs: rows.results.map(publicJob) });
}

export async function getSenderJob(
  env: Env,
  sender: DevicePrincipal,
  id: string,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  if (!JOB_ID_PATTERN.test(id)) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  const job = await env.DB.prepare(
    "SELECT * FROM print_jobs WHERE id = ? AND sender_session_id = ? LIMIT 1",
  ).bind(id, sender.id).first<JobRow>();
  if (!job) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  if (job.expires_at <= now) {
    if (job.status !== "COMPLETED" && job.status !== "CANCELLED" && job.status !== "EXPIRED") {
      await transitionJob(env, { kind: "move", jobId: id, to: "EXPIRED", now });
    }
    await deleteJobFile(env, job, now);
    return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 20 phút.", 410);
  }
  return jsonResponse({ job: publicJob(job) });
}

export async function cancelSenderJob(
  env: Env,
  sender: DevicePrincipal,
  id: string,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  if (!JOB_ID_PATTERN.test(id)) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  const current = await env.DB.prepare(
    "SELECT * FROM print_jobs WHERE id = ? AND sender_session_id = ? LIMIT 1",
  ).bind(id, sender.id).first<JobRow>();
  if (!current) return errorResponse("NOT_FOUND", "Không tìm thấy lệnh in.", 404);
  const result = await transitionJob(env, { kind: "move", jobId: id, to: "CANCELLED", now });
  if (result.kind === "expired") return errorResponse("JOB_EXPIRED", "Tệp đã hết hạn sau 20 phút.", 410);
  if (result.kind !== "ok") return errorResponse("JOB_CONFLICT", "Không thể hủy lệnh đang được xử lý.", 409);
  await deleteJobFile(env, result.job, now);
  return jsonResponse({ job: publicJob(result.job) });
}

export async function findJob(env: Env, id: string): Promise<JobRow | null> {
  if (!JOB_ID_PATTERN.test(id)) return null;
  return env.DB.prepare("SELECT * FROM print_jobs WHERE id = ? LIMIT 1").bind(id).first<JobRow>();
}

export async function deleteJobFile(env: Env, job: JobRow, now = Math.floor(Date.now() / 1000)): Promise<void> {
  if (job.file_deleted_at !== null) return;
  await env.FILES.delete(job.file_key);
  await env.DB.prepare("UPDATE print_jobs SET file_deleted_at = ? WHERE id = ? AND file_deleted_at IS NULL")
    .bind(now, job.id)
    .run();
}
