/**
 * Zero-D1-read Static Snapshot Fallback Engine (served via env.ASSETS /_snap/*).
 *
 * Keeps KONFIG 100% operational for PC Builder, Catalog, Search, Deals, Product Profiles,
 * Store Map, Link Auditor, Compare, Cart Optimizer, and Bundle Checker even if Cloudflare D1
 * temporarily hits its free-tier daily row-read/write cap before 00:00 UTC reset.
 */

import { hydratePcBuilderPart } from './builderCatalog';
import { estimateSingleItemDelivery, hasLocalFreePickup, resolveCity } from './delivery';
import { computePerformancePerRub, computeSearchRelevance, parseSmartQuery, type ParsedSearchQuery } from './search';
import { buildStructuredSpecs, isCanonicalItemId } from './specExtractor';
import {
  analyzeItemRedFlags,
  buildAuditCandidatesResponse,
  CATEGORY_TREE,
  computeBuyTimingVerdict,
  evaluateDeviceBundle,
  parseAuditListingInput,
  scoreAuditCandidate,
  type SqlCatalogParams,
} from './v4Engine';
import type { CategoryStat, LoadedCatalog } from './db';
import {
  ALLOWED_CATALOG_CATEGORIES,
  normalizeStoreFilter,
  parseStoreFilterSet,
  sanitizeHttpUrl,
  type AnyCategory,
  type CityPublic,
  type ComponentItem,
  type ConfiguratorSlot,
  type PcCategory,
  type PriceHistoryPoint,
  type StoreLocation,
  type StoreMeta,
  type StoreOffer,
  type Vertical,
} from './types';

const PC_CATEGORIES: PcCategory[] = ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case'];

const GROUP_TO_CATS: Record<string, string[]> = {
  pc_parts: ['gpu', 'cpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case'],
  monitors_laptops: ['monitor', 'laptop'],
  computers: ['laptop', 'monitor'],
};

interface PackedItem {
  id: string;
  v: string;
  c: string;
  n: string;
  b: string;
  m: string;
  t: number;
  tr: number;
  sp: Record<string, unknown>;
  bm: Record<string, number>;
  d: string;
  im: string;
  bp: number;
  bsi: string;
  bsn: string;
  bu: string;
  oc: number;
  st: number;
  os: number;
  vi: number;
  sr: number;
  spct: number;
  dr: number;
  dpct: number;
  mn: number;
  mx: number;
  md: number;
  ua: number;
  // [store_id, store_name, price, url, raw_title, image_url, verified_at]
  of: Array<[string, string, number, string, string, string, number]>;
}

export interface SnapMeta {
  generated_at: number;
  counts: Record<string, number>;
  verticalCounts: Record<string, number>;
  categoryStats?: Record<string, CategoryStat>;
  totalInStock: number;
  pcInStock: number;
  stores: StoreMeta[];
  store_locations: StoreLocation[];
  lastSync: Record<string, unknown> | null;
  brands: Record<string, Array<{ name: string; count: number }>>;
}

interface SnapTopCatalog {
  total: number;
  orders: Record<string, string[]>;
  items: Record<string, PackedItem>;
}

interface SnapDeals {
  summary: {
    total_tracked: number;
    history_drops: number;
    store_spreads: number;
    value_leaders: number;
  };
  cat_counts: Record<string, Record<string, number>>;
  items: PackedItem[];
}

interface SnapPcBuilder {
  items: PackedItem[];
  lastSync: Record<string, unknown> | null;
}

interface SearchIndexEntry {
  id: string;
  cat: string;
  vert: string;
  brand: string;
  price: number;
  vi: number;
  os: number;
  spct: number;
  dpct: number;
  stores: string;
  text: string;
}

// Module-level memoized static shards (small & bounded)
let cachedMeta: SnapMeta | null = null;
let cachedPcBuilder: SnapPcBuilder | null = null;
let cachedTopCatalog: SnapTopCatalog | null = null;
let cachedDeals: SnapDeals | null = null;
let cachedIdCat: Record<string, string> | null = null;
let cachedSearchIndex: SearchIndexEntry[] | null = null;
const cachedCatShards = new Map<string, PackedItem[]>();

async function fetchSnapJson<T>(assets: Fetcher, relPath: string): Promise<T> {
  const resp = await assets.fetch(new Request(`https://assets.local/_snap/${relPath}`));
  if (!resp.ok) throw new Error(`Snapshot asset missing: _snap/${relPath} (${resp.status})`);
  return (await resp.json()) as T;
}

async function fetchSnapText(assets: Fetcher, relPath: string): Promise<string> {
  const resp = await assets.fetch(new Request(`https://assets.local/_snap/${relPath}`));
  if (!resp.ok) throw new Error(`Snapshot asset missing: _snap/${relPath} (${resp.status})`);
  return await resp.text();
}

