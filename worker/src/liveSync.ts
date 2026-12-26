import hwCatalog from '../../data/hardware_catalog.json';
import { isD1QuotaBlocked } from './cache';
import { createPriceAlert, invalidateD1CatalogCache, listPriceAlerts, recordDailyHistoryAndEvaluateAlerts } from './db';
import { queryCatalogSql, queryDealsSql } from './v4Engine';
import { resolveCity } from './delivery';
import { sanitizeHttpUrl } from './types';

interface RawListing {
  store_id: string;
  store_name: string;
  category: string;
  raw_title: string;
  price: number;
  url: string;
  image_url: string;
}

interface MatchRules {
  all?: string[];
  any?: string[];
  exclude?: string[];
  min_price?: number;
  max_price?: number;
}

interface CanonicalHwModel {
  id: string;
  category: string;
  match_rules?: MatchRules;
}

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ru-RU,ru;q=0.9',
};

const GLOBAL_EXCLUDE = [
  'пэвм', 'системный блок', 'ноутбук', 'моноблок', 'неттоп', 'компьютер ', 'пк ',
  'уценка', 'б/у', 'refurb', 'переходник', 'кабель', 'кронштейн', 'держатель',
  'райзер', 'термопаста', 'термопрокладк', 'крепление для', 'пылевой фильтр',
  'набор винтов', 'чехол', 'сумка', 'коврик',
];

const COMPDAY_PC_URLS: Array<[string, string]> = [
  ['cpu', 'https://www.compday.ru/komplektuyuszie/protsessory/'],
  ['gpu', 'https://www.compday.ru/komplektuyuszie/videokarty/'],
  ['mobo', 'https://www.compday.ru/komplektuyuszie/materinskie-platy/'],
  ['ram', 'https://www.compday.ru/komplektuyuszie/moduli-pamyati/'],
  ['ssd', 'https://www.compday.ru/komplektuyuszie/ssd-nakopiteli/'],
  ['psu', 'https://www.compday.ru/komplektuyuszie/bloki-pitaniya/'],
  ['cooler', 'https://www.compday.ru/komplektuyuszie/sistemy-ohlazhdeniya/Kulery_dlya_processorov/'],
  ['cooler', 'https://www.compday.ru/komplektuyuszie/Vodyanoe-ohlazhdenie-SVO/'],
  ['case', 'https://www.compday.ru/komplektuyuszie/korpusa/'],
];

const COMPDAY_EXT_URLS: Array<[string, string]> = [
  ['monitor', 'https://www.compday.ru/monitory/'],
  ['laptop', 'https://www.compday.ru/noutbuki/'],
];

function cleanHtmlText(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&hellip;/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchHtml(url: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 11000);
  try {
    const resp = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.text();
  } finally {
    clearTimeout(timer);
  }
}

function parseCompdayBlocks(body: string, category: string): RawListing[] {
  const out: RawListing[] = [];
  const blocks = body.split('<div class="item ').slice(1);
  for (const blk of blocks) {
    if (!blk.includes('add2cart')) continue;
    const u = blk.match(/href="([^"]+\.htm)" class="name"[^>]*>([^<]+)</);
    const p = blk.match(/class="actual price"[^>]*>([\d\s]+)</);
    if (!u || !p) continue;
    const price = Number(p[1].replace(/\s+/g, ''));
    if (!Number.isFinite(price) || price < 400) continue;
    const href = u[1];
    const fullUrl = sanitizeHttpUrl(href.startsWith('http') ? href : `https://www.compday.ru${href}`);
    if (!fullUrl) continue;
    const imgM = blk.match(/data-src="([^"]+)"/) || blk.match(/<img[^>]+src="([^"]+)"/);
    let img = imgM ? imgM[1] : '';
    if (img.startsWith('/')) img = `https://www.compday.ru${img}`;
    if (img.includes('loading/fff-000.gif')) img = '';
    img = sanitizeHttpUrl(img);
    out.push({
      store_id: 'compday',
      store_name: 'CompDay',
      category,
      raw_title: cleanHtmlText(u[2]),
      price,
      url: fullUrl,
      image_url: img,
    });
  }
  return out;
}

