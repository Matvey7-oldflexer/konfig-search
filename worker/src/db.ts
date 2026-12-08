import type {
  AnyCategory,
  ComponentItem,
  PcCategory,
  PriceAlert,
  PriceHistoryPoint,
  PriceStats,
  StoreMeta,
  StoreOffer,
  Vertical,
} from './types';
import { computePerformancePerRub } from './search';

const PC_CATEGORIES: PcCategory[] = ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case'];

interface DbItemRow {
  id: string;
  vertical: string;
  category: string;
  name: string;
  brand: string;
  mpn: string;
  tier: number;
  is_trap: number;
  specs_json: string;
  benchmarks_json: string;
  description: string;
  image_url: string;
  search_text: string;
  updated_at: number;
}

interface DbOfferRow {
  item_id: string;
  store_id: string;
  store_name: string;
  price: number;
  in_stock: number;
  url: string;
  raw_title: string;
  image_url: string;
  verified_at: number;
}

interface DbHistoryAggRow {
  item_id: string;
  min_90d: number;
  max_90d: number;
  avg_90d: number;
  points_count: number;
  latest_day: string;
}

interface DbStoreRow {
  id: string;
  name: string;
  domain: string;
  delivery: string;
  live_supported: number;
}

export interface LoadedCatalog {
  allItems: ComponentItem[];
  byId: Map<string, ComponentItem>;
  pcByCategory: Record<PcCategory, ComponentItem[]>;
  stores: StoreMeta[];
  lastSync: Record<string, unknown> | null;
}

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function todayDayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function loadPcBuilderCatalog(db: D1Database, storeFilter = 'all'): Promise<LoadedCatalog> {
  const sf = (storeFilter || 'all').trim().toLowerCase();
  const [itemsRes, offersRes, storesRes, syncRes] = await db.batch([
    db.prepare(
      "SELECT * FROM catalog_items WHERE vertical = 'pc_parts' AND category IN ('cpu','gpu','mobo','ram','ssd','psu','cooler','case') AND id NOT LIKE '%_cd_%' AND id NOT LIKE '%_kns_%'"
    ),
    sf !== 'all'
      ? db
          .prepare(
            "SELECT o.* FROM store_offers o JOIN catalog_items c ON c.id = o.item_id WHERE o.in_stock = 1 AND o.store_id = ? AND c.vertical = 'pc_parts' AND c.id NOT LIKE '%_cd_%' AND c.id NOT LIKE '%_kns_%' ORDER BY o.price ASC"
          )
          .bind(sf)
      : db.prepare(
          "SELECT o.* FROM store_offers o JOIN catalog_items c ON c.id = o.item_id WHERE o.in_stock = 1 AND c.vertical = 'pc_parts' AND c.id NOT LIKE '%_cd_%' AND c.id NOT LIKE '%_kns_%' ORDER BY o.price ASC"
        ),
    db.prepare('SELECT * FROM stores'),
    db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 1'),
  ]);

  const offerRows = (offersRes.results || []) as unknown as DbOfferRow[];
  const offersByItem = new Map<string, StoreOffer[]>();
  for (const o of offerRows) {
    const arr = offersByItem.get(o.item_id) ?? [];
    arr.push({
      store_id: o.store_id,
      store_name: o.store_name,
      price: Number(o.price),
      in_stock: Boolean(o.in_stock),
      url: o.url,
      raw_title: o.raw_title,
      image_url: o.image_url,
      verified_at: Number(o.verified_at),
    });
    offersByItem.set(o.item_id, arr);
  }

  const pcByCategory: Record<PcCategory, ComponentItem[]> = {
    cpu: [], gpu: [], mobo: [], ram: [], ssd: [], psu: [], cooler: [], case: [],
  };
  const allItems: ComponentItem[] = [];
  const byId = new Map<string, ComponentItem>();

  for (const row of (itemsRes.results || []) as unknown as DbItemRow[]) {
    const offers = offersByItem.get(row.id) || [];
    offers.sort((a, b) => a.price - b.price);
    const best = offers[0] || null;
    const img = offers.find((o) => o.image_url)?.image_url || row.image_url || '';
    const item: ComponentItem = {
      id: row.id,
      vertical: 'pc_parts',
      category: row.category as AnyCategory,
      name: row.name,
      brand: row.brand,
      mpn: row.mpn,
      price: best ? best.price : 0,
      in_stock: Boolean(best),
      tier: Number(row.tier),
      specs: safeJson<Record<string, unknown>>(row.specs_json, {}),
      benchmarks: safeJson<Record<string, number>>(row.benchmarks_json, {}),
      description: row.description || '',
      url: best ? best.url : '',
      store: best ? best.store_name : 'Нет в наличии',
      store_id: best ? best.store_id : '',
      raw_title: best ? best.raw_title || row.name : row.name,
      image_url: img,
      verified_at: best ? best.verified_at : 0,
      offers,
      is_trap: Boolean(row.is_trap),
    };
    allItems.push(item);
    byId.set(item.id, item);
    if (item.in_stock && PC_CATEGORIES.includes(item.category as PcCategory)) {
      pcByCategory[item.category as PcCategory].push(item);
    }
  }
  for (const cat of PC_CATEGORIES) pcByCategory[cat].sort((a, b) => a.price - b.price);

  const stores = await loadFastStoresList(db, (storesRes.results || []) as unknown as Array<Record<string, unknown>>);
  const syncRow = ((syncRes.results || [])[0] || null) as Record<string, unknown> | null;
  let lastSync: Record<string, unknown> | null = null;
  if (syncRow) {
    const meta = safeJson<Record<string, unknown>>(String(syncRow.meta_json || '{}'), {});
    lastSync = { ...syncRow, meta, verified_at: Number(meta.verified_at || syncRow.synced_at || 0) };
  }
  return { allItems, byId, pcByCategory, stores, lastSync };
}

