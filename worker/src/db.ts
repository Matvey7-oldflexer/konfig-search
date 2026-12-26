import hwCatalog from '../../data/hardware_catalog.json';
import { hydratePcBuilderPart, isEligibleExtraBuilderItem, selectExtraBuilderSubset } from './builderCatalog';
import { invalidateCatalogCaches, isD1QuotaBlocked, isD1QuotaError, workerCache } from './cache';
import {
  ALLOWED_CATALOG_CATEGORIES,
  normalizeStoreFilter,
  parseStoreFilterSet,
  sanitizeHttpUrl,
  type AnyCategory,
  type ComponentItem,
  type ConfiguratorSlot,
  type PcCategory,
  type PriceAlert,
  type PriceHistoryPoint,
  type PriceStats,
  type StoreMeta,
  type StoreOffer,
  type Vertical,
} from './types';
import { computePerformancePerRub } from './search';
import { computeWeightedMedian90d, type PriceHistoryInput } from './priceStats';
import { extractRichSpecs, isCanonicalItemId } from './specExtractor';

const PC_CATEGORIES: PcCategory[] = ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case'];
const SUPPORT_CATEGORIES: PcCategory[] = ['mobo', 'ram', 'ssd', 'psu', 'cooler', 'case'];
const CANONICAL_PC_IDS: string[] = ((hwCatalog.components || []) as Array<{ id: string }>).map((c) => c.id);
const CANONICAL_PC_ID_SET = new Set<string>(CANONICAL_PC_IDS);
const EXTRA_PC_GPU_QUERY = `SELECT * FROM catalog_items WHERE in_stock = 1 AND is_trap = 0 AND category = 'gpu' AND best_price >= 220000 ORDER BY best_price DESC LIMIT 40`;
const EXTRA_PC_PSU_QUERY = `SELECT * FROM catalog_items WHERE in_stock = 1 AND is_trap = 0 AND category = 'psu' ORDER BY overall_score DESC, value_index DESC, best_price ASC LIMIT 35`;
const EXTRA_PC_RAM_QUERY = `SELECT * FROM catalog_items WHERE in_stock = 1 AND is_trap = 0 AND category = 'ram' AND best_price >= 170000 ORDER BY best_price DESC LIMIT 25`;
const META_TTL_MS = 15 * 60_000;
const PC_CATALOG_TTL_MS = 15 * 60_000;

const GROUP_TO_CATS_META: Record<string, string[]> = {
  pc_parts: ['gpu', 'cpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case'],
  monitors_laptops: ['monitor', 'laptop'],
  computers: ['laptop', 'monitor'],
};

// Runtime DDL flags removed: catalog_cache and price_alerts.owner_key must be managed via migrations/.

async function readD1CacheEntry<T>(
  db: D1Database,
  cacheKey: string
): Promise<{ data: T | null; syncId: number; lastSyncRow: Record<string, unknown> | null }> {
  try {
    const [syncRes, cacheRes] = await db.batch([
      db.prepare('SELECT *, COALESCE((SELECT MAX(id) FROM sync_log WHERE updated > 0), id, 0) AS cache_sync_id FROM sync_log ORDER BY id DESC LIMIT 1'),
      db.prepare('SELECT payload_json, sync_id FROM catalog_cache WHERE cache_key = ? LIMIT 1').bind(cacheKey),
    ]);
    const syncRow = ((syncRes?.results || [])[0] || null) as Record<string, unknown> | null;
    const latestSyncId = Number(syncRow?.cache_sync_id ?? syncRow?.id ?? 0);
    const cacheRow = ((cacheRes?.results || [])[0] || null) as { payload_json?: string; sync_id?: number } | null;
    if (cacheRow?.payload_json && Number(cacheRow.sync_id || 0) === latestSyncId) {
      const parsed = safeJson<T | null>(cacheRow.payload_json, null);
      if (parsed) {
        return { data: parsed, syncId: latestSyncId, lastSyncRow: syncRow };
      }
    }
    return { data: null, syncId: latestSyncId, lastSyncRow: syncRow };
  } catch (err) {
    if (isD1QuotaError(err)) throw err;
    const msg = err instanceof Error ? err.message : String(err || '');
    if (msg.toLowerCase().includes('no such table') && msg.toLowerCase().includes('catalog_cache')) {
      console.warn(JSON.stringify({ message: 'catalog_cache missing: run migrations/0006_d1_read_optimization.sql' }));
    }
    try {
      const syncRow = await db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 1').first<Record<string, unknown>>();
      return { data: null, syncId: Number(syncRow?.id || 0), lastSyncRow: syncRow || null };
    } catch (innerErr) {
      if (isD1QuotaError(innerErr)) throw innerErr;
      return { data: null, syncId: 0, lastSyncRow: null };
    }
  }
}

async function writeD1CacheEntry(db: D1Database, cacheKey: string, payload: unknown, syncId: number): Promise<void> {
  if (isD1QuotaBlocked()) return;
  try {
    const serialized = JSON.stringify(payload);
    // Stay well below Cloudflare D1's single-row 1 MB safe threshold
    if (serialized.length > 900_000) return;
    await db
      .prepare(
        `INSERT INTO catalog_cache (cache_key, payload_json, sync_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           payload_json = excluded.payload_json,
           sync_id = excluded.sync_id,
           updated_at = excluded.updated_at
         WHERE catalog_cache.sync_id != excluded.sync_id OR catalog_cache.payload_json != excluded.payload_json`
      )
      .bind(cacheKey, serialized, syncId, Math.floor(Date.now() / 1000))
      .run();
  } catch {
    // Best-effort cache write — never fail read requests if D1 write quota or mock DB rejects it
  }
}

export async function invalidateD1CatalogCache(db: D1Database): Promise<void> {
  invalidateCatalogCaches();
  if (isD1QuotaBlocked()) return;
  try {
    await db.prepare('DELETE FROM catalog_cache').run();
  } catch {
    // Ignore if table not yet created or D1 write quota reached
  }
}

function formatSyncRow(syncRow: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!syncRow) return null;
  const meta = safeJson<Record<string, unknown>>(String(syncRow.meta_json || '{}'), {});
  return { ...syncRow, meta, verified_at: Number(meta.verified_at || syncRow.synced_at || 0) };
}

function buildLoadedCatalogForStore(
  baseItems: ComponentItem[],
  storeFilter: string,
  stores: StoreMeta[],
  lastSync: Record<string, unknown> | null
): LoadedCatalog {
  const sf = normalizeStoreFilter(storeFilter);
  const allowedStores = parseStoreFilterSet(sf);
  const pcByCategory: Record<PcCategory, ComponentItem[]> = {
    cpu: [], gpu: [], mobo: [], ram: [], ssd: [], psu: [], cooler: [], case: [],
  };
  const allItems: ComponentItem[] = [];
  const byId = new Map<string, ComponentItem>();

  for (const raw of baseItems) {
    const offers =
      !allowedStores
        ? raw.offers
        : raw.offers.filter((o) => allowedStores.has(o.store_id.toLowerCase()) && o.in_stock);
    const best = offers[0] || null;
    const item: ComponentItem =
      !allowedStores
        ? raw
        : {
            ...raw,
            price: best ? best.price : 0,
            in_stock: Boolean(best),
            url: best ? best.url : '',
            store: best ? best.store_name : 'Нет в наличии',
            store_id: best ? best.store_id : '',
            raw_title: best ? best.raw_title || raw.name : raw.name,
            image_url: best?.image_url || raw.image_url || '',
            verified_at: best ? best.verified_at : 0,
            offers,
          };
    allItems.push(item);
    byId.set(item.id, item);
    if (item.in_stock && PC_CATEGORIES.includes(item.category as PcCategory)) {
      pcByCategory[item.category as PcCategory].push(item);
    }
  }
  for (const cat of PC_CATEGORIES) pcByCategory[cat].sort((a, b) => a.price - b.price);
  return { allItems, byId, pcByCategory, stores, lastSync };
}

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
  best_price?: number;
  best_store_id?: string;
  best_store_name?: string;
  best_url?: string;
  in_stock?: number;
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

function cleanDisplayPunct(raw: unknown): string {
  return String(raw ?? '').replace(/\s*[\u00b7\u2022\u2219\u22c5\u2027]\s*/g, ', ');
}

export function todayDayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function rowToPcBuilderItem(
  row: DbItemRow,
  offers: StoreOffer[],
  hydrateExtra: boolean
): ComponentItem {
  const sortedOffers = [...offers].sort((a, b) => a.price - b.price);
  const best = sortedOffers[0] || null;
  const img = sortedOffers.find((o) => o.image_url)?.image_url || sanitizeHttpUrl(row.image_url);
  const rawSpecs = safeJson<Record<string, unknown>>(row.specs_json, {});
  const combinedRawTitle = [...new Set(sortedOffers.map((o) => o.raw_title).filter(Boolean))].join(' ');
  const hasDns = sortedOffers.some((o) => o.store_id === 'dns') || String(row.best_store_id || '') === 'dns';
  const richSpecs = extractRichSpecs(
    row.category,
    row.name,
    row.description || '',
    combinedRawTitle || row.name,
    rawSpecs,
    isCanonicalItemId(row.id) || hasDns
  );
  const price = best ? best.price : Number(row.best_price || 0);
  const inStock = sortedOffers.length > 0 ? Boolean(best) : Boolean(row.in_stock) && price > 0;
  const item: ComponentItem = {
    id: row.id,
    vertical: 'pc_parts',
    category: row.category as AnyCategory,
    name: row.name,
    brand: row.brand,
    mpn: row.mpn || '',
    price,
    in_stock: inStock,
    tier: Number(row.tier),
    specs: richSpecs,
    benchmarks: safeJson<Record<string, number>>(row.benchmarks_json, {}),
    description: cleanDisplayPunct(row.description),
    url: best ? best.url : sanitizeHttpUrl(row.best_url),
    store: best ? best.store_name : String(row.best_store_name || 'Нет в наличии'),
    store_id: best ? best.store_id : String(row.best_store_id || ''),
    raw_title: best ? best.raw_title || row.name : row.name,
    image_url: img,
    verified_at: best ? best.verified_at : 0,
    offers: sortedOffers,
    is_trap: Boolean(row.is_trap),
  };
  return hydrateExtra ? hydratePcBuilderPart(item) : item;
}

