import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { clearD1QuotaBlock, isD1QuotaError, markD1QuotaBlocked, TtlCache } from '../src/cache';
import { recordDailyHistoryAndEvaluateAlerts, refreshMaterializedCatalogStats } from '../src/db';
import { sha256Hex } from '../src/adminAuth';
import { createRequestMetrics, instrumentD1 } from '../src/telemetry';
import { buildComparisonMatrix, filterAndRankCatalog, parseSmartQuery } from '../src/search';
import { hasLocalFreePickup, optimizeCartPlans, resolveCity, resolveCityFromCf, searchCities, TOTAL_CITIES_COUNT } from '../src/delivery';
import {
  auditExternalListingFromSnapshot,
  buildStoreMapFromSnapshot,
  getFullProductProfileFromSnapshot,
  loadHeatmapCpuGpuFromSnapshot,
  loadMetaFromSnapshot,
  loadMonitorsFromSnapshot,
  loadPcBuilderCatalogFromSnapshot,
  queryCatalogFromSnapshot,
  queryDealsFromSnapshot,
} from '../src/snapshotFallback';
import {
  auditPartialBuild,
  coolerSupportsSocket,
  evaluateConfiguratorBuild,
  hydrateConfiguratorPart,
  normalizeFormFactor,
  normalizeSocket,
  queryConfiguratorCandidates,
} from '../src/configurator';
import { solvePcBuilds } from '../src/solver';
import { isEligibleExtraBuilderItem } from '../src/builderCatalog';
import { auditBuild } from '../src/compatibility';
import { extractBuilderSpecFacets, matchesItemSpecFilters } from '../src/specFilters';
import {
  buildCpuGpuHeatmap,
  computeCatalogAnalytics,
  computeHeatmapCellZ,
  computeRawComponentScore,
  CORRIDOR_GAP_MAX,
  evaluateCpuGpuBalance,
  OPTIMAL_DIFF_EPS,
} from '../src/methodology';
import { analyzeItemRedFlags, buildStoreMapPayload, CATEGORY_TREE, computeBuyTimingVerdict } from '../src/v4Engine';
import {
  ALLOWED_CATALOG_CATEGORIES,
  normalizeStoreFilter,
  parseStoreFilterSet,
  parseUserRequest,
  sanitizeHttpUrl,
  sanitizeSpecFilters,
  UNLIMITED_BUDGET_RUB,
  type ComponentItem,
  type PcCategory,
} from '../src/types';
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
    expect(hasLocalFreePickup('dns', 'ekb')).toBe(true);
    expect(hasLocalFreePickup('dns', 'kamensk')).toBe(true);
    expect(hasLocalFreePickup('compday', 'ekb')).toBe(false);
    expect(hasLocalFreePickup('compday', 'moscow')).toBe(true);

    // Geo detection from Cloudflare request.cf.city
    expect(resolveCityFromCf('Yekaterinburg')?.id).toBe('ekb');
    expect(resolveCityFromCf('Saint Petersburg')?.id).toBe('spb');
    expect(resolveCityFromCf('Novosibirsk')?.id).toBe('novosibirsk');

    // Pruned categories removed: only laptop, monitor and pc_parts remain
    const pLaptop = parseSmartQuery('ноутбук игровой rtx до 110к');
    expect(pLaptop.inferred_category).toBe('laptop');
    expect(pLaptop.max_price).toBe(110000);

    const pMon = parseSmartQuery('монитор 27 144 олед');
    expect(pMon.inferred_category).toBe('monitor');
    expect(pMon.tokens.some((g) => g.includes('oled'))).toBe(true);

    expect(CATEGORY_TREE.length).toBe(2);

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

  it('detects Cloudflare D1 quota errors and serves full 5,800+ catalog seamlessly from static snapshot fallback', async () => {
    expect(
      isD1QuotaError(
        new Error(
          "D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue."
        )
      )
    ).toBe(true);
    expect(isD1QuotaError(new Error('D1_ERROR: Your account has exceeded D1\'s free tier daily row write limit.'))).toBe(true);
    expect(isD1QuotaError(new Error('syntax error near SELECT'))).toBe(false);

    const cache = new TtlCache<number>(2);
    cache.set('a', 1, 5000);
    cache.set('b', 2, 5000);
    cache.set('c', 3, 5000);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('c')).toBe(3);

    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    const city = resolveCity('ekb');

    const meta = await loadMetaFromSnapshot(mockAssets);
    expect(meta.totalInStock).toBeGreaterThan(5000);
    expect(meta.pcInStock).toBeGreaterThanOrEqual(100);
    expect(meta.stores.length).toBeGreaterThanOrEqual(4);
    const dnsStoreMeta = meta.stores.find((s) => s.id === 'dns');
    expect(dnsStoreMeta).toBeDefined();
    expect(dnsStoreMeta!.in_stock_models).toBeGreaterThan(5000);

    const pcCat = await loadPcBuilderCatalogFromSnapshot(mockAssets, 'all');
    const req = parseUserRequest({ budget: 160000, profile: 'gaming', resolution: '1440p', city: 'ekb' });
    const solved = solvePcBuilds(pcCat.pcByCategory, pcCat.byId, req, pcCat.lastSync);
    expect(solved.ok).toBe(true);

    const defaultCat = await queryCatalogFromSnapshot(mockAssets, { sort: 'value_desc', limit: 30, offset: 0 }, city);
    expect(defaultCat.total).toBeGreaterThan(5000);
    expect(defaultCat.items.length).toBe(30);

    const byScoreCat = await queryCatalogFromSnapshot(mockAssets, { category: 'gpu', sort: 'score_desc', limit: 15, offset: 0 }, city);
    expect(byScoreCat.items.length).toBeGreaterThan(5);
    for (let i = 1; i < byScoreCat.items.length; i++) {
      expect(byScoreCat.items[i].overall_score).toBeLessThanOrEqual(byScoreCat.items[i - 1].overall_score!);
    }

    const byPriceCat = await queryCatalogFromSnapshot(mockAssets, { category: 'gpu', sort: 'price_asc', limit: 15, offset: 0 }, city);
    for (let i = 1; i < byPriceCat.items.length; i++) {
      expect(byPriceCat.items[i].price).toBeGreaterThanOrEqual(byPriceCat.items[i - 1].price);
    }

    const byPriceDescCat = await queryCatalogFromSnapshot(mockAssets, { category: 'gpu', sort: 'price_desc', limit: 15, offset: 0 }, city);
    for (let i = 1; i < byPriceDescCat.items.length; i++) {
      expect(byPriceDescCat.items[i].price).toBeLessThanOrEqual(byPriceDescCat.items[i - 1].price);
    }

    const byValCat = await queryCatalogFromSnapshot(mockAssets, { category: 'gpu', sort: 'value_desc', limit: 15, offset: 0 }, city);
    for (let i = 1; i < byValCat.items.length; i++) {
      expect(byValCat.items[i].value_index).toBeLessThanOrEqual(byValCat.items[i - 1].value_index!);
    }

    const gpuProfile = await getFullProductProfileFromSnapshot(mockAssets, 'gpu_rtx_4060_8g', city);
    expect(gpuProfile).not.toBeNull();
    expect(Object.keys(gpuProfile!.item.specs).length).toBeGreaterThanOrEqual(6);
    expect(gpuProfile!.item.efficiency.score).toBeGreaterThan(0);
    expect(gpuProfile!.item.efficiency.benefit).toBeGreaterThan(0);
    expect(gpuProfile!.spec_sheet.groups.length).toBeGreaterThanOrEqual(2);
    expect(gpuProfile!.spec_sheet.highlights.some((h) => h.label.includes('PassMark'))).toBe(true);

    // Zero-hallucination deep spec extraction checks across real catalog items
    const rikor = await getFullProductProfileFromSnapshot(mockAssets, 'laptop_cd_614611', city);
    expect(rikor).not.toBeNull();
    expect(rikor!.item.specs.cpu_model).toBe('Intel Celeron N5100');
    expect(rikor!.item.specs.ram_gb).toBe(8);
    expect(rikor!.item.specs.ssd_gb).toBe(256);
    expect(rikor!.item.specs.resolution).toBe('1920×1080');
    expect(rikor!.item.specs.os).toBe('Windows 11 Home');
    expect(rikor!.item.specs.weight_kg).toBe(1.7);
    expect(rikor!.item.specs.vram_gb).toBeUndefined();
    expect(rikor!.spec_sheet.has_sparse_source).toBe(false);

    const osio = await getFullProductProfileFromSnapshot(mockAssets, 'laptop_cd_618043', city);
    expect(osio).not.toBeNull();
    expect(osio!.item.specs.cpu_model).toBeUndefined();
    expect(osio!.item.specs.ram_gb).toBeUndefined();
    expect(osio!.item.specs.ssd_gb).toBeUndefined();
    expect(osio!.item.specs.vram_gb).toBeUndefined();
    expect(osio!.spec_sheet.has_sparse_source).toBe(true);

    const ssd60 = await getFullProductProfileFromSnapshot(mockAssets, 'ssd_cd_317360', city);
    expect(ssd60!.item.specs.gb).toBe(60);
    expect(ssd60!.item.specs.interface).toBe('SATA-III');
    expect(ssd60!.item.specs.read_mbs).toBe(450);
    expect(ssd60!.item.specs.write_mbs).toBe(400);
    expect(ssd60!.item.specs.nand_type).toBe('TLC');
    expect(ssd60!.item.specs.pcie_gen).toBeUndefined();

    const xeon = await getFullProductProfileFromSnapshot(mockAssets, 'cpu_kns_552302', city);
    expect(xeon!.item.specs.socket).toBe('Socket 3647');
    expect(xeon!.item.specs.cores).toBe(8);
    expect(xeon!.item.specs.base_clock_ghz).toBe(2.1);
    expect(xeon!.item.specs.boost_clock_ghz).toBe(3);
    expect(xeon!.item.specs.tdp).toBe(85);
    expect(xeon!.item.specs.l3_cache).toBeDefined();

    const monCat = await queryCatalogFromSnapshot(mockAssets, { category: 'monitor', limit: 5 }, city);
    expect(monCat.items.length).toBeGreaterThan(0);
    const monWithDiag = monCat.items.find((m) => Number(m.specs.diagonal_in || 0) > 0);
    expect(monWithDiag).toBeDefined();
    expect(Number(monWithDiag!.specs.diagonal_in)).toBeGreaterThan(15);

    const gt420 = await getFullProductProfileFromSnapshot(mockAssets, 'gpu_cd_618289', city);
    expect(gt420!.item.specs.vram_type).toBe('DDR3');
    expect(gt420!.item.specs.bus_width_bit).toBe(128);
    expect(gt420!.item.specs.core_clock_mhz).toBe(700);
    expect(gt420!.item.specs.length_mm).toBe(159);
    expect(String(gt420!.item.specs.outputs)).toContain('HDMI');

    const dnsCatalog = await queryCatalogFromSnapshot(mockAssets, { store: 'dns', limit: 10 }, city);
    expect(dnsCatalog.total).toBeGreaterThan(5000);
    expect(dnsCatalog.items.length).toBe(10);
    expect(dnsCatalog.items.every((it) => it.offers.some((o) => o.store_id === 'dns'))).toBe(true);

    const ryzen9800 = await getFullProductProfileFromSnapshot(mockAssets, 'cpu_r7_9800x3d', city);
    expect(ryzen9800).not.toBeNull();
    expect(ryzen9800!.item.specs.socket).toBe('AM5');
    expect(ryzen9800!.item.specs.cores).toBe(8);
    expect(ryzen9800!.item.specs.threads).toBe(16);
    expect(ryzen9800!.spec_sheet.highlights.some((h) => h.label.includes('PassMark'))).toBe(true);
    expect(ryzen9800!.offers.some((o) => o.store_id === 'dns')).toBe(true);
    expect(ryzen9800!.offers.length).toBeGreaterThanOrEqual(4);
    expect(ryzen9800!.history).toEqual([]);
    expect(ryzen9800!.history_available).toBe(false);

    const search9800 = await queryCatalogFromSnapshot(mockAssets, { q: '9800x3d', limit: 10 }, city);
    expect(search9800.items.length).toBe(1);
    expect(search9800.items[0].id).toBe('cpu_r7_9800x3d');

    const dnsMobo = await getFullProductProfileFromSnapshot(mockAssets, 'mobo_dns_998', city);
    expect(dnsMobo).not.toBeNull();
    expect(dnsMobo!.item.specs.socket).toBe('AM4');
    expect(dnsMobo!.item.specs.ram_type).toBe('DDR4');
    expect(dnsMobo!.offers.some((o) => o.store_id === 'dns')).toBe(true);

    const searchRes = await queryCatalogFromSnapshot(mockAssets, { q: 'ртх 5070', limit: 10 }, city);
    expect(searchRes.items.length).toBeGreaterThan(0);

    const deals = await queryDealsFromSnapshot(mockAssets, { category: 'all', deal_type: 'all', limit: 20, city });
    expect(deals.deals.length).toBeGreaterThan(0);

    const firstId = defaultCat.items[0].id;
    const profile = await getFullProductProfileFromSnapshot(mockAssets, firstId, city);
    expect(profile).not.toBeNull();
    expect(profile!.offers.length).toBeGreaterThan(0);

    const mapData = await buildStoreMapFromSnapshot(mockAssets, { city_query: 'ekb', item_id: firstId });
    expect(mapData.ok).toBe(true);

    const audit = await auditExternalListingFromSnapshot(mockAssets, { url_or_text: 'RTX 5070 за 95000', city_query: 'ekb' });
    expect(audit.ok).toBe(true);
    expect(audit.found).toBe(true);

    // End-to-end Worker fetch() verification when D1 throws the exact Cloudflare free-tier quota error
    const quotaErr = new Error(
      "D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue."
    );
    const throwingStmt = {
      bind() { return throwingStmt; },
      async all() { throw quotaErr; },
      async first() { throw quotaErr; },
      async run() { throw quotaErr; },
    };
    const fakeEnv = {
      DB: {
        prepare() { return throwingStmt; },
        async batch() { throw quotaErr; },
      },
      ASSETS: mockAssets,
      PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
      BOT_USERNAME: '',
    } as unknown as Env;
    const fakeCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

    const rHealth = await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/health'), fakeEnv, fakeCtx);
    expect(rHealth.status).toBe(200);
    expect(rHealth.headers.get('X-Data-Source')).toBe('snapshot');
    const healthJson = (await rHealth.json()) as { ok: boolean; total_in_stock: number; degraded_mode: boolean };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.degraded_mode).toBe(true);
    expect(healthJson.total_in_stock).toBeGreaterThan(5000);

    const rCat = await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/catalog?city=ekb&sort=value_desc&limit=30&offset=0'), fakeEnv, fakeCtx);
    expect(rCat.status).toBe(200);
    const catJson = (await rCat.json()) as { ok: boolean; total: number; items: unknown[] };
    expect(catJson.ok).toBe(true);
    expect(catJson.items.length).toBe(30);

    const rRec = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ budget: 160000, profile: 'gaming', resolution: '1440p', city: 'ekb' }),
      }),
      fakeEnv,
      fakeCtx
    );
    expect(rRec.status).toBe(200);
    const recJson = (await rRec.json()) as { ok: boolean };
    expect(recJson.ok).toBe(true);

    const rHeatmap = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/heatmap?city=ekb&cpu_brand=amd'),
      fakeEnv,
      fakeCtx
    );
    expect(rHeatmap.status).toBe(200);
    const hmJson = (await rHeatmap.json()) as {
      ok: boolean;
      max_z: number;
      norm_bounds: { z_raw_min: number; z_raw_max: number; eps: number };
      cpus: Array<{ id: string; brand: string; score: number; benefit: number }>;
      gpus: Array<{ id: string; brand: string; score: number; benefit: number }>;
      matrix: Array<Array<{ z: number; perf_optimal: boolean }>>;
      top_pairs: Array<{ z: number; z_raw: number }>;
      methodology: { formula_z: string; formula_optimal: string; category_weights: Record<string, unknown> };
    };
    expect(hmJson.ok).toBe(true);
    expect(hmJson.cpus.length).toBeGreaterThan(5);
    expect(hmJson.gpus.length).toBeGreaterThan(100);
    expect(hmJson.cpus.every((c) => c.brand.toLowerCase() === 'amd')).toBe(true);
    for (let i = 1; i < hmJson.cpus.length; i++) expect(hmJson.cpus[i].score).toBeLessThanOrEqual(hmJson.cpus[i - 1].score);
    for (let i = 1; i < hmJson.gpus.length; i++) expect(hmJson.gpus[i].score).toBeLessThanOrEqual(hmJson.gpus[i - 1].score);
    expect(hmJson.matrix.length).toBe(hmJson.cpus.length);
    expect(hmJson.matrix[0].length).toBe(hmJson.gpus.length);
    expect(hmJson.max_z).toBeGreaterThan(0);
    expect(hmJson.max_z).toBeLessThanOrEqual(100);
    expect(hmJson.norm_bounds.z_raw_max).toBeGreaterThan(hmJson.norm_bounds.z_raw_min);
    expect(hmJson.top_pairs.length).toBeGreaterThan(0);
    for (let i = 1; i < hmJson.top_pairs.length; i++) {
      expect(hmJson.top_pairs[i].z_raw).toBeLessThanOrEqual(hmJson.top_pairs[i - 1].z_raw);
      expect(hmJson.top_pairs[i].z).toBeLessThanOrEqual(hmJson.top_pairs[i - 1].z);
    }
    expect(hmJson.methodology.formula_z).toContain('benefit_CPU');
    expect(hmJson.methodology.formula_optimal).toContain('sqrt(1 / |1,25');
    expect(hmJson.methodology.category_weights.ram).toBeDefined();

    const rAlerts = await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/alerts'), fakeEnv, fakeCtx);
    expect(rAlerts.status).toBe(200);

    const rWrite = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/garage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: 'test', name: 'RTX 4070', category: 'gpu' }),
      }),
      fakeEnv,
      fakeCtx
    );
    expect(rWrite.status).toBe(503);
  });

  it('normalizes PassMark scores, weighted specs (RAM/Case), 0-100 benefits, and exact heatmap Z formula', () => {
    const cat = loadMockPcCatalog();
    const analytics = computeCatalogAnalytics(cat.pcByCategory);
    expect(analytics.size).toBeGreaterThan(80);

    for (const [id, entry] of analytics.entries()) {
      expect(entry.score, `${id} score out of [0,100]`).toBeGreaterThanOrEqual(0);
      expect(entry.score, `${id} score out of [0,100]`).toBeLessThanOrEqual(100);
      expect(entry.benefit, `${id} benefit out of [0,100]`).toBeGreaterThanOrEqual(0);
      expect(entry.benefit, `${id} benefit out of [0,100]`).toBeLessThanOrEqual(100);
    }

    for (const cpu of cat.pcByCategory.cpu) {
      expect(analytics.get(cpu.id)?.score_source).toBe('passmark_cpu');
    }
    for (const gpu of cat.pcByCategory.gpu) {
      expect(analytics.get(gpu.id)?.score_source).toBe('passmark_gpu');
    }

    // RAM weighted score must evaluate per-stick GB, MHz, CL — ignoring sticks count & RGB
    const ram2x16: ComponentItem = {
      id: 'ram_test_2x16',
      vertical: 'pc_parts',
      category: 'ram',
      name: 'DDR5 2x16 6000 CL30 RGB',
      brand: 'Test',
      mpn: 'TEST-2X16',
      description: 'Test RAM',
      price: 12000,
      tier: 3,
      specs: { ram_type: 'DDR5', gb: 32, sticks: 2, mhz: 6000, cl: 30, rgb: true },
      benchmarks: {},
      in_stock: true,
      store: 'Test',
      store_id: 'test',
      url: 'https://example.com',
      raw_title: 'DDR5 2x16',
      image_url: '',
      verified_at: 0,
      offers: [],
      is_trap: false,
    };
    const ram1x16: ComponentItem = {
      ...ram2x16,
      id: 'ram_test_1x16',
      specs: { ram_type: 'DDR5', gb: 16, sticks: 1, mhz: 6000, cl: 30, rgb: false },
    };
    expect(computeRawComponentScore(ram2x16).raw_score).toBe(computeRawComponentScore(ram1x16).raw_score);

    // Case weighted score rewards max GPU length, max cooler height, and included fans
    const goodCase: ComponentItem = {
      ...ram2x16,
      id: 'case_good',
      category: 'case',
      specs: { max_gpu_length_mm: 410, max_cooler_height_mm: 175, fans_included: 4, airflow_tier: 4, supported_radiators: [360] },
    };
    const badCase: ComponentItem = {
      ...goodCase,
      id: 'case_bad',
      specs: { max_gpu_length_mm: 280, max_cooler_height_mm: 150, fans_included: 1, airflow_tier: 1, supported_radiators: [] },
    };
    expect(computeRawComponentScore(goodCase).raw_score).toBeGreaterThan(computeRawComponentScore(badCase).raw_score);

    // Point 7 formula: optimal(cpu, gpu) = sqrt(1 / max(eps, |1.25 * raw_cpu - raw_gpu|)),
    // pair_benefit = benefit_CPU * benefit_GPU, log-normalized into (0, 100]
    const zMatch = computeHeatmapCellZ({ raw_score: 20000, benefit: 80 }, { raw_score: 25000, benefit: 75 });
    expect(zMatch.pair_benefit).toBe(6000);
    expect(zMatch.perf_optimal).toBe(true);
    expect(zMatch.on_curve).toBe(true);
    expect(Number.isFinite(zMatch.z_raw)).toBe(true);
    expect(zMatch.optimal_factor).toBeCloseTo(Math.sqrt(1 / OPTIMAL_DIFF_EPS), 3);
    expect(zMatch.z_raw).toBeCloseTo(6000 * Math.sqrt(1 / OPTIMAL_DIFF_EPS), 1);
    expect(zMatch.z).toBeGreaterThan(0);
    expect(zMatch.z).toBeLessThanOrEqual(100);

    const zPenalty = computeHeatmapCellZ({ raw_score: 20000, benefit: 80 }, { raw_score: 35000, benefit: 75 });
    expect(zPenalty.pair_benefit).toBe(6000);
    expect(zPenalty.perf_optimal).toBe(true);
    expect(zPenalty.optimal_factor).toBeCloseTo(Math.sqrt(1 / 10000), 4);
    expect(zPenalty.z_raw).toBeCloseTo(60, 1);
    expect(zPenalty.z).toBeGreaterThan(0);
    expect(zPenalty.z).toBeLessThan(zMatch.z);

    const bal5700x4060 = evaluateCpuGpuBalance(26536, 19474);
    expect(bal5700x4060.target_gpu).toBe(33170);
    expect(bal5700x4060.target_cpu).toBe(Math.round(19474 / 1.25));
    expect(bal5700x4060.perf_optimal).toBe(false);
    expect(bal5700x4060.in_corridor).toBe(false);
    expect(bal5700x4060.corridor_gap).toBeCloseTo(41.3, 1);
    expect(bal5700x4060.corridor_gap).toBeGreaterThan(28);

    const bal5700xIdeal = evaluateCpuGpuBalance(26536, 33170);
    expect(bal5700xIdeal.perf_optimal).toBe(true);
    expect(bal5700xIdeal.corridor_gap).toBe(0);
    expect(bal5700xIdeal.in_corridor).toBe(true);

    // Physical corridor tolerance (<=10%) still holds for builder compatibility checks
    const bal7400T1000 = evaluateCpuGpuBalance(5483, 7638);
    expect(bal7400T1000.perf_optimal).toBe(true);
    expect(bal7400T1000.corridor_gap).toBeCloseTo(4.8, 1);
    expect(bal7400T1000.corridor_gap).toBeLessThanOrEqual(CORRIDOR_GAP_MAX);
    expect(bal7400T1000.in_corridor).toBe(true);

    const balG4900Rx550 = evaluateCpuGpuBalance(2366, 2700);
    expect(balG4900Rx550.perf_optimal).toBe(false);
    expect(balG4900Rx550.corridor_gap).toBeCloseTo(8.7, 1);
    expect(balG4900Rx550.in_corridor).toBe(true);
  });

  it('normalizes heatmap globally to (0, 100), preserves scores across filters, and applies GPU >= 1.25 * CPU rule', async () => {
    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    const full = await loadHeatmapCpuGpuFromSnapshot(mockAssets, 'all');
    const hmAll = buildCpuGpuHeatmap({ cpu: full.cpu, gpu: full.gpu }, { gpu_brand: 'all' });

    const allZ = hmAll.matrix.flat().map((cell) => cell.z);
    expect(allZ.every((z) => z > 0 && z <= 100)).toBe(true);
    expect(hmAll.max_z).toBe(100);
    const sortedZ = [...allZ].sort((a, b) => a - b);
    const medianZ = sortedZ[Math.floor(sortedZ.length * 0.5)];
    expect(medianZ).toBeGreaterThanOrEqual(10);
    expect(medianZ).toBeLessThanOrEqual(75);

    for (let ci = 0; ci < hmAll.cpus.length; ci++) {
      const c = hmAll.cpus[ci];
      const row = hmAll.matrix[ci];
      for (let gi = 0; gi < hmAll.gpus.length; gi++) {
        const g = hmAll.gpus[gi];
        const cell = row[gi];
        const expectedPerf = g.raw_score > 0 && g.raw_score + 1e-6 >= c.raw_score * 1.25;
        expect(cell.perf_optimal).toBe(expectedPerf);
        expect(cell.in_corridor).toBe(expectedPerf);
      }
    }

    for (const needle of ['i5-4590', 'i5-7400', 'G1840', 'G-5925', 'G4900', 'A6-9500E']) {
      const ci = hmAll.cpus.findIndex((c) => c.name.includes(needle));
      expect(ci, `Missing CPU ${needle}`).toBeGreaterThanOrEqual(0);
      expect(hmAll.matrix[ci].some((cell) => cell.perf_optimal), `CPU ${needle} has no GPU >= 1.25 * CPU`).toBe(true);
    }

    for (const highNeedle of ['9950X3D', '9654']) {
      const ci = hmAll.cpus.findIndex((c) => c.name.includes(highNeedle));
      expect(ci, `Missing high-end CPU ${highNeedle}`).toBeGreaterThanOrEqual(0);
      expect(hmAll.matrix[ci].some((cell) => cell.perf_optimal)).toBe(false);
    }

    // Global normalization invariance across brand filters
    const hmFiltered = buildCpuGpuHeatmap(
      { cpu: full.cpu, gpu: full.gpu },
      { cpu_brand: 'amd', gpu_brand: 'nvidia' }
    );
    expect(hmFiltered.norm_bounds).toEqual(hmAll.norm_bounds);
    const allLookup = new Map<string, number>();
    for (const row of hmAll.matrix) {
      for (const cell of row) allLookup.set(`${cell.cpu_id}|${cell.gpu_id}`, cell.z);
    }
    let checkedPairs = 0;
    for (const row of hmFiltered.matrix) {
      for (const cell of row) {
        const prev = allLookup.get(`${cell.cpu_id}|${cell.gpu_id}`);
        if (prev !== undefined) {
          expect(cell.z).toBe(prev);
          checkedPairs++;
        }
      }
    }
    expect(checkedPairs).toBeGreaterThan(20);

    // Price filter zeroes excluded pairs without shifting surviving pairs
    const hmPrice = buildCpuGpuHeatmap({ cpu: full.cpu, gpu: full.gpu }, { max_pair_price: 50000 });
    const zeroCount = hmPrice.matrix.flat().filter((cell) => cell.pair_price > 50000 && cell.z === 0).length;
    expect(zeroCount).toBeGreaterThan(0);
    for (const row of hmPrice.matrix) {
      for (const cell of row) {
        if (cell.pair_price <= 50000) {
          expect(cell.z).toBe(allLookup.get(`${cell.cpu_id}|${cell.gpu_id}`));
        }
      }
    }
  });

  it('tracks D1 reads/writes via instrumentD1, enforces admin device auth, supports pairing & quota shield', async () => {
    clearD1QuotaBlock();

    // 1. Verify instrumentD1 harvests meta & unwraps native statements in batch()
    const RAW_MARKER = Symbol('nativeStmt');
    const makeNativeStmt = (
      results: Array<Record<string, unknown>>,
      meta: Partial<D1Meta>
    ): D1PreparedStatement & { [RAW_MARKER]: boolean } => {
      const fullMeta: D1Meta = {
        duration: meta.duration ?? 2,
        size_after: meta.size_after ?? 1_048_576,
        rows_read: meta.rows_read ?? 0,
        rows_written: meta.rows_written ?? 0,
        last_row_id: 0,
        changed_db: Boolean(meta.rows_written),
        changes: meta.rows_written ?? 0,
        served_by_colo: 'FRA',
      };
      const stmt = {
        [RAW_MARKER]: true,
        bind() {
          return stmt;
        },
        async all<T>() {
          return { results: results as T[], success: true, meta: fullMeta };
        },
        async run<T>() {
          return { results: results as T[], success: true, meta: fullMeta };
        },
        async first<T>(col?: string) {
          const row = results[0];
          if (!row) return null;
          return (col ? row[col] : row) as T;
        },
        async raw() {
          return [];
        },
      };
      return stmt as unknown as D1PreparedStatement & { [RAW_MARKER]: boolean };
    };

    const rawMetricDb = {
      prepare(sql: string) {
        if (sql.includes('COUNT')) return makeNativeStmt([{ cnt: 42 }], { rows_read: 42, rows_written: 0 });
        if (sql.includes('INSERT')) return makeNativeStmt([], { rows_read: 0, rows_written: 3 });
        return makeNativeStmt([{ id: 'x1' }, { id: 'x2' }], { rows_read: 12, rows_written: 0 });
      },
      async batch(stmts: D1PreparedStatement[]) {
        for (const s of stmts) {
          expect((s as unknown as Record<symbol, unknown>)[RAW_MARKER]).toBe(true);
        }
        return Promise.all(stmts.map((s) => s.all()));
      },
      async exec() {
        return { count: 1, duration: 1 };
      },
    } as unknown as D1Database;

    const metrics = createRequestMetrics();
    const tracked = instrumentD1(rawMetricDb, metrics);
    const cntVal = await tracked.prepare('SELECT COUNT(*) AS cnt').first<number>('cnt');
    expect(cntVal).toBe(42);
    await tracked.prepare('INSERT INTO x VALUES (1)').run();
    await tracked.batch([tracked.prepare('SELECT * FROM items'), tracked.prepare('INSERT INTO log VALUES (1)')]);
    expect(metrics.d1Queries).toBe(4);
    expect(metrics.rowsRead).toBe(54);
    expect(metrics.rowsWritten).toBe(6);
    expect(metrics.dbSizeBytes).toBe(1_048_576);
    expect(metrics.d1Colo).toBe('FRA');

    // 2. End-to-end Worker Admin Auth, Telemetry Aggregation, Device Pairing & Quota Fallback
    const adminDevices = new Map<string, Record<string, unknown>>();
    const pairCodes = new Map<string, Record<string, unknown>>();
    const hourlyRows = new Map<string, Record<string, unknown>>();
    const routeRows = new Map<string, Record<string, unknown>>();
    let sqlQueriesCount = 0;

    const execMemorySql = (sql: string, args: unknown[]) => {
      sqlQueriesCount += 1;
      const q = sql.trim();

      if (q.startsWith('INSERT INTO admin_devices')) {
        if (args.length === 3) {
          // Owner seed from ensureAdminTables
          if (!adminDevices.has('owner_primary')) {
            adminDevices.set('owner_primary', {
              id: 'owner_primary',
              label: args[0],
              token_hash: args[1],
              role: 'owner',
              is_owner: 1,
              user_agent: '',
              last_ip: '',
              last_city: '',
              created_at: args[2],
              last_seen_at: 0,
              revoked_at: 0,
            });
          } else {
            const ex = adminDevices.get('owner_primary')!;
            ex.label = args[0];
            ex.token_hash = args[1];
            ex.revoked_at = 0;
          }
          return { results: [], success: true, meta: { duration: 1, rows_read: 0, rows_written: 1, changes: 1, size_after: 2_097_152, last_row_id: 0, changed_db: true } };
        }
        if (args.length === 7 && q.includes("VALUES ('owner_primary'")) {
          const prev = adminDevices.get('owner_primary');
          adminDevices.set('owner_primary', {
            id: 'owner_primary',
            label: args[0],
            token_hash: args[1],
            role: 'owner',
            is_owner: 1,
            user_agent: args[2] || prev?.user_agent || '',
            last_ip: args[3] || prev?.last_ip || '',
            last_city: args[4] || prev?.last_city || '',
            created_at: prev?.created_at || args[5],
            last_seen_at: args[6],
            revoked_at: 0,
          });
          return { results: [], success: true, meta: { duration: 1, rows_read: 0, rows_written: 1, changes: 1, size_after: 2_097_152, last_row_id: 0, changed_db: true } };
        }
        // Secondary device insert
        const [id, label, token_hash, ua, ip, city, createdAt, lastSeenAt] = args;
        adminDevices.set(String(id), {
          id,
          label,
          token_hash,
          role: 'admin',
          is_owner: 0,
          user_agent: ua,
          last_ip: ip,
          last_city: city,
          created_at: createdAt,
          last_seen_at: lastSeenAt,
          revoked_at: 0,
        });
        return { results: [], success: true, meta: { duration: 1, rows_read: 0, rows_written: 1, changes: 1, size_after: 2_097_152, last_row_id: 0, changed_db: true } };
      }

      if (q.startsWith('UPDATE admin_devices SET last_seen_at')) {
        const dev = adminDevices.get(String(args[7]));
        if (dev && Number(dev.revoked_at || 0) === 0) dev.last_seen_at = args[0];
        return { results: [], success: true, meta: { duration: 1, rows_read: 1, rows_written: dev ? 1 : 0, changes: dev ? 1 : 0, size_after: 2_097_152, last_row_id: 0, changed_db: true } };
      }

      if (q.startsWith('SELECT id, label, role, is_owner FROM admin_devices') || q.startsWith('SELECT id, label, role, is_owner, last_city')) {
        const th = String(args[0]);
        const found = [...adminDevices.values()].find((d) => d.token_hash === th && Number(d.revoked_at || 0) === 0);
        return { results: found ? [found] : [], success: true, meta: { duration: 1, rows_read: found ? 1 : 0, rows_written: 0, changes: 0, size_after: 2_097_152, last_row_id: 0, changed_db: false } };
      }

      if (q.startsWith('SELECT id, label, role, is_owner, user_agent')) {
        const rows = [...adminDevices.values()].filter((d) => Number(d.revoked_at || 0) === 0);
        return { results: rows, success: true, meta: { duration: 1, rows_read: rows.length, rows_written: 0, changes: 0, size_after: 2_097_152, last_row_id: 0, changed_db: false } };
      }

      if (q.startsWith('UPDATE admin_devices SET revoked_at')) {
        const [nowSec, id] = args;
        const dev = adminDevices.get(String(id));
        if (dev && Number(dev.is_owner) === 0 && Number(dev.revoked_at || 0) === 0) {
          dev.revoked_at = nowSec;
          return { results: [], success: true, meta: { duration: 1, rows_read: 1, rows_written: 1, changes: 1, size_after: 2_097_152, last_row_id: 0, changed_db: true } };
        }
        return { results: [], success: true, meta: { duration: 1, rows_read: 0, rows_written: 0, changes: 0, size_after: 2_097_152, last_row_id: 0, changed_db: false } };
      }

      if (q.startsWith('INSERT INTO admin_pair_codes')) {
        const [code_hash, label, created_by, expires_at] = args;
        pairCodes.set(String(code_hash), { code_hash, label, created_by, expires_at, used_at: 0 });
        return { results: [], success: true, meta: { duration: 1, rows_read: 0, rows_written: 1, changes: 1, size_after: 2_097_152, last_row_id: 0, changed_db: true } };
      }

      if (q.startsWith('SELECT code_hash, label, expires_at, used_at FROM admin_pair_codes')) {
        const row = pairCodes.get(String(args[0]));
        return { results: row ? [row] : [], success: true, meta: { duration: 1, rows_read: row ? 1 : 0, rows_written: 0, changes: 0, size_after: 2_097_152, last_row_id: 0, changed_db: false } };
      }

      if (q.startsWith('UPDATE admin_pair_codes SET used_at')) {
        const [usedAt, ch] = args;
        const row = pairCodes.get(String(ch));
        if (row && Number(row.used_at || 0) === 0) {
          row.used_at = usedAt;
          return { results: [], success: true, meta: { duration: 1, rows_read: 1, rows_written: 1, changes: 1, size_after: 2_097_152, last_row_id: 0, changed_db: true } };
        }
        return { results: [], success: true, meta: { duration: 1, rows_read: 0, rows_written: 0, changes: 0, size_after: 2_097_152, last_row_id: 0, changed_db: false } };
      }

      if (q.startsWith('INSERT INTO server_telemetry_hourly')) {
        const [day_utc, hour_utc, requests, d1_queries, rows_read, rows_written, cache_hits, snapshot_hits, d1_hits, errors_4xx, errors_5xx, quota_blocks, total_ms, max_ms, updated_at] = args;
        const k = `${day_utc}|${hour_utc}`;
        const cur = hourlyRows.get(k);
        if (!cur) {
          hourlyRows.set(k, { day_utc, hour_utc, requests, d1_queries, rows_read, rows_written, cache_hits, snapshot_hits, d1_hits, errors_4xx, errors_5xx, quota_blocks, total_ms, max_ms, updated_at });
        } else {
          cur.requests = Number(cur.requests) + Number(requests);
          cur.d1_queries = Number(cur.d1_queries) + Number(d1_queries);
          cur.rows_read = Number(cur.rows_read) + Number(rows_read);
          cur.rows_written = Number(cur.rows_written) + Number(rows_written);
          cur.cache_hits = Number(cur.cache_hits) + Number(cache_hits);
          cur.snapshot_hits = Number(cur.snapshot_hits) + Number(snapshot_hits);
          cur.d1_hits = Number(cur.d1_hits) + Number(d1_hits);
          cur.errors_4xx = Number(cur.errors_4xx) + Number(errors_4xx);
          cur.errors_5xx = Number(cur.errors_5xx) + Number(errors_5xx);
          cur.quota_blocks = Number(cur.quota_blocks) + Number(quota_blocks);
          cur.total_ms = Number(cur.total_ms) + Number(total_ms);
          cur.max_ms = Math.max(Number(cur.max_ms), Number(max_ms));
        }
        return { results: [], success: true, meta: { duration: 1, rows_read: 0, rows_written: 1, changes: 1, size_after: 2_097_152, last_row_id: 0, changed_db: true } };
      }

      if (q.startsWith('INSERT INTO server_telemetry_routes')) {
        const [day_utc, route, requests, d1_queries, rows_read, rows_written, cache_hits, snapshot_hits, errors, total_ms, max_ms, updated_at] = args;
        const k = `${day_utc}|${route}`;
        const cur = routeRows.get(k);
        if (!cur) {
          routeRows.set(k, { day_utc, route, requests, d1_queries, rows_read, rows_written, cache_hits, snapshot_hits, errors, total_ms, max_ms, updated_at });
        } else {
          cur.requests = Number(cur.requests) + Number(requests);
          cur.d1_queries = Number(cur.d1_queries) + Number(d1_queries);
          cur.rows_read = Number(cur.rows_read) + Number(rows_read);
          cur.rows_written = Number(cur.rows_written) + Number(rows_written);
          cur.cache_hits = Number(cur.cache_hits) + Number(cache_hits);
          cur.snapshot_hits = Number(cur.snapshot_hits) + Number(snapshot_hits);
          cur.errors = Number(cur.errors) + Number(errors);
          cur.total_ms = Number(cur.total_ms) + Number(total_ms);
          cur.max_ms = Math.max(Number(cur.max_ms), Number(max_ms));
        }
        return { results: [], success: true, meta: { duration: 1, rows_read: 0, rows_written: 1, changes: 1, size_after: 2_097_152, last_row_id: 0, changed_db: true } };
      }

      if (q.startsWith('SELECT * FROM server_telemetry_hourly')) {
        const minDay = String(args[0]);
        const rows = [...hourlyRows.values()].filter((r) => String(r.day_utc) >= minDay);
        return { results: rows, success: true, meta: { duration: 1, rows_read: rows.length, rows_written: 0, changes: 0, size_after: 2_097_152, last_row_id: 0, changed_db: false } };
      }

      if (q.startsWith('SELECT * FROM server_telemetry_routes')) {
        const minDay = String(args[0]);
        const rows = [...routeRows.values()].filter((r) => String(r.day_utc) >= minDay);
        return { results: rows, success: true, meta: { duration: 1, rows_read: rows.length, rows_written: 0, changes: 0, size_after: 2_097_152, last_row_id: 0, changed_db: false } };
      }

      return { results: [], success: true, meta: { duration: 1, rows_read: 0, rows_written: 0, changes: 0, size_after: 2_097_152, last_row_id: 0, changed_db: false } };
    };

    const memoryDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        const st = {
          bind(...vals: unknown[]) {
            boundArgs = vals;
            return st;
          },
          async all() {
            return execMemorySql(sql, boundArgs);
          },
          async run() {
            return execMemorySql(sql, boundArgs);
          },
          async first(col?: string) {
            const res = execMemorySql(sql, boundArgs);
            const row = res.results[0] as Record<string, unknown> | undefined;
            if (!row) return null;
            return col ? row[col] : row;
          },
          async raw() {
            return [];
          },
        };
        return st as unknown as D1PreparedStatement;
      },
      async batch(stmts: D1PreparedStatement[]) {
        return Promise.all(stmts.map((s) => s.all()));
      },
      async exec() {
        return { count: 1, duration: 1 };
      },
    } as unknown as D1Database;

    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    const ownerToken = 'test_owner_secret_token_alpha_00112233445566778899aabbccddeeff';
    const ownerHash = await sha256Hex(ownerToken);

    const adminEnv = {
      DB: memoryDb,
      ASSETS: mockAssets,
      PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
      BOT_USERNAME: '',
      ADMIN_OWNER_TOKEN_HASH: ownerHash,
      ADMIN_OWNER_LABEL: 'DESKTOP-G1CQ8UD, Windows (matvey)',
    } as unknown as Env;

    const waitPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(p: Promise<unknown>) {
        waitPromises.push(p);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    // Regular unauthenticated session check uses ZERO D1 calls
    const beforeCalls = sqlQueriesCount;
    const unauthSess = await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/admin/session'), adminEnv, ctx);
    expect(unauthSess.status).toBe(200);
    const unauthJson = (await unauthSess.json()) as { is_admin: boolean };
    expect(unauthJson.is_admin).toBe(false);
    expect(sqlQueriesCount).toBe(beforeCalls);

    const unauthOver = await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/admin/overview'), adminEnv, ctx);
    expect(unauthOver.status).toBe(403);

    // Reject wrong token
    const badAct = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'wrong_key' }),
      }),
      adminEnv,
      ctx
    );
    expect(badAct.status).toBe(401);

    // Owner token activation sets HttpOnly cookie & binds primary PC
    const okAct = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: ownerToken }),
      }),
      adminEnv,
      ctx
    );
    expect(okAct.status).toBe(200);
    const setCookie = okAct.headers.get('Set-Cookie') || '';
    expect(setCookie).toContain('konfig_admin_dev=');
    expect(setCookie).toContain('HttpOnly');
    const ownerCookie = setCookie.split(';')[0];
    const okActJson = (await okAct.json()) as { ok: boolean; device: { id: string; label: string; is_owner: boolean } };
    expect(okActJson.ok).toBe(true);
    expect(okActJson.device.id).toBe('owner_primary');
    expect(okActJson.device.is_owner).toBe(true);
    expect(okActJson.device.label).toContain('DESKTOP-G1CQ8UD');

    // Hit public endpoints to generate real telemetry
    await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/cities?q=каменск'), adminEnv, ctx);
    await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/catalog?category=gpu&limit=5'), adminEnv, ctx);
    await Promise.all(waitPromises.splice(0));

    // Fetch admin overview
    const overRes = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/overview?range=24h', {
        headers: { Cookie: ownerCookie },
      }),
      adminEnv,
      ctx
    );
    expect(overRes.status).toBe(200);
    const overJson = (await overRes.json()) as {
      ok: boolean;
      today_utc: { requests: number };
      limits: { d1_reads_daily: number; d1_writes_daily: number; worker_requests_daily: number };
      series: unknown[];
      routes: Array<{ route: string; requests: number }>;
      recent_requests: Array<{ route: string }>;
      utc_reset_in_sec: number;
      devices: Array<Record<string, unknown>>;
    };
    expect(overJson.ok).toBe(true);
    expect(overJson.limits.d1_reads_daily).toBe(5_000_000);
    expect(overJson.limits.d1_writes_daily).toBe(100_000);
    expect(overJson.series.length).toBe(24);
    expect(overJson.today_utc.requests).toBeGreaterThanOrEqual(2);
    expect(overJson.routes.some((r) => r.route === '/api/cities')).toBe(true);
    expect(overJson.recent_requests.some((r) => r.route === '/api/catalog')).toBe(true);
    expect(overJson.utc_reset_in_sec).toBeGreaterThan(0);
    expect(overJson.devices.some((d) => 'token_hash' in d)).toBe(false);

    // Pair secondary device (e.g. iPhone) & verify one-time code + revocation
    const pairCreateRes = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/devices/pair', {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'iPhone 15' }),
      }),
      adminEnv,
      ctx
    );
    expect(pairCreateRes.status).toBe(200);
    const pairJson = (await pairCreateRes.json()) as { ok: boolean; code: string; pair_url: string };
    expect(pairJson.ok).toBe(true);
    expect(pairJson.pair_url).toContain(`#admin_pair=${encodeURIComponent(pairJson.code)}`);

    const secAct = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pair_code: pairJson.code }),
      }),
      adminEnv,
      ctx
    );
    expect(secAct.status).toBe(200);
    const secCookie = (secAct.headers.get('Set-Cookie') || '').split(';')[0];
    const secActJson = (await secAct.json()) as { ok: boolean; device: { id: string; label: string; is_owner: boolean } };
    expect(secActJson.device.is_owner).toBe(false);
    expect(secActJson.device.label).toBe('iPhone 15');

    // Reusing one-time pair code fails
    const replayRes = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pair_code: pairJson.code }),
      }),
      adminEnv,
      ctx
    );
    expect(replayRes.status).toBe(401);

    // Cannot revoke owner_primary
    const revOwner = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/devices/owner_primary', {
        method: 'DELETE',
        headers: { Cookie: ownerCookie },
      }),
      adminEnv,
      ctx
    );
    expect(revOwner.status).toBe(400);

    // Revoke secondary device & verify session is invalidated
    const revSec = await worker.fetch(
      new Request(`https://konfig-search.otahaku082.workers.dev/api/admin/devices/${encodeURIComponent(secActJson.device.id)}`, {
        method: 'DELETE',
        headers: { Cookie: ownerCookie },
      }),
      adminEnv,
      ctx
    );
    expect(revSec.status).toBe(200);
    const secSessAfter = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/session', {
        headers: { Cookie: secCookie },
      }),
      adminEnv,
      ctx
    );
    expect(((await secSessAfter.json()) as { is_admin: boolean }).is_admin).toBe(false);

    // Quota shield fallback: owner panel still loads under degraded D1 quota mode
    markD1QuotaBlocked(new Error("D1_ERROR: exceeded D1's free tier daily row read limit"));
    const degOver = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/overview?range=7d', {
        headers: { Cookie: ownerCookie },
      }),
      adminEnv,
      ctx
    );
    expect(degOver.status).toBe(200);
    const degJson = (await degOver.json()) as { ok: boolean; degraded_mode: boolean; series: unknown[] };
    expect(degJson.ok).toBe(true);
    expect(degJson.degraded_mode).toBe(true);
    expect(degJson.series.length).toBe(7);

    // Reset quota shield via admin action
    const resetAct = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/actions', {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset_quota_shield' }),
      }),
      adminEnv,
      ctx
    );
    expect(resetAct.status).toBe(200);
    expect(((await resetAct.json()) as { quota_blocked: boolean }).quota_blocked).toBe(false);
  });

  it('supports unlimited budget mode and builds around 2M+ RUB workstation GPUs pinned from catalog', async () => {
    const highReq = parseUserRequest({ budget: 3_500_000 });
    expect(highReq.budget).toBe(3_500_000);
    expect(highReq.budget_unlimited).toBe(false);

    const unlimReq = parseUserRequest({ budget_unlimited: true });
    expect(unlimReq.budget_unlimited).toBe(true);
    expect(unlimReq.budget).toBe(UNLIMITED_BUDGET_RUB);

    const unlimZero = parseUserRequest({ budget: 0 });
    expect(unlimZero.budget_unlimited).toBe(true);
    expect(unlimZero.budget).toBe(UNLIMITED_BUDGET_RUB);

    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    markD1QuotaBlocked(new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit."));
    const quotaDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async all() {
            throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.");
          },
          async first() {
            throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.");
          },
          async run() {
            throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.");
          },
        };
      },
      async batch() {
        throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.");
      },
    } as unknown as D1Database;

    const env = {
      DB: quotaDb,
      ASSETS: mockAssets,
      PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
      BOT_USERNAME: '',
    } as unknown as Env;

    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

    const recRes = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          budget: 0,
          budget_unlimited: true,
          profile: 'local_ai',
          city: 'moscow',
          pinned_ids: { gpu: 'gpu_cd_580517' },
        }),
      }),
      env,
      ctx
    );
    clearD1QuotaBlock();

    expect(recRes.status).toBe(200);
    const recJson = (await recRes.json()) as {
      ok: boolean;
      error?: string;
      builds?: Record<
        string,
        {
          total_price: number;
          budget_diff: number;
          parts: { gpu?: { id: string } | null };
          diagnostics: { warnings: Array<{ code: string }> };
        }
      >;
    };
    expect(recJson.ok, recJson.error).toBe(true);
    const maxBuild = recJson.builds?.max_perf;
    expect(maxBuild).toBeDefined();
    expect(maxBuild!.parts.gpu?.id).toBe('gpu_cd_580517');
    expect(maxBuild!.total_price).toBeGreaterThan(2_600_000);
    expect(maxBuild!.budget_diff).toBe(0);
    expect(maxBuild!.diagnostics.warnings.some((w) => w.code === 'OVER_BUDGET')).toBe(false);
  });

  it('isolates min_vram_gb and prefer_cuda strictly to the local_ai profile', () => {
    const { pcByCategory, byId } = loadMockPcCatalog();

    // Parsing strips min_vram_gb & prefer_cuda for all non-AI profiles
    for (const profile of ['gaming', 'workstation', 'office', 'all_round'] as const) {
      const parsed = parseUserRequest({
        budget: 140000,
        profile,
        min_vram_gb: 24,
        prefer_cuda: true,
      });
      expect(parsed.min_vram_gb).toBe(0);
      expect(parsed.prefer_cuda).toBe(false);
    }

    // local_ai retains min_vram_gb & prefer_cuda
    const aiParsed = parseUserRequest({
      budget: 350000,
      profile: 'local_ai',
      min_vram_gb: 24,
      prefer_cuda: true,
    });
    expect(aiParsed.min_vram_gb).toBe(24);
    expect(aiParsed.prefer_cuda).toBe(true);

    // Solving a 130K gaming build with leaked min_vram_gb: 24 still succeeds normally (uses < 24GB GPUs)
    const gamingReq = parseUserRequest({
      budget: 130000,
      profile: 'gaming',
      resolution: '1440p',
      min_vram_gb: 24,
    });
    const gamingSolved = solvePcBuilds(pcByCategory, byId, gamingReq, null);
    expect(gamingSolved.ok, String(gamingSolved.error || '')).toBe(true);
    const gamingBuilds = gamingSolved.builds as Record<string, { parts: Record<PcCategory, ComponentItem | null> }>;
    expect(gamingBuilds.value.parts.gpu).toBeTruthy();

    // Even if someone manually mutates req.min_vram_gb after parsing, compatibility layer ignores it outside local_ai
    const mutatedGaming = { ...gamingReq, min_vram_gb: 24 };
    const mutatedSolved = solvePcBuilds(pcByCategory, byId, mutatedGaming, null);
    expect(mutatedSolved.ok, String(mutatedSolved.error || '')).toBe(true);

    // While in local_ai at 130K, min_vram_gb: 24 DOES strictly filter GPUs (no 24GB GPU fits 130K total build)
    const tightAiReq = parseUserRequest({
      budget: 130000,
      profile: 'local_ai',
      min_vram_gb: 24,
    });
    const tightAiSolved = solvePcBuilds(pcByCategory, byId, tightAiReq, null);
    expect(tightAiSolved.ok).toBe(false);
  });

  it('serves compact heatmap payload with vendor metadata and public Cache-Control', async () => {
    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    markD1QuotaBlocked(new Error("D1_ERROR: exceeded D1's free tier daily row read limit."));
    const env = {
      DB: {} as D1Database,
      ASSETS: mockAssets,
      PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
      BOT_USERNAME: '',
    } as unknown as Env;
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

    const res = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/heatmap?store_filter=all&compact=1'),
      env,
      ctx
    );
    clearD1QuotaBlock();

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('max-age=60');
    const body = (await res.json()) as {
      ok: boolean;
      compact?: boolean;
      support_baseline?: number;
      cpus: Array<{ id: string; name: string; brand: string; raw_score: number }>;
      gpus: Array<{ id: string; name: string; vendor?: string; raw_score: number; variants_count?: number }>;
      matrix: unknown[];
      top_pairs: Array<{ z: number }>;
    };
    expect(body.ok).toBe(true);
    expect(body.compact).toBe(true);
    expect(body.matrix.length).toBe(0);
    expect(body.cpus.length).toBeGreaterThan(20);
    expect(body.gpus.length).toBeGreaterThan(20);
    expect(body.gpus.some((g) => g.vendor === 'NVIDIA')).toBe(true);
    expect(body.top_pairs.length).toBeGreaterThan(0);
    expect(Number(body.support_baseline || 0)).toBeGreaterThan(0);

    // Zero duplicates on heatmap CPU and GPU axes
    const uniqueCpuNames = new Set(body.cpus.map((c) => c.name.trim().toLowerCase()));
    const uniqueGpuNames = new Set(body.gpus.map((g) => g.name.trim().toLowerCase()));
    expect(uniqueCpuNames.size).toBe(body.cpus.length);
    expect(uniqueGpuNames.size).toBe(body.gpus.length);
    const axis9800 = body.cpus.filter((c) => c.name.toLowerCase().includes('9800x3d'));
    expect(axis9800.length).toBe(1);
    const axis5070 = body.gpus.filter((g) => /\brtx\s*5070\b/i.test(g.name) && !/\bti\b/i.test(g.name));
    expect(axis5070.length).toBe(1);
  });

  it('enforces security hardening: admin guards, webhook secret, alert owner isolation, URL sanitization, CSRF, and body/URI limits', async () => {
    // 1. URL sanitization blocks dangerous schemes
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeHttpUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeHttpUrl('https://www.compday.ru/item/123')).toBe('https://www.compday.ru/item/123');

    // 2. LRU cache keeps hot keys alive under cold churn
    const lru = new TtlCache<number>(3);
    lru.set('hot', 1, 60_000);
    lru.set('a', 2, 60_000);
    lru.set('b', 3, 60_000);
    expect(lru.get('hot')).toBe(1); // promotes 'hot' to most-recently-used
    lru.set('c', 4, 60_000); // should evict 'a', NOT 'hot'
    expect(lru.get('hot')).toBe(1);
    expect(lru.get('a')).toBeUndefined();

    // 3. Mock D1 for alerts ownership isolation, user sessions & admin auth
    const alertsRows: Array<Record<string, unknown>> = [];
    const sessionRows = new Map<string, { token_hash: string; owner_key: string; created_at: number; last_seen_at: number; revoked_at: number }>();
    const ownerToken = 'sec_test_owner_token_0123456789abcdef0123456789abcdef';
    const ownerHash = await sha256Hex(ownerToken);
    const secDb = {
      prepare(sql: string) {
        let args: unknown[] = [];
        const stmt = {
          bind(...vals: unknown[]) {
            args = vals;
            return stmt;
          },
          async all() {
            if (sql.includes('FROM user_sessions WHERE token_hash = ?')) {
              const th = String(args[0] || '');
              const row = sessionRows.get(th);
              return { results: row ? [row] : [], meta: { rows_read: 1, rows_written: 0 } };
            }
            if (sql.includes('COUNT(*) AS cnt FROM price_alerts')) {
              const owner = String(args[0] || '');
              return {
                results: [{ cnt: alertsRows.filter((r) => r.owner_key === owner).length }],
                meta: { rows_read: 1, rows_written: 0 },
              };
            }
            if (sql.includes('FROM price_alerts') && sql.includes('owner_key = ?')) {
              const owner = String(args[0] || '');
              return {
                results: alertsRows.filter((r) => r.owner_key === owner),
                meta: { rows_read: 1, rows_written: 0 },
              };
            }
            if (sql.includes('FROM catalog_items')) {
              return {
                results: [
                  {
                    id: 'gpu_rtx_5070',
                    category: 'gpu',
                    name: 'RTX 5070',
                    brand: 'NVIDIA',
                    mpn: 'RTX5070',
                    tier: 4,
                    overall_score: 85,
                    value_index: 82,
                    specs_json: '{"vram_gb":12}',
                    benchmarks_json: '{}',
                    is_trap: 0,
                    trap_reason: '',
                    best_price: 68000,
                    best_store_id: 'compday',
                    best_store_name: 'CompDay',
                    best_url: 'https://www.compday.ru/gpu',
                    image_url: '',
                    description: '',
                    in_stock: 1,
                    updated_at: 1700000000,
                    min_90d: 65000,
                    median_90d: 70000,
                    max_90d: 75000,
                    history_drop_pct: 0,
                    store_spread_pct: 0,
                  },
                ],
                meta: { rows_read: 1, rows_written: 0 },
              };
            }
            if (sql.includes('FROM store_offers')) {
              return {
                results: [
                  {
                    item_id: 'gpu_rtx_5070',
                    store_id: 'compday',
                    store_name: 'CompDay',
                    price: 68000,
                    in_stock: 1,
                    url: 'https://www.compday.ru/gpu',
                    raw_title: 'RTX 5070 12GB',
                    image_url: '',
                    verified_at: 1700000000,
                  },
                ],
                meta: { rows_read: 1, rows_written: 0 },
              };
            }
            return { results: [], meta: { rows_read: 0, rows_written: 0 } };
          },
          async first() {
            if (sql.includes('FROM user_sessions WHERE token_hash = ?')) {
              const th = String(args[0] || '');
              return sessionRows.get(th) ?? null;
            }
            if (sql.includes('FROM catalog_items WHERE id =')) {
              return { id: 'gpu_rtx_5070', name: 'RTX 5070', category: 'gpu', best_price: 68000, best_store_name: 'CompDay', best_url: 'https://www.compday.ru/gpu' };
            }
            if (sql.includes('COUNT(*) AS cnt FROM price_alerts')) {
              const owner = String(args[0] || '');
              return { cnt: alertsRows.filter((r) => r.owner_key === owner).length };
            }
            if (sql.includes('FROM admin_devices')) return null;
            return null;
          },
          async run() {
            if (sql.includes('INSERT INTO user_sessions')) {
              const th = String(args[0] || '');
              const okKey = String(args[1] || '');
              const cAt = Number(args[2] || 0);
              const lAt = Number(args[3] || 0);
              sessionRows.set(th, { token_hash: th, owner_key: okKey, created_at: cAt, last_seen_at: lAt, revoked_at: 0 });
              return { meta: { changes: 1, rows_read: 0, rows_written: 1 } };
            }
            if (sql.includes('UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ?')) {
              const revAt = Number(args[0] || 0);
              const th = String(args[1] || '');
              const row = sessionRows.get(th);
              if (row && row.revoked_at === 0) {
                row.revoked_at = revAt;
                return { meta: { changes: 1, rows_read: 1, rows_written: 1 } };
              }
              return { meta: { changes: 0, rows_read: 1, rows_written: 0 } };
            }
            if (sql.includes('INSERT INTO price_alerts')) {
              alertsRows.push({
                id: args[0],
                item_id: args[1],
                item_name: args[2],
                category: args[3],
                target_price: args[4],
                initial_price: args[5],
                last_seen_price: args[6],
                channel: args[7],
                contact: args[8],
                chat_id: args[9],
                status: args[10],
                created_at: args[11],
                triggered_at: args[12],
                owner_key: args[13],
                delivery_status: args[14] || 'web_only',
                live_price: 68000,
                live_store: 'CompDay',
                live_url: 'https://www.compday.ru/gpu',
              });
              return { meta: { changes: 1, rows_read: 0, rows_written: 1 } };
            }
            if (sql.includes('DELETE FROM price_alerts WHERE id = ? AND owner_key = ?')) {
              const id = String(args[0] || '');
              const owner = String(args[1] || '');
              const before = alertsRows.length;
              for (let i = alertsRows.length - 1; i >= 0; i--) {
                if (alertsRows[i].id === id && alertsRows[i].owner_key === owner) alertsRows.splice(i, 1);
              }
              return { meta: { changes: before - alertsRows.length, rows_read: 1, rows_written: before - alertsRows.length } };
            }
            return { meta: { changes: 0, rows_read: 0, rows_written: 0 } };
          },
        };
        return stmt;
      },
      async batch(stmts: Array<{ all: () => Promise<unknown> }>) {
        return Promise.all(stmts.map((s) => s.all()));
      },
    } as unknown as D1Database;

    const env = {
      DB: secDb,
      PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
      BOT_USERNAME: '',
      ADMIN_OWNER_TOKEN_HASH: ownerHash,
      TG_WEBHOOK_SECRET: 'super_secret_tg_webhook_token',
    } as unknown as Env;
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const base = 'https://konfig-search.otahaku082.workers.dev';

    // Admin-only routes must reject unauthenticated requests
    const unauthSync = await worker.fetch(new Request(`${base}/api/sync-live`, { method: 'POST', body: '{}' }), env, ctx);
    expect(unauthSync.status).toBe(403);
    expect(unauthSync.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(unauthSync.headers.get('X-Frame-Options')).toBe('DENY');

    const unauthYml = await worker.fetch(new Request(`${base}/api/sync-yml`, { method: 'POST', body: '{}' }), env, ctx);
    expect(unauthYml.status).toBe(403);

    const unauthYandex = await worker.fetch(new Request(`${base}/api/yandex-status`), env, ctx);
    expect(unauthYandex.status).toBe(403);

    // Telegram webhook without secret token fails closed (403)
    const badWebhook = await worker.fetch(
      new Request(`${base}/api/telegram/webhook`, { method: 'POST', body: JSON.stringify({ message: { text: '/start' } }) }),
      env,
      ctx
    );
    expect(badWebhook.status).toBe(403);

    // Direct external access to /_snap/* is blocked with 404
    const snapLeak = await worker.fetch(new Request(`${base}/_snap/meta.json`), env, ctx);
    expect(snapLeak.status).toBe(404);

    // Malformed URI segment returns 400 (not 500)
    const badUri = await worker.fetch(new Request(`${base}/api/item/%E0%A4%A`), env, ctx);
    expect(badUri.status).toBe(400);

    // Oversized JSON body returns 413
    const hugeBody = JSON.stringify({ padding: 'x'.repeat(70_000) });
    const tooLarge = await worker.fetch(
      new Request(`${base}/api/recommend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: hugeBody,
      }),
      env,
      ctx
    );
    expect(tooLarge.status).toBe(413);

    // Cross-origin CSRF on admin mutation is rejected
    const csrfRes = await worker.fetch(
      new Request(`${base}/api/admin/actions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          Cookie: `konfig_admin=${ownerToken}`,
        },
        body: JSON.stringify({ action: 'clear_cache' }),
      }),
      env,
      ctx
    );
    expect(csrfRes.status).toBe(403);

    // Price alerts: ?owner= in URL is rejected (400), unauthenticated POST rejected (401), HttpOnly session isolates alerts
    const queryOwnerBlocked = await worker.fetch(new Request(`${base}/api/alerts?owner=usr_legacy_12345678`), env, ctx);
    expect(queryOwnerBlocked.status).toBe(400);

    const unauthCreate = await worker.fetch(
      new Request(`${base}/api/alerts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item_id: 'gpu_rtx_5070', target_price: 60000 }),
      }),
      env,
      ctx
    );
    expect(unauthCreate.status).toBe(401);

    // Issue two isolated HttpOnly sessions (Alpha & Beta)
    const alphaSessRes = await worker.fetch(
      new Request(`${base}/api/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ legacy_owner: 'usr_owner_alpha_12345678' }),
      }),
      env,
      ctx
    );
    expect(alphaSessRes.status).toBe(200);
    const alphaSetCookie = alphaSessRes.headers.get('Set-Cookie') || '';
    expect(alphaSetCookie).toContain('konfig_user_sid=');
    expect(alphaSetCookie).toContain('HttpOnly');
    const alphaCookie = alphaSetCookie.split(';')[0];

    const betaSessRes = await worker.fetch(
      new Request(`${base}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      env,
      ctx
    );
    expect(betaSessRes.status).toBe(200);
    const betaCookie = (betaSessRes.headers.get('Set-Cookie') || '').split(';')[0];

    // @username in contact is rejected (400)
    const atContactRes = await worker.fetch(
      new Request(`${base}/api/alerts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: alphaCookie },
        body: JSON.stringify({ item_id: 'gpu_rtx_5070', target_price: 60000, contact: '@private_user' }),
      }),
      env,
      ctx
    );
    expect(atContactRes.status).toBe(400);

    // Valid web alert creation under Alpha's HttpOnly session
    const createAlert = await worker.fetch(
      new Request(`${base}/api/alerts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: alphaCookie },
        body: JSON.stringify({
          item_id: 'gpu_rtx_5070',
          target_price: 60000,
          contact: '',
        }),
      }),
      env,
      ctx
    );
    expect(createAlert.status).toBe(200);
    const createdJson = (await createAlert.json()) as { ok: boolean; alert: { id: string } };
    expect(createdJson.ok).toBe(true);

    const anonAlerts = await worker.fetch(new Request(`${base}/api/alerts`), env, ctx);
    const anonJson = (await anonAlerts.json()) as { ok: boolean; authenticated?: boolean; alerts: unknown[] };
    expect(anonJson.ok).toBe(true);
    expect(anonJson.authenticated).toBe(false);
    expect(anonJson.alerts.length).toBe(0);

    // Alpha sees their own alert; Beta cannot see or delete it
    const alphaAlerts = await worker.fetch(new Request(`${base}/api/alerts`, { headers: { Cookie: alphaCookie } }), env, ctx);
    expect(((await alphaAlerts.json()) as { alerts: unknown[] }).alerts.length).toBe(1);

    const wrongDel = await worker.fetch(
      new Request(`${base}/api/alerts/${encodeURIComponent(createdJson.alert.id)}`, {
        method: 'DELETE',
        headers: { Cookie: betaCookie },
      }),
      env,
      ctx
    );
    expect(wrongDel.status).toBe(404);

    const rightDel = await worker.fetch(
      new Request(`${base}/api/alerts/${encodeURIComponent(createdJson.alert.id)}`, {
        method: 'DELETE',
        headers: { Cookie: alphaCookie },
      }),
      env,
      ctx
    );
    expect(rightDel.status).toBe(200);

    // Revoking Alpha's session blocks further authenticated calls
    const revokeRes = await worker.fetch(
      new Request(`${base}/api/session/revoke`, { method: 'POST', headers: { Cookie: alphaCookie } }),
      env,
      ctx
    );
    expect(revokeRes.status).toBe(200);
    const afterRevoke = await worker.fetch(new Request(`${base}/api/alerts`, { headers: { Cookie: alphaCookie } }), env, ctx);
    expect(((await afterRevoke.json()) as { authenticated?: boolean }).authenticated).toBe(false);
  });

  it('supports multi-store filtering, dynamic any-spec filtering across all components, include_monitor, and consistent builder store counts', async () => {
    // 1. Multi-store normalization & parsing
    expect(normalizeStoreFilter('all')).toBe('all');
    expect(normalizeStoreFilter('')).toBe('all');
    expect(normalizeStoreFilter(['dns', 'CompDay', 'dns'])).toBe('compday,dns');
    expect(normalizeStoreFilter('regard, 28bit, all')).toBe('all');
    expect([...(parseStoreFilterSet('dns,compday') || [])]).toEqual(['compday', 'dns']);
    expect(parseStoreFilterSet('all')).toBeNull();

    // 2. Sanitize spec filters rejects prototype pollution & invalid entries
    const dirtyFilters = JSON.parse(
      '{"__proto__":{"x":{"kind":"bool","value":true}},"cpu":{"socket":{"kind":"enum","values":["AM5"]},"__proto__":{"kind":"bool","value":true},"bad key":{"kind":"bool","value":true},"cores":{"kind":"range","min":8,"max":16},"empty":{"kind":"enum","values":[]}}}'
    ) as Record<string, unknown>;
    const sanitized = sanitizeSpecFilters(dirtyFilters);
    expect(Object.prototype.hasOwnProperty.call(sanitized, '__proto__')).toBe(false);
    expect(sanitized.cpu.socket).toEqual({ kind: 'enum', values: ['AM5'] });
    expect(sanitized.cpu.cores).toEqual({ kind: 'range', min: 8, max: 16 });
    expect(sanitized.cpu.bad_key).toBeUndefined();
    expect(sanitized.cpu.empty).toBeUndefined();

    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    // 3. Consistent builder store counts in snapshot meta.json
    const meta = await loadMetaFromSnapshot(mockAssets);
    for (const s of meta.stores) {
      expect(s.pc_in_stock_models).toBeDefined();
      expect(s.pc_in_stock_models!).toBeLessThanOrEqual(meta.pcInStock);
      expect(s.monitor_in_stock_models).toBeDefined();
    }
    const dnsMeta = meta.stores.find((s) => s.id === 'dns')!;
    const compdayMeta = meta.stores.find((s) => s.id === 'compday')!;
    expect(dnsMeta.pc_in_stock_models).toBeGreaterThan(50);
    expect(compdayMeta.monitor_in_stock_models).toBeGreaterThan(100);

    markD1QuotaBlocked(new Error("D1_ERROR: exceeded D1's free tier daily row read limit."));
    const env = {
      DB: {} as D1Database,
      ASSETS: mockAssets,
      PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
      BOT_USERNAME: '',
    } as unknown as Env;
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const base = 'https://konfig-search.otahaku082.workers.dev';

    // 4. GET /api/builder-facets returns schema-driven facets for all 9 categories
    const facetsRes = await worker.fetch(new Request(`${base}/api/builder-facets?store_filter=compday,dns`), env, ctx);
    expect(facetsRes.status).toBe(200);
    const facetsJson = (await facetsRes.json()) as {
      ok: boolean;
      store_filter: string;
      categories: Record<string, { total_items: number; fields: Array<{ key: string; kind: string }> }>;
    };
    expect(facetsJson.ok).toBe(true);
    expect(facetsJson.store_filter).toBe('compday,dns');
    for (const cat of ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case', 'monitor']) {
      expect(facetsJson.categories[cat]).toBeDefined();
      expect(facetsJson.categories[cat].total_items).toBeGreaterThan(0);
      expect(facetsJson.categories[cat].fields.some((f) => f.key === 'brand')).toBe(true);
      expect(facetsJson.categories[cat].fields.some((f) => f.key === 'price')).toBe(true);
    }
    expect(facetsJson.categories.case.fields.some((f) => f.key === 'color')).toBe(true);
    expect(facetsJson.categories.monitor.fields.some((f) => f.key === 'panel_type')).toBe(true);

    // 5. Multi-store /api/components, /api/heatmap, and /api/recommend
    const compMulti = await worker.fetch(new Request(`${base}/api/components?store_filter=regard,28bit&category=cpu`), env, ctx);
    expect(compMulti.status).toBe(200);
    const compJson = (await compMulti.json()) as { ok: boolean; items: ComponentItem[] };
    expect(compJson.ok).toBe(true);
    expect(compJson.items.length).toBeGreaterThan(0);
    expect(compJson.items.every((it) => it.offers.every((o) => o.store_id === 'regard' || o.store_id === '28bit'))).toBe(true);

    const hmMulti = await worker.fetch(new Request(`${base}/api/heatmap?store_filter=compday,dns&compact=1`), env, ctx);
    expect(hmMulti.status).toBe(200);
    const hmJson = (await hmMulti.json()) as { ok: boolean; cpus: unknown[]; gpus: unknown[] };
    expect(hmJson.ok).toBe(true);
    expect(hmJson.cpus.length).toBeGreaterThan(5);
    expect(hmJson.gpus.length).toBeGreaterThan(5);

    // 6. Spec filters across multiple components + multi-store + include_monitor: false
    const specRec = await worker.fetch(
      new Request(`${base}/api/recommend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          budget: 300000,
          profile: 'gaming',
          resolution: '1440p',
          city: 'moscow',
          store_filter: ['compday', 'dns'],
          include_monitor: false,
          spec_filters: {
            cpu: { socket: { kind: 'enum', values: ['am5'] }, cores: { kind: 'range', min: 8 } },
            mobo: { has_wifi: { kind: 'bool', value: true } },
            gpu: { vram_gb: { kind: 'range', min: 12 } },
            ssd: { gb: { kind: 'range', min: 1000 } },
            case: { color: { kind: 'enum', values: ['белый'] } },
          },
        }),
      }),
      env,
      ctx
    );
    expect(specRec.status).toBe(200);
    const specJson = (await specRec.json()) as {
      ok: boolean;
      error?: string;
      builds?: Record<string, { parts: Record<string, ComponentItem | null> }>;
    };
    expect(specJson.ok, specJson.error).toBe(true);
    const valParts = specJson.builds!.value.parts;
    expect(valParts.monitor).toBeUndefined();
    expect(valParts.cpu!.specs.socket).toBe('AM5');
    expect(Number(valParts.cpu!.specs.cores)).toBeGreaterThanOrEqual(8);
    expect(valParts.mobo!.specs.has_wifi).toBe(true);
    expect(Number(valParts.gpu!.specs.vram_gb)).toBeGreaterThanOrEqual(12);
    expect(Number(valParts.ssd!.specs.gb)).toBeGreaterThanOrEqual(1000);
    expect(String(valParts.case!.specs.color).toLowerCase()).toBe('белый');
    for (const part of Object.values(valParts)) {
      if (part) expect(['compday', 'dns']).toContain(part.store_id);
    }

    // 7. include_monitor: true with monitor spec filters + joint budget fit
    const monRec = await worker.fetch(
      new Request(`${base}/api/recommend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          budget: 210000,
          profile: 'gaming',
          resolution: '1440p',
          target_hz: 144,
          city: 'ekb',
          store_filter: 'compday,kns',
          include_monitor: true,
          spec_filters: {
            monitor: {
              panel_type: { kind: 'enum', values: ['ips'] },
              refresh_hz: { kind: 'range', min: 144 },
            },
          },
        }),
      }),
      env,
      ctx
    );
    expect(monRec.status).toBe(200);
    const monJson = (await monRec.json()) as {
      ok: boolean;
      error?: string;
      builds?: Record<
        string,
        {
          total_price: number;
          parts: Record<string, ComponentItem | null>;
          diagnostics: { errors: unknown[]; warnings: Array<{ code: string }> };
          cart_plans: unknown[];
        }
      >;
    };
    expect(monJson.ok, monJson.error).toBe(true);
    const monBuild = monJson.builds!.value;
    expect(monBuild.parts.monitor).toBeTruthy();
    expect(String(monBuild.parts.monitor!.specs.panel_type).toUpperCase()).toContain('IPS');
    expect(Number(monBuild.parts.monitor!.specs.refresh_hz)).toBeGreaterThanOrEqual(144);
    expect(monBuild.total_price).toBeLessThanOrEqual(210000);
    expect(monBuild.diagnostics.errors.length).toBe(0);
    expect(monBuild.cart_plans.length).toBeGreaterThanOrEqual(1);

    // 8. Monitor store fallback warning when selected store ('regard') has 0 monitors
    const regardMonRec = await worker.fetch(
      new Request(`${base}/api/recommend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          budget: 220000,
          profile: 'gaming',
          resolution: '1080p',
          city: 'ekb',
          store_filter: 'regard',
          include_monitor: true,
        }),
      }),
      env,
      ctx
    );
    expect(regardMonRec.status).toBe(200);
    const regardMonJson = (await regardMonRec.json()) as {
      ok: boolean;
      error?: string;
      meta: { monitor_store_fallback?: boolean };
      builds?: Record<string, { parts: Record<string, ComponentItem | null>; diagnostics: { warnings: Array<{ code: string }> } }>;
    };
    expect(regardMonJson.ok, regardMonJson.error).toBe(true);
    expect(regardMonJson.meta.monitor_store_fallback).toBe(true);
    expect(regardMonJson.builds!.value.parts.monitor).toBeTruthy();
    expect(regardMonJson.builds!.value.diagnostics.warnings.some((w) => w.code === 'MONITOR_STORE_FALLBACK')).toBe(true);

    // 9. Swap candidates & evaluate support monitor slot
    const partIds: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(monBuild.parts)) partIds[k] = v ? v.id : null;
    const swapMonRes = await worker.fetch(
      new Request(`${base}/api/swap-candidates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request: { budget: 210000, profile: 'gaming', resolution: '1440p', store_filter: 'compday,kns', include_monitor: true },
          part_ids: partIds,
          category: 'monitor',
        }),
      }),
      env,
      ctx
    );
    expect(swapMonRes.status).toBe(200);
    const swapMonJson = (await swapMonRes.json()) as { ok: boolean; category: string; items: Array<ComponentItem & { compat: { compatible: boolean } }> };
    expect(swapMonJson.ok).toBe(true);
    expect(swapMonJson.category).toBe('monitor');
    expect(swapMonJson.items.length).toBeGreaterThan(10);

    const evalRes = await worker.fetch(
      new Request(`${base}/api/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request: { budget: 210000, profile: 'gaming', resolution: '1440p', include_monitor: true },
          part_ids: partIds,
        }),
      }),
      env,
      ctx
    );
    expect(evalRes.status).toBe(200);
    const evalJson = (await evalRes.json()) as { ok: boolean; build: { parts: { monitor?: ComponentItem | null } } };
    expect(evalJson.ok).toBe(true);
    expect(evalJson.build.parts.monitor?.id).toBe(monBuild.parts.monitor!.id);

    // 10. Direct specFilters helper checks
    const facetsSelf = extractBuilderSpecFacets({ cpu: compJson.items });
    expect(facetsSelf.cpu.fields.length).toBeGreaterThan(3);
    expect(
      matchesItemSpecFilters(valParts.cpu!, {
        socket: { kind: 'enum', values: ['AM5'] },
        cores: { kind: 'range', min: 8 },
      })
    ).toBe(true);
    expect(
      matchesItemSpecFilters(valParts.cpu!, {
        socket: { kind: 'enum', values: ['LGA1700'] },
      })
    ).toBe(false);

    clearD1QuotaBlock();
  });

  it('eliminates redundant D1 writes: empty syncs, duplicate history, <50 RUB jitter, admin auto-refresh flush, and quota-blocked cron/writes', async () => {
    clearD1QuotaBlock();

    const executedSql: string[] = [];
    let currentOfferPrice = 50000;
    let currentCatalogPrice = 50000;
    let currentOffersCount = 1;
    let currentDropRub = 1000;
    let currentSpreadRub = 0;
    let latestHistMin = 50000;
    let latestHistMax = 50000;
    let latestHistOffers = 1;
    let latestHistStore = 'compday';
    let histWriteCount = 0;
    let catalogUpdateCount = 0;
    let cacheDeleteCount = 0;

    const makeRes = (rows: Array<Record<string, unknown>>, changes = 0) => ({
      results: rows,
      success: true,
      meta: {
        duration: 1,
        size_after: 1_048_576,
        rows_read: rows.length,
        rows_written: changes,
        last_row_id: 0,
        changed_db: changes > 0,
        changes,
        served_by_colo: 'FRA',
      },
    });

    const handleSql = (sql: string, args: unknown[]) => {
      const q = sql.trim();
      executedSql.push(q);

      if (q.includes('FROM store_offers WHERE item_id IN')) {
        return makeRes([
          {
            item_id: 'gpu_test_1',
            store_id: 'compday',
            store_name: 'CompDay',
            price: currentOfferPrice,
            url: 'https://example.com/1',
          },
        ]);
      }
      if (q.includes('MAX(day_key) AS last_day') && q.includes('FROM price_history')) {
        return makeRes([
          {
            item_id: 'gpu_test_1',
            last_day: '2026-12-12',
            min_price: latestHistMin,
            max_price: latestHistMax,
            best_store_id: latestHistStore,
            offer_count: latestHistOffers,
          },
        ]);
      }
      if (q.includes('MIN(min_price) AS min_90d') && q.includes('FROM price_history')) {
        const med = currentOfferPrice + 1020; // +20 RUB jitter when price = 50000 vs currentDropRub = 1000
        return makeRes([{ item_id: 'gpu_test_1', min_90d: 48000, max_90d: 55000, median_90d: med }]);
      }
      if (q.includes('SELECT id, best_price, best_store_id')) {
        return makeRes([
          {
            id: 'gpu_test_1',
            best_price: currentCatalogPrice,
            best_store_id: 'compday',
            best_url: 'https://example.com/1',
            offers_count: currentOffersCount,
            in_stock: 1,
            store_spread_rub: currentSpreadRub,
            history_drop_rub: currentDropRub,
          },
        ]);
      }
      if (q.startsWith('INSERT INTO price_history')) {
        histWriteCount += 1;
        latestHistMin = Number(args[2]);
        latestHistMax = Number(args[4]);
        latestHistStore = String(args[5]);
        latestHistOffers = Number(args[7]);
        return makeRes([], 1);
      }
      if (q.startsWith('UPDATE catalog_items SET')) {
        catalogUpdateCount += 1;
        currentCatalogPrice = Number(args[0]);
        return makeRes([], 1);
      }
      if (q.startsWith('DELETE FROM catalog_cache')) {
        cacheDeleteCount += 1;
        return makeRes([], 1);
      }
      if (q.includes('FROM price_alerts pa')) {
        return makeRes([]);
      }
      return makeRes([]);
    };

    const mockDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        const st = {
          bind(...vals: unknown[]) {
            boundArgs = vals;
            return st;
          },
          async all() {
            return handleSql(sql, boundArgs);
          },
          async run() {
            return handleSql(sql, boundArgs);
          },
          async first(col?: string) {
            const r = handleSql(sql, boundArgs);
            const row = r.results[0] as Record<string, unknown> | undefined;
            if (!row) return null;
            return col ? row[col] : row;
          },
          async raw() {
            return [];
          },
        };
        return st as unknown as D1PreparedStatement;
      },
      async batch(stmts: D1PreparedStatement[]) {
        return Promise.all(stmts.map((s) => s.all()));
      },
    } as unknown as D1Database;

    // 1. Empty onlyItemIds performs 0 SQL queries and 0 writes
    const emptyRes = await recordDailyHistoryAndEvaluateAlerts(mockDb, undefined, undefined, []);
    expect(emptyRes).toEqual({ snapshots_written: 0, catalog_updated: 0, alerts_triggered: 0 });
    expect(executedSql.length).toBe(0);

    // 2. Unchanged price skips INSERT INTO price_history AND <50 RUB drop jitter skips UPDATE catalog_items & cache invalidation
    const noopRes = await recordDailyHistoryAndEvaluateAlerts(mockDb, undefined, undefined, ['gpu_test_1']);
    expect(noopRes.snapshots_written).toBe(0);
    expect(noopRes.catalog_updated).toBe(0);
    expect(histWriteCount).toBe(0);
    expect(catalogUpdateCount).toBe(0);
    expect(cacheDeleteCount).toBe(0);

    // 3. Direct refreshMaterializedCatalogStats with <50 RUB jitter skips UPDATE & cache delete
    const noUpdateCnt = await refreshMaterializedCatalogStats(mockDb, ['gpu_test_1']);
    expect(noUpdateCnt).toBe(0);
    expect(catalogUpdateCount).toBe(0);
    expect(cacheDeleteCount).toBe(0);

    // 4. Real price change writes 1 price_history point + 1 catalog_items update + 1 cache invalidation
    currentOfferPrice = 47000;
    const changedRes = await recordDailyHistoryAndEvaluateAlerts(mockDb, undefined, undefined, ['gpu_test_1']);
    expect(changedRes.snapshots_written).toBe(1);
    expect(changedRes.catalog_updated).toBe(1);
    expect(histWriteCount).toBe(1);
    expect(catalogUpdateCount).toBe(1);
    expect(cacheDeleteCount).toBe(1);

    // 5. Quota-blocked scheduled() and public write routes short-circuit with 0 D1 calls
    let d1CallsWhenBlocked = 0;
    const spyStmt = {
      bind() { return spyStmt; },
      async all() { d1CallsWhenBlocked += 1; return makeRes([]); },
      async first() { d1CallsWhenBlocked += 1; return null; },
      async run() { d1CallsWhenBlocked += 1; return makeRes([]); },
    };
    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const full = path.join(staticRoot, u.pathname.replace(/^\/+/, ''));
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    const blockedEnv = {
      DB: {
        prepare() { d1CallsWhenBlocked += 1; return spyStmt; },
        async batch() { d1CallsWhenBlocked += 1; return []; },
      },
      ASSETS: mockAssets,
      PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
    } as unknown as Env;
    const fakeCtx = { waitUntil(p: Promise<unknown>) { void p; }, passThroughOnException() {} } as unknown as ExecutionContext;

    markD1QuotaBlocked(new Error("D1_ERROR: exceeded D1's free tier daily row write limit"));
    await worker.scheduled({ scheduledTime: Date.now(), cron: '0 4 * * *', noRetry() {} } as ScheduledController, blockedEnv, fakeCtx);
    expect(d1CallsWhenBlocked).toBe(0);

    for (const [reqUrl, body] of [
      ['https://konfig-search.otahaku082.workers.dev/api/builds', { title: 'Test', part_ids: { cpu: 'cpu_r5_7500f' } }],
      ['https://konfig-search.otahaku082.workers.dev/api/garage', { owner: 'usr_test_1', name: 'RTX 4070', category: 'gpu' }],
      ['https://konfig-search.otahaku082.workers.dev/api/alerts', { owner: 'usr_test_1', item_id: 'gpu_rtx_4060_8g', target_price: 25000 }],
    ] as const) {
      const r = await worker.fetch(
        new Request(reqUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        blockedEnv,
        fakeCtx
      );
      expect(r.status).toBe(503);
    }
    expect(d1CallsWhenBlocked).toBe(0);

    // 6. GET /api/admin/overview does NOT force-flush telemetry on consecutive auto-refreshes while still merging live deltas
    clearD1QuotaBlock();
    const ownerToken = 'test_owner_secret_token_beta_00112233445566778899aabbccddeeff';
    const ownerHash = await sha256Hex(ownerToken);
    let telemetryFlushWrites = 0;
    const storedHourly = new Map<string, Record<string, unknown>>();
    const adminOverviewDb = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        const st = {
          bind(...vals: unknown[]) {
            boundArgs = vals;
            return st;
          },
          async all() {
            if (sql.includes('INSERT INTO server_telemetry_hourly')) {
              telemetryFlushWrites += 1;
              const [day_utc, hour_utc, requests, d1_queries, rows_read, rows_written, cache_hits, snapshot_hits, d1_hits, errors_4xx, errors_5xx, quota_blocks, total_ms, max_ms, updated_at] = boundArgs;
              const k = `${day_utc}|${hour_utc}`;
              const prev = storedHourly.get(k);
              if (!prev) {
                storedHourly.set(k, { day_utc, hour_utc, requests, d1_queries, rows_read, rows_written, cache_hits, snapshot_hits, d1_hits, errors_4xx, errors_5xx, quota_blocks, total_ms, max_ms, updated_at });
              } else {
                prev.requests = Number(prev.requests) + Number(requests);
                prev.d1_queries = Number(prev.d1_queries) + Number(d1_queries);
                prev.rows_read = Number(prev.rows_read) + Number(rows_read);
                prev.rows_written = Number(prev.rows_written) + Number(rows_written);
              }
            } else if (sql.includes('INSERT INTO server_telemetry_routes')) {
              telemetryFlushWrites += 1;
            }
            if (sql.includes('SELECT * FROM server_telemetry_hourly')) {
              return makeRes([...storedHourly.values()]);
            }
            if (sql.includes('FROM admin_devices')) {
              return makeRes([{ id: 'owner_primary', label: 'Owner', role: 'owner', is_owner: 1, user_agent: '', last_ip: '', last_city: '', created_at: 1, last_seen_at: 1 }]);
            }
            return makeRes([]);
          },
          async run() { return makeRes([], 1); },
          async first() { return null; },
          async raw() { return []; },
        };
        return st as unknown as D1PreparedStatement;
      },
      async batch(stmts: D1PreparedStatement[]) {
        return Promise.all(stmts.map((s) => s.all()));
      },
    } as unknown as D1Database;

    const overviewEnv = {
      DB: adminOverviewDb,
      ASSETS: mockAssets,
      PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
      ADMIN_OWNER_TOKEN_HASH: ownerHash,
      ADMIN_OWNER_LABEL: 'Owner Test',
    } as unknown as Env;

    const actRes = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: ownerToken }),
      }),
      overviewEnv,
      fakeCtx
    );
    const cookie = (actRes.headers.get('Set-Cookie') || '').split(';')[0];

    // Prime telemetry flush interval
    await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/cities?q=москва'), overviewEnv, fakeCtx);
    await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/admin/overview?range=24h', { headers: { Cookie: cookie } }), overviewEnv, fakeCtx);
    const writesAfterFirst = telemetryFlushWrites;

    // Trigger a small request & reload overview immediately (simulating 15s auto-refresh): 0 D1 telemetry writes, merged in memory!
    await worker.fetch(new Request('https://konfig-search.otahaku082.workers.dev/api/cities?q=казань'), overviewEnv, fakeCtx);
    const secondOver = await worker.fetch(
      new Request('https://konfig-search.otahaku082.workers.dev/api/admin/overview?range=24h', { headers: { Cookie: cookie } }),
      overviewEnv,
      fakeCtx
    );
    expect(secondOver.status).toBe(200);
    const secondJson = (await secondOver.json()) as { today_utc: { requests: number }; recent_requests: Array<{ route: string }> };
    expect(telemetryFlushWrites).toBe(writesAfterFirst);
    expect(secondJson.today_utc.requests).toBeGreaterThanOrEqual(2);
    expect(secondJson.recent_requests.some((r) => r.route === '/api/cities')).toBe(true);

    clearD1QuotaBlock();
  });

  it('picks RTX PRO 6000 96GB + flagship CPU in local_ai/workstation max_perf unlimited and RTX 5090 + 9950X3D in gaming while preserving anti-bottleneck guardrails', async () => {
    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    markD1QuotaBlocked(new Error("D1_ERROR: exceeded D1's free tier daily row read limit."));
    const env = {
      DB: {} as D1Database,
      ASSETS: mockAssets,
      PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
      BOT_USERNAME: '',
    } as unknown as Env;
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const base = 'https://konfig-search.otahaku082.workers.dev';

    type RecBuild = {
      total_price: number;
      diagnostics: {
        balance_index: number;
        cpu_gpu_status: string;
        errors: Array<{ code: string }>;
      };
      parts: Record<PcCategory, ComponentItem | null>;
      benchmarks: {
        llm_benchmarks?: Array<{ model: string; tok_s: number; fit_level: string }>;
      };
    };

    const callRecommend = async (payload: Record<string, unknown>) => {
      const res = await worker.fetch(
        new Request(`${base}/api/recommend`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        env,
        ctx
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as { ok: boolean; error?: string; builds?: Record<string, RecBuild> };
      expect(json.ok, json.error || 'recommend failed').toBe(true);
      return json.builds!;
    };

    // 1. local_ai + unlimited + max_perf (all stores, unpinned)
    const aiBuilds = await callRecommend({
      budget: 0,
      budget_unlimited: true,
      profile: 'local_ai',
      ai_focus: 'llm',
      prefer_cuda: true,
      city: 'moscow',
      store_filter: 'all',
    });
    const aiMax = aiBuilds.max_perf;
    expect(aiMax.parts.gpu).toBeTruthy();
    expect(aiMax.parts.gpu!.name).toMatch(/rtx\s*pro\s*6000/i);
    expect(aiMax.parts.gpu!.name).not.toMatch(/server\s+edition/i);
    expect(Number(aiMax.parts.gpu!.specs.vram_gb)).toBe(96);
    expect(aiMax.parts.cpu).toBeTruthy();
    expect(computeRawComponentScore(aiMax.parts.cpu!).raw_score).toBeGreaterThanOrEqual(65000);
    expect(Number(aiMax.parts.ram?.specs.gb ?? 0)).toBeGreaterThanOrEqual(128);
    expect(Number(aiMax.parts.psu?.specs.wattage ?? 0)).toBeGreaterThanOrEqual(1300);
    expect(aiMax.diagnostics.errors).toEqual([]);
    expect(aiMax.diagnostics.balance_index).toBe(100);
    expect(aiMax.diagnostics.cpu_gpu_status).toBe('Флагманская связка без ботлнека');
    const llmList = aiMax.benchmarks.llm_benchmarks || [];
    const llm70q4 = llmList.find((m) => m.model.includes('70B') && m.model.includes('Q4'));
    const llm70q8 = llmList.find((m) => m.model.includes('70B') && m.model.includes('Q8'));
    expect(llm70q4?.fit_level).toBe('full');
    expect(llm70q8?.fit_level).toBe('full');

    // 2. Store-filtered local_ai unlimited across stores carrying desktop RAM (compday, compday+kns, compday+dns)
    for (const sf of ['compday', 'compday,kns', 'compday,dns'] as const) {
      const allowed = parseStoreFilterSet(sf)!;
      const sfBuilds = await callRecommend({
        budget: 0,
        budget_unlimited: true,
        profile: 'local_ai',
        prefer_cuda: true,
        city: 'moscow',
        store_filter: sf,
      });
      const b = sfBuilds.max_perf;
      expect(b.diagnostics.errors, `Errors in ${sf}`).toEqual([]);
      expect(b.parts.gpu!.name).toMatch(/rtx\s*pro\s*6000/i);
      expect(Number(b.parts.gpu!.specs.vram_gb)).toBe(96);
      expect(computeRawComponentScore(b.parts.cpu!).raw_score).toBeGreaterThanOrEqual(65000);
      for (const part of Object.values(b.parts)) {
        if (part) expect(allowed.has(part.store_id.toLowerCase())).toBe(true);
      }
    }

    // 3. gaming + unlimited + max_perf keeps consumer flagship RTX 5090 + 9950X3D (not RTX PRO 6000 / 128GB RAM)
    const gamingBuilds = await callRecommend({
      budget: 0,
      budget_unlimited: true,
      profile: 'gaming',
      resolution: '4k',
      city: 'moscow',
      store_filter: 'all',
    });
    const gameMax = gamingBuilds.max_perf;
    expect(gameMax.parts.gpu?.id).toBe('gpu_rtx_5090');
    expect(gameMax.parts.cpu?.id).toBe('cpu_r9_9950x3d');
    expect(Number(gameMax.parts.ram?.specs.gb ?? 0)).toBeLessThanOrEqual(64);
    expect(gameMax.diagnostics.errors).toEqual([]);
    expect(gameMax.diagnostics.balance_index).toBe(100);

    // 4. workstation + unlimited + max_perf picks active RTX PRO 6000 96GB + flagship CPU
    const wsBuilds = await callRecommend({
      budget: 0,
      budget_unlimited: true,
      profile: 'workstation',
      work_focus: '3d',
      city: 'moscow',
      store_filter: 'all',
    });
    const wsMax = wsBuilds.max_perf;
    expect(wsMax.parts.gpu!.name).toMatch(/rtx\s*pro\s*6000/i);
    expect(Number(wsMax.parts.gpu!.specs.vram_gb)).toBe(96);
    expect(computeRawComponentScore(wsMax.parts.cpu!).raw_score).toBeGreaterThanOrEqual(65000);
    expect(wsMax.diagnostics.errors).toEqual([]);
    expect(wsMax.diagnostics.balance_index).toBe(100);

    // 5. Anti-bottleneck guardrails remain strict in both directions (weak CPU + strong GPU, flagship CPU + entry GPU in gaming)
    const snapCat = await loadPcBuilderCatalogFromSnapshot(mockAssets, 'all');
    const gameReq = parseUserRequest({ budget: 250000, profile: 'gaming', resolution: '1440p' });
    const weakCpuPair = {
      cpu: snapCat.byId.get('cpu_celeron_g5905')!,
      gpu: snapCat.byId.get('gpu_rtx_5070')!,
      mobo: snapCat.byId.get('mobo_h610m_ddr4')!,
      ram: snapCat.byId.get('ram_ddr4_32_2x16')!,
      ssd: snapCat.byId.get('ssd_1tb_nvme')!,
      psu: snapCat.byId.get('psu_850w_gold_atx3')!,
      cooler: snapCat.byId.get('cooler_ag400')!,
      case: snapCat.byId.get('case_cc550_mesh')!,
    };
    const [weakErrs] = auditBuild(weakCpuPair, gameReq);
    expect(weakErrs.some((e) => e.code === 'CPU_GPU_IMBALANCE')).toBe(true);

    const overkillCpuEntryGpu = {
      cpu: snapCat.byId.get('cpu_r9_9950x3d')!,
      gpu: snapCat.byId.get('gpu_rtx_4060_8g')!,
      mobo: snapCat.byId.get('mobo_x870e_wifi')!,
      ram: snapCat.byId.get('ram_ddr5_32_6000')!,
      ssd: snapCat.byId.get('ssd_1tb_nvme')!,
      psu: snapCat.byId.get('psu_850w_gold_atx3')!,
      cooler: snapCat.byId.get('cooler_aio_360')!,
      case: snapCat.byId.get('case_lancool_216')!,
    };
    const [overErrs] = auditBuild(overkillCpuEntryGpu, gameReq);
    expect(overErrs.some((e) => e.code === 'CPU_GPU_IMBALANCE')).toBe(true);

    clearD1QuotaBlock();
  });

  it('powers step-by-step Configurator normalization, partial audit, candidate filtering, evaluation & autocomplete', async () => {
    // 1. Socket & form-factor normalizations
    expect(normalizeSocket('Socket AM5')).toBe('AM5');
    expect(normalizeSocket('LGA 1151-v2')).toBe('LGA1151V2');
    expect(coolerSupportsSocket(['AM4', 'LGA115x', 'AM5'], 'LGA1151-V2')).toBe(true);
    expect(coolerSupportsSocket(['LGA1700'], 'AM5')).toBe(false);
    expect(normalizeFormFactor('ITX')).toBe('MINIITX');
    expect(normalizeFormFactor('Micro-ATX')).toBe('MATX');

    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    markD1QuotaBlocked('configurator test via snapshot');
    const env = { ASSETS: mockAssets, DB: {} as D1Database } as never;
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    const postJson = async (pathname: string, body: unknown) => {
      const res = await worker.fetch(
        new Request(`https://konfig.test${pathname}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        env,
        ctx
      );
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };

    // 2. Load CPU candidates sorted by benefit_desc across full catalog
    const cpuCand = await postJson('/api/configurator/candidates', {
      category: 'cpu',
      selected_ids: {},
      sort: 'benefit_desc',
      only_compatible: true,
      limit: 20,
    });
    expect(cpuCand.status).toBe(200);
    expect(cpuCand.data.ok).toBe(true);
    const cpuCounts = cpuCand.data.counts as { total: number; compatible: number };
    expect(cpuCounts.total).toBeGreaterThan(200);
    const cpuItems = cpuCand.data.items as Array<ComponentItem & { analytics: { benefit: number }; compatibility: { status: string } }>;
    expect(cpuItems.length).toBe(20);
    expect(cpuItems[0].analytics.benefit).toBeGreaterThanOrEqual(cpuItems[1].analytics.benefit);

    // 3. Pick an AM5 CPU without iGPU (Ryzen 5 7500F) and check mobo compatibility filtering
    const evalCpuOnly = await postJson('/api/configurator/evaluate', {
      city: 'moscow',
      part_ids: { cpu: 'cpu_r5_7500f' },
    });
    expect(evalCpuOnly.status).toBe(200);
    const cpuProgress = evalCpuOnly.data.progress as { required_filled: number; required_total: number; needs_gpu: boolean };
    expect(cpuProgress.required_filled).toBe(1);
    expect(cpuProgress.needs_gpu).toBe(true);
    expect(cpuProgress.required_total).toBe(8);

    const moboCompat = await postJson('/api/configurator/candidates', {
      category: 'mobo',
      selected_ids: { cpu: 'cpu_r5_7500f' },
      only_compatible: true,
      limit: 40,
    });
    expect(moboCompat.status).toBe(200);
    const compatMobos = moboCompat.data.items as ComponentItem[];
    expect(compatMobos.length).toBeGreaterThan(0);
    expect(compatMobos.every((m) => normalizeSocket(m.specs.socket) === 'AM5')).toBe(true);
    expect((moboCompat.data.counts as { incompatible: number }).incompatible).toBeGreaterThan(100);

    // Turning off only_compatible exposes incompatible motherboards tagged with error reason
    const moboAll = await postJson('/api/configurator/candidates', {
      category: 'mobo',
      selected_ids: { cpu: 'cpu_r5_7500f' },
      only_compatible: false,
      spec_filters: { socket: { kind: 'enum', values: ['lga1700'] } },
      limit: 10,
    });
    const lgaMobos = moboAll.data.items as Array<ComponentItem & { compatibility: { status: string; reason: string } }>;
    expect(lgaMobos.length).toBeGreaterThan(0);
    expect(lgaMobos[0].compatibility.status).toBe('incompatible');
    expect(lgaMobos[0].compatibility.reason).toContain('AM5');

    // 4. HDD slot candidates & dynamic spec facets
    const hddCand = await postJson('/api/configurator/candidates', {
      category: 'hdd',
      selected_ids: { cpu: 'cpu_r5_7500f' },
      limit: 10,
    });
    expect(hddCand.status).toBe(200);
    const hddItems = hddCand.data.items as ComponentItem[];
    expect(hddItems.length).toBeGreaterThan(0);

    // 5. Partial build evaluation with CPU + GPU + HDD computes balance, benchmarks & HDD in cart plans
    const evalPair = await postJson('/api/configurator/evaluate', {
      city: 'moscow',
      part_ids: {
        cpu: 'cpu_r5_7500f',
        gpu: 'gpu_rtx_5070',
        hdd: hddItems[0].id,
      },
    });
    expect(evalPair.status).toBe(200);
    const pairTel = evalPair.data.telemetry as { balance: { score: number; status: string } | null; peak_power_w: number };
    expect(pairTel.balance).not.toBeNull();
    expect(pairTel.balance!.score).toBeGreaterThan(50);
    expect(pairTel.peak_power_w).toBeGreaterThan(250);
    expect((evalPair.data.benchmarks as { games_by_res?: Record<string, unknown[]> })?.games_by_res?.['1440p']?.length).toBeGreaterThan(0);
    expect((evalPair.data.pricing as { cart_plans?: unknown[] })?.cart_plans?.length).toBeGreaterThan(0);

    // 6. Audit partial mismatches directly (socket, DDR, GPU length, AIO radiator, PSU wattage)
    const snapCat = await loadPcBuilderCatalogFromSnapshot(mockAssets, 'all');
    const mismatchAudit = auditPartialBuild({
      cpu: hydrateConfiguratorPart(snapCat.byId.get('cpu_r5_7500f')!),
      mobo: hydrateConfiguratorPart(snapCat.byId.get('mobo_h610m_ddr4')!),
      ram: hydrateConfiguratorPart(snapCat.byId.get('ram_ddr5_32_6000')!),
      gpu: { ...hydrateConfiguratorPart(snapCat.byId.get('gpu_rtx_5090')!), specs: { ...snapCat.byId.get('gpu_rtx_5090')!.specs, length_mm: 360, tdp: 575, needs_12vhpwr: true } },
      cooler: { ...hydrateConfiguratorPart(snapCat.byId.get('cooler_aio_360')!), specs: { ...snapCat.byId.get('cooler_aio_360')!.specs, radiator_mm: 360 } },
      case: { ...hydrateConfiguratorPart(snapCat.byId.get('case_cc550_mesh')!), specs: { ...snapCat.byId.get('case_cc550_mesh')!.specs, max_gpu_length_mm: 310, supported_radiators: [240] } },
      psu: { ...hydrateConfiguratorPart(snapCat.byId.get('psu_850w_gold_atx3')!), specs: { ...snapCat.byId.get('psu_850w_gold_atx3')!.specs, wattage: 500, has_12vhpwr: false } },
    });
    expect(mismatchAudit.errors.some((e) => e.code === 'SOCKET_MISMATCH')).toBe(true);
    expect(mismatchAudit.errors.some((e) => e.code === 'RAM_TYPE_MISMATCH')).toBe(true);
    expect(mismatchAudit.errors.some((e) => e.code === 'GPU_LENGTH')).toBe(true);
    expect(mismatchAudit.errors.some((e) => e.code === 'RADIATOR_FIT')).toBe(true);
    expect(mismatchAudit.errors.some((e) => e.code === 'PSU_UNDERPOWERED')).toBe(true);

    // Direct store-filtered queryConfiguratorCandidates check
    const dnsCpus = queryConfiguratorCandidates(
      await (async () => (await import('../src/snapshotFallback')).loadConfiguratorCategoryFromSnapshot(mockAssets, 'cpu', 'all'))(),
      {},
      { category: 'cpu', store_filter: 'dns,compday', sort: 'benefit_desc', only_compatible: true, limit: 15 }
    );
    expect(dnsCpus.items.length).toBeGreaterThan(0);
    expect(dnsCpus.items.every((c) => ['dns', 'compday'].includes(c.store_id))).toBe(true);

    // 7. Auto-complete via /api/recommend works with a non-canonical full-catalog AM5 mobo pinned
    const autoRes = await postJson('/api/recommend', {
      profile: 'gaming',
      budget_unlimited: true,
      city: 'moscow',
      pinned_ids: {
        cpu: 'cpu_r5_7500f',
        mobo: compatMobos[0].id,
      },
    });
    expect(autoRes.status).toBe(200);
    expect(autoRes.data.ok).toBe(true);
    const autoBuild = (autoRes.data.builds as Record<string, { parts: Record<string, ComponentItem | null>; diagnostics: { errors: unknown[] } }>).value;
    expect(autoBuild.parts.mobo?.id).toBe(compatMobos[0].id);
    expect(autoBuild.parts.psu?.id).toBeTruthy();
    expect(autoBuild.parts.case?.id).toBeTruthy();
    expect(autoBuild.diagnostics.errors).toEqual([]);

    // 8. Updated DNSight RAM catalog: Configurator carries 900+ desktop DIMM kits & filters out RDIMM/ECC server kits from consumer PC builder
    const ramCand = await postJson('/api/configurator/candidates', {
      category: 'ram',
      selected_ids: { mobo: 'mobo_x870e_wifi' },
      store_filter: 'dns',
      only_compatible: true,
      limit: 25,
    });
    expect(ramCand.status).toBe(200);
    expect(ramCand.data.ok).toBe(true);
    const ramCounts = ramCand.data.counts as { total: number; compatible: number };
    expect(ramCounts.total).toBeGreaterThan(900);
    expect(ramCounts.compatible).toBeGreaterThan(500);
    const ramItems = ramCand.data.items as Array<ComponentItem>;
    expect(ramItems.every((r) => String(r.specs.ram_type || '').toUpperCase() === 'DDR5')).toBe(true);
    expect(ramItems.every((r) => !r.specs.is_rdimm && !r.specs.is_sodimm)).toBe(true);

    const serverRdimmKit = hydrateConfiguratorPart({
      id: 'ram_test_rdimm',
      vertical: 'pc_parts',
      category: 'ram',
      name: 'Серверная оперативная память DDR5 RDIMM Kingston FURY Renegade Pro [KF556R36RBK4-128] 128 ГБ',
      brand: 'Kingston',
      mpn: 'KF556R36RBK4-128',
      tier: 4,
      is_trap: false,
      specs: { ram_type: 'DDR5', gb: 128, sticks: 4, mhz: 5600, form_factor: 'RDIMM', is_ecc: true },
      benchmarks: {},
      description: '',
      image_url: '',
      url: 'https://www.dns-shop.ru/product/test-rdimm/',
      price: 259999,
      store_id: 'dns',
      store: 'DNS',
      raw_title: 'Серверная оперативная память DDR5 RDIMM Kingston 128 ГБ',
      in_stock: true,
      verified_at: 1797160000,
      offers: [],
      overall_score: 75,
      value_index: 30,
    });
    const consumerUdimm96Kit = hydrateConfiguratorPart({
      id: 'ram_test_udimm_96',
      vertical: 'pc_parts',
      category: 'ram',
      name: 'Оперативная память DDR5 UDIMM G.Skill Trident Z5 RGB 96 ГБ [48 ГБ x 2 шт, 5600 МГц]',
      brand: 'G.Skill',
      mpn: 'F5-5600J4040D48GX2-TZ5RK',
      tier: 4,
      is_trap: false,
      specs: { ram_type: 'DDR5', gb: 96, sticks: 2, mhz: 5600, form_factor: 'DIMM' },
      benchmarks: {},
      description: '',
      image_url: '',
      url: 'https://www.dns-shop.ru/product/test-udimm/',
      price: 175999,
      store_id: 'dns',
      store: 'DNS',
      raw_title: 'Оперативная память DDR5 UDIMM G.Skill Trident Z5 RGB 96 ГБ',
      in_stock: true,
      verified_at: 1797160000,
      offers: [],
      overall_score: 75,
      value_index: 35,
    });
    expect(isEligibleExtraBuilderItem(serverRdimmKit)).toBe(false);
    expect(isEligibleExtraBuilderItem(consumerUdimm96Kit)).toBe(true);

    clearD1QuotaBlock();
  });

  it('supports auto_budget for CPU+GPU heatmap picks and emits zero middle-dot characters', async () => {
    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    markD1QuotaBlocked('auto_budget heatmap test via snapshot');
    const env = { ASSETS: mockAssets, DB: {} as D1Database } as never;
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    const postJson = async (pathname: string, body: unknown) => {
      const res = await worker.fetch(
        new Request(`https://konfig.test${pathname}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        env,
        ctx
      );
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };

    const hmRes = await worker.fetch(
      new Request('https://konfig.test/api/heatmap?store_filter=all&compact=1'),
      env,
      ctx
    );
    expect(hmRes.status).toBe(200);
    const hmData = (await hmRes.json()) as {
      ok: boolean;
      cpus: Array<{ id: string; name: string; price: number; raw_score: number }>;
      gpus: Array<{ id: string; name: string; price: number; raw_score: number }>;
      top_pairs: Array<{ cpu_id: string; gpu_id: string; pair_price: number; in_corridor: boolean }>;
    };
    expect(hmData.ok).toBe(true);
    const midDotRe = /[\u00B7\u2022\u2219\u22C5\u2027]/;
    expect(midDotRe.test(JSON.stringify(hmData))).toBe(false);

    const desktopCpuRe = /\b(ryzen\s+[3579]|core\s+i[3579]|core\s+ultra\s+[579])\b/i;
    const desktopGpuRe = /\b(rtx\s*[345]0[6789]0|rx\s*[679]0\d0|arc\s*b5\d0)\b/i;
    const desktopCpus = hmData.cpus.filter(
      (c) => desktopCpuRe.test(c.name) && Number(c.price) >= 15000 && Number(c.price) <= 95000
    );
    const desktopGpus = hmData.gpus.filter(
      (g) => desktopGpuRe.test(g.name) && Number(g.price) >= 70000 && Number(g.price) <= 450000
    );
    const desktopCpuIds = new Set(desktopCpus.map((c) => c.id));
    const desktopGpuIds = new Set(desktopGpus.map((g) => g.id));
    let highPair = hmData.top_pairs.find(
      (p) => desktopCpuIds.has(p.cpu_id) && desktopGpuIds.has(p.gpu_id) && p.pair_price > 120000 && p.in_corridor
    );
    if (!highPair) {
      outer: for (const cpu of desktopCpus) {
        for (const gpu of desktopGpus) {
          if (cpu.price + gpu.price > 120000 && evaluateCpuGpuBalance(cpu.raw_score, gpu.raw_score).in_corridor) {
            highPair = { cpu_id: cpu.id, gpu_id: gpu.id, pair_price: cpu.price + gpu.price, in_corridor: true };
            break outer;
          }
        }
      }
    }
    expect(highPair).toBeTruthy();
    if (!highPair) throw new Error('Expected balanced desktop highPair');
    expect(highPair.pair_price).toBeGreaterThan(120000);

    // 1. Raises low 80k budget automatically for a high-end CPU+GPU pair
    const raisedRes = await postJson('/api/recommend', {
      profile: 'gaming',
      resolution: '1440p',
      budget: 80000,
      auto_budget: true,
      city: 'moscow',
      pinned_ids: { cpu: highPair.cpu_id, gpu: highPair.gpu_id },
    });
    expect(raisedRes.status).toBe(200);
    expect(raisedRes.data.ok).toBe(true);
    const raisedMeta = raisedRes.data.meta as { auto_budget?: number | null; auto_budget_unlimited?: boolean };
    expect(Number(raisedMeta.auto_budget)).toBeGreaterThan(80000);
    const raisedBuilds = raisedRes.data.builds as Record<
      string,
      {
        total_price: number;
        budget_diff: number;
        parts: Record<string, ComponentItem | null>;
        diagnostics: { errors: unknown[] };
      }
    >;
    expect(raisedBuilds.value.parts.cpu?.id).toBe(highPair.cpu_id);
    expect(raisedBuilds.value.parts.gpu?.id).toBe(highPair.gpu_id);
    expect(raisedBuilds.value.budget_diff).toBeGreaterThanOrEqual(0);
    expect(raisedBuilds.value.diagnostics.errors).toEqual([]);
    expect(midDotRe.test(JSON.stringify(raisedRes.data))).toBe(false);

    // 2. Includes monitor allowance cleanly when include_monitor=true
    const monRes = await postJson('/api/recommend', {
      profile: 'gaming',
      resolution: '1440p',
      budget: 80000,
      include_monitor: true,
      auto_budget: true,
      city: 'moscow',
      pinned_ids: { cpu: highPair.cpu_id, gpu: highPair.gpu_id },
    });
    expect(monRes.status).toBe(200);
    expect(monRes.data.ok).toBe(true);
    const monBuilds = monRes.data.builds as typeof raisedBuilds;
    const monMeta = monRes.data.meta as { auto_budget?: number | null };
    expect(monBuilds.value.parts.monitor?.id).toBeTruthy();
    expect(monBuilds.value.budget_diff).toBeGreaterThanOrEqual(0);
    expect(Number(monMeta.auto_budget)).toBeGreaterThan(80000);

    // 3. Lowers an oversized 450k budget to match an entry-level pair
    const snapCat = await loadPcBuilderCatalogFromSnapshot(mockAssets, 'all');
    const cheapCpu = [...hmData.cpus]
      .filter((c) => desktopCpuRe.test(c.name) && Number(c.price) > 0 && Number(c.price) < 25000)
      .sort((a, b) => a.price - b.price)[0];
    const cheapGpu = hmData.gpus
      .filter((g) => cheapCpu && evaluateCpuGpuBalance(cheapCpu.raw_score, g.raw_score).in_corridor && cheapCpu.price + g.price < 75000)
      .sort((a, b) => a.price - b.price)[0];
    expect(cheapCpu).toBeTruthy();
    expect(cheapGpu).toBeTruthy();
    const loweredRes = await postJson('/api/recommend', {
      profile: 'gaming',
      resolution: '1080p',
      budget: 450000,
      auto_budget: true,
      city: 'moscow',
      pinned_ids: { cpu: cheapCpu.id, gpu: cheapGpu.id },
    });
    expect(loweredRes.status).toBe(200);
    expect(loweredRes.data.ok).toBe(true);
    const loweredMeta = loweredRes.data.meta as { auto_budget?: number | null };
    expect(Number(loweredMeta.auto_budget)).toBeGreaterThan(45000);
    expect(Number(loweredMeta.auto_budget)).toBeLessThan(250000);
    const loweredBuilds = loweredRes.data.builds as typeof raisedBuilds;
    expect(loweredBuilds.value.budget_diff).toBeGreaterThanOrEqual(0);

    // 4. Switches to auto_budget_unlimited when build total exceeds 1,000,000 RUB
    const ultraGpu: ComponentItem = {
      ...(snapCat.pcByCategory.gpu[0]!),
      id: 'gpu_ultra_1m_test',
      name: 'NVIDIA RTX PRO 6000 Blackwell 96GB Test',
      price: 1_250_000,
      specs: { ...(snapCat.pcByCategory.gpu[0]!.specs || {}), vram_gb: 96, has_cuda: true },
      in_stock: true,
      is_trap: false,
    };
    const ultraCat: Record<PcCategory, ComponentItem[]> = {
      ...snapCat.pcByCategory,
      gpu: [ultraGpu, ...snapCat.pcByCategory.gpu],
    };
    const ultraById = new Map(snapCat.byId);
    ultraById.set(ultraGpu.id, ultraGpu);
    const ultraCpu = snapCat.byId.get('cpu_r9_9950x3d') || snapCat.pcByCategory.cpu[0]!;
    const ultraReq = parseUserRequest({
      profile: 'local_ai',
      budget: 100000,
      auto_budget: true,
      city: 'moscow',
      pinned_ids: { cpu: ultraCpu.id, gpu: ultraGpu.id },
    });
    const ultraOut = solvePcBuilds(ultraCat, ultraById, ultraReq, null, []);
    expect(ultraOut.ok).toBe(true);
    const ultraMeta = ultraOut.meta as { auto_budget?: number | null; auto_budget_unlimited?: boolean };
    expect(ultraMeta.auto_budget_unlimited).toBe(true);
    expect(ultraMeta.auto_budget).toBeNull();

    clearD1QuotaBlock();
  });

  it('removes 45000 RUB lower budget limit and returns verified min_feasible_budget when budget is too low', async () => {
    const low20k = parseUserRequest({ budget: 20000, profile: 'gaming' });
    expect(low20k.budget).toBe(20000);
    expect(low20k.budget_unlimited).toBe(false);

    const low1k = parseUserRequest({ budget: 1000, profile: 'office' });
    expect(low1k.budget).toBe(1000);
    expect(low1k.budget_unlimited).toBe(false);

    const zeroReq = parseUserRequest({ budget: 0 });
    expect(zeroReq.budget_unlimited).toBe(true);
    expect(zeroReq.budget).toBe(UNLIMITED_BUDGET_RUB);

    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        return new Response(fs.readFileSync(full), { status: 200 });
      },
    } as unknown as Fetcher;

    const snapCat = await loadPcBuilderCatalogFromSnapshot(mockAssets, 'all');
    const snapMonitors = await loadMonitorsFromSnapshot(mockAssets, 'all');
    expect(snapMonitors.length).toBeGreaterThan(0);
    const midDotRe = /[\u00B7\u2022\u2219\u22C5\u2027]/;

    // 1. Gaming at 50,000 RUB returns exact min_feasible_budget and succeeds on re-solve
    const game50kReq = parseUserRequest({ budget: 50000, profile: 'gaming', resolution: '1080p', city: 'moscow' });
    const game50kRes = solvePcBuilds(snapCat.pcByCategory, snapCat.byId, game50kReq, null, snapMonitors);
    expect(game50kRes.ok).toBe(false);
    expect(midDotRe.test(String(game50kRes.error || ''))).toBe(false);
    const gameMeta = game50kRes.meta as { min_feasible_price?: number; min_feasible_budget?: number };
    expect(Number(gameMeta.min_feasible_price)).toBeGreaterThan(50000);
    expect(Number(gameMeta.min_feasible_budget)).toBeGreaterThan(50000);

    const gameFixReq = parseUserRequest({
      budget: Number(gameMeta.min_feasible_budget),
      profile: 'gaming',
      resolution: '1080p',
      city: 'moscow',
    });
    const gameFixRes = solvePcBuilds(snapCat.pcByCategory, snapCat.byId, gameFixReq, null, snapMonitors);
    expect(gameFixRes.ok).toBe(true);
    const gameFixBuilds = gameFixRes.builds as Record<string, { total_price: number; budget_diff: number }>;
    expect(gameFixBuilds.value.total_price).toBeLessThanOrEqual(Number(gameMeta.min_feasible_budget));
    expect(gameFixBuilds.value.budget_diff).toBeGreaterThanOrEqual(0);

    // 2. Office at 25,000 RUB returns exact min_feasible_budget and succeeds on re-solve
    const off25kReq = parseUserRequest({ budget: 25000, profile: 'office', city: 'moscow' });
    const off25kRes = solvePcBuilds(snapCat.pcByCategory, snapCat.byId, off25kReq, null, snapMonitors);
    expect(off25kRes.ok).toBe(false);
    expect(midDotRe.test(String(off25kRes.error || ''))).toBe(false);
    const offMeta = off25kRes.meta as { min_feasible_price?: number; min_feasible_budget?: number };
    expect(Number(offMeta.min_feasible_price)).toBeGreaterThan(25000);
    expect(Number(offMeta.min_feasible_budget)).toBeGreaterThan(25000);

    const offFixReq = parseUserRequest({
      budget: Number(offMeta.min_feasible_budget),
      profile: 'office',
      city: 'moscow',
    });
    const offFixRes = solvePcBuilds(snapCat.pcByCategory, snapCat.byId, offFixReq, null, snapMonitors);
    expect(offFixRes.ok).toBe(true);
    const offFixBuilds = offFixRes.builds as Record<string, { total_price: number }>;
    expect(offFixBuilds.value.total_price).toBeLessThanOrEqual(Number(offMeta.min_feasible_budget));

    // 3. include_monitor at 30,000 RUB respects 30k cap (no hidden 35k/45k floor)
    const mon30kReq = parseUserRequest({ budget: 30000, profile: 'office', include_monitor: true, city: 'moscow' });
    const mon30kRes = solvePcBuilds(snapCat.pcByCategory, snapCat.byId, mon30kReq, null, snapMonitors);
    expect(mon30kRes.ok).toBe(false);
    expect(midDotRe.test(String(mon30kRes.error || ''))).toBe(false);
    const monMeta = mon30kRes.meta as { min_feasible_budget?: number };
    expect(Number(monMeta.min_feasible_budget)).toBeGreaterThan(30000);
    if (snapMonitors.length > 0) {
      const monFixReq = parseUserRequest({
        budget: Number(monMeta.min_feasible_budget),
        profile: 'office',
        include_monitor: true,
        city: 'moscow',
      });
      const monFixRes = solvePcBuilds(snapCat.pcByCategory, snapCat.byId, monFixReq, null, snapMonitors);
      expect(monFixRes.ok).toBe(true);
      const monFixBuilds = monFixRes.builds as Record<string, { total_price: number }>;
      expect(monFixBuilds.value.total_price).toBeLessThanOrEqual(Number(monMeta.min_feasible_budget));
    }
  });

  it('caps Gaming Optimal RAM at 32GB, builds Upgrade Plan in Под апгрейд, enforces 11 categories, multi-branch Kamensk map, and SSR /', async () => {
    const staticRoot = path.resolve(process.cwd(), 'static');
    const mockAssets = {
      async fetch(input: RequestInfo | URL) {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, '');
        const full = path.join(staticRoot, rel);
        if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
        const headers: Record<string, string> = {};
        if (full.endsWith('.html')) headers['Content-Type'] = 'text/html; charset=utf-8';
        else if (full.endsWith('.json')) headers['Content-Type'] = 'application/json; charset=utf-8';
        return new Response(fs.readFileSync(full), { status: 200, headers });
      },
    } as unknown as Fetcher;

    // 1. Gaming 160,000 RUB: Optimal mode must NOT inflate to 64GB RAM; quiet_upgrade is "Под апгрейд" with upgrade_plan
    const snapCat = await loadPcBuilderCatalogFromSnapshot(mockAssets, 'all');
    const g160Req = parseUserRequest({ budget: 160000, profile: 'gaming', resolution: '1440p', city: 'kamensk' });
    const g160Res = solvePcBuilds(snapCat.pcByCategory, snapCat.byId, g160Req, null);
    expect(g160Res.ok).toBe(true);
    const builds = g160Res.builds as Record<
      string,
      {
        mode_title: string;
        parts: Record<string, ComponentItem | null>;
        upgrade_plan?: { summary: string; platform_strengths: string[]; steps: Array<{ category: string; target_name: string }> };
      }
    >;
    expect(builds.value.mode_title).toBe('Оптимальная');
    expect(Number(builds.value.parts.ram?.specs.gb ?? 16)).toBeLessThanOrEqual(32);
    expect(builds.quiet_upgrade.mode_title).toBe('Под апгрейд');
    expect(builds.quiet_upgrade.upgrade_plan).toBeDefined();
    expect(builds.quiet_upgrade.upgrade_plan!.summary.length).toBeGreaterThan(10);
    expect(builds.quiet_upgrade.upgrade_plan!.steps.length).toBeGreaterThan(0);

    // 2. Category prune verification across /api/meta & ALLOWED_CATALOG_CATEGORIES
    expect(ALLOWED_CATALOG_CATEGORIES.size).toBe(11);
    for (const removed of ['smartphone', 'tv', 'tablet', 'headset', 'keyboard', 'mouse', 'webcam', 'microphone']) {
      expect(ALLOWED_CATALOG_CATEGORIES.has(removed)).toBe(false);
    }

    markD1QuotaBlocked(new Error("D1_ERROR: exceeded D1's free tier daily row read limit."));
    try {
      const env = {
        DB: {} as D1Database,
        ASSETS: mockAssets,
        PUBLIC_BASE_URL: 'https://konfig-search.otahaku082.workers.dev',
        BOT_USERNAME: '',
      } as unknown as Env;
      const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
      const base = 'https://konfig-search.otahaku082.workers.dev';

      const metaRes = await worker.fetch(new Request(`${base}/api/meta?city=kamensk`), env, ctx);
      expect(metaRes.status).toBe(200);
      const metaJson = (await metaRes.json()) as { ok: boolean; counts: Record<string, number> };
      expect(metaJson.ok).toBe(true);
      for (const cat of Object.keys(metaJson.counts)) {
        expect(ALLOWED_CATALOG_CATEGORIES.has(cat)).toBe(true);
      }

      // 3. SSR HTML on GET / injects stats + boot JSON + 2GIS CSP without leftover <!--SSR placeholders
      const ssrRes = await worker.fetch(new Request(`${base}/`), env, ctx);
      expect(ssrRes.status).toBe(200);
      const csp = ssrRes.headers.get('Content-Security-Policy') || '';
      expect(csp).toContain('maps.2gis.com');
      expect(csp).toContain('basemaps.cartocdn.com');
      const ssrHtml = await ssrRes.text();
      expect(ssrHtml).not.toContain('<!--SSR_');
      expect(ssrHtml).toContain('id="ssr-boot-meta"');
      expect(ssrHtml).toContain('href="/?view=catalog&amp;cat=gpu"');
      expect(ssrHtml).toContain('Под апгрейд');
    } finally {
      clearD1QuotaBlock();
    }

    // 4. Multi-branch Kamensk DNS locations & updated Moscow pickup points in buildStoreMapPayload
    const locations = [
      { id: 'loc_dns_kmn_1', store_id: 'dns', city_id: 'kamensk', city_name: 'Каменск-Уральский', address: 'пр-т Победы, 65', hours: '10:00-21:00', lat: 56.4245, lon: 61.9015 },
      { id: 'loc_dns_kmn_2', store_id: 'dns', city_id: 'kamensk', city_name: 'Каменск-Уральский', address: 'ул. Суворова, 24', hours: '10:00-21:00', lat: 56.3908, lon: 61.9295 },
      { id: 'loc_dns_kmn_3', store_id: 'dns', city_id: 'kamensk', city_name: 'Каменск-Уральский', address: 'ул. Лермонтова, 83А', hours: '10:00-21:00', lat: 56.4274, lon: 61.8604 },
      { id: 'loc_compday_msk', store_id: 'compday', city_id: 'moscow', city_name: 'Москва', address: 'Сущёвский Вал, 5с20', hours: '10:00-20:00', lat: 55.7939, lon: 37.5933 },
    ];
    const sampleCpu = snapCat.pcByCategory.cpu.find((c) => c.offers.some((o) => o.store_id === 'dns')) || snapCat.pcByCategory.cpu[0];
    const mockMapDb = {
      prepare(sql: string) {
        const stmt = {
          bind() { return stmt; },
          async all() {
            if (sql.includes('FROM store_locations')) return { results: locations };
            if (sql.includes('FROM stores')) return { results: [{ id: 'dns', name: 'DNS', rating: 4.7, years_on_market: 25, warranty_note: 'Гарантия DNS' }] };
            if (sql.includes('FROM catalog_items')) {
              return {
                results: [{
                  id: sampleCpu.id,
                  vertical: sampleCpu.vertical,
                  category: sampleCpu.category,
                  name: sampleCpu.name,
                  brand: sampleCpu.brand,
                  mpn: sampleCpu.mpn,
                  tier: sampleCpu.tier,
                  specs_json: JSON.stringify(sampleCpu.specs),
                  benchmarks_json: JSON.stringify(sampleCpu.benchmarks),
                  description: sampleCpu.description,
                  best_price: sampleCpu.price,
                  best_store_id: 'dns',
                  best_store_name: 'DNS',
                  best_url: sampleCpu.url,
                  image_url: sampleCpu.image_url,
                  offers_count: 1,
                  in_stock: 1,
                  is_trap: 0,
                  overall_score: sampleCpu.overall_score || 50,
                  value_index: sampleCpu.value_index || 50,
                  store_spread_rub: 0,
                  store_spread_pct: 0,
                  history_drop_rub: 0,
                  history_drop_pct: 0,
                  min_90d: sampleCpu.price,
                  max_90d: sampleCpu.price,
                  median_90d: sampleCpu.price,
                  updated_at: 0,
                }],
              };
            }
            if (sql.includes('FROM store_offers')) {
              return {
                results: [{
                  item_id: sampleCpu.id,
                  store_id: 'dns',
                  store_name: 'DNS',
                  price: sampleCpu.price,
                  in_stock: 1,
                  url: sampleCpu.url,
                  raw_title: sampleCpu.name,
                  image_url: sampleCpu.image_url,
                  verified_at: 0,
                }],
              };
            }
            return { results: [] };
          },
        };
        return stmt;
      },
    } as unknown as D1Database;

    const kmnMap = (await buildStoreMapPayload(mockMapDb, {
      city_query: 'kamensk',
      part_ids: { cpu: sampleCpu.id },
      selected_offers: { cpu: 'dns' },
    })) as unknown as { ok: boolean; grand_total: number; total_items_price: number; markers: Array<{ store_id: string; address: string; is_branch?: boolean; branches_count?: number }> };
    expect(kmnMap.ok).toBe(true);
    const dnsPins = kmnMap.markers.filter((m) => m.store_id === 'dns');
    expect(dnsPins.length).toBe(3);
    expect(dnsPins.map((d) => d.address).sort()).toEqual(['пр-т Победы, 65', 'ул. Лермонтова, 83А', 'ул. Суворова, 24'].sort());
    expect(dnsPins.filter((d) => d.is_branch).length).toBe(2);
    expect(kmnMap.total_items_price).toBe(sampleCpu.price);
    expect(kmnMap.grand_total).toBe(sampleCpu.price);
  });
});