export async function loadFastStoresList(
  db: D1Database,
  preloadedStores?: Array<Record<string, unknown>>
): Promise<StoreMeta[]> {
  const [storesRes, countsRes] = await db.batch([
    preloadedStores ? db.prepare('SELECT 1') : db.prepare('SELECT * FROM stores'),
    db.prepare('SELECT store_id, store_name, COUNT(*) AS cnt, MAX(verified_at) AS last_ver FROM store_offers WHERE in_stock = 1 GROUP BY store_id'),
  ]);
  const storeRows = preloadedStores || ((storesRes.results || []) as unknown as Array<Record<string, unknown>>);
  const cntMap = new Map<string, { cnt: number; lastVer: number; name: string }>();
  for (const r of (countsRes.results || []) as unknown as Array<{ store_id: string; store_name: string; cnt: number; last_ver: number }>) {
    cntMap.set(r.store_id, { cnt: Number(r.cnt), lastVer: Number(r.last_ver || 0), name: r.store_name });
  }
  const seen = new Set<string>();
  const out: StoreMeta[] = [];
  for (const s of storeRows) {
    const id = String(s.id);
    seen.add(id);
    const sc = cntMap.get(id);
    out.push({
      id,
      name: String(s.name),
      domain: String(s.domain || ''),
      delivery: String(s.delivery || ''),
      live_supported: Number(s.live_supported ?? 1),
      in_stock_models: sc ? sc.cnt : 0,
      verified_at: sc ? sc.lastVer : 0,
      rating: Number(s.rating || 4.6),
      years_on_market: Number(s.years_on_market || 10),
      warranty_note: String(s.warranty_note || 'Официальная гарантия'),
      pickup_cities: safeJson<string[]>(String(s.pickup_cities_json || '["moscow"]'), ['moscow']),
    });
  }
  for (const [sid, sc] of cntMap.entries()) {
    if (!seen.has(sid)) {
      out.push({
        id: sid,
        name: sc.name || sid,
        domain: '',
        delivery: 'Импортированный YML-фид',
        live_supported: 1,
        in_stock_models: sc.cnt,
        verified_at: sc.lastVer,
        rating: 4.5,
        years_on_market: 5,
        warranty_note: 'Гарантия партнёрского магазина',
        pickup_cities: ['moscow'],
      });
    }
  }
  return out;
}

export async function loadFastMetaSummary(db: D1Database) {
  const [catRes, vertRes, pcRes, stores, syncRes] = await Promise.all([
    db.prepare('SELECT category, COUNT(*) AS cnt FROM catalog_items WHERE in_stock = 1 AND best_price > 0 AND is_trap = 0 GROUP BY category').all<{ category: string; cnt: number }>(),
    db.prepare('SELECT vertical, COUNT(*) AS cnt FROM catalog_items WHERE in_stock = 1 AND best_price > 0 AND is_trap = 0 GROUP BY vertical').all<{ vertical: string; cnt: number }>(),
    db.prepare("SELECT COUNT(*) AS cnt FROM catalog_items WHERE in_stock = 1 AND vertical = 'pc_parts' AND id NOT LIKE '%_cd_%' AND id NOT LIKE '%_kns_%'").first<{ cnt: number }>(),
    loadFastStoresList(db),
    db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 1').first<Record<string, unknown>>(),
  ]);
  const counts: Record<string, number> = {};
  let totalInStock = 0;
  for (const r of catRes.results || []) {
    counts[r.category] = Number(r.cnt);
    totalInStock += Number(r.cnt);
  }
  const verticalCounts: Record<string, number> = {};
  for (const r of vertRes.results || []) verticalCounts[r.vertical] = Number(r.cnt);
  let lastSync: Record<string, unknown> | null = null;
  if (syncRes) {
    const meta = safeJson<Record<string, unknown>>(String(syncRes.meta_json || '{}'), {});
    lastSync = { ...syncRes, meta, verified_at: Number(meta.verified_at || syncRes.synced_at || 0) };
  }
  return { counts, verticalCounts, totalInStock, pcInStock: Number(pcRes?.cnt || 0), stores, lastSync };
}

