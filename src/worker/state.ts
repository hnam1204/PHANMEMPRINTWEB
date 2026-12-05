import { canTransition, type JobStatus } from "../shared/domain";
import { JOB_LEASE_SECONDS, MAX_CLAIM_ATTEMPTS, type Env, type JobRow } from "./types";

export type TransitionResult =
  | { kind: "ok"; job: JobRow }
  | { kind: "empty" | "not_found" | "expired" | "conflict" };

type ClaimRequest = { kind: "claim"; now: number; printerTokenHash: string };
type MoveRequest = { kind: "move"; jobId: string; to: JobStatus; now: number; printerTokenHash?: string };

/** Mọi lần đổi trạng thái đi qua đây; claim là một UPDATE ... RETURNING duy nhất để tránh hai máy nhận cùng lệnh. */
export async function transitionJob(env: Env, request: ClaimRequest | MoveRequest): Promise<TransitionResult> {
  if (request.kind === "claim") {
    const now = request.now;
    const job = await env.DB.prepare(
      `UPDATE print_jobs
       SET status = 'CLAIMED', attempt_count = attempt_count + 1, claimed_at = ?, lease_expires_at = ?
       WHERE id = (
         SELECT id FROM print_jobs
         WHERE status = 'QUEUED' AND expires_at > ? AND attempt_count < ?
         ORDER BY created_at, id LIMIT 1
       )
       AND EXISTS (
         SELECT 1 FROM printer_lock JOIN devices ON devices.id = printer_lock.holder_device_id
         WHERE singleton = 1 AND printer_lock.token_hash = ? AND lease_expires_at > ? AND devices.printer_paired = 1
       )
       RETURNING *`,
    ).bind(now, now + JOB_LEASE_SECONDS, now, MAX_CLAIM_ATTEMPTS, request.printerTokenHash, now).first<JobRow>();
    return job ? { kind: "ok", job } : { kind: "empty" };
  }

  const current = await env.DB.prepare(
    "SELECT id, status, expires_at, lease_expires_at FROM print_jobs WHERE id = ? LIMIT 1",
  ).bind(request.jobId).first<Pick<JobRow, "id" | "status" | "expires_at" | "lease_expires_at">>();
  if (!current) return { kind: "not_found" };
  if (request.to !== "EXPIRED" && current.expires_at <= request.now) return { kind: "expired" };
  if (!canTransition(current.status, request.to)) return { kind: "conflict" };
  if (request.to === "QUEUED" && (current.lease_expires_at === null || current.lease_expires_at > request.now)) {
    return { kind: "conflict" };
  }
  if (request.to === "FAILED" && !request.printerTokenHash &&
    (current.status !== "CLAIMED" || current.lease_expires_at === null || current.lease_expires_at > request.now)) {
    return { kind: "conflict" };
  }
  if (request.to === "UNCERTAIN" && current.status !== "PRINTING") return { kind: "conflict" };
  if (request.to === "UNCERTAIN" && !request.printerTokenHash &&
    (current.lease_expires_at === null || current.lease_expires_at > request.now)) {
    return { kind: "conflict" };
  }
  if (request.to === "PRINTING" && (!request.printerTokenHash || current.lease_expires_at === null || current.lease_expires_at <= request.now)) {
    return { kind: "conflict" };
  }
  if (request.to === "COMPLETED" && (!request.printerTokenHash || (current.status !== "PRINTING" && current.status !== "UNCERTAIN"))) {
    return { kind: "conflict" };
  }

  const hasPrinterAuth = request.printerTokenHash ? 1 : 0;
  const job = await env.DB.prepare(
    `UPDATE print_jobs
     SET status = ?,
         claimed_at = CASE WHEN ? = 'QUEUED' THEN NULL ELSE claimed_at END,
         lease_expires_at = CASE WHEN ? = 'PRINTING' THEN lease_expires_at ELSE NULL END,
         completed_at = CASE WHEN ? = 'COMPLETED' THEN ? ELSE completed_at END
     WHERE id = ? AND status = ? AND (? = 'EXPIRED' OR expires_at > ?)
       AND (? <> 'PRINTING' OR lease_expires_at > ?)
       AND (? <> 'QUEUED' OR (lease_expires_at IS NOT NULL AND lease_expires_at <= ?))
       AND (? <> 'UNCERTAIN' OR ? = 1 OR (lease_expires_at IS NOT NULL AND lease_expires_at <= ?))
       AND (? = 0 OR EXISTS (
         SELECT 1 FROM printer_lock JOIN devices ON devices.id = printer_lock.holder_device_id
         WHERE singleton = 1 AND printer_lock.token_hash = ? AND printer_lock.lease_expires_at > ? AND devices.printer_paired = 1
       ))
     RETURNING *`,
  ).bind(
    request.to,
    request.to,
    request.to,
    request.to,
    request.now,
    request.jobId,
    current.status,
    request.to,
    request.now,
    request.to,
    request.now,
    request.to,
    request.now,
    request.to,
    hasPrinterAuth,
    request.now,
    hasPrinterAuth,
    request.printerTokenHash ?? "",
    request.now,
  ).first<JobRow>();
  return job ? { kind: "ok", job } : { kind: "conflict" };
}
