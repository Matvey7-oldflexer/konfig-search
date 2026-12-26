(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const esc = (str) =>
    String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');

  const fmtInt = (val) => Math.round(Number(val || 0)).toLocaleString('ru-RU');
  const fmtFloat = (val, digits = 1) =>
    Number(val || 0).toLocaleString('ru-RU', {
      minimumFractionDigits: 0,
      maximumFractionDigits: digits,
    });

  const fmtCompact = (val) => {
    const n = Number(val || 0);
    if (n >= 1_000_000) return `${fmtFloat(n / 1_000_000, 1)}M`;
    if (n >= 10_000) return `${fmtFloat(n / 1_000, 0)}K`;
    if (n >= 1_000) return `${fmtFloat(n / 1_000, 1)}K`;
    return String(Math.round(n));
  };

  const fmtCountdown = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec || 0)));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h}ч ${String(m).padStart(2, '0')}м`;
    return `${m}м`;
  };

  const fmtUptime = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec || 0)));
    if (s < 60) return `${s} сек`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} мин`;
    const h = Math.floor(m / 60);
    return `${h} ч ${m % 60} мин`;
  };

  const fmtTs = (ts) => {
    const n = Number(ts || 0);
    if (n <= 0) return '—';
    const d = new Date(n * 1000);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const fmtTimeOnly = (ts) => {
    const n = Number(ts || 0);
    if (n <= 0) return '—';
    const d = new Date(n * 1000);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  const fmtDbSize = (bytes) => {
    const b = Number(bytes || 0);
    if (b <= 0) return '—';
    return `${fmtFloat(b / (1024 * 1024), 1)} МБ`;
  };

  const SVG = {
    refresh: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    shield: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
    laptop: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>',
    key: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>',
    copy: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    trash: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
  };

  const ROUTE_LABELS = {
    '/api/catalog': 'Каталог и фильтры',
    '/api/search': 'Быстрый поиск',
    '/api/recommend': 'Подбор сборки ПК',
    '/api/heatmap': 'Карта CPU × GPU',
    '/api/meta': 'Метаданные и счётчики',
    '/api/health': 'Проверка здоровья',
    '/api/components': 'Каталог деталей ПК',
    '/api/item/:id': 'Карточка товара',
    '/api/price-history': 'Инспектор товара',
    '/api/deals': 'Лента скидок',
    '/api/swap-candidates': 'Замена компонента',
    '/api/evaluate': 'Проверка своей сборки',
    '/api/map': 'Карта магазинов',
    '/api/audit-link': 'Аудит внешней цены',
    '/api/compare': 'Матрица сравнения',
    '/api/cart-optimize': 'Оптимизатор закупки',
    '/api/alerts': 'Снайпер цен',
    '/api/garage': 'Гараж устройств',
    '/api/builds': 'Сохранение сборки',
    '/api/builds/:id': 'Загрузка сборки',
    '/api/cities': 'Поиск города доставки',
    '/api/delivery': 'Расчёт доставки',
    '/api/sync-live-status': 'Статус витрин',
    '/api/yandex-status': 'Яндекс Маркет API',
    '/api/sync-live': 'Синхронизация цен',
    '/api/sync-yml': 'Импорт YML-фида',
    '/cron/live-sync': 'Автосинхронизация (cron)',
  };

  const state = {
    isAdmin: false,
    device: null,
    range: '24h',
    metric: 'rows_read',
    routeSort: 'rows_read',
    autoRefresh: false,
    autoTimer: null,
    loading: false,
    busyAction: '',
    authError: '',
    overview: null,
    pairResult: null,
    activeBarIdx: -1,
    wired: false,
  };

  const toast = (msg) => {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('is-visible'), 2600);
  };

  const syncAdminNavVisibility = (isAdmin) => {
    state.isAdmin = Boolean(isAdmin);
    $('rail-admin-group')?.classList.toggle('is-hidden', !state.isAdmin);
    $('mobile-admin-btn')?.classList.toggle('is-hidden', !state.isAdmin);
    document.querySelector('.mobile-dock')?.classList.toggle('has-admin', state.isAdmin);
    window.KonfigMotion?.syncNavRail?.();
  };

  const pctClass = (pct) => {
    if (pct >= 85) return 'is-err';
    if (pct >= 60) return 'is-warn';
    return 'is-ok';
  };

  const quotaPct = (used, limit) => {
    if (!limit || limit <= 0) return 0;
    return Math.min(100, Math.round((Number(used || 0) / limit) * 1000) / 10);
  };

  const detectClientHint = () => {
    const ua = navigator.userAgent || '';
    let os = 'Устройство';
    if (/Windows/i.test(ua)) os = 'Windows';
    else if (/iPhone/i.test(ua)) os = 'iPhone';
    else if (/iPad/i.test(ua)) os = 'iPad';
    else if (/Android/i.test(ua)) os = 'Android';
    else if (/Mac OS/i.test(ua)) os = 'macOS';
    let br = '';
    if (/Edg\//i.test(ua)) br = 'Edge';
    else if (/YaBrowser/i.test(ua)) br = 'Яндекс';
    else if (/Chrome\//i.test(ua)) br = 'Chrome';
    else if (/Firefox\//i.test(ua)) br = 'Firefox';
    else if (/Safari\//i.test(ua)) br = 'Safari';
    return br ? `${os}, ${br}` : os;
  };

  const stopAutoTimer = () => {
    if (state.autoTimer) {
      clearInterval(state.autoTimer);
      state.autoTimer = null;
    }
  };

  const syncAutoTimer = () => {
    stopAutoTimer();
    const viewEl = $('view-admin');
    const isAdminVisible = viewEl && !viewEl.classList.contains('is-hidden');
    if (state.autoRefresh && state.isAdmin && isAdminVisible && !document.hidden) {
      state.autoTimer = setInterval(() => {
        if (!state.loading) fetchOverview({ silent: true });
      }, 15_000);
    }
  };

  const fetchOverview = async (opts = {}) => {
    if (!state.isAdmin) {
      render();
      return;
    }
    if (!opts.silent) {
      state.loading = true;
      render();
    }
    try {
      const res = await fetch(`/api/admin/overview?range=${encodeURIComponent(state.range)}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.status === 401 || res.status === 403) {
        state.device = null;
        state.overview = null;
        syncAdminNavVisibility(false);
        stopAutoTimer();
        state.authError = 'Сессия администратора не подтверждена или устройство отозвано';
        render();
        return;
      }
      const data = await res.json();
      if (!data.ok) {
        toast(data.error || 'Не удалось загрузить телеметрию');
        return;
      }
      state.overview = data;
      state.device = data.current_device || state.device;
      state.authError = '';
    } catch {
      if (!opts.silent) toast('Ошибка сети при загрузке мониторинга');
    } finally {
      state.loading = false;
      render();
    }
  };

  const activateWithPayload = async (payload) => {
    state.busyAction = 'activate';
    state.authError = '';
    render();
    try {
      const res = await fetch('/api/admin/activate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, device_label: payload.device_label || detectClientHint() }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        state.authError = data.error || 'Не удалось активировать устройство';
        syncAdminNavVisibility(false);
        render();
        return false;
      }
      state.device = data.device || null;
      state.authError = '';
      syncAdminNavVisibility(true);
      toast(`Устройство подключено: ${state.device?.label || 'Администратор'}`);
      await fetchOverview();
      syncAutoTimer();
      return true;
    } catch {
      state.authError = 'Ошибка соединения с сервером';
      render();
      return false;
    } finally {
      state.busyAction = '';
      render();
    }
  };

  const runAdminAction = async (action) => {
    if (state.busyAction) return;
    state.busyAction = action;
    render();
    try {
      const res = await fetch('/api/admin/actions', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast(data.error || 'Не удалось выполнить действие');
      } else {
        const msgs = {
          clear_cache: 'Кэш инстанса очищен',
          flush_telemetry: data.flushed ? `Записано в D1 (${data.rows || 0} батчей)` : 'Нет накопленных данных или активна защита квоты',
          reset_quota_shield: 'Блокировка D1 в инстансе сброшена',
          trigger_sync: 'Синхронизация каталога завершена',
        };
        toast(msgs[action] || 'Готово');
        if (action === 'trigger_sync') {
          window.dispatchEvent(new CustomEvent('konfig:catalog-updated'));
        }
      }
      await fetchOverview({ silent: true });
    } catch {
      toast('Ошибка выполнения команды');
    } finally {
      state.busyAction = '';
      render();
    }
  };

  const renderLoginGate = () => {
    const stage = $('admin-stage');
    if (!stage) return;
    stage.innerHTML = `
      <div class="adm-gate-wrap">
        <div class="adm-gate-card">
          <div class="adm-gate-icon">${SVG.key}</div>
          <h1 class="adm-gate-title">Вход в админ-панель</h1>
          <p class="adm-gate-sub">Подтвердите устройство ключом владельца или одноразовым кодом. На основном ПК достаточно запустить <code>open-admin.bat</code>.</p>
          ${state.authError ? `<div class="adm-alert is-err">${esc(state.authError)}</div>` : ''}
          <form class="adm-gate-form" id="adm-login-form">
            <label class="field-label" for="adm-token-input">Ключ владельца или код привязки</label>
            <input type="password" id="adm-token-input" class="field-input" autocomplete="off" placeholder="Вставьте ключ или код…">
            <button type="submit" class="btn-primary btn-block" ${state.busyAction === 'activate' ? 'disabled' : ''}>
              ${state.busyAction === 'activate' ? 'Проверка…' : 'Подтвердить устройство'}
            </button>
          </form>
        </div>
      </div>
    `;
  };

  const renderSvgChart = (series) => {
    const metric = state.metric;
    const metricMeta = {
      rows_read: { label: 'Чтения D1', unit: 'строк' },
      requests: { label: 'Запросы API', unit: 'запр.' },
      rows_written: { label: 'Записи D1', unit: 'строк' },
      avg_ms: { label: 'Среднее время ответа', unit: 'мс' },
    }[metric] || { label: 'Чтения D1', unit: 'строк' };

    const vals = series.map((pt) => Number(pt[metric] || 0));
    const maxVal = Math.max(1, ...vals);
    const totalVal =
      metric === 'avg_ms'
        ? `${state.overview?.period?.avg_ms || 0} мс средн.`
        : `${fmtInt(vals.reduce((a, b) => a + b, 0))} ${metricMeta.unit}`;

    const W = 840;
    const H = 204;
    const padL = 58;
    const padR = 14;
    const padT = 14;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const n = Math.max(1, series.length);
    const step = plotW / n;
    const barW = Math.max(6, Math.min(26, step * 0.68));
    const labelEvery = n <= 12 ? 1 : n <= 24 ? 3 : 5;

    const gridLevels = [0, 0.5, 1];
    const gridSvg = gridLevels
      .map((frac) => {
        const y = (padT + plotH * (1 - frac)).toFixed(1);
        const tickVal = Math.round(maxVal * frac);
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="adm-chart-grid" />
          <text x="${padL - 8}" y="${Number(y) + 3.5}" text-anchor="end" class="adm-chart-ylabel">${esc(fmtCompact(tickVal))}</text>
        `;
      })
      .join('');

    const barsSvg = series
      .map((pt, idx) => {
        const v = vals[idx];
        const xCenter = padL + step * idx + step / 2;
        const barX = (xCenter - barW / 2).toFixed(1);
        const rawH = v > 0 ? Math.max(4, (v / maxVal) * plotH) : 3;
        const barY = (padT + plotH - rawH).toFixed(1);
        const isZero = v === 0;
        const isActive = idx === state.activeBarIdx;
        const showTick = idx % labelEvery === 0 || idx === n - 1;
        let tickText = pt.label || '';
        if (state.range === '24h' && pt.ts) {
          const d = new Date(Number(pt.ts) * 1000);
          tickText = `${String(d.getHours()).padStart(2, '0')}:00`;
        }
        return `
          <g class="adm-bar-group ${isActive ? 'is-active' : ''}" data-bar-idx="${idx}">
            <rect x="${(padL + step * idx).toFixed(1)}" y="${padT}" width="${step.toFixed(1)}" height="${plotH}" fill="transparent" />
            <rect x="${barX}" y="${barY}" width="${barW.toFixed(1)}" height="${rawH.toFixed(1)}" rx="3" class="adm-chart-bar ${isZero ? 'is-zero' : ''} ${metric === 'rows_written' ? 'is-write' : ''}" />
            ${showTick ? `<text x="${xCenter.toFixed(1)}" y="${H - 10}" text-anchor="middle" class="adm-chart-xlabel">${esc(tickText)}</text>` : ''}
          </g>
        `;
      })
      .join('');

    return {
      totalLabel: totalVal,
      metricLabel: metricMeta.label,
      svgHtml: `
        <div class="adm-chart-stage" id="adm-chart-stage">
          <svg id="adm-chart-svg" class="adm-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(metricMeta.label)}">
            ${gridSvg}
            ${barsSvg}
          </svg>
          <div class="adm-chart-tooltip is-hidden" id="adm-chart-tooltip"></div>
        </div>
      `,
    };
  };

  const positionChartTooltip = (idx) => {
    const tip = $('adm-chart-tooltip');
    const stage = $('adm-chart-stage');
    const series = state.overview?.series || [];
    if (!tip || !stage || idx < 0 || idx >= series.length) {
      tip?.classList.add('is-hidden');
      return;
    }
    const pt = series[idx];
    const localTime = pt.ts
      ? state.range === '24h'
        ? new Date(Number(pt.ts) * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        : `${pt.label} (UTC)`
      : pt.label;

    tip.innerHTML = `
      <div class="adm-tip-head">${esc(localTime)}${state.range === '24h' ? `, ${esc(pt.label)} UTC` : ''}</div>
      <div class="adm-tip-grid">
        <span>Чтения D1</span><strong>${fmtInt(pt.rows_read)}</strong>
        <span>Запросы</span><strong>${fmtInt(pt.requests)}</strong>
        <span>Записи D1</span><strong>${fmtInt(pt.rows_written)}</strong>
        <span>Кэш + снимок</span><strong>${fmtFloat(pt.cache_hit_pct, 1)}%</strong>
        <span>Средн. ответ</span><strong>${fmtInt(pt.avg_ms)} мс</strong>
        <span>Ошибки</span><strong>${fmtInt(pt.errors)}</strong>
      </div>
    `;
    tip.classList.remove('is-hidden');

    const ratio = (idx + 0.5) / Math.max(1, series.length);
    const stageW = stage.clientWidth || 720;
    const tipW = tip.offsetWidth || 190;
    const leftPx = Math.max(8, Math.min(stageW - tipW - 8, ratio * stageW - tipW / 2));
    tip.style.left = `${leftPx}px`;
  };

  const renderDashboard = () => {
    const stage = $('admin-stage');
    if (!stage) return;

    if (state.loading && !state.overview) {
      stage.innerHTML = `
        <div class="adm-header">
          <div>
            <h1 class="adm-title">Мониторинг сервера</h1>
            <p class="adm-sub">Загрузка метрик Cloudflare D1 и изолята…</p>
          </div>
        </div>
        <div class="adm-kpi-grid">${'<div class="skeleton-card"></div>'.repeat(4)}</div>
      `;
      return;
    }

    const d = state.overview;
    if (!d) return;

    const t = d.today_utc || {};
    const lim = d.limits || { d1_reads_daily: 5_000_000, d1_writes_daily: 100_000, worker_requests_daily: 100_000 };
    const rt = d.runtime || {};
    const cat = d.catalog_health || {};
    const devices = d.devices || [];

    const readPct = quotaPct(t.rows_read, lim.d1_reads_daily);
    const reqPct = quotaPct(t.requests, lim.worker_requests_daily);
    const writePct = quotaPct(t.rows_written, lim.d1_writes_daily);
    const cacheShare = Number(t.cache_hit_pct || 0);
    const totalReqToday = Math.max(1, Number(t.requests || 0));
    const cacheSegW = Math.round(((t.cache_hits || 0) / totalReqToday) * 1000) / 10;
    const snapSegW = Math.round(((t.snapshot_hits || 0) / totalReqToday) * 1000) / 10;
    const d1SegW = Math.max(0, Math.round((100 - cacheSegW - snapSegW) * 10) / 10);

    const chart = renderSvgChart(d.series || []);

    const sortedRoutes = [...(d.routes || [])].sort((a, b) => {
      if (state.routeSort === 'requests') return (b.requests || 0) - (a.requests || 0);
      if (state.routeSort === 'avg_ms') return (b.avg_ms || 0) - (a.avg_ms || 0);
      if (state.routeSort === 'errors') return (b.errors || 0) - (a.errors || 0) || (b.rows_read || 0) - (a.rows_read || 0);
      return (b.rows_read || 0) - (a.rows_read || 0) || (b.requests || 0) - (a.requests || 0);
    });
    const maxRouteReads = Math.max(1, ...sortedRoutes.map((r) => Number(r.rows_read || 0)));

    const totalErrorsToday = Number(t.errors_4xx || 0) + Number(t.errors_5xx || 0);
    const colo = rt.d1_colo || rt.worker_colo || '—';
    const quotaResetStr = fmtCountdown(d.utc_reset_in_sec);
    const lastSyncTs = cat.last_sync?.verified_at || cat.last_sync?.synced_at || 0;

    stage.innerHTML = `
      <div class="adm-header">
        <div class="adm-title-block">
          <div class="adm-title-row">
            <h1 class="adm-title">Мониторинг сервера</h1>
            <span class="adm-status-pill ${d.degraded_mode ? 'is-warn' : 'is-ok'}">
              ${d.degraded_mode ? 'Щит квоты (снимок)' : 'D1 активна'}
            </span>
          </div>
          <p class="adm-sub">
            Устройство: <strong>${esc(state.device?.label || 'Администратор')}</strong> — сброс суточных лимитов UTC через <strong>${esc(quotaResetStr)}</strong>
          </p>
        </div>

        <div class="adm-controls">
          <div class="seg-mini" role="group" aria-label="Период статистики">
            <button type="button" class="seg-btn ${state.range === '24h' ? 'is-active' : ''}" data-adm-range="24h">24 часа</button>
            <button type="button" class="seg-btn ${state.range === '7d' ? 'is-active' : ''}" data-adm-range="7d">7 дней</button>
            <button type="button" class="seg-btn ${state.range === '30d' ? 'is-active' : ''}" data-adm-range="30d">30 дней</button>
          </div>
          <button type="button" class="btn-secondary btn-sm adm-auto-btn ${state.autoRefresh ? 'is-on' : ''}" id="adm-auto-btn" aria-pressed="${state.autoRefresh}">
            <span class="adm-auto-dot" aria-hidden="true"></span>
            <span>Авто 15с</span>
          </button>
          <button type="button" class="btn-secondary btn-sm" id="adm-refresh-btn" ${state.loading ? 'disabled' : ''}>
            ${SVG.refresh}
            <span>${state.loading ? 'Обновление…' : 'Обновить'}</span>
          </button>
        </div>
      </div>

      ${
        d.degraded_mode
          ? `<div class="adm-banner is-warn">
               <div>
                 <strong>Активен щит квоты D1:</strong> чтение каталога временно переведено на статический снимок. До сброса квоты UTC — ${esc(quotaResetStr)}.
                 ${rt.quota?.reason ? `<div class="adm-banner-detail">${esc(rt.quota.reason)}</div>` : ''}
               </div>
               <button type="button" class="btn-secondary btn-sm" data-adm-action="reset_quota_shield" ${state.busyAction ? 'disabled' : ''}>Снять блок квоты</button>
             </div>`
          : ''
      }

      <div class="adm-kpi-grid">
        <div class="adm-kpi-card">
          <div class="adm-kpi-top">
            <span class="adm-kpi-label">Чтения D1 (сегодня UTC)</span>
            <span class="adm-kpi-pct ${pctClass(readPct)}">${readPct}%</span>
          </div>
          <div class="adm-kpi-value">${fmtInt(t.rows_read)}</div>
          <div class="adm-kpi-sub">из ${fmtInt(lim.d1_reads_daily)} строк/день</div>
          <div class="adm-meter"><div class="adm-meter-fill ${pctClass(readPct)}" style="width:${Math.max(readPct > 0 ? 2 : 0, readPct)}%"></div></div>
          <div class="adm-kpi-foot">~${fmtFloat(t.reads_per_req, 1)} строк/запрос, ${fmtInt(t.d1_queries)} SQL</div>
        </div>

        <div class="adm-kpi-card">
          <div class="adm-kpi-top">
            <span class="adm-kpi-label">Запросы API (сегодня UTC)</span>
            <span class="adm-kpi-pct ${pctClass(reqPct)}">${reqPct}%</span>
          </div>
          <div class="adm-kpi-value">${fmtInt(t.requests)}</div>
          <div class="adm-kpi-sub">из ${fmtInt(lim.worker_requests_daily)} ориентир/день</div>
          <div class="adm-meter"><div class="adm-meter-fill ${pctClass(reqPct)}" style="width:${Math.max(reqPct > 0 ? 2 : 0, reqPct)}%"></div></div>
          <div class="adm-kpi-foot">Средн. ${fmtInt(t.avg_ms)} мс, пик ${fmtInt(t.max_ms)} мс, ошибок ${fmtInt(totalErrorsToday)}</div>
        </div>

        <div class="adm-kpi-card">
          <div class="adm-kpi-top">
            <span class="adm-kpi-label">Записи D1 (сегодня UTC)</span>
            <span class="adm-kpi-pct ${pctClass(writePct)}">${writePct}%</span>
          </div>
          <div class="adm-kpi-value">${fmtInt(t.rows_written)}</div>
          <div class="adm-kpi-sub">из ${fmtInt(lim.d1_writes_daily)} строк/день</div>
          <div class="adm-meter"><div class="adm-meter-fill ${pctClass(writePct)}" style="width:${Math.max(writePct > 0 ? 2 : 0, writePct)}%"></div></div>
          <div class="adm-kpi-foot">База ${fmtDbSize(rt.db_size_bytes)}, узел ${esc(colo)}</div>
        </div>

        <div class="adm-kpi-card">
          <div class="adm-kpi-top">
            <span class="adm-kpi-label">Эффективность кэша</span>
            <span class="adm-kpi-pct is-ok">${fmtFloat(cacheShare, 1)}%</span>
          </div>
          <div class="adm-kpi-value">${fmtFloat(cacheShare, 1)}%</div>
          <div class="adm-kpi-sub">ответов без чтения строк D1</div>
          <div class="adm-seg-meter" title="Кэш / Снимок / D1">
            <span class="adm-seg-cache" style="width:${cacheSegW}%"></span>
            <span class="adm-seg-snap" style="width:${snapSegW}%"></span>
            <span class="adm-seg-d1" style="width:${d1SegW}%"></span>
          </div>
          <div class="adm-kpi-foot">Кэш ${fmtInt(t.cache_hits)}, Снимок ${fmtInt(t.snapshot_hits)}, D1 ${fmtInt(t.d1_hits)}</div>
        </div>
      </div>

      <section class="adm-panel adm-chart-card" aria-label="График активности сервера">
        <div class="adm-panel-head">
          <div>
            <h2 class="adm-panel-title">${esc(chart.metricLabel)}</h2>
            <p class="adm-panel-sub">За выбранный период: <strong>${esc(chart.totalLabel)}</strong></p>
          </div>
          <div class="seg-mini" role="group" aria-label="Метрика графика">
            <button type="button" class="seg-btn ${state.metric === 'rows_read' ? 'is-active' : ''}" data-adm-metric="rows_read">Чтения D1</button>
            <button type="button" class="seg-btn ${state.metric === 'requests' ? 'is-active' : ''}" data-adm-metric="requests">Запросы</button>
            <button type="button" class="seg-btn ${state.metric === 'rows_written' ? 'is-active' : ''}" data-adm-metric="rows_written">Записи D1</button>
            <button type="button" class="seg-btn ${state.metric === 'avg_ms' ? 'is-active' : ''}" data-adm-metric="avg_ms">Задержка мс</button>
          </div>
        </div>
        ${chart.svgHtml}
      </section>

      <div class="adm-ops-grid">
        <section class="adm-panel" aria-label="Нагрузка по эндпоинтам">
          <div class="adm-panel-head">
            <div>
              <h2 class="adm-panel-title">Нагрузка по эндпоинтам</h2>
              <p class="adm-panel-sub">Какие маршруты тратят больше всего чтений D1 и времени</p>
            </div>
            <div class="seg-mini" role="group" aria-label="Сортировка маршрутов">
              <button type="button" class="seg-btn ${state.routeSort === 'rows_read' ? 'is-active' : ''}" data-adm-rsort="rows_read">Чтения D1</button>
              <button type="button" class="seg-btn ${state.routeSort === 'requests' ? 'is-active' : ''}" data-adm-rsort="requests">Запросы</button>
              <button type="button" class="seg-btn ${state.routeSort === 'avg_ms' ? 'is-active' : ''}" data-adm-rsort="avg_ms">Время</button>
              <button type="button" class="seg-btn ${state.routeSort === 'errors' ? 'is-active' : ''}" data-adm-rsort="errors">Ошибки</button>
            </div>
          </div>

          <div class="table-scroll">
            ${
              sortedRoutes.length
                ? `<table class="data-table adm-table">
                    <thead>
                      <tr>
                        <th>Эндпоинт</th>
                        <th class="num">Запросы</th>
                        <th>Чтения D1</th>
                        <th class="num">Чт./запр.</th>
                        <th class="num">Кэш</th>
                        <th class="num">Ср. мс</th>
                        <th class="num">Ош.</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${sortedRoutes
                        .map((r) => {
                          const barPct = Math.round((Number(r.rows_read || 0) / maxRouteReads) * 100);
                          return `
                            <tr>
                              <td>
                                <div class="adm-route-cell">
                                  <code>${esc(r.route)}</code>
                                  <span>${esc(ROUTE_LABELS[r.route] || 'API маршрут')}</span>
                                </div>
                              </td>
                              <td class="num">${fmtInt(r.requests)}</td>
                              <td>
                                <div class="adm-read-cell">
                                  <span>${fmtInt(r.rows_read)}</span>
                                  <div class="adm-inline-bar"><div style="width:${barPct}%"></div></div>
                                </div>
                              </td>
                              <td class="num">${fmtFloat(r.reads_per_req, 1)}</td>
                              <td class="num">${fmtFloat(r.cache_hit_pct, 0)}%</td>
                              <td class="num">${fmtInt(r.avg_ms)}</td>
                              <td class="num ${r.errors > 0 ? 'adm-err-num' : ''}">${fmtInt(r.errors)}</td>
                            </tr>
                          `;
                        })
                        .join('')}
                    </tbody>
                  </table>`
                : '<div class="adm-empty">За выбранный период запросов пока нет.</div>'
            }
          </div>
        </section>

        <div class="adm-side-stack">
          <section class="adm-panel" aria-label="Состояние сервера и управление">
            <h2 class="adm-panel-title">Сервер и управление</h2>
            <div class="adm-kv-list">
              <div class="adm-kv-row"><span>Аптайм инстанса</span><strong>${esc(fmtUptime(rt.isolate_uptime_sec))}</strong></div>
              <div class="adm-kv-row"><span>Запросов / чтений в инстансе</span><strong>${fmtInt(rt.isolate_requests)} / ${fmtInt(rt.isolate_rows_read)}</strong></div>
              <div class="adm-kv-row"><span>Кэш инстанса</span><strong>${fmtInt(rt.cache_entries)} / ${fmtInt(rt.cache_max_entries)}</strong></div>
              <div class="adm-kv-row"><span>Ожидает записи в D1</span><strong>${fmtInt(rt.pending_flush_requests)} запр.</strong></div>
              <div class="adm-kv-row"><span>Товаров в наличии</span><strong>${fmtInt(cat.total_in_stock)} (${fmtInt(cat.pc_in_stock)} ПК)</strong></div>
              <div class="adm-kv-row"><span>Синхронизация каталога</span><strong>${esc(fmtTs(lastSyncTs))}</strong></div>
            </div>
            <div class="adm-actions-grid">
              <button type="button" class="btn-secondary btn-sm" data-adm-action="clear_cache" ${state.busyAction ? 'disabled' : ''}>
                ${state.busyAction === 'clear_cache' ? 'Очистка…' : 'Сбросить кэш'}
              </button>
              <button type="button" class="btn-secondary btn-sm" data-adm-action="flush_telemetry" ${state.busyAction ? 'disabled' : ''}>
                ${state.busyAction === 'flush_telemetry' ? 'Запись…' : 'Записать буфер'}
              </button>
              <button type="button" class="btn-primary btn-sm" data-adm-action="trigger_sync" ${state.busyAction ? 'disabled' : ''}>
                ${state.busyAction === 'trigger_sync' ? 'Обновление…' : 'Обновить цены'}
              </button>
            </div>
          </section>

          <section class="adm-panel" aria-label="Доверенные устройства">
            <div class="adm-panel-head-tight">
              <h2 class="adm-panel-title">Доверенные устройства</h2>
              <button type="button" class="btn-ghost-sm" id="adm-logout-btn">Выйти</button>
            </div>

            <div class="adm-devices-list">
              ${devices
                .map((dev) => {
                  const isCurrent = state.device && dev.id === state.device.id;
                  return `
                    <div class="adm-device-row">
                      <div class="adm-device-main">
                        <div class="adm-device-name">
                          ${SVG.laptop}
                          <span>${esc(dev.label)}</span>
                        </div>
                        <div class="adm-device-badges">
                          ${dev.is_owner ? '<span class="adm-tag is-owner">Владелец</span>' : '<span class="adm-tag">Админ</span>'}
                          ${isCurrent ? '<span class="adm-tag is-current">Текущее</span>' : ''}
                        </div>
                        <div class="adm-device-meta">
                          ${dev.last_city ? `${esc(dev.last_city)}, ` : ''}активность: ${esc(fmtTs(dev.last_seen_at))}
                        </div>
                      </div>
                      ${
                        !dev.is_owner
                          ? `<button type="button" class="icon-close-btn adm-revoke-btn" data-adm-revoke="${esc(dev.id)}" title="Отозвать доступ" aria-label="Отозвать устройство">${SVG.trash}</button>`
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')}
            </div>

            <form class="adm-pair-form" id="adm-pair-form">
              <input type="text" id="adm-pair-label" class="field-input" maxlength="60" placeholder="Название нового устройства (напр. iPhone)…">
              <button type="submit" class="btn-secondary btn-sm" ${state.busyAction === 'pair' ? 'disabled' : ''}>
                ${state.busyAction === 'pair' ? 'Создание…' : 'Ссылка на 15 мин'}
              </button>
            </form>

            ${
              state.pairResult
                ? `<div class="adm-pair-result">
                     <div class="adm-pair-head">Одноразовая ссылка для «${esc(state.pairResult.label)}» (действует 15 мин):</div>
                     <div class="adm-pair-url-row">
                       <input type="text" readonly class="field-input adm-pair-url-input" id="adm-pair-url-val" value="${esc(state.pairResult.pair_url)}">
                       <button type="button" class="btn-primary btn-sm" id="adm-copy-pair-btn">${SVG.copy}<span>Копия</span></button>
                     </div>
                   </div>`
                : ''
            }
          </section>
        </div>
      </div>

      <details class="adm-panel adm-live-details" open>
        <summary class="adm-live-summary">
          <span>Последние запросы текущего инстанса (${(d.recent_requests || []).length})</span>
          <span class="adm-live-note">Трафик edge-узла ${esc(rt.worker_colo || colo)} без учёта админ-запросов</span>
        </summary>
        <div class="table-scroll">
          ${
            (d.recent_requests || []).length
              ? `<table class="data-table adm-table">
                  <thead>
                    <tr>
                      <th>Время</th>
                      <th>Запрос</th>
                      <th class="num">Статус</th>
                      <th>Источник</th>
                      <th class="num">SQL</th>
                      <th class="num">Чтения D1</th>
                      <th class="num">Время мс</th>
                      <th>Локация</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${(d.recent_requests || [])
                      .map((rq) => {
                        const srcBadge =
                          rq.source === 'cache'
                            ? '<span class="adm-src-badge is-cache">Кэш</span>'
                            : rq.source === 'snapshot'
                              ? '<span class="adm-src-badge is-snap">Снимок</span>'
                              : rq.source === 'd1'
                                ? '<span class="adm-src-badge is-d1">D1</span>'
                                : '<span class="adm-src-badge">—</span>';
                        const statusCls = rq.status >= 500 ? 'is-err' : rq.status >= 400 ? 'is-warn' : 'is-ok';
                        const loc = [rq.city, rq.country].filter(Boolean).join(', ') || rq.colo || '—';
                        return `
                          <tr>
                            <td class="mono">${esc(fmtTimeOnly(rq.ts))}</td>
                            <td><code>${esc(rq.method)} ${esc(rq.route)}</code></td>
                            <td class="num"><span class="adm-http-status ${statusCls}">${rq.status}</span></td>
                            <td>${srcBadge}</td>
                            <td class="num">${fmtInt(rq.d1_queries)}</td>
                            <td class="num">${fmtInt(rq.rows_read)}</td>
                            <td class="num">${fmtInt(rq.ms)}</td>
                            <td>${esc(loc)}</td>
                          </tr>
                        `;
                      })
                      .join('')}
                  </tbody>
                </table>`
              : '<div class="adm-empty">Пока нет публичных запросов в текущем инстансе — выполните поиск или откройте каталог.</div>'
          }
        </div>
      </details>
    `;
  };

  const render = () => {
    if (!state.isAdmin) renderLoginGate();
    else renderDashboard();
  };

  const wireEvents = () => {
    if (state.wired) return;
    state.wired = true;

    const stage = $('admin-stage');
    if (!stage) return;

    stage.addEventListener('click', async (e) => {
      const rangeBtn = e.target.closest('[data-adm-range]');
      if (rangeBtn) {
        const nextR = rangeBtn.dataset.admRange;
        if (nextR && nextR !== state.range) {
          state.range = nextR;
          state.activeBarIdx = -1;
          await fetchOverview();
        }
        return;
      }

      const metricBtn = e.target.closest('[data-adm-metric]');
      if (metricBtn) {
        state.metric = metricBtn.dataset.admMetric || 'rows_read';
        state.activeBarIdx = -1;
        renderDashboard();
        return;
      }

      const rsortBtn = e.target.closest('[data-adm-rsort]');
      if (rsortBtn) {
        state.routeSort = rsortBtn.dataset.admRsort || 'rows_read';
        renderDashboard();
        return;
      }

      const actionBtn = e.target.closest('[data-adm-action]');
      if (actionBtn) {
        await runAdminAction(actionBtn.dataset.admAction);
        return;
      }

      if (e.target.closest('#adm-refresh-btn')) {
        await fetchOverview();
        return;
      }

      if (e.target.closest('#adm-auto-btn')) {
        state.autoRefresh = !state.autoRefresh;
        syncAutoTimer();
        renderDashboard();
        return;
      }

      if (e.target.closest('#adm-logout-btn')) {
        await fetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
        state.device = null;
        state.overview = null;
        state.pairResult = null;
        stopAutoTimer();
        syncAdminNavVisibility(false);
        toast('Устройство вышло из админ-панели');
        window.KonfigHub?.switchView?.('builder');
        return;
      }

      const revokeBtn = e.target.closest('[data-adm-revoke]');
      if (revokeBtn) {
        const devId = revokeBtn.dataset.admRevoke;
        if (!devId) return;
        try {
          const res = await fetch(`/api/admin/devices/${encodeURIComponent(devId)}`, {
            method: 'DELETE',
            credentials: 'same-origin',
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            toast('Доступ устройства отозван');
            await fetchOverview({ silent: true });
          } else {
            toast(data.error || 'Не удалось отозвать устройство');
          }
        } catch {
          toast('Ошибка при отзыве устройства');
        }
        return;
      }

      if (e.target.closest('#adm-copy-pair-btn')) {
        const val = $('adm-pair-url-val')?.value || state.pairResult?.pair_url || '';
        if (val && navigator.clipboard) {
          await navigator.clipboard.writeText(val).catch(() => {});
          toast('Ссылка скопирована в буфер обмена');
        }
        return;
      }

      const barGroup = e.target.closest('[data-bar-idx]');
      if (barGroup) {
        const idx = Number(barGroup.dataset.barIdx);
        state.activeBarIdx = state.activeBarIdx === idx ? -1 : idx;
        renderDashboard();
        if (state.activeBarIdx >= 0) positionChartTooltip(state.activeBarIdx);
      }
    });

    stage.addEventListener('mouseover', (e) => {
      const barGroup = e.target.closest('[data-bar-idx]');
      if (!barGroup) return;
      const idx = Number(barGroup.dataset.barIdx);
      if (!Number.isFinite(idx)) return;
      stage.querySelectorAll('.adm-bar-group').forEach((g, i) => g.classList.toggle('is-active', i === idx));
      positionChartTooltip(idx);
    });

    stage.addEventListener('mouseleave', () => {
      if (state.activeBarIdx < 0) {
        $('adm-chart-tooltip')?.classList.add('is-hidden');
        stage.querySelectorAll('.adm-bar-group').forEach((g) => g.classList.remove('is-active'));
      }
    });

    stage.addEventListener('submit', async (e) => {
      if (e.target.id === 'adm-login-form') {
        e.preventDefault();
        const val = ($('adm-token-input')?.value || '').trim();
        if (!val) {
          state.authError = 'Введите ключ владельца или одноразовый код привязки';
          render();
          return;
        }
        const isPair = val.length < 48;
        await activateWithPayload(isPair ? { pair_code: val } : { token: val });
        return;
      }

      if (e.target.id === 'adm-pair-form') {
        e.preventDefault();
        if (state.busyAction) return;
        const label = ($('adm-pair-label')?.value || '').trim();
        state.busyAction = 'pair';
        render();
        try {
          const res = await fetch('/api/admin/devices/pair', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ label }),
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            state.pairResult = data;
            toast('Одноразовая ссылка создана на 15 минут');
          } else {
            toast(data.error || 'Не удалось создать ссылку');
          }
        } catch {
          toast('Ошибка при создании ссылки');
        } finally {
          state.busyAction = '';
          render();
        }
      }
    });

    document.addEventListener('visibilitychange', syncAutoTimer);
  };

  const boot = async () => {
    wireEvents();

    const hash = window.location.hash || '';
    const actMatch = hash.match(/#admin_activate=([^&]+)/);
    const pairMatch = hash.match(/#admin_pair=([^&]+)/);

    if (actMatch || pairMatch) {
      const token = actMatch ? decodeURIComponent(actMatch[1]) : '';
      const pairCode = pairMatch ? decodeURIComponent(pairMatch[1]) : '';
      try {
        window.history.replaceState(null, '', `${window.location.pathname}?view=admin`);
      } catch {
        // ignore
      }
      window.KonfigHub?.switchView?.('admin', { skipUrl: true });
      await activateWithPayload(token ? { token } : { pair_code: pairCode });
      return;
    }

    try {
      const res = await fetch('/api/admin/session', { credentials: 'same-origin', cache: 'no-store' });
      const data = await res.json();
      if (data?.ok && data.is_admin) {
        state.device = data.device || null;
        syncAdminNavVisibility(true);
        const qp = new URLSearchParams(window.location.search);
        if (qp.get('view') === 'admin') {
          await fetchOverview();
          syncAutoTimer();
        }
        return;
      }
    } catch {
      // silent
    }

    syncAdminNavVisibility(false);
    const qp = new URLSearchParams(window.location.search);
    if (qp.get('view') === 'admin') {
      renderLoginGate();
    }
  };

  window.KonfigAdmin = {
    isAdmin: () => state.isAdmin,
    onEnterAdmin() {
      render();
      if (state.isAdmin) {
        fetchOverview({ silent: Boolean(state.overview) });
        syncAutoTimer();
      }
    },
    onLeaveAdmin(nextView) {
      if (nextView !== 'admin') stopAutoTimer();
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
