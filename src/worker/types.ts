import type { JobStatus } from "../shared/domain";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  PRINTER_ADMIN_CODE?: string;
  ENVIRONMENT?: string;
  PAIR_CODE_SECRET?: string;
  PAIR_CODE_TTL_MS?: string;
  ADMIN_EMAILS?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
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

export interface DeviceRow {
  id: string;
  token_hash: string;
  seq: number;
  label: string;
  auto_label: string;
  os: string | null;
  browser: string | null;
  device_type: "desktop" | "mobile" | "tablet" | "unknown";
  printer_paired: number;
  first_email: string | null;
  first_seen: number;
  last_seen: number;
  cookie_expires_at: number;
  cookie_refreshed_at: number;
}

export interface DevicePrincipal {
  id: string;
  seq: number;
  label: string;
  autoLabel: string;
  os: string | null;
  browser: string | null;
  deviceType: DeviceRow["device_type"];
  printerPaired: boolean;
  tokenHash: string;
}

export const JOB_TTL_SECONDS = 20 * 60;
export const SENDER_SESSION_TTL_SECONDS = 12 * 60 * 60;
export const PRINTER_LEASE_SECONDS = 90;
export const JOB_LEASE_SECONDS = 60;
export const MAX_CLAIM_ATTEMPTS = 3;
