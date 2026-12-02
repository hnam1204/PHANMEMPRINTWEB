CREATE TABLE devices (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  auto_label TEXT NOT NULL,
  os TEXT,
  browser TEXT,
  device_type TEXT NOT NULL CHECK (device_type IN ('desktop', 'mobile', 'tablet', 'unknown')),
  printer_paired INTEGER NOT NULL DEFAULT 0 CHECK (printer_paired IN (0, 1)),
  first_email TEXT,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  cookie_expires_at INTEGER NOT NULL,
  cookie_refreshed_at INTEGER NOT NULL
);

CREATE INDEX idx_devices_last_seen ON devices(last_seen);
CREATE INDEX idx_devices_printer_paired ON devices(printer_paired, last_seen);

CREATE TRIGGER devices_assign_auto_label
AFTER INSERT ON devices
WHEN NEW.label = ''
BEGIN
  UPDATE devices SET
    auto_label = CASE
      WHEN NEW.os IS NULL AND NEW.browser IS NULL THEN 'Máy ' || NEW.seq || ' · Thiết bị khác'
      ELSE 'Máy ' || NEW.seq || ' · ' || COALESCE(NEW.os, 'Thiết bị khác') || ' · ' || COALESCE(NEW.browser, 'Trình duyệt khác')
    END,
    label = CASE
      WHEN NEW.os IS NULL AND NEW.browser IS NULL THEN 'Máy ' || NEW.seq || ' · Thiết bị khác'
      ELSE 'Máy ' || NEW.seq || ' · ' || COALESCE(NEW.os, 'Thiết bị khác') || ' · ' || COALESCE(NEW.browser, 'Trình duyệt khác')
    END
  WHERE id = NEW.id;
END;

CREATE TABLE pair_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_by_device TEXT
);

CREATE INDEX idx_pair_codes_expiry ON pair_codes(expires_at, used_at);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK (count >= 0),
  window_start INTEGER NOT NULL,
  locked_until INTEGER
);

ALTER TABLE print_jobs ADD COLUMN device_id TEXT;
CREATE INDEX idx_print_jobs_device ON print_jobs(device_id, created_at DESC);

ALTER TABLE printer_lock ADD COLUMN holder_device_id TEXT;
ALTER TABLE printer_lock ADD COLUMN holder_host TEXT;
ALTER TABLE printer_lock ADD COLUMN session_id TEXT;
