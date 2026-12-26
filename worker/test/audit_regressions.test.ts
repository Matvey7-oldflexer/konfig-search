import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { computeBuildBenchmarks } from '../src/benchmarks';
import { clearD1QuotaBlock, markD1QuotaBlocked, workerCache } from '../src/cache';
import { selectBestCanonicalModel, validateCanonicalSpecs } from '../src/liveSync';
import { computeWeightedMedian90d } from '../src/priceStats';
import { parseSmartQuery } from '../src/search';
import { getFullProductProfileFromSnapshot, loadPcBuilderCatalogFromSnapshot } from '../src/snapshotFallback';
import { solvePcBuilds } from '../src/solver';
import { parseUserRequest, type ComponentItem } from '../src/types';
import { buildAuditCandidatesResponse, evaluateDeviceBundle, parseAuditListingInput } from '../src/v4Engine';
import { APP_VERSION, SCHEMA_MIGRATION_VERSION } from '../src/version';

function makeMockAssets(): Fetcher {
  const staticRoot = path.resolve(process.cwd(), 'static');
  return {
    async fetch(input: RequestInfo | URL) {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      const rel = u.pathname.replace(/^\/+/, '');
      const full = path.join(staticRoot, rel);
      if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
      return new Response(fs.readFileSync(full), { status: 200 });
    },
  } as unknown as Fetcher;
}