export async function loadPcBuilderCatalog(db: D1Database, storeFilter = 'all'): Promise<LoadedCatalog> {
  const sf = normalizeStoreFilter(storeFilter);
  const cacheKey = `pc_cat:${sf}`;
  const cached = workerCache.get(cacheKey) as LoadedCatalog | undefined;
  if (cached) return cached;

  // If 'all' is already cached in isolate memory, filter by store in JS with 0 D1 reads!
  const cachedAll = sf !== 'all' ? (workerCache.get('pc_cat:all') as LoadedCatalog | undefined) : undefined;
  if (cachedAll) {
    const filtered = buildLoadedCatalogForStore(cachedAll.allItems, sf, cachedAll.stores, cachedAll.lastSync);
    workerCache.set(cacheKey, filtered, PC_CATALOG_TTL_MS);
    return filtered;
  }

  // Try 2-row persistent D1 catalog_cache before running ~450-row PK & top-N queries
  const cachedStores = (workerCache.get('stores_list') as StoreMeta[] | undefined) || [];
  const d1Cached = await readD1CacheEntry<{ items: ComponentItem[]; lastSync: Record<string, unknown> | null }>(
    db,
    'pc_builder_v3'
  );
  if (d1Cached.data && Array.isArray(d1Cached.data.items) && d1Cached.data.items.length > 0) {
    const allLoaded = buildLoadedCatalogForStore(d1Cached.data.items, 'all', cachedStores, d1Cached.data.lastSync);
    workerCache.set('pc_cat:all', allLoaded, PC_CATALOG_TTL_MS);
    if (sf === 'all') return allLoaded;
    const filtered = buildLoadedCatalogForStore(d1Cached.data.items, sf, cachedStores, d1Cached.data.lastSync);
    workerCache.set(cacheKey, filtered, PC_CATALOG_TTL_MS);
    return filtered;
  }

  // Cold rebuild: fetch canonical PC builder models via PK chunks + bounded index queries for flagship AI/WS hardware
  const itemRows: DbItemRow[] = [];
  const offerRows: DbOfferRow[] = [];
  const stmts: D1PreparedStatement[] = [];
  const chunkSize = 75;
  for (let i = 0; i < CANONICAL_PC_IDS.length; i += chunkSize) {
    const chunk = CANONICAL_PC_IDS.slice(i, i + chunkSize);
    const ph = chunk.map(() => '?').join(',');
    stmts.push(db.prepare(`SELECT * FROM catalog_items WHERE id IN (${ph})`).bind(...chunk));
    stmts.push(db.prepare(`SELECT * FROM store_offers WHERE item_id IN (${ph}) AND +in_stock = 1`).bind(...chunk));
  }
  const extraGpuIdx = stmts.length;
  stmts.push(db.prepare(EXTRA_PC_GPU_QUERY));
  const extraPsuIdx = stmts.length;
  stmts.push(db.prepare(EXTRA_PC_PSU_QUERY));
  const extraRamIdx = stmts.length;
  stmts.push(db.prepare(EXTRA_PC_RAM_QUERY));

  const batchRes = await db.batch(stmts);
  const chunkPairs = Math.ceil(CANONICAL_PC_IDS.length / chunkSize);
  for (let c = 0; c < chunkPairs; c++) {
    itemRows.push(...((batchRes[c * 2]?.results || []) as unknown as DbItemRow[]));
    offerRows.push(...((batchRes[c * 2 + 1]?.results || []) as unknown as DbOfferRow[]));
  }

  const offersByItem = new Map<string, StoreOffer[]>();
  const appendOfferRows = (rows: DbOfferRow[]) => {
    for (const o of rows) {
      const arr = offersByItem.get(o.item_id) ?? [];
      arr.push({
        store_id: o.store_id,
        store_name: o.store_name,
        price: Number(o.price),
        in_stock: Boolean(o.in_stock),
        url: sanitizeHttpUrl(o.url),
        raw_title: o.raw_title,
        image_url: sanitizeHttpUrl(o.image_url),
        verified_at: Number(o.verified_at),
      });
      offersByItem.set(o.item_id, arr);
    }
  };
  appendOfferRows(offerRows);

  const baseItems: ComponentItem[] = [];
  for (const row of itemRows) {
    baseItems.push(rowToPcBuilderItem(row, offersByItem.get(row.id) || [], false));
  }

  const extraRowMap = new Map<string, DbItemRow>();
  for (const idx of [extraGpuIdx, extraPsuIdx, extraRamIdx]) {
    for (const row of (batchRes[idx]?.results || []) as unknown as DbItemRow[]) {
      if (!CANONICAL_PC_ID_SET.has(row.id) && !extraRowMap.has(row.id)) {
        extraRowMap.set(row.id, row);
      }
    }
  }
  const extraCandidateRows: DbItemRow[] = [];
  for (const row of extraRowMap.values()) {
    const prelim = rowToPcBuilderItem(row, [], true);
    if (isEligibleExtraBuilderItem(prelim)) extraCandidateRows.push(row);
  }
  if (extraCandidateRows.length > 0) {
    const extraIds = extraCandidateRows.map((r) => r.id);
    const offerStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < extraIds.length; i += 60) {
      const chunk = extraIds.slice(i, i + 60);
      offerStmts.push(
        db.prepare(`SELECT * FROM store_offers WHERE item_id IN (${chunk.map(() => '?').join(',')}) AND +in_stock = 1`).bind(...chunk)
      );
    }
    const extraOffersRes = await db.batch(offerStmts);
    for (const res of extraOffersRes) {
      appendOfferRows((res?.results || []) as unknown as DbOfferRow[]);
    }
    const hydratedExtras = extraCandidateRows.map((row) => rowToPcBuilderItem(row, offersByItem.get(row.id) || [], true));
    for (const item of selectExtraBuilderSubset(hydratedExtras)) {
      baseItems.push(item);
    }
  }

  const lastSync = formatSyncRow(d1Cached.lastSyncRow);
  if (baseItems.length > 0) {
    await writeD1CacheEntry(db, 'pc_builder_v3', { items: baseItems, lastSync }, d1Cached.syncId);
  }

  const allLoaded = buildLoadedCatalogForStore(baseItems, 'all', cachedStores, lastSync);
  workerCache.set('pc_cat:all', allLoaded, PC_CATALOG_TTL_MS);
  if (sf === 'all') return allLoaded;
  const filtered = buildLoadedCatalogForStore(baseItems, sf, cachedStores, lastSync);
  workerCache.set(cacheKey, filtered, PC_CATALOG_TTL_MS);
  return filtered;
}

interface CompactMonitorEntry {
  id: string;
  n: string;
  b: string;
  t: number;
  sp: Record<string, unknown>;
  bm: Record<string, number>;
  im: string;
  os: number;
  vi: number;
  of: Array<[string, string, number, string, string, string, number]>;
}

function filterMonitorsForStore(baseItems: ComponentItem[], storeFilter: string): ComponentItem[] {
  const allowedStores = parseStoreFilterSet(storeFilter);
  const out: ComponentItem[] = [];
  for (const raw of baseItems) {
    if (!allowedStores) {
      if (raw.in_stock && raw.price > 0) out.push(raw);
      continue;
    }
    const offers = raw.offers.filter((o) => allowedStores.has(o.store_id.toLowerCase()) && o.in_stock && o.price > 0);
    if (!offers.length) continue;
    const best = offers[0];
    out.push({
      ...raw,
      price: best.price,
      in_stock: true,
      url: best.url,
      store: best.store_name,
      store_id: best.store_id,
      raw_title: best.raw_title || raw.name,
      image_url: best.image_url || raw.image_url || '',
      verified_at: best.verified_at,
      offers,
    });
  }
  out.sort((a, b) => a.price - b.price);
  return out;
}

function unpackCompactMonitors(entries: CompactMonitorEntry[]): ComponentItem[] {
  return entries.map((e) => {
    const offers: StoreOffer[] = (e.of || [])
      .map((o) => ({
        store_id: o[0],
        store_name: o[1],
        price: Number(o[2]),
        in_stock: true,
        url: sanitizeHttpUrl(o[3]),
        raw_title: o[4] || e.n,
        image_url: sanitizeHttpUrl(o[5] || e.im),
        verified_at: Number(o[6] || 0),
      }))
      .sort((a, b) => a.price - b.price);
    const best = offers[0] || null;
    return {
      id: e.id,
      vertical: 'monitor',
      category: 'monitor',
      name: e.n,
      brand: e.b,
      mpn: '',
      price: best ? best.price : 0,
      in_stock: Boolean(best),
      tier: Number(e.t || 2),
      specs: e.sp || {},
      benchmarks: e.bm || {},
      description: '',
      url: best ? best.url : '',
      store: best ? best.store_name : 'Нет в наличии',
      store_id: best ? best.store_id : '',
      raw_title: best ? best.raw_title : e.n,
      image_url: best?.image_url || sanitizeHttpUrl(e.im),
      verified_at: best ? best.verified_at : 0,
      offers,
      is_trap: false,
      overall_score: Number(e.os || 50),
      value_index: Number(e.vi || 0),
    };
  });
}

export async function loadMonitorsForBuilder(db: D1Database, storeFilter = 'all'): Promise<ComponentItem[]> {
  const sf = normalizeStoreFilter(storeFilter);
  const cacheKey = `mon_cat:${sf}`;
  const cached = workerCache.get(cacheKey) as ComponentItem[] | undefined;
  if (cached) return cached;

  const rawList = workerCache.get('mon_raw_list') as ComponentItem[] | undefined;
  if (rawList) {
    const out = filterMonitorsForStore(rawList, sf);
    workerCache.set(cacheKey, out, PC_CATALOG_TTL_MS);
    return out;
  }

  const d1Cached = await readD1CacheEntry<CompactMonitorEntry[]>(db, 'monitors_builder_v2');
  if (d1Cached.data && Array.isArray(d1Cached.data) && d1Cached.data.length > 0) {
    const allMonitors = unpackCompactMonitors(d1Cached.data);
    workerCache.set('mon_raw_list', allMonitors, PC_CATALOG_TTL_MS);
    const out = filterMonitorsForStore(allMonitors, sf);
    workerCache.set(cacheKey, out, PC_CATALOG_TTL_MS);
    return out;
  }

  const itemsRes = await db
    .prepare(
      `SELECT id, name, brand, tier, specs_json, benchmarks_json, image_url, best_price, best_store_id, best_store_name, best_url, overall_score, value_index, updated_at
       FROM catalog_items
       WHERE in_stock = 1 AND is_trap = 0 AND category = 'monitor' AND best_price > 0`
    )
    .all<DbItemRow & { best_price?: number; best_store_id?: string; best_store_name?: string; best_url?: string; overall_score?: number; value_index?: number }>();
  const itemRows = itemsRes.results || [];
  const ids = itemRows.map((r) => r.id);
  const offersByItem = new Map<string, StoreOffer[]>();
  if (ids.length > 0) {
    const offerStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < ids.length; i += 75) {
      const chunk = ids.slice(i, i + 75);
      const ph = chunk.map(() => '?').join(',');
      offerStmts.push(
        db.prepare(`SELECT item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, verified_at FROM store_offers WHERE item_id IN (${ph}) AND +in_stock = 1`).bind(...chunk)
      );
    }
    const batchRes = await db.batch(offerStmts);
    for (const r of batchRes) {
      for (const o of (r.results || []) as unknown as DbOfferRow[]) {
        if (Number(o.price || 0) <= 0) continue;
        const arr = offersByItem.get(o.item_id) ?? [];
        arr.push({
          store_id: o.store_id,
          store_name: o.store_name,
          price: Number(o.price),
          in_stock: Boolean(o.in_stock),
          url: sanitizeHttpUrl(o.url),
          raw_title: o.raw_title,
          image_url: sanitizeHttpUrl(o.image_url),
          verified_at: Number(o.verified_at || 0),
        });
        offersByItem.set(o.item_id, arr);
      }
    }
  }

  const compactEntries: CompactMonitorEntry[] = [];
  for (const row of itemRows) {
    const offers = offersByItem.get(row.id) || [];
    offers.sort((a, b) => a.price - b.price);
    if (!offers.length && Number(row.best_price || 0) > 0) {
      offers.push({
        store_id: String(row.best_store_id || ''),
        store_name: String(row.best_store_name || ''),
        price: Number(row.best_price || 0),
        in_stock: true,
        url: sanitizeHttpUrl(row.best_url),
        raw_title: row.name,
        image_url: sanitizeHttpUrl(row.image_url),
        verified_at: Number(row.updated_at || 0),
      });
    }
    if (!offers.length) continue;
    const rowImg = sanitizeHttpUrl(offers.find((o) => o.image_url)?.image_url || row.image_url);
    const rawSpecs = safeJson<Record<string, unknown>>(row.specs_json, {});
    const combinedRawTitle = [...new Set(offers.map((o) => o.raw_title).filter(Boolean))].join(' ');
    const richSpecs = extractRichSpecs('monitor', row.name, '', combinedRawTitle || row.name, rawSpecs, offers.some((o) => o.store_id === 'dns'));
    compactEntries.push({
      id: row.id,
      n: row.name,
      b: row.brand,
      t: Number(row.tier || 2),
      sp: richSpecs,
      bm: safeJson<Record<string, number>>(row.benchmarks_json, {}),
      im: rowImg,
      os: Number(row.overall_score || 50),
      vi: Number(row.value_index || 0),
      of: offers.map((o) => [
        o.store_id,
        o.store_name,
        o.price,
        o.url,
        o.raw_title && o.raw_title !== row.name ? o.raw_title : '',
        o.image_url && o.image_url !== rowImg ? o.image_url : '',
        o.verified_at || 0,
      ]),
    });
  }

  if (compactEntries.length > 0) {
    await writeD1CacheEntry(db, 'monitors_builder_v2', compactEntries, d1Cached.syncId);
  }
  const allMonitors = unpackCompactMonitors(compactEntries);
  workerCache.set('mon_raw_list', allMonitors, PC_CATALOG_TTL_MS);
  const out = filterMonitorsForStore(allMonitors, sf);
  workerCache.set(cacheKey, out, PC_CATALOG_TTL_MS);
  return out;
}