export async function loadItemsByIds(db: D1Database, ids: string[]): Promise<ComponentItem[]> {
  const clean = ids.filter(Boolean).slice(0, 30);
  if (!clean.length) return [];
  const ph = clean.map(() => '?').join(',');
  const [itemsRes, offersRes] = await db.batch([
    db.prepare(`SELECT * FROM catalog_items WHERE id IN (${ph})`).bind(...clean),
    db.prepare(`SELECT * FROM store_offers WHERE in_stock = 1 AND item_id IN (${ph}) ORDER BY price ASC`).bind(...clean),
  ]);
  const offersByItem = new Map<string, StoreOffer[]>();
  for (const o of (offersRes.results || []) as unknown as DbOfferRow[]) {
    const arr = offersByItem.get(o.item_id) ?? [];
    arr.push({
      store_id: o.store_id,
      store_name: o.store_name,
      price: Number(o.price),
      in_stock: Boolean(o.in_stock),
      url: o.url,
      raw_title: o.raw_title,
      image_url: o.image_url,
      verified_at: Number(o.verified_at),
    });
    offersByItem.set(o.item_id, arr);
  }
  const map = new Map<string, ComponentItem>();
  for (const row of (itemsRes.results || []) as unknown as DbItemRow[]) {
    const offers = offersByItem.get(row.id) || [];
    const best = offers[0] || null;
    map.set(row.id, {
      id: row.id,
      vertical: (row.vertical as Vertical) || 'pc_parts',
      category: row.category as AnyCategory,
      name: row.name,
      brand: row.brand,
      mpn: row.mpn,
      price: best ? best.price : 0,
      in_stock: Boolean(best),
      tier: Number(row.tier),
      specs: safeJson<Record<string, unknown>>(row.specs_json, {}),
      benchmarks: safeJson<Record<string, number>>(row.benchmarks_json, {}),
      description: row.description || '',
      url: best ? best.url : '',
      store: best ? best.store_name : 'Нет в наличии',
      store_id: best ? best.store_id : '',
      raw_title: best ? best.raw_title || row.name : row.name,
      image_url: best?.image_url || row.image_url || '',
      verified_at: best ? best.verified_at : 0,
      offers,
      is_trap: Boolean(row.is_trap),
    });
  }
  return clean.map((id) => map.get(id)).filter((x): x is ComponentItem => Boolean(x));
}