export async function getSnapMeta(assets: Fetcher): Promise<SnapMeta> {
  if (!cachedMeta) {
    const raw = await fetchSnapJson<SnapMeta>(assets, 'meta.json');
    cachedMeta = {
      ...raw,
      stores: Array.isArray(raw.stores)
        ? raw.stores.map((s) => ({
            ...s,
            delivery: String(s.delivery || '').replace(/\s*[\u00b7\u2022\u2219\u22c5\u2027]\s*/g, ', '),
          }))
        : [],
    };
  }
  return cachedMeta;
}

export function getSnapshotDateIso(): string {
  const ts = Number(cachedMeta?.generated_at || 0);
  return ts > 0 ? new Date(ts * 1000).toISOString() : '';
}

async function getSnapIdCat(assets: Fetcher): Promise<Record<string, string>> {
  if (!cachedIdCat) cachedIdCat = await fetchSnapJson<Record<string, string>>(assets, 'id_cat.json');
  return cachedIdCat;
}

async function getSnapCategory(assets: Fetcher, category: string): Promise<PackedItem[]> {
  const hit = cachedCatShards.get(category);
  if (hit) return hit;
  // Cap in-memory category shards to 8 to stay comfortably within Workers Free 128 MB RAM
  if (cachedCatShards.size >= 8) {
    const oldest = cachedCatShards.keys().next().value;
    if (oldest !== undefined) cachedCatShards.delete(oldest);
  }
  const items = await fetchSnapJson<PackedItem[]>(assets, `cat/${category}.json`);
  cachedCatShards.set(category, items);
  return items;
}

async function getSnapSearchIndex(assets: Fetcher): Promise<SearchIndexEntry[]> {
  if (cachedSearchIndex) return cachedSearchIndex;
  const raw = await fetchSnapText(assets, 'search_index.tsv');
  const lines = raw.split('\n');
  const out: SearchIndexEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const p = line.split('\t');
    if (p.length < 11) continue;
    out.push({
      id: p[0],
      cat: p[1],
      vert: p[2],
      brand: p[3],
      price: Number(p[4]) || 0,
      vi: Number(p[5]) || 0,
      os: Number(p[6]) || 50,
      spct: Number(p[7]) || 0,
      dpct: Number(p[8]) || 0,
      stores: p[9] || '',
      text: p[10] || '',
    });
  }
  cachedSearchIndex = out;
  return out;
}

function unpackItem(p: PackedItem, storeFilter?: string): ComponentItem {
  const allowedStores = storeFilter ? parseStoreFilterSet(storeFilter) : null;
  const hasFilter = Boolean(allowedStores);
  const offers: StoreOffer[] = [];
  for (const o of p.of || []) {
    if (allowedStores && !allowedStores.has(o[0].toLowerCase())) continue;
    offers.push({
      store_id: o[0],
      store_name: o[1],
      price: Number(o[2]),
      in_stock: true,
      url: sanitizeHttpUrl(o[3]),
      raw_title: o[4] || p.n,
      image_url: sanitizeHttpUrl(o[5]),
      verified_at: Number(o[6]) || p.ua,
    });
  }
  offers.sort((a, b) => a.price - b.price);
  const best = offers[0] || null;
  const price = best ? best.price : hasFilter ? 0 : Number(p.bp || 0);
  const min90 = Number(p.mn || price);
  const max90 = Number(p.mx || price);
  const med90 = Number(p.md || price);

  return {
    id: p.id,
    vertical: (p.v as Vertical) || 'pc_parts',
    category: p.c as AnyCategory,
    name: p.n,
    brand: p.b,
    mpn: p.m || '',
    price,
    in_stock: hasFilter ? offers.length > 0 : Boolean(p.st || offers.length),
    tier: Number(p.t || 2),
    specs: p.sp || {},
    benchmarks: p.bm || {},
    description: String(p.d || '').replace(/\s*[\u00b7\u2022\u2219\u22c5\u2027]\s*/g, ', '),
    url: best?.url || (hasFilter ? '' : sanitizeHttpUrl(p.bu)),
    store: best?.store_name || (hasFilter ? 'Нет в наличии' : p.bsn || ''),
    store_id: best?.store_id || (hasFilter ? '' : p.bsi || ''),
    raw_title: best?.raw_title || p.n,
    image_url: best?.image_url || sanitizeHttpUrl(p.im),
    verified_at: best?.verified_at || Number(p.ua || 0),
    offers,
    is_trap: Boolean(p.tr),
    overall_score: Number(p.os || 50),
    value_index: Number(p.vi || 0),
    price_stats: {
      current_price: price,
      min_90d: Math.min(min90, price),
      max_90d: Math.max(max90, price),
      median_90d: med90,
      prev_price: Number(p.dr || 0) > 0 ? price + Number(p.dr) : null,
      history_drop_pct: Number(p.dpct || 0),
      history_drop_rub: Number(p.dr || 0),
      store_spread_pct: Number(p.spct || 0),
      store_spread_rub: Number(p.sr || 0),
      points_count: 1,
      is_period_low: price <= min90,
    },
  };
}

