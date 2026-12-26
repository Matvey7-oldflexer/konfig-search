import { parseStoreFilterSet, type AnyCategory, type CityPublic, type ComponentItem } from './types';
import { estimateSingleItemDelivery } from './delivery';
import { getItemAnalytics } from './methodology';

// Russian <-> English hardware synonyms, transliterations & common shorthand fixes
const SYNONYM_MAP: Record<string, string[]> = {
  'ртх': ['rtx'],
  'рткс': ['rtx'],
  'гтх': ['gtx'],
  'рх': ['rx'],
  'радеон': ['radeon', 'rx'],
  'нвидиа': ['nvidia', 'rtx', 'geforce'],
  'рязань': ['ryzen'],
  'райзен': ['ryzen'],
  'интел': ['intel'],
  'ай3': ['i3'],
  'ай5': ['i5'],
  'ай7': ['i7'],
  'ай9': ['i9'],
  'ультра': ['ultra'],
  'ссд': ['ssd'],
  'озу': ['ram', 'ddr'],
  'оперативка': ['ram', 'ddr'],
  'материнка': ['mobo'],
  'плата': ['mobo'],
  'видюха': ['gpu'],
  'видеокарта': ['gpu'],
  'проц': ['cpu'],
  'процессор': ['cpu'],
  'бп': ['psu'],
  'кулер': ['cooler'],
  'водянка': ['aio', 'сжо', 'cooler'],
  'сжо': ['aio', 'cooler'],
  'корпус': ['case'],
  'ноут': ['laptop'],
  'ноутбук': ['laptop'],
  'ноутбуки': ['laptop'],
  'моник': ['monitor'],
  'монитор': ['monitor'],
  'мониторы': ['monitor'],
  'ам5': ['am5'],
  'ам4': ['am4'],
  'ддр5': ['ddr5'],
  'ддр4': ['ddr4'],
  'ипс': ['ips'],
  'олед': ['oled'],
  '2к': ['2560x1440', 'qhd', '2k'],
  '4к': ['3840x2160', '4k'],
  'фулхд': ['1920x1080', 'full hd'],
  'вайфай': ['wifi', 'wi-fi'],
  'бт': ['bluetooth'],
  'хдд': ['hdd'],
  'жесткий': ['hdd'],
  'винт': ['hdd'],
  'видяха': ['gpu'],
  'мать': ['mobo'],
  'материнская': ['mobo'],
  'оперативная': ['ram', 'ddr'],
  'память': ['ram', 'ddr'],
  'накопитель': ['ssd'],
  'нвме': ['nvme', 'ssd'],
  'охлаждение': ['cooler'],
  'лептоп': ['laptop'],
  'лэптоп': ['laptop'],
  'про': ['pro'],
  'макс': ['max'],
  'мини': ['mini'],
};

const RU_TO_EN_KEY: Record<string, string> = {
  й: 'q', ц: 'w', у: 'e', к: 'r', е: 't', н: 'y', г: 'u', ш: 'i', щ: 'o', з: 'p',
  ф: 'a', ы: 's', в: 'd', а: 'f', п: 'g', р: 'h', о: 'j', л: 'k', д: 'l',
  я: 'z', ч: 'x', с: 'c', м: 'v', и: 'b', т: 'n', ь: 'm',
};

const RU_LETTER_TO_LATIN: Record<string, string> = {
  ф: 'f', к: 'k', х: 'x', т: 't', с: 's', г: 'g', в: 'v', р: 'r', а: 'a', е: 'e', о: 'o', м: 'm', н: 'n', и: 'i',
};

function normText(s: string): string {
  return (s || '').toLowerCase().replaceAll('ё', 'е').trim();
}

function fixKeyboardLayout(tok: string): string {
  let out = '';
  for (const ch of tok) out += RU_TO_EN_KEY[ch] ?? ch;
  return out;
}

