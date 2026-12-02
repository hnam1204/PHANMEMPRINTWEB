PRAGMA foreign_keys = ON;

CREATE TABLE sender_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  host_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE print_jobs (
  id TEXT PRIMARY KEY,
  sender_session_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  host_name TEXT NOT NULL,
  file_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20971520),
  copies INTEGER NOT NULL CHECK (copies BETWEEN 1 AND 99),
  paper_size TEXT NOT NULL CHECK (paper_size IN ('A4', 'Letter')),
  orientation TEXT NOT NULL CHECK (orientation IN ('PORTRAIT', 'LANDSCAPE')),
  color_mode TEXT NOT NULL CHECK (color_mode IN ('MONO', 'COLOR')),
  status TEXT NOT NULL CHECK (status IN ('QUEUED', 'CLAIMED', 'PRINTING', 'UNCERTAIN', 'COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  claimed_at INTEGER,
  lease_expires_at INTEGER,
  file_deleted_at INTEGER,
  UNIQUE (sender_session_id, idempotency_key)
);

CREATE INDEX print_jobs_queue_idx ON print_jobs(status, created_at);
CREATE INDEX print_jobs_sender_idx ON print_jobs(sender_session_id, created_at DESC);
CREATE INDEX print_jobs_expiry_idx ON print_jobs(expires_at, status);

CREATE TABLE printer_lock (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  host_name TEXT,
  token_hash TEXT,
  lease_expires_at INTEGER
);

INSERT INTO printer_lock(singleton, host_name, token_hash, lease_expires_at)
VALUES (1, NULL, NULL, NULL);