// ---------- 1. Meta & PC Builder ----------

export async function loadMetaFromSnapshot(assets: Fetcher) {
  const m = await getSnapMeta(assets);
  const filteredCounts: Record<string, number> = {};
  for (const [cat, cnt] of Object.entries(m.counts || {})) {
    if (ALLOWED_CATALOG_CATEGORIES.has(cat)) filteredCounts[cat] = cnt;
  }
  const filteredStats: Record<string, CategoryStat> = {};
  for (const [cat, st] of Object.entries(m.categoryStats || {})) {
    if (ALLOWED_CATALOG_CATEGORIES.has(cat)) filteredStats[cat] = st;
  }
  return {
    counts: filteredCounts,
    verticalCounts: m.verticalCounts,
    categoryStats: filteredStats,
    totalInStock: Object.values(filteredCounts).reduce((s, n) => s + Number(n || 0), 0) || m.totalInStock,
    pcInStock: m.pcInStock,
    stores: m.stores,
    lastSync: m.lastSync,
  };
}

export async function loadPcBuilderCatalogFromSnapshot(assets: Fetcher, storeFilter = 'all'): Promise<LoadedCatalog> {
  if (!cachedPcBuilder) cachedPcBuilder = await fetchSnapJson<SnapPcBuilder>(assets, 'pc_builder.json');
  const meta = await getSnapMeta(assets);
  const sf = normalizeStoreFilter(storeFilter);

  const pcByCategory: Record<PcCategory, ComponentItem[]> = {
    cpu: [], gpu: [], mobo: [], ram: [], ssd: [], psu: [], cooler: [], case: [],
  };
  const allItems: ComponentItem[] = [];
  const byId = new Map<string, ComponentItem>();

  for (const packed of cachedPcBuilder.items) {
    const rawItem = unpackItem(packed, sf);
    const item = isCanonicalItemId(rawItem.id) ? rawItem : hydratePcBuilderPart(rawItem);
    allItems.push(item);
    byId.set(item.id, item);
    if (item.in_stock && PC_CATEGORIES.includes(item.category as PcCategory)) {
      pcByCategory[item.category as PcCategory].push(item);
    }
  }
  for (const cat of PC_CATEGORIES) pcByCategory[cat].sort((a, b) => a.price - b.price);

  return {
    allItems,
    byId,
    pcByCategory,
    stores: meta.stores,
    lastSync: cachedPcBuilder.lastSync,
  };
}

export async function loadHeatmapCpuGpuFromSnapshot(
  assets: Fetcher,
  storeFilter = 'all'
): Promise<{ cpu: ComponentItem[]; gpu: ComponentItem[] }> {
  const sf = normalizeStoreFilter(storeFilter);
  const [cpuPacked, gpuPacked] = await Promise.all([getSnapCategory(assets, 'cpu'), getSnapCategory(assets, 'gpu')]);
  const pick = (arr: PackedItem[]) =>
    arr.map((p) => unpackItem(p, sf)).filter((it) => it.in_stock && it.price > 0).sort((a, b) => a.price - b.price);
  return { cpu: pick(cpuPacked), gpu: pick(gpuPacked) };
}

export async function loadMonitorsFromSnapshot(assets: Fetcher, storeFilter = 'all'): Promise<ComponentItem[]> {
  return loadConfiguratorCategoryFromSnapshot(assets, 'monitor', storeFilter);
}

export async function loadConfiguratorCategoryFromSnapshot(
  assets: Fetcher,
  category: ConfiguratorSlot,
  storeFilter = 'all'
): Promise<ComponentItem[]> {
  const sf = normalizeStoreFilter(storeFilter);
  const rawShard = await getSnapCategory(assets, category).catch(() => [] as PackedItem[]);
  const out: ComponentItem[] = [];
  for (const p of rawShard) {
    if (p.tr === 1) continue;
    const item = unpackItem(p, sf);
    if (item.in_stock && item.price > 0) out.push(item);
  }
  out.sort((a, b) => a.price - b.price);
  return out;
}

// ---------- 2. Load Items by IDs ----------

export async function loadItemsByIdsFromSnapshot(assets: Fetcher, ids: string[]): Promise<ComponentItem[]> {
  const clean = ids.filter(Boolean).slice(0, 30);
  if (!clean.length) return [];
  const idCat = await getSnapIdCat(assets);
  const catsNeeded = new Set<string>();
  for (const id of clean) {
    const c = idCat[id];
    if (c) catsNeeded.add(c);
  }
  const map = new Map<string, ComponentItem>();
  await Promise.all(
    [...catsNeeded].map(async (cat) => {
      try {
        const shard = await getSnapCategory(assets, cat);
        for (const p of shard) {
          if (clean.includes(p.id)) map.set(p.id, unpackItem(p));
        }
      } catch {
        // ignore missing shard
      }
    })
  );
  return clean.map((id) => map.get(id)).filter((x): x is ComponentItem => Boolean(x));
}

