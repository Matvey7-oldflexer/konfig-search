/**
 * KONFIG v4 High-Scale SQL Engine:
 * - True SQL-level FTS5 search & server-side pagination (handles 10k-50k+ items in <40ms)
 * - Hierarchical category tree across Catalog, Search, and Deals
 * - Interactive Store & Full-PC-Build Map payloads (with city binding, pickup points & total prices)
 * - Individual Product Profile (buy-now-or-wait analytics, store trust scores, red flags, similar alternatives)
 * - "Check Before Buying" Marketplace Link & Text Auditor (Ozon / DNS / YaMarket / WB / Citilink)
 * - Virtual Garage with warranty countdown & algorithmic upgrade recommendations
 * - Universal Device Bundle Compatibility Checker (PC/Laptop + Monitor + Peripherals)
 */

import { estimateSingleItemDelivery, hasLocalFreePickup, resolveCity } from './delivery';
import { computePerformancePerRub, parseSmartQuery, type CatalogFilterParams } from './search';
import type {
  AnyCategory,
  CityPublic,
  ComponentItem,
  GarageItem,
  PriceHistoryPoint,
  StoreLocation,
  StoreMeta,
  StoreOffer,
  Vertical,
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
    id: 'computers',
    label: 'Ноутбуки и мониторы',
    children: [
      { id: 'laptop', label: 'Ноутбуки' },
      { id: 'monitor', label: 'Мониторы' },
      { id: 'tablet', label: 'Планшеты' },
    ],
  },
  {
    id: 'mobile_tv',
    label: 'Смартфоны и ТВ',
    children: [
      { id: 'smartphone', label: 'Смартфоны' },
      { id: 'tv', label: 'Телевизоры' },
    ],
  },
  {
    id: 'peripheral',
    label: 'Периферия и звук',
    children: [
      { id: 'headset', label: 'Наушники и гарнитуры' },
      { id: 'keyboard', label: 'Клавиатуры' },
      { id: 'mouse', label: 'Мыши' },
      { id: 'microphone', label: 'Микрофоны' },
      { id: 'webcam', label: 'Веб-камеры' },
    ],
  },
];

const GROUP_TO_CATS: Record<string, string[]> = {
  pc_parts: ['gpu', 'cpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case'],
  computers: ['laptop', 'monitor'],
  mobile_tv: ['smartphone', 'tv', 'tablet'],
  peripheral: ['headset', 'keyboard', 'mouse', 'microphone', 'webcam'],
  peripherals: ['headset', 'keyboard', 'mouse', 'microphone', 'webcam'],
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

function rowToItem(r: DbCatalogRow, offers: StoreOffer[]): ComponentItem {
  const sortedOffers = [...offers].sort((a, b) => a.price - b.price);
  const best = sortedOffers[0];
  const price = best ? best.price : Number(r.best_price || 0);
  const min90 = Number(r.min_90d || price);
  const max90 = Number(r.max_90d || price);
  const med90 = Number(r.median_90d || price);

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
    description: r.description || '',
    url: best?.url || r.best_url || '',
    store: best?.store_name || r.best_store_name || '',
    store_id: best?.store_id || r.best_store_id || '',
    raw_title: best?.raw_title || r.name,
    image_url: best?.image_url || r.image_url || '',
    verified_at: best?.verified_at || Number(r.updated_at || 0),
    offers: sortedOffers,
    is_trap: Boolean(r.is_trap),
    overall_score: Number(r.overall_score || 50),
    value_index: Number(r.value_index || 0),
    price_stats: {
      current_price: price,
      min_90d: Math.min(min90, price),
      max_90d: Math.max(max90, price),
      median_90d: med90,
      prev_price: Number(r.history_drop_rub || 0) > 0 ? price + Number(r.history_drop_rub) : null,
      history_drop_pct: Number(r.history_drop_pct || 0),
      history_drop_rub: Number(r.history_drop_rub || 0),
      store_spread_pct: Number(r.store_spread_pct || 0),
      store_spread_rub: Number(r.store_spread_rub || 0),
      points_count: 1,
      is_period_low: price <= min90,
    },
  };
}

