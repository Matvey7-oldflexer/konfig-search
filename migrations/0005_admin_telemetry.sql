-- KONFIG v4.2 — Admin Device Auth & Low-Overhead Server Telemetry

CREATE TABLE IF NOT EXISTS admin_devices (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'admin',
  is_owner INTEGER NOT NULL DEFAULT 0,
  user_agent TEXT NOT NULL DEFAULT '',
  last_ip TEXT NOT NULL DEFAULT '',
  last_city TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL DEFAULT 0,
  last_seen_at REAL NOT NULL DEFAULT 0,
  revoked_at REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_admin_devices_hash ON admin_devices(token_hash, revoked_at);

CREATE TABLE IF NOT EXISTS admin_pair_codes (
  code_hash TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  expires_at REAL NOT NULL,
  used_at REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS server_telemetry_hourly (
  day_utc TEXT NOT NULL,
  hour_utc INTEGER NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  d1_queries INTEGER NOT NULL DEFAULT 0,
  rows_read INTEGER NOT NULL DEFAULT 0,
  rows_written INTEGER NOT NULL DEFAULT 0,
  cache_hits INTEGER NOT NULL DEFAULT 0,
  snapshot_hits INTEGER NOT NULL DEFAULT 0,
  d1_hits INTEGER NOT NULL DEFAULT 0,
  errors_4xx INTEGER NOT NULL DEFAULT 0,
  errors_5xx INTEGER NOT NULL DEFAULT 0,
  quota_blocks INTEGER NOT NULL DEFAULT 0,
  total_ms INTEGER NOT NULL DEFAULT 0,
  max_ms INTEGER NOT NULL DEFAULT 0,
  updated_at REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day_utc, hour_utc)
);

CREATE TABLE IF NOT EXISTS server_telemetry_routes (
  day_utc TEXT NOT NULL,
  route TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  d1_queries INTEGER NOT NULL DEFAULT 0,
  rows_read INTEGER NOT NULL DEFAULT 0,
  rows_written INTEGER NOT NULL DEFAULT 0,
  cache_hits INTEGER NOT NULL DEFAULT 0,
  snapshot_hits INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  total_ms INTEGER NOT NULL DEFAULT 0,
  max_ms INTEGER NOT NULL DEFAULT 0,
  updated_at REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day_utc, route)
);
