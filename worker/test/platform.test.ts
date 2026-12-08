import { describe, expect, it } from 'vitest';
import { buildComparisonMatrix, filterAndRankCatalog, parseSmartQuery } from '../src/search';
import { hasLocalFreePickup, optimizeCartPlans, resolveCity, resolveCityFromCf, searchCities, TOTAL_CITIES_COUNT } from '../src/delivery';
import { solvePcBuilds } from '../src/solver';
import { analyzeItemRedFlags, CATEGORY_TREE, computeBuyTimingVerdict } from '../src/v4Engine';
import { parseUserRequest, type ComponentItem, type PcCategory } from '../src/types';
import hwCatalog from '../../data/hardware_catalog.json';
import snap from '../../data/live_verified_snapshot.json';

function loadMockPcCatalog(): { pcByCategory: Record<PcCategory, ComponentItem[]>; byId: Map<string, ComponentItem>; allItems: ComponentItem[] } {
  const offersById = new Map<string, Array<{ store_id: string; store_name: string; price: number; in_stock: boolean; url: string; raw_title: string; image_url: string; verified_at: number }>>();
  for (const o of snap.offers) {
    const arr = offersById.get(o.hardware_id) ?? [];
    arr.push(o);
    offersById.set(o.hardware_id, arr);
  }
  const pcByCategory: Record<PcCategory, ComponentItem[]> = {
    cpu: [], gpu: [], mobo: [], ram: [], ssd: [], psu: [], cooler: [], case: [],
  };
  const byId = new Map<string, ComponentItem>();
  const allItems: ComponentItem[] = [];

  for (const c of hwCatalog.components) {
    const offers = (offersById.get(c.id) || []).filter((o) => o.in_stock).sort((a, b) => a.price - b.price);
    const best = offers[0] || null;
    const item: ComponentItem = {
      id: c.id,
      vertical: 'pc_parts',
      category: c.category as PcCategory,
      name: c.name,
      brand: c.brand,
      mpn: c.mpn,
      price: best ? best.price : 0,
      in_stock: Boolean(best),
      tier: c.tier,
      specs: Object.fromEntries(Object.entries(c.specs || {})),
      benchmarks: Object.fromEntries(Object.entries(c.benchmarks || {}).map(([k, v]) => [k, Number(v)])),
      description: '',
      url: best ? best.url : '',
      store: best ? best.store_name : '',
      store_id: best ? best.store_id : '',
      raw_title: best ? best.raw_title : c.name,
      image_url: best ? best.image_url : '',
      verified_at: best ? best.verified_at : 0,
      offers,
      is_trap: Boolean((c as { is_trap?: boolean }).is_trap),
    };
    byId.set(item.id, item);
    allItems.push(item);
    if (item.in_stock) pcByCategory[item.category as PcCategory].push(item);
  }
  return { pcByCategory, byId, allItems };
}

