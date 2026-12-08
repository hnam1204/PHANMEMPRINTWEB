import { transitionJob } from "./state";
import { purgeExpiredJob } from "./jobs";
import { getFileStorage } from "./file-storage";
import {
  MAX_CLAIM_ATTEMPTS,
  type Env,
  type JobRow,
} from "./types";

const CLEANUP_BATCH_SIZE = 50;

export interface CleanupSummary {
  expiredJobs: number;
  expiredSenderSessions: number;
  resetPrinterLeases: number;
  recoveredClaims: number;
  uncertainPrints: number;
  deletedFiles: number;
  fileDeleteFailures: number;
}

export async function runCleanup(env: Env, now = Math.floor(Date.now() / 1000)): Promise<CleanupSummary> {
  const summary: CleanupSummary = {
    expiredJobs: 0,
    expiredSenderSessions: 0,
    resetPrinterLeases: 0,
    recoveredClaims: 0,
    uncertainPrints: 0,
    deletedFiles: 0,
    fileDeleteFailures: 0,
  };

  const expiredRows = await env.DB.prepare(
    `SELECT * FROM print_jobs
     WHERE expires_at <= ?
     ORDER BY expires_at LIMIT ?`,
  ).bind(now, CLEANUP_BATCH_SIZE).all<JobRow>();
  for (const job of expiredRows.results) {
    try {
      const outcome = await purgeExpiredJob(env, job, now);
      if (outcome === "deleted") {
        summary.expiredJobs += 1;
        summary.deletedFiles += 1;
      } else if (outcome === "already_deleted") {
        summary.expiredJobs += 1;
      } else {
        summary.fileDeleteFailures += 1;
      }
    } catch {
      summary.fileDeleteFailures += 1;
    }
  }

  const staleClaims = await env.DB.prepare(
    `SELECT id, status, expires_at, lease_expires_at, attempt_count
     FROM print_jobs
     WHERE status = 'CLAIMED' AND expires_at > ? AND lease_expires_at <= ?
     ORDER BY lease_expires_at LIMIT ?`,
  ).bind(now, now, CLEANUP_BATCH_SIZE).all<Pick<JobRow, "id" | "status" | "expires_at" | "lease_expires_at" | "attempt_count">>();
  for (const job of staleClaims.results) {
    const next = job.attempt_count >= MAX_CLAIM_ATTEMPTS ? "FAILED" : "QUEUED";
    const result = await transitionJob(env, { kind: "move", jobId: job.id, to: next, now });
    if (result.kind === "ok") summary.recoveredClaims += 1;
  }

  const stalePrinting = await env.DB.prepare(
    `SELECT id, status, expires_at, lease_expires_at
     FROM print_jobs
     WHERE status = 'PRINTING' AND expires_at > ? AND lease_expires_at <= ?
     ORDER BY lease_expires_at LIMIT ?`,
  ).bind(now, now, CLEANUP_BATCH_SIZE).all<Pick<JobRow, "id" | "status" | "expires_at" | "lease_expires_at">>();
  for (const job of stalePrinting.results) {
    const result = await transitionJob(env, { kind: "move", jobId: job.id, to: "UNCERTAIN", now });
    if (result.kind === "ok") summary.uncertainPrints += 1;
  }

  const freeLock = await env.DB.prepare(
    `UPDATE printer_lock SET host_name = NULL, token_hash = NULL, lease_expires_at = NULL, holder_device_id = NULL, holder_host = NULL, session_id = NULL
     WHERE singleton = 1 AND lease_expires_at <= ? AND token_hash IS NOT NULL RETURNING singleton`,
  ).bind(now).first<{ singleton: number }>();
  if (freeLock) summary.resetPrinterLeases = 1;

  const expiredSessions = await env.DB.prepare(
    "DELETE FROM sender_sessions WHERE expires_at <= ? RETURNING id",
  ).bind(now).all<{ id: string }>();
  summary.expiredSenderSessions = expiredSessions.results.length;
  await env.DB.prepare("DELETE FROM printer_admin_attempts WHERE window_started_at <= ?")
    .bind(now - 900)
    .run();

  const filesToDelete = await env.DB.prepare(
    `SELECT * FROM print_jobs
     WHERE file_deleted_at IS NULL
       AND (expires_at <= ? OR status IN ('COMPLETED', 'CANCELLED', 'EXPIRED'))
     ORDER BY expires_at LIMIT ?`,
  ).bind(now, CLEANUP_BATCH_SIZE).all<JobRow>();
  for (const job of filesToDelete.results) {
    try {
      await getFileStorage(env).delete(job.file_key);
      if (job.expires_at <= now || job.status === "EXPIRED") {
        await env.DB.prepare("DELETE FROM print_jobs WHERE id = ?").bind(job.id).run();
        summary.expiredJobs += 1;
      } else {
        await env.DB.prepare(
          "UPDATE print_jobs SET file_deleted_at = COALESCE(file_deleted_at, ?) WHERE id = ?",
        ).bind(now, job.id).run();
      }
      summary.deletedFiles += 1;
    } catch {
      summary.fileDeleteFailures += 1;
    }
  }

  try {
    summary.deletedFiles += await getFileStorage(env).deleteExpiredFiles(now, CLEANUP_BATCH_SIZE);
  } catch {
    summary.fileDeleteFailures += 1;
  }

  await env.DB.batch([
    env.DB.prepare("DELETE FROM pair_codes WHERE (used_at IS NOT NULL AND used_at <= ?) OR expires_at <= ?").bind(now - 604800, now - 604800),
    env.DB.prepare("DELETE FROM rate_limits WHERE COALESCE(locked_until, window_start + 3600) <= ?").bind(now),
    env.DB.prepare("DELETE FROM printer_hosts WHERE lease_expires_at < ?").bind(now - 7 * 86400),
    env.DB.prepare("DELETE FROM devices WHERE printer_paired = 0 AND last_seen < ?").bind(now - 7 * 86400),
  ]);
  return summary;
}

export default function scheduleCleanup(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
  ctx.waitUntil(runScheduledCleanup(controller, env));
}

export async function runScheduledCleanup(controller: ScheduledController, env: Env): Promise<void> {
  const summary = await runCleanup(env, Math.floor(controller.scheduledTime / 1000));
  if (Object.values(summary).some((value) => value > 0)) {
    console.info(JSON.stringify({ level: "info", code: "CLEANUP_COMPLETE", ...summary }));
  }
}
