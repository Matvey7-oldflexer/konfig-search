-- KONFIG v4.5 — Audit Hardening Schema (K14-K18, K27)
-- Strictly idempotent DDL; runtime DDL removed from Worker code (K23).

DROP INDEX IF EXISTS idx_items_active_drop;
DROP INDEX IF EXISTS idx_items_active_spread;

CREATE TABLE IF NOT EXISTS sync_source_state (
  source_id TEXT NOT NULL,
  category TEXT NOT NULL,
  last_checked_at REAL NOT NULL DEFAULT 0,
  last_complete_at REAL NOT NULL DEFAULT 0,
  items_seen INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unknown',
  last_error TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (source_id, category)
);

CREATE TABLE IF NOT EXISTS user_sessions (
  token_hash TEXT PRIMARY KEY,
  owner_key TEXT NOT NULL,
  created_at REAL NOT NULL DEFAULT 0,
  last_seen_at REAL NOT NULL DEFAULT 0,
  revoked_at REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_owner ON user_sessions(owner_key, revoked_at);

ALTER TABLE store_offers ADD COLUMN last_seen_at REAL NOT NULL DEFAULT 0;
ALTER TABLE store_offers ADD COLUMN consecutive_misses INTEGER NOT NULL DEFAULT 0;

ALTER TABLE price_alerts ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE price_alerts ADD COLUMN notified_at REAL NOT NULL DEFAULT 0;
ALTER TABLE price_alerts ADD COLUMN notify_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE price_alerts ADD COLUMN last_notify_error TEXT NOT NULL DEFAULT '';

UPDATE stores
SET delivery = REPLACE(REPLACE(REPLACE(delivery, ' ' || CHAR(183) || ' ', ', '), CHAR(183), ', '), '  ', ' ')
WHERE delivery LIKE '%' || CHAR(183) || '%';
