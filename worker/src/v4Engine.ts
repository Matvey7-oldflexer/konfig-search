/**
 * KONFIG v4 High-Scale SQL Engine:
 * - True SQL-level FTS5 search & server-side pagination (handles 10k-50k+ items in <40ms)
 * - Hierarchical category tree across Catalog, Search, and Deals
 * - Interactive Store & Full-PC-Build Map payloads (with city binding, pickup points & total prices)
 * - Individual Product Profile (buy-now-or-wait analytics, store trust scores, red flags, similar alternatives)
 * - "Check Before Buying" Marketplace Link & Text Auditor (Ozon / DNS / YaMarket / WB / Citilink)
 * - Virtual Garage with warranty countdown & algorithmic upgrade recommendations
 * - Universal Device Bundle Compatibility Checker (PC/Laptop + Monitor)
 */

import { workerCache } from './cache';
import { loadCatalogMetaBundle } from './db';
import { auditPartialBuild, isConfiguratorSlot } from './configurator';
import { estimateSingleItemDelivery, hasLocalFreePickup, resolveCity } from './delivery';
import { computePerformancePerRub, computeSearchRelevance, parseSmartQuery, type CatalogFilterParams, type ParsedSearchQuery } from './search';
import { computeWeightedMedian90d, type ComputedPriceStats90d } from './priceStats';
import { buildStructuredSpecs } from './specExtractor';
import {
  ALLOWED_CATALOG_CATEGORIES,
  parseStoreFilterSet,
  sanitizeHttpUrl,
  type AnyCategory,
  type CityPublic,
  type ComponentItem,
  type ConfiguratorSlot,
  type GarageItem,
  type PriceHistoryPoint,
  type StoreLocation,
  type StoreMeta,
  type StoreOffer,
  type Vertical,
} from './types';

export interface CategoryTreeNode {
  id: string;
  label: string;
  children: Array<{ id: AnyCategory; label: string }>;
}

export const CATEGORY_TREE: CategoryTreeNode[] = [
  {
    id: 'pc_parts',
    label: 'Комплектующие ПК',
    children: [
      { id: 'gpu', label: 'Видеокарты' },
      { id: 'cpu', label: 'Процессоры' },
      { id: 'mobo', label: 'Материнские платы' },
      { id: 'ram', label: 'Оперативная память' },
      { id: 'ssd', label: 'SSD накопители' },
      { id: 'hdd', label: 'Жёсткие диски HDD' },
      { id: 'psu', label: 'Блоки питания' },
      { id: 'cooler', label: 'Охлаждение' },
      { id: 'case', label: 'Корпуса' },
    ],
  },
  {
    id: 'monitors_laptops',
    label: 'Мониторы и ноутбуки',
    children: [
      { id: 'monitor', label: 'Мониторы' },
      { id: 'laptop', label: 'Ноутбуки' },
    ],
  },
];

const GROUP_TO_CATS: Record<string, string[]> = {
  pc_parts: ['gpu', 'cpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case'],
  monitors_laptops: ['monitor', 'laptop'],
  computers: ['laptop', 'monitor'],
};

interface DbCatalogRow {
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
  best_price: number;
  best_store_id: string;
  best_store_name: string;
  best_url: string;
  offers_count: number;
  in_stock: number;
  overall_score: number;
  value_index: number;
  store_spread_rub: number;
  store_spread_pct: number;
  history_drop_rub: number;
  history_drop_pct: number;
  min_90d: number;
  max_90d: number;
  median_90d: number;
  updated_at: number;
}

function safeJson<T>(raw: string | null | undefined, fb: T): T {
  try {
    return raw ? (JSON.parse(raw) as T) : fb;
  } catch {
    return fb;
  }
}

function rowToItem(r: DbCatalogRow, offers: StoreOffer[], historyStats?: ComputedPriceStats90d): ComponentItem {
  const sortedOffers = [...offers].sort((a, b) => a.price - b.price);
  const best = sortedOffers[0];
  const price = best ? best.price : Number(r.best_price || 0);
  const min90 = historyStats ? historyStats.min_90d : Number(r.min_90d || price);
  const max90 = historyStats ? historyStats.max_90d : Number(r.max_90d || price);
  const med90 = historyStats ? historyStats.median_90d : Number(r.median_90d || price);
  const dropRub = historyStats ? historyStats.history_drop_rub : Number(r.history_drop_rub || 0);
  const dropPct = historyStats ? historyStats.history_drop_pct : Number(r.history_drop_pct || 0);

  return {
    id: r.id,
    vertical: (r.vertical as Vertical) || 'pc_parts',
    category: r.category as AnyCategory,
    name: r.name,
    brand: r.brand,
    mpn: r.mpn || '',
    price,
    in_stock: Boolean(r.in_stock || sortedOffers.length),
    tier: Number(r.tier || 2),
    specs: safeJson<Record<string, unknown>>(r.specs_json, {}),
    benchmarks: safeJson<Record<string, number>>(r.benchmarks_json, {}),
    description: String(r.description || '').replace(/\s*[\u00b7\u2022\u2219\u22c5\u2027]\s*/g, ', '),
    url: sanitizeHttpUrl(best?.url || r.best_url),
    store: best?.store_name || r.best_store_name || '',
    store_id: best?.store_id || r.best_store_id || '',
    raw_title: best?.raw_title || r.name,
    image_url: sanitizeHttpUrl(best?.image_url || r.image_url),
    verified_at: best?.verified_at || Number(r.updated_at || 0),
    offers: sortedOffers,
    is_trap: Boolean(r.is_trap),
    overall_score: Number(r.overall_score || 50),
    value_index: Number(r.value_index || 0),
    price_stats: {
      current_price: price,
      min_90d: price > 0 ? Math.min(min90, price) : min90,
      max_90d: Math.max(max90, price),
      median_90d: med90,
      prev_price: historyStats ? historyStats.prev_price : null,
      history_drop_pct: dropPct,
      history_drop_rub: dropRub,
      store_spread_pct: Number(r.store_spread_pct || 0),
      store_spread_rub: Number(r.store_spread_rub || 0),
      points_count: historyStats ? historyStats.points_count : 0,
      is_period_low: historyStats ? historyStats.is_period_low : price > 0 && price <= min90,
    },
  };
}

async function fetchOffersForIds(
  db: D1Database,
  ids: string[],
  storeSet?: Set<string> | null
): Promise<Map<string, StoreOffer[]>> {
  const map = new Map<string, StoreOffer[]>();
  if (!ids.length) return map;
  const stores = storeSet && storeSet.size > 0 ? [...storeSet] : null;
  const storeSql = stores ? ` AND store_id IN (${stores.map(() => '?').join(',')})` : '';
  for (let i = 0; i < ids.length; i += 70) {
    const chunk = ids.slice(i, i + 70);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db
      .prepare(`SELECT * FROM store_offers WHERE item_id IN (${placeholders})${storeSql} AND +in_stock = 1`)
      .bind(...chunk, ...(stores || []))
      .all<Omit<StoreOffer, 'in_stock'> & { item_id: string; in_stock: number }>();
    for (const o of res.results || []) {
      const arr = map.get(o.item_id) ?? [];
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
      map.set(o.item_id, arr);
    }
  }
  return map;
}

// ---------- A. High-Scale SQL + FTS5 Catalog & Search ----------

export interface SqlCatalogParams extends CatalogFilterParams {
  has_5g?: boolean;
  smart_tv?: boolean;
  has_anc?: boolean;
  os_pref?: string;
  include_facets?: boolean;
}

const FTS_AVAIL_TTL_MS = 30 * 60_000;
const FACET_TTL_MS = 10 * 60_000;
const STATIC_META_TTL_MS = 15 * 60_000;

async function isFtsPopulated(db: D1Database): Promise<boolean> {
  const cached = workerCache.get('fts_populated') as boolean | undefined;
  if (cached !== undefined) return cached;
  try {
    const row = await db.prepare('SELECT 1 AS ok FROM catalog_fts LIMIT 1').first<{ ok: number }>();
    const has = Boolean(row?.ok);
    workerCache.set('fts_populated', has, FTS_AVAIL_TTL_MS);
    return has;
  } catch {
    workerCache.set('fts_populated', false, FTS_AVAIL_TTL_MS);
    return false;
  }
}

function buildFts5MatchExpr(tokens: string[][], categoryFilter?: string[]): string | null {
  const groups: string[] = [];
  for (const altGroup of tokens) {
    const terms: string[] = [];
    for (const raw of altGroup) {
      const cleaned = raw
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!cleaned) continue;
      if (cleaned.includes(' ')) {
        terms.push(`"${cleaned}"`);
      } else {
        terms.push(`"${cleaned}"*`);
      }
    }
    if (!terms.length) continue;
    const uniq = [...new Set(terms)];
    groups.push(uniq.length === 1 ? uniq[0] : `(${uniq.join(' OR ')})`);
  }
  if (!groups.length) return null;
  if (categoryFilter && categoryFilter.length > 0) {
    const catTerms = categoryFilter.map((c) => `"${c.replace(/"/g, '')}"`).join(' OR ');
    groups.push(`category : (${catTerms})`);
  }
  return groups.join(' AND ');
}

async function loadCachedStoreRows(db: D1Database): Promise<Array<Record<string, unknown>>> {
  const cached = workerCache.get('raw_stores') as Array<Record<string, unknown>> | undefined;
  if (cached) return cached;
  const res = await db.prepare('SELECT * FROM stores').all<Record<string, unknown>>();
  const rows = res.results || [];
  workerCache.set('raw_stores', rows, STATIC_META_TTL_MS);
  return rows;
}

async function loadCachedStoreLocations(db: D1Database): Promise<StoreLocation[]> {
  const cached = workerCache.get('raw_store_locations') as StoreLocation[] | undefined;
  if (cached) return cached;
  const res = await db.prepare('SELECT * FROM store_locations').all<StoreLocation>();
  const rows = res.results || [];
  workerCache.set('raw_store_locations', rows, STATIC_META_TTL_MS);
  return rows;
}

