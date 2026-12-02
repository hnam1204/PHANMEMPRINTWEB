CREATE TABLE printer_admin_attempts (
  address_hash TEXT PRIMARY KEY,
  failure_count INTEGER NOT NULL CHECK (failure_count BETWEEN 1 AND 5),
  window_started_at INTEGER NOT NULL,
  blocked_until INTEGER NOT NULL
);
