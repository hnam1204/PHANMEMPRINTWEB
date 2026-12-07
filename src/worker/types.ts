import type { JobStatus } from "../shared/domain";

export interface Env {
  DB: D1Database;
  HYPERDRIVE?: Hyperdrive;
  PRINT_HUB?: DurableObjectNamespace;
  DATABASE_URL?: string;
  D1_TEST_MODE?: string;
  ADMIN_AUTH?: string;
  AWS_ENDPOINT_URL_S3?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_REGION?: string;
  NEON_STORAGE_BUCKET?: string;
  ASSETS: Fetcher;
  ENVIRONMENT?: string;
  PAIR_CODE_SECRET?: string;
  PAIR_CODE_TTL_MS?: string;
  ADMIN_EMAILS?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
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
  host_id?: string | null;
  print_settings?: string | null;
}

export interface HostPrinterOption {
  name: string;
  isDefault?: boolean;
  status?: string | null;
}

export interface ConnectedSenderInfo {
  id: string;
  label: string;
  os: string | null;
  browser: string | null;
  deviceType: "desktop" | "mobile" | "tablet" | "unknown";
  connectedAt: number;
}

export interface PrinterHostRow {
  id: string;
  code: string;
  device_id: string;
  host_name: string;
  token_hash: string;
  session_id: string;
  lease_expires_at: number;
  created_at: number;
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

export const JOB_TTL_SECONDS = 5 * 60;
export const HOST_IDLE_ROTATE_SECONDS = 10 * 60;
export const DEVICE_STALE_RECLAIM_SECONDS = 30 * 60;
export const MAX_TOTAL_DEVICES = 10;
export const MAX_ACTIVE_HOSTS = 1;
export const MAX_CONNECTED_SENDERS = MAX_TOTAL_DEVICES - MAX_ACTIVE_HOSTS;
export const PRINTER_LEASE_SECONDS = 90;
export const JOB_LEASE_SECONDS = 60;
export const MAX_CLAIM_ATTEMPTS = 3;