function matchesRowSpecFilters(r: DbCatalogRow, params: SqlCatalogParams, effMinPrice: number, effMaxPrice: number): boolean {
  if (params.brand && params.brand !== 'all' && r.brand.toLowerCase() !== params.brand.toLowerCase()) return false;
  if (effMinPrice > 0 && Number(r.best_price || 0) < effMinPrice) return false;
  if (effMaxPrice > 0 && Number(r.best_price || 0) > effMaxPrice) return false;
  if (params.only_deals && !(Number(r.history_drop_pct || 0) >= 2 || Number(r.store_spread_pct || 0) >= 4)) return false;

  const needsSpecs = Boolean(
    (params.panel && params.panel !== 'all') ||
      (params.res_tier && params.res_tier !== 'all') ||
      (params.min_hz && params.min_hz > 0) ||
      (params.diag && params.diag !== 'all') ||
      params.has_usbc ||
      params.has_dp ||
      params.has_dgpu ||
      params.has_5g ||
      params.smart_tv ||
      params.has_anc ||
      (params.os_pref && params.os_pref !== 'all') ||
      (params.min_ram && params.min_ram > 0) ||
      (params.min_ssd && params.min_ssd > 0) ||
      (params.min_vram && params.min_vram > 0) ||
      (params.socket && params.socket !== 'all') ||
      (params.ram_type && params.ram_type !== 'all') ||
      (params.wireless && params.wireless !== 'any')
  );
  if (!needsSpecs) return true;

  const s = safeJson<Record<string, unknown>>(r.specs_json, {});
  if (params.panel && params.panel !== 'all' && !String(s.panel_type || '').toUpperCase().includes(params.panel.toUpperCase())) return false;
  if (params.res_tier && params.res_tier !== 'all' && String(s.res_tier || '') !== params.res_tier) return false;
  if (params.min_hz && params.min_hz > 0 && Number(s.refresh_hz || 0) < params.min_hz) return false;
  if (params.diag && params.diag !== 'all') {
    const d = Number(s.diagonal_in || 0);
    if (params.diag === 'le24' && !(d >= 1 && d <= 24.5)) return false;
    if (params.diag === '27' && !(d >= 26 && d <= 28.5)) return false;
    if (params.diag === 'ge32' && !(d >= 31)) return false;
    if (params.diag === 'le14' && !(d >= 1 && d <= 14.6)) return false;
    if (params.diag === '15-16' && !(d >= 15 && d <= 16.5)) return false;
    if (params.diag === 'ge17' && !(d >= 17)) return false;
    if (params.diag === 'tv43' && !(d >= 22 && d <= 45)) return false;
    if (params.diag === 'tv55' && !(d >= 46 && d <= 58)) return false;
    if (params.diag === 'tv65' && !(d >= 59)) return false;
  }
  if (params.has_usbc && !s.has_usbc) return false;
  if (params.has_dp && !s.has_dp) return false;
  if (params.has_dgpu && !s.has_dgpu) return false;
  if (params.has_5g && !s.has_5g) return false;
  if (params.smart_tv && !s.smart_tv) return false;
  if (params.has_anc && !s.has_anc) return false;
  if (params.os_pref && params.os_pref !== 'all' && !String(s.os || '').toLowerCase().includes(params.os_pref.toLowerCase())) return false;
  if (params.min_ram && params.min_ram > 0 && Number(s.ram_gb ?? s.gb ?? 0) < params.min_ram) return false;
  if (params.min_ssd && params.min_ssd > 0 && Number(s.ssd_gb ?? s.gb ?? 0) < params.min_ssd) return false;
  if (params.min_vram && params.min_vram > 0 && Number(s.vram_gb || 0) < params.min_vram) return false;
  if (params.socket && params.socket !== 'all' && String(s.socket || '') !== params.socket) return false;
  if (params.ram_type && params.ram_type !== 'all' && String(s.ram_type || '').toUpperCase() !== params.ram_type.toUpperCase()) return false;
  if (params.wireless === 'yes' && !s.wireless) return false;
  if (params.wireless === 'no' && Boolean(s.wireless)) return false;
  return true;
}

function sortCatalogDbRows(rows: DbCatalogRow[], sortMode: string, parsedQuery?: ParsedSearchQuery | null): void {
  if (sortMode === 'relevance' && parsedQuery) {
    rows.sort(
      (a, b) =>
        computeSearchRelevance(b, parsedQuery) - computeSearchRelevance(a, parsedQuery) ||
        Number(b.value_index) - Number(a.value_index) ||
        Number(a.best_price) - Number(b.best_price)
    );
  } else if (sortMode === 'price_asc') {
    rows.sort((a, b) => Number(a.best_price) - Number(b.best_price) || Number(b.value_index) - Number(a.value_index));
  } else if (sortMode === 'price_desc') {
    rows.sort((a, b) => Number(b.best_price) - Number(a.best_price) || Number(b.value_index) - Number(a.value_index));
  } else if (sortMode === 'score_desc') {
    rows.sort(
      (a, b) =>
        Number(b.overall_score) - Number(a.overall_score) ||
        Number(b.value_index) - Number(a.value_index) ||
        Number(a.best_price) - Number(b.best_price)
    );
  } else if (sortMode === 'deal_desc') {
    rows.sort(
      (a, b) =>
        Math.max(Number(b.history_drop_pct), Number(b.store_spread_pct)) -
          Math.max(Number(a.history_drop_pct), Number(a.store_spread_pct)) ||
        Number(b.offers_count) - Number(a.offers_count) ||
        Number(a.best_price) - Number(b.best_price)
    );
  } else {
    rows.sort(
      (a, b) =>
        Number(b.value_index) - Number(a.value_index) ||
        Number(b.offers_count) - Number(a.offers_count) ||
        Number(a.best_price) - Number(b.best_price)
    );
  }
}

