-- KONFIG Search Platform v3.0 — Cloudflare D1 Schema
-- Multi-category normalized catalog, live multi-store offers, real daily price history,
-- Price Sniper alerts (Web + Telegram), cloud saved builds, and sync telemetry.

CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT NOT NULL DEFAULT '',
  delivery TEXT NOT NULL DEFAULT '',
  live_supported INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS catalog_items (
  id TEXT PRIMARY KEY,
  vertical TEXT NOT NULL DEFAULT 'pc_parts',
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  brand TEXT NOT NULL,
  mpn TEXT NOT NULL DEFAULT '',
  tier INTEGER NOT NULL DEFAULT 2,
  is_trap INTEGER NOT NULL DEFAULT 0,
  specs_json TEXT NOT NULL DEFAULT '{}',
  benchmarks_json TEXT NOT NULL DEFAULT '{}',
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  updated_at REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_items_cat ON catalog_items(category);
CREATE INDEX IF NOT EXISTS idx_items_vertical ON catalog_items(vertical);
CREATE INDEX IF NOT EXISTS idx_items_brand ON catalog_items(brand);

CREATE TABLE IF NOT EXISTS store_offers (
  item_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  store_name TEXT NOT NULL,
  price INTEGER NOT NULL,
  in_stock INTEGER NOT NULL DEFAULT 1,
  url TEXT NOT NULL,
  raw_title TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  delta_hash TEXT NOT NULL DEFAULT '',
  verified_at REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, store_id)
);
CREATE INDEX IF NOT EXISTS idx_offers_stock_price ON store_offers(in_stock, price);
CREATE INDEX IF NOT EXISTS idx_offers_store ON store_offers(store_id);

CREATE TABLE IF NOT EXISTS price_history (
  item_id TEXT NOT NULL,
  day_key TEXT NOT NULL,
  min_price INTEGER NOT NULL,
  avg_price INTEGER NOT NULL,
  max_price INTEGER NOT NULL,
  best_store_id TEXT NOT NULL DEFAULT '',
  best_store_name TEXT NOT NULL DEFAULT '',
  offer_count INTEGER NOT NULL DEFAULT 1,
  recorded_at REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, day_key)
);
CREATE INDEX IF NOT EXISTS idx_ph_item_day ON price_history(item_id, day_key);
CREATE INDEX IF NOT EXISTS idx_ph_day ON price_history(day_key);

CREATE TABLE IF NOT EXISTS price_alerts (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  target_price INTEGER NOT NULL,
  initial_price INTEGER NOT NULL DEFAULT 0,
  last_seen_price INTEGER NOT NULL DEFAULT 0,
  channel TEXT NOT NULL DEFAULT 'web',
  contact TEXT NOT NULL DEFAULT '',
  chat_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_at REAL NOT NULL DEFAULT 0,
  triggered_at REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_alerts_status ON price_alerts(status, item_id);
CREATE INDEX IF NOT EXISTS idx_alerts_chat ON price_alerts(chat_id);

CREATE TABLE IF NOT EXISTS saved_builds (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  profile TEXT NOT NULL DEFAULT 'gaming',
  city TEXT NOT NULL DEFAULT 'kamensk',
  budget INTEGER NOT NULL DEFAULT 160000,
  part_ids_json TEXT NOT NULL,
  total_price INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  matched INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  unchanged INTEGER NOT NULL DEFAULT 0,
  unmatched INTEGER NOT NULL DEFAULT 0,
  duration_ms REAL NOT NULL DEFAULT 0,
  meta_json TEXT NOT NULL DEFAULT '{}',
  synced_at REAL NOT NULL DEFAULT 0
);