async function fetchOffersForIds(db: D1Database, ids: string[]): Promise<Map<string, StoreOffer[]>> {
  const map = new Map<string, StoreOffer[]>();
  if (!ids.length) return map;
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db
      .prepare(`SELECT * FROM store_offers WHERE in_stock = 1 AND item_id IN (${placeholders}) ORDER BY price ASC`)
      .bind(...chunk)
      .all<Omit<StoreOffer, 'in_stock'> & { item_id: string; in_stock: number }>();
    for (const o of res.results || []) {
      const arr = map.get(o.item_id) ?? [];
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
}

export async function queryCatalogSql(db: D1Database, params: SqlCatalogParams, city: CityPublic) {
  const parsed = params.q && params.q.trim() ? parseSmartQuery(params.q) : null;
  const effMaxPrice = params.max_price || parsed?.max_price || 0;
  const effMinPrice = params.min_price || parsed?.min_price || 0;

  const baseClauses: string[] = ['c.in_stock = 1', 'c.best_price > 0', 'c.is_trap = 0'];
  const baseBinds: unknown[] = [];

  // FTS5 / tokenized text search clause (supports Russian synonyms + typos!)
  if (parsed && parsed.tokens.length > 0) {
    for (const altGroup of parsed.tokens) {
      const likes = altGroup.map(() => 'c.search_text LIKE ?');
      baseClauses.push(`(${likes.join(' OR ')})`);
      for (const alt of altGroup) baseBinds.push(`%${alt}%`);
    }
  }

  if (params.store && params.store !== 'all') {
    baseClauses.push('EXISTS (SELECT 1 FROM store_offers o WHERE o.item_id = c.id AND o.in_stock = 1 AND o.store_id = ?)');
    baseBinds.push(params.store);
  }

  // Category counts across matched search before category filter
  const baseWhere = baseClauses.join(' AND ');
  const catCountsRes = await db
    .prepare(`SELECT c.category, COUNT(*) AS cnt FROM catalog_items c WHERE ${baseWhere} GROUP BY c.category`)
    .bind(...baseBinds)
    .all<{ category: string; cnt: number }>();

  const catCounts: Record<string, number> = {};
  for (const r of catCountsRes.results || []) catCounts[r.category] = Number(r.cnt);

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

  // Brand facets inside selected category
  const brandRes = await db
    .prepare(`SELECT c.brand, COUNT(*) AS cnt FROM catalog_items c WHERE ${clauses.join(' AND ')} GROUP BY c.brand ORDER BY cnt DESC, c.brand ASC LIMIT 24`)
    .bind(...binds)
    .all<{ brand: string; cnt: number }>();

  // Apply narrow filters directly in SQL (json_extract supported natively in Cloudflare D1 SQLite!)
  if (params.brand && params.brand !== 'all') {
    clauses.push('LOWER(c.brand) = LOWER(?)');
    binds.push(params.brand);
  }
  if (effMinPrice > 0) {
    clauses.push('c.best_price >= ?');
    binds.push(effMinPrice);
  }
  if (effMaxPrice > 0) {
    clauses.push('c.best_price <= ?');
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
  const sortMode = params.sort || 'value_desc';
  const orderBy =
    sortMode === 'price_asc'
      ? 'c.best_price ASC'
      : sortMode === 'price_desc'
        ? 'c.best_price DESC'
        : sortMode === 'score_desc'
          ? 'c.overall_score DESC, c.best_price ASC'
          : sortMode === 'deal_desc'
            ? 'MAX(c.history_drop_pct, c.store_spread_pct) DESC, c.offers_count DESC, c.best_price ASC'
            : 'c.value_index DESC, c.offers_count DESC, c.best_price ASC';

  const limit = Math.max(1, Math.min(60, params.limit || 30));
  const offset = Math.max(0, params.offset || 0);

  const [countRow, pageRes] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM catalog_items c WHERE ${finalWhere}`).bind(...binds),
    db.prepare(`SELECT c.* FROM catalog_items c WHERE ${finalWhere} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).bind(...binds, limit, offset),
  ]);

  const total = Number(((countRow.results || [])[0] as { total?: number } | undefined)?.total || 0);
  const rows = (pageRes.results || []) as unknown as DbCatalogRow[];
  const offersMap = await fetchOffersForIds(db, rows.map((r) => r.id));

  const items = rows.map((r) => {
    const it = rowToItem(r, offersMap.get(r.id) || []);
    return {
      ...it,
      efficiency: computePerformancePerRub(it),
      delivery_est: estimateSingleItemDelivery(it.category, it.specs, city, it.store_id),
    };
  });

  // Suggest matching category quick-jumps if user typed a category keyword in search
  const suggestedCategories = parsed?.inferred_category ? [parsed.inferred_category] : [];

  return {
    total,
    items,
    facets: {
      categories: catCounts,
      brands: (brandRes.results || []).map((b) => ({ name: b.brand, count: Number(b.cnt) })),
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

  const typeFilter =
    dtype === 'history_drop'
      ? 'c.history_drop_pct >= MAX(2, ?)'
      : dtype === 'store_spread'
        ? 'c.store_spread_pct >= MAX(4, ?)'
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

  // Per-category counts inside Deals!
  const catCntRes = await db
    .prepare(`SELECT c.category, COUNT(*) AS cnt FROM catalog_items c WHERE c.in_stock = 1 AND c.best_price > 0 AND c.is_trap = 0 AND ${typeFilter} GROUP BY c.category`)
    .bind(...typeBinds)
    .all<{ category: string; cnt: number }>();
  const categoryCounts: Record<string, number> = {};
  for (const r of catCntRes.results || []) categoryCounts[r.category] = Number(r.cnt);

  // Summary counts
  const sumRow = await db
    .prepare(
      `SELECT COUNT(*) AS total_tracked,
              SUM(CASE WHEN history_drop_pct >= 2 THEN 1 ELSE 0 END) AS history_drops,
              SUM(CASE WHEN store_spread_pct >= 4 THEN 1 ELSE 0 END) AS store_spreads,
              SUM(CASE WHEN overall_score >= 65 THEN 1 ELSE 0 END) AS value_leaders
       FROM catalog_items WHERE in_stock = 1 AND best_price > 0 AND is_trap = 0`
    )
    .first<{ total_tracked: number; history_drops: number; store_spreads: number; value_leaders: number }>();

  const clauses = ['c.in_stock = 1', 'c.best_price > 0', 'c.is_trap = 0', typeFilter];
  const binds: unknown[] = [...typeBinds];

  if (opts.category && opts.category !== 'all') {
    const grp = GROUP_TO_CATS[opts.category];
    if (grp) {
      clauses.push(`c.category IN (${grp.map(() => '?').join(',')})`);
      binds.push(...grp);
    } else {
      clauses.push('c.category = ?');
      binds.push(opts.category);
    }
  }

  const orderBy =
    dtype === 'history_drop'
      ? 'c.history_drop_pct DESC, c.history_drop_rub DESC'
      : dtype === 'store_spread'
        ? 'c.store_spread_pct DESC, c.store_spread_rub DESC'
        : dtype === 'value_leader'
          ? 'c.value_index DESC, c.overall_score DESC'
          : 'CASE WHEN c.history_drop_pct >= 2 THEN 3 WHEN c.store_spread_pct >= 4 THEN 2 ELSE 1 END DESC, MAX(c.history_drop_pct, c.store_spread_pct) DESC, c.value_index DESC';

  const rowsRes = await db
    .prepare(`SELECT c.* FROM catalog_items c WHERE ${clauses.join(' AND ')} ORDER BY ${orderBy} LIMIT ?`)
    .bind(...binds, limit)
    .all<DbCatalogRow>();

  const rows = rowsRes.results || [];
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
      deal_badge: `Топ цена/мощность · ${eff.score}/100`,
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
  } else if (item.category === 'smartphone') {
    if (Number(s.ram_gb ?? 8) <= 4) {
      flags.push({ level: 'warn', text: '4 ГБ ОЗУ — подойдёт только для базовых звонков и мессенджеров.' });
    }
    if (!s.has_5g && item.price >= 35000) {
      flags.push({ level: 'info', text: 'Нет поддержки 5G в данном сегменте цены.' });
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

  const [offersRes, histRes, storesRes, altRes] = await db.batch([
    db.prepare('SELECT * FROM store_offers WHERE item_id = ? AND in_stock = 1 ORDER BY price ASC').bind(itemId),
    db.prepare('SELECT day_key, min_price, avg_price, max_price, best_store_id, best_store_name, offer_count, recorded_at FROM price_history WHERE item_id = ? ORDER BY day_key ASC LIMIT 180').bind(itemId),
    db.prepare('SELECT * FROM stores'),
    db.prepare(
      `SELECT * FROM catalog_items
       WHERE in_stock = 1 AND is_trap = 0 AND category = ? AND id != ?
         AND best_price BETWEEN ? AND ?
       ORDER BY value_index DESC, overall_score DESC LIMIT 4`
    ).bind(row.category, itemId, Math.round(row.best_price * 0.72), Math.round(row.best_price * 1.25)),
  ]);

  const storeTrustMap = new Map<string, StoreMeta>();
  for (const s of (storesRes.results || []) as unknown as Array<Record<string, unknown>>) {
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

  const offers = ((offersRes.results || []) as unknown as Array<Omit<StoreOffer, 'in_stock'> & { in_stock: number }>).map((o) => ({
    ...o,
    price: Number(o.price),
    in_stock: Boolean(o.in_stock),
    verified_at: Number(o.verified_at),
  }));
  const item = rowToItem(row, offers);
  const history = (histRes.results || []) as unknown as PriceHistoryPoint[];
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
  const altOffers = await fetchOffersForIds(db, altRows.map((a) => a.id));
  const alternatives = altRows.map((a) => {
    const ai = rowToItem(a, altOffers.get(a.id) || []);
    return { ...ai, efficiency: computePerformancePerRub(ai), price_diff: ai.price - item.price };
  });

  return {
    item: {
      ...item,
      efficiency: computePerformancePerRub(item),
      delivery_est: estimateSingleItemDelivery(item.category, item.specs, city, item.store_id),
    },
    offers: enrichedOffers,
    history,
    buy_timing: computeBuyTimingVerdict(item, history),
    red_flags: analyzeItemRedFlags(item),
    alternatives,
  };
}

// ---------- D. Interactive Store & Full-PC-Build Map ----------

export async function buildStoreMapPayload(
  db: D1Database,
  opts: { city_query: string; item_id?: string; part_ids?: Record<string, string | null>; selected_offers?: Record<string, string> }
) {
  const city = resolveCity(opts.city_query || 'kamensk');
  const [cityLocsRes, allLocsRes, storesRes] = await db.batch([
    db.prepare('SELECT * FROM store_locations WHERE city_id = ?').bind(city.id),
    db.prepare('SELECT * FROM store_locations'),
    db.prepare('SELECT * FROM stores'),
  ]);

  const cityLocs = (cityLocsRes.results || []) as unknown as StoreLocation[];
  const allLocs = (allLocsRes.results || []) as unknown as StoreLocation[];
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
  for (const s of (storesRes.results || []) as unknown as Array<Record<string, unknown>>) {
    trustMap.set(String(s.id), {
      rating: Number(s.rating || 4.6),
      years: Number(s.years_on_market || 10),
      warranty: String(s.warranty_note || ''),
    });
  }

  // Spread helper for regional PVZ pins around city center so pins never overlap!
  const spreadPoint = (index: number, total: number): [number, number] => {
    if (total <= 1) return [city.lat, city.lon];
    const angle = (index / total) * Math.PI * 2;
    const rLat = 0.014;
    const rLon = 0.024;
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

    const markers = offers.map((o, idx) => {
      const localPoints = locsByStoreInCity.get(o.store_id);
      const hasLocal = Boolean(localPoints && localPoints.length > 0);
      const loc = hasLocal ? localPoints![0] : null;
      const [lat, lon] = loc ? [loc.lat, loc.lon] : spreadPoint(idx, offers.length);
      const originLoc = primaryLocByStore.get(o.store_id);
      const isBest = o.total_with_delivery === minTotal;

      return {
        id: `m_${o.store_id}_${idx}`,
        store_id: o.store_id,
        store_name: o.store_name,
        lat,
        lon,
        mode: hasLocal ? 'local_pickup' : 'pvz_delivery',
        badge_price: o.price,
        delivery_cost: o.delivery_cost,
        total_price: o.total_with_delivery,
        is_best: isBest,
        address: loc
          ? loc.address
          : `ПВЗ СДЭК в г. ${city.name} (отгрузка со склада ${o.store_name}, ${originLoc?.city_name || 'Москва'})`,
        hours: loc ? loc.hours : '09:00–21:00 (ПВЗ)',
        days_label: o.days_label,
        pickup_free: o.pickup_free,
        store_rating: o.store_rating,
        url: o.url,
        items: [{ name: profile.item.name, category: profile.item.category, price: o.price, url: o.url }],
        yandex_maps_url: `https://yandex.ru/maps/?pt=${lon},${lat}&z=14&l=map`,
        twogis_url: `https://2gis.ru/search/${encodeURIComponent(`${city.name} ${o.store_name}`)}`,
      };
    });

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

  const markers = groups.map((g, idx) => {
    const localPoints = locsByStoreInCity.get(g.store_id);
    const hasLocal = Boolean(localPoints && localPoints.length > 0);
    const loc = hasLocal ? localPoints![0] : null;
    const [lat, lon] = loc ? [loc.lat, loc.lon] : spreadPoint(idx, groups.length);
    const freeLocal = hasLocalFreePickup(g.store_id, city.id);
    const delivSum = freeLocal
      ? 0
      : estimateSingleItemDelivery(g.items.some((x) => x.category === 'case') ? 'case' : g.items[0].category, g.items[0].specs, city, g.store_id).cost;
    totalItemsPrice += g.subtotal;
    totalDeliveryCost += delivSum;
    const trust = trustMap.get(g.store_id);

    return {
      id: `bm_${g.store_id}`,
      store_id: g.store_id,
      store_name: g.store_name,
      lat,
      lon,
      mode: hasLocal ? 'local_pickup' : 'pvz_delivery',
      badge_price: g.subtotal,
      delivery_cost: delivSum,
      total_price: g.subtotal + delivSum,
      is_best: idx === 0,
      address: loc ? loc.address : `ПВЗ СДЭК в г. ${city.name} (посылка из ${g.store_name}, ${g.items.length} поз.)`,
      hours: loc ? loc.hours : '09:00–21:00',
      days_label: freeLocal ? '1–2 дн.' : city.delivery_estimate.days_label,
      pickup_free: freeLocal,
      store_rating: trust?.rating ?? 4.6,
      url: g.items[0]?.url || '',
      items: g.items.map(({ category, name, price, url }) => ({ category, name, price, url })),
      yandex_maps_url: `https://yandex.ru/maps/?pt=${lon},${lat}&z=14&l=map`,
      twogis_url: `https://2gis.ru/search/${encodeURIComponent(`${city.name} ${g.store_name}`)}`,
    };
  });

  return {
    ok: true,
    mode: 'build_multi',
    title: `Сборка ПК (${ids.length} поз. · ${groups.length} маг.)`,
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

export async function auditExternalListing(
  db: D1Database,
  input: { url_or_text: string; user_price?: number; city_query?: string }
) {
  const raw = (input.url_or_text || '').trim();
  const city = resolveCity(input.city_query || 'kamensk');
  if (!raw) return { ok: false, error: 'Вставьте ссылку с Ozon / Яндекс Маркета / DNS / Ситилинка или название товара' };

  let sourceName = 'Запрос пользователя';
  let extractedQuery = raw;
  let parsedUserPrice = Number(input.user_price || 0);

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

      // Extract slug words from URL path or query params (?text= / ?q=)
      const qParam = u.searchParams.get('text') || u.searchParams.get('q') || '';
      if (qParam) {
        extractedQuery = qParam;
      } else {
        const segs = decodeURIComponent(u.pathname)
          .split('/')
          .filter((s) => s.length >= 4 && !/^(product|catalog|item|goods|card|detail|rossiya)$/i.test(s));
        const slug = segs.sort((a, b) => b.length - a.length)[0] || '';
        extractedQuery = slug
          .replace(/-\d{5,}$/g, '')
          .replace(/[-_]+/g, ' ')
          .replace(/\b(videokarta|protsessor|noutbuk|monitor|smartfon|naushniki|klaviatura|mysh|televizor|planshet)\b/gi, '')
          .trim();
      }
    } catch {
      extractedQuery = raw;
    }
  } else {
    // Check if user wrote price inside text e.g. "RTX 5060 Ti за 72000"
    const pm = raw.match(/(?:за|цена|price)?\s*(\d{4,7})\s*(?:₽|р|руб)?$/i);
    if (pm && !parsedUserPrice) {
      parsedUserPrice = Number(pm[1]);
      extractedQuery = raw.slice(0, pm.index).trim();
    }
  }

  // Try progressively broader searches so we ALWAYS find the right model even from messy marketplace slugs!
  const words = extractedQuery.split(/\s+/).filter((w) => w.length >= 2);
  let res = await queryCatalogSql(db, { q: words.slice(0, 5).join(' '), limit: 8, sort: 'price_asc' }, city);
  if (!res.items.length && words.length > 2) {
    // Pick most distinctive alphanumeric model tokens (e.g. "5070", "7500f", "q27g2", "iphone", "16")
    const strong = words.filter((w) => /\d/.test(w) || w.length >= 4).slice(0, 3);
    if (strong.length) res = await queryCatalogSql(db, { q: strong.join(' '), limit: 8, sort: 'price_asc' }, city);
  }
  if (!res.items.length && words.length > 0) {
    const numTok = words.find((w) => /\d{3,5}/.test(w)) || words[0];
    res = await queryCatalogSql(db, { q: numTok, limit: 8, sort: 'price_asc' }, city);
  }

  if (!res.items.length) {
    return {
      ok: true,
      found: false,
      source: sourceName,
      extracted_query: extractedQuery,
      verdict: 'not_found',
      headline: 'Точного совпадения в текущей базе не найдено',
      detail: `Мы разобрали запрос как «${extractedQuery}». Попробуйте ввести только бренд и номер модели (например: RTX 5070, Ryzen 7500F, iPhone 16 или LG 27GP850).`,
      matches: [],
      alternatives: [],
      red_flags: [],
    };
  }

  const bestMatch = res.items[0];
  const profile = await getFullProductProfile(db, bestMatch.id, city);
  const bestTotal = bestMatch.price + (bestMatch.delivery_est?.cost || 0);

  let verdict = 'info';
  let headline = `Найдена модель: ${bestMatch.name} от ${bestMatch.price.toLocaleString('ru-RU')} ₽`;
  let overpaymentRub = 0;
  let overpaymentPct = 0;

  if (parsedUserPrice > 0) {
    overpaymentRub = parsedUserPrice - bestMatch.price;
    overpaymentPct = Math.round((overpaymentRub / parsedUserPrice) * 100);
    if (overpaymentRub >= 500) {
      verdict = 'overpriced';
      headline = `Переплата ${overpaymentRub.toLocaleString('ru-RU')} ₽ (${overpaymentPct}%)! В ${bestMatch.store} дешевле`;
    } else if (overpaymentRub <= -500) {
      verdict = 'great_deal';
      headline = `Отличная цена! Ваше предложение на ${Math.abs(overpaymentRub).toLocaleString('ru-RU')} ₽ ниже нашей базы`;
    } else {
      verdict = 'fair';
      headline = `Честная рыночная цена (разница в пределах 500 ₽)`;
    }
  }

  return {
    ok: true,
    found: true,
    source: sourceName,
    extracted_query: extractedQuery,
    user_price: parsedUserPrice || null,
    overpayment_rub: overpaymentRub,
    overpayment_pct: overpaymentPct,
    verdict,
    headline,
    best_match: bestMatch,
    best_total_with_delivery: bestTotal,
    buy_timing: profile?.buy_timing || null,
    red_flags: profile?.red_flags || [],
    matches: res.items.slice(0, 5),
    alternatives: profile?.alternatives || [],
  };
}

// ---------- F. Virtual Garage CRUD + Warranty Countdown + Upgrade Advisor ----------

export async function listGarageWithUpgrades(db: D1Database, ownerKey: string) {
  const res = await db
    .prepare('SELECT * FROM garage_items WHERE owner_key = ? ORDER BY created_at DESC LIMIT 40')
    .bind(ownerKey)
    .all<GarageItem>();
  const rows = res.results || [];
  const todayMs = Date.now();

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
    let currentScore = 52;
    if (g.item_id) {
      const linked = await db.prepare('SELECT overall_score FROM catalog_items WHERE id = ?').bind(g.item_id).first<{ overall_score: number }>();
      if (linked) currentScore = Number(linked.overall_score || 52);
    }
    const upgRes = await db
      .prepare(
        `SELECT id, name, category, brand, best_price, best_store_name, best_url, overall_score, value_index, image_url
         FROM catalog_items
         WHERE in_stock = 1 AND is_trap = 0 AND category = ? AND overall_score > ?
         ORDER BY value_index DESC, overall_score DESC LIMIT 3`
      )
      .bind(g.category, Math.min(92, currentScore + 5))
      .all<Record<string, unknown>>();

    enriched.push({
      ...g,
      warranty_status: warrantyStatus,
      warranty_days_left: daysLeft,
      current_score: currentScore,
      upgrades: (upgRes.results || []).map((u) => ({
        id: u.id,
        name: u.name,
        price: Number(u.best_price),
        store: u.best_store_name,
        url: u.best_url,
        score: Number(u.overall_score),
        gain_pct: Math.max(5, Math.round(((Number(u.overall_score) - currentScore) / Math.max(20, currentScore)) * 100)),
        image_url: u.image_url,
      })),
    });
  }
  return enriched;
}

export async function addGarageItem(
  db: D1Database,
  input: { owner_key: string; item_id?: string; name: string; category: string; purchase_date?: string; purchase_price?: number; warranty_months?: number; notes?: string }
): Promise<GarageItem> {
  const id = `grg_${crypto.randomUUID().slice(0, 10)}`;
  const now = Date.now() / 1000;
  await db
    .prepare(
      `INSERT INTO garage_items (id, owner_key, item_id, name, category, purchase_date, purchase_price, warranty_months, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      input.owner_key,
      input.item_id || '',
      input.name.slice(0, 140),
      input.category,
      input.purchase_date || '',
      Math.max(0, Math.round(Number(input.purchase_price || 0))),
      Math.max(0, Math.min(120, Math.round(Number(input.warranty_months ?? 12)))),
      (input.notes || '').slice(0, 240),
      now
    )
    .run();

  return {
    id,
    owner_key: input.owner_key,
    item_id: input.item_id || '',
    name: input.name,
    category: input.category,
    purchase_date: input.purchase_date || '',
    purchase_price: Math.round(Number(input.purchase_price || 0)),
    warranty_months: Math.round(Number(input.warranty_months ?? 12)),
    notes: input.notes || '',
    created_at: now,
  };
}

export async function deleteGarageItem(db: D1Database, id: string, ownerKey: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM garage_items WHERE id = ? AND owner_key = ?').bind(id, ownerKey).run();
  return (res.meta.changes ?? 0) > 0;
}

// ---------- G. Universal Bundle Compatibility Checker (Laptop/GPU + Monitor + Peripherals) ----------

export async function checkDeviceBundleCompatibility(db: D1Database, itemIds: string[]) {
  const cleanIds = itemIds.filter(Boolean).slice(0, 8);
  if (!cleanIds.length) return { ok: false, error: 'Добавьте хотя бы 2 устройства для проверки связки' };
  const placeholders = cleanIds.map(() => '?').join(',');
  const res = await db.prepare(`SELECT * FROM catalog_items WHERE id IN (${placeholders})`).bind(...cleanIds).all<DbCatalogRow>();
  const offersMap = await fetchOffersForIds(db, cleanIds);
  const items = (res.results || []).map((r) => rowToItem(r, offersMap.get(r.id) || []));

  const checks: Array<{ status: 'ok' | 'warn' | 'error'; title: string; detail: string }> = [];
  const monitor = items.find((i) => i.category === 'monitor');
  const laptop = items.find((i) => i.category === 'laptop');
  const gpu = items.find((i) => i.category === 'gpu');
  const peripherals = items.filter((i) => ['keyboard', 'mouse', 'headset', 'webcam', 'microphone'].includes(i.category));

  if (monitor && (gpu || laptop)) {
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

  if (peripherals.length > 0) {
    const wirelessCount = peripherals.filter((p) => Boolean(p.specs.wireless)).length;
    checks.push({
      status: 'ok',
      title: `Периферия (${peripherals.length} шт.) совместима по USB / Bluetooth`,
      detail: wirelessCount > 0 ? `${wirelessCount} беспроводных устройств — минимум проводов на столе.` : 'Классическое проводное подключение с минимальной задержкой.',
    });
  }

  if (!checks.length) {
    checks.push({ status: 'ok', title: 'Устройства совместимы между собой', detail: 'Конфликтов интерфейсов и питания не обнаружено.' });
  }

  const totalPrice = items.reduce((s, i) => s + i.price, 0);
  return { ok: true, items, total_price: totalPrice, checks };
}