export async function queryCatalogSql(db: D1Database, params: SqlCatalogParams, city: CityPublic) {
  const parsed = params.q && params.q.trim() ? parseSmartQuery(params.q) : null;
  const effMaxPrice = params.max_price || parsed?.max_price || 0;
  const effMinPrice = params.min_price || parsed?.min_price || 0;
  const includeFacets = params.include_facets !== false;
  const hasQuery = Boolean(parsed && parsed.tokens.length > 0);
  const storeSet = params.store ? parseStoreFilterSet(params.store) : null;
  const hasStoreFilter = Boolean(storeSet && storeSet.size > 0);
  const sortMode = params.sort || (hasQuery ? 'relevance' : 'value_desc');
  const limit = Math.max(1, Math.min(60, params.limit || 30));
  const offset = Math.max(0, params.offset || 0);
  const suggestedCategories = parsed?.inferred_category ? [parsed.inferred_category] : [];

  // FAST PATH 1: True two-step FTS5 search with native category filtering + 1000 cap (K08, K09)
  if (hasQuery && parsed) {
    const ftsCats =
      params.category && params.category !== 'all'
        ? GROUP_TO_CATS[params.category] || [params.category]
        : params.vertical && params.vertical !== 'all' && GROUP_TO_CATS[params.vertical]
          ? GROUP_TO_CATS[params.vertical]
          : undefined;
    const ftsExpr = buildFts5MatchExpr(parsed.tokens, ftsCats);
    if (ftsExpr && (await isFtsPopulated(db))) {
      const ftsRes = await db
        .prepare('SELECT item_id FROM catalog_fts WHERE catalog_fts MATCH ? ORDER BY rank LIMIT 1001')
        .bind(ftsExpr)
        .all<{ item_id: string }>();
      const rawMatched = [...new Set((ftsRes.results || []).map((r) => r.item_id).filter(Boolean))];
      const isTruncated = (ftsRes.results || []).length > 1000;
      const matchedIds = rawMatched.slice(0, 1000);
      if (!matchedIds.length) {
        return {
          total: 0,
          is_truncated: false,
          items: [],
          facets: { categories: {}, brands: [], sockets: ['AM5', 'AM4', 'LGA1700', 'LGA1851'] },
          category_tree: CATEGORY_TREE,
          suggested_categories: suggestedCategories,
          parsed_query: parsed,
        };
      }

      // Fetch ONLY the FTS-matched rows by PK (chunked <= 75 binds)
      const stmts: D1PreparedStatement[] = [];
      for (let i = 0; i < matchedIds.length; i += 75) {
        const chunk = matchedIds.slice(i, i + 75);
        const ph = chunk.map(() => '?').join(',');
        stmts.push(
          db.prepare(`SELECT * FROM catalog_items WHERE id IN (${ph}) AND +in_stock = 1 AND +is_trap = 0 AND +best_price > 0`).bind(...chunk)
        );
        if (hasStoreFilter && storeSet) {
          const sph = [...storeSet].map(() => '?').join(',');
          stmts.push(
            db
              .prepare(
                `SELECT item_id, MIN(price) AS scoped_price, COUNT(*) AS scoped_offers
                 FROM store_offers WHERE item_id IN (${ph}) AND store_id IN (${sph}) AND +in_stock = 1
                 GROUP BY item_id`
              )
              .bind(...chunk, ...storeSet)
          );
        }
      }
      const batchRes = await db.batch(stmts);
      const stride = hasStoreFilter ? 2 : 1;
      let candidateRows: DbCatalogRow[] = [];
      const storeScoped = new Map<string, { price: number; offers: number }>();
      for (let i = 0; i < batchRes.length; i += stride) {
        for (const r of (batchRes[i]?.results || []) as unknown as DbCatalogRow[]) {
          if (ALLOWED_CATALOG_CATEGORIES.has(r.category)) candidateRows.push(r);
        }
        if (hasStoreFilter) {
          for (const sr of (batchRes[i + 1]?.results || []) as unknown as Array<{
            item_id: string;
            scoped_price: number;
            scoped_offers: number;
          }>) {
            storeScoped.set(sr.item_id, {
              price: Number(sr.scoped_price),
              offers: Number(sr.scoped_offers),
            });
          }
        }
      }
      if (hasStoreFilter) {
        candidateRows = candidateRows
          .filter((r) => storeScoped.has(r.id))
          .map((r) => {
            const sc = storeScoped.get(r.id)!;
            return { ...r, best_price: sc.price, offers_count: sc.offers };
          });
      }

      const catCounts: Record<string, number> = {};
      for (const r of candidateRows) {
        catCounts[r.category] = (catCounts[r.category] || 0) + 1;
      }

      const allowedCats =
        params.category && params.category !== 'all'
          ? new Set(GROUP_TO_CATS[params.category] || [params.category])
          : null;
      const allowedVertCats =
        params.vertical && params.vertical !== 'all' && GROUP_TO_CATS[params.vertical]
          ? new Set(GROUP_TO_CATS[params.vertical])
          : null;
      const exactVert =
        params.vertical && params.vertical !== 'all' && !GROUP_TO_CATS[params.vertical] ? params.vertical : '';

      const inCatRows = candidateRows.filter((r) => {
        if (allowedCats && !allowedCats.has(r.category)) return false;
        if (allowedVertCats && !allowedVertCats.has(r.category)) return false;
        if (exactVert && r.vertical !== exactVert) return false;
        return true;
      });

      const brandCounts = new Map<string, number>();
      if (includeFacets) {
        for (const r of inCatRows) {
          brandCounts.set(r.brand, (brandCounts.get(r.brand) || 0) + 1);
        }
      }
      const brandFacets = [...brandCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 24)
        .map(([name, count]) => ({ name, count }));

      const finalRows = inCatRows.filter((r) => matchesRowSpecFilters(r, params, effMinPrice, effMaxPrice));
      sortCatalogDbRows(finalRows, sortMode, parsed);

      const pageRows = finalRows.slice(offset, offset + limit);
      const offersMap = await fetchOffersForIds(db, pageRows.map((r) => r.id), storeSet);
      const items = pageRows.map((r) => {
        const it = rowToItem(r, offersMap.get(r.id) || []);
        return {
          ...it,
          efficiency: computePerformancePerRub(it),
          delivery_est: estimateSingleItemDelivery(it.category, it.specs, city, it.store_id),
        };
      });

      return {
        total: finalRows.length,
        is_truncated: isTruncated,
        items,
        facets: {
          categories: includeFacets ? catCounts : {},
          brands: brandFacets,
          sockets: ['AM5', 'AM4', 'LGA1700', 'LGA1851'],
        },
        category_tree: CATEGORY_TREE,
        suggested_categories: suggestedCategories,
        parsed_query: parsed,
      };
    }
  }

  // FAST PATH 2: Indexed SQL Catalog browsing (store-scoped pricing/offers join when filtered, K04)
  const usePriceIndex = sortMode === 'price_asc' || sortMode === 'price_desc' || effMinPrice > 0 || effMaxPrice > 0;
  const priceExpr = hasStoreFilter ? 'so.scoped_price' : 'c.best_price';
  const sph = hasStoreFilter && storeSet ? [...storeSet].map(() => '?').join(',') : '';
  const fromClause =
    hasStoreFilter && storeSet
      ? `catalog_items c JOIN (SELECT item_id, MIN(price) AS scoped_price, COUNT(*) AS scoped_offers FROM store_offers WHERE store_id IN (${sph}) AND in_stock = 1 GROUP BY item_id) so ON so.item_id = c.id`
      : 'catalog_items c';
  const joinBinds: unknown[] = hasStoreFilter && storeSet ? [...storeSet] : [];
  const selectCols = hasStoreFilter ? 'c.*, so.scoped_price AS _scoped_price, so.scoped_offers AS _scoped_offers' : 'c.*';

  // Unary +c.best_price prevents SQLite from choosing idx_items_stock_price over idx_items_active_val/score
  const allowedCatsSql = [...ALLOWED_CATALOG_CATEGORIES].map((c) => `'${c}'`).join(',');
  const baseClauses: string[] = [
    'c.in_stock = 1',
    'c.is_trap = 0',
    hasStoreFilter ? 'so.scoped_price > 0' : usePriceIndex ? 'c.best_price > 0' : '+c.best_price > 0',
    `c.category IN (${allowedCatsSql})`,
  ];
  const baseBinds: unknown[] = [];

  if (hasQuery && parsed) {
    for (const altGroup of parsed.tokens) {
      const likes = altGroup.map(() => 'c.search_text LIKE ?');
      baseClauses.push(`(${likes.join(' OR ')})`);
      for (const alt of altGroup) baseBinds.push(`%${alt}%`);
    }
  }

  const metaBundle = includeFacets && !hasQuery && !hasStoreFilter ? await loadCatalogMetaBundle(db) : null;

  let catCounts: Record<string, number> = {};
  if (includeFacets) {
    if (metaBundle) {
      catCounts = { ...metaBundle.counts };
    } else {
      const baseWhere = baseClauses.join(' AND ');
      const catCountsRes = await db
        .prepare(`SELECT c.category, COUNT(*) AS cnt FROM ${fromClause} WHERE ${baseWhere} GROUP BY c.category`)
        .bind(...joinBinds, ...baseBinds)
        .all<{ category: string; cnt: number }>();
      for (const r of catCountsRes.results || []) catCounts[r.category] = Number(r.cnt);
    }
  }

  // Category/group clauses
  const clauses = [...baseClauses];
  const binds = [...baseBinds];
  if (params.category && params.category !== 'all') {
    const grp = GROUP_TO_CATS[params.category];
    if (grp) {
      clauses.push(`c.category IN (${grp.map(() => '?').join(',')})`);
      binds.push(...grp);
    } else {
      clauses.push('c.category = ?');
      binds.push(params.category);
    }
  }
  if (params.vertical && params.vertical !== 'all') {
    const vGrp = GROUP_TO_CATS[params.vertical];
    if (vGrp) {
      clauses.push(`c.category IN (${vGrp.map(() => '?').join(',')})`);
      binds.push(...vGrp);
    } else {
      clauses.push('c.vertical = ?');
      binds.push(params.vertical);
    }
  }

  // Brand facets: reuse 1-row precomputed catalog_cache when no text query & no store filter (0 extra D1 reads!)
  let brandFacets: Array<{ name: string; count: number }> = [];
  if (includeFacets) {
    const precomputedKey =
      params.category && params.category !== 'all'
        ? params.category
        : params.vertical && params.vertical !== 'all'
          ? params.vertical
          : 'all';
    if (metaBundle && metaBundle.brands && metaBundle.brands[precomputedKey]) {
      brandFacets = metaBundle.brands[precomputedKey];
    } else {
      const brandCacheKey = !hasQuery ? `brands:${params.category || 'all'}:${params.vertical || 'all'}:${params.store || 'all'}` : '';
      const cachedBrands = brandCacheKey
        ? (workerCache.get(brandCacheKey) as Array<{ name: string; count: number }> | undefined)
        : undefined;
      if (cachedBrands) {
        brandFacets = cachedBrands;
      } else {
        const brandRes = await db
          .prepare(`SELECT c.brand, COUNT(*) AS cnt FROM ${fromClause} WHERE ${clauses.join(' AND ')} GROUP BY c.brand ORDER BY cnt DESC, c.brand ASC LIMIT 24`)
          .bind(...joinBinds, ...binds)
          .all<{ brand: string; cnt: number }>();
        brandFacets = (brandRes.results || []).map((b) => ({ name: b.brand, count: Number(b.cnt) }));
        if (brandCacheKey) workerCache.set(brandCacheKey, brandFacets, FACET_TTL_MS);
      }
    }
  }

  const preNarrowClausesLen = clauses.length;

  // Apply narrow filters directly in SQL (COLLATE NOCASE allows using idx_items_active_brand_val!)
  if (params.brand && params.brand !== 'all') {
    clauses.push('c.brand = ? COLLATE NOCASE');
    binds.push(params.brand);
  }
  if (effMinPrice > 0) {
    clauses.push(`${priceExpr} >= ?`);
    binds.push(effMinPrice);
  }
  if (effMaxPrice > 0) {
    clauses.push(`${priceExpr} <= ?`);
    binds.push(effMaxPrice);
  }
  if (params.only_deals) {
    clauses.push('(c.history_drop_pct >= 2 OR c.store_spread_pct >= 4)');
  }
  if (params.panel && params.panel !== 'all') {
    clauses.push("UPPER(COALESCE(json_extract(c.specs_json, '$.panel_type'), '')) LIKE ?");
    binds.push(`%${params.panel.toUpperCase()}%`);
  }
  if (params.res_tier && params.res_tier !== 'all') {
    clauses.push("json_extract(c.specs_json, '$.res_tier') = ?");
    binds.push(params.res_tier);
  }
  if (params.min_hz && params.min_hz > 0) {
    clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.refresh_hz'), 0) AS INTEGER) >= ?");
    binds.push(params.min_hz);
  }
  if (params.diag && params.diag !== 'all') {
    if (params.diag === 'le24') clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.diagonal_in'), 0) AS REAL) BETWEEN 1 AND 24.5");
    else if (params.diag === '27') clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.diagonal_in'), 0) AS REAL) BETWEEN 26 AND 28.5");
    else if (params.diag === 'ge32') clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.diagonal_in'), 0) AS REAL) >= 31");
    else if (params.diag === 'le14') clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.diagonal_in'), 0) AS REAL) BETWEEN 1 AND 14.6");
    else if (params.diag === '15-16') clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.diagonal_in'), 0) AS REAL) BETWEEN 15 AND 16.5");
    else if (params.diag === 'ge17') clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.diagonal_in'), 0) AS REAL) >= 17");
    else if (params.diag === 'tv43') clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.diagonal_in'), 0) AS REAL) BETWEEN 22 AND 45");
    else if (params.diag === 'tv55') clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.diagonal_in'), 0) AS REAL) BETWEEN 46 AND 58");
    else if (params.diag === 'tv65') clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.diagonal_in'), 0) AS REAL) >= 59");
  }
  if (params.has_usbc) clauses.push("json_extract(c.specs_json, '$.has_usbc') = 1");
  if (params.has_dp) clauses.push("json_extract(c.specs_json, '$.has_dp') = 1");
  if (params.has_dgpu) clauses.push("json_extract(c.specs_json, '$.has_dgpu') = 1");
  if (params.has_5g) clauses.push("json_extract(c.specs_json, '$.has_5g') = 1");
  if (params.smart_tv) clauses.push("json_extract(c.specs_json, '$.smart_tv') = 1");
  if (params.has_anc) clauses.push("json_extract(c.specs_json, '$.has_anc') = 1");
  if (params.os_pref && params.os_pref !== 'all') {
    clauses.push("LOWER(COALESCE(json_extract(c.specs_json, '$.os'), '')) LIKE ?");
    binds.push(`%${params.os_pref.toLowerCase()}%`);
  }
  if (params.min_ram && params.min_ram > 0) {
    clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.ram_gb'), json_extract(c.specs_json, '$.gb'), 0) AS INTEGER) >= ?");
    binds.push(params.min_ram);
  }
  if (params.min_ssd && params.min_ssd > 0) {
    clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.ssd_gb'), json_extract(c.specs_json, '$.gb'), 0) AS INTEGER) >= ?");
    binds.push(params.min_ssd);
  }
  if (params.min_vram && params.min_vram > 0) {
    clauses.push("CAST(COALESCE(json_extract(c.specs_json, '$.vram_gb'), 0) AS INTEGER) >= ?");
    binds.push(params.min_vram);
  }
  if (params.socket && params.socket !== 'all') {
    clauses.push("json_extract(c.specs_json, '$.socket') = ?");
    binds.push(params.socket);
  }
  if (params.ram_type && params.ram_type !== 'all') {
    clauses.push("UPPER(COALESCE(json_extract(c.specs_json, '$.ram_type'), '')) = ?");
    binds.push(params.ram_type.toUpperCase());
  }
  if (params.wireless === 'yes') clauses.push("json_extract(c.specs_json, '$.wireless') = 1");
  if (params.wireless === 'no') clauses.push("COALESCE(json_extract(c.specs_json, '$.wireless'), 0) = 0");

  const finalWhere = clauses.join(' AND ');
  const orderBy =
    sortMode === 'price_asc'
      ? `${priceExpr} ASC`
      : sortMode === 'price_desc'
        ? `${priceExpr} DESC`
        : sortMode === 'score_desc'
          ? `c.overall_score DESC, c.value_index DESC, ${priceExpr} ASC`
          : sortMode === 'deal_desc'
            ? `MAX(c.history_drop_pct, c.store_spread_pct) DESC, c.offers_count DESC, ${priceExpr} ASC`
            : `c.value_index DESC, c.offers_count DESC, ${priceExpr} ASC`;

  const hasNarrowFilters = clauses.length > preNarrowClausesLen;

  // Compute total from cached catCounts when no narrow filters are applied (avoids an extra COUNT(*) scan!)
  let totalFromCache: number | null = null;
  if (includeFacets && !hasNarrowFilters && (!params.vertical || params.vertical === 'all' || Boolean(GROUP_TO_CATS[params.vertical]))) {
    const filterCats =
      params.category && params.category !== 'all'
        ? GROUP_TO_CATS[params.category] || [params.category]
        : params.vertical && params.vertical !== 'all' && GROUP_TO_CATS[params.vertical]
          ? GROUP_TO_CATS[params.vertical]
          : null;
    if (filterCats) {
      totalFromCache = filterCats.reduce((sum, c) => sum + (catCounts[c] || 0), 0);
    } else {
      totalFromCache = Object.values(catCounts).reduce((sum, n) => sum + n, 0);
    }
  }

  let total: number;
  let rows: DbCatalogRow[];
  const isSimpleSingleOrAll =
    !hasNarrowFilters &&
    !hasQuery &&
    !hasStoreFilter &&
    (!params.category || params.category === 'all' || !GROUP_TO_CATS[params.category]) &&
    (!params.vertical || params.vertical === 'all');

  // Index-backed deal_desc merge avoids unindexed MAX(...) full-table scan (5,882 rows -> ~60 rows)!
  if (sortMode === 'deal_desc' && isSimpleSingleOrAll && totalFromCache !== null && offset + limit <= 120) {
    const take = offset + limit;
    const [dropRes, spreadRes] = await db.batch([
      db.prepare(`SELECT c.* FROM catalog_items c WHERE ${finalWhere} AND c.history_drop_pct > 0 ORDER BY c.history_drop_pct DESC, c.history_drop_rub DESC LIMIT ?`).bind(...binds, take),
      db.prepare(`SELECT c.* FROM catalog_items c WHERE ${finalWhere} AND c.store_spread_pct > 0 ORDER BY c.store_spread_pct DESC, c.store_spread_rub DESC LIMIT ?`).bind(...binds, take),
    ]);
    const mergedMap = new Map<string, DbCatalogRow>();
    for (const r of (dropRes.results || []) as unknown as DbCatalogRow[]) mergedMap.set(r.id, r);
    for (const r of (spreadRes.results || []) as unknown as DbCatalogRow[]) mergedMap.set(r.id, r);
    const merged = [...mergedMap.values()];
    sortCatalogDbRows(merged, 'deal_desc');
    total = totalFromCache;
    rows = merged.slice(offset, offset + limit);
  } else if (totalFromCache !== null && !hasStoreFilter) {
    const pageRes = await db
      .prepare(`SELECT ${selectCols} FROM ${fromClause} WHERE ${finalWhere} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .bind(...joinBinds, ...binds, limit, offset)
      .all<DbCatalogRow>();
    total = totalFromCache;
    rows = pageRes.results || [];
  } else if (!includeFacets) {
    // Autocomplete (/api/search) fallback without FTS5: skip redundant COUNT(*) scan!
    const pageRes = await db
      .prepare(`SELECT ${selectCols} FROM ${fromClause} WHERE ${finalWhere} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .bind(...joinBinds, ...binds, limit, offset)
      .all<DbCatalogRow>();
    rows = pageRes.results || [];
    total = offset + rows.length;
  } else {
    const [countRow, pageRes] = await db.batch([
      db.prepare(`SELECT COUNT(*) AS total FROM ${fromClause} WHERE ${finalWhere}`).bind(...joinBinds, ...binds),
      db.prepare(`SELECT ${selectCols} FROM ${fromClause} WHERE ${finalWhere} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).bind(...joinBinds, ...binds, limit, offset),
    ]);
    total = Number(((countRow.results || [])[0] as { total?: number } | undefined)?.total || 0);
    rows = (pageRes.results || []) as unknown as DbCatalogRow[];
  }
  const normalizedRows = rows.map((r) => {
    const scPrice = Reflect.get(r, '_scoped_price');
    const scOffers = Reflect.get(r, '_scoped_offers');
    if (scPrice !== undefined) {
      return {
        ...r,
        best_price: Number(scPrice),
        offers_count: Number(scOffers ?? r.offers_count),
      };
    }
    return r;
  });
  const offersMap = await fetchOffersForIds(db, normalizedRows.map((r) => r.id), storeSet);

  const items = normalizedRows.map((r) => {
    const it = rowToItem(r, offersMap.get(r.id) || []);
    return {
      ...it,
      efficiency: computePerformancePerRub(it),
      delivery_est: estimateSingleItemDelivery(it.category, it.specs, city, it.store_id),
    };
  });

  return {
    total,
    items,
    facets: {
      categories: catCounts,
      brands: brandFacets,
      sockets: ['AM5', 'AM4', 'LGA1700', 'LGA1851'],
    },
    category_tree: CATEGORY_TREE,
    suggested_categories: suggestedCategories,
    parsed_query: parsed,
  };
}

// ---------- B. High-Scale SQL Deals Feed with Per-Category Split ----------

export async function queryDealsSql(
  db: D1Database,
  opts: { category?: string; deal_type?: string; min_discount?: number; limit?: number; city: CityPublic }
) {
  const minDisc = Math.max(0, Number(opts.min_discount || 0));
  const dtype = opts.deal_type || 'all';
  const limit = Math.max(1, Math.min(60, opts.limit || 36));

  const metaBundle = await loadCatalogMetaBundle(db);
  const sumRow = metaBundle.dealsSummary;

  const typeFilter =
    dtype === 'history_drop'
      ? 'c.history_drop_pct > 0 AND c.history_drop_pct >= MAX(2, ?)'
      : dtype === 'store_spread'
        ? 'c.store_spread_pct > 0 AND c.store_spread_pct >= MAX(4, ?)'
        : dtype === 'value_leader'
          ? 'c.overall_score >= 55'
          : minDisc > 0
            ? '(c.history_drop_pct >= ? OR c.store_spread_pct >= ?)'
            : '(c.history_drop_pct >= 2 OR c.store_spread_pct >= 4 OR c.overall_score >= 60)';

  const typeBinds =
    dtype === 'history_drop' || dtype === 'store_spread'
      ? [minDisc]
      : dtype === 'all' && minDisc > 0
        ? [minDisc, minDisc]
        : [];

  // Reuse precomputed 1-row catalog_cache counts when minDisc === 0 (eliminates 2x 5,882-row scans!)
  let categoryCounts: Record<string, number> | undefined =
    minDisc === 0 ? metaBundle.dealsCatCounts?.[dtype] || metaBundle.dealsCatCounts?.all : undefined;

  if (!categoryCounts) {
    const catCntKey = `deals_cats:${dtype}:${minDisc}`;
    categoryCounts = workerCache.get(catCntKey) as Record<string, number> | undefined;
    if (!categoryCounts) {
      const catCntRes = await db
        .prepare(`SELECT c.category, COUNT(*) AS cnt FROM catalog_items c WHERE c.in_stock = 1 AND c.is_trap = 0 AND +c.best_price > 0 AND ${typeFilter} GROUP BY c.category`)
        .bind(...typeBinds)
        .all<{ category: string; cnt: number }>();
      categoryCounts = {};
      for (const r of catCntRes.results || []) categoryCounts[r.category] = Number(r.cnt);
      workerCache.set(catCntKey, categoryCounts, FACET_TTL_MS);
    }
  }

  const catClauses: string[] = ['c.in_stock = 1', 'c.is_trap = 0', '+c.best_price > 0'];
  const catBinds: unknown[] = [];
  if (opts.category && opts.category !== 'all') {
    const grp = GROUP_TO_CATS[opts.category];
    if (grp) {
      catClauses.push(`c.category IN (${grp.map(() => '?').join(',')})`);
      catBinds.push(...grp);
    } else {
      catClauses.push('c.category = ?');
      catBinds.push(opts.category);
    }
  }

  let rows: DbCatalogRow[] = [];
  if (dtype === 'all') {
    // Use index-backed batch queries instead of unindexed ORDER BY CASE WHEN ... full-table scan (5,882 -> ~60 reads!)
    const baseWhere = catClauses.join(' AND ');
    const minDrop = Math.max(2, minDisc);
    const minSpread = Math.max(4, minDisc);
    const stmts: D1PreparedStatement[] = [
      db
        .prepare(`SELECT c.* FROM catalog_items c WHERE ${baseWhere} AND c.history_drop_pct > 0 AND c.history_drop_pct >= ? ORDER BY c.history_drop_pct DESC, c.history_drop_rub DESC LIMIT ?`)
        .bind(...catBinds, minDrop, limit),
      db
        .prepare(`SELECT c.* FROM catalog_items c WHERE ${baseWhere} AND c.store_spread_pct > 0 AND c.store_spread_pct >= ? ORDER BY c.store_spread_pct DESC, c.store_spread_rub DESC LIMIT ?`)
        .bind(...catBinds, minSpread, limit),
    ];
    if (minDisc === 0) {
      stmts.push(
        db
          .prepare(`SELECT c.* FROM catalog_items c WHERE ${baseWhere} AND +c.overall_score >= 60 ORDER BY c.value_index DESC, c.offers_count DESC, c.best_price ASC LIMIT ?`)
          .bind(...catBinds, limit)
      );
    }
    const batchOut = await db.batch(stmts);
    const seen = new Map<string, DbCatalogRow>();
    for (const res of batchOut) {
      for (const r of (res.results || []) as unknown as DbCatalogRow[]) {
        if (!seen.has(r.id)) seen.set(r.id, r);
      }
    }
    rows = [...seen.values()]
      .sort((a, b) => {
        const ra = Number(a.history_drop_pct) >= 2 ? 3 : Number(a.store_spread_pct) >= 4 ? 2 : 1;
        const rb = Number(b.history_drop_pct) >= 2 ? 3 : Number(b.store_spread_pct) >= 4 ? 2 : 1;
        return (
          rb - ra ||
          Math.max(Number(b.history_drop_pct), Number(b.store_spread_pct)) -
            Math.max(Number(a.history_drop_pct), Number(a.store_spread_pct)) ||
          Number(b.value_index) - Number(a.value_index)
        );
      })
      .slice(0, limit);
  } else {
    const clauses = [...catClauses, typeFilter];
    const binds: unknown[] = [...catBinds, ...typeBinds];
    const orderBy =
      dtype === 'history_drop'
        ? 'c.history_drop_pct DESC, c.history_drop_rub DESC'
        : dtype === 'store_spread'
          ? 'c.store_spread_pct DESC, c.store_spread_rub DESC'
          : 'c.value_index DESC, c.offers_count DESC, c.best_price ASC';

    const rowsRes = await db
      .prepare(`SELECT c.* FROM catalog_items c WHERE ${clauses.join(' AND ')} ORDER BY ${orderBy} LIMIT ?`)
      .bind(...binds, limit)
      .all<DbCatalogRow>();
    rows = rowsRes.results || [];
  }

  const offersMap = await fetchOffersForIds(db, rows.map((r) => r.id));

  const deals = rows.map((r) => {
    const it = rowToItem(r, offersMap.get(r.id) || []);
    const eff = computePerformancePerRub(it);
    const deliv = estimateSingleItemDelivery(it.category, it.specs, opts.city, it.store_id);
    if (r.history_drop_pct >= 2 && r.history_drop_rub >= 200) {
      return {
        item: { ...it, delivery_est: deliv },
        deal_type: 'history_drop',
        deal_badge: `−${Math.round(r.history_drop_pct)}% к истории`,
        savings_rub: r.history_drop_rub,
        savings_pct: r.history_drop_pct,
        compare_price: it.price + r.history_drop_rub,
        efficiency: eff,
      };
    }
    if (r.store_spread_pct >= 4 && r.store_spread_rub >= 250) {
      return {
        item: { ...it, delivery_est: deliv },
        deal_type: 'store_spread',
        deal_badge: `−${Math.round(r.store_spread_pct)}% дешевле конкурентов`,
        savings_rub: r.store_spread_rub,
        savings_pct: r.store_spread_pct,
        compare_price: it.price + r.store_spread_rub,
        efficiency: eff,
      };
    }
    return {
      item: { ...it, delivery_est: deliv },
      deal_type: 'value_leader',
      deal_badge: `Топ цена/мощность: ${eff.score}/100`,
      savings_rub: 0,
      savings_pct: 0,
      compare_price: it.price,
      efficiency: eff,
    };
  });

  return {
    deals,
    category_counts: categoryCounts,
    category_tree: CATEGORY_TREE,
    summary: {
      history_drops: Number(sumRow?.history_drops || 0),
      store_spreads: Number(sumRow?.store_spreads || 0),
      value_leaders: Number(sumRow?.value_leaders || 0),
      total_tracked: Number(sumRow?.total_tracked || 0),
    },
  };
}

// ---------- C. Engineering Red Flags + "Buy Now or Wait" Analytics + Product Profile ----------

export function analyzeItemRedFlags(item: ComponentItem): Array<{ level: 'warn' | 'info'; text: string }> {
  const flags: Array<{ level: 'warn' | 'info'; text: string }> = [];
  const s = item.specs || {};
  if (item.category === 'gpu') {
    const vram = Number(s.vram_gb ?? 8);
    if (vram <= 8 && item.price >= 38000) {
      flags.push({ level: 'warn', text: `8 ГБ VRAM при цене ${item.price.toLocaleString('ru-RU')} ₽ — для игр 1440p и нейросетей лучше рассмотреть 12–16 ГБ.` });
    }
    if (Number(s.pcie_lanes ?? 16) === 8) {
      flags.push({ level: 'info', text: 'Использует 8 линий PCIe — рекомендуется плата и процессор с PCIe 4.0+.' });
    }
  } else if (item.category === 'monitor') {
    if (String(s.panel_type || '').toUpperCase() === 'TN') {
      flags.push({ level: 'warn', text: 'Матрица TN — узкие углы обзора и слабая цветопередача по сравнению с IPS/OLED.' });
    }
    if (Number(s.diagonal_in ?? 24) >= 27 && String(s.res_tier || '') === 'Full HD') {
      flags.push({ level: 'warn', text: '27"+ с разрешением Full HD — заметна зернистость пикселей на тексте; на 27" оптимальнее 2K QHD.' });
    }
  } else if (item.category === 'laptop') {
    if (Number(s.ram_gb ?? 16) <= 8 && item.price >= 45000) {
      flags.push({ level: 'warn', text: 'Всего 8 ГБ ОЗУ — в 2026 году для комфортной работы и браузера лучше от 16 ГБ.' });
    }
    if (Number(s.ssd_gb ?? 512) < 500) {
      flags.push({ level: 'info', text: 'Накопитель меньше 512 ГБ — быстро заполнится играми и проектами.' });
    }
  } else if (item.category === 'ram') {
    if (Number(s.sticks ?? 2) === 1) {
      flags.push({ level: 'warn', text: '1 планка ОЗУ — одноканальный режим режет пропускную способность вдвое, лучше брать комплект из 2 планок.' });
    }
  } else if (item.category === 'psu') {
    if (Number(s.psu_tier ?? 3) <= 1) {
      flags.push({ level: 'warn', text: 'Низкий класс надёжности БП (Tier F) — риск для дорогих комплектующих.' });
    }
  }
  return flags;
}

export function computeBuyTimingVerdict(item: ComponentItem, history: PriceHistoryPoint[]) {
  const ps = item.price_stats;
  const current = item.price;
  const median = ps?.median_90d || current;
  const min90 = ps?.min_90d || current;
  const max90 = ps?.max_90d || current;
  const spreadPct = ps?.store_spread_pct || 0;
  const dropPct = ps?.history_drop_pct || 0;
  const volatilityPct = max90 > 0 ? Math.round(((max90 - min90) / max90) * 100) : 0;

  if (dropPct >= 5 || spreadPct >= 10) {
    return {
      verdict: 'buy_now',
      badge: 'Выгодный момент — можно брать',
      detail:
        dropPct >= 5
          ? `Цена ниже средней за период на ${dropPct}% (${(ps?.history_drop_rub || 0).toLocaleString('ru-RU')} ₽).`
          : `Лучшее предложение на ${spreadPct}% (${(ps?.store_spread_rub || 0).toLocaleString('ru-RU')} ₽) ниже других магазинов в наличии.`,
      volatility_pct: volatilityPct,
      points: history.length,
    };
  }
  if (current > median * 1.06 && history.length >= 2) {
    return {
      verdict: 'wait_sniper',
      badge: 'Цена выше средней — лучше подождать',
      detail: `Текущая цена выше медианы (${median.toLocaleString('ru-RU')} ₽). Поставьте Снайпер цен на ${Math.round((median * 0.96) / 100) * 100} ₽.`,
      volatility_pct: volatilityPct,
      points: history.length,
    };
  }
  return {
    verdict: 'fair_price',
    badge: 'Стабильная рыночная цена',
    detail: `Цена держится около минимума (${min90.toLocaleString('ru-RU')} ₽). При срочной покупке переплаты нет; если не горит — можно поставить Снайпер на −7%.`,
    volatility_pct: volatilityPct,
    points: history.length,
  };
}

export async function getFullProductProfile(db: D1Database, itemId: string, city: CityPublic) {
  const row = await db.prepare('SELECT * FROM catalog_items WHERE id = ?').bind(itemId).first<DbCatalogRow>();
  if (!row) return null;

  const [[offersRes, histRes, altRes], storeRows] = await Promise.all([
    db.batch([
      db.prepare('SELECT * FROM store_offers WHERE item_id = ? AND +in_stock = 1').bind(itemId),
      db.prepare('SELECT day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at FROM price_history WHERE item_id = ? ORDER BY day_key DESC LIMIT 180').bind(itemId),
      // Unary +best_price guides SQLite to walk idx_items_active_cat_val in value_index DESC order & stop after 4 hits!
      db.prepare(
        `SELECT * FROM catalog_items
         WHERE in_stock = 1 AND is_trap = 0 AND category = ? AND +id != ?
           AND +best_price BETWEEN ? AND ?
         ORDER BY value_index DESC, offers_count DESC, best_price ASC LIMIT 4`
      ).bind(row.category, itemId, Math.round(row.best_price * 0.72), Math.round(row.best_price * 1.25)),
    ]),
    loadCachedStoreRows(db),
  ]);

  const storeTrustMap = new Map<string, StoreMeta>();
  for (const s of storeRows) {
    storeTrustMap.set(String(s.id), {
      id: String(s.id),
      name: String(s.name),
      domain: String(s.domain || ''),
      delivery: String(s.delivery || ''),
      live_supported: Number(s.live_supported || 1),
      in_stock_models: 0,
      verified_at: 0,
      rating: Number(s.rating || 4.6),
      years_on_market: Number(s.years_on_market || 10),
      warranty_note: String(s.warranty_note || 'Официальная гарантия'),
      pickup_cities: safeJson<string[]>(String(s.pickup_cities_json || '["moscow"]'), ['moscow']),
    });
  }

  const offers = ((offersRes.results || []) as unknown as Array<Omit<StoreOffer, 'in_stock'> & { in_stock: number }>)
    .map((o) => ({
      ...o,
      price: Number(o.price),
      in_stock: Boolean(o.in_stock),
      url: sanitizeHttpUrl(o.url),
      image_url: sanitizeHttpUrl(o.image_url),
      verified_at: Number(o.verified_at),
    }))
    .sort((a, b) => a.price - b.price);
  const history = ((histRes.results || []) as unknown as PriceHistoryPoint[]).slice().reverse();
  const bestPriceNow = offers[0] ? offers[0].price : Number(row.best_price || 0);
  const histStats = computeWeightedMedian90d(history, bestPriceNow);
  const item = rowToItem(row, offers, histStats);
  const enrichedOffers = offers.map((o) => {
    const deliv = estimateSingleItemDelivery(item.category, item.specs, city, o.store_id);
    const trust = storeTrustMap.get(o.store_id);
    return {
      ...o,
      delivery_cost: deliv.cost,
      courier_cost: deliv.courier_cost,
      total_with_delivery: o.price + deliv.cost,
      pickup_free: deliv.pickup_free,
      days_label: deliv.days_label,
      store_rating: trust?.rating ?? 4.6,
      years_on_market: trust?.years_on_market ?? 10,
      warranty_note: trust?.warranty_note ?? 'Гарантия магазина',
    };
  });

  const altRows = (altRes.results || []) as unknown as DbCatalogRow[];
  // Alternatives already carry materialized best_price / best_store_name / best_url on catalog_items (0 extra D1 reads!)
  const alternatives = altRows.map((a) => {
    const ai = rowToItem(a, []);
    return { ...ai, efficiency: computePerformancePerRub(ai), price_diff: ai.price - item.price };
  });

  const { specs: richSpecs, spec_sheet } = buildStructuredSpecs(item, offers[0]?.raw_title || '');
  const enrichedItem = { ...item, specs: richSpecs };

  return {
    item: {
      ...enrichedItem,
      efficiency: computePerformancePerRub(enrichedItem),
      delivery_est: estimateSingleItemDelivery(enrichedItem.category, enrichedItem.specs, city, enrichedItem.store_id),
    },
    spec_sheet,
    offers: enrichedOffers,
    history,
    history_available: true,
    buy_timing: computeBuyTimingVerdict(enrichedItem, history),
    red_flags: analyzeItemRedFlags(enrichedItem),
    alternatives,
  };
}

// ---------- D. Interactive Store & Full-PC-Build Map ----------

export async function buildStoreMapPayload(
  db: D1Database,
  opts: { city_query: string; item_id?: string; part_ids?: Record<string, string | null>; selected_offers?: Record<string, string> }
) {
  const city = resolveCity(opts.city_query || 'kamensk');
  const [allLocs, storeRows] = await Promise.all([loadCachedStoreLocations(db), loadCachedStoreRows(db)]);
  const cityLocs = allLocs.filter((l) => l.city_id === city.id);
  const locsByStoreInCity = new Map<string, StoreLocation[]>();
  for (const l of cityLocs) {
    const arr = locsByStoreInCity.get(l.store_id) ?? [];
    arr.push(l);
    locsByStoreInCity.set(l.store_id, arr);
  }
  const primaryLocByStore = new Map<string, StoreLocation>();
  for (const l of allLocs) {
    if (!primaryLocByStore.has(l.store_id)) primaryLocByStore.set(l.store_id, l);
  }

  const trustMap = new Map<string, { rating: number; years: number; warranty: string }>();
  for (const s of storeRows) {
    trustMap.set(String(s.id), {
      rating: Number(s.rating || 4.6),
      years: Number(s.years_on_market || 10),
      warranty: String(s.warranty_note || ''),
    });
  }

  // Spread helper for regional PVZ pins around city center so pins stay close and never overlap
  const spreadPoint = (index: number, total: number): [number, number] => {
    if (total <= 1) return [city.lat, city.lon];
    const angle = (index / total) * Math.PI * 2;
    const rLat = 0.0028;
    const rLon = 0.0045;
    return [
      Math.round((city.lat + Math.sin(angle) * rLat) * 10000) / 10000,
      Math.round((city.lon + Math.cos(angle) * rLon) * 10000) / 10000,
    ];
  };

  // MODE 1: Single Product Map
  if (opts.item_id) {
    const profile = await getFullProductProfile(db, opts.item_id, city);
    if (!profile) return { ok: false, error: 'Товар не найден' };
    const offers = profile.offers;
    const minTotal = offers.length ? Math.min(...offers.map((o) => o.total_with_delivery)) : 0;

    const markers: Array<Record<string, unknown>> = [];
    for (let idx = 0; idx < offers.length; idx += 1) {
      const o = offers[idx];
      const localPoints = locsByStoreInCity.get(o.store_id) || [];
      const hasLocal = localPoints.length > 0;
      const originLoc = primaryLocByStore.get(o.store_id);
      const isBest = o.total_with_delivery === minTotal;

      if (hasLocal) {
        const branchesList = localPoints.map((bp) => ({
          address: bp.address,
          hours: bp.hours,
          lat: bp.lat,
          lon: bp.lon,
        }));
        for (let bIdx = 0; bIdx < localPoints.length; bIdx += 1) {
          const loc = localPoints[bIdx];
          markers.push({
            id: bIdx === 0 ? `m_${o.store_id}_${idx}` : `m_${o.store_id}_${idx}_b${bIdx}`,
            store_id: o.store_id,
            store_name: o.store_name,
            lat: loc.lat,
            lon: loc.lon,
            mode: 'local_pickup',
            is_branch: bIdx > 0,
            branch_index: bIdx,
            branches_count: localPoints.length,
            branches: branchesList,
            badge_price: o.price,
            delivery_cost: o.delivery_cost,
            total_price: o.total_with_delivery,
            is_best: isBest,
            address: loc.address,
            hours: loc.hours,
            days_label: o.days_label,
            pickup_free: o.pickup_free,
            store_rating: o.store_rating,
            url: o.url,
            items: [{ name: profile.item.name, category: profile.item.category, price: o.price, url: o.url }],
            yandex_maps_url: `https://yandex.ru/maps/?pt=${loc.lon},${loc.lat}&z=14&l=map`,
            twogis_url: `https://2gis.ru/search/${encodeURIComponent(`${city.name} ${o.store_name}`)}`,
          });
        }
      } else {
        const [lat, lon] = spreadPoint(idx, offers.length);
        markers.push({
          id: `m_${o.store_id}_${idx}`,
          store_id: o.store_id,
          store_name: o.store_name,
          lat,
          lon,
          mode: 'pvz_delivery',
          is_branch: false,
          branch_index: 0,
          branches_count: 1,
          badge_price: o.price,
          delivery_cost: o.delivery_cost,
          total_price: o.total_with_delivery,
          is_best: isBest,
          address: `ПВЗ СДЭК в г. ${city.name} (отгрузка со склада ${o.store_name}, ${originLoc?.city_name || 'Москва'})`,
          hours: '09:00–21:00 (ПВЗ)',
          days_label: o.days_label,
          pickup_free: o.pickup_free,
          store_rating: o.store_rating,
          url: o.url,
          items: [{ name: profile.item.name, category: profile.item.category, price: o.price, url: o.url }],
          yandex_maps_url: `https://yandex.ru/maps/?pt=${lon},${lat}&z=14&l=map`,
          twogis_url: `https://2gis.ru/search/${encodeURIComponent(`${city.name} ${o.store_name}`)}`,
        });
      }
    }

    return {
      ok: true,
      mode: 'single_item',
      title: profile.item.name,
      city,
      center: { lat: city.lat, lon: city.lon, zoom: city.id === 'moscow' ? 11 : 12 },
      total_items_price: offers[0]?.price || profile.item.price,
      total_delivery_cost: offers[0]?.delivery_cost || 0,
      grand_total: minTotal,
      markers,
      external_city_maps: [
        { label: `DNS в г. ${city.name}`, href: `https://yandex.ru/maps/?text=${encodeURIComponent(`DNS ${city.name}`)}` },
        { label: `Ситилинк в г. ${city.name}`, href: `https://yandex.ru/maps/?text=${encodeURIComponent(`Ситилинк ${city.name}`)}` },
        { label: `ПВЗ Ozon в г. ${city.name}`, href: `https://yandex.ru/maps/?text=${encodeURIComponent(`Ozon ПВЗ ${city.name}`)}` },
      ],
    };
  }

  // MODE 2: Multi-Item / Full PC Build Map
  const partIds = opts.part_ids || {};
  const ids = Object.values(partIds).filter((v): v is string => Boolean(v));
  if (!ids.length) return { ok: false, error: 'Нет товаров для отображения на карте' };

  const placeholders = ids.map(() => '?').join(',');
  const rowsRes = await db.prepare(`SELECT * FROM catalog_items WHERE id IN (${placeholders})`).bind(...ids).all<DbCatalogRow>();
  const offersMap = await fetchOffersForIds(db, ids);
  const byId = new Map<string, ComponentItem>();
  for (const r of rowsRes.results || []) byId.set(r.id, rowToItem(r, offersMap.get(r.id) || []));

  const selectedOffers = opts.selected_offers || {};
  const byStore = new Map<
    string,
    {
      store_id: string;
      store_name: string;
      subtotal: number;
      items: Array<{ category: string; name: string; price: number; url: string; specs: Record<string, unknown> }>;
    }
  >();

  for (const [cat, pid] of Object.entries(partIds)) {
    if (!pid) continue;
    const part = byId.get(pid);
    if (!part) continue;
    const wantSid = selectedOffers[cat];
    const offer =
      (wantSid ? part.offers.find((o) => o.store_id === wantSid && o.in_stock) : null) ||
      part.offers[0] || {
        store_id: part.store_id,
        store_name: part.store,
        price: part.price,
        url: part.url,
      };
    const grp = byStore.get(offer.store_id) ?? {
      store_id: offer.store_id,
      store_name: offer.store_name,
      subtotal: 0,
      items: [],
    };
    grp.subtotal += offer.price;
    grp.items.push({ category: cat, name: part.name, price: offer.price, url: offer.url, specs: part.specs });
    byStore.set(offer.store_id, grp);
  }

  const groups = [...byStore.values()].sort((a, b) => b.subtotal - a.subtotal);
  let totalItemsPrice = 0;
  let totalDeliveryCost = 0;

  const markers: Array<Record<string, unknown>> = [];
  for (let idx = 0; idx < groups.length; idx += 1) {
    const g = groups[idx];
    const localPoints = locsByStoreInCity.get(g.store_id) || [];
    const hasLocal = localPoints.length > 0;
    const freeLocal = hasLocalFreePickup(g.store_id, city.id);
    const delivSum = freeLocal
      ? 0
      : estimateSingleItemDelivery(g.items.some((x) => x.category === 'case') ? 'case' : g.items[0].category, g.items[0].specs, city, g.store_id).cost;
    totalItemsPrice += g.subtotal;
    totalDeliveryCost += delivSum;
    const trust = trustMap.get(g.store_id);
    const cleanItems = g.items.map(({ category, name, price, url }) => ({ category, name, price, url }));

    if (hasLocal) {
      const branchesList = localPoints.map((bp) => ({
        address: bp.address,
        hours: bp.hours,
        lat: bp.lat,
        lon: bp.lon,
      }));
      for (let bIdx = 0; bIdx < localPoints.length; bIdx += 1) {
        const loc = localPoints[bIdx];
        markers.push({
          id: bIdx === 0 ? `bm_${g.store_id}` : `bm_${g.store_id}_b${bIdx}`,
          store_id: g.store_id,
          store_name: g.store_name,
          lat: loc.lat,
          lon: loc.lon,
          mode: 'local_pickup',
          is_branch: bIdx > 0,
          branch_index: bIdx,
          branches_count: localPoints.length,
          branches: branchesList,
          badge_price: g.subtotal,
          delivery_cost: delivSum,
          total_price: g.subtotal + delivSum,
          is_best: idx === 0,
          address: loc.address,
          hours: loc.hours,
          days_label: freeLocal ? '1–2 дн.' : city.delivery_estimate.days_label,
          pickup_free: freeLocal,
          store_rating: trust?.rating ?? 4.6,
          url: g.items[0]?.url || '',
          items: cleanItems,
          yandex_maps_url: `https://yandex.ru/maps/?pt=${loc.lon},${loc.lat}&z=14&l=map`,
          twogis_url: `https://2gis.ru/search/${encodeURIComponent(`${city.name} ${g.store_name}`)}`,
        });
      }
    } else {
      const [lat, lon] = spreadPoint(idx, groups.length);
      markers.push({
        id: `bm_${g.store_id}`,
        store_id: g.store_id,
        store_name: g.store_name,
        lat,
        lon,
        mode: 'pvz_delivery',
        is_branch: false,
        branch_index: 0,
        branches_count: 1,
        badge_price: g.subtotal,
        delivery_cost: delivSum,
        total_price: g.subtotal + delivSum,
        is_best: idx === 0,
        address: `ПВЗ СДЭК в г. ${city.name} (посылка из ${g.store_name}, ${g.items.length} поз.)`,
        hours: '09:00–21:00',
        days_label: freeLocal ? '1–2 дн.' : city.delivery_estimate.days_label,
        pickup_free: freeLocal,
        store_rating: trust?.rating ?? 4.6,
        url: g.items[0]?.url || '',
        items: cleanItems,
        yandex_maps_url: `https://yandex.ru/maps/?pt=${lon},${lat}&z=14&l=map`,
        twogis_url: `https://2gis.ru/search/${encodeURIComponent(`${city.name} ${g.store_name}`)}`,
      });
    }
  }

  return {
    ok: true,
    mode: 'build_multi',
    title: `Сборка ПК (${ids.length} поз., ${groups.length} маг.)`,
    city,
    center: { lat: city.lat, lon: city.lon, zoom: city.id === 'moscow' ? 11 : 12 },
    total_items_price: totalItemsPrice,
    total_delivery_cost: totalDeliveryCost,
    grand_total: totalItemsPrice + totalDeliveryCost,
    markers,
    external_city_maps: [
      { label: `DNS в г. ${city.name}`, href: `https://yandex.ru/maps/?text=${encodeURIComponent(`DNS ${city.name}`)}` },
      { label: `Ситилинк в г. ${city.name}`, href: `https://yandex.ru/maps/?text=${encodeURIComponent(`Ситилинк ${city.name}`)}` },
    ],
  };
}