describe('KONFIG v3 Search, Super-Filter, Compare, Cart Optimizer & PC Solver', () => {
  it('parses Russian synonyms, model suffixes, and budget from natural queries', () => {
    const p1 = parseSmartQuery('ртх 5070 до 80к');
    expect(p1.max_price).toBe(80000);
    expect(p1.tokens.some((g) => g.includes('rtx'))).toBe(true);

    const p2 = parseSmartQuery('7500ф ам5');
    expect(p2.tokens.some((g) => g.includes('7500f'))).toBe(true);
    expect(p2.tokens.some((g) => g.includes('am5'))).toBe(true);

    const p3 = parseSmartQuery('монитор 27 144 ипс до 25000');
    expect(p3.inferred_category).toBe('monitor');
    expect(p3.max_price).toBe(25000);
    expect(p3.tokens.some((g) => g.includes('ips'))).toBe(true);
  });

  it('indexes all 1,134 Russian cities and resolves regional shipping', () => {
    expect(TOTAL_CITIES_COUNT).toBeGreaterThanOrEqual(1100);
    const ekb = resolveCity('Екатеринбург');
    expect(ekb.name).toBe('Екатеринбург');
    expect(ekb.delivery_estimate.estimated_cost_1_store).toBeGreaterThan(0);
    const hits = searchCities('каменск', 10);
    expect(hits.some((c) => c.id === 'kamensk')).toBe(true);
  });

  it('solves balanced 3-variant PC builds and optimizes 1-store vs multi-store cart', () => {
    const { pcByCategory, byId } = loadMockPcCatalog();
    const req = parseUserRequest({ budget: 160000, profile: 'gaming', resolution: '1440p', city: 'ekb' });
    const res = solvePcBuilds(pcByCategory, byId, req, null);
    expect(res.ok).toBe(true);
    const builds = res.builds as Record<string, { total_price: number; diagnostics: { errors: unknown[]; balance_index: number }; parts: Record<PcCategory, ComponentItem | null> }>;
    expect(builds.value.total_price).toBeLessThanOrEqual(160000);
    expect(builds.value.diagnostics.errors.length).toBe(0);
    expect(builds.value.diagnostics.balance_index).toBeGreaterThanOrEqual(80);

    const ekb = resolveCity('ekb');
    const items = Object.entries(builds.value.parts)
      .filter(([, p]) => p !== null)
      .map(([k, p]) => ({ key: k, part: p! }));
    const plans = optimizeCartPlans(items, ekb);
    expect(plans.length).toBeGreaterThanOrEqual(1);
    expect(plans[0].recommended).toBe(true);
  });

  it('filters catalog and builds side-by-side comparison matrix with diff & best-in-row markers', () => {
    const { allItems } = loadMockPcCatalog();
    const city = resolveCity('moscow');
    const filtered = filterAndRankCatalog(allItems, { category: 'gpu', min_vram: 16, sort: 'value_desc' }, city);
    expect(filtered.total).toBeGreaterThanOrEqual(2);
    for (const it of filtered.items) {
      expect(Number(it.specs.vram_gb)).toBeGreaterThanOrEqual(16);
    }

    const cmp = buildComparisonMatrix(filtered.items.slice(0, 3), city);
    expect(cmp.items.length).toBeGreaterThanOrEqual(2);
    const priceRow = cmp.rows.find((r) => r.key === '_price');
    expect(priceRow).toBeDefined();
    expect(priceRow!.best_indices.length).toBeGreaterThanOrEqual(1);
  });

  it('supports v4 multi-city pickup, Moscow courier, Cloudflare geo-city detection, red flags, and buy-timing verdicts', () => {
    // Moscow explicitly shows both 0₽ pickup AND real courier cost
    const msk = resolveCity('moscow');
    expect(msk.delivery_estimate.estimated_cost_1_store).toBe(0);
    expect(msk.delivery_estimate.courier_cost).toBeGreaterThan(0);
    expect(hasLocalFreePickup('kns', 'ekb')).toBe(true);
    expect(hasLocalFreePickup('kns', 'spb')).toBe(true);
    expect(hasLocalFreePickup('compday', 'ekb')).toBe(false);
    expect(hasLocalFreePickup('compday', 'moscow')).toBe(true);

    // Geo detection from Cloudflare request.cf.city
    expect(resolveCityFromCf('Yekaterinburg')?.id).toBe('ekb');
    expect(resolveCityFromCf('Saint Petersburg')?.id).toBe('spb');
    expect(resolveCityFromCf('Novosibirsk')?.id).toBe('novosibirsk');

    // New v4 categories & synonyms (smartphones, TVs, tablets, headsets)
    const pPhone = parseSmartQuery('айфон 16 про до 110к');
    expect(pPhone.inferred_category).toBe('smartphone');
    expect(pPhone.max_price).toBe(110000);
    expect(pPhone.tokens.some((g) => g.includes('iphone'))).toBe(true);

    const pTv = parseSmartQuery('телевизор 55 4к олед');
    expect(pTv.inferred_category).toBe('tv');
    expect(pTv.tokens.some((g) => g.includes('oled'))).toBe(true);

    expect(CATEGORY_TREE.length).toBeGreaterThanOrEqual(4);

    // Engineering red flags + buy-timing verdict
    const laptopFlagged: ComponentItem = {
      id: 'lap_test',
      vertical: 'laptop',
      category: 'laptop',
      name: 'Test Laptop 8GB',
      brand: 'Test',
      mpn: '',
      price: 55000,
      in_stock: true,
      tier: 3,
      specs: { ram_gb: 8, ssd_gb: 256, panel_type: 'TN' },
      benchmarks: { overall: 50 },
      description: '',
      url: 'https://example.com',
      store: 'CompDay',
      store_id: 'compday',
      raw_title: 'Test Laptop',
      image_url: '',
      verified_at: Date.now() / 1000,
      offers: [{ store_id: 'compday', store_name: 'CompDay', price: 55000, in_stock: true, url: 'https://example.com', raw_title: 'Test', image_url: '', verified_at: 0 }],
      is_trap: false,
      price_stats: {
        current_price: 55000,
        min_90d: 55000,
        max_90d: 65000,
        median_90d: 62000,
        prev_price: 62000,
        history_drop_pct: 11.3,
        history_drop_rub: 7000,
        store_spread_pct: 0,
        store_spread_rub: 0,
        points_count: 5,
        is_period_low: true,
      },
    };
    const flags = analyzeItemRedFlags(laptopFlagged);
    expect(flags.length).toBeGreaterThanOrEqual(2);

    const verdict = computeBuyTimingVerdict(laptopFlagged, []);
    expect(verdict.verdict).toBe('buy_now');
  });
});