const STORE_DISPLAY_NAMES: Record<string, string> = {
  dns: 'DNS',
  compday: 'CompDay',
  regard: 'Регард',
  '28bit': '28bit',
  oldi: 'ОЛДИ',
  kns: 'KNS',
};

function resolveStoreDisplayName(storeId: string): string {
  const sid = String(storeId || '').trim().toLowerCase();
  if (STORE_DISPLAY_NAMES[sid]) return STORE_DISPLAY_NAMES[sid];
  const cachedStores = workerCache.get('stores_list') as StoreMeta[] | undefined;
  const hit = cachedStores?.find((s) => s.id.toLowerCase() === sid);
  return hit?.name || storeId || 'Магазин';
}

interface D1ChunkedManifest {
  chunked: boolean;
  parts?: number;
  items?: unknown[];
}

async function readD1ChunkedCacheEntry<T>(
  db: D1Database,
  baseKey: string
): Promise<{ data: T[] | null; syncId: number }> {
  try {
    const keys = [baseKey, `${baseKey}:1`, `${baseKey}:2`, `${baseKey}:3`];
    const [syncRes, cacheRes] = await db.batch([
      db.prepare('SELECT id FROM sync_log ORDER BY id DESC LIMIT 1'),
      db
        .prepare(`SELECT cache_key, payload_json, sync_id FROM catalog_cache WHERE cache_key IN (?, ?, ?, ?)`)
        .bind(...keys),
    ]);
    const syncRow = ((syncRes?.results || [])[0] || null) as { id?: number } | null;
    const latestSyncId = Number(syncRow?.id || 0);
    const rows = (cacheRes?.results || []) as Array<{ cache_key?: string; payload_json?: string; sync_id?: number }>;
    const byKey = new Map<string, { payload_json: string; sync_id: number }>();
    for (const r of rows) {
      if (r.cache_key && r.payload_json) {
        byKey.set(r.cache_key, { payload_json: r.payload_json, sync_id: Number(r.sync_id || 0) });
      }
    }
    const manifestRow = byKey.get(baseKey);
    if (!manifestRow || manifestRow.sync_id !== latestSyncId) {
      return { data: null, syncId: latestSyncId };
    }
    const parsed = safeJson<D1ChunkedManifest | T[] | null>(manifestRow.payload_json, null);
    if (!parsed) return { data: null, syncId: latestSyncId };
    if (Array.isArray(parsed)) {
      return { data: parsed as T[], syncId: latestSyncId };
    }
    if (!parsed.chunked && Array.isArray(parsed.items)) {
      return { data: parsed.items as T[], syncId: latestSyncId };
    }
    const parts = Math.max(0, Math.min(3, Number(parsed.parts || 0)));
    if (!parts) return { data: null, syncId: latestSyncId };
    const out: T[] = [];
    for (let i = 1; i <= parts; i++) {
      const partRow = byKey.get(`${baseKey}:${i}`);
      if (!partRow || partRow.sync_id !== latestSyncId) return { data: null, syncId: latestSyncId };
      const partItems = safeJson<T[] | null>(partRow.payload_json, null);
      if (!Array.isArray(partItems)) return { data: null, syncId: latestSyncId };
      out.push(...partItems);
    }
    return { data: out, syncId: latestSyncId };
  } catch (err) {
    if (isD1QuotaError(err)) throw err;
    try {
      const syncRow = await db.prepare('SELECT id FROM sync_log ORDER BY id DESC LIMIT 1').first<{ id?: number }>();
      return { data: null, syncId: Number(syncRow?.id || 0) };
    } catch (innerErr) {
      if (isD1QuotaError(innerErr)) throw innerErr;
      return { data: null, syncId: 0 };
    }
  }
}

async function writeD1ChunkedCacheEntry<T>(
  db: D1Database,
  baseKey: string,
  items: T[],
  syncId: number
): Promise<void> {
  if (isD1QuotaBlocked() || !items.length) return;
  try {
    const MAX_CHUNK_BYTES = 700_000;
    const chunks: T[][] = [];
    let current: T[] = [];
    let approxBytes = 32;
    for (const entry of items) {
      const s = JSON.stringify(entry);
      if (current.length > 0 && approxBytes + s.length + 2 > MAX_CHUNK_BYTES) {
        chunks.push(current);
        current = [entry];
        approxBytes = s.length + 32;
      } else {
        current.push(entry);
        approxBytes += s.length + 2;
      }
    }
    if (current.length > 0) chunks.push(current);
    if (chunks.length > 3) return;

    const nowSec = Math.floor(Date.now() / 1000);
    const rowsToWrite: Array<[string, string]> = [];
    if (chunks.length === 1) {
      const single = JSON.stringify({ chunked: false, items: chunks[0] });
      if (single.length > 880_000) return;
      rowsToWrite.push([baseKey, single]);
    } else {
      rowsToWrite.push([baseKey, JSON.stringify({ chunked: true, parts: chunks.length })]);
      for (let i = 0; i < chunks.length; i++) {
        const partJson = JSON.stringify(chunks[i]);
        if (partJson.length > 880_000) return;
        rowsToWrite.push([`${baseKey}:${i + 1}`, partJson]);
      }
    }

    const stmts = rowsToWrite.map(([k, json]) =>
      db
        .prepare(
          `INSERT INTO catalog_cache (cache_key, payload_json, sync_id, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(cache_key) DO UPDATE SET
             payload_json = excluded.payload_json,
             sync_id = excluded.sync_id,
             updated_at = excluded.updated_at
           WHERE catalog_cache.sync_id != excluded.sync_id OR catalog_cache.payload_json != excluded.payload_json`
        )
        .bind(k, json, syncId, nowSec)
    );
    await db.batch(stmts);
  } catch {
    // Best-effort cache write
  }
}

interface CompactConfiguratorEntry {
  id: string;
  n: string;
  b: string;
  t: number;
  sp: Record<string, unknown>;
  bm: Record<string, number>;
  im: string;
  os: number;
  vi: number;
  of: Array<[string, number]>;
}

function filterCategoryItemsForStore(baseItems: ComponentItem[], storeFilter: string): ComponentItem[] {
  const allowedStores = parseStoreFilterSet(storeFilter);
  const out: ComponentItem[] = [];
  for (const raw of baseItems) {
    if (!allowedStores) {
      if (raw.in_stock && raw.price > 0) out.push(raw);
      continue;
    }
    const offers = raw.offers.filter((o) => allowedStores.has(o.store_id.toLowerCase()) && o.in_stock && o.price > 0);
    if (!offers.length) continue;
    const best = offers[0];
    out.push({
      ...raw,
      price: best.price,
      in_stock: true,
      url: best.url,
      store: best.store_name,
      store_id: best.store_id,
      raw_title: best.raw_title || raw.name,
      image_url: best.image_url || raw.image_url || '',
      verified_at: best.verified_at,
      offers,
    });
  }
  out.sort((a, b) => a.price - b.price);
  return out;
}

function unpackCompactConfiguratorItems(
  entries: CompactConfiguratorEntry[],
  category: ConfiguratorSlot
): ComponentItem[] {
  const vertical: Vertical = category === 'monitor' ? 'monitor' : 'pc_parts';
  return entries.map((e) => {
    const offers: StoreOffer[] = (e.of || [])
      .map(([storeId, price]) => ({
        store_id: storeId,
        store_name: resolveStoreDisplayName(storeId),
        price: Number(price),
        in_stock: true,
        url: '',
        raw_title: e.n,
        image_url: sanitizeHttpUrl(e.im),
        verified_at: 0,
      }))
      .sort((a, b) => a.price - b.price);
    const best = offers[0] || null;
    return {
      id: e.id,
      vertical,
      category,
      name: e.n,
      brand: e.b,
      mpn: '',
      price: best ? best.price : 0,
      in_stock: Boolean(best),
      tier: Number(e.t || 2),
      specs: e.sp || {},
      benchmarks: e.bm || {},
      description: '',
      url: '',
      store: best ? best.store_name : 'Нет в наличии',
      store_id: best ? best.store_id : '',
      raw_title: e.n,
      image_url: sanitizeHttpUrl(e.im),
      verified_at: 0,
      offers,
      is_trap: false,
      overall_score: Number(e.os || 50),
      value_index: Number(e.vi || 0),
    };
  });
}

/**
 * Loads all active non-trap items in a single Configurator category from memory, chunked D1 cache,
 * or indexed SQL + PK-chunked store_offers (0 scans, <=3 rows_read on warm D1 cache).
 */