// ---------- E. "Check Before Buying" Marketplace Link / Listing Auditor ----------

export interface ParsedAuditInput {
  raw: string;
  sourceName: string;
  extractedQuery: string;
  parsedUserPrice: number;
  categoryHint: string | null;
  tokens: string[];
  modelTokens: string[];
}

export function parseAuditListingInput(urlOrText: string, explicitPrice?: number): ParsedAuditInput {
  const raw = (urlOrText || '').trim();
  let sourceName = 'Запрос пользователя';
  let extractedQuery = raw;
  let parsedUserPrice = Number(explicitPrice || 0);
  let categoryHint: string | null = null;

  const detectCatHint = (text: string): string | null => {
    const low = text.toLowerCase();
    if (/videokart|видеокарт|\brtx\b|\bgtx\b|\bradeon\b|\brx\s*\d/.test(low)) return 'gpu';
    if (/protsessor|процессор|\bryzen\b|\bcore\s*i[3579]\b|\bultra\s*[579]\b/.test(low)) return 'cpu';
    if (/materinsk|материнск/.test(low)) return 'mobo';
    if (/оператив|модуль\s*пам|\bddr[45]\b/.test(low)) return 'ram';
    if (/\bssd\b|накопител|\bnvme\b/.test(low)) return 'ssd';
    if (/blok-pitaniya|блок\s*питан|\bpsu\b/.test(low)) return 'psu';
    if (/monitor|монитор/.test(low)) return 'monitor';
    if (/noutbuk|ноутбук/.test(low)) return 'laptop';
    return null;
  };

  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const host = u.hostname.toLowerCase();
      if (host.includes('ozon')) sourceName = 'Ozon';
      else if (host.includes('yandex')) sourceName = 'Яндекс Маркет';
      else if (host.includes('dns-shop')) sourceName = 'DNS';
      else if (host.includes('wildberries')) sourceName = 'Wildberries';
      else if (host.includes('citilink')) sourceName = 'Ситилинк';
      else if (host.includes('avito')) sourceName = 'Авито';
      else sourceName = host;

      // Drop tracking params before extracting query
      for (const k of [...u.searchParams.keys()]) {
        if (/^(utm_|yclid|gclid|fbclid|clid|from|referrer|etext)/i.test(k)) {
          u.searchParams.delete(k);
        }
      }
      const qParam = u.searchParams.get('text') || u.searchParams.get('q') || '';
      if (qParam) {
        extractedQuery = qParam;
      } else {
        const segs = decodeURIComponent(u.pathname)
          .split('/')
          .filter((s) => s.length >= 4 && !/^(product|catalog|item|goods|card|detail|rossiya|category)$/i.test(s));
        const slug = segs.sort((a, b) => b.length - a.length)[0] || '';
        extractedQuery = slug
          .replace(/-\d{5,}$/g, '')
          .replace(/[-_]+/g, ' ')
          .replace(/\b(videokarta|protsessor|noutbuk|monitor|smartfon|naushniki|klaviatura|mysh|televizor|planshet)\b/gi, (m) => {
            if (!categoryHint) categoryHint = detectCatHint(m);
            return '';
          })
          .trim();
      }
      categoryHint = categoryHint || detectCatHint(`${u.pathname} ${extractedQuery}`);
    } catch {
      extractedQuery = raw;
    }
  } else {
    // Only treat price as parsed when paired with explicit currency or price keyword (K03)
    const pricePattern = /(?:(?:за|цена|price|стоимость)\s+(\d[\d\s]{2,8})(?:\s*(?:₽|руб\.?|р\.?))?|(\d[\d\s]{2,8})\s*(?:₽|руб\.?|р\b\.?))/gi;
    let bestMatch: RegExpExecArray | null = null;
    for (const m of raw.matchAll(pricePattern)) {
      bestMatch = m;
    }
    if (bestMatch) {
      const digits = (bestMatch[1] || bestMatch[2] || '').replace(/\s+/g, '');
      const val = Number(digits);
      if (val >= 500 && val <= 5_000_000) {
        if (!parsedUserPrice) parsedUserPrice = val;
        extractedQuery = `${raw.slice(0, bestMatch.index)} ${raw.slice((bestMatch.index ?? 0) + bestMatch[0].length)}`.trim();
      }
    }
    categoryHint = detectCatHint(extractedQuery);
  }

  const tokens = extractedQuery
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[^\p{L}\p{N}.-]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !/^(за|цена|от|до|для|на|в|с|или|купить|новый|оригинал)$/i.test(w));

  const modelTokens = tokens.filter((w) => /\d/.test(w) || /^(ti|xt|xtx|pro|max|ultra|super|x3d|gre|evo|nvme|oled)$/i.test(w));
  return {
    raw,
    sourceName,
    extractedQuery: extractedQuery || raw,
    parsedUserPrice: Number.isFinite(parsedUserPrice) && parsedUserPrice > 0 ? parsedUserPrice : 0,
    categoryHint,
    tokens,
    modelTokens,
  };
}