export async function loadUnifiedCatalog(db: D1Database, storeFilter = 'all'): Promise<LoadedCatalog> {
  const sf = (storeFilter || 'all').trim().toLowerCase();

  const [itemsRes, offersRes, histAggRes, prevHistRes, storesRes, syncRes] = await db.batch([
    db.prepare('SELECT * FROM catalog_items'),
    sf !== 'all'
      ? db.prepare('SELECT * FROM store_offers WHERE store_id = ? AND in_stock = 1 ORDER BY price ASC').bind(sf)
      : db.prepare('SELECT * FROM store_offers WHERE in_stock = 1 ORDER BY price ASC'),
    db.prepare(
      'SELECT item_id, MIN(min_price) AS min_90d, MAX(max_price) AS max_90d, ROUND(AVG(min_price)) AS avg_90d, COUNT(*) AS points_count, MAX(day_key) AS latest_day FROM price_history GROUP BY item_id'
    ),
    db.prepare(
      `SELECT ph.item_id, ph.min_price AS prev_price
       FROM price_history ph
       JOIN (
         SELECT item_id, MAX(day_key) AS max_day FROM price_history GROUP BY item_id
       ) latest ON ph.item_id = latest.item_id AND ph.day_key < latest.max_day
       ORDER BY ph.day_key DESC`
    ),
    db.prepare('SELECT * FROM stores'),
    db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 1'),
  ]);

  const offerRows = (offersRes.results || []) as unknown as DbOfferRow[];
  const offersByItem = new Map<string, StoreOffer[]>();
  const storeCounts = new Map<string, { count: number; lastVer: number; name: string }>();

  for (const o of offerRows) {
    const arr = offersByItem.get(o.item_id) ?? [];
    arr.push({
      store_id: o.store_id,
      store_name: o.store_name,
      price: Number(o.price),
      in_stock: Boolean(o.in_stock),
      url: o.url,
      raw_title: o.raw_title,
      image_url: o.image_url,
      verified_at: Number(o.verified_at),
    });
    offersByItem.set(o.item_id, arr);

    const sc = storeCounts.get(o.store_id) ?? { count: 0, lastVer: 0, name: o.store_name };
    sc.count += 1;
    if (Number(o.verified_at) > sc.lastVer) sc.lastVer = Number(o.verified_at);
    storeCounts.set(o.store_id, sc);
  }

  const histAggMap = new Map<string, DbHistoryAggRow>();
  for (const h of (histAggRes.results || []) as unknown as DbHistoryAggRow[]) {
    histAggMap.set(h.item_id, h);
  }

  const prevPriceMap = new Map<string, number>();
  for (const r of (prevHistRes.results || []) as unknown as Array<{ item_id: string; prev_price: number }>) {
    if (!prevPriceMap.has(r.item_id)) prevPriceMap.set(r.item_id, Number(r.prev_price));
  }

  const pcByCategory: Record<PcCategory, ComponentItem[]> = {
    cpu: [], gpu: [], mobo: [], ram: [], ssd: [], psu: [], cooler: [], case: [],
  };
  const allItems: ComponentItem[] = [];
  const byId = new Map<string, ComponentItem>();

  for (const row of (itemsRes.results || []) as unknown as DbItemRow[]) {
    const offers = offersByItem.get(row.id) || [];
    offers.sort((a, b) => a.price - b.price);
    const best = offers[0] || null;
    const img = offers.find((o) => o.image_url)?.image_url || row.image_url || '';

    let priceStats: PriceStats | undefined;
    if (best) {
      const h = histAggMap.get(row.id);
      const prevP = prevPriceMap.get(row.id) ?? null;
      const min90 = h ? Math.min(Number(h.min_90d), best.price) : best.price;
      const max90 = h ? Math.max(Number(h.max_90d), best.price) : best.price;
      const med90 = h ? Number(h.avg_90d) : best.price;
      const histDropRub = prevP && prevP > best.price ? prevP - best.price : med90 > best.price ? med90 - best.price : 0;
      const histDropPct = histDropRub > 0 ? Math.round((histDropRub / Math.max(1, prevP || med90)) * 1000) / 10 : 0;
      const maxOfferP = offers.length >= 2 ? offers[offers.length - 1].price : best.price;
      const spreadRub = offers.length >= 2 ? Math.max(0, maxOfferP - best.price) : 0;
      const spreadPct = spreadRub > 0 ? Math.round((spreadRub / maxOfferP) * 1000) / 10 : 0;

      priceStats = {
        current_price: best.price,
        min_90d: min90,
        max_90d: max90,
        median_90d: med90,
        prev_price: prevP,
        history_drop_pct: histDropPct,
        history_drop_rub: histDropRub,
        store_spread_pct: spreadPct,
        store_spread_rub: spreadRub,
        points_count: h ? Number(h.points_count) : 1,
        is_period_low: best.price <= min90,
      };
    }

    const item: ComponentItem = {
      id: row.id,
      vertical: (row.vertical as Vertical) || 'pc_parts',
      category: row.category as AnyCategory,
      name: row.name,
      brand: row.brand,
      mpn: row.mpn,
      price: best ? best.price : 0,
      in_stock: Boolean(best),
      tier: Number(row.tier),
      specs: safeJson<Record<string, unknown>>(row.specs_json, {}),
      benchmarks: safeJson<Record<string, number>>(row.benchmarks_json, {}),
      description: row.description || '',
      url: best ? best.url : '',
      store: best ? best.store_name : 'Нет в наличии',
      store_id: best ? best.store_id : '',
      raw_title: best ? best.raw_title || row.name : row.name,
      image_url: img,
      verified_at: best ? best.verified_at : 0,
      offers,
      is_trap: Boolean(row.is_trap),
      search_text: row.search_text,
      price_stats: priceStats,
    };

    allItems.push(item);
    byId.set(item.id, item);
    if (item.in_stock && PC_CATEGORIES.includes(item.category as PcCategory)) {
      pcByCategory[item.category as PcCategory].push(item);
    }
  }

  for (const cat of PC_CATEGORIES) {
    pcByCategory[cat].sort((a, b) => a.price - b.price);
  }

  const seenStores = new Set<string>();
  const stores: StoreMeta[] = [];
  for (const r of (storesRes.results || []) as unknown as DbStoreRow[]) {
    seenStores.add(r.id);
    const sc = storeCounts.get(r.id);
    stores.push({
      id: r.id,
      name: r.name,
      domain: r.domain,
      delivery: r.delivery,
      live_supported: Number(r.live_supported),
      in_stock_models: sc ? sc.count : 0,
      verified_at: sc ? sc.lastVer : 0,
    });
  }
  for (const [sid, sc] of storeCounts.entries()) {
    if (!seenStores.has(sid)) {
      stores.push({
        id: sid,
        name: sc.name || sid,
        domain: '',
        delivery: 'Импортированный YML-фид',
        live_supported: 1,
        in_stock_models: sc.count,
        verified_at: sc.lastVer,
      });
    }
  }

  const syncRow = ((syncRes.results || [])[0] || null) as Record<string, unknown> | null;
  let lastSync: Record<string, unknown> | null = null;
  if (syncRow) {
    const meta = safeJson<Record<string, unknown>>(String(syncRow.meta_json || '{}'), {});
    lastSync = {
      ...syncRow,
      meta,
      verified_at: Number(meta.verified_at || syncRow.synced_at || 0),
    };
  }

  return { allItems, byId, pcByCategory, stores, lastSync };
}

