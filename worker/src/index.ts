import { hydratePcBuilderPart } from './builderCatalog';
import {
  CONFIGURATOR_SLOTS,
  evaluateConfiguratorBuild,
  hydrateConfiguratorPart,
  isConfiguratorSlot,
  queryConfiguratorCandidates,
} from './configurator';
import {
  clearD1QuotaBlock,
  getD1QuotaStatus,
  invalidateCatalogCaches,
  isD1QuotaBlocked,
  isD1QuotaError,
  markD1QuotaBlocked,
  workerCache,
} from './cache';
import {
  activateAdminDevice,
  authenticateAdminRequest,
  buildAdminCookieHeader,
  constantTimeEqual,
  createPairCode,
  isAllowedAdminOrigin,
  listAdminDevices,
  revokeAdminDevice,
} from './adminAuth';
import {
  buildAdminOverview,
  createRequestMetrics,
  instrumentD1,
  maybeFlushTelemetry,
  normalizeApiRoute,
  recordApiTelemetry,
  type TelemetryRange,
  type TelemetrySource,
} from './telemetry';
import {
  createPriceAlert,
  deletePriceAlert,
  getCloudBuild,
  ingestYmlFeedXml,
  invalidateD1CatalogCache,
  listPriceAlerts,
  loadCatalogMetaBundle,
  loadConfiguratorCategory,
  loadFastMetaSummary,
  loadHeatmapCpuGpu,
  loadItemsByIds,
  loadMonitorsForBuilder,
  loadPcBuilderCatalog,
  saveCloudBuild,
} from './db';
import {
  calculateBuildDelivery,
  estimateSingleItemDelivery,
  listPopularCities,
  optimizeCartPlans,
  resolveCity,
  resolveCityFromCf,
  searchCities,
  TOTAL_CITIES_COUNT,
} from './delivery';
import { handleTelegramWebhook, runLiveEdgeSync } from './liveSync';
import { buildComparisonMatrix } from './search';
import {
  auditExternalListingFromSnapshot,
  buildStoreMapFromSnapshot,
  checkDeviceBundleFromSnapshot,
  getFullProductProfileFromSnapshot,
  getSnapshotDateIso,
  getSnapMeta,
  loadConfiguratorCategoryFromSnapshot,
  loadHeatmapCpuGpuFromSnapshot,
  loadItemsByIdsFromSnapshot,
  loadMetaFromSnapshot,
  loadMonitorsFromSnapshot,
  loadPcBuilderCatalogFromSnapshot,
  queryCatalogFromSnapshot,
  queryDealsFromSnapshot,
} from './snapshotFallback';
import { APP_VERSION, API_VERSION, BUILD_ID, SCHEMA_MIGRATION_VERSION } from './version';
import {
  buildUserSessionCookieHeader,
  createUserSession,
  resolveUserSession,
  revokeUserSession,
} from './userSession';
import { buildCpuGpuHeatmap, computeCatalogAnalytics, withAnalytics } from './methodology';
import { evaluateCustomBuild, getSwapCandidatesList, solvePcBuilds } from './solver';
import { extractBuilderSpecFacets } from './specFilters';
import { ALLOWED_CATALOG_CATEGORIES, normalizeStoreFilter, parseStoreFilterSet, parseUserRequest, sanitizeSpecFilters, type BuildSlotCategory, type CityPublic, type ComponentItem, type ConfiguratorSlot, type PcCategory, type Profile } from './types';
import {
  addGarageItem,
  auditExternalListing,
  buildStoreMapPayload,
  CATEGORY_TREE,
  checkDeviceBundleCompatibility,
  deleteGarageItem,
  getFullProductProfile,
  listGarageWithUpgrades,
  queryCatalogSql,
  queryDealsSql,
  type SqlCatalogParams,
} from './v4Engine';

const RESP_CACHE_TTL_MS = 5 * 60_000;
const RECOMMEND_CACHE_TTL_MS = 90_000;
const PUBLIC_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=240';
const MAX_JSON_BODY_BYTES = 64 * 1024;
const MAX_YML_BODY_BYTES = 5 * 1024 * 1024;
const ALLOWED_PC_CATS = new Set<string>(['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case', 'monitor']);
const ALLOWED_BUILDER_CATS = new Set<string>(['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case', 'monitor']);
const ALLOWED_GARAGE_CATS = ALLOWED_CATALOG_CATEGORIES;

const D1_WRITE_LIMIT_MSG =
  'База данных временно переведена в режим чтения до 00:00 UTC (достигнут суточный лимит Cloudflare D1). Поиск, каталог и конфигуратор ПК продолжают работать из снимка.';

const PUBLIC_WRITE_LIMIT_MAX = 30;
const PUBLIC_WRITE_WINDOW_MS = 10 * 60_000;
const PUBLIC_WRITE_MAX_IPS = 500;
const publicWriteAttempts = new Map<string, { count: number; resetAt: number }>();

function checkPublicWriteRateLimit(request: Request): Response | null {
  const ip = (request.headers.get('CF-Connecting-IP') || 'unknown').trim().slice(0, 64) || 'unknown';
  const now = Date.now();
  const cur = publicWriteAttempts.get(ip);
  if (!cur || now > cur.resetAt) {
    if (publicWriteAttempts.size >= PUBLIC_WRITE_MAX_IPS && !publicWriteAttempts.has(ip)) {
      const oldest = publicWriteAttempts.keys().next().value;
      if (oldest !== undefined) publicWriteAttempts.delete(oldest);
    }
    publicWriteAttempts.set(ip, { count: 1, resetAt: now + PUBLIC_WRITE_WINDOW_MS });
    return null;
  }
  if (cur.count >= PUBLIC_WRITE_LIMIT_MAX) {
    return jsonResponse(
      { ok: false, error: 'Слишком много запросов на сохранение. Повторите через несколько минут.' },
      429
    );
  }
  cur.count += 1;
  return null;
}

function quotaShieldResponse(): Response {
  return jsonResponse({ ok: false, error: D1_WRITE_LIMIT_MSG, quota_exceeded: true }, 503, 'snapshot');
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' https://unpkg.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' https: data: blob:",
  "connect-src 'self' https://*.maps.2gis.com https://*.basemaps.cartocdn.com https://tile.openstreetmap.org https://*.tile.openstreetmap.org",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join('; ');

type DataSource = 'd1' | 'cache' | 'snapshot';
type DataOrigin = 'd1' | 'snapshot';

interface OriginCachedPayload<T> {
  payload: T;
  origin: DataOrigin;
  snapshotDate?: string;
}

function getOriginCached<T>(key: string): OriginCachedPayload<T> | undefined {
  const entry = workerCache.get(key) as OriginCachedPayload<T> | undefined;
  if (!entry || typeof entry !== 'object' || !('payload' in entry) || !('origin' in entry)) return undefined;
  if (entry.origin === 'snapshot' && !isD1QuotaBlocked()) {
    workerCache.delete(key);
    return undefined;
  }
  return entry;
}

function setOriginCached<T>(
  key: string,
  payload: T,
  origin: DataOrigin,
  ttlMs: number,
  snapshotDate?: string
): void {
  workerCache.set(key, { payload, origin, snapshotDate } satisfies OriginCachedPayload<T>, ttlMs);
}

function originCacheHeaders(entry: { origin: DataOrigin; snapshotDate?: string }, hit: boolean): Record<string, string> {
  const out: Record<string, string> = {
    'X-Data-Origin': entry.origin,
    'X-Cache-Status': hit ? 'hit' : 'miss',
  };
  if (entry.origin === 'snapshot' && entry.snapshotDate) {
    out['X-Snapshot-Date'] = entry.snapshotDate;
  }
  return out;
}

async function resolveOriginMeta(source: DataSource, assets: Fetcher): Promise<{ origin: DataOrigin; snapshotDate?: string }> {
  const origin: DataOrigin = source === 'snapshot' ? 'snapshot' : 'd1';
  if (origin === 'd1') return { origin };
  let snapDate = getSnapshotDateIso();
  if (!snapDate) {
    await getSnapMeta(assets).catch(() => null);
    snapDate = getSnapshotDateIso();
  }
  return { origin, snapshotDate: snapDate || undefined };
}

function jsonResponse(
  payload: unknown,
  status = 200,
  source?: DataSource,
  extraHeaders?: Record<string, string>,
  cacheControl = 'no-store'
): Response {
  const headers: Record<string, string> = {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    ...(extraHeaders || {}),
  };
  if (source) {
    headers['X-Data-Source'] = source;
    const resolvedOrigin = (headers['X-Data-Origin'] as DataOrigin | undefined) || (source === 'snapshot' ? 'snapshot' : 'd1');
    headers['X-Data-Origin'] = resolvedOrigin;
    if (!headers['X-Cache-Status']) {
      headers['X-Cache-Status'] = source === 'cache' ? 'hit' : 'miss';
    }
    if (resolvedOrigin === 'snapshot' && !headers['X-Snapshot-Date']) {
      const snapDate = getSnapshotDateIso();
      if (snapDate) headers['X-Snapshot-Date'] = snapDate;
    }
  } else if (!headers['X-Cache-Status']) {
    headers['X-Cache-Status'] = 'bypass';
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function withSecurityHeaders(resp: Response, isHtml: boolean): Response {
  const headers = new Headers(resp.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  if (isHtml && !headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', HTML_CSP);
  }
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers,
  });
}

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
}

function canonicalSearchKey(params: URLSearchParams, excludeKeys: string[] = []): string {
  const skip = new Set(excludeKeys);
  const pairs: Array<[string, string]> = [];
  for (const [k, v] of params.entries()) {
    if (!skip.has(k) && v !== '') pairs.push([k, v]);
  }
  pairs.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

function reattachCityToCatalogResult<
  T extends { items: Array<ComponentItem & { delivery_est?: unknown }> }
>(base: T, city: CityPublic): T {
  return {
    ...base,
    items: base.items.map((it) => ({
      ...it,
      delivery_est: estimateSingleItemDelivery(it.category, it.specs, city, it.store_id),
    })),
  };
}

function reattachCityToDealsResult<
  T extends { deals: Array<{ item: ComponentItem & { delivery_est?: unknown } }> }
>(base: T, city: CityPublic): T {
  return {
    ...base,
    deals: base.deals.map((d) => ({
      ...d,
      item: {
        ...d.item,
        delivery_est: estimateSingleItemDelivery(d.item.category, d.item.specs, city, d.item.store_id),
      },
    })),
  };
}

function reattachCityToProfileResult(
  base: Record<string, unknown>,
  city: CityPublic
): Record<string, unknown> {
  const item = base.item as ComponentItem & { delivery_est?: unknown };
  const offers = (base.offers as Array<Record<string, unknown>>) || [];
  const enrichedOffers = offers.map((o) => {
    const deliv = estimateSingleItemDelivery(item.category, item.specs, city, String(o.store_id || ''));
    const price = Number(o.price || 0);
    return {
      ...o,
      delivery_cost: deliv.cost,
      courier_cost: deliv.courier_cost,
      total_with_delivery: price + deliv.cost,
      pickup_free: deliv.pickup_free,
      days_label: deliv.days_label,
    };
  });
  return {
    ...base,
    item: {
      ...item,
      delivery_est: estimateSingleItemDelivery(item.category, item.specs, city, item.store_id),
    },
    offers: enrichedOffers,
  };
}

async function withExtraCatalogParts(
  db: D1Database,
  assets: Fetcher,
  baseById: Map<string, ComponentItem>,
  extraIds: Array<string | null | undefined>,
  source: DataSource,
  storeFilter = 'all'
): Promise<Map<string, ComponentItem>> {
  const missing = [...new Set(extraIds.filter((x): x is string => Boolean(x && !baseById.has(x))))];
  if (!missing.length) return baseById;
  const merged = new Map(baseById);
  const storeSet = storeFilter && storeFilter !== 'all' ? parseStoreFilterSet(storeFilter) : null;
  let loaded: ComponentItem[] = [];
  if (source === 'snapshot' || isD1QuotaBlocked()) {
    loaded = await loadItemsByIdsFromSnapshot(assets, missing);
  } else {
    try {
      loaded = await loadItemsByIds(db, missing);
    } catch (err) {
      if (isD1QuotaError(err)) {
        markD1QuotaBlocked(err);
        loaded = await loadItemsByIdsFromSnapshot(assets, missing);
      } else {
        loaded = [];
      }
    }
  }
  for (const item of loaded) {
    let hydrated = hydrateConfiguratorPart(hydratePcBuilderPart(item));
    if (storeSet && storeSet.size > 0) {
      const scopedOffers = hydrated.offers
        .filter((o) => o.in_stock && storeSet.has(o.store_id.toLowerCase()))
        .sort((a, b) => a.price - b.price);
      if (!scopedOffers.length) continue;
      const best = scopedOffers[0];
      hydrated = {
        ...hydrated,
        price: best.price,
        store: best.store_name,
        store_id: best.store_id,
        url: best.url || hydrated.url,
        raw_title: best.raw_title || hydrated.raw_title,
        offers: scopedOffers,
        in_stock: true,
      };
    }
    merged.set(hydrated.id, hydrated);
  }
  return merged;
}

async function validateSlotPartMap(
  db: D1Database,
  assets: Fetcher,
  rawParts: Record<string, unknown>,
  source: DataSource,
  allowedSlots: ReadonlySet<string>,
  byIdHint?: Map<string, ComponentItem>
): Promise<
  | { ok: true; slotIds: Array<{ slot: ConfiguratorSlot; id: string }>; rawById: Map<string, ComponentItem> }
  | { ok: false; code: 'PART_NOT_FOUND' | 'SLOT_CATEGORY_MISMATCH' | 'INVALID_SLOT'; error: string; invalid_slots: Array<Record<string, unknown>> }
> {
  const slotIds: Array<{ slot: ConfiguratorSlot; id: string }> = [];
  const unknownSlots: Array<Record<string, unknown>> = [];
  for (const [k, v] of Object.entries(rawParts)) {
    const slot = k.trim().toLowerCase();
    if (v === null || v === undefined || v === '') continue;
    if (!allowedSlots.has(slot)) {
      unknownSlots.push({ slot: k, reason: 'INVALID_SLOT' });
      continue;
    }
    if (typeof v === 'string' && v.trim()) {
      slotIds.push({ slot: slot as ConfiguratorSlot, id: v.trim().slice(0, 100) });
    }
  }
  if (unknownSlots.length > 0) {
    return {
      ok: false,
      code: 'INVALID_SLOT',
      error: `Некорректный слот конфигурации: ${unknownSlots.map((u) => u.slot).join(', ')}`,
      invalid_slots: unknownSlots,
    };
  }
  const uniqueIds = [...new Set(slotIds.map((x) => x.id))].slice(0, 16);
  const rawById = new Map<string, ComponentItem>();
  const toLoad: string[] = [];
  for (const id of uniqueIds) {
    const hint = byIdHint?.get(id);
    if (hint) rawById.set(id, hint);
    else toLoad.push(id);
  }
  if (toLoad.length > 0) {
    const extraLoaded =
      source === 'snapshot' || isD1QuotaBlocked()
        ? await loadItemsByIdsFromSnapshot(assets, toLoad)
        : await loadItemsByIds(db, toLoad).catch(() => loadItemsByIdsFromSnapshot(assets, toLoad));
    for (const it of extraLoaded) rawById.set(it.id, it);
  }
  const notFound: Array<Record<string, unknown>> = [];
  const mismatches: Array<Record<string, unknown>> = [];
  for (const { slot, id } of slotIds) {
    const item = rawById.get(id);
    if (!item) {
      notFound.push({ slot, id, expected_category: slot });
    } else if (item.category !== slot) {
      mismatches.push({ slot, id, actual_category: item.category, expected_category: slot });
    }
  }
  if (notFound.length > 0) {
    return {
      ok: false,
      code: 'PART_NOT_FOUND',
      error: `Комплектующие не найдены: ${notFound.map((x) => `${x.slot}=${x.id}`).join(', ')}`,
      invalid_slots: notFound,
    };
  }
  if (mismatches.length > 0) {
    return {
      ok: false,
      code: 'SLOT_CATEGORY_MISMATCH',
      error: `Категория товара не соответствует слоту: ${mismatches.map((x) => `${x.slot}<-${x.actual_category}`).join(', ')}`,
      invalid_slots: mismatches,
    };
  }
  return { ok: true, slotIds, rawById };
}

function getOptSecret(env: Env, key: string): string {
  const v = Reflect.get(env, key);
  return typeof v === 'string' ? v : '';
}

async function readJsonBodySafe(
  request: Request,
  maxBytes = MAX_JSON_BODY_BYTES
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const clHeader = request.headers.get('Content-Length');
  if (clHeader) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return { ok: false, status: 413, error: 'Слишком большой размер запроса' };
    }
  }
  try {
    const text = await request.text();
    if (text.length > maxBytes) {
      return { ok: false, status: 413, error: 'Слишком большой размер запроса' };
    }
    if (!text.trim()) return { ok: true, data: {} };
    const data = JSON.parse(text);
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, status: 400, error: 'Тело запроса должно быть JSON-объектом' };
    }
    return {
      ok: true,
      data: data as Record<string, unknown>,
    };
  } catch (err) {
    if (err instanceof SyntaxError) {
      return { ok: false, status: 400, error: 'Некорректный JSON в теле запроса' };
    }
    return { ok: false, status: 400, error: 'Не удалось прочитать JSON-тело запроса' };
  }
}