export function scoreAuditCandidate(parsed: ParsedAuditInput, item: ComponentItem): number {
  const hay = `${item.name} ${item.brand} ${item.mpn}`.toLowerCase().replaceAll('ё', 'е');
  const hayTokens = new Set(hay.split(/[^a-zа-я0-9]+/i).filter(Boolean));
  let score = 0;

  if (item.mpn && parsed.extractedQuery.toLowerCase().includes(item.mpn.toLowerCase())) {
    score += 45;
  }
  let tokenHits = 0;
  for (const tok of parsed.tokens) {
    if (hayTokens.has(tok)) {
      score += /\d/.test(tok) ? 24 : 12;
      tokenHits += 1;
    } else if (tok.length >= 3 && hay.includes(tok)) {
      score += /\d/.test(tok) ? 16 : 8;
      tokenHits += 1;
    }
  }
  for (const mTok of parsed.modelTokens) {
    if (hayTokens.has(mTok) || hay.includes(mTok)) {
      score += 12;
    } else {
      score -= 10;
    }
  }
  if (parsed.categoryHint && item.category === parsed.categoryHint) {
    score += 14;
  }
  // Penalize critical variant modifier mismatches (Ti / Super / XT / X3D)
  for (const mod of ['ti', 'super', 'xt', 'xtx', 'x3d', 'pro']) {
    const qHas = parsed.tokens.includes(mod);
    const iHas = hayTokens.has(mod);
    if (qHas !== iHas) score -= 18;
  }
  if (parsed.tokens.length > 0 && tokenHits === parsed.tokens.length) score += 20;
  return score;
}