function makeMockD1(opts?: { quotaFailOnSelect?: boolean }) {
  const sessionRows = new Map<string, { token_hash: string; owner_key: string; created_at: number; last_seen_at: number; revoked_at: number }>();
  const garageRows: Array<Record<string, unknown>> = [];

  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...vals: unknown[]) {
          args = vals;
          return stmt;
        },
        async all() {
          if (opts?.quotaFailOnSelect) {
            throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.");
          }
          if (sql.includes('FROM user_sessions WHERE token_hash = ?')) {
            const row = sessionRows.get(String(args[0] || ''));
            return { results: row ? [row] : [], meta: { rows_read: 1, rows_written: 0 } };
          }
          if (sql.includes('FROM garage_items')) {
            const owner = String(args[0] || '');
            return { results: garageRows.filter((g) => g.owner_key === owner), meta: { rows_read: 1, rows_written: 0 } };
          }
          if (sql.includes('FROM catalog_items WHERE id IN')) {
            return {
              results: [
                {
                  id: 'cpu_r5_5600',
                  vertical: 'pc_parts',
                  category: 'cpu',
                  name: 'AMD Ryzen 5 5600',
                  brand: 'AMD',
                  mpn: '100-100000927BOX',
                  tier: 3,
                  is_trap: 0,
                  specs_json: '{"socket":"AM4"}',
                  benchmarks_json: '{}',
                  description: '',
                  image_url: '',
                  best_price: 9730,
                  best_store_id: 'compday',
                  best_store_name: 'CompDay',
                  best_url: 'https://www.compday.ru/cpu',
                  offers_count: 1,
                  in_stock: 1,
                  overall_score: 70,
                  value_index: 85,
                  store_spread_rub: 0,
                  store_spread_pct: 0,
                  history_drop_rub: 0,
                  history_drop_pct: 0,
                  min_90d: 9730,
                  max_90d: 9730,
                  median_90d: 9730,
                  updated_at: 1700000000,
                },
              ],
              meta: { rows_read: 1, rows_written: 0 },
            };
          }
          if (sql.includes('FROM store_offers WHERE item_id IN')) {
            return {
              results: [
                {
                  item_id: 'cpu_r5_5600',
                  store_id: 'compday',
                  store_name: 'CompDay',
                  price: 9730,
                  in_stock: 1,
                  url: 'https://www.compday.ru/cpu',
                  raw_title: 'AMD Ryzen 5 5600',
                  image_url: '',
                  verified_at: 1700000000,
                },
              ],
              meta: { rows_read: 1, rows_written: 0 },
            };
          }
          if (sql.includes('COUNT(*) AS cnt FROM garage_items')) {
            const owner = String(args[0] || '');
            return { results: [{ cnt: garageRows.filter((g) => g.owner_key === owner).length }], meta: { rows_read: 1, rows_written: 0 } };
          }
          return { results: [], meta: { rows_read: 0, rows_written: 0 } };
        },
        async first() {
          const allRes = await stmt.all();
          return ((allRes as { results?: unknown[] }).results || [])[0] ?? null;
        },
        async run() {
          if (sql.includes('INSERT INTO user_sessions')) {
            sessionRows.set(String(args[0] || ''), {
              token_hash: String(args[0] || ''),
              owner_key: String(args[1] || ''),
              created_at: Number(args[2] || 0),
              last_seen_at: Number(args[3] || 0),
              revoked_at: 0,
            });
            return { meta: { changes: 1, rows_read: 0, rows_written: 1 } };
          }
          if (sql.includes('INSERT INTO garage_items')) {
            garageRows.push({
              id: args[0],
              owner_key: args[1],
              item_id: args[2],
              name: args[3],
              category: args[4],
              purchase_date: args[5],
              purchase_price: args[6],
              warranty_months: args[7],
              notes: args[8],
              created_at: args[9],
            });
            return { meta: { changes: 1, rows_read: 0, rows_written: 1 } };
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
}

describe('KONFIG v4.5 Audit Regression Suite (K01-K32)', () => {
  it('enforces K01/K07 canonical spec validation & unit-variant rejection', () => {
    const ssdModel = {
      id: 'ssd_1tb_nvme',
      category: 'ssd',
      specs: { gb: 1000, interface: 'NVMe', pcie_gen: 4 },
      match_rules: { all: ['ssd', '1tb'], exclude: ['sata'] },
    };
    expect(validateCanonicalSpecs('ssd', 'Crucial BX500 480 GB SATA 2.5', ssdModel)).toBe(false);
    expect(validateCanonicalSpecs('ssd', 'Kingston NV2 1000 GB NVMe PCIe 4.0', ssdModel)).toBe(true);

    const moboD4 = {
      id: 'mobo_h610m_ddr4',
      category: 'mobo',
      specs: { ram_type: 'DDR4', form_factor: 'mATX' },
      match_rules: { all: ['h610'] },
    };
    expect(validateCanonicalSpecs('mobo', 'ASUS PRIME H610M-E DDR5 LGA1700', moboD4)).toBe(false);

    const psu550 = {
      id: 'psu_pf550',
      category: 'psu',
      specs: { wattage: 550 },
      match_rules: { all: ['pf550'] },
    };
    expect(validateCanonicalSpecs('psu', 'DeepCool PF500 500W', psu550)).toBe(false);

    const picked = selectBestCanonicalModel(
      { store_id: 'dns', store_name: 'DNS', category: 'ssd', raw_title: '480 ГБ SATA Crucial BX500', price: 4500, url: 'https://dns.test/1', image_url: '' },
      [ssdModel]
    );
    expect(picked).toBeNull();
  });

  it('enforces K02 unknown/missing bundle checks & K03 link audit confirmation', () => {
    const laptopItem = {
      id: 'lap_1',
      vertical: 'laptop',
      category: 'laptop',
      name: 'Laptop X 16GB',
      brand: 'Brand',
      mpn: '',
      price: 75000,
      in_stock: true,
      tier: 3,
      specs: { has_dgpu: false },
      benchmarks: { overall: 50 },
      description: '',
      url: 'https://shop.test/1',
      store: 'CompDay',
      store_id: 'compday',
      raw_title: 'Laptop X',
      image_url: '',
      verified_at: 0,
      offers: [],
      is_trap: false,
    } as ComponentItem;
    const hddItem = { ...laptopItem, id: 'hdd_1', vertical: 'pc_parts' as const, category: 'hdd' as const, name: 'HDD 1TB', price: 5000 };

    const unknownBundle = evaluateDeviceBundle(['lap_1', 'hdd_1', 'missing_id'], [laptopItem, hddItem]);
    expect(unknownBundle.overall).toBe('unknown');
    expect(unknownBundle.missing_ids).toEqual(['missing_id']);

    // K03: strips tracking params and ignores non-currency numbers like "500 ГБ" or "144 Гц"
    const p1 = parseAuditListingInput('https://www.dns-shop.ru/product/1/?utm_source=tg&yclid=123&text=SSD%20500%20ГБ%20144%20Гц');
    expect(p1.parsedUserPrice).toBe(0);
    expect(p1.extractedQuery).toContain('SSD 500 ГБ');

    const p2 = parseAuditListingInput('Монитор LG UltraGear 27GN800 за 24990 ₽');
    expect(p2.parsedUserPrice).toBe(24990);

    const lowConf = buildAuditCandidatesResponse(parseAuditListingInput('Неясная модель без совпадений 9999'), [laptopItem], {});
    expect(lowConf.match_confidence).toBe('low');
    expect(lowConf.needs_confirmation).toBe(true);
    expect(lowConf.candidates.length).toBeGreaterThan(0);
  });

  it('enforces K08 smart query parsing & K11 weighted 90d median stats', () => {
    const pq = parseSmartQuery('видеокарта rtx 5070 до 90000');
    expect(pq.inferred_category).toBe('gpu');
    expect(pq.max_price).toBe(90000);

    const pqMon = parseSmartQuery('монитор 27 144 гц');
    expect(pqMon.inferred_category).toBe('monitor');
    expect(pqMon.max_price).toBeNull();
    expect(pqMon.tokens.some((g) => g.includes('144гц') || g.includes('144hz'))).toBe(true);

    // K11: 80 days @ 15000 vs 10 days @ 10000 -> weighted median is 15000
    const stats = computeWeightedMedian90d(
      [
        { day_key: '2026-09-20', min_price: 15000 },
        { day_key: '2026-12-09', min_price: 10000 },
      ],
      10000,
      '2026-12-18'
    );
    expect(stats.median_90d).toBe(15000);
    expect(stats.prev_price).toBe(15000);
    expect(stats.history_drop_rub).toBe(5000);

    const single = computeWeightedMedian90d([{ day_key: '2026-12-18', min_price: 10000 }], 10000, '2026-12-18');
    expect(single.prev_price).toBeNull();
  });

  it('enforces K05 strict store_filter on pinned items & K32 benchmark metadata', async () => {
    const assets = makeMockAssets();
    const catCompday = await loadPcBuilderCatalogFromSnapshot(assets, 'compday');
    const req = parseUserRequest({
      budget: 200000,
      profile: 'gaming',
      store_filter: 'compday',
      pinned_ids: { cpu: 'non_existent_in_store_cpu' },
    });
    const res = solvePcBuilds(catCompday.pcByCategory, catCompday.byId, req, catCompday.lastSync);
    expect(res.ok).toBe(false);
    expect((res as { code?: string }).code).toBe('PINNED_UNAVAILABLE_IN_STORE');

    // K32 benchmark transparency metadata
    const cpu = catCompday.pcByCategory.cpu[0];
    const gpu = catCompday.pcByCategory.gpu[0];
    const bm = computeBuildBenchmarks({ cpu, gpu, mobo: catCompday.pcByCategory.mobo[0], ram: catCompday.pcByCategory.ram[0] }, req, {
      virtualComponents: ['mobo', 'ram'],
    });
    expect(bm.is_estimated).toBe(true);
    expect(bm.methodology_label).toBe('Расчётная оценка');
    expect(bm.calibration_date).toBe('2026-12');
    expect(bm.virtual_components).toEqual(['mobo', 'ram']);

    // Snapshot profile exposes history_available: false (no synthetic point)
    const snapProf = await getFullProductProfileFromSnapshot(assets, 'cpu_r5_5600', { id: 'ekb', name: 'Екатеринбург', lat: 56.8, lon: 60.6 } as never);
    expect(snapProf?.history).toEqual([]);
    expect(snapProf?.history_available).toBe(false);
  });

  it('enforces K06, K26, K27, K28, K31 HTTP contracts across Worker API', async () => {
    clearD1QuotaBlock();
    workerCache.clear();
    const assets = makeMockAssets();
    const healthyDb = makeMockD1({ quotaFailOnSelect: false });
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const base = 'https://konfig-search.otahaku082.workers.dev';
    const healthyEnv = { DB: healthyDb, ASSETS: assets, PUBLIC_BASE_URL: base, BOT_USERNAME: '' } as unknown as Env;

    // K31: /api/health returns unified 4.5.0 version & schema_version 10
    const healthRes = await worker.fetch(new Request(`${base}/api/health`), healthyEnv, ctx);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('X-Data-Origin')).toBe('d1');
    const healthJson = (await healthRes.json()) as { version: string; schema_version: number; build_id: string };
    expect(healthJson.version).toBe(APP_VERSION);
    expect(healthJson.schema_version).toBe(SCHEMA_MIGRATION_VERSION);
    expect(healthJson.build_id.length).toBeGreaterThan(0);

    // K28: malformed JSON and array body return HTTP 400 (never 200 defaults)
    const badJson = await worker.fetch(
      new Request(`${base}/api/recommend`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{broken' }),
      healthyEnv,
      ctx
    );
    expect(badJson.status).toBe(400);

    const arrJson = await worker.fetch(
      new Request(`${base}/api/recommend`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[1,2,3]' }),
      healthyEnv,
      ctx
    );
    expect(arrJson.status).toBe(400);

    // K06: invalid slot / missing part IDs on /api/evaluate & incomplete /api/cart-optimize
    const evalBadSlot = await worker.fetch(
      new Request(`${base}/api/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ part_ids: { bogus_slot: 'cpu_r5_5600' } }),
      }),
      healthyEnv,
      ctx
    );
    expect(evalBadSlot.status).toBe(400);
    expect(((await evalBadSlot.json()) as { code: string }).code).toBe('INVALID_SLOT');

    const cartIncomplete = await worker.fetch(
      new Request(`${base}/api/cart-optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ part_ids: { cpu: 'cpu_r5_5600', gpu: 'missing_gpu_999' } }),
      }),
      healthyEnv,
      ctx
    );
    expect(cartIncomplete.status).toBe(200);
    const cartJson = (await cartIncomplete.json()) as { complete: boolean; missing_items: unknown[] };
    expect(cartJson.complete).toBe(false);
    expect(cartJson.missing_items.length).toBe(1);

    // K27: garage cookie session lifecycle + ?owner= rejection
    const garageQueryOwner = await worker.fetch(new Request(`${base}/api/garage?owner=usr_12345678`), healthyEnv, ctx);
    expect(garageQueryOwner.status).toBe(400);

    const sessRes = await worker.fetch(
      new Request(`${base}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      healthyEnv,
      ctx
    );
    const sessCookie = (sessRes.headers.get('Set-Cookie') || '').split(';')[0];
    expect(sessCookie).toContain('konfig_user_sid=');

    const addGar = await worker.fetch(
      new Request(`${base}/api/garage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessCookie },
        body: JSON.stringify({ item_id: 'cpu_r5_5600', name: 'AMD Ryzen 5 5600', category: 'cpu' }),
      }),
      healthyEnv,
      ctx
    );
    expect(addGar.status).toBe(200);

    // K26: quota-blocked /api/builds/:id returns 503 degraded + snapshot origin + X-Snapshot-Date, and clears on recovery
    markD1QuotaBlocked(new Error("D1_ERROR: daily row read limit"));
    const quotaDb = makeMockD1({ quotaFailOnSelect: true });
    const quotaEnv = { DB: quotaDb, ASSETS: assets, PUBLIC_BASE_URL: base } as unknown as Env;

    const dealsSnap = await worker.fetch(new Request(`${base}/api/deals?limit=10`), quotaEnv, ctx);
    expect(dealsSnap.status).toBe(200);
    expect(dealsSnap.headers.get('X-Data-Origin')).toBe('snapshot');
    expect(dealsSnap.headers.get('X-Snapshot-Date')).toBeTruthy();

    // Cached snapshot response hits cache with X-Data-Origin=snapshot + X-Cache-Status=hit
    const dealsSnapCached = await worker.fetch(new Request(`${base}/api/deals?limit=10`), quotaEnv, ctx);
    expect(dealsSnapCached.headers.get('X-Cache-Status')).toBe('hit');
    expect(dealsSnapCached.headers.get('X-Data-Origin')).toBe('snapshot');

    const buildDegraded = await worker.fetch(new Request(`${base}/api/builds/bld_test1234`), quotaEnv, ctx);
    expect(buildDegraded.status).toBe(503);
    expect(buildDegraded.headers.get('X-Data-Origin')).toBe('snapshot');

    // Recover from quota block -> snapshot cache entry must evict automatically (not serve stale snapshot under d1!)
    clearD1QuotaBlock();
    const recAfterRecover = await worker.fetch(new Request(`${base}/api/builds/bld_test1234`), healthyEnv, ctx);
    expect(recAfterRecover.status).toBe(404);
    expect(recAfterRecover.headers.get('X-Data-Origin')).toBe('d1');
  });

  it('enforces K23 zero runtime DDL in Worker TS & AGENTS zero decorative middle dots', () => {
    const root = process.cwd();
    const workerSrcDir = path.join(root, 'worker', 'src');
    const ddlRe = /\b(?:CREATE\s+(?:TABLE|INDEX|VIRTUAL\s+TABLE)|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX))\b/i;

    for (const fname of fs.readdirSync(workerSrcDir)) {
      if (!fname.endsWith('.ts')) continue;
      const body = fs.readFileSync(path.join(workerSrcDir, fname), 'utf8');
      expect(ddlRe.test(body), `Forbidden runtime DDL detected in worker/src/${fname}`).toBe(false);
    }

    const middleDotRe = /[\u00b7\u2022\u2219\u22c5\u2027]/;
    const filesToCheck: string[] = [
      ...fs.readdirSync(workerSrcDir).filter((f) => f.endsWith('.ts')).map((f) => path.join(workerSrcDir, f)),
      ...fs.readdirSync(path.join(root, 'static')).filter((f) => f.endsWith('.js')).map((f) => path.join(root, 'static', f)),
      path.join(root, 'static', 'index.html'),
      path.join(root, 'static', 'styles.css'),
      path.join(root, 'README.md'),
      path.join(root, 'TASKS.md'),
    ];
    for (const fpath of filesToCheck) {
      const content = fs.readFileSync(fpath, 'utf8');
      expect(middleDotRe.test(content), `Decorative middle-dot character found in ${fpath}`).toBe(false);
    }
  });
});
