-- KONFIG v4.5 — Clean Install Materialized Bootstrap (K19)
-- Populates materialized catalog columns and FTS5 index when migrating from an empty DB.
-- No-op (0 row writes) on already-materialized databases where best_price > 0.

UPDATE catalog_items
SET
  best_price = COALESCE(
    (SELECT MIN(o.price) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0),
    0
  ),
  best_store_id = COALESCE(
    (SELECT o.store_id FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0 ORDER BY o.price ASC LIMIT 1),
    ''
  ),
  best_store_name = COALESCE(
    (SELECT o.store_name FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0 ORDER BY o.price ASC LIMIT 1),
    ''
  ),
  best_url = COALESCE(
    (SELECT o.url FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0 ORDER BY o.price ASC LIMIT 1),
    ''
  ),
  offers_count = (
    SELECT COUNT(*) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0
  ),
  in_stock = CASE
    WHEN EXISTS (SELECT 1 FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0) THEN 1
    ELSE 0
  END,
  store_spread_rub = MAX(
    0,
    COALESCE((SELECT MAX(o.price) - MIN(o.price) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0), 0)
  ),
  store_spread_pct = CASE
    WHEN COALESCE((SELECT MAX(o.price) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0), 0) > 0
      AND (SELECT COUNT(*) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0) >= 2
    THEN ROUND(
      (
        (SELECT MAX(o.price) - MIN(o.price) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0) * 100.0
      ) / (SELECT MAX(o.price) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0),
      1
    )
    ELSE 0
  END,
  min_90d = COALESCE(
    (SELECT MIN(o.price) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0),
    0
  ),
  max_90d = COALESCE(
    (SELECT MAX(o.price) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0),
    0
  ),
  median_90d = COALESCE(
    (SELECT CAST(ROUND(AVG(o.price)) AS INTEGER) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0),
    0
  ),
  overall_score = CASE
    WHEN overall_score = 50 THEN MIN(95, MAX(25, 30 + tier * 14))
    ELSE overall_score
  END,
  value_index = CASE
    WHEN value_index = 0 AND EXISTS (SELECT 1 FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0)
    THEN ROUND(
      MIN(
        99.0,
        (MIN(95, MAX(25, 30 + tier * 14)) * 100000.0)
        / MAX(1000.0, COALESCE((SELECT MIN(o.price) FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0), 1000))
      ),
      1
    )
    ELSE value_index
  END
WHERE best_price = 0
  AND EXISTS (SELECT 1 FROM store_offers o WHERE o.item_id = catalog_items.id AND o.in_stock = 1 AND o.price > 0);

INSERT INTO catalog_fts (item_id, name, brand, category, search_text)
SELECT id, name, brand, category, search_text
FROM catalog_items
WHERE in_stock = 1 AND best_price > 0
  AND id NOT IN (SELECT item_id FROM catalog_fts);
