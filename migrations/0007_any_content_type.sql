CREATE TABLE print_jobs_next (
  id TEXT PRIMARY KEY,
  sender_session_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  host_name TEXT NOT NULL,
  file_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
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
  completed_at INTEGER,
  device_id TEXT,
  host_id TEXT,
  print_settings TEXT,
  UNIQUE (sender_session_id, idempotency_key)
);

INSERT INTO print_jobs_next (
  id, sender_session_id, idempotency_key, payload_hash, host_name, file_key, file_name,
  content_type, size_bytes, copies, paper_size, orientation, color_mode, status,
  attempt_count, created_at, expires_at, claimed_at, lease_expires_at, file_deleted_at,
  completed_at, device_id, host_id, print_settings
)
SELECT
  id, sender_session_id, idempotency_key, payload_hash, host_name, file_key, file_name,
  content_type, size_bytes, copies, paper_size, orientation, color_mode, status,
  attempt_count, created_at, expires_at, claimed_at, lease_expires_at, file_deleted_at,
  completed_at, device_id, host_id, print_settings
FROM print_jobs;

DROP TABLE print_jobs;
ALTER TABLE print_jobs_next RENAME TO print_jobs;

CREATE INDEX print_jobs_queue_idx ON print_jobs(status, created_at);
CREATE INDEX print_jobs_sender_idx ON print_jobs(sender_session_id, created_at DESC);
CREATE INDEX print_jobs_expiry_idx ON print_jobs(expires_at, status);
CREATE INDEX idx_print_jobs_device ON print_jobs(device_id, created_at DESC);
CREATE INDEX idx_print_jobs_host ON print_jobs(host_id, status, created_at);