async function withD1Fallback<T>(
  d1Fn: () => Promise<T>,
  snapFn: () => Promise<T>
): Promise<{ data: T; source: DataSource }> {
  if (isD1QuotaBlocked()) {
    return { data: await snapFn(), source: 'snapshot' };
  }
  try {
    return { data: await d1Fn(), source: 'd1' };
  } catch (err) {
    if (isD1QuotaError(err)) {
      markD1QuotaBlocked(err);
      console.warn(JSON.stringify({ message: 'd1 quota shield activated', error: err instanceof Error ? err.message : String(err) }));
      return { data: await snapFn(), source: 'snapshot' };
    }
    throw err;
  }
}

async function probeYandexStatus(token: string): Promise<Record<string, unknown>> {
  if (!token) {
    return {
      configured: false,
      token_type: null,
      partner_api: { ok: false, detail: 'Токен не задан в Cloudflare Secrets (YANDEX_MARKET_TOKEN)' },
      distribution_api: { ok: false, detail: 'Токен не задан в Cloudflare Secrets' },
      recommendation: 'Загрузите партнёрский YML-фид (Ситилинк, Admitad, Яндекс Дистрибуция) или задайте секрет через wrangler secret put YANDEX_MARKET_TOKEN.',
    };
  }
  const isApiKey = token.startsWith('ACMA:');
  const tokenType = isApiKey ? 'Yandex Market Api-Key (Seller)' : 'Yandex OAuth Token (y0_...)';
  const probe = async (url: string, headers: Record<string, string>) => {
    try {
      const r = await fetch(url, { headers });
      const text = await r.text();
      return { ok: r.ok, code: r.status, detail: text.slice(0, 180) };
    } catch (e) {
      return { ok: false, code: 0, detail: e instanceof Error ? e.message : String(e) };
    }
  };
  const partnerRes = await probe(
    'https://api.partner.market.yandex.ru/v2/campaigns',
    isApiKey ? { 'Api-Key': token } : { Authorization: `Bearer ${token}` }
  );
  const distRes = isApiKey
    ? { ok: false, code: 0, detail: 'Api-Key предназначен для Partner API продавца.' }
    : await probe('https://distribution.yandex.net/api/v2/links/?format=json', { Authorization: `OAuth ${token}` });

  return {
    configured: true,
    token_type: tokenType,
    token_masked: token.length > 12 ? `${token.slice(0, 6)}...${token.slice(-4)}` : '***',
    partner_api: partnerRes,
    distribution_api: distRes,
    recommendation:
      partnerRes.ok || distRes.ok
        ? 'Токен активен — можно синхронизировать данные.'
        : 'Для полного розничного каталога подключите партнёрский YML-фид (Ситилинк, Admitad, Яндекс Дистрибуция) через загрузку ниже.',
  };
}

async function handleAdminApi(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  path: string,
  method: string,
  workerColo = ''
): Promise<Response> {
  try {
    if ((method === 'POST' || method === 'DELETE') && !isAllowedAdminOrigin(request)) {
      return jsonResponse({ ok: false, error: 'Недопустимый источник запроса (CSRF)' }, 403);
    }

    if (method === 'GET' && path === '/api/admin/session') {
      const session = await authenticateAdminRequest(request, env.DB, env, ctx);
      return jsonResponse({
        ok: true,
        is_admin: Boolean(session),
        device: session
          ? { id: session.id, label: session.label, role: session.role, is_owner: session.is_owner }
          : null,
      });
    }

    if (method === 'POST' && path === '/api/admin/activate') {
      const parsed = await readJsonBodySafe(request);
      if (!parsed.ok) return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      const act = await activateAdminDevice(request, env.DB, env, parsed.data);
      if (!act.ok) {
        return jsonResponse({ ok: false, error: act.error }, act.status);
      }
      return jsonResponse({ ok: true, device: act.device }, 200, undefined, {
        'Set-Cookie': buildAdminCookieHeader(act.cookieToken, request.url, false),
      });
    }

    if (method === 'POST' && path === '/api/admin/logout') {
      return jsonResponse({ ok: true }, 200, undefined, {
        'Set-Cookie': buildAdminCookieHeader('', request.url, true),
      });
    }

    const session = await authenticateAdminRequest(request, env.DB, env, ctx);
    if (!session) {
      return jsonResponse({ ok: false, error: 'Доступ запрещён' }, 403);
    }

    if (method === 'GET' && path === '/api/admin/overview') {
      const rawRange = (url.searchParams.get('range') || '24h').trim();
      const range: TelemetryRange = rawRange === '7d' || rawRange === '30d' ? rawRange : '24h';
      const [overview, devices] = await Promise.all([
        buildAdminOverview(env.DB, env.ASSETS, range, workerColo),
        listAdminDevices(env.DB, env),
      ]);
      return jsonResponse({
        ...overview,
        current_device: {
          id: session.id,
          label: session.label,
          role: session.role,
          is_owner: session.is_owner,
        },
        devices,
      });
    }

    if (method === 'POST' && path === '/api/admin/actions') {
      const parsed = await readJsonBodySafe(request);
      if (!parsed.ok) return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      const action = String(parsed.data.action || '').trim();
      if (action === 'flush_telemetry') {
        const res = await maybeFlushTelemetry(env.DB, true);
        return jsonResponse({ ok: true, action, ...res, quota_blocked: isD1QuotaBlocked() });
      }
      if (action === 'clear_cache') {
        await invalidateD1CatalogCache(env.DB);
        return jsonResponse({ ok: true, action, cleared: true });
      }
      if (action === 'reset_quota_shield') {
        clearD1QuotaBlock();
        return jsonResponse({ ok: true, action, quota_blocked: false });
      }
      if (action === 'trigger_sync') {
        if (isD1QuotaBlocked()) {
          return quotaShieldResponse();
        }
        const tgToken = getOptSecret(env, 'TG_BOT_TOKEN');
        const syncStartMs = Date.now();
        const syncMetrics = createRequestMetrics();
        const trackedSyncDb = instrumentD1(env.DB, syncMetrics);
        try {
          const result = await runLiveEdgeSync(trackedSyncDb, tgToken, env.PUBLIC_BASE_URL);
          recordApiTelemetry({
            method: 'POST',
            route: '/api/sync-live',
            status: 200,
            source: 'd1',
            durationMs: Date.now() - syncStartMs,
            metrics: syncMetrics,
            city: '',
            country: '',
            colo: workerColo || syncMetrics.d1Colo || '',
          });
          ctx.waitUntil(maybeFlushTelemetry(env.DB).catch(() => {}));
          return jsonResponse({ ok: true, action, result });
        } catch (syncErr) {
          const isQuota = isD1QuotaError(syncErr);
          if (isQuota) markD1QuotaBlocked(syncErr);
          recordApiTelemetry({
            method: 'POST',
            route: '/api/sync-live',
            status: isQuota ? 503 : 500,
            source: isQuota ? 'snapshot' : 'd1',
            durationMs: Date.now() - syncStartMs,
            metrics: syncMetrics,
            city: '',
            country: '',
            colo: workerColo || syncMetrics.d1Colo || '',
            quotaBlocked: isQuota,
          });
          throw syncErr;
        }
      }
      return jsonResponse({ ok: false, error: 'Неизвестное действие' }, 400);
    }

    if (method === 'POST' && path === '/api/admin/devices/pair') {
      const parsed = await readJsonBodySafe(request);
      if (!parsed.ok) return jsonResponse({ ok: false, error: parsed.error }, parsed.status);
      const label = String(parsed.data.label || '').trim();
      const created = await createPairCode(env.DB, session.label, label, env);
      if (!created.ok) {
        return jsonResponse({ ok: false, error: created.error }, created.status);
      }
      return jsonResponse({
        ok: true,
        code: created.code,
        expires_at: created.expires_at,
        label: created.label,
        pair_url: `${url.origin}/#admin_pair=${encodeURIComponent(created.code)}`,
      });
    }

    if (method === 'DELETE' && path.startsWith('/api/admin/devices/')) {
      const deviceId = safeDecodeSegment(path.slice('/api/admin/devices/'.length));
      if (!deviceId) return jsonResponse({ ok: false, error: 'Некорректный ID устройства' }, 400);
      const rev = await revokeAdminDevice(env.DB, deviceId, env);
      return jsonResponse(rev.ok ? { ok: true, id: deviceId } : { ok: false, error: rev.error }, rev.status);
    }

    return jsonResponse({ ok: false, error: 'Unknown admin endpoint' }, 404);
  } catch (err) {
    if (isD1QuotaError(err)) {
      markD1QuotaBlocked(err);
      return jsonResponse({ ok: false, error: D1_WRITE_LIMIT_MSG, quota_exceeded: true }, 503, 'snapshot');
    }
    console.error(JSON.stringify({ message: 'admin api error', path, method, error: err instanceof Error ? err.message : String(err) }));
    return jsonResponse({ ok: false, error: 'Внутренняя ошибка админ-панели' }, 500);
  }
}