// ---------- 3. Catalog & Search ----------

function matchesSpecFilters(p: PackedItem, params: SqlCatalogParams): boolean {
  const s = p.sp || {};
  if (params.only_deals && !(p.dpct >= 2 || p.spct >= 4)) return false;
  if (params.panel && params.panel !== 'all') {
    if (!String(s.panel_type || '').toUpperCase().includes(params.panel.toUpperCase())) return false;
  }
  if (params.res_tier && params.res_tier !== 'all') {
    if (String(s.res_tier || '') !== params.res_tier) return false;
  }
  if (params.min_hz && params.min_hz > 0) {
    if (Number(s.refresh_hz || 0) < params.min_hz) return false;
  }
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
  if (params.os_pref && params.os_pref !== 'all') {
    if (!String(s.os || '').toLowerCase().includes(params.os_pref.toLowerCase())) return false;
  }
  if (params.min_ram && params.min_ram > 0) {
    if (Number(s.ram_gb ?? s.gb ?? 0) < params.min_ram) return false;
  }
  if (params.min_ssd && params.min_ssd > 0) {
    if (Number(s.ssd_gb ?? s.gb ?? 0) < params.min_ssd) return false;
  }
  if (params.min_vram && params.min_vram > 0) {
    if (Number(s.vram_gb || 0) < params.min_vram) return false;
  }
  if (params.socket && params.socket !== 'all') {
    if (String(s.socket || '') !== params.socket) return false;
  }
  if (params.ram_type && params.ram_type !== 'all') {
    if (String(s.ram_type || '').toUpperCase() !== params.ram_type.toUpperCase()) return false;
  }
  if (params.wireless === 'yes' && !s.wireless) return false;
  if (params.wireless === 'no' && s.wireless) return false;
  return true;
}