export async function loadConfiguratorCategory(
  db: D1Database,
  category: ConfiguratorSlot,
  storeFilter = 'all'
): Promise<ComponentItem[]> {
  if (category === 'monitor') {
    return loadMonitorsForBuilder(db, storeFilter);
  }
  const sf = normalizeStoreFilter(storeFilter);
  const cacheKey = `cfg_cat:${category}:${sf}`;
  const cached = workerCache.get(cacheKey) as ComponentItem[] | undefined;
  if (cached) return cached;

  const rawKey = `cfg_raw:${category}`;
  const rawList = workerCache.get(rawKey) as ComponentItem[] | undefined;
  if (rawList) {
    const out = filterCategoryItemsForStore(rawList, sf);
    workerCache.set(cacheKey, out, PC_CATALOG_TTL_MS);
    return out;
  }

  const d1Cached = await readD1ChunkedCacheEntry<CompactConfiguratorEntry>(db, `cfg_cat_v1:${category}`);
  if (d1Cached.data && d1Cached.data.length > 0) {
    const allItems = unpackCompactConfiguratorItems(d1Cached.data, category);
    workerCache.set(rawKey, allItems, PC_CATALOG_TTL_MS);
    const out = filterCategoryItemsForStore(allItems, sf);
    workerCache.set(cacheKey, out, PC_CATALOG_TTL_MS);
    return out;
  }

  const itemsRes = await db
    .prepare(
      `SELECT id, name, brand, tier, specs_json, benchmarks_json, image_url, best_price, best_store_id, overall_score, value_index
       FROM catalog_items
       WHERE in_stock = 1 AND is_trap = 0 AND category = ? AND best_price > 0`
    )
    .bind(category)
    .all<DbItemRow & { overall_score?: number; value_index?: number }>();
  const itemRows = itemsRes.results || [];
  const ids = itemRows.map((r) => r.id);
  const offersByItem = new Map<string, Array<[string, number]>>();
  if (ids.length > 0) {
    const offerStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < ids.length; i += 75) {
      const chunk = ids.slice(i, i + 75);
      const ph = chunk.map(() => '?').join(',');
      offerStmts.push(
        db
          .prepare(`SELECT item_id, store_id, price FROM store_offers WHERE item_id IN (${ph}) AND +in_stock = 1`)
          .bind(...chunk)
      );
    }
    const batchRes = await db.batch(offerStmts);
    for (const r of batchRes) {
      for (const o of (r.results || []) as unknown as Array<{ item_id: string; store_id: string; price: number }>) {
        const p = Number(o.price || 0);
        if (p <= 0 || !o.store_id) continue;
        const arr = offersByItem.get(o.item_id) ?? [];
        const existingIdx = arr.findIndex(([sid]) => sid === o.store_id);
        if (existingIdx >= 0) {
          if (p < arr[existingIdx][1]) arr[existingIdx][1] = p;
        } else {
          arr.push([o.store_id, p]);
        }
        offersByItem.set(o.item_id, arr);
      }
    }
  }

  const compactEntries: CompactConfiguratorEntry[] = [];
  for (const row of itemRows) {
    const offers = offersByItem.get(row.id) || [];
    offers.sort((a, b) => a[1] - b[1]);
    if (!offers.length && Number(row.best_price || 0) > 0 && row.best_store_id) {
      offers.push([String(row.best_store_id), Number(row.best_price)]);
    }
    if (!offers.length) continue;
    const rawSpecs = safeJson<Record<string, unknown>>(row.specs_json, {});
    const hasDns = offers.some(([sid]) => sid === 'dns');
    const richSpecs = extractRichSpecs(
      category,
      row.name,
      '',
      row.name,
      rawSpecs,
      isCanonicalItemId(row.id) || hasDns
    );
    compactEntries.push({
      id: row.id,
      n: row.name,
      b: row.brand,
      t: Number(row.tier || 2),
      sp: richSpecs,
      bm: safeJson<Record<string, number>>(row.benchmarks_json, {}),
      im: sanitizeHttpUrl(row.image_url),
      os: Number(row.overall_score || 50),
      vi: Number(row.value_index || 0),
      of: offers,
    });
  }

  if (compactEntries.length > 0) {
    await writeD1ChunkedCacheEntry(db, `cfg_cat_v1:${category}`, compactEntries, d1Cached.syncId);
  }
  const allItems = unpackCompactConfiguratorItems(compactEntries, category);
  workerCache.set(rawKey, allItems, PC_CATALOG_TTL_MS);
  const out = filterCategoryItemsForStore(allItems, sf);
  workerCache.set(cacheKey, out, PC_CATALOG_TTL_MS);
  return out;
}

export async function loadFastStoresList(
  db: D1Database,
  preloadedStores?: Array<Record<string, unknown>>
): Promise<StoreMeta[]> {
  if (!preloadedStores) {
    const cached = workerCache.get('stores_list') as StoreMeta[] | undefined;
    if (cached) return cached;
  }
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
      delivery: cleanDisplayPunct(s.delivery),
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
  workerCache.set('stores_list', out, META_TTL_MS);
  return out;
}

export interface CategoryStat {
  count: number;
  median_price: number;
  min_price: number;
}

export interface FastMetaSummary {
  counts: Record<string, number>;
  verticalCounts: Record<string, number>;
  categoryStats?: Record<string, CategoryStat>;
  totalInStock: number;
  pcInStock: number;
  stores: StoreMeta[];
  lastSync: Record<string, unknown> | null;
}

export interface CatalogMetaBundle extends FastMetaSummary {
  categoryStats: Record<string, CategoryStat>;
  supportBaseline: number;
  dealsSummary: {
    total_tracked: number;
    history_drops: number;
    store_spreads: number;
    value_leaders: number;
  };
  dealsCatCounts: Record<string, Record<string, number>>;
  brands: Record<string, Array<{ name: string; count: number }>>;
}

export async function loadCatalogMetaBundle(db: D1Database): Promise<CatalogMetaBundle> {
  const cached = workerCache.get('meta_bundle_v4') as CatalogMetaBundle | undefined;
  if (cached) return cached;

  // 2 single-row PK reads in D1 instead of full-table scans on cold isolate!
  const d1Cached = await readD1CacheEntry<CatalogMetaBundle>(db, 'meta_bundle_v4');
  if (d1Cached.data && d1Cached.data.counts && Array.isArray(d1Cached.data.stores) && d1Cached.data.categoryStats) {
    const normalizedStores = d1Cached.data.stores.map((s) => ({
      ...s,
      delivery: cleanDisplayPunct(s.delivery),
    }));
    const freshLastSync = formatSyncRow(d1Cached.lastSyncRow);
    const normalizedBundle = {
      ...d1Cached.data,
      stores: normalizedStores,
      lastSync: freshLastSync || d1Cached.data.lastSync,
    };
    workerCache.set('meta_bundle_v4', normalizedBundle, META_TTL_MS);
    workerCache.set('meta_summary', normalizedBundle, META_TTL_MS);
    workerCache.set('stores_list', normalizedStores, META_TTL_MS);
    return normalizedBundle;
  }

  // Once-per-sync cold rebuild: aggregate counts, deals summary, deals categories, support baseline, and brands
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `SELECT vertical, category,
              COUNT(*) AS cnt,
              SUM(CASE WHEN history_drop_pct >= 2 THEN 1 ELSE 0 END) AS hd,
              SUM(CASE WHEN store_spread_pct >= 4 THEN 1 ELSE 0 END) AS ss,
              SUM(CASE WHEN overall_score >= 65 THEN 1 ELSE 0 END) AS vl65,
              SUM(CASE WHEN overall_score >= 55 THEN 1 ELSE 0 END) AS vl55,
              SUM(CASE WHEN history_drop_pct >= 2 OR store_spread_pct >= 4 OR overall_score >= 60 THEN 1 ELSE 0 END) AS da,
              MIN(best_price) AS min_p
       FROM catalog_items
       WHERE in_stock = 1 AND best_price > 0 AND is_trap = 0
       GROUP BY vertical, category`
    ),
    db.prepare(
      `SELECT category, brand, COUNT(*) AS cnt
       FROM catalog_items
       WHERE in_stock = 1 AND best_price > 0 AND is_trap = 0
       GROUP BY category, brand`
    ),
  ];
  const chunkSize = 75;
  const pcChunks: string[][] = [];
  for (let i = 0; i < CANONICAL_PC_IDS.length; i += chunkSize) {
    const chunk = CANONICAL_PC_IDS.slice(i, i + chunkSize);
    pcChunks.push(chunk);
    stmts.push(
      db.prepare(`SELECT COUNT(*) AS cnt FROM catalog_items WHERE in_stock = 1 AND id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk)
    );
  }
  const pcStoreOffset = stmts.length;
  for (const chunk of pcChunks) {
    stmts.push(
      db
        .prepare(`SELECT store_id, item_id FROM store_offers WHERE +in_stock = 1 AND item_id IN (${chunk.map(() => '?').join(',')})`)
        .bind(...chunk)
    );
  }
  const monStoreIdx = stmts.length;
  stmts.push(
    db.prepare(
      `SELECT o.store_id, COUNT(DISTINCT o.item_id) AS cnt
       FROM store_offers o
       JOIN catalog_items c ON c.id = o.item_id
       WHERE +o.in_stock = 1 AND c.in_stock = 1 AND c.is_trap = 0 AND c.category = 'monitor' AND c.best_price > 0
       GROUP BY o.store_id`
    )
  );
  const metaExtraGpuIdx = stmts.length;
  stmts.push(db.prepare(EXTRA_PC_GPU_QUERY));
  const metaExtraPsuIdx = stmts.length;
  stmts.push(db.prepare(EXTRA_PC_PSU_QUERY));
  const metaExtraRamIdx = stmts.length;
  stmts.push(db.prepare(EXTRA_PC_RAM_QUERY));
  const catStatsIdx = stmts.length;
  stmts.push(
    db.prepare(
      `WITH ranked AS (
         SELECT category,
                best_price,
                ROW_NUMBER() OVER (PARTITION BY category ORDER BY best_price) AS rn,
                COUNT(*) OVER (PARTITION BY category) AS cnt
         FROM catalog_items
         WHERE in_stock = 1 AND is_trap = 0 AND best_price > 0
       )
       SELECT category,
              MAX(cnt) AS cnt,
              MIN(best_price) AS min_p,
              CAST(ROUND(AVG(CASE WHEN rn IN ((cnt + 1) / 2, (cnt + 2) / 2) THEN best_price END)) AS INTEGER) AS median_p
       FROM ranked
       GROUP BY category`
    )
  );

  const [batchRes, baseStores] = await Promise.all([db.batch(stmts), loadFastStoresList(db)]);
  const groupRows = (batchRes[0]?.results || []) as unknown as Array<{
    vertical: string;
    category: string;
    cnt: number;
    hd: number;
    ss: number;
    vl65: number;
    vl55: number;
    da: number;
    min_p: number;
  }>;
  const brandRows = (batchRes[1]?.results || []) as unknown as Array<{ category: string; brand: string; cnt: number }>;

  const counts: Record<string, number> = {};
  const verticalCounts: Record<string, number> = {};
  const dealsCatAll: Record<string, number> = {};
  const dealsCatDrop: Record<string, number> = {};
  const dealsCatSpread: Record<string, number> = {};
  const dealsCatValue: Record<string, number> = {};
  const minByCat = new Map<string, number>();

  let totalInStock = 0;
  let historyDrops = 0;
  let storeSpreads = 0;
  let valueLeaders = 0;

  for (const r of groupRows) {
    if (!ALLOWED_CATALOG_CATEGORIES.has(r.category)) continue;
    const n = Number(r.cnt || 0);
    const hd = Number(r.hd || 0);
    const ss = Number(r.ss || 0);
    const vl65 = Number(r.vl65 || 0);
    const vl55 = Number(r.vl55 || 0);
    const da = Number(r.da || 0);
    const mp = Number(r.min_p || 0);

    counts[r.category] = (counts[r.category] || 0) + n;
    verticalCounts[r.vertical] = (verticalCounts[r.vertical] || 0) + n;
    totalInStock += n;
    historyDrops += hd;
    storeSpreads += ss;
    valueLeaders += vl65;

    if (da > 0) dealsCatAll[r.category] = (dealsCatAll[r.category] || 0) + da;
    if (hd > 0) dealsCatDrop[r.category] = (dealsCatDrop[r.category] || 0) + hd;
    if (ss > 0) dealsCatSpread[r.category] = (dealsCatSpread[r.category] || 0) + ss;
    if (vl55 > 0) dealsCatValue[r.category] = (dealsCatValue[r.category] || 0) + vl55;
    if (mp > 0) {
      const prev = minByCat.get(r.category);
      if (prev === undefined || mp < prev) minByCat.set(r.category, mp);
    }
  }

  const categoryStats: Record<string, CategoryStat> = {};
  for (const r of (batchRes[catStatsIdx]?.results || []) as unknown as Array<{
    category: string;
    cnt: number;
    min_p: number;
    median_p: number;
  }>) {
    if (!ALLOWED_CATALOG_CATEGORIES.has(r.category)) continue;
    const count = Number(r.cnt || 0);
    if (count <= 0) continue;
    categoryStats[r.category] = {
      count,
      median_price: Math.max(0, Number(r.median_p || r.min_p || 0)),
      min_price: Math.max(0, Number(r.min_p || 0)),
    };
  }

  let supportBaseline = 0;
  for (const cat of SUPPORT_CATEGORIES) {
    supportBaseline += minByCat.get(cat) || 0;
  }

  const brandMaps: Record<string, Map<string, number>> = { all: new Map() };
  for (const r of brandRows) {
    if (!ALLOWED_CATALOG_CATEGORIES.has(r.category)) continue;
    const br = String(r.brand || '').trim();
    const n = Number(r.cnt || 0);
    if (!br || n <= 0) continue;
    brandMaps.all.set(br, (brandMaps.all.get(br) || 0) + n);
    if (!brandMaps[r.category]) brandMaps[r.category] = new Map();
    brandMaps[r.category].set(br, (brandMaps[r.category].get(br) || 0) + n);
  }
  for (const [grp, cats] of Object.entries(GROUP_TO_CATS_META)) {
    const gm = new Map<string, number>();
    for (const c of cats) {
      const cm = brandMaps[c];
      if (!cm) continue;
      for (const [br, cnt] of cm.entries()) gm.set(br, (gm.get(br) || 0) + cnt);
    }
    brandMaps[grp] = gm;
  }
  const brands: Record<string, Array<{ name: string; count: number }>> = {};
  for (const [key, map] of Object.entries(brandMaps)) {
    brands[key] = [...map.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 24)
      .map(([name, count]) => ({ name, count }));
  }

  let pcInStock = 0;
  for (let i = 2; i < pcStoreOffset; i++) {
    const row = (batchRes[i]?.results || [])[0] as { cnt?: number } | undefined;
    pcInStock += Number(row?.cnt || 0);
  }

  const pcItemsByStore = new Map<string, Set<string>>();
  for (let i = pcStoreOffset; i < monStoreIdx; i++) {
    for (const row of (batchRes[i]?.results || []) as unknown as Array<{ store_id?: string; item_id?: string }>) {
      if (!row.store_id || !row.item_id) continue;
      const set = pcItemsByStore.get(row.store_id) ?? new Set<string>();
      set.add(row.item_id);
      pcItemsByStore.set(row.store_id, set);
    }
  }
  const monCountsByStore = new Map<string, number>();
  for (const row of (batchRes[monStoreIdx]?.results || []) as unknown as Array<{ store_id?: string; cnt?: number }>) {
    if (row.store_id) monCountsByStore.set(row.store_id, Number(row.cnt || 0));
  }

  const metaExtraRows = new Map<string, DbItemRow>();
  for (const idx of [metaExtraGpuIdx, metaExtraPsuIdx, metaExtraRamIdx]) {
    for (const row of (batchRes[idx]?.results || []) as unknown as DbItemRow[]) {
      if (!CANONICAL_PC_ID_SET.has(row.id) && !metaExtraRows.has(row.id)) {
        metaExtraRows.set(row.id, row);
      }
    }
  }
  const metaExtraCandidates: DbItemRow[] = [];
  for (const row of metaExtraRows.values()) {
    if (isEligibleExtraBuilderItem(rowToPcBuilderItem(row, [], true))) {
      metaExtraCandidates.push(row);
    }
  }
  if (metaExtraCandidates.length > 0) {
    const extraIds = metaExtraCandidates.map((r) => r.id);
    const offerStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < extraIds.length; i += 60) {
      const chunk = extraIds.slice(i, i + 60);
      offerStmts.push(
        db.prepare(`SELECT store_id, item_id, price, raw_title FROM store_offers WHERE +in_stock = 1 AND item_id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk)
      );
    }
    const extraOfferRes = await db.batch(offerStmts);
    const offersByExtra = new Map<string, StoreOffer[]>();
    for (const res of extraOfferRes) {
      for (const o of (res?.results || []) as unknown as Array<{ store_id: string; item_id: string; price: number; raw_title: string }>) {
        if (!o.store_id || !o.item_id) continue;
        const arr = offersByExtra.get(o.item_id) ?? [];
        arr.push({
          store_id: o.store_id,
          store_name: o.store_id,
          price: Number(o.price || 0),
          in_stock: true,
          url: '',
          raw_title: o.raw_title || '',
          image_url: '',
          verified_at: 0,
        });
        offersByExtra.set(o.item_id, arr);
      }
    }
    const selectedExtras = selectExtraBuilderSubset(
      metaExtraCandidates.map((row) => rowToPcBuilderItem(row, offersByExtra.get(row.id) || [], true))
    );
    pcInStock += selectedExtras.length;
    for (const item of selectedExtras) {
      for (const o of item.offers) {
        if (!o.store_id) continue;
        const set = pcItemsByStore.get(o.store_id) ?? new Set<string>();
        set.add(item.id);
        pcItemsByStore.set(o.store_id, set);
      }
    }
  }

  const stores = baseStores.map((s) => ({
    ...s,
    pc_in_stock_models: pcItemsByStore.get(s.id)?.size ?? 0,
    monitor_in_stock_models: monCountsByStore.get(s.id) ?? 0,
  }));
  workerCache.set('stores_list', stores, META_TTL_MS);

  const lastSync = formatSyncRow(d1Cached.lastSyncRow);
  const bundle: CatalogMetaBundle = {
    counts,
    verticalCounts,
    categoryStats,
    totalInStock,
    pcInStock,
    stores,
    lastSync,
    supportBaseline,
    dealsSummary: {
      total_tracked: totalInStock,
      history_drops: historyDrops,
      store_spreads: storeSpreads,
      value_leaders: valueLeaders,
    },
    dealsCatCounts: {
      all: dealsCatAll,
      history_drop: dealsCatDrop,
      store_spread: dealsCatSpread,
      value_leader: dealsCatValue,
    },
    brands,
  };

  if (totalInStock > 0) {
    await writeD1CacheEntry(db, 'meta_bundle_v4', bundle, d1Cached.syncId);
  }
  workerCache.set('meta_bundle_v4', bundle, META_TTL_MS);
  workerCache.set('meta_summary', bundle, META_TTL_MS);
  return bundle;
}

