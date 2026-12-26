-- KONFIG v4.1 — Covering Composite Indexes to eliminate full-table scans in Cloudflare D1
-- Reduces catalog, deals, and product-profile D1 row reads by 95-99%.

CREATE INDEX IF NOT EXISTS idx_items_active_val
  ON catalog_items(in_stock, is_trap, value_index DESC, offers_count DESC, best_price ASC);

CREATE INDEX IF NOT EXISTS idx_items_active_cat_val
  ON catalog_items(in_stock, is_trap, category, value_index DESC, offers_count DESC, best_price ASC);

CREATE INDEX IF NOT EXISTS idx_items_active_cat_price
  ON catalog_items(in_stock, is_trap, category, best_price ASC);

CREATE INDEX IF NOT EXISTS idx_items_active_price
  ON catalog_items(in_stock, is_trap, best_price ASC);

CREATE INDEX IF NOT EXISTS idx_items_active_score
  ON catalog_items(in_stock, is_trap, overall_score DESC, best_price ASC);

CREATE INDEX IF NOT EXISTS idx_items_active_cat_score
  ON catalog_items(in_stock, is_trap, category, overall_score DESC);

CREATE INDEX IF NOT EXISTS idx_items_active_drop
  ON catalog_items(in_stock, is_trap, history_drop_pct DESC, history_drop_rub DESC);

CREATE INDEX IF NOT EXISTS idx_items_active_spread
  ON catalog_items(in_stock, is_trap, store_spread_pct DESC, store_spread_rub DESC);

CREATE INDEX IF NOT EXISTS idx_offers_item_stock_price
  ON store_offers(item_id, in_stock, price ASC);

CREATE INDEX IF NOT EXISTS idx_offers_store_stock
  ON store_offers(store_id, in_stock);