const SSR_CAT_ORDER: Array<{ id: string; label: string }> = [
  { id: 'gpu', label: 'Видеокарты' },
  { id: 'cpu', label: 'Процессоры' },
  { id: 'mobo', label: 'Материнские платы' },
  { id: 'ram', label: 'Оперативная память' },
  { id: 'ssd', label: 'Накопители SSD' },
  { id: 'psu', label: 'Блоки питания' },
  { id: 'cooler', label: 'Охлаждение CPU' },
  { id: 'case', label: 'Корпуса' },
  { id: 'hdd', label: 'Жёсткие диски HDD' },
  { id: 'monitor', label: 'Мониторы' },
  { id: 'laptop', label: 'Ноутбуки' },
];

function escHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtRub(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  return `${Math.round(val).toLocaleString('ru-RU')} ₽`;
}

function buildMetaPayload(
  meta: Awaited<ReturnType<typeof loadFastMetaSummary>>,
  source: DataSource,
  originMeta: { origin: DataOrigin; snapshotDate?: string },
  selectedCity: CityPublic,
  detectedCity: ReturnType<typeof resolveCityFromCf>,
  env: Env
) {
  const cleanCounts: Record<string, number> = {};
  for (const [k, v] of Object.entries(meta.counts || {})) {
    if (ALLOWED_CATALOG_CATEGORIES.has(k)) cleanCounts[k] = Number(v || 0);
  }
  const cleanStats: Record<string, { count: number; median_price: number; min_price: number }> = {};
  for (const [k, v] of Object.entries(meta.categoryStats || {})) {
    if (ALLOWED_CATALOG_CATEGORIES.has(k)) cleanStats[k] = v;
  }
  return {
    ok: true,
    version: APP_VERSION,
    schema_version: SCHEMA_MIGRATION_VERSION,
    data_source: source,
    data_origin: originMeta.origin,
    snapshot_date: originMeta.snapshotDate || getSnapshotDateIso() || null,
    degraded_mode: source === 'snapshot',
    cities: listPopularCities(),
    selected_city: selectedCity,
    detected_city: detectedCity,
    total_cities: TOTAL_CITIES_COUNT,
    stores: meta.stores,
    counts: cleanCounts,
    vertical_counts: meta.verticalCounts,
    category_stats: cleanStats,
    category_tree: CATEGORY_TREE,
    total_in_stock: meta.totalInStock,
    pc_in_stock: meta.pcInStock,
    last_sync: meta.lastSync,
    telegram_configured: Boolean(getOptSecret(env, 'TG_BOT_TOKEN')),
    telegram_bot_configured: Boolean(getOptSecret(env, 'TG_BOT_TOKEN') && String(env.BOT_USERNAME || '').trim()),
    bot_username: env.BOT_USERNAME || '',
  };
}

function renderSsrHomeKpiHtml(metaPayload: ReturnType<typeof buildMetaPayload>): string {
  const totalItems = Number(metaPayload.total_in_stock || 0).toLocaleString('ru-RU');
  const storesCnt = Array.isArray(metaPayload.stores) ? metaPayload.stores.length : 0;
  const syncTs = Number((metaPayload.last_sync as Record<string, unknown> | null)?.finished_at || 0);
  const syncDate = syncTs
    ? new Date(syncTs * 1000).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })
    : 'актуально';
  return [
    `<div class="home-kpi-card"><span class="home-kpi-label">Позиций в наличии</span><strong class="home-kpi-val tabular-nums" data-count-target="${Number(metaPayload.total_in_stock || 0)}">${escHtml(totalItems)}</strong></div>`,
    `<div class="home-kpi-card"><span class="home-kpi-label">Магазинов в поиске</span><strong class="home-kpi-val tabular-nums">${storesCnt}</strong></div>`,
    `<div class="home-kpi-card"><span class="home-kpi-label">Категорий железа</span><strong class="home-kpi-val tabular-nums">${SSR_CAT_ORDER.length}</strong></div>`,
    `<div class="home-kpi-card"><span class="home-kpi-label">Свежесть базы</span><strong class="home-kpi-val tabular-nums">${escHtml(syncDate)}</strong></div>`,
  ].join('');
}

function renderSsrHomeStatsGridHtml(metaPayload: ReturnType<typeof buildMetaPayload>): string {
  const stats = metaPayload.category_stats || {};
  const counts = metaPayload.counts || {};
  return SSR_CAT_ORDER.map(({ id, label }) => {
    const st = stats[id];
    const cnt = Number(st?.count ?? counts[id] ?? 0);
    const medText = st && st.median_price > 0 ? fmtRub(st.median_price) : '—';
    const minText = st && st.min_price > 0 ? fmtRub(st.min_price) : '—';
    return (
      `<a class="home-stat-card reveal-item" href="/?view=catalog&amp;cat=${escHtml(id)}" data-home-cat="${escHtml(id)}">` +
      `<div class="home-stat-head">` +
      `<span class="home-stat-title">${escHtml(label)}</span>` +
      `<span class="home-stat-count tabular-nums">${cnt.toLocaleString('ru-RU')} поз.</span>` +
      `</div>` +
      `<div class="home-stat-metrics">` +
      `<div class="home-stat-metric"><span class="home-stat-label">Медиана цены</span><strong class="home-stat-val tabular-nums">${escHtml(medText)}</strong></div>` +
      `<div class="home-stat-metric"><span class="home-stat-label">Минимум</span><span class="home-stat-sub tabular-nums">${escHtml(minText)}</span></div>` +
      `</div>` +
      `</a>`
    );
  }).join('');
}

