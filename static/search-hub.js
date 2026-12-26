(() => {
  'use strict';

  const COMPARE_KEY = 'konfig_compare_ids_v1';
  const CONTACT_KEY = 'konfig_sniper_contact_v1';
  const HAS_ALERTS_KEY = 'konfig_has_alerts_v1';

  const CAT_LABELS = {
    all: 'Все товары',
    laptop: 'Ноутбуки',
    monitor: 'Мониторы',
    gpu: 'Видеокарты',
    cpu: 'Процессоры',
    mobo: 'Материнские платы',
    ram: 'Оперативная память',
    ssd: 'Накопители SSD',
    hdd: 'Жёсткие диски HDD',
    psu: 'Блоки питания',
    cooler: 'Охлаждение CPU',
    case: 'Корпуса',
  };

  const GS_CAT_ABBR = {
    gpu: 'GPU',
    cpu: 'CPU',
    ram: 'RAM',
    ssd: 'SSD',
    hdd: 'HDD',
    mobo: 'MB',
    motherboard: 'MB',
    psu: 'PSU',
    case: 'CASE',
    cooler: 'COOL',
    monitor: 'MON',
    laptop: 'NB',
  };

  const CAT_GROUPS = [
    { id: 'all', label: 'Все разделы', cats: null },
    { id: 'pc_parts', label: 'Комплектующие ПК', cats: ['gpu', 'cpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case'] },
    { id: 'monitors_laptops', label: 'Мониторы и ноутбуки', cats: ['monitor', 'laptop'] },
  ];

  const CAT_ORDER = [
    'all', 'gpu', 'cpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case', 'hdd', 'monitor', 'laptop',
  ];
  const HOME_CAT_ORDER = ['gpu', 'cpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case', 'hdd', 'monitor', 'laptop'];
  const PC_CATS = new Set(['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case', 'monitor']);
  const CONFIGURATOR_CATS = new Set(['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case', 'monitor']);

  const $ = (id) => document.getElementById(id);
  const B = () => window.KonfigBridge || {};
  const IC = () => window.KonfigIcons || {};
  const esc = (s) => (B().esc ? B().esc(s) : String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'));
  const safeUrl = (u) => {
    if (B().safeUrl) return B().safeUrl(u);
    const s = String(u ?? '').trim();
    if (!s) return '#';
    try {
      const p = new URL(s, window.location.origin);
      if (p.protocol === 'http:' || p.protocol === 'https:') return p.href;
    } catch {
      // reject invalid url
    }
    return '#';
  };
  const safeImgUrl = (u) => {
    if (B().safeImgUrl) return B().safeImgUrl(u);
    const v = safeUrl(u);
    return v === '#' ? '' : v;
  };
  const getOwnerKey = () => (typeof B().getOwnerKey === 'function' ? B().getOwnerKey() : '');
  const fmtPrice = (v) => `${Math.round(Number(v || 0)).toLocaleString('ru-RU')} ₽`;
  const toast = (m) => (B().showToast ? B().showToast(m) : null);

  const hub = {
    view: 'home',
    // Catalog Super-Filter state
    group: 'all',
    cat: 'all',
    q: '',
    brand: 'all',
    minPrice: '',
    maxPrice: '',
    sort: 'value_desc',
    onlyDeals: false,
    panel: 'all',
    resTier: 'all',
    minHz: 0,
    diag: 'all',
    hasUsbc: false,
    hasDp: false,
    hasDgpu: false,
    has5g: false,
    smartTv: false,
    hasAnc: false,
    osPref: 'all',
    minRam: 0,
    minSsd: 0,
    minVram: 0,
    socket: 'all',
    ramType: 'all',
    wireless: 'any',
    offset: 0,
    limit: 30,
    total: 0,
    items: [],
    facets: null,
    // Deals state
    dealType: 'all',
    dealCat: 'all',
    dealMinDisc: 0,
    dealsLoaded: false,
    // Compare state
    compareIds: [],
    compareItemsCache: new Map(),
    onlyDiff: false,
    // Alerts state
    alerts: [],
    // Timers & abort controllers
    globalSearchTimer: null,
    catSearchTimer: null,
    sniperSearchTimer: null,
    globalSearchAbort: null,
    catalogAbort: null,
  };

  // ---------- Persistence ----------

  const loadCompareIds = () => {
    try {
      const arr = JSON.parse(localStorage.getItem(COMPARE_KEY) || '[]');
      return Array.isArray(arr) ? arr.slice(0, 6) : [];
    } catch {
      return [];
    }
  };

  const saveCompareIds = () => {
    try {
      localStorage.setItem(COMPARE_KEY, JSON.stringify(hub.compareIds));
    } catch {
      // ignore
    }
    const badge = $('nav-compare-count');
    if (badge) {
      badge.textContent = String(hub.compareIds.length);
      badge.classList.toggle('is-hidden', hub.compareIds.length === 0);
    }
    renderCompareTray();
  };

  const toggleCompareId = (itemId, itemObj) => {
    if (itemObj) hub.compareItemsCache.set(itemId, itemObj);
    const idx = hub.compareIds.indexOf(itemId);
    if (idx >= 0) {
      hub.compareIds.splice(idx, 1);
      toast('Убрано из сравнения');
    } else {
      if (hub.compareIds.length >= 6) {
        toast('Максимум 6 моделей в сравнении');
        return;
      }
      hub.compareIds.push(itemId);
      toast(`Добавлено в сравнение (${hub.compareIds.length})`);
    }
    saveCompareIds();
    updateCompareButtonsUI();
    if (hub.view === 'compare') fetchAndRenderCompare();
  };

  const updateCompareButtonsUI = () => {
    const set = new Set(hub.compareIds);
    document.querySelectorAll('[data-toggle-compare]').forEach((btn) => {
      const active = set.has(btn.dataset.toggleCompare);
      btn.classList.toggle('is-pinned', active);
      if (btn.dataset.compareLabel !== 'icon') {
        btn.innerHTML = active ? `${IC().check || ''}<span>В сравнении</span>` : 'Сравнить';
      }
    });
  };

  // ---------- Spec Pills Formatter (All 13 Categories) ----------

  const formatItemSpecs = (it) => {
    const s = it.specs || {};
    const cat = it.category;
    const clean = (v) => (v && v !== 'Intel / AMD' && v !== 'Встроенная графика' ? v : null);
    if (cat === 'monitor') {
      return [
        s.diagonal_in ? `${s.diagonal_in}"` : null,
        s.panel_type,
        s.resolution || s.res_tier,
        s.refresh_hz ? `${s.refresh_hz} Гц` : null,
        s.response_ms ? `${s.response_ms} мс` : null,
        s.has_usbc ? 'USB-C' : null,
        s.has_dp ? 'DP' : null,
      ].filter(Boolean);
    }
    if (cat === 'laptop') {
      return [
        clean(s.cpu_model),
        s.ram_gb ? `${s.ram_gb} ГБ ${s.ram_type || ''}`.trim() : null,
        s.ssd_gb ? (s.ssd_gb >= 1000 ? `${s.ssd_gb / 1000} ТБ SSD` : `${s.ssd_gb} ГБ SSD`) : null,
        s.diagonal_in ? `${s.diagonal_in}" ${s.res_tier || ''}`.trim() : null,
        clean(s.gpu_model),
      ].filter(Boolean);
    }
    if (cat === 'gpu') return [s.vram_gb ? `${s.vram_gb} ГБ ${s.vram_type || 'VRAM'}`.trim() : null, s.bus_width_bit ? `${s.bus_width_bit} бит` : null, s.mem_bw_gbs ? `${s.mem_bw_gbs} ГБ/с` : null, s.tdp ? `${s.tdp} Вт` : null].filter(Boolean);
    if (cat === 'cpu') return [s.socket, s.cores ? `${s.cores} ядер${s.threads ? ` / ${s.threads} пот.` : ''}` : null, s.base_clock_ghz ? `${s.base_clock_ghz} ГГц` : null, s.tdp ? `${s.tdp} Вт` : null].filter(Boolean);
    if (cat === 'mobo') return [s.socket, s.chipset, s.ram_type, s.form_factor, s.has_wifi ? 'Wi-Fi' : null].filter(Boolean);
    if (cat === 'ram') return [s.gb ? `${s.gb} ГБ` : null, s.ram_type && s.mhz ? `${s.ram_type}-${s.mhz}` : s.ram_type, s.cl ? `CL${s.cl}` : null].filter(Boolean);
    if (cat === 'ssd') return [s.gb >= 1000 ? `${s.gb / 1000} ТБ` : s.gb ? `${s.gb} ГБ` : null, s.interface || (s.pcie_gen ? `PCIe ${s.pcie_gen}.0` : null), s.read_mbs ? `${s.read_mbs} МБ/с` : null].filter(Boolean);
    if (cat === 'psu') return [s.wattage ? `${s.wattage} Вт` : null, s.efficiency, s.atx_standard, s.has_12vhpwr ? '12VHPWR' : null].filter(Boolean);
    if (cat === 'cooler') return [s.radiator_mm > 0 ? `СЖО ${s.radiator_mm} мм` : 'Воздух', s.tdp_rating ? `${s.tdp_rating} Вт` : null, s.height_mm ? `${s.height_mm} мм` : null, s.noise_dba ? `${s.noise_dba} дБА` : null].filter(Boolean);
    if (cat === 'hdd') {
      return [
        s.gb >= 1000 ? `${Math.round((s.gb / 1000) * 10) / 10} ТБ` : s.gb ? `${s.gb} ГБ` : null,
        s.rpm ? `${s.rpm} об/мин` : null,
        s.form_factor,
      ].filter(Boolean);
    }
    if (cat === 'case') return [s.case_type, s.fans_included !== undefined ? `${s.fans_included} вент.` : null, s.max_gpu_length_mm ? `GPU до ${s.max_gpu_length_mm} мм` : null].filter(Boolean);
    return [];
  };

  // ---------- Home Welcome Stats Hydration ----------

  const renderHomeStats = (meta) => {
    const kpiEl = $('home-kpi-grid');
    const gridEl = $('home-stats-grid');
    if (!meta) return;

    if (kpiEl) {
      const total = Number(meta.total_in_stock || 0);
      const storesCnt = Array.isArray(meta.stores) ? meta.stores.length : 0;
      const syncTs = Number(meta.last_sync?.finished_at || 0);
      const syncDate = syncTs
        ? new Date(syncTs * 1000).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })
        : 'актуально';
      kpiEl.innerHTML = [
        `<div class="home-kpi-card"><span class="home-kpi-label">Позиций в наличии</span><strong class="home-kpi-val tabular-nums" data-count-target="${total}">${total.toLocaleString('ru-RU')}</strong></div>`,
        `<div class="home-kpi-card"><span class="home-kpi-label">Магазинов в поиске</span><strong class="home-kpi-val tabular-nums">${storesCnt}</strong></div>`,
        `<div class="home-kpi-card"><span class="home-kpi-label">Категорий железа</span><strong class="home-kpi-val tabular-nums">${HOME_CAT_ORDER.length}</strong></div>`,
        `<div class="home-kpi-card"><span class="home-kpi-label">Свежесть базы</span><strong class="home-kpi-val tabular-nums">${esc(syncDate)}</strong></div>`,
      ].join('');
      const totalEl = kpiEl.querySelector('[data-count-target]');
      if (totalEl && window.KonfigMotion?.tweenCount) {
        window.KonfigMotion.tweenCount(totalEl, total, '');
      }
    }

    if (gridEl) {
      const stats = meta.category_stats || {};
      const counts = meta.counts || {};
      gridEl.innerHTML = HOME_CAT_ORDER.map((cat) => {
        const st = stats[cat];
        const cnt = Number(st?.count ?? counts[cat] ?? 0);
        const medText = st && st.median_price > 0 ? fmtPrice(st.median_price) : '—';
        const minText = st && st.min_price > 0 ? fmtPrice(st.min_price) : '—';
        return `<a class="home-stat-card reveal-item" href="/?view=catalog&amp;cat=${esc(cat)}" data-home-cat="${esc(cat)}">
          <div class="home-stat-head">
            <span class="home-stat-title">${esc(CAT_LABELS[cat] || cat)}</span>
            <span class="home-stat-count tabular-nums">${cnt.toLocaleString('ru-RU')} поз.</span>
          </div>
          <div class="home-stat-metrics">
            <div class="home-stat-metric">
              <span class="home-stat-label">Медиана цены</span>
              <strong class="home-stat-val tabular-nums">${esc(medText)}</strong>
            </div>
            <div class="home-stat-metric">
              <span class="home-stat-label">Минимум</span>
              <span class="home-stat-sub tabular-nums">${esc(minText)}</span>
            </div>
          </div>
        </a>`;
      }).join('');
      window.KonfigMotion?.initScrollReveals?.(gridEl);
    }
  };

  // ---------- View Navigation ----------

  const switchView = (nextView, opts = {}) => {
    const normalized = nextView === 'collection' ? 'garage' : nextView;
    const valid = ['home', 'builder', 'configurator', 'heatmap', 'catalog', 'deals', 'audit', 'compare', 'sniper', 'garage', 'admin'];
    const target = valid.includes(normalized) ? normalized : 'home';
    hub.view = target;

    document.querySelectorAll('.platform-tab').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === target);
    });
    window.KonfigMotion?.syncNavRail?.();
    for (const v of valid) {
      const el = $(`view-${v}`);
      if (!el) continue;
      const isShow = v === target;
      el.classList.toggle('is-hidden', !isShow);
      if (isShow) {
        el.classList.remove('is-view-entering');
        void el.offsetWidth;
        el.classList.add('is-view-entering');
        setTimeout(() => el.classList.remove('is-view-entering'), 220);
      }
    }

    if (!opts.skipUrl) {
      window.KonfigMotion?.pulseBus?.();
      try {
        const u = new URL(window.location.href);
        if (target === 'home') {
          u.searchParams.delete('view');
          u.searchParams.delete('cat');
        } else {
          u.searchParams.set('view', target === 'garage' ? 'collection' : target);
          if (target === 'catalog' && hub.cat && hub.cat !== 'all') u.searchParams.set('cat', hub.cat);
          else if (target !== 'catalog') u.searchParams.delete('cat');
        }
        window.history.replaceState(null, '', u.toString());
      } catch {
        // ignore
      }
    }

    requestAnimationFrame(() => window.KonfigMotion?.syncGliders?.());

    document.body.classList.toggle('is-heatmap-view', target === 'heatmap');
    if (target !== 'heatmap') window.KonfigHeatmap?.exitFullscreen?.();

    if (target === 'home') {
      window.KonfigMotion?.initScrollReveals?.($('view-home'));
    } else if (target === 'builder') {
      B().ensureBuilderLoaded?.();
    } else if (target === 'configurator') {
      window.KonfigConfigurator?.onEnter?.();
    } else if (target === 'heatmap') {
      window.KonfigHeatmap?.load?.();
    } else if (target === 'catalog') {
      fetchCatalog(false);
    } else if (target === 'deals') {
      fetchDeals();
    } else if (target === 'compare') {
      fetchAndRenderCompare();
    } else if (target === 'sniper') {
      fetchAlerts();
    } else if (target === 'garage') {
      window.KonfigV4?.onEnterGarage?.();
    } else if (target === 'admin') {
      window.KonfigAdmin?.onEnterAdmin?.();
    }
    window.KonfigAdmin?.onLeaveAdmin?.(target);
  };

  const openCatalogCategory = (cat) => {
    const cleanCat = cat && CAT_LABELS[cat] ? cat : 'all';
    const grp = CAT_GROUPS.find((g) => Array.isArray(g.cats) && g.cats.includes(cleanCat));
    hub.group = grp ? grp.id : 'all';
    hub.cat = cleanCat;
    switchView('catalog');
  };

  // ---------- 1. Global Instant Search Bar (< 20ms) ----------

  const closeSearchDropdown = () => {
    $('global-search-dropdown')?.classList.add('is-hidden');
    document.querySelector('.stage-topbar')?.classList.remove('is-search-active');
  };

  const runGlobalSearch = async (query) => {
    const dd = $('global-search-dropdown');
    if (!dd) return;
    const q = query.trim();
    if (q.length < 2) {
      dd.classList.add('is-hidden');
      return;
    }
    const city = B().getCity ? B().getCity() : 'kamensk';
    if (hub.globalSearchAbort) hub.globalSearchAbort.abort();
    const ctrl = new AbortController();
    hub.globalSearchAbort = ctrl;
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&city=${encodeURIComponent(city)}&limit=8`, { signal: ctrl.signal });
      const data = await res.json();
      if (!data.ok) return;
      const items = data.items || [];
      for (const it of items) hub.compareItemsCache.set(it.id, it);

      if (!items.length) {
        dd.innerHTML = `<div class="gs-empty">Ничего не найдено по запросу «${esc(q)}». Попробуйте: <strong>rtx 5070</strong>, <strong>7500ф</strong>, <strong>монитор 27 144</strong>, <strong>ноут до 90к</strong>.</div>`;
      } else {
        const parsedHint =
          data.parsed_query?.max_price
            ? `<div class="gs-hint">Умный фильтр: до ${fmtPrice(data.parsed_query.max_price)}, найдено ${data.total} за ${data.elapsed_ms} мс</div>`
            : `<div class="gs-hint">Найдено ${data.total} моделей за ${data.elapsed_ms} мс</div>`;

        dd.innerHTML =
          parsedHint +
          items
            .map((it) => {
              const specs = formatItemSpecs(it).slice(0, 3).join(', ');
              const thumbSrc = safeImgUrl(it.image_url);
              const abbr = GS_CAT_ABBR[it.category] || String(it.category || 'HW').slice(0, 4).toUpperCase();
              const imgHtml = thumbSrc
                ? `<img class="gs-thumb part-thumb-img" src="${esc(thumbSrc)}" alt="" width="36" height="36" referrerpolicy="no-referrer"><span class="gs-thumb gs-thumb-empty is-hidden">${esc(abbr)}</span>`
                : `<span class="gs-thumb gs-thumb-empty">${esc(abbr)}</span>`;
              return `<div class="gs-row" data-gs-item-id="${esc(it.id)}">
                ${imgHtml}
                <div class="gs-info">
                  <div class="gs-name">${esc(it.name)}</div>
                  <div class="gs-sub">${esc(CAT_LABELS[it.category] || it.category)}${specs ? `: ${esc(specs)}` : ''}</div>
                </div>
                <div class="gs-right">
                  <div class="gs-price">${fmtPrice(it.price)}</div>
                  <div class="gs-store">${esc(it.store)}${it.offers.length > 1 ? `, ${it.offers.length} маг.` : ''}</div>
                </div>
              </div>`;
            })
            .join('') +
          `<button type="button" class="gs-footer-btn" id="gs-open-all-btn">Показать все результаты (${data.total}) с фильтрами →</button>`;
      }
      dd.classList.remove('is-hidden');
      if (B().attachThumbFallback) B().attachThumbFallback(dd);
    } catch {
      // ignore transient errors
    }
  };

  // ---------- 2. Normalized Super-Filter Catalog (2-level Hierarchical Category Tree) ----------

  const renderCategoryChips = (counts) => {
    const groupsEl = $('catalog-cat-groups');
    const el = $('catalog-cat-chips');
    if (!el) return;
    const totalAll = Object.values(counts || {}).reduce((a, b) => a + b, 0);

    if (groupsEl) {
      groupsEl.innerHTML = CAT_GROUPS.map((g) => {
        const gCnt = g.cats ? g.cats.reduce((s, c) => s + (counts?.[c] || 0), 0) : totalAll;
        return `<button type="button" class="cat-group-btn ${hub.group === g.id ? 'is-active' : ''}" data-cat-group="${g.id}">
          <span>${esc(g.label)}</span>
          <span class="cat-pill-cnt">${gCnt.toLocaleString('ru-RU')}</span>
        </button>`;
      }).join('');
    }

    const activeGroup = CAT_GROUPS.find((g) => g.id === hub.group) || CAT_GROUPS[0];
    const visibleCats = activeGroup.cats ? ['all', ...activeGroup.cats] : CAT_ORDER;

    el.innerHTML = visibleCats
      .map((c) => {
        const cnt = c === 'all'
          ? (activeGroup.cats ? activeGroup.cats.reduce((s, k) => s + (counts?.[k] || 0), 0) : totalAll)
          : counts?.[c] || 0;
        if (c !== 'all' && cnt === 0 && hub.cat !== c) return '';
        const label = c === 'all' && activeGroup.cats ? `Все: ${activeGroup.label}` : CAT_LABELS[c] || c;
        return `<button type="button" class="cat-pill ${hub.cat === c ? 'is-active' : ''}" data-cat-tab="${c}">
          <span>${esc(label)}</span>
          <span class="cat-pill-cnt">${cnt.toLocaleString('ru-RU')}</span>
        </button>`;
      })
      .join('');
  };

  const renderDynamicFacets = () => {
    const el = $('cat-dynamic-facets');
    if (!el) return;
    const c = hub.cat;
    const facets = hub.facets || {};

    if (c === 'monitor') {
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Диагональ</span>
          <div class="seg-control">
            ${[['all', 'Все'], ['le24', '≤24"'], ['27', '27"'], ['ge32', '32"+']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.diag === v ? 'is-active' : ''}" data-f-diag="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Матрица</span>
          <div class="seg-control">
            ${['all', 'IPS', 'VA', 'OLED'].map((v) => `<button type="button" class="seg-btn ${hub.panel === v ? 'is-active' : ''}" data-f-panel="${v}">${v === 'all' ? 'Любая' : v}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Разрешение</span>
          <select class="field-select" id="f-res-select">
            <option value="all" ${hub.resTier === 'all' ? 'selected' : ''}>Любое</option>
            <option value="Full HD" ${hub.resTier === 'Full HD' ? 'selected' : ''}>Full HD (1080p)</option>
            <option value="2K QHD" ${hub.resTier === '2K QHD' ? 'selected' : ''}>2K QHD (2560×1440)</option>
            <option value="UltraWide 2K" ${hub.resTier === 'UltraWide 2K' ? 'selected' : ''}>UltraWide 3440×1440</option>
            <option value="4K" ${hub.resTier === '4K' ? 'selected' : ''}>4K UHD (3840×2160)</option>
          </select>
        </div>
        <div class="facet-group">
          <span class="sub-label">Частота от (Гц)</span>
          <div class="seg-control">
            ${[[0, 'Все'], [100, '100+'], [144, '144+'], [240, '240+']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minHz === v ? 'is-active' : ''}" data-f-hz="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <label class="toggle-row"><input type="checkbox" id="f-dp" ${hub.hasDp ? 'checked' : ''}><span class="toggle-track"></span><span class="toggle-text">Есть DisplayPort</span></label>
        <label class="toggle-row"><input type="checkbox" id="f-usbc" ${hub.hasUsbc ? 'checked' : ''}><span class="toggle-track"></span><span class="toggle-text">Есть USB Type-C</span></label>
      `;
    } else if (c === 'laptop') {
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Диагональ</span>
          <div class="seg-control">
            ${[['all', 'Все'], ['le14', '≤14"'], ['15-16', '15–16"'], ['ge17', '17"+']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.diag === v ? 'is-active' : ''}" data-f-diag="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Матрица экрана</span>
          <div class="seg-control">
            ${['all', 'IPS', 'OLED'].map((v) => `<button type="button" class="seg-btn ${hub.panel === v ? 'is-active' : ''}" data-f-panel="${v}">${v === 'all' ? 'Любая' : v}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Мин. ОЗУ</span>
          <div class="seg-control">
            ${[[0, 'Все'], [16, '16+ ГБ'], [32, '32+ ГБ']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minRam === v ? 'is-active' : ''}" data-f-ram="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Мин. SSD</span>
          <div class="seg-control">
            ${[[0, 'Все'], [512, '512+ ГБ'], [1000, '1+ ТБ']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minSsd === v ? 'is-active' : ''}" data-f-ssd="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <label class="toggle-row"><input type="checkbox" id="f-dgpu" ${hub.hasDgpu ? 'checked' : ''}><span class="toggle-track"></span><span class="toggle-text">Только с дискретной видеокартой RTX</span></label>
      `;
    } else if (c === 'gpu') {
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Минимум видеопамяти (VRAM)</span>
          <div class="seg-control">
            ${[[0, 'Все'], [8, '8+'], [12, '12+'], [16, '16+'], [24, '24+']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minVram === v ? 'is-active' : ''}" data-f-vram="${v}">${l}</button>`).join('')}
          </div>
        </div>
      `;
    } else if (c === 'cpu' || c === 'mobo') {
      const socks = facets.sockets?.length ? facets.sockets : ['AM5', 'AM4', 'LGA1700', 'LGA1851'];
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Сокет</span>
          <div class="brand-chips-wrap">
            <button type="button" class="store-chip ${hub.socket === 'all' ? 'is-active' : ''}" data-f-socket="all">Любой</button>
            ${socks.map((sk) => `<button type="button" class="store-chip ${hub.socket === sk ? 'is-active' : ''}" data-f-socket="${esc(sk)}">${esc(sk)}</button>`).join('')}
          </div>
        </div>
      `;
    } else if (c === 'ram') {
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Поколение ОЗУ</span>
          <div class="seg-control">
            ${['all', 'DDR5', 'DDR4'].map((v) => `<button type="button" class="seg-btn ${hub.ramType === v ? 'is-active' : ''}" data-f-ramtype="${v}">${v === 'all' ? 'Любое' : v}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Объём от</span>
          <div class="seg-control">
            ${[[0, 'Все'], [16, '16+ ГБ'], [32, '32+ ГБ'], [64, '64+ ГБ']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minRam === v ? 'is-active' : ''}" data-f-ram="${v}">${l}</button>`).join('')}
          </div>
        </div>
      `;
    } else if (c === 'ssd' || c === 'hdd') {
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Объём от</span>
          <div class="seg-control">
            ${[[0, 'Все'], [500, '500+ ГБ'], [1000, '1+ ТБ'], [2000, '2+ ТБ']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minSsd === v ? 'is-active' : ''}" data-f-ssd="${v}">${l}</button>`).join('')}
          </div>
        </div>
      `;
    } else {
      el.innerHTML = '<p class="field-hint">Выберите конкретную категорию сверху (Видеокарты, Процессоры, Мат. платы, Мониторы, Ноутбуки…), чтобы открыть инженерные фильтры.</p>';
    }
  };

  const renderBrandChips = (brands) => {
    const el = $('cat-brand-chips');
    if (!el) return;
    const top = (brands || []).slice(0, 16);
    el.innerHTML = [
      `<button type="button" class="store-chip ${hub.brand === 'all' ? 'is-active' : ''}" data-f-brand="all">Все</button>`,
      ...top.map(
        (b) => `<button type="button" class="store-chip ${hub.brand.toLowerCase() === b.name.toLowerCase() ? 'is-active' : ''}" data-f-brand="${esc(b.name)}"><span>${esc(b.name)}</span><span class="store-chip-meta">${b.count}</span></button>`
      ),
    ].join('');
  };

  const countActiveCatalogFacets = () => {
    let n = 0;
    if (hub.brand !== 'all') n++;
    if (hub.minPrice) n++;
    if (hub.maxPrice) n++;
    if (hub.panel !== 'all') n++;
    if (hub.resTier !== 'all') n++;
    if (hub.minHz > 0) n++;
    if (hub.diag !== 'all') n++;
    if (hub.hasUsbc) n++;
    if (hub.hasDp) n++;
    if (hub.hasDgpu) n++;
    if (hub.has5g) n++;
    if (hub.smartTv) n++;
    if (hub.hasAnc) n++;
    if (hub.osPref !== 'all') n++;
    if (hub.minRam > 0) n++;
    if (hub.minSsd > 0) n++;
    if (hub.minVram > 0) n++;
    if (hub.socket !== 'all') n++;
    if (hub.ramType !== 'all') n++;
    if (hub.wireless !== 'any') n++;
    const badge = $('cat-facets-badge');
    if (badge) {
      badge.textContent = String(n);
      badge.classList.toggle('is-hidden', n === 0);
    }
    return n;
  };

  const renderCatalogCard = (it, dealOverride = null) => {
    const specs = formatItemSpecs(it).slice(0, 2);
    const inCompare = hub.compareIds.includes(it.id);
    const isFav = window.KonfigV4?.isFavorite ? window.KonfigV4.isFavorite(it.id) : false;
    const ps = it.price_stats || {};
    const eff = dealOverride?.efficiency || it.efficiency || {};

    let badgeHtml = '';
    if (dealOverride && typeof dealOverride === 'object' && dealOverride.deal_badge) {
      const cls = dealOverride.deal_type === 'history_drop' ? 'is-drop' : dealOverride.deal_type === 'store_spread' ? 'is-spread' : 'is-low';
      badgeHtml = `<span class="deal-pill ${cls}">${esc(dealOverride.deal_badge)}</span>`;
    } else if (ps.history_drop_pct >= 2) {
      badgeHtml = `<span class="deal-pill is-drop">−${Math.round(ps.history_drop_pct)}%</span>`;
    } else if (ps.store_spread_pct >= 5) {
      badgeHtml = `<span class="deal-pill is-spread">−${Math.round(ps.store_spread_pct)}%</span>`;
    }

    const thumbSrc = safeImgUrl(it.image_url);
    const thumb = thumbSrc
      ? `<img class="part-thumb-img" src="${esc(thumbSrc)}" alt="${esc(it.name)}" loading="lazy" referrerpolicy="no-referrer"><span class="part-thumb-fallback is-hidden">${esc((CAT_LABELS[it.category] || it.category).slice(0, 3))}</span>`
      : `<span class="part-thumb-fallback">${esc((CAT_LABELS[it.category] || it.category).slice(0, 3))}</span>`;

    const isPc = PC_CATS.has(it.category);
    const isCfg = CONFIGURATOR_CATS.has(it.category);
    const storesSuffix = (it.offers || []).length > 1 ? `, ${it.offers.length} маг.` : '';
    const oldPriceHtml =
      dealOverride && dealOverride.savings_rub > 0
        ? `<span class="deal-old-price">${fmtPrice(dealOverride.compare_price)}</span>`
        : '';

    const hasScore = Number.isFinite(Number(eff.score));
    const hasBenefit = Number.isFinite(Number(eff.benefit));
    const metricsHtml =
      hasScore || hasBenefit
        ? `<div class="part-analytics-row">
             ${hasScore ? `<span class="part-metric-pill">Балл <strong>${Math.round(Number(eff.score))}</strong>/100</span>` : ''}
             ${hasBenefit ? `<span class="part-metric-pill is-benefit">Выгода <strong>${Math.round(Number(eff.benefit))}</strong>/100</span>` : ''}
           </div>`
        : eff.metric_label
          ? `<div class="showroom-eff">${esc(eff.metric_label)}</div>`
          : '';

    return `<article class="showroom-card" data-open-history="${esc(it.id)}" tabindex="0">
      <div class="showroom-plinth">
        ${badgeHtml ? `<div class="plinth-badge-tl">${badgeHtml}</div>` : ''}
        <button type="button" class="fav-heart-btn ${isFav ? 'is-fav' : ''}" data-toggle-fav="${esc(it.id)}" title="${isFav ? 'Убрать из избранного' : 'В избранное'}" aria-label="В избранное">${isFav ? (IC().heartFill || '') : (IC().heart || '')}</button>
        ${thumb}
      </div>

      <div class="showroom-kicker">
        <span>${esc(CAT_LABELS[it.category] || it.category)}</span>
        <span>${esc(it.brand)}</span>
      </div>

      <h3 class="showroom-title">${esc(it.name)}</h3>
      ${metricsHtml}
      ${specs.length ? `<div class="part-specs-summary">${esc(specs.join(', '))}</div>` : ''}

      <div class="showroom-foot">
        <div class="showroom-price-block">
          <div><span class="showroom-price">${fmtPrice(it.price)}</span>${oldPriceHtml}</div>
          <div class="showroom-deliv">${esc(it.store)}${storesSuffix}</div>
        </div>
        <div class="showroom-actions">
          <button type="button" class="row-tool-btn icon-action-btn ${inCompare ? 'is-pinned' : ''}" data-toggle-compare="${esc(it.id)}" data-compare-label="icon" title="${inCompare ? 'Убрать из сравнения' : 'Сравнить'}" aria-label="Сравнить">${IC().compare || '⇄'}</button>
          ${isCfg ? `<button type="button" class="row-tool-btn" data-add-to-configurator="${esc(it.id)}" data-cfg-slot-cat="${esc(it.category)}" title="Добавить в Конфигуратор ПК">В конфиг</button>` : ''}
          ${isPc ? `<button type="button" class="row-tool-btn" data-pin-to-builder="${esc(it.id)}" data-pin-cat="${esc(it.category)}" data-pin-price="${Number(it.price || 0)}" title="Закрепить в Подборе ПК">В ПК</button>` : `<a class="buy-link-btn btn-sm" href="${esc(safeUrl(it.url))}" target="_blank" rel="noopener noreferrer">Купить ↗</a>`}
        </div>
      </div>
    </article>`;
  };

  const fetchCatalog = async (append = false) => {
    if (!append) hub.offset = 0;
    const q = new URLSearchParams();
    q.set('city', B().getCity ? B().getCity() : 'kamensk');
    if (hub.cat !== 'all') q.set('category', hub.cat);
    else if (hub.group !== 'all') q.set('vertical', hub.group);
    q.set('sort', hub.sort);
    q.set('limit', String(hub.limit));
    q.set('offset', String(hub.offset));
    if (hub.q.trim()) q.set('q', hub.q.trim());
    if (hub.brand !== 'all') q.set('brand', hub.brand);
    if (hub.minPrice) q.set('min_price', String(hub.minPrice));
    if (hub.maxPrice) q.set('max_price', String(hub.maxPrice));
    if (hub.onlyDeals) q.set('only_deals', '1');
    if (hub.panel !== 'all') q.set('panel', hub.panel);
    if (hub.resTier !== 'all') q.set('res_tier', hub.resTier);
    if (hub.minHz > 0) q.set('min_hz', String(hub.minHz));
    if (hub.diag !== 'all') q.set('diag', hub.diag);
    if (hub.hasUsbc) q.set('has_usbc', '1');
    if (hub.hasDp) q.set('has_dp', '1');
    if (hub.hasDgpu) q.set('has_dgpu', '1');
    if (hub.has5g) q.set('has_5g', '1');
    if (hub.smartTv) q.set('smart_tv', '1');
    if (hub.hasAnc) q.set('has_anc', '1');
    if (hub.osPref !== 'all') q.set('os', hub.osPref);
    if (hub.minRam > 0) q.set('min_ram', String(hub.minRam));
    if (hub.minSsd > 0) q.set('min_ssd', String(hub.minSsd));
    if (hub.cat === 'gpu' && hub.minVram > 0) q.set('min_vram', String(hub.minVram));
    if (hub.socket !== 'all') q.set('socket', hub.socket);
    if (hub.ramType !== 'all') q.set('ram_type', hub.ramType);
    if (hub.wireless !== 'any') q.set('wireless', hub.wireless);

    const grid = $('catalog-grid');
    if (!append && grid) grid.innerHTML = window.KonfigMotion?.skeletonCards?.(6) || '<p class="field-hint">Загрузка каталога…</p>';

    if (hub.catalogAbort) hub.catalogAbort.abort();
    const ctrl = new AbortController();
    hub.catalogAbort = ctrl;

    try {
      const res = await fetch(`/api/catalog?${q.toString()}`, { signal: ctrl.signal });
      const data = await res.json();
      B().updateDegradedBanner?.(res, data);
      if (!data.ok) return;

      hub.total = data.total || 0;
      hub.facets = data.facets || null;
      const incoming = data.items || [];
      for (const it of incoming) hub.compareItemsCache.set(it.id, it);
      hub.items = append ? [...hub.items, ...incoming] : incoming;

      renderCategoryChips(data.facets?.categories || {});
      renderDynamicFacets();
      renderBrandChips(data.facets?.brands || []);
      countActiveCatalogFacets();

      const hintEl = $('cat-parsed-hint');
      if (hintEl) {
        if (data.parsed_query && (data.parsed_query.max_price || data.parsed_query.min_price)) {
          const parts = [];
          if (data.parsed_query.min_price) parts.push(`от ${fmtPrice(data.parsed_query.min_price)}`);
          if (data.parsed_query.max_price) parts.push(`до ${fmtPrice(data.parsed_query.max_price)}`);
          hintEl.textContent = `Распознан бюджет из запроса: ${parts.join(' ')}`;
          hintEl.classList.remove('is-hidden');
        } else {
          hintEl.classList.add('is-hidden');
        }
      }

      $('cat-result-meta').textContent = `Найдено ${hub.total} моделей в наличии, показано ${hub.items.length} (${data.elapsed_ms || 0} мс)`;

      if (grid) {
        grid.innerHTML = hub.items.length
          ? hub.items.map((it) => renderCatalogCard(it)).join('')
          : '<div class="empty-state" style="grid-column:1/-1"><h2 class="empty-title">По этим фильтрам ничего не найдено</h2><p class="empty-desc">Сбросьте часть фильтров или расширьте диапазон цены.</p></div>';
        if (B().attachThumbFallback) B().attachThumbFallback(grid);
        if (!append && hub.items.length) window.KonfigMotion?.triggerEnter?.(grid);
      }

      const pager = $('catalog-pager');
      if (pager) pager.classList.toggle('is-hidden', hub.items.length >= hub.total);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (grid) grid.innerHTML = '<p class="field-hint">Ошибка загрузки каталога.</p>';
    }
  };

  // ---------- 3. Real Deals & Price Drops Feed (Unified Exact Category Split!) ----------

  const renderDealsCategoryChips = (catCounts) => {
    const el = $('deals-cat-chips');
    if (!el) return;
    const totalAll = Object.values(catCounts || {}).reduce((a, b) => a + b, 0);
    el.innerHTML = CAT_ORDER.map((c) => {
      const cnt = c === 'all' ? totalAll : catCounts?.[c] || 0;
      if (c !== 'all' && cnt === 0 && hub.dealCat !== c) return '';
      return `<button type="button" class="cat-pill ${hub.dealCat === c ? 'is-active' : ''}" data-deal-cat="${c}">
        <span>${esc(CAT_LABELS[c] || c)}</span>
        <span class="cat-pill-cnt">${cnt.toLocaleString('ru-RU')}</span>
      </button>`;
    }).join('');
  };

  const fetchDeals = async () => {
    const grid = $('deals-grid');
    if (grid) grid.innerHTML = window.KonfigMotion?.skeletonCards?.(6) || '<p class="field-hint">Анализируем историю цен…</p>';
    const city = B().getCity ? B().getCity() : 'kamensk';
    try {
      const res = await fetch(
        `/api/deals?category=${encodeURIComponent(hub.dealCat)}&deal_type=${encodeURIComponent(hub.dealType)}&min_discount=${hub.dealMinDisc}&city=${encodeURIComponent(city)}&limit=42`
      );
      const data = await res.json();
      B().updateDegradedBanner?.(res, data);
      if (!data.ok) return;
      const sum = data.summary || {};
      const badge = $('nav-deals-count');
      if (badge) badge.textContent = String((sum.history_drops || 0) + (sum.store_spreads || 0) || 'LIVE');

      renderDealsCategoryChips(data.category_counts || {});

      $('deals-kpi-row').innerHTML = `
        <div class="kpi-chip"><span>Отслеживается</span><strong>${(sum.total_tracked || 0).toLocaleString('ru-RU')}</strong></div>
        <div class="kpi-chip"><span>Падения по истории</span><strong>${sum.history_drops || 0}</strong></div>
        <div class="kpi-chip"><span>Выгоднее конкурентов</span><strong>${sum.store_spreads || 0}</strong></div>
      `;

      const deals = data.deals || [];
      for (const d of deals) hub.compareItemsCache.set(d.item.id, d.item);

      const spotEl = $('deals-spotlight');
      if (!deals.length) {
        if (spotEl) spotEl.innerHTML = '';
        grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1"><h2 class="empty-title">Нет зафиксированных падений цены</h2><p class="empty-desc">Переключитесь на «Все выгодные» или выберите другую категорию.</p></div>';
        return;
      }

      const [topDeal, ...restDeals] = deals;
      if (spotEl && topDeal) {
        const it = topDeal.item;
        const cls = topDeal.deal_type === 'history_drop' ? 'is-drop' : topDeal.deal_type === 'store_spread' ? 'is-spread' : 'is-low';
        const thumbSrc = safeImgUrl(it.image_url);
        const thumb = thumbSrc
          ? `<img class="part-thumb-img" src="${esc(thumbSrc)}" alt="${esc(it.name)}" referrerpolicy="no-referrer">`
          : `<span class="part-thumb-fallback">${esc((CAT_LABELS[it.category] || it.category).slice(0, 3))}</span>`;
        spotEl.innerHTML = `<article class="deals-spotlight-card" data-open-history="${esc(it.id)}">
          <div class="spotlight-media">${thumb}</div>
          <div class="spotlight-body">
            <div class="showroom-kicker">
              <span class="deal-pill ${cls}">Сделка дня: ${esc(topDeal.deal_badge)}</span>
              <span>${esc(CAT_LABELS[it.category] || it.category)}, ${esc(it.brand)}</span>
            </div>
            <h2 class="spotlight-title">${esc(it.name)}</h2>
            ${topDeal.efficiency?.metric_label ? `<div class="showroom-eff">${esc(topDeal.efficiency.metric_label)}</div>` : ''}
            <div class="spotlight-price-row">
              <span class="spotlight-price">${fmtPrice(it.price)}</span>
              ${topDeal.savings_rub > 0 ? `<span class="deal-old-price">${fmtPrice(topDeal.compare_price)}</span><span class="deal-pill is-drop">Экономия ${fmtPrice(topDeal.savings_rub)}</span>` : ''}
            </div>
            <div class="showroom-actions" style="margin-top:4px">
              <a class="buy-link-btn btn-sm" href="${esc(safeUrl(it.url))}" target="_blank" rel="noopener noreferrer">Купить в ${esc(it.store)} ↗</a>
              <button type="button" class="row-tool-btn" data-open-map-item="${esc(it.id)}">На карте</button>
              <button type="button" class="row-tool-btn" data-open-history="${esc(it.id)}">Аналитика</button>
            </div>
          </div>
        </article>`;
      }

      grid.innerHTML = restDeals.map((d) => renderCatalogCard(d.item, d)).join('');
      if (B().attachThumbFallback) B().attachThumbFallback(grid);
      window.KonfigMotion?.triggerEnter?.(grid);
    } catch {
      if (grid) grid.innerHTML = '<p class="field-hint">Не удалось загрузить ленту скидок.</p>';
    }
  };

  // ---------- 4. Side-by-Side Comparison ("Only Differences" + Best-in-Row) ----------

  const renderCompareTray = () => {
    const tray = $('compare-tray');
    const list = $('compare-tray-items');
    if (!tray || !list) return;
    if (!hub.compareIds.length || hub.view === 'compare') {
      tray.classList.add('is-hidden');
      return;
    }
    tray.classList.remove('is-hidden');
    list.innerHTML = hub.compareIds
      .map((id) => {
        const it = hub.compareItemsCache.get(id);
        const label = it ? it.name.slice(0, 26) : id;
        return `<span class="tray-chip"><span>${esc(label)}</span><button type="button" class="tray-x" data-remove-compare="${esc(id)}" aria-label="Убрать">×</button></span>`;
      })
      .join('');
    $('compare-tray-go-btn').textContent = `Сравнить (${hub.compareIds.length})`;
  };

  const renderCompareTable = (data) => {
    const body = $('compare-view-body');
    if (!body) return;
    const items = data.items || [];
    const rows = (data.rows || []).filter((r) => !hub.onlyDiff || r.differs);

    if (items.length === 0) {
      body.innerHTML = `
        <div class="empty-state">
          <h2 class="empty-title">Список сравнения пока пуст</h2>
          <p class="empty-desc">Нажмите «Сравнить» на любых товарах в Каталоге, Скидках или Конфигураторе ПК — либо откройте готовую подборку:</p>
          <div class="empty-actions">
            <button type="button" class="btn-primary" data-preset-compare="gpu_rtx_5060ti_16g,gpu_rtx_5070,gpu_rx_9070_xt">Сравнить RTX 5060 Ti vs 5070 vs RX 9070 XT</button>
            <button type="button" class="btn-secondary" data-preset-compare="cpu_r5_7500f,cpu_r7_7700,cpu_r7_7800x3d,cpu_i5_14600kf">Сравнить 7500F vs 7700 vs 7800X3D vs 14600KF</button>
            <button type="button" class="btn-secondary" data-jump-catalog="monitor">Выбрать мониторы в каталоге</button>
          </div>
        </div>`;
      return;
    }

    const headCols = items
      .map((it) => {
        const thumbSrc = safeImgUrl(it.image_url);
        const thumb = thumbSrc
          ? `<img class="cmp-thumb" src="${esc(thumbSrc)}" alt="" width="48" height="48" referrerpolicy="no-referrer">`
          : '';
        return `<th>
          <div class="cmp-head-card">
            <button type="button" class="cmp-remove-btn" data-remove-compare="${esc(it.id)}" title="Убрать">×</button>
            ${thumb}
            <div class="cmp-head-cat">${esc(CAT_LABELS[it.category] || it.category)}</div>
            <a class="cmp-head-name" href="${esc(safeUrl(it.url))}" target="_blank" rel="noopener noreferrer">${esc(it.name)}</a>
            <div class="cmp-head-price">${fmtPrice(it.price)}</div>
            <div class="cmp-head-btns">
              <a class="buy-link-btn btn-sm" href="${esc(safeUrl(it.url))}" target="_blank" rel="noopener noreferrer">Купить ↗</a>
              <button type="button" class="row-tool-btn" data-open-map-item="${esc(it.id)}">На карте</button>
              <button type="button" class="row-tool-btn" data-open-history="${esc(it.id)}">График</button>
            </div>
          </div>
        </th>`;
      })
      .join('');

    const bodyRows = rows
      .map((r) => {
        const bestSet = new Set(r.best_indices || []);
        return `<tr class="${r.differs ? 'compare-diff-row' : ''}">
          <td class="cmp-param-col">${esc(r.label)}</td>
          ${r.values
            .map((val, i) => `<td class="${bestSet.has(i) ? 'is-best-cell' : ''}">${esc(val)}${bestSet.has(i) ? ` <span class="best-dot" title="Лучший показатель">${IC().star || ''}</span>` : ''}</td>`)
            .join('')}
        </tr>`;
      })
      .join('');

    body.innerHTML = `<div class="compare-table-wrap card-surface">
      <table class="data-table compare-table">
        <thead><tr><th>Характеристика</th>${headCols}</tr></thead>
        <tbody>${bodyRows || '<tr><td colspan="7" class="field-hint">Все параметры выбранных моделей совпадают — снимите галочку «Только отличия».</td></tr>'}</tbody>
      </table>
    </div>`;
  };

  let lastCompareData = null;
  const fetchAndRenderCompare = async () => {
    renderCompareTray();
    if (!hub.compareIds.length) {
      lastCompareData = { items: [], rows: [] };
      renderCompareTable(lastCompareData);
      return;
    }
    const body = $('compare-view-body');
    if (body) body.innerHTML = '<p class="field-hint">Строим таблицу сравнения...</p>';
    const city = B().getCity ? B().getCity() : 'kamensk';
    try {
      const res = await fetch(`/api/compare?ids=${encodeURIComponent(hub.compareIds.join(','))}&city=${encodeURIComponent(city)}`);
      const data = await res.json();
      if (data.ok) {
        lastCompareData = data;
        for (const it of data.items || []) hub.compareItemsCache.set(it.id, it);
        renderCompareTable(data);
      }
    } catch {
      if (body) body.innerHTML = '<p class="field-hint">Ошибка загрузки сравнения.</p>';
    }
  };

  // ---------- 5. Real Price History SVG Modal + Inline Quick Sniper ----------

  const buildPriceChartSvg = (points) => {
    if (!points.length) return '<p class="field-hint">История накапливается с момента первого снимка цен.</p>';
    const w = 640;
    const h = 190;
    const padL = 64;
    const padR = 20;
    const padT = 18;
    const padB = 30;
    const prices = points.flatMap((p) => [p.min_price, p.avg_price]);
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    const span = Math.max(Math.round(minP * 0.08), maxP - minP);
    const yMin = Math.max(0, minP - Math.round(span * 0.25));
    const yMax = maxP + Math.round(span * 0.25);

    const xOf = (i) =>
      points.length === 1 ? (padL + (w - padR)) / 2 : padL + (i / (points.length - 1)) * (w - padL - padR);
    const yOf = (val) => padT + (1 - (val - yMin) / Math.max(1, yMax - yMin)) * (h - padT - padB);

    const gridLines = [0, 0.5, 1]
      .map((t) => {
        const y = padT + t * (h - padT - padB);
        const val = Math.round(yMax - t * (yMax - yMin));
        return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" class="chart-grid-line"/>
                <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis-text">${val.toLocaleString('ru-RU')} ₽</text>`;
      })
      .join('');

    const minCoords = points.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.min_price).toFixed(1)}`).join(' ');
    const baseY = (h - padB).toFixed(1);
    const areaPoly =
      points.length >= 2
        ? `<polygon class="chart-area" points="${xOf(0).toFixed(1)},${baseY} ${minCoords} ${xOf(points.length - 1).toFixed(1)},${baseY}"/>`
        : '';

    const colW = points.length > 1 ? (w - padL - padR) / (points.length - 1) : w - padL - padR;
    const hitCols = points
      .map((p, i) => {
        const cx = xOf(i);
        const hx = Math.max(padL, cx - colW * 0.5).toFixed(1);
        const hw = Math.min(w - padR - Number(hx), colW).toFixed(1);
        return `<rect class="chart-hit-col" x="${hx}" y="${padT}" width="${Math.max(12, Number(hw)).toFixed(1)}" height="${h - padT - padB}" data-pt-idx="${i}" data-pt-x="${cx.toFixed(1)}" data-pt-date="${esc(p.day_key)}" data-pt-price="${esc(fmtPrice(p.min_price))}" data-pt-store="${esc(p.best_store_name || '')}"/>`;
      })
      .join('');

    const dots = points
      .map((p, i) => {
        const cx = xOf(i).toFixed(1);
        const cy = yOf(p.min_price).toFixed(1);
        const isLast = i === points.length - 1;
        return `<g>
          <circle cx="${cx}" cy="${cy}" r="${isLast ? 4.5 : 3.5}" class="chart-dot ${isLast ? 'is-active' : ''}" data-dot-idx="${i}"><title>${esc(p.day_key)}: ${fmtPrice(p.min_price)} (${esc(p.best_store_name)})</title></circle>
          <text x="${cx}" y="${h - 8}" text-anchor="middle" class="chart-axis-text">${esc(p.day_key.slice(5))}</text>
        </g>`;
      })
      .join('');

    const poly = points.length >= 2 ? `<polyline fill="none" class="chart-line" points="${minCoords}"/>` : '';
    const latest = points[points.length - 1];
    const readoutHtml = `<div class="ph-chart-readout" id="ph-chart-readout" data-def-date="${esc(latest.day_key)}" data-def-price="${esc(fmtPrice(latest.min_price))}" data-def-store="${esc(latest.best_store_name || '')}">
      <span>Точка: <span class="ph-ro-date">${esc(latest.day_key)}</span>, <span class="ph-ro-store">${esc(latest.best_store_name || '—')}</span></span>
      <strong class="ph-ro-price">${esc(fmtPrice(latest.min_price))}</strong>
    </div>`;

    return `${readoutHtml}<svg viewBox="0 0 ${w} ${h}" class="price-chart-svg" role="img" aria-label="График дневной истории цены">
      ${gridLines}
      ${areaPoly}
      ${poly}
      <line class="chart-crosshair" id="ph-chart-crosshair" x1="0" y1="${padT}" x2="0" y2="${h - padB}"/>
      ${dots}
      ${hitCols}
    </svg>`;
  };

  const SPEC_DEFS = {
    soc: { label: 'Процессор (SoC)' },
    cpu_model: { label: 'Процессор' },
    cpu_clock: { label: 'Частота CPU' },
    architecture: { label: 'Архитектура' },
    socket: { label: 'Сокет' },
    chipset: { label: 'Чипсет' },
    cores: { label: 'Ядер' },
    threads: { label: 'Потоков' },
    base_clock_ghz: { label: 'Базовая частота', fmt: (v) => `${v} ГГц` },
    boost_clock_ghz: { label: 'Турбо частота', fmt: (v) => `${v} ГГц` },
    l2_cache: { label: 'Кэш L2' },
    l3_cache: { label: 'Кэш L3' },
    process_nm: { label: 'Техпроцесс', fmt: (v) => `${v} нм` },
    base_tdp: { label: 'Базовый TDP', fmt: (v) => `${v} Вт` },
    tdp: { label: 'Энергопотребление (TDP)', fmt: (v) => `${v} Вт` },
    pl2_tdp: { label: 'Макс. TDP (PL2)', fmt: (v) => `${v} Вт` },
    pcie_gen: { label: 'Версия PCIe', fmt: (v) => `PCIe ${v}.0` },
    pcie_lanes: { label: 'Линии PCIe', fmt: (v) => `×${v}` },
    has_igpu: { label: 'Встроенная графика', fmt: (v) => (v ? 'Да' : 'Нет') },
    igpu_score: { label: 'Уровень iGPU' },
    mem_bw_score: { label: 'Индекс пропускной способности ОЗУ' },
    required_vrm_tier: { label: 'Требуемый VRM платы', fmt: (v) => `${v} / 5` },
    vendor: { label: 'Производитель GPU' },
    gpu_model: { label: 'Графика' },
    vram_gb: { label: 'Видеопамять (VRAM)', fmt: (v) => `${v} ГБ` },
    vram_type: { label: 'Тип видеопамяти' },
    bus_width_bit: { label: 'Шина памяти', fmt: (v) => `${v} бит` },
    core_clock_mhz: { label: 'Частота ядра GPU', fmt: (v) => `${v} МГц` },
    mem_clock_mhz: { label: 'Частота памяти GPU', fmt: (v) => `${v} МГц` },
    mem_bw_gbs: { label: 'Пропускная способность GPU', fmt: (v) => `${v} ГБ/с` },
    has_cuda: { label: 'Поддержка CUDA', fmt: (v) => (v ? 'Да' : 'Нет') },
    needs_12vhpwr: { label: 'Требует 12VHPWR', fmt: (v) => (v ? 'Да' : 'Нет') },
    recommended_psu_w: { label: 'Рекомендуемый БП', fmt: (v) => `от ${v} Вт` },
    outputs: { label: 'Видеовыходы' },
    features: { label: 'Технологии и API' },
    length_mm: { label: 'Длина', fmt: (v) => `${v} мм` },
    ram_type: { label: 'Тип памяти' },
    gb: {
      label: 'Объём',
      fmt: (v, cat) => (cat !== 'ram' && Number(v) >= 1000 ? `${Math.round((Number(v) / 1000) * 10) / 10} ТБ` : `${v} ГБ`),
    },
    sticks: { label: 'Модулей в комплекте', fmt: (v) => `${v} шт.` },
    mhz: { label: 'Частота ОЗУ', fmt: (v) => `${v} МГц` },
    bandwidth_mbs: { label: 'Пропускная способность', fmt: (v) => `${Number(v).toLocaleString('ru-RU')} МБ/с` },
    timings: { label: 'Схема таймингов' },
    cl: { label: 'CAS Latency', fmt: (v) => `CL${v}` },
    voltage_v: { label: 'Напряжение питания', fmt: (v) => `${v} В` },
    form_factor: { label: 'Форм-фактор' },
    vrm_tier: { label: 'Питание VRM', fmt: (v) => `${v} / 5` },
    m2_slots: { label: 'Слоты M.2', fmt: (v) => `${v} шт.` },
    sata_ports: { label: 'Порты SATA', fmt: (v) => `${v} шт.` },
    ram_slots: { label: 'Слоты ОЗУ', fmt: (v) => `${v} шт.` },
    max_ram_gb: { label: 'Макс. объём ОЗУ', fmt: (v) => `${v} ГБ` },
    has_wifi: { label: 'Встроенный Wi-Fi', fmt: (v) => (v ? 'Да' : 'Нет') },
    lan_speed: { label: 'Сетевой адаптер (LAN)' },
    interface: { label: 'Интерфейс' },
    read_mbs: { label: 'Скорость чтения', fmt: (v) => `${Number(v).toLocaleString('ru-RU')} МБ/с` },
    write_mbs: { label: 'Скорость записи', fmt: (v) => `${Number(v).toLocaleString('ru-RU')} МБ/с` },
    tbw: { label: 'Ресурс записи (TBW)', fmt: (v) => `${v} ТБ` },
    nand_type: { label: 'Тип памяти NAND' },
    has_dram: { label: 'DRAM-буфер', fmt: (v) => (v ? 'Да' : 'Нет') },
    rpm: { label: 'Скорость шпинделя', fmt: (v) => `${v} об/мин` },
    cache_mb: { label: 'Кэш-память HDD', fmt: (v) => `${v} МБ` },
    wattage: { label: 'Мощность БП', fmt: (v) => `${v} Вт` },
    efficiency: { label: 'Сертификат КПД' },
    tier_label: { label: 'Класс надёжности' },
    atx_standard: { label: 'Стандарт питания' },
    fan_mm: { label: 'Вентилятор БП', fmt: (v) => `${v} мм` },
    pfc: { label: 'Коррекция мощности' },
    psu_tier: { label: 'Уровень элементной базы', fmt: (v) => `${v} / 5` },
    modular: { label: 'Модульные кабели', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_12vhpwr: { label: 'Разъём 12VHPWR', fmt: (v) => (v ? 'Да' : 'Нет') },
    pcie_8pin: { label: 'Разъёмы PCIe 8-pin', fmt: (v) => `${v} шт.` },
    radiator_mm: { label: 'Тип / радиатор кулера', fmt: (v) => (Number(v) > 0 ? `СЖО ${v} мм` : 'Воздушный кулер') },
    tdp_rating: { label: 'Рассеиваемый TDP', fmt: (v) => `${v} Вт` },
    noise_dba: { label: 'Уровень шума', fmt: (v) => `${v} дБА` },
    fan_size_mm: { label: 'Вентилятор(ы)' },
    fan_rpm: { label: 'Обороты вентилятора' },
    height_mm: { label: 'Высота кулера', fmt: (v) => `${v} мм` },
    has_lcd: { label: 'Встроенный дисплей', fmt: (v) => (v ? 'Да' : 'Нет') },
    supported_sockets: { label: 'Совместимые сокеты', fmt: (v) => (Array.isArray(v) ? v.join(', ') : String(v)) },
    case_type: { label: 'Типоразмер корпуса' },
    max_gpu_length_mm: { label: 'Макс. длина видеокарты', fmt: (v) => `${v} мм` },
    max_cooler_height_mm: { label: 'Макс. высота кулера', fmt: (v) => `${v} мм` },
    max_psu_length_mm: { label: 'Макс. длина БП', fmt: (v) => `${v} мм` },
    fans_included: { label: 'Вентиляторы в комплекте', fmt: (v) => `${v} шт.` },
    airflow_tier: { label: 'Продуваемость шасси', fmt: (v) => `${v} / 4` },
    dimensions_mm: { label: 'Габариты' },
    front_ports: { label: 'Порты на панели' },
    side_panel: { label: 'Боковая стенка' },
    psu_included: { label: 'Блок питания в комплекте' },
    supported_form_factors: { label: 'Поддерживаемые платы', fmt: (v) => (Array.isArray(v) ? v.join(', ') : String(v)) },
    supported_radiators: {
      label: 'Радиаторы СЖО',
      fmt: (v) => (Array.isArray(v) && v.length ? v.map((x) => `${x} мм`).join(', ') : 'Нет'),
    },
    diagonal_in: { label: 'Диагональ экрана', fmt: (v) => `${v}"` },
    resolution: { label: 'Разрешение' },
    res_tier: { label: 'Класс разрешения' },
    panel_type: { label: 'Тип матрицы' },
    refresh_hz: { label: 'Частота обновления', fmt: (v) => `${v} Гц` },
    response_ms: { label: 'Время отклика', fmt: (v) => `${v} мс` },
    brightness_nits: { label: 'Яркость', fmt: (v) => `${v} кд/м²` },
    contrast: { label: 'Контрастность' },
    viewing_angles: { label: 'Углы обзора' },
    curved: { label: 'Изогнутый экран', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_dp: { label: 'DisplayPort', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_hdmi: { label: 'HDMI', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_usbc: { label: 'USB-C', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_sync: { label: 'Adaptive Sync', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_dgpu: { label: 'Дискретная видеокарта', fmt: (v) => (v ? 'Да' : 'Нет') },
    ram_gb: { label: 'Оперативная память', fmt: (v) => `${v} ГБ` },
    ssd_gb: {
      label: 'Накопитель',
      fmt: (v) => (Number(v) >= 1000 ? `${Math.round((Number(v) / 1000) * 10) / 10} ТБ` : `${v} ГБ`),
    },
    storage_gb: { label: 'Встроенная память', fmt: (v) => `${v} ГБ` },
    os: { label: 'Операционная система' },
    ports: { label: 'Разъёмы и порты' },
    battery_wh: { label: 'Ёмкость батареи', fmt: (v) => `${v} Втч` },
    battery_mah: { label: 'Ёмкость аккумулятора', fmt: (v) => `${v} мАч` },
    battery_hours: { label: 'Автономность' },
    camera_main: { label: 'Основная камера' },
    camera_mp: { label: 'Основная камера', fmt: (v) => `${v} МП` },
    camera_front: { label: 'Фронтальная камера' },
    sensor_mp: { label: 'Матрица камеры' },
    focus: { label: 'Фокусировка' },
    sim: { label: 'SIM-карты' },
    wireless_tech: { label: 'Беспроводные интерфейсы' },
    has_5g: { label: 'Поддержка 5G', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_lte: { label: 'Поддержка LTE / 4G', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_nfc: { label: 'NFC', fmt: (v) => (v ? 'Да' : 'Нет') },
    smart_tv: { label: 'Smart TV', fmt: (v) => (v ? 'Да' : 'Нет') },
    audio_w: { label: 'Мощность звука', fmt: (v) => `${v} Вт` },
    connection: { label: 'Подключение' },
    wireless: { label: 'Беспроводное подключение', fmt: (v) => (v ? 'Да' : 'Нет') },
    switch_type: { label: 'Тип переключателей' },
    numpad: { label: 'Цифровой блок (NumPad)', fmt: (v) => (v ? 'Да' : 'Нет') },
    backlight: { label: 'Подсветка', fmt: (v) => (typeof v === 'string' ? v : v ? 'Да' : 'Нет') },
    dpi: { label: 'Разрешение сенсора', fmt: (v) => `${v} DPI` },
    sensor_type: { label: 'Тип сенсора' },
    is_gaming: { label: 'Игровая модель', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_mic: { label: 'Микрофон', fmt: (v) => (v ? 'Да' : 'Нет') },
    has_anc: { label: 'Шумоподавление (ANC)', fmt: (v) => (v ? 'Да' : 'Нет') },
    freq_range: { label: 'Частотный диапазон' },
    impedance_ohm: { label: 'Сопротивление', fmt: (v) => `${v} Ом` },
    mic_type: { label: 'Тип микрофона' },
    pattern: { label: 'Направленность' },
    fps: { label: 'Частота кадров', fmt: (v) => `${v} FPS` },
    color: { label: 'Цвет' },
    weight_kg: { label: 'Вес', fmt: (v) => `${v} кг` },
    weight_g: { label: 'Вес', fmt: (v) => `${v} г` },
    package_type: { label: 'Комплектация / поставка' },
  };

  const buildAllSpecsRows = (it) => {
    const rows = [];
    const seen = new Set();
    const pushRow = (label, val) => {
      if (val === undefined || val === null || val === '') return;
      const key = `${label}`;
      if (seen.has(key)) return;
      seen.add(key);
      rows.push({ label, value: String(val) });
    };

    pushRow('Категория', CAT_LABELS[it.category] || it.category);
    if (it.brand) pushRow('Бренд', it.brand);
    if (it.mpn && it.mpn !== it.id) pushRow('Артикул', it.mpn);

    const bm = it.benchmarks || {};
    const eff = it.efficiency || {};
    if (it.category === 'cpu') {
      const pm = Number(bm.passmark_score || eff.raw_score || 0);
      if (pm > 0) pushRow('PassMark CPU Mark', Math.round(pm).toLocaleString('ru-RU'));
    } else if (it.category === 'gpu') {
      const pm = Number(bm.passmark_score || eff.raw_score || 0);
      if (pm > 0) pushRow('PassMark G3D Mark', Math.round(pm).toLocaleString('ru-RU'));
    }

    const s = it.specs || {};
    for (const [k, rawVal] of Object.entries(s)) {
      if (rawVal === undefined || rawVal === null || rawVal === '') continue;
      if (k === 'igpu_score' && !s.has_igpu) continue;
      if (k === 'height_mm' && Number(rawVal) === 0 && Number(s.radiator_mm || 0) > 0) continue;
      const def = SPEC_DEFS[k];
      if (def) {
        const formatted = def.fmt ? def.fmt(rawVal, it.category, s) : String(rawVal);
        pushRow(def.label, formatted);
      } else {
        const valText =
          typeof rawVal === 'boolean'
            ? rawVal
              ? 'Да'
              : 'Нет'
            : Array.isArray(rawVal)
              ? rawVal.join(', ')
              : String(rawVal);
        pushRow(k.replaceAll('_', ' '), valText);
      }
    }

    if (it.category === 'ram') {
      const gb = Number(s.gb || 0);
      const sticks = Math.max(1, Number(s.sticks || 1));
      if (gb > 0) pushRow('Объём одного модуля', `${Math.round((gb / sticks) * 10) / 10} ГБ`);
      if (Number(s.cl || 0) > 0 && Number(s.mhz || 0) > 0) {
        const ns = ((2000 * Number(s.cl)) / Number(s.mhz)).toFixed(1);
        pushRow('Реальная латентность', `${ns} нс`);
      }
    }

    return rows;
  };

  const openPriceHistoryModal = async (itemId, ctx = null) => {
    const dlg = $('price-history-dialog');
    const body = $('ph-dialog-body');
    if (!dlg || !body) return;
    $('ph-dialog-title').textContent = 'Карточка товара';
    $('ph-dialog-sub').textContent = '';
    body.innerHTML = '<p class="field-hint">Загружаем характеристики и предложения…</p>';
    if (!dlg.open) dlg.showModal();

    window.KonfigV4?.recordRecentView?.(itemId);
    const city = B().getCity ? B().getCity() : 'kamensk';

    try {
      const res = await fetch(`/api/item/${encodeURIComponent(itemId)}?city=${encodeURIComponent(city)}`);
      const data = await res.json();
      B().updateDegradedBanner?.(res, data);
      if (!data.ok || !data.item) {
        body.innerHTML = '<p class="field-hint">Товар не найден.</p>';
        return;
      }
      const it = data.item;
      const offers = data.offers || it.offers || [];
      const hist = data.history || [];
      const ps = it.price_stats || {};
      const bt = data.buy_timing || null;
      const flags = data.red_flags || [];
      const alts = data.alternatives || [];
      const eff = it.efficiency || {};
      const isFav = window.KonfigV4?.isFavorite ? window.KonfigV4.isFavorite(it.id) : false;
      const inCompare = hub.compareIds.includes(it.id);
      const isPc = PC_CATS.has(it.category);
      const isCfg = CONFIGURATOR_CATS.has(it.category);
      const savedContact = localStorage.getItem(CONTACT_KEY) || '';
      const defTarget = Math.max(500, Math.round((it.price * 0.92) / 100) * 100);
      const itemLink = `${window.location.origin}/?item=${encodeURIComponent(it.id)}`;
      const bestOffer = offers[0] || null;

      $('ph-dialog-title').textContent = it.name;
      $('ph-dialog-sub').textContent = `${CAT_LABELS[it.category] || it.category}, ${it.brand}`;

      const scoreVal = Number.isFinite(Number(eff.score)) ? `${Math.round(Number(eff.score))} / 100` : `${Math.round(Number(it.overall_score || 0))} / 100`;
      const benefitVal = Number.isFinite(Number(eff.benefit)) ? `${Math.round(Number(eff.benefit))} / 100` : `${Math.round(Number(it.value_index || 0))} / 100`;

      const fallbackRows = !data.spec_sheet?.groups?.length ? buildAllSpecsRows(it) : [];
      const sheet = data.spec_sheet?.groups?.length
        ? data.spec_sheet
        : {
            highlights: fallbackRows.slice(3, 9),
            groups: fallbackRows.length ? [{ id: 'all', title: 'Параметры', rows: fallbackRows }] : [],
            total_count: fallbackRows.length,
            has_sparse_source: fallbackRows.length < 7,
          };

      hub.lastSpecsText = `${it.name}\n` + sheet.groups
        .map((g) => `\n${g.title}:\n` + g.rows.map((r) => `  ${r.label}: ${r.value}`).join('\n'))
        .join('\n');

      const highlightsHtml = sheet.highlights?.length
        ? `<div class="specs-highlights-grid">
             ${sheet.highlights
               .map(
                 (h) => `<div class="specs-hl-tile"><span>${esc(h.label)}</span><strong>${esc(h.value)}</strong></div>`
               )
               .join('')}
           </div>`
        : '';

      const sparseNoteHtml = sheet.has_sparse_source
        ? `<div class="specs-sparse-note">
             <span>Магазин не передал подробные характеристики этой модели в прайс-листе.</span>
             ${bestOffer ? `<a class="btn-secondary btn-sm" href="${esc(safeUrl(bestOffer.url))}" target="_blank" rel="noopener noreferrer">Характеристики в ${esc(bestOffer.store_name)} ↗</a>` : ''}
           </div>`
        : '';

      const descCleanText = it.description
        ? String(it.description).replace(/\s*[\u00b7\u2022\u2219\u22c5\u2027]\s*/g, ', ').trim()
        : '';
      const descClean = descCleanText && descCleanText.toLowerCase() !== String(it.name || '').trim().toLowerCase();
      const specsGroupsHtml = sheet.groups
        .map(
          (g) => `<div class="specs-group" data-spec-group="${esc(g.id)}">
            <div class="specs-group-title">${esc(g.title)}</div>
            <dl class="specs-full-grid">
              ${g.rows
                .map(
                  (r) => `<div class="specs-full-row" data-spec-text="${esc(`${r.label} ${r.value}`.toLowerCase())}">
                    <dt class="specs-full-key">${esc(r.label)}</dt>
                    <dd class="specs-full-val">${esc(r.value)}</dd>
                  </div>`
                )
                .join('')}
            </dl>
          </div>`
        )
        .join('');

      const specsTableHtml = `
        <div class="specs-full-section">
          <div class="specs-toolbar">
            <h3 class="modal-section-heading" style="margin:0">Все характеристики (${sheet.total_count})</h3>
            <div class="specs-toolbar-controls">
              ${sheet.total_count >= 8 ? `<input type="search" id="ph-specs-filter" class="specs-filter-input" placeholder="Фильтр характеристик…">` : ''}
              <button type="button" class="btn-secondary btn-sm" id="ph-copy-specs-btn">Копировать</button>
            </div>
          </div>
          ${highlightsHtml}
          ${specsGroupsHtml}
          ${sparseNoteHtml}
          ${descClean ? `<p class="specs-full-desc"><strong>Исходное описание магазина:</strong> ${esc(descCleanText)}</p>` : ''}
        </div>
      `;

      const heroImg = safeImgUrl(it.image_url);
      const thumbHtml = heroImg
        ? `<img class="profile-hero-img" src="${esc(heroImg)}" alt="${esc(it.name)}" referrerpolicy="no-referrer">`
        : '';

      const flagsHtml = flags.length
        ? `<div class="profile-flags-box">${flags
            .map((f) => `<div class="profile-flag-item ${f.level === 'warn' ? 'is-warn' : 'is-info'}">${f.level === 'warn' ? (IC().alert || '') : (IC().info || '')}<div>${esc(f.text)}</div></div>`)
            .join('')}</div>`
        : '';

      const timingCls = bt?.verdict === 'buy_now' ? 'is-ok' : bt?.verdict === 'wait_sniper' ? 'is-warn' : 'is-neutral';
      const timingHtml = bt
        ? `<div class="profile-timing-banner ${timingCls}">
            <div>
              <div class="profile-timing-badge">${esc(bt.badge)}</div>
              <div class="profile-timing-detail">${esc(bt.detail)}</div>
            </div>
            <div class="profile-timing-actions">
              <button type="button" class="btn-secondary btn-sm" data-open-map-item="${esc(it.id)}">На карте</button>
              <button type="button" class="btn-secondary btn-sm" data-add-to-garage-id="${esc(it.id)}" data-add-to-garage-name="${esc(it.name)}" data-add-to-garage-cat="${esc(it.category)}" data-add-to-garage-price="${it.price}">В Коллекцию</button>
              <button type="button" class="btn-secondary btn-sm" data-copy-item-link="${esc(itemLink)}">Ссылка</button>
            </div>
          </div>`
        : '';

      const extLinks = (B().extLinks ? B().extLinks(it.name) : [])
        .map((l) => `<a class="btn-secondary btn-sm" href="${esc(safeUrl(l.href))}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`)
        .join('');

      const altsHtml = alts.length
        ? `<h4 class="modal-section-heading">Похожие альтернативы (${alts.length})</h4>
           <div class="profile-alts-grid">
             ${alts
               .map((a) => {
                 const diffTxt = a.price_diff < 0 ? `−${fmtPrice(Math.abs(a.price_diff))}` : a.price_diff > 0 ? `+${fmtPrice(a.price_diff)}` : 'та же цена';
                 return `<div class="profile-alt-card">
                   <div class="profile-alt-name">${esc(a.name)}</div>
                   <div class="profile-alt-meta">${fmtPrice(a.price)} (${esc(diffTxt)})</div>
                   <div class="profile-alt-btns">
                     <button type="button" class="row-tool-btn" data-open-history="${esc(a.id)}">Открыть</button>
                     <button type="button" class="row-tool-btn" data-toggle-compare="${esc(a.id)}">Сравнить</button>
                   </div>
                 </div>`;
               })
               .join('')}
           </div>`
        : '';

      body.innerHTML = `
        <div class="profile-top-row">
          ${thumbHtml}
          <div class="profile-top-meta">
            <div class="ph-summary-kpis">
              <div class="ph-kpi"><span>Лучшая цена</span><strong>${fmtPrice(it.price)}</strong></div>
              <div class="ph-kpi"><span>Балл</span><strong>${esc(scoreVal)}</strong></div>
              <div class="ph-kpi is-benefit"><span>Выгода</span><strong>${esc(benefitVal)}</strong></div>
            </div>
            <div class="ph-quick-actions">
              ${bestOffer ? `<a class="btn-primary btn-sm" href="${esc(safeUrl(bestOffer.url))}" target="_blank" rel="noopener noreferrer">Купить в ${esc(bestOffer.store_name)} ↗</a>` : ''}
              ${isCfg ? `<button type="button" class="btn-secondary btn-sm" data-add-to-configurator="${esc(it.id)}" data-cfg-slot-cat="${esc(it.category)}">В Конфигуратор</button>` : ''}
              ${isPc && !ctx?.builderCat ? `<button type="button" class="btn-secondary btn-sm" data-pin-to-builder="${esc(it.id)}" data-pin-cat="${esc(it.category)}" data-pin-price="${Number(it.price || 0)}">В Подбор ПК</button>` : ''}
              <button type="button" class="btn-secondary btn-sm ${inCompare ? 'is-pinned' : ''}" data-toggle-compare="${esc(it.id)}">${inCompare ? 'В сравнении' : 'Сравнить'}</button>
              <button type="button" class="btn-secondary btn-sm" data-toggle-fav="${esc(it.id)}">${isFav ? 'В избранном' : 'Избранное'}</button>
            </div>
          </div>
        </div>

        ${specsTableHtml}

        ${flagsHtml}

        <h3 class="modal-section-heading">Где купить (${offers.length})</h3>
        <div class="ph-offers-list">
          ${offers
            .map((o) => {
              const delivBadge = o.pickup_free
                ? 'Самовывоз 0 ₽'
                : `Доставка ~${fmtPrice(o.delivery_cost || 0)}`;
              const isSelectedForBuild = ctx?.builderCat && ctx?.selectedStoreId === o.store_id;
              const selectBuildBtn = ctx?.builderCat
                ? `<button type="button" class="${isSelectedForBuild ? 'btn-secondary' : 'row-tool-btn'} btn-sm" data-pick-builder-offer-cat="${esc(ctx.builderCat)}" data-pick-builder-offer-store="${esc(o.store_id)}" ${isSelectedForBuild ? 'disabled' : ''}>${isSelectedForBuild ? 'В сборке' : 'Выбрать'}</button>`
                : '';
              return `<div class="cart-item-row ${isSelectedForBuild ? 'is-active-offer' : ''}">
                <div class="cart-item-info">
                  <div class="cart-item-cat">${esc(o.store_name)}, ${esc(delivBadge)}${o.days_label ? `, ${esc(o.days_label)}` : ''}</div>
                  <div class="cart-item-name">${esc(o.raw_title || it.name)}</div>
                </div>
                <div class="cart-item-right">
                  <span class="cart-item-price">${fmtPrice(o.price)}</span>
                  ${selectBuildBtn}
                  <a class="buy-link-btn btn-sm" href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener noreferrer">Купить ↗</a>
                </div>
              </div>`;
            })
            .join('')}
        </div>

        <details class="ph-more-details">
          <summary>История цен, снайпер, карта и аналоги</summary>
          <div class="ph-more-body">
            ${timingHtml}
            <div class="ph-kpi-grid">
              <div class="ph-kpi"><span>Минимум (90 дн.)</span><strong>${fmtPrice(ps.min_90d || it.price)}</strong></div>
              <div class="ph-kpi"><span>Медиана (90 дн.)</span><strong>${fmtPrice(ps.median_90d || it.price)}</strong></div>
              <div class="ph-kpi"><span>Максимум (90 дн.)</span><strong>${fmtPrice(ps.max_90d || it.price)}</strong></div>
            </div>
            <div class="ph-chart-card">
              ${data.history_available === false ? '<p class="field-hint">История цен временно недоступна в режиме резервного снимка.</p>' : buildPriceChartSvg(hist)}
            </div>
            <div class="ph-sniper-box">
              <div class="ph-sniper-head">
                <strong class="ph-sniper-title">${IC().target || ''}<span>Снайпер цены</span></strong>
                <div class="ph-quick-pcts">
                  <button type="button" class="chip-btn" data-ph-pct="0.95">−5%</button>
                  <button type="button" class="chip-btn" data-ph-pct="0.90">−10%</button>
                  <button type="button" class="chip-btn" data-ph-pct="0.85">−15%</button>
                </div>
              </div>
              <div class="ph-sniper-row">
                <input type="number" id="ph-target-input" class="search-input" value="${defTarget}" min="100" step="100" data-base-price="${it.price}">
                <input type="text" id="ph-contact-input" class="search-input ${hub.telegramBotConfigured ? '' : 'is-hidden'}" value="${esc(savedContact)}" placeholder="Числовой Telegram Chat ID (опционально)">
                <button type="button" class="btn-primary btn-sm" id="ph-create-alert-btn" data-alert-item-id="${esc(it.id)}">Следить</button>
              </div>
            </div>
            ${altsHtml}
            <div class="ph-ext-row">${extLinks}</div>
          </div>
        </details>
      `;
    } catch {
      body.innerHTML = '<p class="field-hint">Не удалось загрузить карточку товара.</p>';
    }
  };

  // ---------- 6. Price Sniper View (/api/alerts) ----------

  const createAlertCall = async (itemId, targetPrice, contact) => {
    const cleanContact = String(contact || '').trim();
    if (cleanContact.startsWith('@')) {
      toast('Укажите числовой Telegram Chat ID — @username не поддерживается');
      return false;
    }
    if (cleanContact && !/^-?\d{5,15}$/.test(cleanContact)) {
      toast('Telegram Chat ID должен состоять из цифр (или оставьте поле пустым)');
      return false;
    }
    if (cleanContact && (hub.telegramBotConfigured === false || (hub.telegramBotConfigured === undefined && !B().getMeta?.()?.telegram_bot_configured))) {
      toast('Telegram-бот не настроен на сервере; оставьте поле пустым для веб-отслеживания');
      return false;
    }
    if (cleanContact) {
      try {
        localStorage.setItem(CONTACT_KEY, cleanContact);
      } catch {
        // ignore
      }
    }
    const okSess = B().ensureUserSession ? await B().ensureUserSession() : true;
    if (!okSess) {
      toast('Не удалось открыть защищённую пользовательскую сессию');
      return false;
    }
    const res = await fetch('/api/alerts', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item_id: itemId, target_price: Number(targetPrice), contact: cleanContact }),
    });
    const data = await res.json();
    if (!data.ok) {
      toast(data.error || 'Не удалось создать отслеживание');
      return false;
    }
    try {
      localStorage.setItem(HAS_ALERTS_KEY, '1');
    } catch {
      // ignore
    }
    toast(data.alert?.status === 'triggered' ? 'Цена уже ниже цели — снайпер сработал' : 'Снайпер цены активирован');
    fetchAlerts();
    return true;
  };

  const fetchAlerts = async () => {
    try {
      let res = await fetch('/api/alerts', { credentials: 'same-origin' });
      let data = await res.json();
      if (res.ok && data?.ok && data.authenticated === false && !data.degraded_mode && getOwnerKey() && B().ensureUserSession) {
        await B().ensureUserSession();
        res = await fetch('/api/alerts', { credentials: 'same-origin' });
        data = await res.json();
      }
      if (!res.ok || !data?.ok) return;
      hub.alerts = data.alerts || [];
      if (!data.degraded_mode && res.headers?.get?.('X-Data-Origin') !== 'snapshot') {
        try {
          if (hub.alerts.length > 0) localStorage.setItem(HAS_ALERTS_KEY, '1');
          else if (data.authenticated) localStorage.removeItem(HAS_ALERTS_KEY);
        } catch {
          // ignore
        }
      }
      const badge = $('nav-sniper-count');
      if (badge) {
        badge.textContent = String(hub.alerts.length);
        badge.classList.toggle('is-hidden', hub.alerts.length === 0);
      }

      const botReady = Boolean(data.telegram_bot_configured ?? (data.telegram_configured && data.bot_username));
      hub.telegramBotConfigured = botReady;
      $('sniper-tg-field')?.classList.toggle('is-hidden', !botReady);
      $('ph-contact-input')?.classList.toggle('is-hidden', !botReady);

      const stEl = $('sniper-tg-status');
      if (stEl) {
        stEl.textContent = botReady
          ? `Telegram-бот активен (@${data.bot_username}), проверка раз в сутки (04:00 UTC)`
          : 'Веб-отслеживание в Cloudflare D1, проверка раз в сутки (04:00 UTC)';
      }

      const listEl = $('sniper-alerts-list');
      if (!listEl) return;
      if (!hub.alerts.length) {
        listEl.innerHTML = '<div class="empty-state"><h2 class="empty-title">Пока нет отслеживаемых товаров</h2><p class="empty-desc">Найдите любой товар выше или нажмите «График» на карточке товара в Каталоге, чтобы задать целевую цену.</p></div>';
        return;
      }

      listEl.innerHTML = hub.alerts
        .map((a) => {
          const live = a.live_price || a.last_seen_price || a.initial_price;
          const diff = live - a.target_price;
          const triggered = a.status === 'triggered' || live <= a.target_price;
          const pctClose = triggered ? 100 : Math.max(8, Math.min(96, Math.round((a.target_price / Math.max(1, live)) * 100)));
          return `<div class="sniper-alert-card ${triggered ? 'is-triggered' : ''}">
            <div class="sniper-alert-main">
              <div class="cat-card-tags">
                <span class="status-tag ${triggered ? 'is-ok' : 'is-warn'}">${triggered ? 'Цель достигнута' : `Осталось −${fmtPrice(diff)}`}</span>
                <span class="part-cat-tag">${esc(CAT_LABELS[a.category] || a.category)}</span>
                ${a.contact ? `<span class="spec-pill">TG: ${esc(a.contact)}</span>` : '<span class="spec-pill">Веб-отслеживание</span>'}
              </div>
              <div class="sniper-alert-name">${esc(a.item_name)}</div>
              <div class="sniper-progress-track"><div class="sniper-progress-fill ${triggered ? 'is-ok' : ''}" style="width:${pctClose}%"></div></div>
              <div class="sniper-alert-prices">
                <span>Сейчас: <strong>${fmtPrice(live)}</strong> (${esc(a.live_store || 'РФ')})</span>
                <span>Цель: <strong>≤ ${fmtPrice(a.target_price)}</strong></span>
              </div>
            </div>
            <div class="sniper-alert-actions">
              ${a.live_url && safeUrl(a.live_url) !== '#' ? `<a class="buy-link-btn btn-sm" href="${esc(safeUrl(a.live_url))}" target="_blank" rel="noopener noreferrer">Купить ↗</a>` : ''}
              <button type="button" class="row-tool-btn" data-open-history="${esc(a.item_id)}">График</button>
              <button type="button" class="row-tool-btn" data-delete-alert="${esc(a.id)}">Удалить</button>
            </div>
          </div>`;
        })
        .join('');
    } catch {
      // ignore
    }
  };

  // ---------- Event Wiring ----------

  const bindHubEvents = () => {
    // Top-level tabs
    document.querySelectorAll('.platform-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    $('jump-laptops-btn')?.addEventListener('click', () => {
      hub.cat = 'laptop';
      switchView('catalog');
    });

    // Global Search input, mobile focus state, clear button, & '/' shortcut (K10)
    const gsInput = $('global-search-input');
    const gsClear = $('global-search-clear');
    const gsWrap = gsInput?.closest('.spotlight-wrap');
    const topbarEl = document.querySelector('.stage-topbar');
    const syncSearchClear = () => {
      const hasVal = Boolean(gsInput && gsInput.value.trim().length > 0);
      gsWrap?.classList.toggle('has-value', hasVal);
      gsClear?.classList.toggle('is-hidden', !hasVal);
    };
    if (gsInput) {
      syncSearchClear();
      gsInput.addEventListener('focus', () => {
        topbarEl?.classList.add('is-search-active');
        syncSearchClear();
      });
      gsInput.addEventListener('blur', () => {
        setTimeout(() => {
          if (!gsWrap?.contains(document.activeElement)) {
            const dd = $('global-search-dropdown');
            if (!dd || dd.classList.contains('is-hidden')) {
              topbarEl?.classList.remove('is-search-active');
            }
          }
        }, 160);
      });
      gsInput.addEventListener('input', (e) => {
        clearTimeout(hub.globalSearchTimer);
        const val = e.target.value;
        syncSearchClear();
        hub.globalSearchTimer = setTimeout(() => runGlobalSearch(val), 130);
      });
      gsInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          closeSearchDropdown();
          hub.q = gsInput.value.trim();
          hub.cat = 'all';
          hub.sort = 'relevance';
          if ($('cat-search-input')) $('cat-search-input').value = hub.q;
          if ($('cat-sort-select')) $('cat-sort-select').value = 'value_desc';
          switchView('catalog');
        } else if (e.key === 'Escape') {
          closeSearchDropdown();
          gsInput.blur();
        }
      });
    }
    if (gsClear && gsInput) {
      gsClear.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        gsInput.value = '';
        syncSearchClear();
        $('global-search-dropdown')?.classList.add('is-hidden');
        gsInput.focus();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        gsInput?.focus();
      }
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.global-search-wrap')) closeSearchDropdown();
      if (!e.target.closest('.sniper-picker-wrap')) $('sniper-suggest-list')?.classList.add('is-hidden');
    });

    $('global-search-dropdown')?.addEventListener('click', (e) => {
      if (e.target.closest('#gs-open-all-btn')) {
        closeSearchDropdown();
        hub.q = gsInput.value.trim();
        hub.cat = 'all';
        if ($('cat-search-input')) $('cat-search-input').value = hub.q;
        switchView('catalog');
        return;
      }
      const row = e.target.closest('[data-gs-item-id]');
      if (row) {
        closeSearchDropdown();
        openPriceHistoryModal(row.dataset.gsItemId);
      }
    });

    // Brand lockups navigate cleanly to Home view inside SPA
    document.querySelectorAll('.brand-lockup, .mobile-brand-mini').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        switchView('home');
      });
    });

    // Global delegated clicks for Home cards, History, Compare, Pin-to-Builder, Remove-Compare, Delete-Alert
    document.addEventListener('click', async (e) => {
      const homeCatLink = e.target.closest('[data-home-cat]');
      if (homeCatLink && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        openCatalogCategory(homeCatLink.dataset.homeCat);
        return;
      }

      const cmpBtn = e.target.closest('[data-toggle-compare]');
      if (cmpBtn) {
        e.stopPropagation();
        toggleCompareId(cmpBtn.dataset.toggleCompare);
        return;
      }

      const rmCmp = e.target.closest('[data-remove-compare]');
      if (rmCmp) {
        e.stopPropagation();
        hub.compareIds = hub.compareIds.filter((id) => id !== rmCmp.dataset.removeCompare);
        saveCompareIds();
        updateCompareButtonsUI();
        if (hub.view === 'compare') fetchAndRenderCompare();
        return;
      }

      const openViewBtn = e.target.closest('[data-open-view]');
      if (openViewBtn) {
        e.stopPropagation();
        switchView(openViewBtn.dataset.openView);
        return;
      }

      const addCfgBtn = e.target.closest('[data-add-to-configurator]');
      if (addCfgBtn && window.KonfigConfigurator?.setPart) {
        e.stopPropagation();
        if ($('price-history-dialog')?.open) $('price-history-dialog').close();
        if ($('cfg-picker-dialog')?.open) $('cfg-picker-dialog').close();
        switchView('configurator');
        await window.KonfigConfigurator.setPart(addCfgBtn.dataset.cfgSlotCat, addCfgBtn.dataset.addToConfigurator);
        return;
      }

      const pinBld = e.target.closest('[data-pin-to-builder]');
      if (pinBld && B().pinPartInBuilder) {
        e.stopPropagation();
        if ($('price-history-dialog')?.open) $('price-history-dialog').close();
        switchView('builder');
        await B().pinPartInBuilder(pinBld.dataset.pinCat, pinBld.dataset.pinToBuilder, Number(pinBld.dataset.pinPrice || 0));
        return;
      }

      if (e.target.closest('[data-toggle-fav],[data-open-map-item],a[href]')) return;

      const histBtn = e.target.closest('[data-open-history]');
      if (histBtn) {
        openPriceHistoryModal(histBtn.dataset.openHistory);
        return;
      }

      const presetCmp = e.target.closest('[data-preset-compare]');
      if (presetCmp) {
        hub.compareIds = presetCmp.dataset.presetCompare.split(',').filter(Boolean);
        saveCompareIds();
        fetchAndRenderCompare();
        return;
      }

      const jumpCat = e.target.closest('[data-jump-catalog]');
      if (jumpCat) {
        hub.cat = jumpCat.dataset.jumpCatalog;
        switchView('catalog');
        return;
      }

      const delAlert = e.target.closest('[data-delete-alert]');
      if (delAlert) {
        const res = await fetch(`/api/alerts/${encodeURIComponent(delAlert.dataset.deleteAlert)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        });
        if (res.ok) {
          toast('Отслеживание удалено');
          fetchAlerts();
        }
      }
    });

    // Catalog events (2-level hierarchical Category Tree)
    const resetSubFacets = () => {
      hub.brand = 'all';
      hub.panel = 'all';
      hub.resTier = 'all';
      hub.minHz = 0;
      hub.diag = 'all';
      hub.hasUsbc = false;
      hub.hasDp = false;
      hub.hasDgpu = false;
      hub.has5g = false;
      hub.smartTv = false;
      hub.hasAnc = false;
      hub.osPref = 'all';
      hub.minRam = 0;
      hub.minSsd = 0;
      hub.minVram = 0;
      hub.socket = 'all';
      hub.ramType = 'all';
      hub.wireless = 'any';
    };

    $('catalog-cat-groups')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat-group]');
      if (!btn) return;
      hub.group = btn.dataset.catGroup;
      hub.cat = 'all';
      resetSubFacets();
      fetchCatalog(false);
    });

    $('catalog-cat-chips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat-tab]');
      if (!btn) return;
      hub.cat = btn.dataset.catTab;
      resetSubFacets();
      fetchCatalog(false);
      try {
        const u = new URL(window.location.href);
        if (hub.view === 'catalog' && hub.cat && hub.cat !== 'all') u.searchParams.set('cat', hub.cat);
        else u.searchParams.delete('cat');
        window.history.replaceState(null, '', u.toString());
      } catch {
        // ignore
      }
    });

    $('cat-search-input')?.addEventListener('input', (e) => {
      clearTimeout(hub.catSearchTimer);
      hub.q = e.target.value;
      hub.catSearchTimer = setTimeout(() => fetchCatalog(false), 160);
    });

    $('cat-min-price')?.addEventListener('change', (e) => {
      hub.minPrice = e.target.value;
      fetchCatalog(false);
    });
    $('cat-max-price')?.addEventListener('change', (e) => {
      hub.maxPrice = e.target.value;
      fetchCatalog(false);
    });
    $('cat-only-deals')?.addEventListener('change', (e) => {
      hub.onlyDeals = e.target.checked;
      fetchCatalog(false);
    });
    $('cat-sort-select')?.addEventListener('change', (e) => {
      hub.sort = e.target.value;
      fetchCatalog(false);
    });
    $('cat-load-more-btn')?.addEventListener('click', () => {
      hub.offset += hub.limit;
      fetchCatalog(true);
    });

    const resetAllCatalog = () => {
      hub.q = '';
      hub.group = 'all';
      hub.cat = 'all';
      hub.minPrice = '';
      hub.maxPrice = '';
      hub.onlyDeals = false;
      resetSubFacets();
      if ($('cat-search-input')) $('cat-search-input').value = '';
      if ($('cat-min-price')) $('cat-min-price').value = '';
      if ($('cat-max-price')) $('cat-max-price').value = '';
      if ($('cat-only-deals')) $('cat-only-deals').checked = false;
      fetchCatalog(false);
      toast('Фильтры каталога сброшены');
    };

    $('open-catalog-facets-btn')?.addEventListener('click', () => $('catalog-facets-dialog')?.showModal());
    $('cat-reset-filters-btn')?.addEventListener('click', resetAllCatalog);
    $('cat-drawer-reset-btn')?.addEventListener('click', resetAllCatalog);

    $('cat-brand-chips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-f-brand]');
      if (!btn) return;
      hub.brand = btn.dataset.fBrand;
      fetchCatalog(false);
    });

    $('cat-dynamic-facets')?.addEventListener('click', (e) => {
      const t = e.target.closest('[data-f-diag],[data-f-panel],[data-f-hz],[data-f-ram],[data-f-ssd],[data-f-vram],[data-f-socket],[data-f-ramtype],[data-f-wireless],[data-f-os]');
      if (!t) return;
      if (t.dataset.fDiag !== undefined) hub.diag = t.dataset.fDiag;
      if (t.dataset.fPanel !== undefined) hub.panel = t.dataset.fPanel;
      if (t.dataset.fHz !== undefined) hub.minHz = Number(t.dataset.fHz);
      if (t.dataset.fRam !== undefined) hub.minRam = Number(t.dataset.fRam);
      if (t.dataset.fSsd !== undefined) hub.minSsd = Number(t.dataset.fSsd);
      if (t.dataset.fVram !== undefined) hub.minVram = Number(t.dataset.fVram);
      if (t.dataset.fSocket !== undefined) hub.socket = t.dataset.fSocket;
      if (t.dataset.fRamtype !== undefined) hub.ramType = t.dataset.fRamtype;
      if (t.dataset.fWireless !== undefined) hub.wireless = t.dataset.fWireless;
      if (t.dataset.fOs !== undefined) hub.osPref = t.dataset.fOs;
      fetchCatalog(false);
    });

    $('cat-dynamic-facets')?.addEventListener('change', (e) => {
      if (e.target.id === 'f-res-select') hub.resTier = e.target.value;
      if (e.target.id === 'f-dp') hub.hasDp = e.target.checked;
      if (e.target.id === 'f-usbc') hub.hasUsbc = e.target.checked;
      if (e.target.id === 'f-dgpu') hub.hasDgpu = e.target.checked;
      if (e.target.id === 'f-5g') hub.has5g = e.target.checked;
      if (e.target.id === 'f-smarttv') hub.smartTv = e.target.checked;
      if (e.target.id === 'f-anc') hub.hasAnc = e.target.checked;
      fetchCatalog(false);
    });

    // Deals events
    document.querySelectorAll('[data-deal-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        hub.dealType = btn.dataset.dealType;
        document.querySelectorAll('[data-deal-type]').forEach((b) => b.classList.toggle('is-active', b.dataset.dealType === hub.dealType));
        fetchDeals();
      });
    });
    $('deals-cat-chips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-deal-cat]');
      if (!btn) return;
      hub.dealCat = btn.dataset.dealCat;
      fetchDeals();
    });
    $('deals-min-disc')?.addEventListener('change', (e) => {
      hub.dealMinDisc = Number(e.target.value) || 0;
      fetchDeals();
    });

    // Compare view & tray controls
    $('compare-only-diff-toggle')?.addEventListener('change', (e) => {
      hub.onlyDiff = e.target.checked;
      if (lastCompareData) renderCompareTable(lastCompareData);
    });
    const clearCompare = () => {
      hub.compareIds = [];
      saveCompareIds();
      updateCompareButtonsUI();
      if (hub.view === 'compare') fetchAndRenderCompare();
    };
    $('compare-clear-btn')?.addEventListener('click', clearCompare);
    $('compare-tray-clear-btn')?.addEventListener('click', clearCompare);
    $('compare-tray-go-btn')?.addEventListener('click', () => switchView('compare'));

    // Price History / Full Product Profile modal inline actions
    $('price-history-dialog')?.addEventListener('input', (e) => {
      if (e.target.id !== 'ph-specs-filter') return;
      const q = e.target.value.trim().toLowerCase();
      const wrap = $('price-history-dialog');
      wrap.querySelectorAll('.specs-group').forEach((grp) => {
        let visible = 0;
        grp.querySelectorAll('.specs-full-row').forEach((row) => {
          const ok = !q || (row.dataset.specText || '').includes(q);
          row.classList.toggle('is-hidden', !ok);
          if (ok) visible++;
        });
        grp.classList.toggle('is-hidden', visible === 0);
      });
    });

    $('price-history-dialog')?.addEventListener('click', async (e) => {
      if (e.target.closest('#ph-copy-specs-btn')) {
        try {
          await navigator.clipboard.writeText(hub.lastSpecsText || '');
          toast('Характеристики скопированы');
        } catch {
          toast('Не удалось скопировать');
        }
        return;
      }
      const pickOfferBtn = e.target.closest('[data-pick-builder-offer-cat]');
      if (pickOfferBtn && B().selectBuilderOffer) {
        const cat = pickOfferBtn.dataset.pickBuilderOfferCat;
        const sid = pickOfferBtn.dataset.pickBuilderOfferStore;
        B().selectBuilderOffer(cat, sid);
        $('price-history-dialog')?.querySelectorAll('[data-pick-builder-offer-cat]').forEach((b) => {
          const sel = b.dataset.pickBuilderOfferStore === sid;
          b.disabled = sel;
          b.textContent = sel ? 'В сборке' : 'Выбрать';
          b.className = `${sel ? 'btn-secondary' : 'row-tool-btn'} btn-sm`;
          b.closest('.cart-item-row')?.classList.toggle('is-active-offer', sel);
        });
        return;
      }
      const pctBtn = e.target.closest('[data-ph-pct]');
      if (pctBtn) {
        const inp = $('ph-target-input');
        const base = Number(inp?.dataset.basePrice || 0);
        if (inp && base > 0) inp.value = String(Math.max(100, Math.round((base * Number(pctBtn.dataset.phPct)) / 100) * 100));
        return;
      }
      const createBtn = e.target.closest('#ph-create-alert-btn');
      if (createBtn) {
        const itemId = createBtn.dataset.alertItemId;
        const tp = Number($('ph-target-input')?.value || 0);
        const ct = ($('ph-contact-input')?.value || '').trim();
        await createAlertCall(itemId, tp, ct);
        return;
      }
      const copyBtn = e.target.closest('[data-copy-item-link]');
      if (copyBtn) {
        try {
          await navigator.clipboard.writeText(copyBtn.dataset.copyItemLink);
          toast('Прямая ссылка на товар скопирована');
        } catch {
          toast(copyBtn.dataset.copyItemLink);
        }
      }
    });

    // Interactive price history chart crosshair & readout
    const phDlg = $('price-history-dialog');
    if (phDlg) {
      phDlg.addEventListener('pointermove', (e) => {
        const col = e.target.closest('.chart-hit-col');
        if (!col) return;
        const card = col.closest('.ph-chart-card');
        if (!card) return;
        const line = card.querySelector('#ph-chart-crosshair');
        if (line) {
          line.setAttribute('x1', col.dataset.ptX || '0');
          line.setAttribute('x2', col.dataset.ptX || '0');
          line.classList.add('is-active');
        }
        const idx = col.dataset.ptIdx;
        card.querySelectorAll('.chart-dot').forEach((d) => {
          const active = d.dataset.dotIdx === idx;
          d.classList.toggle('is-active', active);
          d.setAttribute('r', active ? '5.5' : '3.5');
        });
        const ro = card.querySelector('#ph-chart-readout');
        if (ro) {
          const dt = ro.querySelector('.ph-ro-date');
          const st = ro.querySelector('.ph-ro-store');
          const pr = ro.querySelector('.ph-ro-price');
          if (dt) dt.textContent = col.dataset.ptDate || '';
          if (st) st.textContent = col.dataset.ptStore || '—';
          if (pr) pr.textContent = col.dataset.ptPrice || '';
        }
      });

      phDlg.addEventListener('pointerout', (e) => {
        const svg = e.target.closest('.price-chart-svg');
        if (!svg || svg.contains(e.relatedTarget)) return;
        const card = svg.closest('.ph-chart-card');
        if (!card) return;
        card.querySelector('#ph-chart-crosshair')?.classList.remove('is-active');
        const dots = [...card.querySelectorAll('.chart-dot')];
        dots.forEach((d, i) => {
          const isLast = i === dots.length - 1;
          d.classList.toggle('is-active', isLast);
          d.setAttribute('r', isLast ? '4.5' : '3.5');
        });
        const ro = card.querySelector('#ph-chart-readout');
        if (ro) {
          const dt = ro.querySelector('.ph-ro-date');
          const st = ro.querySelector('.ph-ro-store');
          const pr = ro.querySelector('.ph-ro-price');
          if (dt) dt.textContent = ro.dataset.defDate || '';
          if (st) st.textContent = ro.dataset.defStore || '—';
          if (pr) pr.textContent = ro.dataset.defPrice || '';
        }
      });
    }

    // Sniper view quick-add picker
    $('sniper-item-search')?.addEventListener('input', (e) => {
      clearTimeout(hub.sniperSearchTimer);
      const q = e.target.value.trim();
      const box = $('sniper-suggest-list');
      if (q.length < 2) {
        box?.classList.add('is-hidden');
        return;
      }
      hub.sniperSearchTimer = setTimeout(async () => {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=6`);
        const d = await res.json();
        if (!d.ok || !box) return;
        const items = d.items || [];
        box.innerHTML = items.length
          ? items
              .map(
                (it) => `<button type="button" class="sniper-sug-row" data-pick-sniper-id="${esc(it.id)}" data-pick-sniper-name="${esc(it.name)}" data-pick-sniper-price="${it.price}">
                  <span>${esc(it.name)}</span>
                  <strong>${fmtPrice(it.price)}</strong>
                </button>`
              )
              .join('')
          : '<div class="gs-empty">Модель не найдена</div>';
        box.classList.remove('is-hidden');
      }, 150);
    });

    $('sniper-suggest-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-sniper-id]');
      if (!btn) return;
      $('sniper-selected-item-id').value = btn.dataset.pickSniperId;
      $('sniper-item-search').value = btn.dataset.pickSniperName;
      const baseP = Number(btn.dataset.pickSniperPrice || 0);
      if (baseP > 0) $('sniper-target-price').value = String(Math.max(100, Math.round((baseP * 0.92) / 100) * 100));
      $('sniper-suggest-list').classList.add('is-hidden');
    });

    $('sniper-submit-btn')?.addEventListener('click', async () => {
      const iid = $('sniper-selected-item-id').value;
      const tp = Number($('sniper-target-price').value || 0);
      const ct = ($('sniper-contact').value || '').trim();
      if (!iid) {
        toast('Выберите товар из выпадающего списка');
        return;
      }
      if (await createAlertCall(iid, tp, ct)) {
        $('sniper-selected-item-id').value = '';
        $('sniper-item-search').value = '';
        $('sniper-target-price').value = '';
      }
    });

    // React to city changes or live sync from app.js
    window.addEventListener('konfig:city-changed', () => {
      if (hub.view === 'catalog') fetchCatalog(false);
      else if (hub.view === 'compare') fetchAndRenderCompare();
    });
    window.addEventListener('konfig:catalog-updated', () => {
      if (hub.view === 'heatmap') window.KonfigHeatmap?.load?.(true);
      else if (hub.view === 'catalog') fetchCatalog(false);
      else if (hub.view === 'deals') fetchDeals();
      if (hub.view === 'sniper' || hub.alerts.length > 0) fetchAlerts();
    });
  };

  const initHub = () => {
    hub.compareIds = loadCompareIds();
    saveCompareIds();
    const savedContact = localStorage.getItem(CONTACT_KEY) || '';
    if ($('sniper-contact') && savedContact) $('sniper-contact').value = savedContact;

    bindHubEvents();

    // Respect ?view=, ?cat=, ?q= and ?item= on initial page load
    const qp = new URLSearchParams(window.location.search);
    const v = qp.get('view');
    const q = qp.get('q');
    const catParam = qp.get('cat');
    const itemDeepLink = qp.get('item');
    if (q) {
      hub.q = q;
      if ($('global-search-input')) $('global-search-input').value = q;
      if ($('cat-search-input')) $('cat-search-input').value = q;
    }
    if (catParam && CAT_LABELS[catParam]) {
      hub.cat = catParam;
      const grp = CAT_GROUPS.find((g) => Array.isArray(g.cats) && g.cats.includes(catParam));
      hub.group = grp ? grp.id : 'all';
    }
    const hasBuilderParams = ['b', 'p', 'r', 'm', 'sf', 'cb', 'gb', 's', 'mon', 'incd', 'vram', 'ramg', 'ssd'].some((k) => qp.has(k));
    if (v && ['home', 'builder', 'configurator', 'heatmap', 'catalog', 'deals', 'audit', 'compare', 'sniper', 'garage', 'collection', 'admin'].includes(v)) {
      switchView(v, { skipUrl: true });
    } else if (catParam) {
      switchView('catalog', { skipUrl: true });
    } else if (hasBuilderParams && !q && !itemDeepLink) {
      switchView('builder', { skipUrl: true });
    } else {
      switchView('home', { skipUrl: true });
    }
    if (v !== 'sniper') {
      try {
        if (localStorage.getItem(HAS_ALERTS_KEY) === '1') fetchAlerts();
      } catch {
        // ignore
      }
    }
    if (itemDeepLink) {
      setTimeout(() => openPriceHistoryModal(itemDeepLink), 180);
    }
  };

  window.KonfigHub = {
    CAT_LABELS,
    switchView,
    openCatalogCategory,
    renderHomeStats,
    openProductProfile: openPriceHistoryModal,
    renderCatalogCard,
    formatItemSpecs,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initHub);
  else initHub();
})();