export async function getItemPriceHistory(db: D1Database, itemId: string): Promise<PriceHistoryPoint[]> {
  const res = await db
    .prepare(
      'SELECT day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at FROM price_history WHERE item_id = ? ORDER BY day_key ASC LIMIT 180'
    )
    .bind(itemId)
    .all<PriceHistoryPoint>();
  return res.results || [];
}

export interface DealCard {
  item: ComponentItem;
  deal_type: 'history_drop' | 'store_spread' | 'value_leader';
  deal_badge: string;
  savings_rub: number;
  savings_pct: number;
  compare_price: number;
  efficiency: ReturnType<typeof computePerformancePerRub>;
}

export function buildDealsFeed(
  allItems: ComponentItem[],
  opts: { category?: string; deal_type?: string; limit?: number }
): { deals: DealCard[]; summary: { history_drops: number; store_spreads: number; value_leaders: number; total_tracked: number } } {
  const inStock = allItems.filter((it) => it.in_stock && it.price > 0 && !it.is_trap);
  const filtered = inStock.filter((it) => {
    if (!opts.category || opts.category === 'all') return true;
    if (opts.category === 'pc_parts') return it.vertical === 'pc_parts';
    if (opts.category === 'peripheral') return it.vertical === 'peripheral';
    return it.category === opts.category;
  });

  const historyDeals: DealCard[] = [];
  const spreadDeals: DealCard[] = [];
  const valueDeals: DealCard[] = [];

  for (const it of filtered) {
    const ps = it.price_stats;
    const eff = computePerformancePerRub(it);
    if (ps && ps.history_drop_pct >= 2 && ps.history_drop_rub >= 200) {
      historyDeals.push({
        item: it,
        deal_type: 'history_drop',
        deal_badge: `−${Math.round(ps.history_drop_pct)}% к прошлым дням`,
        savings_rub: ps.history_drop_rub,
        savings_pct: ps.history_drop_pct,
        compare_price: ps.prev_price || ps.median_90d,
        efficiency: eff,
      });
    } else if (ps && ps.store_spread_pct >= 5 && ps.store_spread_rub >= 300) {
      spreadDeals.push({
        item: it,
        deal_type: 'store_spread',
        deal_badge: `−${Math.round(ps.store_spread_pct)}% дешевле конкурентов`,
        savings_rub: ps.store_spread_rub,
        savings_pct: ps.store_spread_pct,
        compare_price: it.price + ps.store_spread_rub,
        efficiency: eff,
      });
    } else if (eff.score >= 55) {
      valueDeals.push({
        item: it,
        deal_type: 'value_leader',
        deal_badge: `Топ цена/мощность · ${eff.score}/100`,
        savings_rub: 0,
        savings_pct: 0,
        compare_price: it.price,
        efficiency: eff,
      });
    }
  }

  historyDeals.sort((a, b) => b.savings_pct - a.savings_pct || b.savings_rub - a.savings_rub);
  spreadDeals.sort((a, b) => b.savings_pct - a.savings_pct || b.savings_rub - a.savings_rub);
  valueDeals.sort((a, b) => b.efficiency.value_index - a.efficiency.value_index);

  const dtype = opts.deal_type || 'all';
  let merged: DealCard[];
  if (dtype === 'history_drop') merged = historyDeals;
  else if (dtype === 'store_spread') merged = spreadDeals;
  else if (dtype === 'value_leader') merged = valueDeals.slice(0, 40);
  else merged = [...historyDeals, ...spreadDeals, ...valueDeals.slice(0, 24)];

  const limit = Math.max(1, Math.min(80, opts.limit || 40));
  return {
    deals: merged.slice(0, limit),
    summary: {
      history_drops: historyDeals.length,
      store_spreads: spreadDeals.length,
      value_leaders: Math.min(40, valueDeals.length),
      total_tracked: inStock.length,
    },
  };
}

// ---------- Price Sniper Alerts (D1 Persistent + Telegram Ready) ----------

export async function listPriceAlerts(db: D1Database, contactFilter?: string): Promise<PriceAlert[]> {
  if (contactFilter && contactFilter.trim()) {
    const res = await db
      .prepare('SELECT * FROM price_alerts WHERE contact = ? OR chat_id = ? ORDER BY created_at DESC LIMIT 100')
      .bind(contactFilter.trim(), contactFilter.trim())
      .all<PriceAlert>();
    return res.results || [];
  }
  const res = await db.prepare('SELECT * FROM price_alerts ORDER BY created_at DESC LIMIT 100').all<PriceAlert>();
  return res.results || [];
}

