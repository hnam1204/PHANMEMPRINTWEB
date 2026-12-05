CREATE TABLE printer_hosts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL UNIQUE,
  host_name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  session_id TEXT NOT NULL,
  lease_expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_printer_hosts_code ON printer_hosts(code, lease_expires_at);

ALTER TABLE print_jobs ADD COLUMN host_id TEXT;
CREATE INDEX idx_print_jobs_host ON print_jobs(host_id, status, created_at);