function fixModelSuffix(tok: string): string {
  // Turns "7500ф" -> "7500f", "14600кф" -> "14600kf", "5060ти" -> "5060ti"
  if (/^\d{3,5}[а-я]+$/.test(tok)) {
    return tok
      .replace(/ти$/, 'ti')
      .replace(/х3д$/, 'x3d')
      .replace(/кф$/, 'kf')
      .replace(/[а-я]/g, (c) => RU_LETTER_TO_LATIN[c] ?? c);
  }
  return tok;
}

export interface ParsedSearchQuery {
  raw: string;
  tokens: string[][];
  max_price: number | null;
  min_price: number | null;
  inferred_category: AnyCategory | null;
}

export function parseSmartQuery(rawQuery: string): ParsedSearchQuery {
  let clean = normText(rawQuery);
  let maxPrice: number | null = null;
  let minPrice: number | null = null;

  // Merge spaced compact units ("1 тб" -> "1тб", "16 гб" -> "16гб", "144 гц" -> "144гц") before price detection
  clean = clean.replace(/(\d+(?:[.,]\d+)?)\s+(гб|gb|тб|tb|гц|hz|вт|w|мгц|mhz|дюйм\w*)(?![а-яa-z0-9])/gi, '$1$2');

  // Parse explicit price constraints only, ignoring numbers tied to hardware units (e.g. "27 дюймов")
  const maxMatch = clean.match(
    /(?<![а-яa-z0-9])(?:бюджет\s+)?до\s*(\d+(?:[ \u00a0]\d{3})*(?:[.,]\d+)?)\s*(к|k|тыс\.?|р\.?|₽|руб\.?)?(?!(?:\s*(?:гб|gb|тб|tb|гц|hz|вт|w|мгц|mhz|дюйм|мм|см)))(?![а-яa-z0-9])/i
  );
  if (maxMatch) {
    let v = Number(maxMatch[1].replace(/[\s\u00a0]+/g, '').replace(',', '.'));
    const unit = (maxMatch[2] || '').toLowerCase();
    if (unit && /^(к|k|тыс)/.test(unit)) v *= 1000;
    else if (!unit && v >= 5 && v < 1000) v *= 1000;
    if (v >= 1000 && v <= 10_000_000 && (unit || v >= 1500)) {
      maxPrice = Math.round(v);
      clean = clean.replace(maxMatch[0], ' ');
    }
  }
  const minMatch = clean.match(
    /(?<![а-яa-z0-9])от\s*(\d+(?:[ \u00a0]\d{3})*(?:[.,]\d+)?)\s*(к|k|тыс\.?|р\.?|₽|руб\.?)?(?!(?:\s*(?:гб|gb|тб|tb|гц|hz|вт|w|мгц|mhz|дюйм|мм|см)))(?![а-яa-z0-9])/i
  );
  if (minMatch) {
    let v = Number(minMatch[1].replace(/[\s\u00a0]+/g, '').replace(',', '.'));
    const unit = (minMatch[2] || '').toLowerCase();
    if (unit && /^(к|k|тыс)/.test(unit)) v *= 1000;
    else if (!unit && v >= 5 && v < 1000) v *= 1000;
    if (v >= 1000 && v <= 10_000_000 && (unit || v >= 1500)) {
      minPrice = Math.round(v);
      clean = clean.replace(minMatch[0], ' ');
    }
  }

  let inferredCategory: AnyCategory | null = null;
  const rawTokens = clean
    .replace(/[^a-zа-я0-9.+\-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const expanded: string[][] = [];
  for (const tok of rawTokens) {
    if (['для', 'под', 'или', 'без', 'гб', 'гц', 'руб'].includes(tok)) continue;
    const alts = new Set<string>([tok]);
    const fixedModel = fixModelSuffix(tok);
    if (fixedModel !== tok) alts.add(fixedModel);
    const syns = SYNONYM_MAP[tok];
    if (syns) {
      for (const s of syns) alts.add(s);
      if (!inferredCategory) {
        for (const s of syns) {
          if (['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case', 'monitor', 'laptop'].includes(s)) {
            inferredCategory = s as AnyCategory;
          }
        }
      }
    }
    if (/^[а-я]{3,}$/.test(tok) && !syns) {
      const enLayout = fixKeyboardLayout(tok);
      if (/[a-z]{3,}/.test(enLayout)) alts.add(enLayout);
    }
    const gbMatch = tok.match(/^(\d{1,4})(гб|gb)$/);
    if (gbMatch) {
      alts.add(`${gbMatch[1]} гб`);
      alts.add(`${gbMatch[1]}gb`);
      alts.add(gbMatch[1]);
    }
    const tbMatch = tok.match(/^(\d+(?:[.,]\d+)?)(тб|tb)$/);
    if (tbMatch) {
      const numTb = Number(tbMatch[1].replace(',', '.'));
      alts.add(`${tbMatch[1]} тб`);
      alts.add(`${tbMatch[1]}tb`);
      if (Number.isInteger(numTb) && numTb >= 1) {
        alts.add(`${numTb * 1000}`);
        alts.add(`${numTb * 1024}`);
      }
    }
    const hzMatch = tok.match(/^(\d{2,3})(гц|hz)$/);
    if (hzMatch) {
      alts.add(`${hzMatch[1]} гц`);
      alts.add(`${hzMatch[1]}hz`);
      alts.add(hzMatch[1]);
    }
    const wMatch = tok.match(/^(\d{3,4})(вт|w)$/);
    if (wMatch) {
      alts.add(`${wMatch[1]} вт`);
      alts.add(`${wMatch[1]}w`);
      alts.add(wMatch[1]);
    }
    const inchMatch = tok.match(/^(\d{2})(?:дюйм\w*|")$/);
    if (inchMatch) {
      alts.add(inchMatch[1]);
    }
    expanded.push([...alts]);
  }

  return { raw: rawQuery, tokens: expanded, max_price: maxPrice, min_price: minPrice, inferred_category: inferredCategory };
}

export function computeSearchRelevance(
  item: { name: string; brand: string; mpn?: string; category: string; search_text?: string; value_index?: number },
  parsed: ParsedSearchQuery
): number {
  const nameLow = normText(item.name);
  const brandLow = normText(item.brand);
  const mpnLow = normText(item.mpn || '');
  const hay = `${nameLow} ${brandLow} ${mpnLow} ${item.category} ${normText(item.search_text || '')}`;
  const qRaw = normText(parsed.raw);
  let score = 0;

  if (mpnLow && mpnLow.length >= 4 && qRaw.includes(mpnLow)) score += 60;
  if (qRaw.length >= 3 && nameLow.includes(qRaw)) score += 40;

  for (const alts of parsed.tokens) {
    let bestPts = 0;
    for (const alt of alts) {
      if (alt.length < 2) continue;
      if (nameLow.includes(alt)) bestPts = Math.max(bestPts, /\d/.test(alt) ? 18 : 12);
      else if (brandLow === alt || brandLow.includes(alt)) bestPts = Math.max(bestPts, 10);
      else if (mpnLow.includes(alt)) bestPts = Math.max(bestPts, 15);
      else if (hay.includes(alt)) bestPts = Math.max(bestPts, 5);
    }
    score += bestPts;
  }

  if (parsed.inferred_category && item.category === parsed.inferred_category) score += 16;
  return score;
}

export function computePerformancePerRub(item: ComponentItem): {
  score: number;
  benefit: number;
  raw_score: number;
  metric_label: string;
  value_index: number;
} {
  const p = Math.max(1, item.price);
  const a = getItemAnalytics(item);
  const score = Math.round(a.score * 10) / 10;
  const benefit = Math.round(a.benefit * 10) / 10;
  const rawScore = Math.round(a.raw_score);

  let extra = '';
  if (item.category === 'cpu') extra = `, PassMark ${rawScore.toLocaleString('ru-RU')}`;
  else if (item.category === 'gpu') extra = `, G3D ${rawScore.toLocaleString('ru-RU')}`;
  else if (item.category === 'ssd') extra = `, ${Math.round((p / Math.max(250, Number(item.specs?.gb ?? 1000))) * 1000).toLocaleString('ru-RU')} ₽/ТБ`;
  else if (item.category === 'ram') extra = `, ${Math.round(p / Math.max(8, Number(item.specs?.gb ?? 16))).toLocaleString('ru-RU')} ₽/ГБ`;
  else if (item.category === 'monitor') extra = `, ${Math.round(p / Math.max(60, Number(item.specs?.refresh_hz ?? 60))).toLocaleString('ru-RU')} ₽/Гц`;

  return {
    score,
    benefit,
    raw_score: rawScore,
    metric_label: `Балл ${Math.round(score)}/100, Выгода ${Math.round(benefit)}/100${extra}`,
    value_index: benefit,
  };
}

export interface CatalogFilterParams {
  q?: string;
  vertical?: string;
  category?: string;
  brand?: string;
  store?: string;
  min_price?: number;
  max_price?: number;
  sort?: string;
  limit?: number;
  offset?: number;
  // Normalized category-specific Super-Filters (E-Katalog style)
  panel?: string;       // IPS | VA | OLED | TN
  res_tier?: string;    // Full HD | 2K QHD | UltraWide 2K | 4K | Full HD+ | 2.5K+
  min_hz?: number;      // 60 | 100 | 120 | 144 | 240
  diag?: string;        // <=24 | 27 | >=32 | <=14 | 15-16 | >=17
  has_usbc?: boolean;
  has_dp?: boolean;
  has_dgpu?: boolean;
  min_ram?: number;
  min_ssd?: number;
  min_vram?: number;
  socket?: string;
  ram_type?: string;
  wireless?: string;    // any | yes | no
  only_deals?: boolean;
}

export function filterAndRankCatalog(
  allItems: ComponentItem[],
  params: CatalogFilterParams,
  city: CityPublic
): {
  total: number;
  items: Array<ComponentItem & { efficiency: ReturnType<typeof computePerformancePerRub>; delivery_est: { cost: number; days_label: string; pickup_free: boolean } }>;
  facets: {
    categories: Record<string, number>;
    brands: Array<{ name: string; count: number }>;
    min_price: number;
    max_price: number;
    panels: string[];
    res_tiers: string[];
    sockets: string[];
  };
  parsed_query: ParsedSearchQuery | null;
} {
  const parsed = params.q && params.q.trim() ? parseSmartQuery(params.q) : null;
  const effMaxPrice = params.max_price || parsed?.max_price || 0;
  const effMinPrice = params.min_price || parsed?.min_price || 0;

  // Base in-stock pool
  let pool = allItems.filter((it) => it.in_stock && it.price > 0 && !it.is_trap);

  // Scope offers, price, and store metadata strictly to selected store filter (K04)
  const storeSet = params.store && params.store !== 'all' ? parseStoreFilterSet(params.store) : null;
  if (storeSet && storeSet.size > 0) {
    pool = pool
      .map((it) => {
        const scopedOffers = it.offers
          .filter((o) => o.in_stock && storeSet.has(o.store_id.toLowerCase()))
          .sort((a, b) => a.price - b.price);
        if (!scopedOffers.length) return null;
        const best = scopedOffers[0];
        return {
          ...it,
          price: best.price,
          store: best.store_name,
          store_id: best.store_id,
          url: best.url || it.url,
          raw_title: best.raw_title || it.raw_title,
          offers: scopedOffers,
        };
      })
      .filter((x): x is ComponentItem => Boolean(x));
  }

  // Compute global category counts BEFORE category filter (after query if any)
  const scoredMatches: Array<{ item: ComponentItem; relevance: number }> = [];
  for (const it of pool) {
    let relevance = 1;
    if (parsed && parsed.tokens.length > 0) {
      const hay = `${it.name} ${it.brand} ${it.mpn} ${it.category} ${it.vertical} ${it.raw_title} ${it.description} ${it.search_text || ''}`
        .toLowerCase()
        .replaceAll('ё', 'е');
      let matchedGroups = 0;
      for (const alts of parsed.tokens) {
        if (alts.some((alt) => hay.includes(alt))) matchedGroups += 1;
      }
      if (matchedGroups < parsed.tokens.length) continue;
      relevance = computeSearchRelevance(it, parsed);
    }
    scoredMatches.push({ item: it, relevance });
  }

  const catCounts: Record<string, number> = {};
  for (const { item } of scoredMatches) {
    catCounts[item.category] = (catCounts[item.category] || 0) + 1;
  }

  // Apply category / vertical filter
  let filtered = scoredMatches.filter(({ item }) => {
    if (params.category && params.category !== 'all') {
      if (params.category === 'pc_parts') {
        if (item.vertical !== 'pc_parts') return false;
      } else if (params.category === 'monitors_laptops' || params.category === 'computers') {
        if (item.category !== 'monitor' && item.category !== 'laptop') return false;
      } else if (item.category !== params.category) {
        return false;
      }
    }
    if (params.vertical && params.vertical !== 'all' && item.vertical !== params.vertical) return false;
    return true;
  });

  // Collect facets within selected category (before narrow spec filters)
  const brandMap = new Map<string, number>();
  const panelSet = new Set<string>();
  const resSet = new Set<string>();
  const sockSet = new Set<string>();
  let minP = Infinity;
  let maxP = 0;
  for (const { item } of filtered) {
    brandMap.set(item.brand, (brandMap.get(item.brand) || 0) + 1);
    if (item.price < minP) minP = item.price;
    if (item.price > maxP) maxP = item.price;
    if (typeof item.specs.panel_type === 'string') panelSet.add(item.specs.panel_type);
    if (typeof item.specs.res_tier === 'string') resSet.add(item.specs.res_tier);
    if (typeof item.specs.socket === 'string') sockSet.add(item.specs.socket);
  }

  // Apply normalized Super-Filters
  filtered = filtered.filter(({ item }) => {
    const s = item.specs;
    if (params.brand && params.brand !== 'all' && item.brand.toLowerCase() !== params.brand.toLowerCase()) return false;
    if (effMinPrice > 0 && item.price < effMinPrice) return false;
    if (effMaxPrice > 0 && item.price > effMaxPrice) return false;
    if (params.panel && params.panel !== 'all' && String(s.panel_type || '').toUpperCase() !== params.panel.toUpperCase()) return false;
    if (params.res_tier && params.res_tier !== 'all' && String(s.res_tier || '') !== params.res_tier) return false;
    if (params.min_hz && params.min_hz > 0 && Number(s.refresh_hz ?? 0) < params.min_hz) return false;
    if (params.diag && params.diag !== 'all') {
      const d = Number(s.diagonal_in ?? 0);
      if (params.diag === 'le24' && (d <= 0 || d > 24.5)) return false;
      if (params.diag === '27' && (d < 26 || d > 28.5)) return false;
      if (params.diag === 'ge32' && d < 31) return false;
      if (params.diag === 'le14' && (d <= 0 || d > 14.6)) return false;
      if (params.diag === '15-16' && (d < 15 || d > 16.5)) return false;
      if (params.diag === 'ge17' && d < 17) return false;
    }
    if (params.has_usbc && !s.has_usbc) return false;
    if (params.has_dp && !s.has_dp) return false;
    if (params.has_dgpu && !s.has_dgpu) return false;
    if (params.min_ram && params.min_ram > 0 && Number(s.ram_gb ?? s.gb ?? 0) < params.min_ram) return false;
    if (params.min_ssd && params.min_ssd > 0 && Number(s.ssd_gb ?? s.gb ?? 0) < params.min_ssd) return false;
    if (params.min_vram && params.min_vram > 0 && Number(s.vram_gb ?? 0) < params.min_vram) return false;
    if (params.socket && params.socket !== 'all' && String(s.socket || '') !== params.socket) return false;
    if (params.ram_type && params.ram_type !== 'all' && String(s.ram_type || '').toUpperCase() !== params.ram_type.toUpperCase()) return false;
    if (params.wireless === 'yes' && !s.wireless) return false;
    if (params.wireless === 'no' && Boolean(s.wireless)) return false;
    if (params.only_deals) {
      const ps = item.price_stats;
      if (!ps || (ps.history_drop_pct < 3 && ps.store_spread_pct < 5)) return false;
    }
    return true;
  });

  // Sort
  const sortMode = params.sort || (parsed ? 'relevance' : 'value_desc');
  const enriched = filtered.map(({ item, relevance }) => ({
    ...item,
    _rel: relevance,
    efficiency: computePerformancePerRub(item),
    delivery_est: estimateSingleItemDelivery(item.category, item.specs, city),
  }));

  if (sortMode === 'price_asc') enriched.sort((a, b) => a.price - b.price);
  else if (sortMode === 'price_desc') enriched.sort((a, b) => b.price - a.price);
  else if (sortMode === 'score_desc') enriched.sort((a, b) => b.efficiency.score - a.efficiency.score || a.price - b.price);
  else if (sortMode === 'deal_desc') {
    enriched.sort((a, b) => {
      const da = Math.max(a.price_stats?.history_drop_pct || 0, a.price_stats?.store_spread_pct || 0);
      const db = Math.max(b.price_stats?.history_drop_pct || 0, b.price_stats?.store_spread_pct || 0);
      return db - da || a.price - b.price;
    });
  } else if (sortMode === 'relevance') {
    enriched.sort((a, b) => b._rel - a._rel || b.efficiency.value_index - a.efficiency.value_index || a.price - b.price);
  } else {
    // value_desc (price/performance leader)
    enriched.sort((a, b) => b.efficiency.value_index - a.efficiency.value_index || a.price - b.price);
  }

  const offset = Math.max(0, params.offset || 0);
  const limit = Math.max(1, Math.min(80, params.limit || 36));
  const page = enriched.slice(offset, offset + limit).map(({ _rel: _unused, ...rest }) => rest);

  const brands = [...brandMap.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ru'));

  return {
    total: enriched.length,
    items: page,
    facets: {
      categories: catCounts,
      brands,
      min_price: Number.isFinite(minP) ? minP : 0,
      max_price: maxP,
      panels: [...panelSet].sort(),
      res_tiers: [...resSet],
      sockets: [...sockSet].sort(),
    },
    parsed_query: parsed,
  };
}

// ---------- Side-by-Side Comparison Matrix ("Show Only Differences" + Best-in-Row Highlight) ----------

const SPEC_LABELS: Record<string, { label: string; unit?: string; higherBetter?: boolean }> = {
  diagonal_in: { label: 'Диагональ', unit: '"', higherBetter: true },
  panel_type: { label: 'Матрица' },
  resolution: { label: 'Разрешение' },
  res_tier: { label: 'Класс экрана' },
  refresh_hz: { label: 'Частота обновления', unit: ' Гц', higherBetter: true },
  response_ms: { label: 'Отклик', unit: ' мс', higherBetter: false },
  brightness_nits: { label: 'Яркость', unit: ' кд/м²', higherBetter: true },
  has_dp: { label: 'DisplayPort' },
  has_hdmi: { label: 'HDMI' },
  has_usbc: { label: 'USB Type-C' },
  has_sync: { label: 'FreeSync / G-Sync' },
  has_speakers: { label: 'Встроенные динамики' },
  curved: { label: 'Изогнутый экран' },
  cpu_model: { label: 'Процессор' },
  gpu_model: { label: 'Видеокарта' },
  ram_gb: { label: 'Оперативная память', unit: ' ГБ', higherBetter: true },
  ssd_gb: { label: 'Накопитель SSD', unit: ' ГБ', higherBetter: true },
  os: { label: 'Операционная система' },
  socket: { label: 'Сокет' },
  cores: { label: 'Ядер', higherBetter: true },
  threads: { label: 'Потоков', higherBetter: true },
  tdp: { label: 'Теплопакет TDP', unit: ' Вт', higherBetter: false },
  pl2_tdp: { label: 'Пиковый PL2', unit: ' Вт', higherBetter: false },
  pcie_gen: { label: 'Версия PCIe', unit: '.0', higherBetter: true },
  vram_gb: { label: 'Видеопамять VRAM', unit: ' ГБ', higherBetter: true },
  mem_bw_gbs: { label: 'Пропускная способность', unit: ' ГБ/с', higherBetter: true },
  has_cuda: { label: 'NVIDIA CUDA' },
  length_mm: { label: 'Длина', unit: ' мм', higherBetter: false },
  ram_type: { label: 'Тип памяти' },
  gb: { label: 'Объём', unit: ' ГБ', higherBetter: true },
  mhz: { label: 'Частота ОЗУ', unit: ' МГц', higherBetter: true },
  cl: { label: 'Тайминг CL', higherBetter: false },
  read_mbs: { label: 'Чтение', unit: ' МБ/с', higherBetter: true },
  tbw: { label: 'Ресурс записи', unit: ' TBW', higherBetter: true },
  wattage: { label: 'Мощность', unit: ' Вт', higherBetter: true },
  efficiency: { label: 'Сертификат КПД' },
  tier_label: { label: 'Класс надёжности' },
  has_12vhpwr: { label: 'Разъём ATX 3.1 / 12V-2x6' },
  tdp_rating: { label: 'Рассеиваемый TDP', unit: ' Вт', higherBetter: true },
  noise_dba: { label: 'Уровень шума', unit: ' дБА', higherBetter: false },
  vrm_tier: { label: 'Уровень VRM', higherBetter: true },
  has_wifi: { label: 'Встроенный Wi-Fi' },
  form_factor: { label: 'Форм-фактор' },
  max_gpu_length_mm: { label: 'Макс. длина GPU', unit: ' мм', higherBetter: true },
  switch_type: { label: 'Тип переключателей' },
  connection: { label: 'Подключение' },
  wireless: { label: 'Беспроводная' },
  backlight: { label: 'Подсветка' },
  dpi: { label: 'Разрешение сенсора', unit: ' DPI', higherBetter: true },
  has_mic: { label: 'Микрофон' },
  has_anc: { label: 'Активное шумоподавление' },
  impedance_ohm: { label: 'Импеданс', unit: ' Ом' },
  camera_mp: { label: 'Основная камера', unit: ' МП', higherBetter: true },
  has_5g: { label: 'Поддержка 5G' },
  has_nfc: { label: 'Модуль NFC' },
  smart_tv: { label: 'Smart TV' },
  has_lte: { label: 'Поддержка LTE / SIM' },
  fps: { label: 'Кадров в секунду', unit: ' FPS', higherBetter: true },
  mic_type: { label: 'Тип микрофона' },
  rpm: { label: 'Скорость шпинделя', unit: ' об/мин', higherBetter: true },
};

export interface ComparisonRow {
  key: string;
  label: string;
  values: string[];
  differs: boolean;
  best_indices: number[];
}

export function buildComparisonMatrix(items: ComponentItem[], city: CityPublic) {
  if (!items.length) return { items: [], rows: [] };
  const effs = items.map((it) => computePerformancePerRub(it));
  const delivs = items.map((it) => estimateSingleItemDelivery(it.category, it.specs, city));

  const rows: ComparisonRow[] = [];

  // 1. Price row
  const prices = items.map((it) => it.price);
  const minP = Math.min(...prices);
  rows.push({
    key: '_price',
    label: 'Лучшая цена в РФ',
    values: prices.map((p) => `${p.toLocaleString('ru-RU')} ₽`),
    differs: new Set(prices).size > 1,
    best_indices: prices.length > 1 ? prices.map((p, i) => (p === minP ? i : -1)).filter((i) => i >= 0) : [],
  });

  // 2. Delivery + Total row
  const totals = items.map((it, i) => it.price + delivs[i].cost);
  const minT = Math.min(...totals);
  rows.push({
    key: '_total_delivery',
    label: `С доставкой (${city.name})`,
    values: totals.map((t, i) => (delivs[i].pickup_free ? `${t.toLocaleString('ru-RU')} ₽ (самовывоз)` : `${t.toLocaleString('ru-RU')} ₽ (+${delivs[i].cost} ₽)`)),
    differs: new Set(totals).size > 1,
    best_indices: totals.length > 1 ? totals.map((t, i) => (t === minT ? i : -1)).filter((i) => i >= 0) : [],
  });

  // 3. Normalized Benefit (0-100) row
  const valIdxs = effs.map((e) => e.benefit);
  const maxVal = Math.max(...valIdxs);
  rows.push({
    key: '_value',
    label: 'Выгодность / Benefit (0–100)',
    values: effs.map((e) => `${Math.round(e.benefit)} / 100`),
    differs: new Set(effs.map((e) => Math.round(e.benefit))).size > 1,
    best_indices: valIdxs.length > 1 ? valIdxs.map((v, i) => (v === maxVal ? i : -1)).filter((i) => i >= 0) : [],
  });

  // 4. Overall index row
  const scs = effs.map((e) => e.score);
  const maxSc = Math.max(...scs);
  rows.push({
    key: '_score',
    label: 'Балл производительности (0–100)',
    values: effs.map((e, i) =>
      items[i].category === 'cpu' || items[i].category === 'gpu'
        ? `${Math.round(e.score)} / 100 (PassMark ${e.raw_score.toLocaleString('ru-RU')})`
        : `${Math.round(e.score)} / 100`
    ),
    differs: new Set(scs.map((s) => Math.round(s))).size > 1,
    best_indices: scs.length > 1 ? scs.map((s, i) => (s === maxSc ? i : -1)).filter((i) => i >= 0) : [],
  });

  // 5. Brand & Stores count
  rows.push({
    key: '_brand',
    label: 'Бренд',
    values: items.map((it) => it.brand),
    differs: new Set(items.map((it) => it.brand)).size > 1,
    best_indices: [],
  });

  // 6. All normalized specs union
  const allSpecKeys = new Set<string>();
  for (const it of items) {
    for (const k of Object.keys(it.specs || {})) {
      if (SPEC_LABELS[k]) allSpecKeys.add(k);
    }
  }

  for (const k of allSpecKeys) {
    const meta = SPEC_LABELS[k];
    const rawVals = items.map((it) => it.specs?.[k]);
    const formatted = rawVals.map((v) => {
      if (v === undefined || v === null || v === '') return '—';
      if (typeof v === 'boolean') return v ? 'Да' : 'Нет';
      if (Array.isArray(v)) return v.join(', ');
      return `${v}${meta.unit || ''}`;
    });
    const differs = new Set(formatted).size > 1;
    let bestIndices: number[] = [];
    if (differs && meta.higherBetter !== undefined) {
      const nums = rawVals.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
      const valid = nums.filter((n): n is number => n !== null);
      if (valid.length >= 2) {
        const target = meta.higherBetter ? Math.max(...valid) : Math.min(...valid);
        bestIndices = nums.map((n, i) => (n === target ? i : -1)).filter((i) => i >= 0);
      }
    } else if (differs && rawVals.every((v) => typeof v === 'boolean')) {
      bestIndices = rawVals.map((v, i) => (v === true ? i : -1)).filter((i) => i >= 0);
    }
    rows.push({ key: k, label: meta.label, values: formatted, differs, best_indices: bestIndices });
  }

  return {
    items: items.map((it, i) => ({ ...it, efficiency: effs[i], delivery_est: delivs[i] })),
    rows,
  };
}