export async function loadFastMetaSummary(db: D1Database): Promise<FastMetaSummary> {
  return loadCatalogMetaBundle(db);
}

export async function loadItemsByIds(db: D1Database, ids: string[]): Promise<ComponentItem[]> {
  const clean = ids.filter(Boolean).slice(0, 30);
  if (!clean.length) return [];
  const ph = clean.map(() => '?').join(',');
  const [itemsRes, offersRes] = await db.batch([
    db.prepare(`SELECT * FROM catalog_items WHERE id IN (${ph})`).bind(...clean),
    db.prepare(`SELECT * FROM store_offers WHERE item_id IN (${ph}) AND +in_stock = 1`).bind(...clean),
  ]);
  const offersByItem = new Map<string, StoreOffer[]>();
  for (const o of (offersRes.results || []) as unknown as DbOfferRow[]) {
    const arr = offersByItem.get(o.item_id) ?? [];
    arr.push({
      store_id: o.store_id,
      store_name: o.store_name,
      price: Number(o.price),
      in_stock: Boolean(o.in_stock),
      url: sanitizeHttpUrl(o.url),
      raw_title: o.raw_title,
      image_url: sanitizeHttpUrl(o.image_url),
      verified_at: Number(o.verified_at),
    });
    offersByItem.set(o.item_id, arr);
  }
  const map = new Map<string, ComponentItem>();
  for (const row of (itemsRes.results || []) as unknown as DbItemRow[]) {
    const offers = offersByItem.get(row.id) || [];
    offers.sort((a, b) => a.price - b.price);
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
      description: cleanDisplayPunct(row.description),
      url: best ? best.url : '',
      store: best ? best.store_name : 'Нет в наличии',
      store_id: best ? best.store_id : '',
      raw_title: best ? best.raw_title || row.name : row.name,
      image_url: best?.image_url || sanitizeHttpUrl(row.image_url),
      verified_at: best ? best.verified_at : 0,
      offers,
      is_trap: Boolean(row.is_trap),
    });
  }
  return clean.map((id) => map.get(id)).filter((x): x is ComponentItem => Boolean(x));
}

interface CompactHeatmapEntry {
  id: string;
  c: 'cpu' | 'gpu';
  n: string;
  b: string;
  t: number;
  tr: number;
  sp: Record<string, unknown>;
  bm: Record<string, number>;
  of: Array<[string, string, number]>;
}

function unpackHeatmapList(
  entries: CompactHeatmapEntry[],
  storeFilter: string
): { cpu: ComponentItem[]; gpu: ComponentItem[] } {
  const sf = normalizeStoreFilter(storeFilter);
  const allowedStores = parseStoreFilterSet(sf);
  const cpu: ComponentItem[] = [];
  const gpu: ComponentItem[] = [];
  for (const e of entries) {
    const matchedOffers = !allowedStores ? e.of : e.of.filter((o) => allowedStores.has(o[0].toLowerCase()));
    if (!matchedOffers.length) continue;
    const best = matchedOffers[0];
    const item: ComponentItem = {
      id: e.id,
      vertical: 'pc_parts',
      category: e.c,
      name: e.n,
      brand: e.b,
      mpn: '',
      price: best[2],
      in_stock: true,
      tier: e.t,
      specs: e.sp || {},
      benchmarks: e.bm || {},
      description: '',
      url: '',
      store: best[1],
      store_id: best[0],
      raw_title: e.n,
      image_url: '',
      verified_at: 0,
      offers: matchedOffers.map((o) => ({
        store_id: o[0],
        store_name: o[1],
        price: o[2],
        in_stock: true,
        url: '',
        raw_title: e.n,
        image_url: '',
        verified_at: 0,
      })),
      is_trap: Boolean(e.tr),
    };
    if (item.price <= 0) continue;
    if (e.c === 'cpu') cpu.push(item);
    else gpu.push(item);
  }
  cpu.sort((a, b) => a.price - b.price);
  gpu.sort((a, b) => a.price - b.price);
  return { cpu, gpu };
}