function hasAnySpecFilter(params: SqlCatalogParams): boolean {
  return Boolean(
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
}

function sortPacked(arr: PackedItem[], sortMode: string): void {
  if (sortMode === 'price_asc') arr.sort((a, b) => a.bp - b.bp || b.vi - a.vi);
  else if (sortMode === 'price_desc') arr.sort((a, b) => b.bp - a.bp || b.vi - a.vi);
  else if (sortMode === 'score_desc') arr.sort((a, b) => b.os - a.os || b.vi - a.vi || a.bp - b.bp);
  else if (sortMode === 'deal_desc') arr.sort((a, b) => Math.max(b.dpct, b.spct) - Math.max(a.dpct, a.spct) || b.oc - a.oc || a.bp - b.bp);
  else arr.sort((a, b) => b.vi - a.vi || b.oc - a.oc || a.bp - b.bp);
}

function sortIndexEntries(arr: SearchIndexEntry[], sortMode: string, parsed?: ParsedSearchQuery | null): void {
  if (sortMode === 'relevance' && parsed) {
    const scoreOf = (e: SearchIndexEntry) =>
      computeSearchRelevance({ name: e.text, brand: e.brand, category: e.cat, search_text: e.text, value_index: e.vi }, parsed);
    arr.sort((a, b) => scoreOf(b) - scoreOf(a) || b.vi - a.vi || a.price - b.price);
  } else if (sortMode === 'price_asc') arr.sort((a, b) => a.price - b.price || b.vi - a.vi);
  else if (sortMode === 'price_desc') arr.sort((a, b) => b.price - a.price || b.vi - a.vi);
  else if (sortMode === 'score_desc') arr.sort((a, b) => b.os - a.os || b.vi - a.vi || a.price - b.price);
  else if (sortMode === 'deal_desc') arr.sort((a, b) => Math.max(b.dpct, b.spct) - Math.max(a.dpct, a.spct) || a.price - b.price);
  else arr.sort((a, b) => b.vi - a.vi || a.price - b.price);
}

function enrichCatalogItems(packedList: PackedItem[], city: CityPublic, storeFilter?: string) {
  return packedList.map((p) => {
    const it = unpackItem(p, storeFilter);
    return {
      ...it,
      efficiency: computePerformancePerRub(it),
      delivery_est: estimateSingleItemDelivery(it.category, it.specs, city, it.store_id),
    };
  });
}

export async function queryCatalogFromSnapshot(assets: Fetcher, params: SqlCatalogParams, city: CityPublic) {
  const meta = await getSnapMeta(assets);
  const parsed = params.q && params.q.trim() ? parseSmartQuery(params.q) : null;
  const effMaxPrice = params.max_price || parsed?.max_price || 0;
  const effMinPrice = params.min_price || parsed?.min_price || 0;
  const hasQuery = Boolean(parsed && parsed.tokens.length > 0);
  const sortMode = params.sort || (hasQuery ? 'relevance' : 'value_desc');
  const limit = Math.max(1, Math.min(60, params.limit || 30));
  const offset = Math.max(0, params.offset || 0);
  const storeSet = params.store ? parseStoreFilterSet(params.store) : null;
  const storeFilter = storeSet ? [...storeSet].join(',') : '';
  const brandFilter = params.brand && params.brand !== 'all' ? params.brand.toLowerCase() : '';
  const hasNarrow = Boolean(
    hasQuery || storeSet || brandFilter || effMinPrice > 0 || effMaxPrice > 0 || params.only_deals || hasAnySpecFilter(params)
  );

  // Fast Path A: Unfiltered "all" catalog first 2 pages -> serve directly from top_catalog.json (< 1ms!)
  const isAllCat = (!params.category || params.category === 'all') && (!params.vertical || params.vertical === 'all');
  if (isAllCat && !hasNarrow && offset + limit <= 60) {
    if (!cachedTopCatalog) cachedTopCatalog = await fetchSnapJson<SnapTopCatalog>(assets, 'top_catalog.json');
    const orderIds = cachedTopCatalog.orders[sortMode] || cachedTopCatalog.orders.value_desc || [];
    const slice = orderIds
      .slice(offset, offset + limit)
      .map((id) => cachedTopCatalog!.items[id])
      .filter((x): x is PackedItem => Boolean(x));
    return {
      total: cachedTopCatalog.total,
      items: enrichCatalogItems(slice, city),
      facets: {
        categories: meta.counts,
        brands: meta.brands.all || [],
        sockets: ['AM5', 'AM4', 'LGA1700', 'LGA1851'],
      },
      category_tree: CATEGORY_TREE,
      suggested_categories: [],
      parsed_query: parsed,
    };
  }

  // Fast Path B: Specific single category selected -> load only that single category shard!
  const isSingleCat =
    params.category &&
    params.category !== 'all' &&
    !GROUP_TO_CATS[params.category] &&
    (!params.vertical || params.vertical === 'all');

  if (isSingleCat && !hasQuery && !storeSet) {
    const rawShard = await getSnapCategory(assets, params.category!).catch(() => [] as PackedItem[]);
    const filtered: PackedItem[] = [];
    for (const p of rawShard) {
      if (p.tr === 1 || p.bp <= 0) continue;
      if (brandFilter && p.b.toLowerCase() !== brandFilter) continue;
      if (effMinPrice > 0 && p.bp < effMinPrice) continue;
      if (effMaxPrice > 0 && p.bp > effMaxPrice) continue;
      if (!matchesSpecFilters(p, params)) continue;
      filtered.push(p);
    }
    sortPacked(filtered, sortMode);
    const page = filtered.slice(offset, offset + limit);
    return {
      total: filtered.length,
      items: enrichCatalogItems(page, city),
      facets: {
        categories: meta.counts,
        brands: meta.brands[params.category!] || [],
        sockets: ['AM5', 'AM4', 'LGA1700', 'LGA1851'],
      },
      category_tree: CATEGORY_TREE,
      suggested_categories: [],
      parsed_query: parsed,
    };
  }

  // General Path C: Full-catalog search / group / store / pagination via ultra-fast search_index.tsv!
  const idx = await getSnapSearchIndex(assets);
  const allowedCats = new Set<string>();
  if (params.category && params.category !== 'all') {
    const grp = GROUP_TO_CATS[params.category];
    if (grp) grp.forEach((c) => allowedCats.add(c));
    else allowedCats.add(params.category);
  }
  const allowedVertCats = new Set<string>();
  let exactVert = '';
  if (params.vertical && params.vertical !== 'all') {
    const vGrp = GROUP_TO_CATS[params.vertical];
    if (vGrp) vGrp.forEach((c) => allowedVertCats.add(c));
    else exactVert = params.vertical;
  }

  const catCounts: Record<string, number> = {};
  const brandCounts = new Map<string, number>();
  const matched: SearchIndexEntry[] = [];

  for (let i = 0; i < idx.length; i++) {
    const e = idx[i];
    if (storeSet && !e.stores.split(',').some((sid) => storeSet.has(sid.toLowerCase()))) continue;
    if (hasQuery && parsed) {
      let ok = true;
      for (let g = 0; g < parsed.tokens.length; g++) {
        const alts = parsed.tokens[g];
        let anyHit = false;
        for (let a = 0; a < alts.length; a++) {
          if (e.text.includes(alts[a])) {
            anyHit = true;
            break;
          }
        }
        if (!anyHit) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
    }

    if (!storeSet) catCounts[e.cat] = (catCounts[e.cat] || 0) + 1;

    if (allowedCats.size > 0 && !allowedCats.has(e.cat)) continue;
    if (allowedVertCats.size > 0 && !allowedVertCats.has(e.cat)) continue;
    if (exactVert && e.vert !== exactVert) continue;

    if (!storeSet) {
      brandCounts.set(e.brand, (brandCounts.get(e.brand) || 0) + 1);
      if (brandFilter && e.brand.toLowerCase() !== brandFilter) continue;
      if (effMinPrice > 0 && e.price < effMinPrice) continue;
      if (effMaxPrice > 0 && e.price > effMaxPrice) continue;
      if (params.only_deals && !(e.dpct >= 2 || e.spct >= 4)) continue;
    }

    matched.push(e);
  }

  // If storeSet is active, load matching shards to compute accurate store-scoped prices, filters, and sorting (K04)
  if (storeSet) {
    const catsToLoad = [...new Set(matched.map((e) => e.cat))];
    const wantedIds = new Set(matched.map((e) => e.id));
    const scopedList: Array<{ packed: PackedItem; price: number; rel: number }> = [];
    await Promise.all(
      catsToLoad.map(async (c) => {
        const shard = await getSnapCategory(assets, c).catch(() => [] as PackedItem[]);
        for (const p of shard) {
          if (!wantedIds.has(p.id)) continue;
          const it = unpackItem(p, storeFilter);
          if (!it.in_stock || it.price <= 0) continue;
          catCounts[p.c] = (catCounts[p.c] || 0) + 1;
          brandCounts.set(p.b, (brandCounts.get(p.b) || 0) + 1);
          if (brandFilter && p.b.toLowerCase() !== brandFilter) continue;
          if (effMinPrice > 0 && it.price < effMinPrice) continue;
          if (effMaxPrice > 0 && it.price > effMaxPrice) continue;
          if (params.only_deals && !(p.dpct >= 2 || p.spct >= 4)) continue;
          if (!matchesSpecFilters(p, params)) continue;
          const rel = parsed ? computeSearchRelevance({ name: it.name, brand: it.brand, mpn: it.mpn, category: it.category, value_index: it.value_index }, parsed) : 0;
          scopedList.push({ packed: { ...p, bp: it.price }, price: it.price, rel });
        }
      })
    );
    if (sortMode === 'relevance' && parsed) {
      scopedList.sort((a, b) => b.rel - a.rel || b.packed.vi - a.packed.vi || a.price - b.price);
    }
    const packedHits = scopedList.map((s) => s.packed);
    if (sortMode !== 'relevance') sortPacked(packedHits, sortMode);
    const total = packedHits.length;
    const pagePacked = packedHits.slice(offset, offset + limit);
    const brands = [...brandCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 24)
      .map(([name, count]) => ({ name, count }));

    return {
      total,
      is_truncated: false,
      items: enrichCatalogItems(pagePacked, city, storeFilter),
      facets: {
        categories: catCounts,
        brands,
        sockets: ['AM5', 'AM4', 'LGA1700', 'LGA1851'],
      },
      category_tree: CATEGORY_TREE,
      suggested_categories: parsed?.inferred_category ? [parsed.inferred_category] : [],
      parsed_query: parsed,
    };
  }

  sortIndexEntries(matched, sortMode, parsed);

  // If spec filters are active, load matching category shards without capping categories (K09)
  const needSpecCheck = hasAnySpecFilter(params);
  let pagePacked: PackedItem[] = [];
  let total = matched.length;

  if (needSpecCheck) {
    const candidateSlice = matched.slice(0, 1200);
    const catsToLoad = [...new Set(candidateSlice.map((e) => e.cat))];
    const wantedIds = new Set(candidateSlice.map((e) => e.id));
    const packedHits: PackedItem[] = [];
    await Promise.all(
      catsToLoad.map(async (c) => {
        const shard = await getSnapCategory(assets, c).catch(() => [] as PackedItem[]);
        for (const p of shard) {
          if (wantedIds.has(p.id) && matchesSpecFilters(p, params)) packedHits.push(p);
        }
      })
    );
    if (sortMode === 'relevance' && parsed) {
      const relOf = (p: PackedItem) => computeSearchRelevance({ name: p.n, brand: p.b, mpn: p.m, category: p.c, value_index: p.vi }, parsed);
      packedHits.sort((a, b) => relOf(b) - relOf(a) || b.vi - a.vi || a.bp - b.bp);
    } else {
      sortPacked(packedHits, sortMode);
    }
    total = packedHits.length;
    pagePacked = packedHits.slice(offset, offset + limit);
  } else {
    const pageEntries = matched.slice(offset, offset + limit);
    const catsToLoad = [...new Set(pageEntries.map((e) => e.cat))];
    const byId = new Map<string, PackedItem>();
    await Promise.all(
      catsToLoad.map(async (c) => {
        const shard = await getSnapCategory(assets, c).catch(() => [] as PackedItem[]);
        const want = new Set(pageEntries.filter((e) => e.cat === c).map((e) => e.id));
        for (const p of shard) {
          if (want.has(p.id)) byId.set(p.id, p);
        }
      })
    );
    pagePacked = pageEntries.map((e) => byId.get(e.id)).filter((x): x is PackedItem => Boolean(x));
  }

  const brands = [...brandCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 24)
    .map(([name, count]) => ({ name, count }));

  return {
    total,
    items: enrichCatalogItems(pagePacked, city, storeFilter),
    facets: {
      categories: hasQuery || storeFilter ? catCounts : meta.counts,
      brands,
      sockets: ['AM5', 'AM4', 'LGA1700', 'LGA1851'],
    },
    category_tree: CATEGORY_TREE,
    suggested_categories: parsed?.inferred_category ? [parsed.inferred_category] : [],
    parsed_query: parsed,
  };
}

// ---------- 4. Deals ----------

export async function queryDealsFromSnapshot(
  assets: Fetcher,
  opts: { category?: string; deal_type?: string; min_discount?: number; limit?: number; city: CityPublic }
) {
  if (!cachedDeals) cachedDeals = await fetchSnapJson<SnapDeals>(assets, 'deals.json');
  const minDisc = Math.max(0, Number(opts.min_discount || 0));
  const dtype = opts.deal_type || 'all';
  const limit = Math.max(1, Math.min(60, opts.limit || 36));

  let allowedCats: Set<string> | null = null;
  if (opts.category && opts.category !== 'all') {
    const grp = GROUP_TO_CATS[opts.category];
    allowedCats = new Set(grp || [opts.category]);
  }

  const filtered = cachedDeals.items.filter((p) => {
    if (allowedCats && !allowedCats.has(p.c)) return false;
    if (dtype === 'history_drop') return p.dpct >= Math.max(2, minDisc);
    if (dtype === 'store_spread') return p.spct >= Math.max(4, minDisc);
    if (dtype === 'value_leader') return p.os >= 55;
    if (minDisc > 0) return p.dpct >= minDisc || p.spct >= minDisc;
    return p.dpct >= 2 || p.spct >= 4 || p.os >= 60;
  });

  if (dtype === 'history_drop') filtered.sort((a, b) => b.dpct - a.dpct || b.dr - a.dr);
  else if (dtype === 'store_spread') filtered.sort((a, b) => b.spct - a.spct || b.sr - a.sr);
  else if (dtype === 'value_leader') filtered.sort((a, b) => b.vi - a.vi || b.os - a.os);
  else {
    filtered.sort((a, b) => {
      const ra = a.dpct >= 2 ? 3 : a.spct >= 4 ? 2 : 1;
      const rb = b.dpct >= 2 ? 3 : b.spct >= 4 ? 2 : 1;
      return rb - ra || Math.max(b.dpct, b.spct) - Math.max(a.dpct, a.spct) || b.vi - a.vi;
    });
  }

  const deals = filtered.slice(0, limit).map((r) => {
    const it = unpackItem(r);
    const eff = computePerformancePerRub(it);
    const deliv = estimateSingleItemDelivery(it.category, it.specs, opts.city, it.store_id);
    if (r.dpct >= 2 && r.dr >= 200) {
      return {
        item: { ...it, delivery_est: deliv },
        deal_type: 'history_drop',
        deal_badge: `−${Math.round(r.dpct)}% к истории`,
        savings_rub: r.dr,
        savings_pct: r.dpct,
        compare_price: it.price + r.dr,
        efficiency: eff,
      };
    }
    if (r.spct >= 4 && r.sr >= 250) {
      return {
        item: { ...it, delivery_est: deliv },
        deal_type: 'store_spread',
        deal_badge: `−${Math.round(r.spct)}% дешевле конкурентов`,
        savings_rub: r.sr,
        savings_pct: r.spct,
        compare_price: it.price + r.sr,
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
    category_counts: cachedDeals.cat_counts[dtype] || cachedDeals.cat_counts.all || {},
    category_tree: CATEGORY_TREE,
    summary: cachedDeals.summary,
  };
}

// ---------- 5. Full Product Profile ----------

export async function getFullProductProfileFromSnapshot(assets: Fetcher, itemId: string, city: CityPublic) {
  const idCat = await getSnapIdCat(assets);
  const cat = idCat[itemId];
  if (!cat) return null;

  const [shard, meta] = await Promise.all([getSnapCategory(assets, cat), getSnapMeta(assets)]);
  const found = shard.find((p) => p.id === itemId);
  if (!found) return null;

  const storeTrustMap = new Map(meta.stores.map((s) => [s.id, s]));
  const item = unpackItem(found);
  // K26: Do not synthesize fake price history in static snapshot fallback mode
  const history: PriceHistoryPoint[] = [];

  const enrichedOffers = item.offers.map((o) => {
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

  const lo = Math.round(item.price * 0.72);
  const hi = Math.round(item.price * 1.25);
  const altPacked = shard
    .filter((p) => p.id !== itemId && p.tr === 0 && p.bp >= lo && p.bp <= hi)
    .sort((a, b) => b.vi - a.vi || b.os - a.os)
    .slice(0, 4);

  const alternatives = altPacked.map((a) => {
    const ai = unpackItem(a);
    return { ...ai, efficiency: computePerformancePerRub(ai), price_diff: ai.price - item.price };
  });

  const { specs: richSpecs, spec_sheet } = buildStructuredSpecs(item, item.offers[0]?.raw_title || '');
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
    history_available: false,
    buy_timing: computeBuyTimingVerdict(enrichedItem, history),
    red_flags: analyzeItemRedFlags(enrichedItem),
    alternatives,
  };
}

// ---------- 6. Interactive Store Map ----------

export async function buildStoreMapFromSnapshot(
  assets: Fetcher,
  opts: { city_query: string; item_id?: string; part_ids?: Record<string, string | null>; selected_offers?: Record<string, string> }
) {
  const city = resolveCity(opts.city_query || 'kamensk');
  const meta = await getSnapMeta(assets);
  const allLocs = meta.store_locations || [];
  const locsByStoreInCity = new Map<string, StoreLocation[]>();
  const primaryLocByStore = new Map<string, StoreLocation>();

  for (const l of allLocs) {
    if (!primaryLocByStore.has(l.store_id)) primaryLocByStore.set(l.store_id, l);
    if (l.city_id === city.id) {
      const arr = locsByStoreInCity.get(l.store_id) ?? [];
      arr.push(l);
      locsByStoreInCity.set(l.store_id, arr);
    }
  }

  const trustMap = new Map(meta.stores.map((s) => [s.id, s]));

  const spreadPoint = (index: number, total: number): [number, number] => {
    if (total <= 1) return [city.lat, city.lon];
    const angle = (index / total) * Math.PI * 2;
    return [
      Math.round((city.lat + Math.sin(angle) * 0.0028) * 10000) / 10000,
      Math.round((city.lon + Math.cos(angle) * 0.0045) * 10000) / 10000,
    ];
  };

  if (opts.item_id) {
    const profile = await getFullProductProfileFromSnapshot(assets, opts.item_id, city);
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

  const partIds = opts.part_ids || {};
  const ids = Object.values(partIds).filter((v): v is string => Boolean(v));
  if (!ids.length) return { ok: false, error: 'Нет товаров для отображения на карте' };

  const loaded = await loadItemsByIdsFromSnapshot(assets, ids);
  const byId = new Map(loaded.map((it) => [it.id, it]));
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

// ---------- 7. Marketplace Link Auditor & Bundle Check ----------

export async function auditExternalListingFromSnapshot(
  assets: Fetcher,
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
    const found = await loadItemsByIdsFromSnapshot(assets, [selectedId]);
    selectedItem = found[0] || null;
  }

  let res = await queryCatalogFromSnapshot(
    assets,
    { q: parsed.tokens.slice(0, 6).join(' ') || parsed.extractedQuery, limit: 20, sort: 'relevance' },
    city
  );
  if (!res.items.length && parsed.modelTokens.length) {
    res = await queryCatalogFromSnapshot(
      assets,
      { q: parsed.modelTokens.slice(0, 3).join(' '), limit: 20, sort: 'relevance' },
      city
    );
  }
  if (!res.items.length && parsed.tokens.length) {
    const longest = [...parsed.tokens].sort((a, b) => b.length - a.length)[0];
    res = await queryCatalogFromSnapshot(assets, { q: longest, limit: 20, sort: 'relevance' }, city);
  }

  const rankedFirst = selectedItem || [...res.items].sort((a, b) => scoreAuditCandidate(parsed, b) - scoreAuditCandidate(parsed, a))[0] || null;
  const profile = rankedFirst ? await getFullProductProfileFromSnapshot(assets, rankedFirst.id, city) : null;
  return buildAuditCandidatesResponse(parsed, res.items, {
    selectedItem,
    profile: profile as Awaited<ReturnType<typeof getFullProductProfileFromSnapshot>> & { alternatives?: any[]; red_flags?: any[]; buy_timing?: any },
    selectedItemId: selectedId || undefined,
  });
}

export async function checkDeviceBundleFromSnapshot(assets: Fetcher, itemIds: string[]) {
  const cleanIds = itemIds.filter(Boolean).slice(0, 8);
  if (!cleanIds.length) return { ok: false, error: 'Добавьте хотя бы 2 устройства для проверки связки' };
  const items = await loadItemsByIdsFromSnapshot(assets, cleanIds);
  return evaluateDeviceBundle(cleanIds, items);
}
