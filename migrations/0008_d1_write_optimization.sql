-- KONFIG v4.5 — D1 Write-Amplification & Partial Index Optimization
-- Apply on remote D1 after 00:00 UTC quota reset via:
--   npx wrangler d1 execute konfig-db --remote --file=migrations/0008_d1_write_optimization.sql
-- Do NOT use `d1 migrations apply` directly while 0004-0007 are untracked in d1_migrations.
-- Estimated cost on current catalog (~10,899 items): ~3,000 rows_written (vs ~22,000 for full indexes).

DROP INDEX IF EXISTS idx_items_active_score;
DROP INDEX IF EXISTS idx_offers_store;

-- Convert full drop/spread category indexes (~10,899 rows each) into partial indexes (~1,000-1,900 rows)
DROP INDEX IF EXISTS idx_items_active_cat_drop;
CREATE INDEX IF NOT EXISTS idx_items_active_cat_drop
  ON catalog_items(in_stock, is_trap, category, history_drop_pct DESC, history_drop_rub DESC)
  WHERE in_stock = 1 AND is_trap = 0 AND history_drop_pct > 0;

DROP INDEX IF EXISTS idx_items_active_cat_spread;
CREATE INDEX IF NOT EXISTS idx_items_active_cat_spread
  ON catalog_items(in_stock, is_trap, category, store_spread_pct DESC, store_spread_rub DESC)
  WHERE in_stock = 1 AND is_trap = 0 AND store_spread_pct > 0;