export function buildAuditCandidatesResponse(
  parsed: ParsedAuditInput,
  rawCandidates: Array<ComponentItem & { delivery_est?: { cost: number; days_label: string; pickup_free: boolean } }>,
  opts: {
    selectedItem?: (ComponentItem & { delivery_est?: { cost: number; days_label: string; pickup_free: boolean } }) | null;
    profile?: Awaited<ReturnType<typeof getFullProductProfile>> | null;
    selectedItemId?: string;
  }
) {
  const ranked = rawCandidates
    .map((item) => ({ item, score: scoreAuditCandidate(parsed, item) }))
    .sort((a, b) => b.score - a.score || a.item.price - b.item.price);

  const chosen = opts.selectedItem || ranked[0]?.item || null;
  if (!chosen) {
    return {
      ok: true,
      found: false,
      source: parsed.sourceName,
      extracted_query: parsed.extractedQuery,
      user_price: parsed.parsedUserPrice || null,
      match_confidence: 'low' as const,
      needs_confirmation: false,
      verdict: 'not_found',
      headline: 'Точного совпадения в текущей базе не найдено',
      detail: `Мы разобрали запрос как «${parsed.extractedQuery}». Попробуйте указать бренд и номер модели (например: RTX 5070, Ryzen 7500F, iPhone 16 или LG 27GP850).`,
      candidates: [],
      matches: [],
      alternatives: [],
      red_flags: [],
    };
  }

  const topScore = opts.selectedItem ? 100 : (ranked[0]?.score ?? 0);
  const secondScore = ranked[1]?.score ?? -999;
  let matchConfidence: 'high' | 'medium' | 'low' = 'low';
  if (opts.selectedItem || (topScore >= 40 && topScore - secondScore >= 8)) {
    matchConfidence = 'high';
  } else if (topScore >= 24) {
    matchConfidence = 'medium';
  }
  const needsConfirmation = !opts.selectedItem && matchConfidence === 'low';

  const bestTotal = chosen.price + (chosen.delivery_est?.cost || 0);
  let verdict = needsConfirmation ? 'needs_confirmation' : 'info';
  let headline = needsConfirmation
    ? 'Низкая уверенность совпадения — выберите точную модель из списка'
    : `Найдена модель: ${chosen.name} от ${chosen.price.toLocaleString('ru-RU')} ₽`;
  let overpaymentRub = 0;
  let overpaymentPct = 0;

  if (!needsConfirmation && parsed.parsedUserPrice > 0) {
    overpaymentRub = parsed.parsedUserPrice - chosen.price;
    overpaymentPct = Math.round((overpaymentRub / parsed.parsedUserPrice) * 100);
    if (overpaymentRub >= 500) {
      verdict = 'overpriced';
      headline = `Переплата ${overpaymentRub.toLocaleString('ru-RU')} ₽ (${overpaymentPct}%)! В ${chosen.store} дешевле`;
    } else if (overpaymentRub <= -500) {
      verdict = 'great_deal';
      headline = `Отличная цена! Ваше предложение на ${Math.abs(overpaymentRub).toLocaleString('ru-RU')} ₽ ниже нашей базы`;
    } else {
      verdict = 'fair';
      headline = 'Честная рыночная цена (разница в пределах 500 ₽)';
    }
  }

  const candidateItems = ranked.slice(0, 5).map((r) => r.item);
  if (opts.selectedItem && !candidateItems.some((c) => c.id === opts.selectedItem!.id)) {
    candidateItems.unshift(opts.selectedItem);
  }

  return {
    ok: true,
    found: true,
    source: parsed.sourceName,
    extracted_query: parsed.extractedQuery,
    user_price: parsed.parsedUserPrice || null,
    overpayment_rub: overpaymentRub,
    overpayment_pct: overpaymentPct,
    match_confidence: matchConfidence,
    needs_confirmation: needsConfirmation,
    verdict,
    headline,
    best_match: chosen,
    best_total_with_delivery: bestTotal,
    buy_timing: opts.profile?.buy_timing || null,
    red_flags: opts.profile?.red_flags || [],
    candidates: candidateItems.slice(0, 5),
    matches: candidateItems.slice(0, 5),
    alternatives: opts.profile?.alternatives || [],
  };
}

