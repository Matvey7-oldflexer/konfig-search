import hwCatalog from '../../data/hardware_catalog.json';
import { createPriceAlert, listPriceAlerts, recordDailyHistoryAndEvaluateAlerts } from './db';
import { queryCatalogSql, queryDealsSql } from './v4Engine';
import { resolveCity } from './delivery';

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
  ['keyboard', 'https://www.compday.ru/periferiya-dlya-pk/klaviatury/'],
  ['mouse', 'https://www.compday.ru/periferiya-dlya-pk/myshi/'],
  ['headset', 'https://www.compday.ru/periferiya-dlya-pk/naushniki-i-garnitury/'],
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
    const fullUrl = href.startsWith('http') ? href : `https://www.compday.ru${href}`;
    const imgM = blk.match(/data-src="([^"]+)"/) || blk.match(/<img[^>]+src="([^"]+)"/);
    let img = imgM ? imgM[1] : '';
    if (img.startsWith('/')) img = `https://www.compday.ru${img}`;
    if (img.includes('loading/fff-000.gif')) img = '';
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

function matchesCanonicalModel(lst: RawListing, model: CanonicalHwModel): boolean {
  if (lst.category !== model.category) return false;
  const rules = model.match_rules || {};
  const minP = rules.min_price ?? 500;
  const maxP = rules.max_price ?? 2000000;
  if (lst.price < minP || lst.price > maxP) return false;

  const titleLow = ` ${lst.raw_title.toLowerCase().replaceAll('ё', 'е')} `;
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
  return true;
}

export async function runLiveEdgeSync(
  db: D1Database,
  tgBotToken?: string,
  publicBaseUrl?: string
): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  const now = Date.now() / 1000;
  const errors: string[] = [];

  const canonicalModels = (hwCatalog.components || []) as CanonicalHwModel[];
  const existingIdsRes = await db.prepare('SELECT id FROM catalog_items').all<{ id: string }>();
  const validIds = new Set((existingIdsRes.results || []).map((r) => r.id));

  const pcListings: RawListing[] = [];
  const extOffers: Array<{ item_id: string; lst: RawListing }> = [];

  // 1. Fetch CompDay PC categories concurrently (fast, reliable, zero anti-bot)
  await Promise.all(
    COMPDAY_PC_URLS.map(async ([cat, url]) => {
      try {
        const html = await fetchHtml(url);
        pcListings.push(...parseCompdayBlocks(html, cat));
      } catch (err) {
        errors.push(`compday/${cat}: ${err instanceof Error ? err.message : String(err)}`);
      }
    })
  );

  // 2. Fetch CompDay extended categories (monitors, laptops, keyboards, mice, headsets)
  await Promise.all(
    COMPDAY_EXT_URLS.map(async ([cat, url]) => {
      try {
        const html = await fetchHtml(url);
        const parsed = parseCompdayBlocks(html, cat);
        for (const lst of parsed) {
          const slugM = lst.url.match(/\/(\d+)\.htm/);
          if (!slugM) continue;
          const iid = `${cat}_cd_${slugM[1]}`;
          if (validIds.has(iid)) extOffers.push({ item_id: iid, lst });
        }
      } catch (err) {
        errors.push(`compday/${cat}: ${err instanceof Error ? err.message : String(err)}`);
      }
    })
  );

  // Match PC listings to canonical hardware models
  const bestByKey = new Map<string, { item_id: string; lst: RawListing }>();
  const byCat = new Map<string, RawListing[]>();
  for (const lst of pcListings) {
    const arr = byCat.get(lst.category) ?? [];
    arr.push(lst);
    byCat.set(lst.category, arr);
  }

  for (const model of canonicalModels) {
    if (!validIds.has(model.id)) continue;
    const catL = byCat.get(model.category) || [];
    for (const lst of catL) {
      if (!matchesCanonicalModel(lst, model)) continue;
      const k = `${model.id}|${lst.store_id}`;
      const prev = bestByKey.get(k);
      if (!prev || lst.price < prev.lst.price) {
        bestByKey.set(k, { item_id: model.id, lst });
      }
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
  if (freshEntries.length > 0) {
    const stmts: D1PreparedStatement[] = [];
    for (const { item_id, lst } of freshEntries) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO store_offers
              (item_id, store_id, store_name, price, in_stock, url, raw_title, image_url, delta_hash, verified_at)
             VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
             ON CONFLICT(item_id, store_id) DO UPDATE SET
               price = excluded.price,
               in_stock = 1,
               url = excluded.url,
               raw_title = excluded.raw_title,
               image_url = CASE WHEN excluded.image_url != '' THEN excluded.image_url ELSE store_offers.image_url END,
               delta_hash = excluded.delta_hash,
               verified_at = excluded.verified_at`
          )
          .bind(item_id, lst.store_id, lst.store_name, lst.price, lst.url, lst.raw_title, lst.image_url, `${lst.price}|1`, now)
      );
    }
    for (let i = 0; i < stmts.length; i += 100) {
      await db.batch(stmts.slice(i, i + 100));
    }
  }

  const histRes = await recordDailyHistoryAndEvaluateAlerts(db, tgBotToken, publicBaseUrl);
  const durationMs = Date.now() - t0;

  await db
    .prepare(
      'INSERT INTO sync_log (source, matched, updated, unchanged, unmatched, duration_ms, meta_json, synced_at) VALUES (?, ?, ?, 0, 0, ?, ?, ?)'
    )
    .bind(
      'live_edge_sync',
      freshEntries.length,
      freshEntries.length,
      durationMs,
      JSON.stringify({ verified_at: now, raw_listings: pcListings.length + extOffers.length, errors, ...histRes }),
      now
    )
    .run();

  return {
    ok: true,
    verified_at: now,
    duration_s: Math.round(durationMs / 10) / 100,
    total_raw_listings: pcListings.length + extOffers.length,
    total_verified_offers: freshEntries.length,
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
      lines.push(`• ${d.item.name} — ${d.item.price.toLocaleString('ru-RU')} ₽ (${d.deal_badge}) · ${d.item.store}`);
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
        lines.push(`${st} · ${a.item_name}: цель ≤ ${a.target_price.toLocaleString('ru-RU')} ₽ (сейчас ${a.last_seen_price.toLocaleString('ru-RU')} ₽)`);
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
    });
    await reply(
      `🎯 Готово! Слежу за «${best.name}».\nТекущая цена: ${best.price.toLocaleString('ru-RU')} ₽ (${best.store})\nНапишу сразу, как упадёт до ${targetPrice.toLocaleString('ru-RU')} ₽ или ниже!`
    );
    return { ok: true, handled: true };
  }

  const query = text.startsWith('/search ') ? text.slice(8).trim() : text;
  const res = await queryCatalogSql(db, { q: query, limit: 5 }, city);
  if (!res.items.length) {
    await reply(`По запросу «${query}» ничего не найдено. Попробуйте: rtx 5060, айфон 16, монитор 27 144, телевизор 55 4k, ноутбук 16гб.`);
  } else {
    const lines = [`🔎 Найдено (${res.total}) по запросу «${query}»:`, ''];
    for (const it of res.items) {
      lines.push(`• ${it.name} — ${it.price.toLocaleString('ru-RU')} ₽ (${it.store}, ${it.offers.length} маг.)`);
      lines.push(`  ${publicBaseUrl}/?item=${encodeURIComponent(it.id)}`);
    }
    lines.push('', `Фильтры и сравнение: ${publicBaseUrl}/?view=catalog&q=${encodeURIComponent(query)}`);
    await reply(lines.join('\n'));
  }
  return { ok: true, handled: true };
}
