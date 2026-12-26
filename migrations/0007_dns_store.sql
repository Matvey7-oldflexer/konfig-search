-- KONFIG v4.4 — Federal DNS Store & D1 Write-Amplification Index Cleanup
-- Drops 12 redundant secondary indexes superseded by v4.1/v4.3 covering indexes,
-- registers federal store 'dns' across all 19 popular Russian cities, and seeds store_locations.

DROP INDEX IF EXISTS idx_items_cat;
DROP INDEX IF EXISTS idx_items_vertical;
DROP INDEX IF EXISTS idx_items_brand;
DROP INDEX IF EXISTS idx_items_stock_cat_price;
DROP INDEX IF EXISTS idx_items_stock_cat_val;
DROP INDEX IF EXISTS idx_items_stock_vert_price;
DROP INDEX IF EXISTS idx_items_stock_spread;
DROP INDEX IF EXISTS idx_items_stock_drop;
DROP INDEX IF EXISTS idx_items_stock_price;
DROP INDEX IF EXISTS idx_ph_item_day;
DROP INDEX IF EXISTS idx_ph_day;
DROP INDEX IF EXISTS idx_offers_stock_price;
DROP INDEX IF EXISTS idx_items_active_score;
DROP INDEX IF EXISTS idx_items_active_spread;
DROP INDEX IF EXISTS idx_items_active_drop;

INSERT OR REPLACE INTO stores (id, name, domain, delivery, live_supported, rating, years_on_market, warranty_note, pickup_cities_json) VALUES
  (
    'dns',
    'DNS',
    'dns-shop.ru',
    'Федеральная сеть: самовывоз 0 ₽ по всей РФ',
    1,
    4.7,
    28,
    'Федеральная сеть DNS с 1998 года, официальная гарантия и СЦ по всей РФ',
    '["moscow","spb","ekb","kamensk","novosibirsk","kazan","nizhniy-novgorod","chelyabinsk","samara","rostov-na-donu","ufa","krasnodar","krasnoyarsk","perm","voronezh","tyumen","vladivostok","kaliningrad","sochi"]'
  );

INSERT OR REPLACE INTO store_locations (id, store_id, store_name, city_id, city_name, address, lat, lon, hours, pickup_fee, location_type) VALUES
  ('loc_dns_msk', 'dns', 'DNS', 'moscow', 'Москва', 'Москва, ул. Сущёвский Вал, д. 5с1А (ТК Савёловский, DNS)', 55.7939, 37.5912, '10:00–22:00', 0, 'store'),
  ('loc_dns_spb', 'dns', 'DNS', 'spb', 'Санкт-Петербург', 'Санкт-Петербург, Лиговский пр-т, д. 30 (ТРЦ Галерея, DNS)', 59.9277, 30.3606, '10:00–22:00', 0, 'store'),
  ('loc_dns_ekb', 'dns', 'DNS', 'ekb', 'Екатеринбург', 'Екатеринбург, ул. Вайнера, д. 10 (ТЦ Успенский, DNS)', 56.8371, 60.5947, '10:00–21:00', 0, 'store'),
  ('loc_dns_kamensk', 'dns', 'DNS', 'kamensk', 'Каменск-Уральский', 'Каменск-Уральский, пр-т Победы, д. 11А (ТЦ Мегамарт, DNS)', 56.4046, 61.9265, '10:00–21:00', 0, 'store'),
  ('loc_dns_nsk', 'dns', 'DNS', 'novosibirsk', 'Новосибирск', 'Новосибирск, Красный пр-т, д. 101 (ТРЦ Ройял Парк, DNS)', 55.0568, 82.9125, '10:00–22:00', 0, 'store'),
  ('loc_dns_kzn', 'dns', 'DNS', 'kazan', 'Казань', 'Казань, пр-т Ямашева, д. 46/33 (ТРЦ Парк Хаус, DNS)', 55.8294, 49.1180, '10:00–22:00', 0, 'store'),
  ('loc_dns_nn', 'dns', 'DNS', 'nizhniy-novgorod', 'Нижний Новгород', 'Нижний Новгород, пл. Революции, д. 9 (ТЦ Республика, DNS)', 56.3220, 43.9473, '09:00–21:00', 0, 'store'),
  ('loc_dns_chel', 'dns', 'DNS', 'chelyabinsk', 'Челябинск', 'Челябинск, ул. Артиллерийская, д. 136 (ТРК Горки, DNS)', 55.1645, 61.4418, '10:00–22:00', 0, 'store'),
  ('loc_dns_sam', 'dns', 'DNS', 'samara', 'Самара', 'Самара, Московское ш., д. 81Б (ТРК Парк Хаус, DNS)', 53.2185, 50.1973, '10:00–22:00', 0, 'store'),
  ('loc_dns_rnd', 'dns', 'DNS', 'rostov-na-donu', 'Ростов-на-Дону', 'Ростов-на-Дону, пр-т Михаила Нагибина, д. 32/2 (ТРК Горизонт, DNS)', 47.2584, 39.7186, '10:00–22:00', 0, 'store'),
  ('loc_dns_ufa', 'dns', 'DNS', 'ufa', 'Уфа', 'Уфа, ул. Энтузиастов, д. 20 (ТРЦ Планета, DNS)', 54.7568, 56.0342, '10:00–22:00', 0, 'store'),
  ('loc_dns_krd', 'dns', 'DNS', 'krasnodar', 'Краснодар', 'Краснодар, ул. Володи Головатого, д. 313 (ТРЦ Галерея Краснодар, DNS)', 45.0398, 38.9746, '10:00–22:00', 0, 'store'),
  ('loc_dns_krs', 'dns', 'DNS', 'krasnoyarsk', 'Красноярск', 'Красноярск, ул. 9 Мая, д. 77 (ТРЦ Планета, DNS)', 56.0510, 92.9056, '10:00–22:00', 0, 'store'),
  ('loc_dns_perm', 'dns', 'DNS', 'perm', 'Пермь', 'Пермь, ул. Петропавловская, д. 73А (ТРК iMALL Эспланада, DNS)', 58.0094, 56.2215, '10:00–22:00', 0, 'store'),
  ('loc_dns_vrn', 'dns', 'DNS', 'voronezh', 'Воронеж', 'Воронеж, ул. Кольцовская, д. 35А (Центр Галереи Чижова, DNS)', 51.6665, 39.1904, '10:00–22:00', 0, 'store'),
  ('loc_dns_tmn', 'dns', 'DNS', 'tyumen', 'Тюмень', 'Тюмень, ул. Дмитрия Менделеева, д. 1А (ТРЦ Кристалл, DNS)', 57.1165, 65.5450, '10:00–22:00', 0, 'store'),
  ('loc_dns_vdk', 'dns', 'DNS', 'vladivostok', 'Владивосток', 'Владивосток, ул. Черемуховая, д. 15 (ТРЦ Черёмушки, DNS)', 43.0992, 131.9061, '10:00–21:00', 0, 'store'),
  ('loc_dns_kgd', 'dns', 'DNS', 'kaliningrad', 'Калининград', 'Калининград, пл. Победы, д. 10 (ТЦ Кловер, DNS)', 54.7201, 20.5015, '10:00–21:00', 0, 'store'),
  ('loc_dns_sochi', 'dns', 'DNS', 'sochi', 'Сочи', 'Сочи, ул. Новая Заря, д. 7 (ТРЦ МореМолл, DNS)', 43.5973, 39.7294, '10:00–22:00', 0, 'store');