export async function auditExternalListing(
  db: D1Database,
  input: { url_or_text: string; user_price?: number; city_query?: string; selected_item_id?: string }
) {
  const raw = (input.url_or_text || '').trim();
  const city = resolveCity(input.city_query || 'kamensk');
  if (!raw && !input.selected_item_id) {
    return {
      ok: false as const,
      found: false as const,
      error: 'Вставьте ссылку с Ozon / Яндекс Маркета / DNS / Ситилинка или название товара',
    };
  }

  const parsed = parseAuditListingInput(raw || input.selected_item_id || '', input.user_price);
  const selectedId = (input.selected_item_id || '').trim().slice(0, 100);
  let selectedItem: ComponentItem | null = null;
  if (selectedId) {
    const row = await db.prepare('SELECT * FROM catalog_items WHERE id = ? LIMIT 1').bind(selectedId).first<DbCatalogRow>();
    if (row) {
      const offersMap = await fetchOffersForIds(db, [row.id]);
      selectedItem = rowToItem(row, offersMap.get(row.id) || []);
    }
  }

  let res = await queryCatalogSql(
    db,
    { q: parsed.tokens.slice(0, 6).join(' ') || parsed.extractedQuery, limit: 20, sort: 'relevance', include_facets: false },
    city
  );
  if (!res.items.length && parsed.modelTokens.length) {
    res = await queryCatalogSql(
      db,
      { q: parsed.modelTokens.slice(0, 3).join(' '), limit: 20, sort: 'relevance', include_facets: false },
      city
    );
  }
  if (!res.items.length && parsed.tokens.length) {
    const longest = [...parsed.tokens].sort((a, b) => b.length - a.length)[0];
    res = await queryCatalogSql(
      db,
      { q: longest, limit: 20, sort: 'relevance', include_facets: false },
      city
    );
  }

  const rankedFirst = selectedItem || [...res.items].sort((a, b) => scoreAuditCandidate(parsed, b) - scoreAuditCandidate(parsed, a))[0] || null;
  const profile = rankedFirst ? await getFullProductProfile(db, rankedFirst.id, city) : null;
  return buildAuditCandidatesResponse(parsed, res.items, { selectedItem, profile, selectedItemId: selectedId || undefined });
}

// ---------- F. Virtual Garage CRUD + Warranty Countdown + Upgrade Advisor ----------