async function handlePublicApi(
  request: Request,
  env: Env,
  db: D1Database,
  ctx: ExecutionContext,
  url: URL,
  path: string,
  method: string,
  startMs: number,
  detectedCity: ReturnType<typeof resolveCityFromCf>
): Promise<Response> {
  // ---------- GET API Routes ----------
  if (method === 'GET') {
    if (path === '/api/health') {
      const { data: meta, source } = await withD1Fallback(
        () => loadFastMetaSummary(db),
        () => loadMetaFromSnapshot(env.ASSETS)
      );
      const quota = getD1QuotaStatus();
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      return jsonResponse(
        {
          ok: true,
          version: APP_VERSION,
          api_version: API_VERSION,
          schema_version: SCHEMA_MIGRATION_VERSION,
          build_id: BUILD_ID,
          runtime: 'cloudflare-workers-d1',
          data_source: source,
          data_origin: originMeta.origin,
          snapshot_date: originMeta.snapshotDate || getSnapshotDateIso() || null,
          degraded_mode: source === 'snapshot' || quota.blocked,
          public_url: env.PUBLIC_BASE_URL,
          total_models: meta.totalInStock,
          total_in_stock: meta.totalInStock,
          categories_count: Object.keys(meta.counts).length,
          stores: meta.stores,
          detected_city: detectedCity,
          cities: listPopularCities(),
          last_sync: meta.lastSync,
          telegram_configured: Boolean(getOptSecret(env, 'TG_BOT_TOKEN')),
          telegram_bot_configured: Boolean(getOptSecret(env, 'TG_BOT_TOKEN') && String(env.BOT_USERNAME || '').trim()),
        },
        200,
        source,
        originCacheHeaders(originMeta, false)
      );
    }

    if (path === '/api/session') {
      if (isD1QuotaBlocked()) {
        const originMeta = await resolveOriginMeta('snapshot', env.ASSETS);
        return jsonResponse(
          { ok: true, degraded_mode: true, authenticated: false },
          200,
          'snapshot',
          originCacheHeaders(originMeta, false)
        );
      }
      try {
        const sess = await resolveUserSession(request, db);
        return jsonResponse({ ok: true, degraded_mode: false, authenticated: Boolean(sess) }, 200, 'd1');
      } catch (err) {
        if (isD1QuotaError(err)) {
          markD1QuotaBlocked(err);
          const originMeta = await resolveOriginMeta('snapshot', env.ASSETS);
          return jsonResponse(
            { ok: true, degraded_mode: true, authenticated: false },
            200,
            'snapshot',
            originCacheHeaders(originMeta, false)
          );
        }
        throw err;
      }
    }

    if (path === '/api/meta') {
      const cityParam = url.searchParams.get('city');
      const selectedCity =
        cityParam && cityParam !== 'auto'
          ? resolveCity(cityParam)
          : detectedCity || resolveCity('kamensk');
      const { data: meta, source } = await withD1Fallback(
        () => loadFastMetaSummary(db),
        () => loadMetaFromSnapshot(env.ASSETS)
      );
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      return jsonResponse(
        buildMetaPayload(meta, source, originMeta, selectedCity, detectedCity, env),
        200,
        source,
        originCacheHeaders(originMeta, false),
        PUBLIC_CACHE_CONTROL
      );
    }

    if (path === '/api/cities') {
      const q = (url.searchParams.get('q') || '').slice(0, 80);
      const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit') || 24)));
      return jsonResponse(
        {
          ok: true,
          query: q,
          total_cities: TOTAL_CITIES_COUNT,
          detected_city: detectedCity,
          cities: searchCities(q, limit),
        },
        200,
        undefined,
        undefined,
        PUBLIC_CACHE_CONTROL
      );
    }

    if (path === '/api/components') {
      const sf = normalizeStoreFilter(url.searchParams.get('store_filter'));
      const category = (url.searchParams.get('category') || '').trim();
      const { data: cat, source } = await withD1Fallback(
        () => loadPcBuilderCatalog(db, sf),
        () => loadPcBuilderCatalogFromSnapshot(env.ASSETS, sf)
      );
      const analyticsMap = computeCatalogAnalytics(cat.pcByCategory);
      if (category && category in cat.pcByCategory) {
        const items = cat.pcByCategory[category as PcCategory].map((x) => withAnalytics(x, analyticsMap));
        return jsonResponse({ ok: true, category, items }, 200, source, undefined, PUBLIC_CACHE_CONTROL);
      }
      const enrichedCatalog = Object.fromEntries(
        Object.entries(cat.pcByCategory).map(([k, list]) => [k, list.map((x) => withAnalytics(x, analyticsMap))])
      );
      return jsonResponse({ ok: true, catalog: enrichedCatalog }, 200, source, undefined, PUBLIC_CACHE_CONTROL);
    }

    if (path === '/api/builder-facets') {
      const sf = normalizeStoreFilter(url.searchParams.get('store_filter'));
      const respKey = `resp:bfacets:${sf}`;
      const cachedResp = getOriginCached<Record<string, unknown>>(respKey);
      if (cachedResp) {
        return jsonResponse(cachedResp.payload, 200, 'cache', originCacheHeaders(cachedResp, true), PUBLIC_CACHE_CONTROL);
      }

      const { data, source } = await withD1Fallback(
        async () => {
          const [cat, monRaw] = await Promise.all([loadPcBuilderCatalog(db, sf), loadMonitorsForBuilder(db, sf)]);
          let monitors = monRaw;
          let monitorStoreFallback = false;
          if (!monitors.length && sf !== 'all') {
            monitors = await loadMonitorsForBuilder(db, 'all');
            monitorStoreFallback = monitors.length > 0;
          }
          return { pcByCategory: cat.pcByCategory, monitors, monitorStoreFallback };
        },
        async () => {
          const [cat, monRaw] = await Promise.all([loadPcBuilderCatalogFromSnapshot(env.ASSETS, sf), loadMonitorsFromSnapshot(env.ASSETS, sf)]);
          let monitors = monRaw;
          let monitorStoreFallback = false;
          if (!monitors.length && sf !== 'all') {
            monitors = await loadMonitorsFromSnapshot(env.ASSETS, 'all');
            monitorStoreFallback = monitors.length > 0;
          }
          return { pcByCategory: cat.pcByCategory, monitors, monitorStoreFallback };
        }
      );

      const facets = extractBuilderSpecFacets({ ...data.pcByCategory, monitor: data.monitors });
      const payload = {
        ok: true,
        store_filter: sf,
        monitor_store_fallback: data.monitorStoreFallback,
        categories: facets,
      };
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      setOriginCached(respKey, payload, originMeta.origin, RESP_CACHE_TTL_MS, originMeta.snapshotDate);
      return jsonResponse(payload, 200, source, originCacheHeaders(originMeta, false), PUBLIC_CACHE_CONTROL);
    }

    if (path === '/api/heatmap') {
      const sf = normalizeStoreFilter(url.searchParams.get('store_filter'));
      const cpuBrand = (url.searchParams.get('cpu_brand') || 'all').trim().toLowerCase();
      const gpuBrand = (url.searchParams.get('gpu_brand') || 'all').trim().toLowerCase();
      const maxPairPrice = Math.max(0, Number(url.searchParams.get('max_pair_price') || 0));
      const includeTraps = url.searchParams.get('include_traps') === '1';
      const compact = url.searchParams.get('compact') === '1';
      const respKey = `resp:heatmap:v2:${sf}:${cpuBrand}:${gpuBrand}:${maxPairPrice}:${includeTraps ? 1 : 0}:${compact ? 1 : 0}`;
      const cachedResp = getOriginCached<Record<string, unknown>>(respKey);
      if (cachedResp) {
        return jsonResponse(
          { ...cachedResp.payload, elapsed_ms: Date.now() - startMs },
          200,
          'cache',
          originCacheHeaders(cachedResp, true),
          PUBLIC_CACHE_CONTROL
        );
      }

      const { data, source } = await withD1Fallback(
        async () => {
          const [meta, full] = await Promise.all([loadCatalogMetaBundle(db), loadHeatmapCpuGpu(db, sf)]);
          return {
            cpu: full.cpu,
            gpu: full.gpu,
            supportBaseline: meta.supportBaseline,
            cat: undefined as Record<PcCategory, ComponentItem[]> | undefined,
          };
        },
        async () => {
          const [cat, full] = await Promise.all([
            loadPcBuilderCatalogFromSnapshot(env.ASSETS, sf),
            loadHeatmapCpuGpuFromSnapshot(env.ASSETS, sf),
          ]);
          return { cpu: full.cpu, gpu: full.gpu, supportBaseline: 0, cat: cat.pcByCategory };
        }
      );

      const payload = buildCpuGpuHeatmap(
        data.cat ? { ...data.cat, cpu: data.cpu, gpu: data.gpu } : { cpu: data.cpu, gpu: data.gpu },
        {
          cpu_brand: cpuBrand,
          gpu_brand: gpuBrand,
          max_pair_price: maxPairPrice,
          include_traps: includeTraps,
          compact,
          support_baseline: data.supportBaseline > 0 ? data.supportBaseline : undefined,
        }
      );
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      setOriginCached(respKey, payload, originMeta.origin, RESP_CACHE_TTL_MS, originMeta.snapshotDate);
      return jsonResponse({ ...payload, elapsed_ms: Date.now() - startMs }, 200, source, originCacheHeaders(originMeta, false), PUBLIC_CACHE_CONTROL);
    }

    // High-Scale SQL + FTS5 Catalog & Search (City-Independent Isolate Cache + Static Snapshot Shield)
    if (path === '/api/catalog' || path === '/api/search') {
      const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
      const baseKey = `resp:${path}:${canonicalSearchKey(url.searchParams, ['city'])}`;
      const cachedBase = getOriginCached<{ items: Array<ComponentItem & { delivery_est?: unknown }>; [k: string]: unknown }>(baseKey);
      if (cachedBase) {
        const localized = reattachCityToCatalogResult(cachedBase.payload, city);
        return jsonResponse(
          { ok: true, city, ...localized, elapsed_ms: Date.now() - startMs },
          200,
          'cache',
          originCacheHeaders(cachedBase, true),
          PUBLIC_CACHE_CONTROL
        );
      }

      const params: SqlCatalogParams = {
        q: (url.searchParams.get('q') || '').slice(0, 120) || undefined,
        vertical: url.searchParams.get('vertical') || undefined,
        category: url.searchParams.get('category') || undefined,
        brand: url.searchParams.get('brand') || undefined,
        store: url.searchParams.get('store') || 'all',
        min_price: Number(url.searchParams.get('min_price') || 0) || undefined,
        max_price: Number(url.searchParams.get('max_price') || 0) || undefined,
        sort: url.searchParams.get('sort') || undefined,
        limit: Number(url.searchParams.get('limit') || (path === '/api/search' ? 10 : 30)),
        offset: Number(url.searchParams.get('offset') || 0),
        panel: url.searchParams.get('panel') || undefined,
        res_tier: url.searchParams.get('res_tier') || undefined,
        min_hz: Number(url.searchParams.get('min_hz') || 0) || undefined,
        diag: url.searchParams.get('diag') || undefined,
        has_usbc: url.searchParams.get('has_usbc') === '1',
        has_dp: url.searchParams.get('has_dp') === '1',
        has_dgpu: url.searchParams.get('has_dgpu') === '1',
        has_5g: url.searchParams.get('has_5g') === '1',
        smart_tv: url.searchParams.get('smart_tv') === '1',
        has_anc: url.searchParams.get('has_anc') === '1',
        os_pref: url.searchParams.get('os') || undefined,
        min_ram: Number(url.searchParams.get('min_ram') || 0) || undefined,
        min_ssd: Number(url.searchParams.get('min_ssd') || 0) || undefined,
        min_vram: Number(url.searchParams.get('min_vram') || 0) || undefined,
        socket: url.searchParams.get('socket') || undefined,
        ram_type: url.searchParams.get('ram_type') || undefined,
        wireless: url.searchParams.get('wireless') || undefined,
        only_deals: url.searchParams.get('only_deals') === '1',
        include_facets: path !== '/api/search',
      };

      const { data: result, source } = await withD1Fallback(
        () => queryCatalogSql(db, params, city),
        () => queryCatalogFromSnapshot(env.ASSETS, params, city)
      );
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      setOriginCached(baseKey, result, originMeta.origin, RESP_CACHE_TTL_MS, originMeta.snapshotDate);
      return jsonResponse({ ok: true, city, ...result, elapsed_ms: Date.now() - startMs }, 200, source, originCacheHeaders(originMeta, false), PUBLIC_CACHE_CONTROL);
    }

    // Individual Full Product Profile Page (City-Independent Isolate Cache)
    if (path.startsWith('/api/item/')) {
      const itemId = safeDecodeSegment(path.slice('/api/item/'.length));
      if (!itemId || itemId.length > 100) return jsonResponse({ ok: false, error: 'Некорректный ID товара' }, 400);
      const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
      const respKey = `resp:item:${itemId}`;
      const cachedBase = getOriginCached<Record<string, unknown>>(respKey);
      if (cachedBase) {
        return jsonResponse(
          { ok: true, city, ...reattachCityToProfileResult(cachedBase.payload, city) },
          200,
          'cache',
          originCacheHeaders(cachedBase, true),
          PUBLIC_CACHE_CONTROL
        );
      }

      const { data: profile, source } = await withD1Fallback(
        () => getFullProductProfile(db, itemId, city),
        () => getFullProductProfileFromSnapshot(env.ASSETS, itemId, city)
      );
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      if (!profile) return jsonResponse({ ok: false, error: 'Товар не найден' }, 404, source, originCacheHeaders(originMeta, false));
      setOriginCached(respKey, profile, originMeta.origin, RESP_CACHE_TTL_MS, originMeta.snapshotDate);
      return jsonResponse({ ok: true, city, ...profile }, 200, source, originCacheHeaders(originMeta, false), PUBLIC_CACHE_CONTROL);
    }

    // Interactive Store Map (Single item GET mode)
    if (path === '/api/map') {
      const itemId = (url.searchParams.get('item_id') || '').trim().slice(0, 100);
      const cityQ = url.searchParams.get('city') || detectedCity?.id || 'kamensk';
      const { data: payload, source } = await withD1Fallback(
        () => buildStoreMapPayload(db, { city_query: cityQ, item_id: itemId || undefined }),
        () => buildStoreMapFromSnapshot(env.ASSETS, { city_query: cityQ, item_id: itemId || undefined })
      );
      return jsonResponse(payload, payload.ok ? 200 : 404, source, undefined, payload.ok ? PUBLIC_CACHE_CONTROL : 'no-store');
    }

    // Side-by-Side Comparison Matrix ("Only Differences" + Best-in-Row)
    if (path === '/api/compare') {
      const ids = (url.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12);
      const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
      const { data: items, source } = await withD1Fallback(
        () => loadItemsByIds(db, ids),
        () => loadItemsByIdsFromSnapshot(env.ASSETS, ids)
      );
      const matrix = buildComparisonMatrix(items, city);
      return jsonResponse({ ok: true, city, ...matrix }, 200, source, undefined, PUBLIC_CACHE_CONTROL);
    }

    // Real Price History per Item (reuses /api/item/:id cache!)
    if (path === '/api/price-history') {
      const itemId = (url.searchParams.get('item_id') || '').trim().slice(0, 100);
      const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
      if (!itemId) return jsonResponse({ ok: false, error: 'Требуется item_id' }, 400);
      const respKey = `resp:item:${itemId}`;
      const cachedBase = getOriginCached<Record<string, unknown>>(respKey);
      if (cachedBase) {
        return jsonResponse(
          { ok: true, city, ...reattachCityToProfileResult(cachedBase.payload, city) },
          200,
          'cache',
          originCacheHeaders(cachedBase, true),
          PUBLIC_CACHE_CONTROL
        );
      }
      const { data: profile, source } = await withD1Fallback(
        () => getFullProductProfile(db, itemId, city),
        () => getFullProductProfileFromSnapshot(env.ASSETS, itemId, city)
      );
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      if (!profile) return jsonResponse({ ok: false, error: 'Товар не найден' }, 404, source, originCacheHeaders(originMeta, false));
      setOriginCached(respKey, profile, originMeta.origin, RESP_CACHE_TTL_MS, originMeta.snapshotDate);
      return jsonResponse({ ok: true, city, ...profile }, 200, source, originCacheHeaders(originMeta, false), PUBLIC_CACHE_CONTROL);
    }

    // High-Scale SQL Deals Feed (City-Independent Isolate Cache)
    if (path === '/api/deals') {
      const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
      const category = url.searchParams.get('category') || 'all';
      const dealType = url.searchParams.get('deal_type') || 'all';
      const minDiscount = Number(url.searchParams.get('min_discount') || 0);
      const limit = Number(url.searchParams.get('limit') || 36);
      const respKey = `resp:deals:${category}:${dealType}:${minDiscount}:${limit}`;
      const cachedBase = getOriginCached<{ deals: Array<{ item: ComponentItem & { delivery_est?: unknown } }>; [k: string]: unknown }>(respKey);
      if (cachedBase) {
        return jsonResponse(
          { ok: true, city, ...reattachCityToDealsResult(cachedBase.payload, city) },
          200,
          'cache',
          originCacheHeaders(cachedBase, true),
          PUBLIC_CACHE_CONTROL
        );
      }

      const { data: feed, source } = await withD1Fallback(
        () => queryDealsSql(db, { category, deal_type: dealType, min_discount: minDiscount, limit, city }),
        () => queryDealsFromSnapshot(env.ASSETS, { category, deal_type: dealType, min_discount: minDiscount, limit, city })
      );
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      setOriginCached(respKey, feed, originMeta.origin, RESP_CACHE_TTL_MS, originMeta.snapshotDate);
      return jsonResponse({ ok: true, city, ...feed }, 200, source, originCacheHeaders(originMeta, false), PUBLIC_CACHE_CONTROL);
    }

    // Price Sniper Alerts (HttpOnly Cookie Session Scoped — rejects ?owner= in URL!)
    if (path === '/api/alerts') {
      if (url.searchParams.has('owner')) {
        return jsonResponse(
          { ok: false, code: 'OWNER_QUERY_FORBIDDEN', error: 'Передача owner в URL запрещена; используйте HttpOnly сессию (/api/session)' },
          400
        );
      }
      const tgBotConfigured = Boolean(getOptSecret(env, 'TG_BOT_TOKEN') && String(env.BOT_USERNAME || '').trim());
      if (isD1QuotaBlocked()) {
        const originMeta = await resolveOriginMeta('snapshot', env.ASSETS);
        return jsonResponse(
          {
            ok: true,
            degraded_mode: true,
            authenticated: false,
            alerts: [],
            telegram_configured: Boolean(getOptSecret(env, 'TG_BOT_TOKEN')),
            telegram_bot_configured: tgBotConfigured,
            bot_username: env.BOT_USERNAME || '',
          },
          200,
          'snapshot',
          originCacheHeaders(originMeta, false)
        );
      }
      const { data: alertPayload, source } = await withD1Fallback(
        async () => {
          const sess = await resolveUserSession(request, db);
          if (!sess) return { authenticated: false, alerts: [] as Array<Record<string, unknown>> };
          const alerts = await listPriceAlerts(db, undefined, sess.owner_key);
          if (!alerts.length) return { authenticated: true, alerts: [] as Array<Record<string, unknown>> };
          const itemIds = [...new Set(alerts.map((a) => a.item_id))];
          const items = await loadItemsByIds(db, itemIds);
          const byId = new Map(items.map((it) => [it.id, it]));
          return {
            authenticated: true,
            alerts: alerts.map((a) => {
              const item = byId.get(a.item_id);
              return {
                ...a,
                live_price: item?.price || a.last_seen_price,
                live_store: item?.store || '',
                live_url: item?.url || '',
                image_url: item?.image_url || '',
              };
            }),
          };
        },
        async () => ({ authenticated: false, alerts: [] as Array<Record<string, unknown>> })
      );
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      return jsonResponse(
        {
          ok: true,
          degraded_mode: source === 'snapshot',
          authenticated: alertPayload.authenticated,
          alerts: alertPayload.alerts,
          telegram_configured: Boolean(getOptSecret(env, 'TG_BOT_TOKEN')),
          telegram_bot_configured: tgBotConfigured,
          bot_username: env.BOT_USERNAME || '',
        },
        200,
        source,
        originCacheHeaders(originMeta, false)
      );
    }

    // Virtual Garage (HttpOnly Cookie Session Scoped — rejects ?owner= in URL!)
    if (path === '/api/garage') {
      if (url.searchParams.has('owner')) {
        return jsonResponse(
          { ok: false, code: 'OWNER_QUERY_FORBIDDEN', error: 'Передача owner в URL запрещена; используйте HttpOnly сессию (/api/session)' },
          400
        );
      }
      if (isD1QuotaBlocked()) {
        const originMeta = await resolveOriginMeta('snapshot', env.ASSETS);
        return jsonResponse(
          { ok: true, degraded_mode: true, authenticated: false, items: [] },
          200,
          'snapshot',
          originCacheHeaders(originMeta, false)
        );
      }
      const { data: garagePayload, source } = await withD1Fallback(
        async () => {
          const sess = await resolveUserSession(request, db);
          if (!sess) return { authenticated: false, items: [] as unknown[] };
          const items = await listGarageWithUpgrades(db, sess.owner_key);
          return { authenticated: true, items };
        },
        async () => ({ authenticated: false, items: [] as unknown[] })
      );
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      return jsonResponse(
        {
          ok: true,
          degraded_mode: source === 'snapshot',
          authenticated: garagePayload.authenticated,
          items: garagePayload.items,
        },
        200,
        source,
        originCacheHeaders(originMeta, false)
      );
    }

    // Cloud Saved Build (Returns 503 degraded when D1 is unavailable instead of false 404)
    if (path.startsWith('/api/builds/')) {
      const id = safeDecodeSegment(path.slice('/api/builds/'.length));
      if (!id || !/^bld_[a-zA-Z0-9_-]{6,32}$/.test(id)) {
        return jsonResponse({ ok: false, error: 'Сборка не найдена' }, 404);
      }
      if (isD1QuotaBlocked()) {
        const originMeta = await resolveOriginMeta('snapshot', env.ASSETS);
        return jsonResponse(
          { ok: false, degraded: true, error: 'Сервис сохранённых сборок временно недоступен' },
          503,
          'snapshot',
          originCacheHeaders(originMeta, false)
        );
      }
      try {
        const b = await getCloudBuild(db, id);
        if (!b) return jsonResponse({ ok: false, error: 'Сборка не найдена' }, 404, 'd1');
        return jsonResponse({ ok: true, build: b }, 200, 'd1');
      } catch (err) {
        if (isD1QuotaError(err)) markD1QuotaBlocked(err);
        const originMeta = await resolveOriginMeta('snapshot', env.ASSETS);
        return jsonResponse(
          { ok: false, degraded: true, error: 'Сервис сохранённых сборок временно недоступен' },
          503,
          'snapshot',
          originCacheHeaders(originMeta, false)
        );
      }
    }

    if (path === '/api/sync-live-status') {
      const { data: meta, source } = await withD1Fallback(
        async () => {
          const summary = await loadFastMetaSummary(db);
          let storesStatus: Array<Record<string, unknown>> = [];
          try {
            const stRes = await db
              .prepare('SELECT source_id, category, last_checked_at, last_complete_at, items_seen, status, last_error FROM sync_source_state ORDER BY source_id ASC, category ASC')
              .all<Record<string, unknown>>();
            storesStatus = stRes.results || [];
          } catch {
            storesStatus = [];
          }
          return { summary, storesStatus };
        },
        async () => ({ summary: await loadMetaFromSnapshot(env.ASSETS), storesStatus: [] as Array<Record<string, unknown>> })
      );
      const summary = meta.summary;
      const lastSyncObj = (summary.lastSync || null) as Record<string, unknown> | null;
      const lastSyncMeta = (lastSyncObj?.meta && typeof lastSyncObj.meta === 'object' ? lastSyncObj.meta : {}) as Record<string, unknown>;
      const totalVerifiedOffers = Number(lastSyncMeta.total_verified_offers ?? lastSyncMeta.offers ?? summary.totalInStock ?? 0);
      const modelsCovered = Number(lastSyncMeta.models_covered ?? lastSyncMeta.items ?? summary.pcInStock ?? 0);
      const totalModels = Number(lastSyncMeta.total_models ?? totalVerifiedOffers ?? 0);
      const normalizedLastResult = lastSyncObj
        ? {
            ...lastSyncObj,
            total_verified_offers: totalVerifiedOffers,
            models_covered: modelsCovered,
            total_models: totalModels,
          }
        : null;
      return jsonResponse(
        {
          ok: true,
          running: false,
          status: source === 'snapshot' ? 'degraded' : lastSyncObj ? 'ok' : 'idle',
          degraded_mode: source === 'snapshot',
          source,
          last_sync_at: lastSyncObj?.verified_at || lastSyncObj?.synced_at || null,
          total_verified_offers: totalVerifiedOffers,
          models_covered: modelsCovered,
          total_models: totalModels,
          stores_status: meta.storesStatus,
          last_result: normalizedLastResult,
          error: null,
          stores: summary.stores,
          last_sync: lastSyncObj,
        },
        200,
        source
      );
    }

    // Admin-only diagnostic probe (prevents leaking token prefix & unauthenticated outbound probes)
    if (path === '/api/yandex-status') {
      const session = await authenticateAdminRequest(request, env.DB, env, ctx);
      if (!session) {
        return jsonResponse({ ok: false, error: 'Доступно только администратору' }, 403);
      }
      const status = await probeYandexStatus(getOptSecret(env, 'YANDEX_MARKET_TOKEN'));
      return jsonResponse({ ok: true, yandex: status });
    }
  }

  // ---------- DELETE Routes ----------
  if (method === 'DELETE') {
    if (path.startsWith('/api/alerts/')) {
      if (url.searchParams.has('owner')) {
        return jsonResponse(
          { ok: false, code: 'OWNER_QUERY_FORBIDDEN', error: 'Передача owner в URL запрещена; используйте HttpOnly сессию (/api/session)' },
          400
        );
      }
      const rlRes = checkPublicWriteRateLimit(request);
      if (rlRes) return rlRes;
      if (isD1QuotaBlocked()) return quotaShieldResponse();
      const sess = await resolveUserSession(request, db);
      if (!sess) {
        return jsonResponse({ ok: false, code: 'SESSION_REQUIRED', error: 'Требуется активная пользовательская сессия' }, 401);
      }
      const id = safeDecodeSegment(path.slice('/api/alerts/'.length));
      if (!id) return jsonResponse({ ok: false, error: 'Некорректный ID отслеживания' }, 400);
      const removed = await deletePriceAlert(db, id, sess.owner_key);
      return jsonResponse({ ok: removed, id }, removed ? 200 : 404);
    }
    if (path.startsWith('/api/garage/')) {
      if (url.searchParams.has('owner')) {
        return jsonResponse(
          { ok: false, code: 'OWNER_QUERY_FORBIDDEN', error: 'Передача owner в URL запрещена; используйте HttpOnly сессию (/api/session)' },
          400
        );
      }
      const rlRes = checkPublicWriteRateLimit(request);
      if (rlRes) return rlRes;
      if (isD1QuotaBlocked()) return quotaShieldResponse();
      const sess = await resolveUserSession(request, db);
      if (!sess) {
        return jsonResponse({ ok: false, code: 'SESSION_REQUIRED', error: 'Требуется активная пользовательская сессия' }, 401);
      }
      const id = safeDecodeSegment(path.slice('/api/garage/'.length));
      if (!id) return jsonResponse({ ok: false, error: 'Некорректный ID устройства' }, 400);
      const removed = await deleteGarageItem(db, id, sess.owner_key);
      return jsonResponse({ ok: removed, id }, removed ? 200 : 404);
    }
  }

  // ---------- POST Routes ----------
  if (method === 'POST') {
    const maxBody = path === '/api/sync-yml' ? MAX_YML_BODY_BYTES : MAX_JSON_BODY_BYTES;
    const parsedBody = await readJsonBodySafe(request, maxBody);
    if (!parsedBody.ok) {
      return jsonResponse({ ok: false, error: parsedBody.error }, parsedBody.status);
    }
    const body = parsedBody.data;

    if (path === '/api/session') {
      const rlRes = checkPublicWriteRateLimit(request);
      if (rlRes) return rlRes;
      if (isD1QuotaBlocked()) return quotaShieldResponse();
      const existing = await resolveUserSession(request, db);
      if (existing) {
        return jsonResponse({ ok: true, authenticated: true, reused: true, migrated: false }, 200, 'd1');
      }
      const legacyOwner = typeof body.legacy_owner === 'string' ? body.legacy_owner : undefined;
      const created = await createUserSession(db, legacyOwner);
      return jsonResponse(
        { ok: true, authenticated: true, reused: false, migrated: created.migrated },
        200,
        'd1',
        { 'Set-Cookie': buildUserSessionCookieHeader(created.sidToken, request.url, false) }
      );
    }

    if (path === '/api/session/revoke') {
      const rlRes = checkPublicWriteRateLimit(request);
      if (rlRes) return rlRes;
      if (!isD1QuotaBlocked()) {
        await revokeUserSession(request, db).catch(() => false);
      }
      return jsonResponse(
        { ok: true, revoked: true },
        200,
        undefined,
        { 'Set-Cookie': buildUserSessionCookieHeader('', request.url, true) }
      );
    }

    if (path === '/api/recommend') {
      const req = parseUserRequest(body);
      const recKey = `resp:rec:${JSON.stringify(req)}`;
      const cachedRec = getOriginCached<Record<string, unknown>>(recKey);
      if (cachedRec) {
        return jsonResponse(cachedRec.payload, 200, 'cache', originCacheHeaders(cachedRec, true));
      }

      const { data: loaded, source } = await withD1Fallback(
        async () => {
          const cat = await loadPcBuilderCatalog(db, req.store_filter);
          const allCat = req.store_filter === 'all' ? cat : await loadPcBuilderCatalog(db, 'all');
          let monitors: ComponentItem[] = [];
          let monitorStoreFallback = false;
          if (req.include_monitor) {
            monitors = await loadMonitorsForBuilder(db, req.store_filter);
            if (!monitors.length && req.store_filter !== 'all') {
              monitors = await loadMonitorsForBuilder(db, 'all');
              monitorStoreFallback = monitors.length > 0;
            }
          }
          return { cat, allCat, monitors, monitorStoreFallback };
        },
        async () => {
          const cat = await loadPcBuilderCatalogFromSnapshot(env.ASSETS, req.store_filter);
          const allCat = req.store_filter === 'all' ? cat : await loadPcBuilderCatalogFromSnapshot(env.ASSETS, 'all');
          let monitors: ComponentItem[] = [];
          let monitorStoreFallback = false;
          if (req.include_monitor) {
            monitors = await loadMonitorsFromSnapshot(env.ASSETS, req.store_filter);
            if (!monitors.length && req.store_filter !== 'all') {
              monitors = await loadMonitorsFromSnapshot(env.ASSETS, 'all');
              monitorStoreFallback = monitors.length > 0;
            }
          }
          return { cat, allCat, monitors, monitorStoreFallback };
        }
      );
      const byIdWithPinned = await withExtraCatalogParts(
        db,
        env.ASSETS,
        loaded.cat.byId,
        Object.values(req.pinned_ids),
        source,
        req.store_filter
      );
      const res = solvePcBuilds(loaded.cat.pcByCategory, byIdWithPinned, req, loaded.cat.lastSync, loaded.monitors, {
        monitorStoreFallback: loaded.monitorStoreFallback,
      });
      const originMeta = await resolveOriginMeta(source, env.ASSETS);
      setOriginCached(recKey, res as Record<string, unknown>, originMeta.origin, RECOMMEND_CACHE_TTL_MS, originMeta.snapshotDate);
      console.log(JSON.stringify({ message: 'recommend', profile: req.profile, budget: req.budget, ok: res.ok, source, ms: Date.now() - startMs }));
      return jsonResponse(res, 200, source, originCacheHeaders(originMeta, false));
    }

    if (path === '/api/evaluate') {
      const req = parseUserRequest((body.request as Record<string, unknown>) || {});
      const partIds =
        body.part_ids && typeof body.part_ids === 'object' && !Array.isArray(body.part_ids)
          ? (body.part_ids as Record<string, unknown>)
          : {};
      const { data: cat, source } = await withD1Fallback(
        () => loadPcBuilderCatalog(db, req.store_filter),
        () => loadPcBuilderCatalogFromSnapshot(env.ASSETS, req.store_filter)
      );
      const valid = await validateSlotPartMap(db, env.ASSETS, partIds, source, ALLOWED_BUILDER_CATS);
      if (!valid.ok) {
        return jsonResponse({ ok: false, code: valid.code, error: valid.error, invalid_slots: valid.invalid_slots }, 400, source);
      }
      const normalizedPartIds: Record<string, string | null> = {};
      for (const { slot, id } of valid.slotIds) normalizedPartIds[slot] = id;
      const byIdWithExtras = await withExtraCatalogParts(
        db,
        env.ASSETS,
        cat.byId,
        Object.values(normalizedPartIds),
        source,
        req.store_filter
      );
      return jsonResponse(evaluateCustomBuild(byIdWithExtras, normalizedPartIds, req), 200, source);
    }

    if (path === '/api/configurator/candidates') {
      const rawCat = String(body.category || '').trim().toLowerCase();
      if (!isConfiguratorSlot(rawCat)) {
        return jsonResponse({ ok: false, error: 'Укажите корректную категорию комплектующих' }, 400);
      }
      const category = rawCat;
      const storeFilter = normalizeStoreFilter(body.store_filter);
      const rawSel =
        body.selected_ids && typeof body.selected_ids === 'object' && !Array.isArray(body.selected_ids)
          ? (body.selected_ids as Record<string, unknown>)
          : {};
      const otherIds: Array<{ slot: ConfiguratorSlot; id: string }> = [];
      for (const [k, v] of Object.entries(rawSel)) {
        const slot = k.trim().toLowerCase();
        if (!isConfiguratorSlot(slot) || slot === category) continue;
        if (typeof v === 'string' && v.trim()) {
          otherIds.push({ slot, id: v.trim().slice(0, 100) });
        }
      }
      const uniqueSelectedIds = [...new Set(otherIds.map((x) => x.id))];

      const { data: loaded, source } = await withD1Fallback(
        async () => {
          const [catItems, selItems] = await Promise.all([
            loadConfiguratorCategory(db, category, 'all'),
            uniqueSelectedIds.length ? loadItemsByIds(db, uniqueSelectedIds) : Promise.resolve([]),
          ]);
          return { catItems, selItems };
        },
        async () => {
          const [catItems, selItems] = await Promise.all([
            loadConfiguratorCategoryFromSnapshot(env.ASSETS, category, 'all'),
            uniqueSelectedIds.length ? loadItemsByIdsFromSnapshot(env.ASSETS, uniqueSelectedIds) : Promise.resolve([]),
          ]);
          return { catItems, selItems };
        }
      );

      const selById = new Map(loaded.selItems.map((it) => [it.id, it]));
      const selectedParts: Partial<Record<ConfiguratorSlot, ComponentItem | null>> = {};
      for (const { slot, id } of otherIds) {
        selectedParts[slot] = selById.get(id) ?? null;
      }

      const rawSort = String(body.sort || 'benefit_desc');
      const sort: 'benefit_desc' | 'score_desc' | 'price_asc' | 'price_desc' =
        rawSort === 'score_desc' || rawSort === 'price_asc' || rawSort === 'price_desc' ? rawSort : 'benefit_desc';
      const sanitizedSpecMap = body.spec_filters ? sanitizeSpecFilters({ [category]: body.spec_filters }) : {};

      const result = queryConfiguratorCandidates(loaded.catItems, selectedParts, {
        category,
        store_filter: storeFilter,
        q: String(body.q || '').slice(0, 120),
        sort,
        only_compatible: body.only_compatible !== false,
        spec_filters: sanitizedSpecMap[category],
        min_price: Number(body.min_price || 0) || undefined,
        max_price: Number(body.max_price || 0) || undefined,
        limit: Number(body.limit || 24),
        offset: Number(body.offset || 0),
      });

      return jsonResponse({ ok: true, ...result, elapsed_ms: Date.now() - startMs }, 200, source);
    }

    if (path === '/api/configurator/evaluate') {
      const city = String(body.city || detectedCity?.id || 'kamensk');
      const rawProfile = String(body.profile || 'gaming');
      const profile: Profile = (['gaming', 'local_ai', 'workstation', 'office', 'all_round'] as const).includes(rawProfile as Profile)
        ? (rawProfile as Profile)
        : 'gaming';
      const rawParts =
        body.part_ids && typeof body.part_ids === 'object' && !Array.isArray(body.part_ids)
          ? (body.part_ids as Record<string, unknown>)
          : {};
      const slotSet = new Set<string>(CONFIGURATOR_SLOTS);
      const uniqueIds = [...new Set(Object.values(rawParts).filter((v): v is string => typeof v === 'string' && Boolean(v.trim())).map((v) => v.trim().slice(0, 100)))].slice(0, 16);

      const { data: loadedItems, source } = await withD1Fallback(
        () => (uniqueIds.length ? loadItemsByIds(db, uniqueIds) : Promise.resolve([])),
        () => (uniqueIds.length ? loadItemsByIdsFromSnapshot(env.ASSETS, uniqueIds) : Promise.resolve([]))
      );
      const hintMap = new Map(loadedItems.map((it) => [it.id, it]));
      const valid = await validateSlotPartMap(db, env.ASSETS, rawParts, source, slotSet, hintMap);
      if (!valid.ok) {
        return jsonResponse({ ok: false, code: valid.code, error: valid.error, invalid_slots: valid.invalid_slots }, 400, source);
      }

      const selectedParts: Partial<Record<ConfiguratorSlot, ComponentItem | null>> = {};
      for (const { slot, id } of valid.slotIds) {
        selectedParts[slot] = valid.rawById.get(id) ?? null;
      }

      const rawOffers =
        body.selected_offers && typeof body.selected_offers === 'object' && !Array.isArray(body.selected_offers)
          ? (body.selected_offers as Record<string, string>)
          : {};

      const evaluation = evaluateConfiguratorBuild(selectedParts, {
        city,
        profile,
        selected_offers: rawOffers,
      });

      return jsonResponse(
        { ok: true, city: resolveCity(city), ...evaluation, elapsed_ms: Date.now() - startMs },
        200,
        source
      );
    }

    if (path === '/api/swap-candidates') {
      const req = parseUserRequest((body.request as Record<string, unknown>) || {});
      const partIds = (body.part_ids as Record<string, string | null>) || {};
      const category = String(body.category || '').trim() as BuildSlotCategory;
      if (!category || !ALLOWED_BUILDER_CATS.has(category)) return jsonResponse({ ok: false, error: 'Требуется корректная category' }, 400);
      const { data: loaded, source } = await withD1Fallback(
        async () => {
          const cat = await loadPcBuilderCatalog(db, req.store_filter);
          const allCat = req.store_filter === 'all' ? cat : await loadPcBuilderCatalog(db, 'all');
          let monitors: ComponentItem[] = [];
          let monitorStoreFallback = false;
          if (category === 'monitor') {
            monitors = await loadMonitorsForBuilder(db, req.store_filter);
            if (!monitors.length && req.store_filter !== 'all') {
              monitors = await loadMonitorsForBuilder(db, 'all');
              monitorStoreFallback = monitors.length > 0;
            }
          }
          return { cat, allCat, monitors, monitorStoreFallback };
        },
        async () => {
          const cat = await loadPcBuilderCatalogFromSnapshot(env.ASSETS, req.store_filter);
          const allCat = req.store_filter === 'all' ? cat : await loadPcBuilderCatalogFromSnapshot(env.ASSETS, 'all');
          let monitors: ComponentItem[] = [];
          let monitorStoreFallback = false;
          if (category === 'monitor') {
            monitors = await loadMonitorsFromSnapshot(env.ASSETS, req.store_filter);
            if (!monitors.length && req.store_filter !== 'all') {
              monitors = await loadMonitorsFromSnapshot(env.ASSETS, 'all');
              monitorStoreFallback = monitors.length > 0;
            }
          }
          return { cat, allCat, monitors, monitorStoreFallback };
        }
      );
      const baseForExtras = category === 'monitor' && loaded.monitorStoreFallback ? loaded.allCat.byId : loaded.cat.byId;
      const byIdWithExtras = await withExtraCatalogParts(
        db,
        env.ASSETS,
        baseForExtras,
        [...Object.values(partIds), ...Object.values(req.pinned_ids)],
        source,
        category === 'monitor' && loaded.monitorStoreFallback ? 'all' : req.store_filter
      );
      const swapRes = getSwapCandidatesList(loaded.cat.pcByCategory, byIdWithExtras, partIds, category, req, loaded.monitors);
      return jsonResponse({ ...swapRes, monitor_store_fallback: loaded.monitorStoreFallback }, 200, source);
    }

    if (path === '/api/delivery') {
      const city = resolveCity(String(body.city || detectedCity?.id || 'kamensk'));
      const items = Array.isArray(body.items)
        ? (body.items.slice(0, 30) as Array<{ store_id?: string; store_name?: string; category?: string; specs?: Record<string, unknown> }>)
        : [];
      return jsonResponse({ ok: true, delivery: calculateBuildDelivery(items, city) });
    }

    // Interactive Map for Full PC Build or Custom Multi-Item Set
    if (path === '/api/map') {
      const mapOpts = {
        city_query: String(body.city || detectedCity?.id || 'kamensk'),
        item_id: body.item_id ? String(body.item_id).slice(0, 100) : undefined,
        part_ids: (body.part_ids as Record<string, string | null>) || undefined,
        selected_offers: (body.selected_offers as Record<string, string>) || undefined,
      };
      const { data: payload, source } = await withD1Fallback(
        () => buildStoreMapPayload(db, mapOpts),
        () => buildStoreMapFromSnapshot(env.ASSETS, mapOpts)
      );
      return jsonResponse(payload, payload.ok ? 200 : 400, source);
    }

    // "Check Before Buying" Marketplace Link & Text Auditor
    if (path === '/api/audit-link') {
      const auditOpts = {
        url_or_text: String(body.url_or_text || '').slice(0, 600),
        user_price: Number(body.user_price || 0) || undefined,
        city_query: String(body.city || detectedCity?.id || 'kamensk'),
        selected_item_id: body.selected_item_id ? String(body.selected_item_id).trim().slice(0, 100) : undefined,
      };
      const { data: result, source } = await withD1Fallback(
        () => auditExternalListing(db, auditOpts),
        () => auditExternalListingFromSnapshot(env.ASSETS, auditOpts)
      );
      return jsonResponse(result, result.ok ? 200 : 400, source);
    }

    // Universal Device Bundle Compatibility Checker
    if (path === '/api/bundle-check') {
      const ids = Array.isArray(body.item_ids) ? body.item_ids.slice(0, 8).map((x) => String(x).slice(0, 100)) : [];
      const { data: result, source } = await withD1Fallback(
        () => checkDeviceBundleCompatibility(db, ids),
        () => checkDeviceBundleFromSnapshot(env.ASSETS, ids)
      );
      return jsonResponse(result, result.ok ? 200 : 400, source);
    }

    // Virtual Garage Add Item (HttpOnly Cookie Session Scoped + Category & Limit Validated)
    if (path === '/api/garage') {
      if (url.searchParams.has('owner')) {
        return jsonResponse(
          { ok: false, code: 'OWNER_QUERY_FORBIDDEN', error: 'Передача owner в URL запрещена; используйте HttpOnly сессию (/api/session)' },
          400
        );
      }
      const rlRes = checkPublicWriteRateLimit(request);
      if (rlRes) return rlRes;
      if (isD1QuotaBlocked()) return quotaShieldResponse();
      const sess = await resolveUserSession(request, db);
      if (!sess) {
        return jsonResponse({ ok: false, code: 'SESSION_REQUIRED', error: 'Требуется активная пользовательская сессия' }, 401);
      }
      const ownerKey = sess.owner_key;
      const name = String(body.name || '').trim();
      const category = String(body.category || '').trim();
      if (!name || !category || !ALLOWED_GARAGE_CATS.has(category)) {
        return jsonResponse({ ok: false, error: 'Укажите название и корректную категорию устройства' }, 400);
      }
      try {
        const created = await addGarageItem(db, {
          owner_key: ownerKey,
          item_id: String(body.item_id || '').slice(0, 80),
          name,
          category,
          purchase_date: String(body.purchase_date || ''),
          purchase_price: Number(body.purchase_price || 0),
          warranty_months: Number(body.warranty_months ?? 12),
          notes: String(body.notes || ''),
        });
        return jsonResponse({ ok: true, item: created });
      } catch (err) {
        if (isD1QuotaError(err)) throw err;
        return jsonResponse({ ok: false, error: err instanceof Error ? err.message : 'Не удалось добавить устройство' }, 400);
      }
    }

    // Cart Optimizer ("1 store vs split with delivery")
    if (path === '/api/cart-optimize') {
      const city = resolveCity(String(body.city || detectedCity?.id || 'kamensk'));
      const partIds = (body.part_ids as Record<string, string | null>) || {};
      const ids = Object.values(partIds).filter((x): x is string => Boolean(x)).slice(0, 16);
      const { data: loaded, source } = await withD1Fallback(
        () => loadItemsByIds(db, ids),
        () => loadItemsByIdsFromSnapshot(env.ASSETS, ids)
      );
      const byId = new Map(loaded.map((it) => [it.id, it]));
      const items: Array<{ key: string; part: (typeof loaded)[number] }> = [];
      const missingItems: Array<{ slot: string; id: string; reason: 'not_found' | 'out_of_stock' }> = [];
      for (const [key, pid] of Object.entries(partIds)) {
        if (!pid) continue;
        const part = byId.get(pid);
        if (!part) {
          missingItems.push({ slot: key, id: String(pid), reason: 'not_found' });
        } else if (!part.in_stock || !part.offers.some((o) => o.in_stock)) {
          missingItems.push({ slot: key, id: part.id, reason: 'out_of_stock' });
        } else {
          items.push({ key, part });
        }
      }
      const complete = missingItems.length === 0;
      const plans = optimizeCartPlans(items, city, { complete });
      return jsonResponse({ ok: true, city, complete, missing_items: missingItems, plans }, 200, source);
    }

    // Create Price Sniper Alert (HttpOnly Cookie Session Scoped + Rate/Cap Protected)
    if (path === '/api/alerts') {
      if (url.searchParams.has('owner')) {
        return jsonResponse(
          { ok: false, code: 'OWNER_QUERY_FORBIDDEN', error: 'Передача owner в URL запрещена; используйте HttpOnly сессию (/api/session)' },
          400
        );
      }
      const rlRes = checkPublicWriteRateLimit(request);
      if (rlRes) return rlRes;
      if (isD1QuotaBlocked()) return quotaShieldResponse();
      const sess = await resolveUserSession(request, db);
      if (!sess) {
        return jsonResponse({ ok: false, code: 'SESSION_REQUIRED', error: 'Требуется активная пользовательская сессия' }, 401);
      }
      const ownerKey = sess.owner_key;
      const itemId = String(body.item_id || '').trim().slice(0, 100);
      const targetPrice = Number(body.target_price || 0);
      if (!itemId || !Number.isFinite(targetPrice) || targetPrice < 100 || targetPrice > 50_000_000) {
        return jsonResponse({ ok: false, error: 'Укажите товар и желаемую цену от 100 ₽' }, 400);
      }
      const loaded = await loadItemsByIds(db, [itemId]);
      const item = loaded[0];
      if (!item) return jsonResponse({ ok: false, error: 'Товар не найден' }, 404);
      const contact = String(body.contact || '').trim().slice(0, 80);
      const rawChatId = String(body.chat_id || '').trim().slice(0, 32);
      const tgBotConfigured = Boolean(getOptSecret(env, 'TG_BOT_TOKEN') && String(env.BOT_USERNAME || '').trim());
      if (contact.startsWith('@')) {
        return jsonResponse(
          { ok: false, error: 'Укажите числовой Telegram Chat ID (узнайте его через /start у бота), @username не поддерживается' },
          400
        );
      }
      if (contact && !/^\-?\d{5,15}$/.test(contact)) {
        return jsonResponse({ ok: false, error: 'Контакт Telegram должен быть числовым Chat ID (от 5 до 15 цифр)' }, 400);
      }
      const chatId = /^\-?\d{5,15}$/.test(contact) ? contact : /^\-?\d{5,15}$/.test(rawChatId) ? rawChatId : '';
      if (chatId && !tgBotConfigured) {
        return jsonResponse(
          { ok: false, error: 'Telegram-бот не настроен на сервере; оставьте поле пустым для веб-отслеживания' },
          400
        );
      }
      const channel = chatId && tgBotConfigured ? 'telegram' : 'web';
      try {
        const alert = await createPriceAlert(db, {
          item_id: item.id,
          item_name: item.name,
          category: item.category,
          target_price: targetPrice,
          current_price: item.price,
          channel,
          contact,
          chat_id: chatId,
          owner_key: ownerKey,
        });
        return jsonResponse({ ok: true, alert });
      } catch (err) {
        if (isD1QuotaError(err)) throw err;
        return jsonResponse({ ok: false, error: err instanceof Error ? err.message : 'Не удалось создать отслеживание' }, 400);
      }
    }

    // Cloud Saved Build (Schema-Validated part_ids)
    if (path === '/api/builds') {
      const rlRes = checkPublicWriteRateLimit(request);
      if (rlRes) return rlRes;
      if (isD1QuotaBlocked()) return quotaShieldResponse();
      const title = String(body.title || 'Сборка КОНФИГ').slice(0, 120);
      const profile = String(body.profile || 'gaming').slice(0, 24);
      const city = String(body.city || 'kamensk').slice(0, 48);
      const budget = Math.max(0, Math.min(1_000_000_000, Math.round(Number(body.budget || 160000))));
      const totalPrice = Math.max(0, Math.min(1_000_000_000, Math.round(Number(body.total_price || 0))));
      const rawPartIds =
        body.part_ids && typeof body.part_ids === 'object' && !Array.isArray(body.part_ids)
          ? (body.part_ids as Record<string, unknown>)
          : {};
      const partIds: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(rawPartIds)) {
        if (!ALLOWED_PC_CATS.has(k)) continue;
        partIds[k] = typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : null;
      }
      const saved = await saveCloudBuild(db, { title, profile, city, budget, part_ids: partIds, total_price: totalPrice });
      return jsonResponse({ ok: true, ...saved, share_url: `${env.PUBLIC_BASE_URL}/?build=${saved.id}` });
    }

    // Live Edge Sync — STRICTLY ADMIN ONLY (prevents unauthenticated D1 write exhaustion & SSRF DoS)
    if (path === '/api/sync-live') {
      if (!isAllowedAdminOrigin(request)) {
        return jsonResponse({ ok: false, error: 'Недопустимый источник запроса (CSRF)' }, 403);
      }
      const session = await authenticateAdminRequest(request, env.DB, env, ctx);
      if (!session) {
        return jsonResponse({ ok: false, error: 'Синхронизация витрин доступна только администратору' }, 403);
      }
      if (isD1QuotaBlocked()) return quotaShieldResponse();
      const tgToken = getOptSecret(env, 'TG_BOT_TOKEN');
      const result = await runLiveEdgeSync(db, tgToken, env.PUBLIC_BASE_URL);
      console.log(JSON.stringify({ message: 'sync-live completed', offers: result.total_verified_offers, changed: result.offers_changed, ms: Date.now() - startMs }));
      return jsonResponse({ ok: true, started: true, running: false, result });
    }

    // Partner YML/XML Feed Import — STRICTLY ADMIN ONLY (prevents catalog poisoning & phishing URL injection)
    if (path === '/api/sync-yml') {
      if (!isAllowedAdminOrigin(request)) {
        return jsonResponse({ ok: false, error: 'Недопустимый источник запроса (CSRF)' }, 403);
      }
      const session = await authenticateAdminRequest(request, env.DB, env, ctx);
      if (!session) {
        return jsonResponse({ ok: false, error: 'Импорт YML-фидов доступен только администратору' }, 403);
      }
      if (isD1QuotaBlocked()) return quotaShieldResponse();
      const xmlContent = String(body.xml_content || '');
      if (!xmlContent || xmlContent.length < 40) {
        return jsonResponse({ ok: false, error: 'Загрузите корректный файл YML / XML' }, 400);
      }
      const sourceLabel = String(body.source_label || 'partner_yml').slice(0, 48);
      const tgToken = getOptSecret(env, 'TG_BOT_TOKEN');
      const summary = await ingestYmlFeedXml(db, xmlContent, sourceLabel, tgToken, env.PUBLIC_BASE_URL);
      return jsonResponse({ ok: true, sync: summary });
    }

    // Telegram Bot Webhook — requires X-Telegram-Bot-Api-Secret-Token verification (fail-closed)
    if (path === '/api/telegram/webhook') {
      const expectedSecret = getOptSecret(env, 'TG_WEBHOOK_SECRET');
      const providedSecret = (request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '').trim();
      if (!expectedSecret || !constantTimeEqual(providedSecret, expectedSecret)) {
        return jsonResponse({ ok: false, error: 'Forbidden' }, 403);
      }
      const tgToken = getOptSecret(env, 'TG_BOT_TOKEN');
      ctx.waitUntil(
        handleTelegramWebhook(db, body as never, tgToken, env.PUBLIC_BASE_URL).catch((e) => {
          console.warn(JSON.stringify({ message: 'telegram webhook err', error: String(e) }));
        })
      );
      return jsonResponse({ ok: true });
    }
  }

  return jsonResponse({ ok: false, error: 'Unknown API endpoint' }, 404);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    const cf = request.cf as { city?: string; country?: string; colo?: string } | undefined;
    const detectedCity = resolveCityFromCf(cf?.city, cf?.country);

    if (!path.startsWith('/api/')) {
      // Block direct external scraping of internal snapshot shards
      if (path === '/_snap' || path.startsWith('/_snap/')) {
        return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS });
      }
      if (!env.ASSETS) {
        return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS });
      }
      if (method === 'GET' && (path === '/' || path === '/index.html')) {
        try {
          const tplReq = new Request(new URL('/index.html', url.origin).toString());
          const tplRes = await env.ASSETS.fetch(tplReq);
          const tplType = (tplRes.headers.get('Content-Type') || '').toLowerCase();
          if (tplRes.ok && tplType.includes('text/html')) {
            const rawHtml = await tplRes.text();
            const cityParam = url.searchParams.get('city');
            const selectedCity =
              cityParam && cityParam !== 'auto'
                ? resolveCity(cityParam)
                : detectedCity || resolveCity('kamensk');
            const reqMetrics = createRequestMetrics();
            const trackedDb = instrumentD1(env.DB, reqMetrics);
            const { data: meta, source } = await withD1Fallback(
              () => loadFastMetaSummary(trackedDb),
              () => loadMetaFromSnapshot(env.ASSETS)
            );
            const originMeta = await resolveOriginMeta(source, env.ASSETS);
            const metaPayload = buildMetaPayload(meta, source, originMeta, selectedCity, detectedCity, env);
            const kpiHtml = renderSsrHomeKpiHtml(metaPayload);
            const gridHtml = renderSsrHomeStatsGridHtml(metaPayload);
            const bootScript = `<script type="application/json" id="ssr-boot-meta">${JSON.stringify(metaPayload).replace(/</g, '\\u003c')}</script>`;
            const rendered = rawHtml
              .replace('<!--SSR_HOME_KPI-->', kpiHtml)
              .replace('<!--SSR_HOME_STATS_GRID-->', gridHtml)
              .replace('<!--SSR_META_JSON-->', bootScript);
            return withSecurityHeaders(
              new Response(rendered, {
                status: 200,
                headers: {
                  'Content-Type': 'text/html; charset=utf-8',
                  'Cache-Control': 'public, max-age=60, must-revalidate',
                  'X-Data-Source': source === 'd1' && reqMetrics.d1Queries === 0 ? 'cache' : source,
                },
              }),
              true
            );
          }
          return withSecurityHeaders(tplRes, tplType.includes('text/html'));
        } catch (err) {
          console.warn(JSON.stringify({ message: 'ssr index fallback', error: err instanceof Error ? err.message : String(err) }));
        }
      }
      const assetRes = await env.ASSETS.fetch(request);
      const ctype = (assetRes.headers.get('Content-Type') || '').toLowerCase();
      return withSecurityHeaders(assetRes, ctype.includes('text/html'));
    }

    const startMs = Date.now();
    // Cloudflare Edge Geo auto-city detection (0 ms latency!)
    if (path.startsWith('/api/admin/')) {
      return handleAdminApi(request, env, ctx, url, path, method, cf?.colo || '');
    }

    const reqMetrics = createRequestMetrics();
    const trackedDb = instrumentD1(env.DB, reqMetrics);

    let response: Response;
    try {
      response = await handlePublicApi(request, env, trackedDb, ctx, url, path, method, startMs, detectedCity);
    } catch (err) {
      if (isD1QuotaError(err)) {
        markD1QuotaBlocked(err);
        console.warn(JSON.stringify({ message: 'd1 write quota reached', path, method, error: err instanceof Error ? err.message : String(err) }));
        response = jsonResponse({ ok: false, error: D1_WRITE_LIMIT_MSG, quota_exceeded: true }, 503, 'snapshot');
      } else {
        console.error(JSON.stringify({ message: 'api error', path, method, error: err instanceof Error ? err.message : String(err) }));
        response = jsonResponse({ ok: false, error: 'Внутренняя ошибка сервера' }, 500);
      }
    }

    const xSource = response.headers.get('X-Data-Source');
    // Accurately classify 0-D1-query responses served from isolate workerCache as 'cache'
    const isIsolateCacheHit = xSource === 'd1' && reqMetrics.d1Queries === 0;
    const resolvedSource: TelemetrySource = isIsolateCacheHit
      ? 'cache'
      : xSource === 'cache' || xSource === 'snapshot' || xSource === 'd1'
        ? xSource
        : reqMetrics.d1Queries > 0
          ? 'd1'
          : 'none';

    if (isIsolateCacheHit) {
      const updatedHeaders = new Headers(response.headers);
      updatedHeaders.set('X-Data-Source', 'cache');
      updatedHeaders.set('X-Cache-Status', 'hit');
      if (!updatedHeaders.has('X-Data-Origin')) updatedHeaders.set('X-Data-Origin', 'd1');
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: updatedHeaders,
      });
    }

    recordApiTelemetry({
      method,
      route: normalizeApiRoute(path),
      status: response.status,
      source: resolvedSource,
      durationMs: Date.now() - startMs,
      metrics: reqMetrics,
      city: cf?.city || '',
      country: cf?.country || '',
      colo: cf?.colo || '',
      quotaBlocked: response.status === 503 && isD1QuotaBlocked(),
    });
    ctx.waitUntil(maybeFlushTelemetry(env.DB).catch(() => {}));

    return response;
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (isD1QuotaBlocked()) {
      console.warn(JSON.stringify({ message: 'cron live sync skipped: d1 quota shield active' }));
      return;
    }
    const tgToken = getOptSecret(env, 'TG_BOT_TOKEN');
    const t0 = Date.now();
    const cronMetrics = createRequestMetrics();
    const trackedDb = instrumentD1(env.DB, cronMetrics);
    ctx.waitUntil(
      (async () => {
        try {
          const res = await runLiveEdgeSync(trackedDb, tgToken, env.PUBLIC_BASE_URL);
          recordApiTelemetry({
            method: 'CRON',
            route: '/cron/live-sync',
            status: 200,
            source: 'd1',
            durationMs: Date.now() - t0,
            metrics: cronMetrics,
            city: '',
            country: '',
            colo: cronMetrics.d1Colo || '',
          });
          if (!isD1QuotaBlocked()) {
            await maybeFlushTelemetry(env.DB, true);
          }
          console.log(
            JSON.stringify({
              message: 'cron live sync done',
              offers: res.total_verified_offers,
              changed: res.offers_changed,
              snapshots: res.snapshots_written,
              rows_written: cronMetrics.rowsWritten,
              rows_read: cronMetrics.rowsRead,
              alerts: res.alerts_triggered,
            })
          );
        } catch (err) {
          const isQuota = isD1QuotaError(err);
          if (isQuota) {
            markD1QuotaBlocked(err);
            recordApiTelemetry({
              method: 'CRON',
              route: '/cron/live-sync',
              status: 503,
              source: 'snapshot',
              durationMs: Date.now() - t0,
              metrics: cronMetrics,
              city: '',
              country: '',
              colo: cronMetrics.d1Colo || '',
              quotaBlocked: true,
            });
            console.warn(JSON.stringify({ message: 'cron live sync skipped due to d1 quota', error: err instanceof Error ? err.message : String(err) }));
          } else {
            recordApiTelemetry({
              method: 'CRON',
              route: '/cron/live-sync',
              status: 500,
              source: 'd1',
              durationMs: Date.now() - t0,
              metrics: cronMetrics,
              city: '',
              country: '',
              colo: cronMetrics.d1Colo || '',
            });
            console.error(JSON.stringify({ message: 'cron live sync error', error: err instanceof Error ? err.message : String(err) }));
          }
        }
      })()
    );
  },
} satisfies ExportedHandler<Env>;