export async function loadHeatmapCpuGpu(
  db: D1Database,
  storeFilter = 'all'
): Promise<{ cpu: ComponentItem[]; gpu: ComponentItem[] }> {
  const sf = normalizeStoreFilter(storeFilter);
  const cacheKey = `hm_cpugpu:${sf}`;
  const cached = workerCache.get(cacheKey) as { cpu: ComponentItem[]; gpu: ComponentItem[] } | undefined;
  if (cached) return cached;

  const rawEntriesCached = workerCache.get('hm_entries_raw') as CompactHeatmapEntry[] | undefined;
  if (rawEntriesCached) {
    const out = unpackHeatmapList(rawEntriesCached, sf);
    workerCache.set(cacheKey, out, PC_CATALOG_TTL_MS);
    return out;
  }

  // Try 2-row persistent D1 catalog_cache first
  const d1Cached = await readD1CacheEntry<CompactHeatmapEntry[]>(db, 'heatmap_cpugpu_v1');
  if (d1Cached.data && Array.isArray(d1Cached.data) && d1Cached.data.length > 0) {
    workerCache.set('hm_entries_raw', d1Cached.data, PC_CATALOG_TTL_MS);
    const out = unpackHeatmapList(d1Cached.data, sf);
    workerCache.set(cacheKey, out, PC_CATALOG_TTL_MS);
    return out;
  }

  // Cold rebuild: indexed CPU & GPU fetch + PK-chunked store_offers (NO full store_offers scan!)
  const itemsRes = await db
    .prepare(
      `SELECT id, category, name, brand, tier, is_trap, specs_json, benchmarks_json, best_price, best_store_id, best_store_name
       FROM catalog_items
       WHERE in_stock = 1 AND category IN ('cpu', 'gpu') AND best_price > 0`
    )
    .all<DbItemRow & { best_price?: number; best_store_id?: string; best_store_name?: string }>();
  const itemRows = itemsRes.results || [];

  const ids = itemRows.map((r) => r.id);
  const offersByItem = new Map<string, Array<[string, string, number]>>();
  if (ids.length > 0) {
    const offerStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < ids.length; i += 75) {
      const chunk = ids.slice(i, i + 75);
      const ph = chunk.map(() => '?').join(',');
      offerStmts.push(
        db.prepare(`SELECT item_id, store_id, store_name, price FROM store_offers WHERE item_id IN (${ph}) AND +in_stock = 1`).bind(...chunk)
      );
    }
    const batchRes = await db.batch(offerStmts);
    for (const r of batchRes) {
      for (const o of (r.results || []) as unknown as Array<{ item_id: string; store_id: string; store_name: string; price: number }>) {
        const p = Number(o.price || 0);
        if (p <= 0) continue;
        const arr = offersByItem.get(o.item_id) ?? [];
        arr.push([o.store_id, o.store_name, p]);
        offersByItem.set(o.item_id, arr);
      }
    }
  }

  const compactEntries: CompactHeatmapEntry[] = [];
  for (const row of itemRows) {
    if (row.category !== 'cpu' && row.category !== 'gpu') continue;
    const offers = offersByItem.get(row.id) || [];
    offers.sort((a, b) => a[2] - b[2]);
    if (!offers.length && Number(row.best_price || 0) > 0) {
      offers.push([String(row.best_store_id || ''), String(row.best_store_name || ''), Number(row.best_price)]);
    }
    if (!offers.length) continue;
    const rawSp = safeJson<Record<string, unknown>>(row.specs_json, {});
    const rawBm = safeJson<Record<string, number>>(row.benchmarks_json, {});
    const slimSp: Record<string, unknown> = {};
    if (rawSp.vendor !== undefined) slimSp.vendor = rawSp.vendor;
    if (rawSp.gpu_model !== undefined) slimSp.gpu_model = rawSp.gpu_model;
    if (rawSp.vram_gb !== undefined) slimSp.vram_gb = rawSp.vram_gb;
    if (rawSp.cores !== undefined) slimSp.cores = rawSp.cores;
    if (rawSp.socket !== undefined) slimSp.socket = rawSp.socket;
    const slimBm: Record<string, number> = {};
    if (rawBm.passmark_score !== undefined) slimBm.passmark_score = Number(rawBm.passmark_score);

    compactEntries.push({
      id: row.id,
      c: row.category,
      n: row.name,
      b: row.brand,
      t: Number(row.tier || 2),
      tr: Number(row.is_trap || 0),
      sp: slimSp,
      bm: slimBm,
      of: offers,
    });
  }

  if (compactEntries.length > 0) {
    await writeD1CacheEntry(db, 'heatmap_cpugpu_v1', compactEntries, d1Cached.syncId);
  }
  workerCache.set('hm_entries_raw', compactEntries, PC_CATALOG_TTL_MS);
  const result = unpackHeatmapList(compactEntries, sf);
  workerCache.set(cacheKey, result, PC_CATALOG_TTL_MS);
  return result;
}

