-- KONFIG v4.6 - Prune 8 non-PC categories and update store pickup locations

DELETE FROM price_history
WHERE item_id IN (
  SELECT id FROM catalog_items
  WHERE category IN ('smartphone', 'tv', 'tablet', 'headset', 'keyboard', 'mouse', 'webcam', 'microphone')
);

DELETE FROM store_offers
WHERE item_id IN (
  SELECT id FROM catalog_items
  WHERE category IN ('smartphone', 'tv', 'tablet', 'headset', 'keyboard', 'mouse', 'webcam', 'microphone')
);

DELETE FROM catalog_fts
WHERE item_id IN (
  SELECT id FROM catalog_items
  WHERE category IN ('smartphone', 'tv', 'tablet', 'headset', 'keyboard', 'mouse', 'webcam', 'microphone')
);

DELETE FROM price_alerts
WHERE category IN ('smartphone', 'tv', 'tablet', 'headset', 'keyboard', 'mouse', 'webcam', 'microphone')
   OR item_id IN (
     SELECT id FROM catalog_items
     WHERE category IN ('smartphone', 'tv', 'tablet', 'headset', 'keyboard', 'mouse', 'webcam', 'microphone')
   );

DELETE FROM garage_items
WHERE category IN ('smartphone', 'tv', 'tablet', 'headset', 'keyboard', 'mouse', 'webcam', 'microphone');

DELETE FROM sync_source_state
WHERE category IN ('smartphone', 'tv', 'tablet', 'headset', 'keyboard', 'mouse', 'webcam', 'microphone');

DELETE FROM catalog_items
WHERE category IN ('smartphone', 'tv', 'tablet', 'headset', 'keyboard', 'mouse', 'webcam', 'microphone');

DELETE FROM catalog_cache;

UPDATE stores
SET delivery = 'Самовывоз в Москве, СДЭК/ПВЗ по РФ'
WHERE id = 'regard';

UPDATE stores
SET delivery = REPLACE(REPLACE(REPLACE(delivery, ' ' || CHAR(183) || ' ', ', '), CHAR(183), ', '), '  ', ' ')
WHERE delivery LIKE '%' || CHAR(183) || '%';

DELETE FROM store_locations
WHERE id IN ('loc_dns_kamensk', 'loc_regard_msk2');

INSERT OR REPLACE INTO store_locations (id, store_id, store_name, city_id, city_name, address, lat, lon, hours, pickup_fee, location_type) VALUES
  ('loc_dns_kamensk_1', 'dns', 'DNS', 'kamensk', 'Каменск-Уральский', 'Каменск-Уральский, пр-т Победы, д. 65 (ТЦ «Каменск Сити Молл», DNS)', 56.4245, 61.9015, '10:00–21:00', 0, 'store'),
  ('loc_dns_kamensk_2', 'dns', 'DNS', 'kamensk', 'Каменск-Уральский', 'Каменск-Уральский, ул. Суворова, д. 24 (ТЦ «Магнит Экстра», DNS)', 56.3908, 61.9295, '10:00–21:00', 0, 'store'),
  ('loc_dns_kamensk_3', 'dns', 'DNS', 'kamensk', 'Каменск-Уральский', 'Каменск-Уральский, ул. Лермонтова, д. 83А (ТЦ «DOM», DNS)', 56.4274, 61.8604, '10:00–21:00', 0, 'store'),
  ('loc_compday_msk', 'compday', 'CompDay', 'moscow', 'Москва', 'Москва, ул. Сущёвский Вал, д. 5, стр. 20 (ТК «Савёловский», 3 эт., пав. U-18)', 55.7939, 37.5933, '10:00–20:00', 0, 'store'),
  ('loc_28bit_msk', '28bit', '28bit', 'moscow', 'Москва', 'Москва, ул. Сущёвский Вал, д. 5, стр. 20 (ТК «Савёловский», 3 эт., офис U7)', 55.7942, 37.5937, '10:00–20:00', 0, 'store'),
  ('loc_regard_msk1', 'regard', 'Регард', 'moscow', 'Москва', 'Москва, Волгоградский пр-т, д. 21, стр. 10 (подъезд 9, ПВЗ Регард)', 55.7264, 37.6889, '09:00–21:00', 0, 'store'),
  ('loc_oldi_msk', 'oldi', 'ОЛДИ', 'moscow', 'Москва', 'Москва, ул. Малышева, д. 20 (ПВЗ ОЛДИ)', 55.7007, 37.7420, '09:00–21:00', 0, 'store'),
  ('loc_kns_msk', 'kns', 'KNS', 'moscow', 'Москва', 'Москва, ул. Шарикоподшипниковская, д. 38 (БЦ «Меркурий», м. Дубровка, KNS)', 55.7148, 37.6773, '09:00–21:00', 0, 'store'),
  ('loc_xcom_msk', 'xcom', 'XCOM-SHOP', 'moscow', 'Москва', 'Москва, ул. Выборгская, д. 22, стр. 3 (м. Водный стадион, XCOM-SHOP)', 55.8397, 37.4926, '09:00–21:00', 0, 'store');
