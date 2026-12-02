import type { JobStatus } from "../shared/domain";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  PRINTER_ADMIN_CODE?: string;
}

export interface SenderSessionRow {
  id: string;
  token_hash: string;
  host_name: string;
  created_at: number;
  expires_at: number;
}

export interface JobRow {
  id: string;
  sender_session_id: string;
  idempotency_key: string;
  payload_hash: string;
  host_name: string;
  file_key: string;
  file_name: string;
  content_type: string;
  size_bytes: number;
  copies: number;
  paper_size: string;
  orientation: string;
  color_mode: string;
  status: JobStatus;
  attempt_count: number;
  created_at: number;
  expires_at: number;
  claimed_at: number | null;
  lease_expires_at: number | null;
  completed_at: number | null;
  file_deleted_at: number | null;
}

export interface SenderPrincipal {
  id: string;
  hostName: string;
}

export const JOB_TTL_SECONDS = 20 * 60;
export const SENDER_SESSION_TTL_SECONDS = 12 * 60 * 60;
export const PRINTER_LEASE_SECONDS = 90;
export const JOB_LEASE_SECONDS = 60;
export const MAX_CLAIM_ATTEMPTS = 3;