export async function loadUnifiedCatalog(db: D1Database, storeFilter = 'all'): Promise<LoadedCatalog> {
  const sf = normalizeStoreFilter(storeFilter);
  const allowedStores = parseStoreFilterSet(sf);
  const storePlaceholders = allowedStores ? [...allowedStores].map(() => '?').join(',') : '';

  const [itemsRes, offersRes, histAggRes, prevHistRes, storesRes, syncRes] = await db.batch([
    db.prepare('SELECT * FROM catalog_items'),
    allowedStores
      ? db.prepare(`SELECT * FROM store_offers WHERE store_id IN (${storePlaceholders}) AND in_stock = 1 ORDER BY price ASC`).bind(...allowedStores)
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
      description: cleanDisplayPunct(row.description),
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
      delivery: cleanDisplayPunct(r.delivery),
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
      'SELECT day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at FROM price_history WHERE item_id = ? ORDER BY day_key DESC LIMIT 180'
    )
    .bind(itemId)
    .all<PriceHistoryPoint>();
  return (res.results || []).slice().reverse();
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
    if (opts.category === 'monitors_laptops' || opts.category === 'computers') {
      return it.category === 'monitor' || it.category === 'laptop';
    }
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
        deal_badge: `Топ цена/мощность: ${eff.score}/100`,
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

// ---------- Price Sniper Alerts (D1 Persistent + Owner-Scoped + Telegram Ready) ----------

function isMissingOwnerKeyError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return msg.includes('no such column') && msg.includes('owner_key');
}

function missingAlertsOwnerSchemaError(): Error {
  return new Error('Схема price_alerts устарела (отсутствует колонка owner_key): примените миграцию migrations/0006_d1_read_optimization.sql.');
}

export async function listPriceAlerts(
  db: D1Database,
  contactFilter?: string,
  ownerKey?: string
): Promise<PriceAlert[]> {
  const cleanOwner = (ownerKey || '').trim().slice(0, 64);
  const cleanContact = (contactFilter || '').trim().slice(0, 80);

  // Never dump all users' alerts/Telegram contacts when no owner/contact filter is supplied
  if (!cleanOwner && !cleanContact) {
    return [];
  }

  if (cleanOwner) {
    try {
      const res = await db
        .prepare('SELECT * FROM price_alerts WHERE owner_key = ? ORDER BY created_at DESC LIMIT 60')
        .bind(cleanOwner)
        .all<PriceAlert>();
      return res.results || [];
    } catch (err) {
      if (isMissingOwnerKeyError(err)) throw missingAlertsOwnerSchemaError();
      throw err;
    }
  }

  const res = await db
    .prepare('SELECT * FROM price_alerts WHERE contact = ? OR chat_id = ? ORDER BY created_at DESC LIMIT 60')
    .bind(cleanContact, cleanContact)
    .all<PriceAlert>();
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
    owner_key?: string;
  }
): Promise<PriceAlert> {
  const ownerKey = (input.owner_key || '').trim().slice(0, 64);
  if (ownerKey) {
    try {
      const cntRow = await db
        .prepare('SELECT COUNT(*) AS cnt FROM price_alerts WHERE owner_key = ?')
        .bind(ownerKey)
        .first<{ cnt: number }>();
      if (Number(cntRow?.cnt || 0) >= 40) {
        throw new Error('Достигнут лимит (40 отслеживаний на устройство). Удалите неактуальные.');
      }
    } catch (err) {
      if (isMissingOwnerKeyError(err)) throw missingAlertsOwnerSchemaError();
      throw err;
    }
  }

  const id = `pa_${crypto.randomUUID().slice(0, 12)}`;
  const now = Date.now() / 1000;
  const triggered = input.current_price > 0 && input.current_price <= input.target_price;
  const status: PriceAlert['status'] = triggered ? 'triggered' : 'active';
  const triggeredAt = triggered ? now : 0;
  const deliveryStatus = (input.channel || 'web') === 'telegram' && input.chat_id ? 'pending' : 'web_only';

  try {
    await db
      .prepare(
        `INSERT INTO price_alerts
          (id, item_id, item_name, category, target_price, initial_price, last_seen_price, channel, contact, chat_id, status, created_at, triggered_at, owner_key, delivery_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        input.item_id,
        input.item_name.slice(0, 180),
        input.category.slice(0, 32),
        Math.max(100, Math.round(input.target_price)),
        Math.max(0, Math.round(input.current_price)),
        Math.max(0, Math.round(input.current_price)),
        input.channel || 'web',
        (input.contact || '').slice(0, 80),
        (input.chat_id || '').slice(0, 32),
        status,
        now,
        triggeredAt,
        ownerKey,
        deliveryStatus
      )
      .run();
  } catch (err) {
    if (isMissingOwnerKeyError(err)) throw missingAlertsOwnerSchemaError();
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (msg.includes('no column named delivery_status')) {
      await db
        .prepare(
          `INSERT INTO price_alerts
            (id, item_id, item_name, category, target_price, initial_price, last_seen_price, channel, contact, chat_id, status, created_at, triggered_at, owner_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          id,
          input.item_id,
          input.item_name.slice(0, 180),
          input.category.slice(0, 32),
          Math.max(100, Math.round(input.target_price)),
          Math.max(0, Math.round(input.current_price)),
          Math.max(0, Math.round(input.current_price)),
          input.channel || 'web',
          (input.contact || '').slice(0, 80),
          (input.chat_id || '').slice(0, 32),
          status,
          now,
          triggeredAt,
          ownerKey
        )
        .run();
    } else {
      throw err;
    }
  }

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

export async function deletePriceAlert(db: D1Database, id: string, ownerKey: string): Promise<boolean> {
  const cleanOwner = (ownerKey || '').trim().slice(0, 64);
  if (!cleanOwner) return false;
  try {
    const res = await db
      .prepare('DELETE FROM price_alerts WHERE id = ? AND owner_key = ?')
      .bind(id, cleanOwner)
      .run();
    return (res.meta.changes ?? 0) > 0;
  } catch (err) {
    if (isMissingOwnerKeyError(err)) throw missingAlertsOwnerSchemaError();
    throw err;
  }
}

interface OfferStatRow {
  item_id: string;
  store_id: string;
  store_name: string;
  price: number;
  url: string;
}

interface HistStatRow {
  item_id: string;
  min_90d: number;
  max_90d: number;
  median_90d: number;
}

interface CurrentCatalogStatRow {
  id: string;
  category: string;
  best_price: number;
  best_store_id: string;
  best_url: string;
  offers_count: number;
  in_stock: number;
  overall_score: number;
  value_index: number;
  store_spread_rub: number;
  history_drop_rub: number;
}

interface LatestHistRow {
  item_id: string;
  last_day: string;
  min_price: number;
  max_price: number;
  best_store_id: string;
  offer_count: number;
}

export async function refreshMaterializedCatalogStats(
  db: D1Database,
  onlyItemIds?: string[],
  opts?: { skipCacheInvalidate?: boolean; preloadedOffersByItem?: Map<string, OfferStatRow[]> }
): Promise<number> {
  const now = Date.now() / 1000;
  const dayKey = todayDayKey();
  const uniqueIds = onlyItemIds ? [...new Set(onlyItemIds.filter(Boolean))] : null;
  if (uniqueIds && uniqueIds.length === 0) return 0;

  // Fetch offers (reusing preloaded offers when supplied!), raw history points, and current materialized rows + 19-row category benefit anchors
  const offersByItem = new Map<string, OfferStatRow[]>(opts?.preloadedOffersByItem || undefined);
  const histRowsByItem = new Map<string, PriceHistoryInput[]>();
  const aggHistFallbackByItem = new Map<string, HistStatRow>();
  const currentByItem = new Map<string, CurrentCatalogStatRow>();
  const catMaxBen = new Map<string, number>();
  const targetIds: string[] = [];

  const absorbHistRow = (h: Partial<PriceHistoryInput & HistStatRow> & { item_id: string }) => {
    if (h.day_key) {
      const arr = histRowsByItem.get(h.item_id) ?? [];
      arr.push({ day_key: h.day_key, min_price: Number(h.min_price ?? h.min_90d ?? 0), max_price: Number(h.max_price ?? h.max_90d ?? 0) });
      histRowsByItem.set(h.item_id, arr);
    } else if (h.median_90d !== undefined) {
      aggHistFallbackByItem.set(h.item_id, {
        item_id: h.item_id,
        min_90d: Number(h.min_90d || 0),
        max_90d: Number(h.max_90d || 0),
        median_90d: Number(h.median_90d || 0),
      });
    }
  };

  const anchorStmt = db.prepare(
    `SELECT category, MAX(CASE WHEN value_index > 0 AND best_price > 0 THEN (overall_score * 100.0 / best_price) / value_index ELSE 0 END) AS max_ben
     FROM catalog_items WHERE in_stock = 1 AND is_trap = 0 GROUP BY category`
  );

  if (uniqueIds && uniqueIds.length > 0) {
    targetIds.push(...uniqueIds);
    const needOffers = !opts?.preloadedOffersByItem;
    const chunkSize = 75;
    const anchorRes = await anchorStmt.all<{ category: string; max_ben: number }>();
    for (const a of anchorRes.results || []) {
      if (Number(a.max_ben) > 0) catMaxBen.set(a.category, Number(a.max_ben));
    }

    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      const chunk = uniqueIds.slice(i, i + chunkSize);
      const ph = chunk.map(() => '?').join(',');
      const batchStmts: D1PreparedStatement[] = [];
      if (needOffers) {
        batchStmts.push(
          db.prepare(`SELECT item_id, store_id, store_name, price, url FROM store_offers WHERE item_id IN (${ph}) AND +in_stock = 1 AND +price > 0`).bind(...chunk)
        );
      }
      batchStmts.push(
        db
          .prepare(
            `SELECT item_id, day_key, MIN(min_price) AS min_90d, MIN(min_price) AS min_price, MAX(max_price) AS max_price
             FROM price_history WHERE item_id IN (${ph}) GROUP BY item_id, day_key ORDER BY day_key ASC`
          )
          .bind(...chunk),
        db
          .prepare(
            `SELECT id, best_price, best_store_id, best_url, offers_count, in_stock, store_spread_rub, history_drop_rub, category, overall_score, value_index
             FROM catalog_items WHERE id IN (${ph})`
          )
          .bind(...chunk)
      );
      const batchRes = await db.batch(batchStmts);
      let idx = 0;
      if (needOffers) {
        const offRes = batchRes[idx++];
        for (const r of (offRes?.results || []) as unknown as OfferStatRow[]) {
          const arr = offersByItem.get(r.item_id) ?? [];
          arr.push({ ...r, price: Number(r.price) });
          offersByItem.set(r.item_id, arr);
        }
      }
      const histRes = batchRes[idx++];
      const curRes = batchRes[idx++];
      for (const h of (histRes?.results || []) as unknown as Array<Partial<PriceHistoryInput & HistStatRow> & { item_id: string }>) {
        absorbHistRow(h);
      }
      for (const c of (curRes?.results || []) as unknown as CurrentCatalogStatRow[]) {
        currentByItem.set(c.id, c);
      }
    }
  } else {
    const needOffers = !opts?.preloadedOffersByItem;
    const stmts: D1PreparedStatement[] = [];
    if (needOffers) stmts.push(db.prepare('SELECT item_id, store_id, store_name, price, url FROM store_offers WHERE in_stock = 1 AND +price > 0'));
    stmts.push(
      db.prepare(
        'SELECT item_id, day_key, MIN(min_price) AS min_90d, MIN(min_price) AS min_price, MAX(max_price) AS max_price FROM price_history GROUP BY item_id, day_key ORDER BY item_id ASC, day_key ASC'
      ),
      db.prepare(
        'SELECT id, best_price, best_store_id, best_url, offers_count, in_stock, store_spread_rub, history_drop_rub, category, overall_score, value_index FROM catalog_items'
      ),
      anchorStmt
    );
    const batchRes = await db.batch(stmts);
    let idx = 0;
    if (needOffers) {
      for (const r of (batchRes[idx++]?.results || []) as unknown as OfferStatRow[]) {
        const arr = offersByItem.get(r.item_id) ?? [];
        arr.push({ ...r, price: Number(r.price) });
        offersByItem.set(r.item_id, arr);
      }
    }
    const histRes = batchRes[idx++];
    const curRes = batchRes[idx++];
    const anchorRes = batchRes[idx++];
    for (const h of (histRes?.results || []) as unknown as Array<Partial<PriceHistoryInput & HistStatRow> & { item_id: string }>) {
      absorbHistRow(h);
    }
    for (const c of (curRes?.results || []) as unknown as CurrentCatalogStatRow[]) {
      currentByItem.set(c.id, c);
    }
    for (const a of (anchorRes?.results || []) as unknown as Array<{ category: string; max_ben: number }>) {
      if (Number(a.max_ben) > 0) catMaxBen.set(a.category, Number(a.max_ben));
    }
    targetIds.push(...offersByItem.keys());
  }

  const updateStmts: D1PreparedStatement[] = [];
  for (const id of targetIds) {
    const offers = [...(offersByItem.get(id) || [])];
    offers.sort((a, b) => a.price - b.price);
    const best = offers[0] || null;
    const bestPrice = best ? best.price : 0;
    const bestStoreId = best ? best.store_id : '';
    const bestStoreName = best ? best.store_name : 'Нет в наличии';
    const bestUrl = best ? best.url : '';
    const offersCount = offers.length;
    const inStock = best ? 1 : 0;
    const maxOfferPrice = offersCount > 0 ? offers[offersCount - 1].price : 0;
    const spreadRub = offersCount >= 2 ? Math.max(0, maxOfferPrice - bestPrice) : 0;
    const spreadPct = offersCount >= 2 && maxOfferPrice > 0 ? Math.round(((maxOfferPrice - bestPrice) * 1000) / maxOfferPrice) / 10 : 0;

    const rawHist = histRowsByItem.get(id);
    const aggFallback = aggHistFallbackByItem.get(id);
    let min90: number;
    let max90: number;
    let med90: number;
    let dropRub: number;
    let dropPct: number;
    if (rawHist && rawHist.length > 0) {
      const hStats = computeWeightedMedian90d(rawHist, bestPrice, dayKey);
      min90 = bestPrice > 0 ? hStats.min_90d : 0;
      max90 = bestPrice > 0 ? hStats.max_90d : 0;
      med90 = bestPrice > 0 ? hStats.median_90d : 0;
      dropRub = bestPrice > 0 ? hStats.history_drop_rub : 0;
      dropPct = bestPrice > 0 ? hStats.history_drop_pct : 0;
    } else if (aggFallback) {
      min90 = bestPrice > 0 ? Math.min(aggFallback.min_90d, bestPrice) : 0;
      max90 = bestPrice > 0 ? Math.max(aggFallback.max_90d, bestPrice) : 0;
      med90 = bestPrice > 0 ? aggFallback.median_90d : 0;
      dropRub = bestPrice > 0 && med90 > bestPrice ? med90 - bestPrice : 0;
      dropPct = dropRub > 0 && med90 > 0 ? Math.round((dropRub * 1000) / med90) / 10 : 0;
    } else {
      min90 = bestPrice;
      max90 = bestPrice;
      med90 = bestPrice;
      dropRub = 0;
      dropPct = 0;
    }

    const cur = currentByItem.get(id);
    const hasCurValueIndex = cur && cur.value_index !== undefined && cur.value_index !== null;
    let nextValueIndex = hasCurValueIndex ? Number(cur.value_index || 0) : 0;
    if (cur && bestPrice > 0 && Number(cur.overall_score || 0) > 0) {
      const maxBen = catMaxBen.get(cur.category) || 0;
      if (maxBen > 0) {
        const rawBen = Number(cur.overall_score) / bestPrice;
        nextValueIndex = Math.max(0.1, Math.min(100, Math.round((100 * rawBen / maxBen) * 10) / 10));
      }
    } else if (bestPrice <= 0) {
      nextValueIndex = 0;
    }

    if (cur) {
      const coreChanged =
        Number(cur.best_price) !== bestPrice ||
        String(cur.best_store_id || '') !== bestStoreId ||
        String(cur.best_url || '') !== bestUrl ||
        Number(cur.offers_count) !== offersCount ||
        Number(cur.in_stock) !== inStock;
      const spreadChanged =
        (Number(cur.store_spread_rub) === 0) !== (spreadRub === 0) ||
        Math.abs(Number(cur.store_spread_rub) - spreadRub) >= 50;
      const dropChanged =
        (Number(cur.history_drop_rub) === 0) !== (dropRub === 0) ||
        Math.abs(Number(cur.history_drop_rub) - dropRub) >= 50;
      const viChanged = hasCurValueIndex && Math.abs(Number(cur.value_index || 0) - nextValueIndex) >= 0.5;
      if (!coreChanged && !spreadChanged && !dropChanged && !viChanged) continue;
    }

    updateStmts.push(
      db
        .prepare(
          `UPDATE catalog_items SET
            best_price = ?, best_store_id = ?, best_store_name = ?, best_url = ?,
            offers_count = ?, in_stock = ?, value_index = ?, store_spread_rub = ?, store_spread_pct = ?,
            min_90d = ?, max_90d = ?, median_90d = ?, history_drop_rub = ?, history_drop_pct = ?, updated_at = ?
           WHERE id = ?
             AND (best_price != ? OR best_store_id != ? OR best_url != ? OR offers_count != ? OR in_stock != ?
                  OR ABS(value_index - ?) >= 0.5
                  OR ABS(store_spread_rub - ?) >= 50 OR (store_spread_rub = 0) != (? = 0)
                  OR ABS(history_drop_rub - ?) >= 50 OR (history_drop_rub = 0) != (? = 0))`
        )
        .bind(
          bestPrice,
          bestStoreId,
          bestStoreName,
          bestUrl,
          offersCount,
          inStock,
          nextValueIndex,
          spreadRub,
          spreadPct,
          min90,
          max90,
          med90,
          dropRub,
          dropPct,
          now,
          id,
          bestPrice,
          bestStoreId,
          bestUrl,
          offersCount,
          inStock,
          nextValueIndex,
          spreadRub,
          spreadRub,
          dropRub,
          dropRub
        )
    );
  }

  let updatedCount = 0;
  for (let i = 0; i < updateStmts.length; i += 80) {
    const batchOut = await db.batch(updateStmts.slice(i, i + 80));
    for (const r of batchOut) updatedCount += Number(r.meta?.changes ?? 0);
  }
  if (!opts?.skipCacheInvalidate && updatedCount > 0) {
    await invalidateD1CatalogCache(db);
  }
  return updatedCount;
}