export async function createPriceAlert(
  db: D1Database,
  input: {
    item_id: string;
    item_name: string;
    category: string;
    target_price: number;
    current_price: number;
    channel: string;
    contact: string;
    chat_id?: string;
  }
): Promise<PriceAlert> {
  const id = `pa_${crypto.randomUUID().slice(0, 12)}`;
  const now = Date.now() / 1000;
  const triggered = input.current_price > 0 && input.current_price <= input.target_price;
  const status: PriceAlert['status'] = triggered ? 'triggered' : 'active';
  const triggeredAt = triggered ? now : 0;

  await db
    .prepare(
      `INSERT INTO price_alerts
        (id, item_id, item_name, category, target_price, initial_price, last_seen_price, channel, contact, chat_id, status, created_at, triggered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      input.item_id,
      input.item_name,
      input.category,
      Math.max(100, Math.round(input.target_price)),
      Math.max(0, Math.round(input.current_price)),
      Math.max(0, Math.round(input.current_price)),
      input.channel || 'web',
      input.contact || '',
      input.chat_id || '',
      status,
      now,
      triggeredAt
    )
    .run();

  return {
    id,
    item_id: input.item_id,
    item_name: input.item_name,
    category: input.category,
    target_price: Math.round(input.target_price),
    initial_price: Math.round(input.current_price),
    last_seen_price: Math.round(input.current_price),
    channel: input.channel || 'web',
    contact: input.contact || '',
    chat_id: input.chat_id || '',
    status,
    created_at: now,
    triggered_at: triggeredAt,
  };
}

export async function deletePriceAlert(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM price_alerts WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

export async function refreshMaterializedCatalogStats(db: D1Database): Promise<void> {
  const now = Date.now() / 1000;
  await db.batch([
    db
      .prepare(
        `UPDATE catalog_items SET
          best_price = COALESCE((SELECT MIN(so.price) FROM store_offers so WHERE so.item_id = catalog_items.id AND so.in_stock = 1 AND so.price > 0), 0),
          best_store_id = COALESCE((SELECT so.store_id FROM store_offers so WHERE so.item_id = catalog_items.id AND so.in_stock = 1 AND so.price > 0 ORDER BY so.price ASC LIMIT 1), ''),
          best_store_name = COALESCE((SELECT so.store_name FROM store_offers so WHERE so.item_id = catalog_items.id AND so.in_stock = 1 AND so.price > 0 ORDER BY so.price ASC LIMIT 1), 'Нет в наличии'),
          best_url = COALESCE((SELECT so.url FROM store_offers so WHERE so.item_id = catalog_items.id AND so.in_stock = 1 AND so.price > 0 ORDER BY so.price ASC LIMIT 1), ''),
          offers_count = (SELECT COUNT(*) FROM store_offers so WHERE so.item_id = catalog_items.id AND so.in_stock = 1 AND so.price > 0),
          in_stock = CASE WHEN EXISTS (SELECT 1 FROM store_offers so WHERE so.item_id = catalog_items.id AND so.in_stock = 1 AND so.price > 0) THEN 1 ELSE 0 END,
          store_spread_rub = MAX(0, COALESCE((SELECT MAX(so.price) - MIN(so.price) FROM store_offers so WHERE so.item_id = catalog_items.id AND so.in_stock = 1 AND so.price > 0), 0)),
          store_spread_pct = COALESCE((SELECT CASE WHEN COUNT(*) >= 2 AND MAX(so.price) > 0 THEN ROUND((MAX(so.price) - MIN(so.price)) * 100.0 / MAX(so.price), 1) ELSE 0 END FROM store_offers so WHERE so.item_id = catalog_items.id AND so.in_stock = 1 AND so.price > 0), 0),
          updated_at = ?`
      )
      .bind(now),
    db.prepare(
      `UPDATE catalog_items SET
        min_90d = COALESCE((SELECT MIN(ph.min_price) FROM price_history ph WHERE ph.item_id = catalog_items.id), best_price),
        max_90d = COALESCE((SELECT MAX(ph.max_price) FROM price_history ph WHERE ph.item_id = catalog_items.id), best_price),
        median_90d = COALESCE((SELECT CAST(ROUND(AVG(ph.min_price)) AS INTEGER) FROM price_history ph WHERE ph.item_id = catalog_items.id), best_price)
       WHERE in_stock = 1 AND best_price > 0`
    ),
    db.prepare(
      `UPDATE catalog_items SET
        history_drop_rub = MAX(0, median_90d - best_price),
        history_drop_pct = CASE WHEN median_90d > best_price AND median_90d > 0 THEN ROUND((median_90d - best_price) * 100.0 / median_90d, 1) ELSE 0 END
       WHERE in_stock = 1 AND best_price > 0`
    ),
  ]);
}

export async function recordDailyHistoryAndEvaluateAlerts(
  db: D1Database,
  tgBotToken?: string,
  publicBaseUrl?: string
): Promise<{ snapshots_written: number; alerts_triggered: number }> {
  const dayKey = todayDayKey();
  const now = Date.now() / 1000;

  // Set-based SQL upsert into price_history (scales to 50k+ items in 1 query)
  const histRes = await db
    .prepare(
      `INSERT INTO price_history
        (item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at)
       SELECT
        s.item_id,
        ?,
        MIN(s.price),
        CAST(ROUND(AVG(s.price)) AS INTEGER),
        MAX(s.price),
        COALESCE((SELECT so.store_id FROM store_offers so WHERE so.item_id = s.item_id AND so.in_stock = 1 AND so.price > 0 ORDER BY so.price ASC LIMIT 1), ''),
        COALESCE((SELECT so.store_name FROM store_offers so WHERE so.item_id = s.item_id AND so.in_stock = 1 AND so.price > 0 ORDER BY so.price ASC LIMIT 1), ''),
        COUNT(*),
        ?
       FROM store_offers s
       WHERE s.in_stock = 1 AND s.price > 0
       GROUP BY s.item_id
       ON CONFLICT(item_id, day_key) DO UPDATE SET
        min_price = MIN(price_history.min_price, excluded.min_price),
        avg_price = excluded.avg_price,
        max_price = MAX(price_history.max_price, excluded.max_price),
        best_store_id = CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_id ELSE price_history.best_store_id END,
        best_store_name = CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_name ELSE price_history.best_store_name END,
        offer_count = excluded.offer_count,
        recorded_at = excluded.recorded_at`
    )
    .bind(dayKey, now)
    .run();

  // Keep materialized columns on catalog_items 100% fresh
  await refreshMaterializedCatalogStats(db);

  // Evaluate active Price Sniper alerts directly via SQL JOIN
  const activeAlerts = await db
    .prepare(
      `SELECT pa.*, ci.best_price AS cur_price, ci.best_store_name AS cur_store, ci.best_url AS cur_url
       FROM price_alerts pa
       JOIN catalog_items ci ON ci.id = pa.item_id
       WHERE pa.status = 'active' AND ci.in_stock = 1 AND ci.best_price > 0`
    )
    .all<PriceAlert & { cur_price: number; cur_store: string; cur_url: string }>();

  let alertsTriggered = 0;
  for (const alert of activeAlerts.results || []) {
    const curPrice = Number(alert.cur_price);
    if (curPrice <= alert.target_price) {
      alertsTriggered += 1;
      await db
        .prepare("UPDATE price_alerts SET status = 'triggered', last_seen_price = ?, triggered_at = ? WHERE id = ?")
        .bind(curPrice, now, alert.id)
        .run();

      if (tgBotToken && alert.chat_id) {
        const text = [
          `🎯 Снайпер цен КОНФИГ: цель достигнута!`,
          ``,
          `📦 ${alert.item_name}`,
          `💰 Новая цена: ${curPrice.toLocaleString('ru-RU')} ₽ (ваша цель: ${alert.target_price.toLocaleString('ru-RU')} ₽)`,
          `🏪 Магазин: ${alert.cur_store}`,
          `🔗 Купить: ${alert.cur_url}`,
          publicBaseUrl ? `📊 Подробнее: ${publicBaseUrl}/?item=${encodeURIComponent(alert.item_id)}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        try {
          await fetch(`https://api.telegram.org/bot${tgBotToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: alert.chat_id, text, disable_web_page_preview: false }),
          });
        } catch (err) {
          console.error(JSON.stringify({ message: 'telegram alert send failed', alertId: alert.id, error: String(err) }));
        }
      }
    } else if (curPrice !== alert.last_seen_price) {
      await db.prepare('UPDATE price_alerts SET last_seen_price = ? WHERE id = ?').bind(curPrice, alert.id).run();
    }
  }

  return { snapshots_written: Number(histRes.meta?.changes ?? 0), alerts_triggered: alertsTriggered };
}

// ---------- Cloud Saved / Shared Builds ----------

export async function saveCloudBuild(
  db: D1Database,
  input: { title: string; profile: string; city: string; budget: number; part_ids: Record<string, string | null>; total_price: number }
): Promise<{ id: string; created_at: number }> {
  const id = `bld_${crypto.randomUUID().slice(0, 10)}`;
  const now = Date.now() / 1000;
  await db
    .prepare(
      'INSERT INTO saved_builds (id, title, profile, city, budget, part_ids_json, total_price, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(id, input.title, input.profile, input.city, input.budget, JSON.stringify(input.part_ids), input.total_price, now)
    .run();
  return { id, created_at: now };
}

export async function getCloudBuild(db: D1Database, id: string): Promise<Record<string, unknown> | null> {
  const row = await db.prepare('SELECT * FROM saved_builds WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!row) return null;
  return { ...row, part_ids: safeJson(String(row.part_ids_json || '{}'), {}) };
}

// ---------- Partner YML / XML Feed Ingestion into D1 ----------

function extractXmlTag(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  if (!m) return '';
  return m[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function normTokens(text: string): Set<string> {
  const stop = new Set(['процессор', 'видеокарта', 'материнская', 'плата', 'оперативная', 'память', 'блок', 'питания', 'ssd', 'oem', 'box', 'монитор', 'ноутбук']);
  const cleaned = text.toLowerCase().replace(/[^a-zа-я0-9+]+/g, ' ').split(/\s+/);
  return new Set(cleaned.filter((t) => t.length >= 2 && !stop.has(t)));
}

export async function ingestYmlFeedXml(
  db: D1Database,
  xmlContent: string,
  sourceLabel = 'uploaded_yml',
  tgBotToken?: string,
  publicBaseUrl?: string
): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  const now = Date.now() / 1000;
  const company = extractXmlTag(xmlContent.slice(0, 4000), 'company') || extractXmlTag(xmlContent.slice(0, 4000), 'name') || 'Партнёр (YML)';
  const storeName = company.includes('YML') ? company : `${company} (YML-фид)`;
  const storeId = `yml_${sourceLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 24)}`;

  const itemsRes = await db.prepare('SELECT id, name, mpn FROM catalog_items').all<{ id: string; name: string; mpn: string }>();
  const mpnMap = new Map<string, string>();
  const tokenIndex: Array<{ id: string; tokens: Set<string> }> = [];
  for (const r of itemsRes.results || []) {
    if (r.mpn) mpnMap.set(r.mpn.trim().toUpperCase(), r.id);
    tokenIndex.push({ id: r.id, tokens: normTokens(r.name) });
  }

  await db
    .prepare('INSERT OR REPLACE INTO stores (id, name, domain, delivery, live_supported) VALUES (?, ?, ?, ?, 1)')
    .bind(storeId, storeName, '', 'Импортированный YML-фид')
    .run();

  const offerRegex = /<offer\b([^>]*)>([\s\S]*?)<\/offer>/gi;
  let match: RegExpExecArray | null;
  let matched = 0;
  let updated = 0;
  let unmatched = 0;
  const stmts: D1PreparedStatement[] = [];

  while ((match = offerRegex.exec(xmlContent)) !== null) {
    const attrs = match[1] || '';
    const inner = match[2] || '';
    const available = !/available\s*=\s*["']false["']/i.test(attrs);
    const price = Math.round(Number(extractXmlTag(inner, 'price')));
    if (!Number.isFinite(price) || price <= 0) continue;

    const name = extractXmlTag(inner, 'name') || extractXmlTag(inner, 'model');
    const vc = extractXmlTag(inner, 'vendorCode').toUpperCase();
    const url = extractXmlTag(inner, 'url');
    const pic = extractXmlTag(inner, 'picture');

    let itemId = vc ? mpnMap.get(vc) : undefined;
    if (!itemId && name) {
      const toks = normTokens(name);
      let bestId: string | undefined;
      let bestScore = 0;
      for (const ref of tokenIndex) {
        if (!ref.tokens.size) continue;
        let inter = 0;
        for (const t of toks) if (ref.tokens.has(t)) inter += 1;
        const union = toks.size + ref.tokens.size - inter;
        const sc = union > 0 ? inter / union : 0;
        if (sc > bestScore) {
          bestScore = sc;
          bestId = ref.id;
        }
      }
      if (bestScore >= 0.58) itemId = bestId;
    }

    if (!itemId) {
      unmatched += 1;
      continue;
    }

    matched += 1;
    updated += 1;
    stmts.push(
      db
        .prepare(
          `INSERT INTO store_offers
            (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(item_id, store_id) DO UPDATE SET
             store_name = excluded.store_name,
             price = excluded.price,
             in_stock = excluded.in_stock,
             url = excluded.url,
             raw_title = excluded.raw_title,
             image_url = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE store_offers.image_url END,
             verified_at = excluded.verified_at`
        )
        .bind(itemId, storeId, storeName, price, available ? 1 : 0, url, name, pic, `${price}|${available}`, now)
    );
  }

  for (let i = 0; i < stmts.length; i += 100) {
    await db.batch(stmts.slice(i, i + 100));
  }

  const durationMs = Date.now() - t0;
  await db
    .prepare(
      'INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)'
    )
    .bind(sourceLabel, matched, updated, unmatched, durationMs, JSON.stringify({ store: storeName, verified_at: now }), now)
    .run();

  const histRes = await recordDailyHistoryAndEvaluateAlerts(db, tgBotToken, publicBaseUrl);

  return {
    store: storeName,
    store_id: storeId,
    matched,
    updated,
    unchanged: 0,
    unmatched,
    duration_ms: durationMs,
    ...histRes,
  };
}
