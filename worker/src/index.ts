import {
  createPriceAlert,
  deletePriceAlert,
  getCloudBuild,
  ingestYmlFeedXml,
  listPriceAlerts,
  loadFastMetaSummary,
  loadItemsByIds,
  loadPcBuilderCatalog,
  saveCloudBuild,
} from './db';
import {
  calculateBuildDelivery,
  listPopularCities,
  optimizeCartPlans,
  resolveCity,
  resolveCityFromCf,
  searchCities,
  TOTAL_CITIES_COUNT,
} from './delivery';
import { handleTelegramWebhook, runLiveEdgeSync } from './liveSync';
import { buildComparisonMatrix } from './search';
import { evaluateCustomBuild, getSwapCandidatesList, solvePcBuilds } from './solver';
import { parseUserRequest, type PcCategory } from './types';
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

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function getOptSecret(env: Env, key: string): string {
  const v = Reflect.get(env, key);
  return typeof v === 'string' ? v : '';
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const data = await request.json();
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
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

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (!path.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    const startMs = Date.now();
    // Cloudflare Edge Geo auto-city detection (0 ms latency!)
    const cf = request.cf as { city?: string; country?: string } | undefined;
    const detectedCity = resolveCityFromCf(cf?.city, cf?.country);

    try {
      // ---------- GET API Routes ----------
      if (method === 'GET') {
        if (path === '/api/health') {
          const meta = await loadFastMetaSummary(env.DB);
          return jsonResponse({
            ok: true,
            version: '4.0',
            runtime: 'cloudflare-workers-d1',
            public_url: env.PUBLIC_BASE_URL,
            total_models: meta.totalInStock,
            total_in_stock: meta.totalInStock,
            categories_count: Object.keys(meta.counts).length,
            stores: meta.stores,
            detected_city: detectedCity,
            cities: listPopularCities(),
            last_sync: meta.lastSync,
            telegram_configured: Boolean(getOptSecret(env, 'TG_BOT_TOKEN')),
          });
        }

        if (path === '/api/meta') {
          const cityParam = url.searchParams.get('city');
          const selectedCity =
            cityParam && cityParam !== 'auto'
              ? resolveCity(cityParam)
              : detectedCity || resolveCity('kamensk');
          const meta = await loadFastMetaSummary(env.DB);
          return jsonResponse({
            ok: true,
            cities: listPopularCities(),
            selected_city: selectedCity,
            detected_city: detectedCity,
            total_cities: TOTAL_CITIES_COUNT,
            stores: meta.stores,
            counts: meta.counts,
            vertical_counts: meta.verticalCounts,
            category_tree: CATEGORY_TREE,
            total_in_stock: meta.totalInStock,
            pc_in_stock: meta.pcInStock,
            last_sync: meta.lastSync,
            telegram_configured: Boolean(getOptSecret(env, 'TG_BOT_TOKEN')),
            bot_username: env.BOT_USERNAME || '',
          });
        }

        if (path === '/api/cities') {
          const q = url.searchParams.get('q') || '';
          const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit') || 24)));
          return jsonResponse({
            ok: true,
            query: q,
            total_cities: TOTAL_CITIES_COUNT,
            detected_city: detectedCity,
            cities: searchCities(q, limit),
          });
        }

        if (path === '/api/components') {
          const sf = url.searchParams.get('store_filter') || 'all';
          const category = url.searchParams.get('category') || '';
          const cat = await loadPcBuilderCatalog(env.DB, sf);
          if (category && category in cat.pcByCategory) {
            return jsonResponse({ ok: true, category, items: cat.pcByCategory[category as PcCategory] });
          }
          return jsonResponse({ ok: true, catalog: cat.pcByCategory });
        }

        // High-Scale SQL + FTS5 Catalog & Search (5,800-50,000+ products in <40ms!)
        if (path === '/api/catalog' || path === '/api/search') {
          const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
          const params: SqlCatalogParams = {
            q: url.searchParams.get('q') || undefined,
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
          };
          const result = await queryCatalogSql(env.DB, params, city);
          return jsonResponse({ ok: true, city, elapsed_ms: Date.now() - startMs, ...result });
        }

        // Individual Full Product Profile Page (Buy Timing, Red Flags, Store Trust, Alternatives)
        if (path.startsWith('/api/item/')) {
          const itemId = decodeURIComponent(path.slice('/api/item/'.length)).trim();
          const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
          const profile = await getFullProductProfile(env.DB, itemId, city);
          if (!profile) return jsonResponse({ ok: false, error: 'Товар не найден' }, 404);
          return jsonResponse({ ok: true, city, ...profile });
        }

        // Interactive Store Map (Single item GET mode)
        if (path === '/api/map') {
          const itemId = (url.searchParams.get('item_id') || '').trim();
          const cityQ = url.searchParams.get('city') || detectedCity?.id || 'kamensk';
          const payload = await buildStoreMapPayload(env.DB, { city_query: cityQ, item_id: itemId || undefined });
          return jsonResponse(payload, payload.ok ? 200 : 404);
        }

        // Side-by-Side Comparison Matrix ("Only Differences" + Best-in-Row)
        if (path === '/api/compare') {
          const ids = (url.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 6);
          const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
          const items = await loadItemsByIds(env.DB, ids);
          const matrix = buildComparisonMatrix(items, city);
          return jsonResponse({ ok: true, city, ...matrix });
        }

        // Real Price History per Item (backward-compatible + enriched!)
        if (path === '/api/price-history') {
          const itemId = (url.searchParams.get('item_id') || '').trim();
          const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
          if (!itemId) return jsonResponse({ ok: false, error: 'Требуется item_id' }, 400);
          const profile = await getFullProductProfile(env.DB, itemId, city);
          if (!profile) return jsonResponse({ ok: false, error: 'Товар не найден' }, 404);
          return jsonResponse({ ok: true, city, ...profile });
        }

        // High-Scale SQL Deals Feed with exact category split
        if (path === '/api/deals') {
          const city = resolveCity(url.searchParams.get('city') || detectedCity?.id || 'kamensk');
          const category = url.searchParams.get('category') || 'all';
          const dealType = url.searchParams.get('deal_type') || 'all';
          const minDiscount = Number(url.searchParams.get('min_discount') || 0);
          const limit = Number(url.searchParams.get('limit') || 36);
          const feed = await queryDealsSql(env.DB, { category, deal_type: dealType, min_discount: minDiscount, limit, city });
          return jsonResponse({ ok: true, city, ...feed });
        }

        // Price Sniper Alerts
        if (path === '/api/alerts') {
          const contact = url.searchParams.get('contact') || undefined;
          const alerts = await listPriceAlerts(env.DB, contact);
          const itemIds = [...new Set(alerts.map((a) => a.item_id))];
          const items = await loadItemsByIds(env.DB, itemIds);
          const byId = new Map(items.map((it) => [it.id, it]));
          const enriched = alerts.map((a) => {
            const item = byId.get(a.item_id);
            return {
              ...a,
              live_price: item?.price || a.last_seen_price,
              live_store: item?.store || '',
              live_url: item?.url || '',
              image_url: item?.image_url || '',
            };
          });
          return jsonResponse({
            ok: true,
            alerts: enriched,
            telegram_configured: Boolean(getOptSecret(env, 'TG_BOT_TOKEN')),
            bot_username: env.BOT_USERNAME || '',
          });
        }

        // Virtual Garage (Warranty Tracker + Algorithmic Upgrades)
        if (path === '/api/garage') {
          const owner = (url.searchParams.get('owner') || 'default').slice(0, 64);
          const items = await listGarageWithUpgrades(env.DB, owner);
          return jsonResponse({ ok: true, owner, items });
        }

        // Cloud Saved Build
        if (path.startsWith('/api/builds/')) {
          const id = path.slice('/api/builds/'.length).trim();
          const b = await getCloudBuild(env.DB, id);
          if (!b) return jsonResponse({ ok: false, error: 'Сборка не найдена' }, 404);
          return jsonResponse({ ok: true, build: b });
        }

        if (path === '/api/sync-live-status') {
          const meta = await loadFastMetaSummary(env.DB);
          return jsonResponse({
            ok: true,
            running: false,
            last_result: meta.lastSync,
            error: null,
            stores: meta.stores,
            last_sync: meta.lastSync,
          });
        }

        if (path === '/api/yandex-status') {
          const status = await probeYandexStatus(getOptSecret(env, 'YANDEX_MARKET_TOKEN'));
          return jsonResponse({ ok: true, yandex: status });
        }
      }

      // ---------- DELETE Routes ----------
      if (method === 'DELETE') {
        if (path.startsWith('/api/alerts/')) {
          const id = path.slice('/api/alerts/'.length).trim();
          const removed = await deletePriceAlert(env.DB, id);
          return jsonResponse({ ok: removed, id }, removed ? 200 : 404);
        }
        if (path.startsWith('/api/garage/')) {
          const id = path.slice('/api/garage/'.length).trim();
          const owner = (url.searchParams.get('owner') || 'default').slice(0, 64);
          const removed = await deleteGarageItem(env.DB, id, owner);
          return jsonResponse({ ok: removed, id }, removed ? 200 : 404);
        }
      }

      // ---------- POST Routes ----------
      if (method === 'POST') {
        const body = await readJsonBody(request);

        if (path === '/api/recommend') {
          const req = parseUserRequest(body);
          const cat = await loadPcBuilderCatalog(env.DB, req.store_filter);
          const allCat = req.store_filter === 'all' ? cat : await loadPcBuilderCatalog(env.DB, 'all');
          const res = solvePcBuilds(cat.pcByCategory, allCat.byId, req, cat.lastSync);
          console.log(JSON.stringify({ message: 'recommend', profile: req.profile, budget: req.budget, ok: res.ok, ms: Date.now() - startMs }));
          return jsonResponse(res);
        }

        if (path === '/api/evaluate') {
          const req = parseUserRequest((body.request as Record<string, unknown>) || {});
          const partIds = (body.part_ids as Record<string, string | null>) || {};
          const cat = await loadPcBuilderCatalog(env.DB, 'all');
          return jsonResponse(evaluateCustomBuild(cat.byId, partIds, req));
        }

        if (path === '/api/swap-candidates') {
          const req = parseUserRequest((body.request as Record<string, unknown>) || {});
          const partIds = (body.part_ids as Record<string, string | null>) || {};
          const category = String(body.category || '').trim() as PcCategory;
          if (!category) return jsonResponse({ ok: false, error: 'Требуется category' }, 400);
          const cat = await loadPcBuilderCatalog(env.DB, req.store_filter);
          const allCat = req.store_filter === 'all' ? cat : await loadPcBuilderCatalog(env.DB, 'all');
          return jsonResponse(getSwapCandidatesList(cat.pcByCategory, allCat.byId, partIds, category, req));
        }

        if (path === '/api/delivery') {
          const city = resolveCity(String(body.city || detectedCity?.id || 'kamensk'));
          const items = Array.isArray(body.items) ? (body.items as Array<{ store_id?: string; store_name?: string; category?: string; specs?: Record<string, unknown> }>) : [];
          return jsonResponse({ ok: true, delivery: calculateBuildDelivery(items, city) });
        }

        // Interactive Map for Full PC Build or Custom Multi-Item Set
        if (path === '/api/map') {
          const payload = await buildStoreMapPayload(env.DB, {
            city_query: String(body.city || detectedCity?.id || 'kamensk'),
            item_id: body.item_id ? String(body.item_id) : undefined,
            part_ids: (body.part_ids as Record<string, string | null>) || undefined,
            selected_offers: (body.selected_offers as Record<string, string>) || undefined,
          });
          return jsonResponse(payload, payload.ok ? 200 : 400);
        }

        // "Check Before Buying" Marketplace Link & Text Auditor
        if (path === '/api/audit-link') {
          const result = await auditExternalListing(env.DB, {
            url_or_text: String(body.url_or_text || ''),
            user_price: Number(body.user_price || 0) || undefined,
            city_query: String(body.city || detectedCity?.id || 'kamensk'),
          });
          return jsonResponse(result, result.ok ? 200 : 400);
        }

        // Universal Device Bundle Compatibility Checker
        if (path === '/api/bundle-check') {
          const ids = Array.isArray(body.item_ids) ? body.item_ids.map(String) : [];
          const result = await checkDeviceBundleCompatibility(env.DB, ids);
          return jsonResponse(result, result.ok ? 200 : 400);
        }

        // Virtual Garage Add Item
        if (path === '/api/garage') {
          const name = String(body.name || '').trim();
          const category = String(body.category || '').trim();
          if (!name || !category) return jsonResponse({ ok: false, error: 'Укажите название и категорию устройства' }, 400);
          const created = await addGarageItem(env.DB, {
            owner_key: String(body.owner || 'default').slice(0, 64),
            item_id: String(body.item_id || ''),
            name,
            category,
            purchase_date: String(body.purchase_date || ''),
            purchase_price: Number(body.purchase_price || 0),
            warranty_months: Number(body.warranty_months ?? 12),
            notes: String(body.notes || ''),
          });
          return jsonResponse({ ok: true, item: created });
        }

        // Cart Optimizer ("1 store vs split with delivery")
        if (path === '/api/cart-optimize') {
          const city = resolveCity(String(body.city || detectedCity?.id || 'kamensk'));
          const partIds = (body.part_ids as Record<string, string | null>) || {};
          const ids = Object.values(partIds).filter((x): x is string => Boolean(x));
          const loaded = await loadItemsByIds(env.DB, ids);
          const byId = new Map(loaded.map((it) => [it.id, it]));
          const items: Array<{ key: string; part: (typeof loaded)[number] }> = [];
          for (const [key, pid] of Object.entries(partIds)) {
            if (!pid) continue;
            const part = byId.get(pid);
            if (part && part.in_stock) items.push({ key, part });
          }
          const plans = optimizeCartPlans(items, city);
          return jsonResponse({ ok: true, city, plans });
        }

        // Create Price Sniper Alert
        if (path === '/api/alerts') {
          const itemId = String(body.item_id || '').trim();
          const targetPrice = Number(body.target_price || 0);
          if (!itemId || !Number.isFinite(targetPrice) || targetPrice < 100) {
            return jsonResponse({ ok: false, error: 'Укажите товар и желаемую цену от 100 ₽' }, 400);
          }
          const loaded = await loadItemsByIds(env.DB, [itemId]);
          const item = loaded[0];
          if (!item) return jsonResponse({ ok: false, error: 'Товар не найден' }, 404);
          const contact = String(body.contact || '').trim();
          const chatId = /^\-?\d{5,15}$/.test(contact) ? contact : String(body.chat_id || '').trim();
          const channel = chatId || contact.startsWith('@') ? 'telegram' : 'web';
          const alert = await createPriceAlert(env.DB, {
            item_id: item.id,
            item_name: item.name,
            category: item.category,
            target_price: targetPrice,
            current_price: item.price,
            channel,
            contact,
            chat_id: chatId,
          });
          return jsonResponse({ ok: true, alert });
        }

        // Cloud Saved Build
        if (path === '/api/builds') {
          const title = String(body.title || 'Сборка КОНФИГ').slice(0, 120);
          const profile = String(body.profile || 'gaming');
          const city = String(body.city || 'kamensk');
          const budget = Number(body.budget || 160000);
          const totalPrice = Number(body.total_price || 0);
          const partIds = (body.part_ids as Record<string, string | null>) || {};
          const saved = await saveCloudBuild(env.DB, { title, profile, city, budget, part_ids: partIds, total_price: totalPrice });
          return jsonResponse({ ok: true, ...saved, share_url: `${env.PUBLIC_BASE_URL}/?build=${saved.id}` });
        }

        // Live Edge Sync
        if (path === '/api/sync-live') {
          const tgToken = getOptSecret(env, 'TG_BOT_TOKEN');
          const result = await runLiveEdgeSync(env.DB, tgToken, env.PUBLIC_BASE_URL);
          console.log(JSON.stringify({ message: 'sync-live completed', offers: result.total_verified_offers, ms: Date.now() - startMs }));
          return jsonResponse({ ok: true, started: true, running: false, result });
        }

        // Partner YML/XML Feed Import
        if (path === '/api/sync-yml') {
          const xmlContent = String(body.xml_content || '');
          if (!xmlContent || xmlContent.length < 40) {
            return jsonResponse({ ok: false, error: 'Загрузите корректный файл YML / XML' }, 400);
          }
          const sourceLabel = String(body.source_label || 'partner_yml');
          const tgToken = getOptSecret(env, 'TG_BOT_TOKEN');
          const summary = await ingestYmlFeedXml(env.DB, xmlContent, sourceLabel, tgToken, env.PUBLIC_BASE_URL);
          return jsonResponse({ ok: true, sync: summary });
        }

        // Telegram Bot Webhook
        if (path === '/api/telegram/webhook') {
          const tgToken = getOptSecret(env, 'TG_BOT_TOKEN');
          ctx.waitUntil(handleTelegramWebhook(env.DB, body as never, tgToken, env.PUBLIC_BASE_URL));
          return jsonResponse({ ok: true });
        }
      }

      return jsonResponse({ ok: false, error: 'Unknown API endpoint' }, 404);
    } catch (err) {
      console.error(JSON.stringify({ message: 'api error', path, method, error: err instanceof Error ? err.message : String(err) }));
      return jsonResponse({ ok: false, error: 'Внутренняя ошибка сервера' }, 500);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const tgToken = getOptSecret(env, 'TG_BOT_TOKEN');
    ctx.waitUntil(
      runLiveEdgeSync(env.DB, tgToken, env.PUBLIC_BASE_URL).then((res) => {
        console.log(JSON.stringify({ message: 'cron live sync done', offers: res.total_verified_offers, alerts: res.alerts_triggered }));
      })
    );
  },
} satisfies ExportedHandler<Env>;