export async function recordDailyHistoryAndEvaluateAlerts(
  db: D1Database,
  tgBotToken?: string,
  publicBaseUrl?: string,
  onlyItemIds?: string[],
  opts?: { skipCacheInvalidate?: boolean }
): Promise<{ snapshots_written: number; catalog_updated: number; alerts_triggered: number }> {
  const dayKey = todayDayKey();
  const now = Date.now() / 1000;
  const uniqueIds = onlyItemIds ? [...new Set(onlyItemIds.filter(Boolean))] : null;

  if (uniqueIds !== null && uniqueIds.length === 0) {
    return { snapshots_written: 0, catalog_updated: 0, alerts_triggered: 0 };
  }

  // Compute daily price_history change-points in JS from PK-indexed store_offers (ZERO duplicate daily rows)
  const offersByItem = new Map<string, OfferStatRow[]>();
  const latestHistByItem = new Map<string, LatestHistRow>();

  if (uniqueIds && uniqueIds.length > 0) {
    const chunkSize = 75;
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      const chunk = uniqueIds.slice(i, i + chunkSize);
      const ph = chunk.map(() => '?').join(',');
      const [offRes, histRes] = await db.batch([
        db
          .prepare(`SELECT item_id, store_id, store_name, price, url FROM store_offers WHERE item_id IN (${ph}) AND +in_stock = 1 AND +price > 0`)
          .bind(...chunk),
        db
          .prepare(`SELECT item_id, MAX(day_key) AS last_day, min_price, max_price, best_store_id, offer_count FROM price_history WHERE item_id IN (${ph}) GROUP BY item_id`)
          .bind(...chunk),
      ]);
      for (const r of (offRes?.results || []) as unknown as OfferStatRow[]) {
        const arr = offersByItem.get(r.item_id) ?? [];
        arr.push({ ...r, price: Number(r.price) });
        offersByItem.set(r.item_id, arr);
      }
      for (const h of (histRes?.results || []) as unknown as LatestHistRow[]) {
        latestHistByItem.set(h.item_id, h);
      }
    }
  } else {
    const [offRes, histRes] = await db.batch([
      db.prepare('SELECT item_id, store_id, store_name, price, url FROM store_offers WHERE in_stock = 1 AND +price > 0'),
      db.prepare('SELECT item_id, MAX(day_key) AS last_day, min_price, max_price, best_store_id, offer_count FROM price_history GROUP BY item_id'),
    ]);
    for (const r of (offRes?.results || []) as unknown as OfferStatRow[]) {
      const arr = offersByItem.get(r.item_id) ?? [];
      arr.push({ ...r, price: Number(r.price) });
      offersByItem.set(r.item_id, arr);
    }
    for (const h of (histRes?.results || []) as unknown as LatestHistRow[]) {
      latestHistByItem.set(h.item_id, h);
    }
  }

  const histStmts: D1PreparedStatement[] = [];
  const histItemIds: string[] = [];
  for (const [itemId, offers] of offersByItem.entries()) {
    if (!offers.length) continue;
    offers.sort((a, b) => a.price - b.price);
    const best = offers[0];
    const minP = best.price;
    const maxP = offers[offers.length - 1].price;
    const avgP = Math.round(offers.reduce((s, o) => s + o.price, 0) / offers.length);

    const prev = latestHistByItem.get(itemId);
    if (
      prev &&
      Number(prev.min_price) === minP &&
      Number(prev.max_price) === maxP &&
      String(prev.best_store_id || '') === best.store_id &&
      Number(prev.offer_count) === offers.length
    ) {
      continue;
    }

    histItemIds.push(itemId);
    histStmts.push(
      db
        .prepare(
          `INSERT INTO price_history
            (item_id, day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(item_id, day_key) DO UPDATE SET
            min_price = MIN(price_history.min_price, excluded.min_price),
            avg_price = excluded.avg_price,
            max_price = MAX(price_history.max_price, excluded.max_price),
            best_store_id = CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_id ELSE price_history.best_store_id END,
            best_store_name = CASE WHEN excluded.min_price <= price_history.min_price THEN excluded.best_store_name ELSE price_history.best_store_name END,
            offer_count = excluded.offer_count,
            recorded_at = excluded.recorded_at
           WHERE price_history.min_price != excluded.min_price OR price_history.max_price != excluded.max_price
              OR price_history.offer_count != excluded.offer_count OR price_history.best_store_id != excluded.best_store_id`
        )
        .bind(itemId, dayKey, minP, avgP, maxP, best.store_id, best.store_name, offers.length, now)
    );
  }

  let snapshotsWritten = 0;
  const changedHistIds = new Set<string>();
  for (let i = 0; i < histStmts.length; i += 80) {
    const batchOut = await db.batch(histStmts.slice(i, i + 80));
    for (let j = 0; j < batchOut.length; j++) {
      const ch = Number(batchOut[j]?.meta?.changes ?? 0);
      snapshotsWritten += ch;
      if (ch > 0 && histItemIds[i + j]) changedHistIds.add(histItemIds[i + j]);
    }
  }

  const refreshTargetIds = uniqueIds !== null ? uniqueIds : [...changedHistIds];
  const catalogUpdated =
    refreshTargetIds.length > 0
      ? await refreshMaterializedCatalogStats(db, refreshTargetIds, {
          skipCacheInvalidate: opts?.skipCacheInvalidate,
          preloadedOffersByItem: offersByItem,
        })
      : 0;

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
      const wantsTg = Boolean(tgBotToken && alert.chat_id && /^\-?\d{5,15}$/.test(String(alert.chat_id)));
      const initDeliveryStatus = wantsTg ? 'pending' : 'web_only';
      await db
        .prepare("UPDATE price_alerts SET status = 'triggered', last_seen_price = ?, triggered_at = ?, delivery_status = ? WHERE id = ?")
        .bind(curPrice, now, initDeliveryStatus, alert.id)
        .run()
        .catch(() =>
          db
            .prepare("UPDATE price_alerts SET status = 'triggered', last_seen_price = ?, triggered_at = ? WHERE id = ?")
            .bind(curPrice, now, alert.id)
            .run()
        );

      if (wantsTg && tgBotToken && alert.chat_id) {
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
          const tgRes = await fetch(`https://api.telegram.org/bot${tgBotToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: alert.chat_id, text, disable_web_page_preview: false }),
          });
          let tgOk = tgRes.ok;
          let errText = tgOk ? '' : `HTTP ${tgRes.status}`;
          try {
            const payload = (await tgRes.json()) as { ok?: boolean; description?: string };
            if (payload && payload.ok === false) {
              tgOk = false;
              errText = String(payload.description || errText || 'Telegram API error');
            }
          } catch {
            // Non-JSON Telegram response treated via HTTP status
          }
          await db
            .prepare(
              `UPDATE price_alerts
               SET delivery_status = ?, notified_at = ?, notify_attempts = COALESCE(notify_attempts, 0) + 1, last_notify_error = ?
               WHERE id = ?`
            )
            .bind(tgOk ? 'sent' : 'failed', tgOk ? now : 0, errText.slice(0, 200), alert.id)
            .run()
            .catch(() => {});
        } catch (err) {
          const errStr = err instanceof Error ? err.message : String(err);
          await db
            .prepare(
              `UPDATE price_alerts
               SET delivery_status = 'failed', notify_attempts = COALESCE(notify_attempts, 0) + 1, last_notify_error = ?
               WHERE id = ?`
            )
            .bind(errStr.slice(0, 200), alert.id)
            .run()
            .catch(() => {});
          console.error(JSON.stringify({ message: 'telegram alert send failed', alertId: alert.id, error: errStr }));
        }
      }
    } else if (curPrice !== alert.last_seen_price) {
      await db.prepare('UPDATE price_alerts SET last_seen_price = ? WHERE id = ?').bind(curPrice, alert.id).run();
    }
  }

  return { snapshots_written: snapshotsWritten, catalog_updated: catalogUpdated, alerts_triggered: alertsTriggered };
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
  if (isD1QuotaBlocked()) {
    throw new Error('D1_ERROR: Daily row write limit shield active');
  }
  const t0 = Date.now();
  const now = Date.now() / 1000;
  const company = extractXmlTag(xmlContent.slice(0, 4000), 'company') || extractXmlTag(xmlContent.slice(0, 4000), 'name') || 'Партнёр (YML)';
  const storeName = company.includes('YML') ? company : `${company} (YML-фид)`;
  const storeId = `yml_${sourceLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 24)}`;

  const allowedList = [...ALLOWED_CATALOG_CATEGORIES].map((c) => `'${c}'`).join(',');
  const itemsRes = await db
    .prepare(`SELECT id, name, mpn FROM catalog_items WHERE category IN (${allowedList})`)
    .all<{ id: string; name: string; mpn: string }>();
  const mpnMap = new Map<string, string>();
  const tokenIndex: Array<{ id: string; tokens: Set<string> }> = [];
  for (const r of itemsRes.results || []) {
    if (r.mpn) mpnMap.set(r.mpn.trim().toUpperCase(), r.id);
    tokenIndex.push({ id: r.id, tokens: normTokens(r.name) });
  }

  await db
    .prepare(
      `INSERT INTO stores (id, name, domain, delivery, live_supported)
       VALUES (?, ?, ?, ?, 1)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name
       WHERE stores.name != excluded.name`
    )
    .bind(storeId, storeName, '', 'Импортированный YML-фид')
    .run();

  const offerRegex = /<offer\b([^>]*)>([\s\S]*?)<\/offer>/gi;
  let match: RegExpExecArray | null;
  let matched = 0;
  let unmatched = 0;
  const stmts: D1PreparedStatement[] = [];
  const stmtItemIds: string[] = [];

  let processed = 0;
  const maxOffers = 25_000;
  while ((match = offerRegex.exec(xmlContent)) !== null) {
    processed += 1;
    if (processed > maxOffers) break;
    const attrs = match[1] || '';
    const inner = match[2] || '';
    const available = !/available\s*=\s*["']false["']/i.test(attrs);
    const price = Math.round(Number(extractXmlTag(inner, 'price')));
    if (!Number.isFinite(price) || price <= 0) continue;

    const name = extractXmlTag(inner, 'name') || extractXmlTag(inner, 'model');
    const vc = extractXmlTag(inner, 'vendorCode').toUpperCase();
    const url = sanitizeHttpUrl(extractXmlTag(inner, 'url'));
    const pic = sanitizeHttpUrl(extractXmlTag(inner, 'picture'));
    if (!url) continue;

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
    stmtItemIds.push(itemId);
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
             delta_hash = excluded.delta_hash,
             verified_at = excluded.verified_at
           WHERE store_offers.price != excluded.price
              OR store_offers.in_stock != excluded.in_stock
              OR store_offers.url != excluded.url
              OR store_offers.store_name != excluded.store_name`
        )
        .bind(itemId, storeId, storeName, price, available ? 1 : 0, url, name, pic, `${price}|${available ? 1 : 0}`, now)
    );
  }

  const changedIds = new Set<string>();
  for (let i = 0; i < stmts.length; i += 100) {
    const batchOut = await db.batch(stmts.slice(i, i + 100));
    for (let j = 0; j < batchOut.length; j++) {
      if (Number(batchOut[j]?.meta?.changes ?? 0) > 0 && stmtItemIds[i + j]) {
        changedIds.add(stmtItemIds[i + j]);
      }
    }
  }

  const histRes = await recordDailyHistoryAndEvaluateAlerts(db, tgBotToken, publicBaseUrl, [...changedIds], {
    skipCacheInvalidate: true,
  });
  const updated = changedIds.size;
  const unchanged = Math.max(0, matched - updated);
  const hasChanges = updated > 0 || histRes.snapshots_written > 0 || histRes.catalog_updated > 0;
  const durationMs = Date.now() - t0;

  if (hasChanges) {
    await db
      .prepare(
        'INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(sourceLabel, matched, updated, unchanged, unmatched, durationMs, JSON.stringify({ store: storeName, verified_at: now }), now)
      .run();
    await invalidateD1CatalogCache(db);
  } else {
    const existingLog = await db.prepare('SELECT id FROM sync_log LIMIT 1').first<{ id: number }>();
    if (!existingLog) {
      await db
        .prepare(
          'INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(sourceLabel, matched, 0, unchanged, unmatched, durationMs, JSON.stringify({ store: storeName, verified_at: now }), now)
        .run();
    }
  }

  return {
    store: storeName,
    store_id: storeId,
    total_offers: matched + unmatched,
    matched,
    updated,
    unchanged,
    unmatched,
    duration_ms: durationMs,
    ...histRes,
  };
}