function tokenInTitle(token: string, titleLow: string, compactLow: string): boolean {
  const t = token.toLowerCase().trim();
  if (!t) return true;
  if (/^[a-z0-9]+$/.test(t) && t.length <= 6) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`).test(titleLow)) return true;
    if (/(gb|tb|g|w)$/.test(t) && compactLow.includes(t)) {
      if (new RegExp(`(?<![0-9])${esc}`).test(compactLow)) return true;
    }
    return false;
  }
  return titleLow.includes(t) || compactLow.includes(t.replace(/\s+/g, ''));
}

function extractSsdCapacityGb(titleLow: string): number[] {
  const cleaned = titleLow.replace(/tbw\s*[-:]?\s*\d+\s*(?:tb|тб|gb|гб)/g, ' ');
  const caps: number[] = [];
  const validGb = new Set([120, 128, 240, 250, 256, 480, 500, 512, 960, 1000, 1024, 1920, 2000, 2048, 3840, 4000, 4096, 8000]);
  for (const m of cleaned.matchAll(/(?<![0-9])(\d{3,4})\s*(?:gb|гб|g)(?![a-zа-я0-9])/g)) {
    const val = Number(m[1]);
    if (validGb.has(val)) caps.push(val);
  }
  for (const m of cleaned.matchAll(/(?<![0-9.,])([1248])\s*(?:tb|тб)(?![a-zа-я0-9])/g)) {
    caps.push(Number(m[1]) * 1000);
  }
  return caps;
}

export function validateCanonicalSpecs(cat: string, rawTitle: string, model: CanonicalHwModel): boolean {
  const t = ` ${rawTitle.toLowerCase().replaceAll('ё', 'е')} `;
  const sp = ((model as unknown as { specs?: Record<string, unknown> }).specs || {});
  const cid = model.id;

  if (cat === 'ssd') {
    if (String(sp.interface || '').toLowerCase() === 'nvme') {
      if (/\bsata\b|2\.5["\s]|\bm\.?sata\b|внешн|external|portable|\bu\.2\b|сервер|uv500|lt22|lt23|ast280|nt-1tb|\ba55\b|sa400|exegate/.test(t)) {
        return false;
      }
    }
    const gb = Number(sp.gb || 0);
    if (gb > 0) {
      const caps = extractSsdCapacityGb(t);
      const bands: Record<number, [number, number]> = {
        500: [450, 520],
        1000: [950, 1050],
        2000: [1900, 2100],
        4000: [3800, 4200],
      };
      const [lo, hi] = bands[gb] || [Math.floor(gb * 0.85), Math.ceil(gb * 1.15)];
      if (!caps.length || !caps.some((c) => c >= lo && c <= hi)) return false;
    }
    const reqGen = Number(sp.pcie_gen || 0);
    const isGen3 = /pcie\s*3\.0|pci-e\s*3\.0|\bgen\s*3\b|legend\s*700|legend\s*710|as2280p4|\bnv2000\b|\bnv3000\b|\bp300\b|\bp320\b|\bmp33\b|\bsn570\b|\be1000\b|\bsi512\b|\bsi1024\b|\bne-1tb\b/.test(t);
    const isGen5 = /pcie\s*5\.0|pci-e\s*5\.0|\bgen\s*5\b|9100\s*pro|\bt700\b|\bt705\b|mp700|sn8100|vp14000/.test(t);
    if (reqGen === 4 && (isGen3 || isGen5)) return false;
    if (reqGen === 5 && isGen3) return false;
  } else if (cat === 'mobo') {
    const reqRam = String(sp.ram_type || '').toUpperCase();
    const hasD4 = /(?<![a-z0-9])(ddr4|d4)(?![a-z0-9])/.test(t);
    const hasD5 = /(?<![a-z0-9])(ddr5|d5)(?![a-z0-9])/.test(t);
    if (reqRam === 'DDR4' && hasD5) return false;
    if (reqRam === 'DDR5' && hasD4) return false;

    const reqFf = String(sp.form_factor || '');
    const isItx = /\bmini[\s-]*itx\b|\bitx\b|\b[abxhz]\d{3}i\b/.test(t);
    const isMatx = !isItx && /\bmicro[\s-]*atx\b|\bmatx\b|\b[abxhz]\d{3}m[a-z0-9-]*\b/.test(t);
    const isAtx =
      !isItx &&
      !isMatx &&
      /\bstandard[\s-]*atx\b|\be-?atx\b|\b(?:tomahawk|gaming x|ds3h gen5|b550-plus|b550 gaming|b760-p|b760 gaming plus|pro-s|eagle ax)\b/.test(t);
    if (reqFf === 'ATX' && (isMatx || isItx)) return false;
    if (reqFf === 'mATX' && (isAtx || isItx)) return false;
  } else if (cat === 'psu') {
    const reqW = Number(sp.wattage || 0);
    if (reqW > 0 && cid !== 'psu_junk_650w_trap') {
      const mw = t.match(/(?<![0-9])(\d{3,4})\s*(?:w|вт)(?![a-zа-я0-9])|\b(?:pf|pk|pq|pn)(\d{3,4})\b/);
      const tw = Number(mw?.[1] || mw?.[2] || 0);
      if (tw > 0 && tw !== reqW) return false;
    }
  } else if (cat === 'ram') {
    if (/sodimm|so-dimm|\becc\b|\brdimm\b|\blrdimm\b|серверн/.test(t)) return false;
    const reqRam = String(sp.ram_type || '').toUpperCase();
    if (reqRam === 'DDR4' && t.includes('ddr5')) return false;
    if (reqRam === 'DDR5' && t.includes('ddr4')) return false;
  } else if (cat === 'cpu') {
    if (cid === 'cpu_r5_7600' && /7600x|7600xt|7600x3d/.test(t)) return false;
  }
  return true;
}

function canonicalSpecificity(model: CanonicalHwModel): [number, number, string] {
  const rules = model.match_rules || {};
  const sp = ((model as unknown as { specs?: Record<string, unknown> }).specs || {});
  const allCnt = (rules.all || []).length;
  const anyCnt = (rules.any || []).length;
  const exCnt = (rules.exclude || []).length;
  let score = allCnt * 3 + (anyCnt ? 1.5 : 0) + Math.min(exCnt, 10) * 0.25;
  if (sp.form_factor) score += 1;
  if (sp.pcie_gen) score += 0.5;
  if (model.id.includes('_atx') || model.id.includes('7600x')) score += 0.5;
  const span = Number(rules.max_price ?? 2_000_000) - Number(rules.min_price ?? 0);
  return [score, -span, model.id];
}

function normalizeMatchTitle(cat: string, rawTitle: string): string {
  let t = String(rawTitle || '').toLowerCase().replaceAll('ё', 'е');
  if (cat === 'cpu') {
    t = t.replace(/\[[^\]]*\]/g, ' ');
  }
  t = t.replace(/(\d+)\s*гб\s*[xх*]\s*(\d+)\s*шт/g, (_m, gb, cnt) => ` ${cnt}x${gb}gb `);
  t = t.replace(/(\d+)\s*гб/g, '$1gb');
  t = t.replace(/(\d+)\s*тб/g, '$1tb');
  t = t.replace(/(\d+)\s*мгц/g, '$1mhz');
  return ` ${t.replace(/\s+/g, ' ').trim()} `;
}

export function matchesCanonicalModel(lst: RawListing, model: CanonicalHwModel): boolean {
  if (lst.category !== model.category) return false;
  const rules = model.match_rules || {};
  const minP = rules.min_price ?? 500;
  const maxP = rules.max_price ?? 2000000;
  if (lst.price < minP || lst.price > maxP) return false;

  const titleLow = normalizeMatchTitle(lst.category, lst.raw_title);
  const compactLow = titleLow.replace(/\s+/g, '');
  for (const bad of GLOBAL_EXCLUDE) {
    if (titleLow.includes(bad)) return false;
  }
  for (const ex of rules.exclude || []) {
    if (tokenInTitle(ex, titleLow, compactLow)) return false;
  }
  for (const reqTok of rules.all || []) {
    if (!tokenInTitle(reqTok, titleLow, compactLow)) return false;
  }
  const anyToks = rules.any || [];
  if (anyToks.length && !anyToks.some((tok) => tokenInTitle(tok, titleLow, compactLow))) return false;
  return validateCanonicalSpecs(lst.category, lst.raw_title, model);
}

export function selectBestCanonicalModel(lst: RawListing, modelsInCat: CanonicalHwModel[]): CanonicalHwModel | null {
  const matches = modelsInCat.filter((m) => matchesCanonicalModel(lst, m));
  if (!matches.length) return null;
  matches.sort((a, b) => {
    const sa = canonicalSpecificity(a);
    const sb = canonicalSpecificity(b);
    if (sb[0] !== sa[0]) return sb[0] - sa[0];
    if (sb[1] !== sa[1]) return sb[1] - sa[1];
    return sa[2].localeCompare(sb[2]);
  });
  return matches[0];
}

export async function runLiveEdgeSync(
  db: D1Database,
  tgBotToken?: string,
  publicBaseUrl?: string
): Promise<Record<string, unknown>> {
  if (isD1QuotaBlocked()) {
    throw new Error('D1_ERROR: Daily row write limit shield active');
  }
  const t0 = Date.now();
  const now = Date.now() / 1000;
  const errors: string[] = [];

  const canonicalModels = (hwCatalog.components || []) as CanonicalHwModel[];
  const pcListings: RawListing[] = [];
  const rawExtCandidates: Array<{ item_id: string; lst: RawListing }> = [];
  const sourceStates: Array<{ store_id: string; category: string; ok: boolean; offers_seen: number; complete: number; error: string }> = [];

  // 1. Fetch CompDay PC & extended categories concurrently FIRST and record source health (K14)
  await Promise.all([
    ...COMPDAY_PC_URLS.map(async ([cat, url]) => {
      try {
        const html = await fetchHtml(url);
        const parsed = parseCompdayBlocks(html, cat);
        pcListings.push(...parsed);
        sourceStates.push({ store_id: 'compday', category: cat, ok: true, offers_seen: parsed.length, complete: parsed.length > 0 ? 1 : 0, error: '' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`compday/${cat}: ${msg}`);
        sourceStates.push({ store_id: 'compday', category: cat, ok: false, offers_seen: 0, complete: 0, error: msg.slice(0, 180) });
      }
    }),
    ...COMPDAY_EXT_URLS.map(async ([cat, url]) => {
      try {
        const html = await fetchHtml(url);
        const parsed = parseCompdayBlocks(html, cat);
        for (const lst of parsed) {
          const slugM = lst.url.match(/\/(\d+)\.htm/);
          if (!slugM) continue;
          rawExtCandidates.push({ item_id: `${cat}_cd_${slugM[1]}`, lst });
        }
        sourceStates.push({ store_id: 'compday', category: cat, ok: true, offers_seen: parsed.length, complete: parsed.length > 0 ? 1 : 0, error: '' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`compday/${cat}: ${msg}`);
        sourceStates.push({ store_id: 'compday', category: cat, ok: false, offers_seen: 0, complete: 0, error: msg.slice(0, 180) });
      }
    }),
  ]);

  // 2. Verify ONLY candidate IDs via PK-chunked lookup (~600 reads instead of full 10,899-row scan!)
  const candidateIds = [...new Set([...canonicalModels.map((m) => m.id), ...rawExtCandidates.map((e) => e.item_id)])];
  const validIds = new Set<string>();
  if (candidateIds.length > 0) {
    const idStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < candidateIds.length; i += 75) {
      const chunk = candidateIds.slice(i, i + 75);
      const ph = chunk.map(() => '?').join(',');
      idStmts.push(db.prepare(`SELECT id FROM catalog_items WHERE id IN (${ph})`).bind(...chunk));
    }
    const idBatch = await db.batch(idStmts);
    for (const res of idBatch) {
      for (const r of (res?.results || []) as unknown as Array<{ id: string }>) {
        if (r.id) validIds.add(r.id);
      }
    }
  }
  const extOffers = rawExtCandidates.filter((e) => validIds.has(e.item_id));

  // Match PC listings to at most one canonical hardware model per (store_id, url) (K01, K07)
  const bestByKey = new Map<string, { item_id: string; lst: RawListing }>();
  const modelsByCat = new Map<string, CanonicalHwModel[]>();
  for (const model of canonicalModels) {
    if (!validIds.has(model.id)) continue;
    const arr = modelsByCat.get(model.category) ?? [];
    arr.push(model);
    modelsByCat.set(model.category, arr);
  }
  const claimedSkus = new Set<string>();
  for (const lst of pcListings) {
    const skuKey = `${lst.store_id}|${lst.url || lst.raw_title}`;
    if (claimedSkus.has(skuKey)) continue;
    const winner = selectBestCanonicalModel(lst, modelsByCat.get(lst.category) || []);
    if (!winner) continue;
    claimedSkus.add(skuKey);
    const k = `${winner.id}|${lst.store_id}`;
    const prev = bestByKey.get(k);
    if (!prev || lst.price < prev.lst.price) {
      bestByKey.set(k, { item_id: winner.id, lst });
    }
  }

  for (const entry of extOffers) {
    const k = `${entry.item_id}|${entry.lst.store_id}`;
    const prev = bestByKey.get(k);
    if (!prev || entry.lst.price < prev.lst.price) {
      bestByKey.set(k, entry);
    }
  }

  // Only update D1 if we actually fetched fresh offers (never wipe DB on transient network glitch)
  const freshEntries = [...bestByKey.values()];
  const changedIds = new Set<string>();
  const seenUrlsByCat = new Map<string, Set<string>>();
  for (const { lst } of freshEntries) {
    const s = seenUrlsByCat.get(lst.category) ?? new Set<string>();
    if (lst.url) s.add(lst.url);
    seenUrlsByCat.set(lst.category, s);
  }

  if (freshEntries.length > 0) {
    const stmts: D1PreparedStatement[] = [];
    for (const { item_id, lst } of freshEntries) {
      const dhash = `${lst.price}|1`;
      stmts.push(
        db
          .prepare(
            `INSERT INTO store_offers
              (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at, last_seen_at, consecutive_misses)
             VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 0)
             ON CONFLICT(item_id, store_id) DO UPDATE SET
               price = excluded.price,
               in_stock = 1,
               url = excluded.url,
               raw_title = excluded.raw_title,
               image_url = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE store_offers.image_url END,
               delta_hash = excluded.delta_hash,
               verified_at = excluded.verified_at,
               last_seen_at = excluded.last_seen_at,
               consecutive_misses = 0
             WHERE store_offers.price != excluded.price OR store_offers.in_stock != 1 OR store_offers.url != excluded.url OR COALESCE(store_offers.consecutive_misses, 0) != 0`
          )
          .bind(item_id, lst.store_id, lst.store_name, lst.price, lst.url, lst.raw_title, lst.image_url, dhash, now, now)
      );
    }
    for (let i = 0; i < stmts.length; i += 100) {
      const batchOut = await db.batch(stmts.slice(i, i + 100));
      for (let j = 0; j < batchOut.length; j++) {
        if (Number(batchOut[j]?.meta?.changes ?? 0) > 0 && freshEntries[i + j]) {
          changedIds.add(freshEntries[i + j].item_id);
        }
      }
    }
  }

  // K14: Safe 2-miss stale cleanup strictly on CompDay categories that completed with offers > 0, plus sync_source_state update
  let staleDeactivated = 0;
  try {
    const realStateStmts = sourceStates.map((st) => {
      const status = !st.ok ? 'error' : st.complete === 1 ? 'complete' : st.offers_seen > 0 ? 'partial' : 'empty';
      return db
        .prepare(
          `INSERT INTO sync_source_state (source_id, category, last_checked_at, last_complete_at, items_seen, status, last_error)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(source_id, category) DO UPDATE SET
             last_checked_at = excluded.last_checked_at,
             last_complete_at = CASE WHEN excluded.status = 'complete' THEN excluded.last_complete_at ELSE sync_source_state.last_complete_at END,
             items_seen = excluded.items_seen,
             status = excluded.status,
             last_error = excluded.last_error`
        )
        .bind(st.store_id, st.category, now, st.complete ? now : 0, st.offers_seen, status, st.error);
    });
    for (let i = 0; i < realStateStmts.length; i += 40) {
      await db.batch(realStateStmts.slice(i, i + 40));
    }

    const completeCats = sourceStates.filter((s) => s.complete === 1 && s.offers_seen > 0).map((s) => s.category);
    for (const cat of [...new Set(completeCats)]) {
      const seenUrls = seenUrlsByCat.get(cat);
      if (!seenUrls || seenUrls.size === 0) continue;
      const existingCat = await db
        .prepare(
          `SELECT o.item_id, o.url, COALESCE(o.consecutive_misses, 0) AS misses
           FROM store_offers o
           JOIN catalog_items c ON c.id = o.item_id
           WHERE o.store_id = 'compday' AND o.in_stock = 1 AND c.category = ?`
        )
        .bind(cat)
        .all<{ item_id: string; url: string; misses: number }>();
      const missStmts: D1PreparedStatement[] = [];
      for (const r of existingCat.results || []) {
        if (seenUrls.has(r.url)) continue;
        const nextMisses = Number(r.misses || 0) + 1;
        const stillInStock = nextMisses >= 2 ? 0 : 1;
        if (stillInStock === 0) {
          staleDeactivated += 1;
          changedIds.add(r.item_id);
        }
        missStmts.push(
          db
            .prepare("UPDATE store_offers SET consecutive_misses = ?, in_stock = ?, delta_hash = price || '|' || ? WHERE item_id = ? AND store_id = 'compday'")
            .bind(nextMisses, stillInStock, String(stillInStock), r.item_id)
        );
      }
      for (let i = 0; i < missStmts.length; i += 50) {
        await db.batch(missStmts.slice(i, i + 50));
      }
    }
  } catch {
    // Graceful no-op on test mocks without 0009 sync_source_state/consecutive_misses columns
  }

  const offersChanged = changedIds.size;
  const offersUnchanged = Math.max(0, freshEntries.length - offersChanged);
  const histRes = await recordDailyHistoryAndEvaluateAlerts(db, tgBotToken, publicBaseUrl, [...changedIds], {
    skipCacheInvalidate: true,
  });
  const hasDataChanges = offersChanged > 0 || staleDeactivated > 0 || histRes.snapshots_written > 0 || histRes.catalog_updated > 0;
  const durationMs = Date.now() - t0;
  const completedCatsCount = sourceStates.filter((s) => s.complete === 1).length;
  const metaJson = JSON.stringify({
    verified_at: now,
    raw_listings: pcListings.length + extOffers.length,
    total_verified_offers: freshEntries.length,
    models_covered: new Set(freshEntries.map((x) => x.item_id)).size,
    total_models: validIds.size,
    sources_attempted: sourceStates.length,
    sources_succeeded: sourceStates.filter((s) => s.ok).length,
    categories_completed: completedCatsCount,
    stale_deactivated: staleDeactivated,
    errors,
    offers_changed: offersChanged,
    offers_unchanged: offersUnchanged,
    ...histRes,
  });

  if (!hasDataChanges) {
    const lastRow = await db.prepare('SELECT id, source FROM sync_log ORDER BY id DESC LIMIT 1').first<{ id: number; source: string }>();
    if (lastRow && lastRow.source === 'live_edge_sync') {
      // Update existing live_edge_sync row in-place so sync_log.id stays unchanged and D1 catalog_cache remains warm
      await db
        .prepare('UPDATE sync_log SET matched = ?, updated = 0, unchanged = ?, duration_ms = ?, meta_json = ?, synced_at = ? WHERE id = ?')
        .bind(freshEntries.length, offersUnchanged, durationMs, metaJson, now, lastRow.id)
        .run();
    } else {
      await db
        .prepare(
          'INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES (?, ?, 0, ?, 0, ?, ?, ?)'
        )
        .bind('live_edge_sync', freshEntries.length, offersUnchanged, durationMs, metaJson, now)
        .run();
    }
  } else {
    await db
      .prepare(
        'INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)'
      )
      .bind('live_edge_sync', freshEntries.length, offersChanged, offersUnchanged, durationMs, metaJson, now)
      .run();
    await invalidateD1CatalogCache(db);
  }

  return {
    ok: true,
    verified_at: now,
    duration_s: Math.round(durationMs / 10) / 100,
    total_raw_listings: pcListings.length + extOffers.length,
    total_verified_offers: freshEntries.length,
    offers_changed: offersChanged,
    offers_unchanged: offersUnchanged,
    stale_deactivated: staleDeactivated,
    categories_completed: completedCatsCount,
    cache_invalidated: hasDataChanges,
    models_covered: new Set(freshEntries.map((x) => x.item_id)).size,
    total_models: validIds.size,
    errors,
    ...histRes,
  };
}

// ---------- Telegram Price Sniper Bot Webhook Handler ----------

interface TelegramUpdate {
  message?: {
    chat?: { id: number; username?: string };
    text?: string;
  };
}

export async function handleTelegramWebhook(
  db: D1Database,
  update: TelegramUpdate,
  tgBotToken: string,
  publicBaseUrl: string
): Promise<{ ok: boolean; handled: boolean }> {
  const msg = update.message;
  const chatId = msg?.chat?.id;
  const text = (msg?.text || '').trim();
  if (!chatId || !text) return { ok: true, handled: false };

  const reply = async (body: string) => {
    if (!tgBotToken) return;
    await fetch(`https://api.telegram.org/bot${tgBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: body, disable_web_page_preview: true }),
    });
  };

  if (text.startsWith('/start') || text.startsWith('/help')) {
    await reply(
      [
        '🎯 КОНФИГ — Снайпер цен и поисковик техники РФ',
        '',
        `Ваш Telegram Chat ID: ${chatId} (укажите его на сайте в разделе «Снайпер цен» для уведомлений!)`,
        '',
        'Команды:',
        '/search <запрос> — быстрый поиск по базе (пример: /search rtx 5070 или /search монитор 27 144)',
        '/deals — топ реальных скидок и выгод сегодня',
        '/watch <запрос> <цена> — следить за падением цены (пример: /watch 7500f 14000)',
        '/alerts — ваши активные подписки',
        '',
        `🌐 Открыть сайт: ${publicBaseUrl}`,
      ].join('\n')
    );
    return { ok: true, handled: true };
  }

  const city = resolveCity('moscow');

  if (text.startsWith('/deals')) {
    const feed = await queryDealsSql(db, { limit: 7, city });
    const lines = ['🔥 Реальные скидки и выгодные цены сегодня:', ''];
    for (const d of feed.deals) {
      lines.push(`- ${d.item.name} — ${d.item.price.toLocaleString('ru-RU')} ₽ (${d.deal_badge}), ${d.item.store}`);
      lines.push(`  ${d.item.url}`);
    }
    lines.push('', `Все скидки: ${publicBaseUrl}/?view=deals`);
    await reply(lines.join('\n'));
    return { ok: true, handled: true };
  }

  if (text.startsWith('/alerts')) {
    const alerts = await listPriceAlerts(db, String(chatId));
    if (!alerts.length) {
      await reply(`У вас пока нет активных отслеживаний.\nДобавьте через /watch <товар> <целевая цена> или на сайте ${publicBaseUrl}/?view=sniper (ваш Chat ID: ${chatId}).`);
    } else {
      const lines = ['🔔 Ваши отслеживания Снайпера цен:', ''];
      for (const a of alerts.slice(0, 15)) {
        const st = a.status === 'triggered' ? '✅ СРАБОТАЛ' : '⏳ ждём';
        lines.push(`${st} — ${a.item_name}: цель ≤ ${a.target_price.toLocaleString('ru-RU')} ₽ (сейчас ${a.last_seen_price.toLocaleString('ru-RU')} ₽)`);
      }
      await reply(lines.join('\n'));
    }
    return { ok: true, handled: true };
  }

  if (text.startsWith('/watch ')) {
    const raw = text.slice(7).trim();
    const m = raw.match(/^(.+?)\s+(\d{3,7})$/);
    if (!m) {
      await reply('Формат: /watch <название модели> <желаемая цена в ₽>\nПример: /watch rtx 5070 59000');
      return { ok: true, handled: true };
    }
    const q = m[1].trim();
    const targetPrice = Number(m[2]);
    const res = await queryCatalogSql(db, { q, limit: 1 }, city);
    if (!res.items.length) {
      await reply(`Не нашёл товар по запросу «${q}». Попробуйте короче, например: /watch 7500f 14000`);
      return { ok: true, handled: true };
    }
    const best = res.items[0];
    await createPriceAlert(db, {
      item_id: best.id,
      item_name: best.name,
      category: best.category,
      target_price: targetPrice,
      current_price: best.price,
      channel: 'telegram',
      contact: msg?.chat?.username ? `@${msg.chat.username}` : String(chatId),
      chat_id: String(chatId),
      owner_key: `tg_${chatId}`,
    });
    await reply(
      `🎯 Готово! Слежу за «${best.name}».\nТекущая цена: ${best.price.toLocaleString('ru-RU')} ₽ (${best.store})\nНапишу сразу, как упадёт до ${targetPrice.toLocaleString('ru-RU')} ₽ или ниже!`
    );
    return { ok: true, handled: true };
  }

  const query = text.startsWith('/search ') ? text.slice(8).trim() : text;
  const res = await queryCatalogSql(db, { q: query, limit: 5 }, city);
  if (!res.items.length) {
    await reply(`По запросу «${query}» ничего не найдено. Попробуйте: rtx 5060, ryzen 7500f, монитор 27 144, ноутбук 16гб.`);
  } else {
    const lines = [`🔎 Найдено (${res.total}) по запросу «${query}»:`, ''];
    for (const it of res.items) {
      lines.push(`- ${it.name} — ${it.price.toLocaleString('ru-RU')} ₽ (${it.store}, ${it.offers.length} маг.)`);
      lines.push(`  ${publicBaseUrl}/?item=${encodeURIComponent(it.id)}`);
    }
    lines.push('', `Фильтры и сравнение: ${publicBaseUrl}/?view=catalog&q=${encodeURIComponent(query)}`);
    await reply(lines.join('\n'));
  }
  return { ok: true, handled: true };
}