export async function listGarageWithUpgrades(db: D1Database, ownerKey: string) {
  const res = await db
    .prepare('SELECT * FROM garage_items WHERE owner_key = ? ORDER BY created_at DESC LIMIT 40')
    .bind(ownerKey)
    .all<GarageItem>();
  const rows = res.results || [];
  const todayMs = Date.now();

  // Batch all linked catalog item score lookups into 1 query (eliminates N+1 D1 queries!)
  const linkedIds = [...new Set(rows.map((g) => g.item_id).filter(Boolean))];
  const linkedScoreMap = new Map<string, number>();
  if (linkedIds.length > 0) {
    const ph = linkedIds.map(() => '?').join(',');
    const scoreRes = await db
      .prepare(`SELECT id, overall_score FROM catalog_items WHERE id IN (${ph})`)
      .bind(...linkedIds)
      .all<{ id: string; overall_score: number }>();
    for (const r of scoreRes.results || []) {
      linkedScoreMap.set(r.id, Number(r.overall_score || 52));
    }
  }

  const enriched = [];
  for (const g of rows) {
    // Warranty countdown
    let warrantyStatus: 'active' | 'expiring' | 'expired' | 'unknown' = 'unknown';
    let daysLeft: number | null = null;
    if (g.purchase_date) {
      const start = Date.parse(g.purchase_date);
      if (Number.isFinite(start)) {
        const end = new Date(start);
        end.setMonth(end.getMonth() + Number(g.warranty_months || 12));
        daysLeft = Math.ceil((end.getTime() - todayMs) / 86400000);
        warrantyStatus = daysLeft < 0 ? 'expired' : daysLeft <= 45 ? 'expiring' : 'active';
      }
    }

    // Current item score (if linked) + algorithmic upgrade suggestions in the same category
    const currentScore = g.item_id && linkedScoreMap.has(g.item_id) ? linkedScoreMap.get(g.item_id)! : 52;
    const upgCacheKey = `cat_top_upg:${g.category}`;
    let topCatItems = workerCache.get(upgCacheKey) as Array<Record<string, unknown>> | undefined;
    if (!topCatItems) {
      const upgRes = await db
        .prepare(
          `SELECT id, name, category, brand, best_price, best_store_name, best_url, overall_score, value_index, image_url
           FROM catalog_items
           WHERE in_stock = 1 AND is_trap = 0 AND category = ?
           ORDER BY value_index DESC, offers_count DESC, best_price ASC LIMIT 12`
        )
        .bind(g.category)
        .all<Record<string, unknown>>();
      topCatItems = upgRes.results || [];
      workerCache.set(upgCacheKey, topCatItems, FACET_TTL_MS);
    }
    const minScore = Math.min(92, currentScore + 5);
    const upgRows = topCatItems.filter((u) => Number(u.overall_score || 0) > minScore).slice(0, 3);

    enriched.push({
      ...g,
      warranty_status: warrantyStatus,
      warranty_days_left: daysLeft,
      current_score: currentScore,
      upgrades: upgRows.map((u) => ({
        id: u.id,
        name: u.name,
        price: Number(u.best_price),
        store: u.best_store_name,
        url: sanitizeHttpUrl(u.best_url),
        score: Number(u.overall_score),
        gain_pct: Math.max(5, Math.round(((Number(u.overall_score) - currentScore) / Math.max(20, currentScore)) * 100)),
        image_url: sanitizeHttpUrl(u.image_url),
      })),
    });
  }
  return enriched;
}

export async function addGarageItem(
  db: D1Database,
  input: { owner_key: string; item_id?: string; name: string; category: string; purchase_date?: string; purchase_price?: number; warranty_months?: number; notes?: string }
): Promise<GarageItem> {
  const cntRow = await db
    .prepare('SELECT COUNT(*) AS cnt FROM garage_items WHERE owner_key = ?')
    .bind(input.owner_key)
    .first<{ cnt: number }>();
  if (Number(cntRow?.cnt || 0) >= 50) {
    throw new Error('Достигнут лимит (50 устройств в гараже). Удалите неактуальные записи.');
  }

  const id = `grg_${crypto.randomUUID().slice(0, 10)}`;
  const now = Date.now() / 1000;
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(input.purchase_date || '') ? input.purchase_date! : '';
  await db
    .prepare(
      `INSERT INTO garage_items (id, owner_key, item_id, name, category, purchase_date, purchase_price, warranty_months, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      input.owner_key.slice(0, 64),
      (input.item_id || '').slice(0, 80),
      input.name.slice(0, 140),
      input.category.slice(0, 32),
      safeDate,
      Math.max(0, Math.min(50_000_000, Math.round(Number(input.purchase_price || 0)))),
      Math.max(0, Math.min(120, Math.round(Number(input.warranty_months ?? 12)))),
      (input.notes || '').slice(0, 240),
      now
    )
    .run();

  return {
    id,
    owner_key: input.owner_key,
    item_id: (input.item_id || '').slice(0, 80),
    name: input.name.slice(0, 140),
    category: input.category.slice(0, 32),
    purchase_date: safeDate,
    purchase_price: Math.max(0, Math.min(50_000_000, Math.round(Number(input.purchase_price || 0)))),
    warranty_months: Math.max(0, Math.min(120, Math.round(Number(input.warranty_months ?? 12)))),
    notes: (input.notes || '').slice(0, 240),
    created_at: now,
  };
}

export async function deleteGarageItem(db: D1Database, id: string, ownerKey: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM garage_items WHERE id = ? AND owner_key = ?').bind(id, ownerKey).run();
  return (res.meta.changes ?? 0) > 0;
}

// ---------- G. Universal Bundle Compatibility Checker (PC/Laptop + Monitor) ----------

export function evaluateDeviceBundle(cleanIds: string[], items: ComponentItem[]) {
  const checks: Array<{ status: 'ok' | 'warn' | 'error' | 'unknown'; title: string; detail: string }> = [];
  const foundIds = new Set(items.map((i) => i.id));
  const missingIds = [...new Set(cleanIds)].filter((id) => !foundIds.has(id));
  let domainRuleApplied = false;

  if (missingIds.length > 0) {
    checks.push({
      status: 'warn',
      title: 'Часть товаров не найдена в каталоге',
      detail: `Не найдены позиции: ${missingIds.join(', ')}`,
    });
  }

  // Run PC hardware audit whenever >=2 PC components are in the bundle (K02)
  const slotMap: Partial<Record<ConfiguratorSlot, ComponentItem | null>> = {};
  const pcCountsByCat: Record<string, number> = {};
  let pcSlotCount = 0;
  for (const it of items) {
    const cat = String(it.category);
    if (isConfiguratorSlot(cat)) {
      pcCountsByCat[cat] = (pcCountsByCat[cat] || 0) + 1;
      if (!slotMap[cat]) {
        slotMap[cat] = it;
        pcSlotCount += 1;
      }
    }
  }

  for (const [cat, cnt] of Object.entries(pcCountsByCat)) {
    if (cnt > 1 && cat !== 'ssd' && cat !== 'hdd' && cat !== 'ram') {
      domainRuleApplied = true;
      checks.push({
        status: 'warn',
        title: `Дублируется слот ${cat.toUpperCase()}`,
        detail: `В связку добавлено ${cnt} устр. категории ${cat.toUpperCase()} — проверьте, нужна ли вторая позиция.`,
      });
    }
  }

  if (pcSlotCount >= 2) {
    domainRuleApplied = true;
    const pcAudit = auditPartialBuild(slotMap);
    for (const err of pcAudit.errors) {
      checks.push({ status: 'error', title: err.title, detail: err.detail });
    }
    for (const w of pcAudit.warnings) {
      checks.push({ status: 'warn', title: w.title, detail: w.detail });
    }
    if (!pcAudit.errors.length && !pcAudit.warnings.length && missingIds.length === 0) {
      checks.push({
        status: 'ok',
        title: 'Комплектующие ПК совместимы между собой',
        detail: `Проверены сокет, память DDR4/DDR5, питание и габариты для ${pcSlotCount} компонентов.`,
      });
    }
  }

  const monitor = items.find((i) => i.category === 'monitor');
  const laptop = items.find((i) => i.category === 'laptop');
  const gpu = items.find((i) => i.category === 'gpu');

  if (monitor && (gpu || laptop)) {
    domainRuleApplied = true;
    const mRes = String(monitor.specs.res_tier || 'Full HD');
    const mHz = Number(monitor.specs.refresh_hz || 60);
    const computeScore = gpu ? Number(gpu.benchmarks.gaming_1440p || gpu.overall_score || 50) : Number(laptop?.overall_score || 50);
    if (mRes === '4K' && computeScore < 65) {
      checks.push({ status: 'warn', title: '4K-монитор слишком тяжёл для выбранной графики', detail: `Монитор ${monitor.name} (4K ${mHz} Гц) не раскроется в играх на текущей графике — оптимальнее Full HD или 2K.` });
    } else if (mHz >= 240 && computeScore < 55) {
      checks.push({ status: 'warn', title: 'Высокая герцовка 240 Гц требует мощнее GPU/CPU', detail: `На ${monitor.name} (${mHz} Гц) в тяжёлых играх FPS будет ниже частоты экрана.` });
    } else {
      checks.push({ status: 'ok', title: 'Экран и графика отлично сочетаются', detail: `${monitor.name} (${mRes}, ${mHz} Гц) полностью подходит под уровень выбранной системы.` });
    }
    if (laptop && monitor.specs.has_usbc) {
      checks.push({ status: 'ok', title: 'Удобное подключение одним кабелем USB-C', detail: 'Монитор оснащён USB Type-C — ноутбук подключится одним проводом.' });
    }
    if (gpu && monitor.specs.has_dp) {
      checks.push({ status: 'ok', title: 'Нативный DisplayPort для FreeSync / G-Sync', detail: 'Монитор имеет DisplayPort для максимальной частоты без сжатия.' });
    }
  }

  if (!domainRuleApplied) {
    checks.push({
      status: 'unknown',
      title: 'Полная совместимость не подтверждена автоматически',
      detail: 'Недостаточно структурированных характеристик или нет парных правил совместимости для выбранных категорий.',
    });
  }

  const overall: 'ok' | 'warn' | 'error' | 'unknown' = checks.some((c) => c.status === 'error')
    ? 'error'
    : checks.some((c) => c.status === 'unknown') || missingIds.length > 0
      ? 'unknown'
      : checks.some((c) => c.status === 'warn')
        ? 'warn'
        : 'ok';

  const totalPrice = items.reduce((s, i) => s + i.price, 0);
  return { ok: true, items, total_price: totalPrice, overall, missing_ids: missingIds, checks };
}

export async function checkDeviceBundleCompatibility(db: D1Database, itemIds: string[]) {
  const cleanIds = itemIds.filter(Boolean).slice(0, 8);
  if (!cleanIds.length) return { ok: false, error: 'Добавьте хотя бы 2 устройства для проверки связки' };
  const placeholders = cleanIds.map(() => '?').join(',');
  const res = await db.prepare(`SELECT * FROM catalog_items WHERE id IN (${placeholders})`).bind(...cleanIds).all<DbCatalogRow>();
  const offersMap = await fetchOffersForIds(db, cleanIds);
  const items = (res.results || []).map((r) => rowToItem(r, offersMap.get(r.id) || []));
  return evaluateDeviceBundle(cleanIds, items);
}
