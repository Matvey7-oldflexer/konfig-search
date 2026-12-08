(() => {
  'use strict';

  const COMPARE_KEY = 'konfig_compare_ids_v1';
  const CONTACT_KEY = 'konfig_sniper_contact_v1';

  const CAT_LABELS = {
    all: 'Все товары',
    smartphone: 'Смартфоны',
    tv: 'Телевизоры',
    tablet: 'Планшеты',
    laptop: 'Ноутбуки',
    monitor: 'Мониторы',
    gpu: 'Видеокарты',
    cpu: 'Процессоры',
    mobo: 'Мат. платы',
    ram: 'ОЗУ',
    ssd: 'SSD',
    hdd: 'Жёсткие диски',
    psu: 'Блоки питания',
    cooler: 'Охлаждение',
    case: 'Корпуса',
    keyboard: 'Клавиатуры',
    mouse: 'Мыши',
    headset: 'Наушники',
    webcam: 'Веб-камеры',
    microphone: 'Микрофоны',
  };

  const CAT_GROUPS = [
    { id: 'all', label: 'Все разделы', cats: null },
    { id: 'pc_parts', label: 'Комплектующие ПК', cats: ['gpu', 'cpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case'] },
    { id: 'computers', label: 'Ноутбуки и мониторы', cats: ['laptop', 'monitor'] },
    { id: 'mobile_tv', label: 'Смартфоны, ТВ и планшеты', cats: ['smartphone', 'tv', 'tablet'] },
    { id: 'peripherals', label: 'Периферия и звук', cats: ['headset', 'keyboard', 'mouse', 'webcam', 'microphone'] },
  ];

  const CAT_ORDER = [
    'all', 'gpu', 'cpu', 'monitor', 'laptop', 'smartphone', 'tv', 'tablet',
    'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case',
    'headset', 'keyboard', 'mouse', 'webcam', 'microphone',
  ];
  const PC_CATS = new Set(['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case']);

  const $ = (id) => document.getElementById(id);
  const B = () => window.KonfigBridge || {};
  const esc = (s) => (B().esc ? B().esc(s) : String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'));
  const fmtPrice = (v) => `${Math.round(Number(v || 0)).toLocaleString('ru-RU')} ₽`;
  const toast = (m) => (B().showToast ? B().showToast(m) : null);

  const hub = {
    view: 'builder',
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
    // Timers
    globalSearchTimer: null,
    catSearchTimer: null,
    sniperSearchTimer: null,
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
    if (badge) badge.textContent = String(hub.compareIds.length);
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
        btn.textContent = active ? 'В сравнении ✓' : 'Сравнить';
      }
    });
  };

  // ---------- Spec Pills Formatter (All 13 Categories) ----------

  const formatItemSpecs = (it) => {
    const s = it.specs || {};
    const cat = it.category;
    if (cat === 'monitor') {
      return [
        s.diagonal_in ? `${s.diagonal_in}"` : null,
        s.panel_type,
        s.res_tier || s.resolution,
        s.refresh_hz ? `${s.refresh_hz} Гц` : null,
        s.response_ms ? `${s.response_ms} мс` : null,
        s.has_usbc ? 'USB-C' : null,
        s.has_dp ? 'DP' : null,
        s.has_sync ? 'FreeSync/G-Sync' : null,
      ].filter(Boolean);
    }
    if (cat === 'laptop') {
      return [
        s.diagonal_in ? `${s.diagonal_in}" ${s.panel_type || ''}`.trim() : null,
        s.cpu_model,
        s.ram_gb ? `${s.ram_gb} ГБ ${s.ram_type || ''}`.trim() : null,
        s.ssd_gb ? (s.ssd_gb >= 1000 ? `${s.ssd_gb / 1000} ТБ SSD` : `${s.ssd_gb} ГБ SSD`) : null,
        s.has_dgpu ? s.gpu_model : null,
      ].filter(Boolean);
    }
    if (cat === 'keyboard') {
      return [s.switch_type, s.connection, s.backlight ? 'Подсветка' : null, s.numpad ? 'NumPad' : null].filter(Boolean);
    }
    if (cat === 'mouse') {
      return [s.connection, s.dpi ? `${s.dpi} DPI` : null, s.sensor, s.is_gaming ? 'Игровая' : null].filter(Boolean);
    }
    if (cat === 'headset') {
      return [s.form_factor, s.connection, s.has_mic ? 'С микрофоном' : null, s.has_anc ? 'ANC' : null, s.impedance_ohm ? `${s.impedance_ohm} Ом` : null].filter(Boolean);
    }
    if (cat === 'gpu') return [s.vram_gb ? `${s.vram_gb} ГБ VRAM` : null, s.mem_bw_gbs ? `${s.mem_bw_gbs} ГБ/с` : null, s.tdp ? `${s.tdp} Вт` : null].filter(Boolean);
    if (cat === 'cpu') return [s.socket, s.cores ? `${s.cores} ядер / ${s.threads || s.cores} пот.` : null, s.pcie_gen ? `PCIe ${s.pcie_gen}.0` : null].filter(Boolean);
    if (cat === 'mobo') return [s.socket, s.ram_type, s.form_factor, s.has_wifi ? 'Wi-Fi' : null].filter(Boolean);
    if (cat === 'ram') return [s.gb ? `${s.gb} ГБ` : null, s.ram_type && s.mhz ? `${s.ram_type}-${s.mhz}` : null, s.cl ? `CL${s.cl}` : null].filter(Boolean);
    if (cat === 'ssd') return [s.gb >= 1000 ? `${s.gb / 1000} ТБ` : s.gb ? `${s.gb} ГБ` : null, s.pcie_gen ? `PCIe ${s.pcie_gen}.0` : null, s.read_mbs ? `${s.read_mbs} МБ/с` : null].filter(Boolean);
    if (cat === 'psu') return [s.wattage ? `${s.wattage} Вт` : null, s.efficiency, s.tier_label, s.has_12vhpwr ? 'ATX 3.1' : null].filter(Boolean);
    if (cat === 'cooler') return [s.radiator_mm > 0 ? `СЖО ${s.radiator_mm} мм` : 'Воздух', s.tdp_rating ? `${s.tdp_rating} Вт` : null, s.noise_dba ? `${s.noise_dba} дБА` : null].filter(Boolean);
    if (cat === 'smartphone') {
      return [
        s.os,
        s.ram_gb && s.storage_gb ? `${s.ram_gb}/${s.storage_gb} ГБ` : s.storage_gb ? `${s.storage_gb} ГБ` : null,
        s.diagonal_in ? `${s.diagonal_in}"` : null,
        s.panel_type,
        s.refresh_hz ? `${s.refresh_hz} Гц` : null,
        s.has_5g ? '5G' : null,
      ].filter(Boolean);
    }
    if (cat === 'tv') {
      return [
        s.diagonal_in ? `${s.diagonal_in}"` : null,
        s.res_tier,
        s.panel_type,
        s.refresh_hz ? `${s.refresh_hz} Гц` : null,
        s.smart_tv ? 'Smart TV' : null,
      ].filter(Boolean);
    }
    if (cat === 'tablet') {
      return [
        s.diagonal_in ? `${s.diagonal_in}"` : null,
        s.os,
        s.ram_gb && s.storage_gb ? `${s.ram_gb}/${s.storage_gb} ГБ` : s.storage_gb ? `${s.storage_gb} ГБ` : null,
        s.has_5g ? 'LTE/5G' : null,
      ].filter(Boolean);
    }
    if (cat === 'hdd') {
      return [
        s.gb >= 1000 ? `${Math.round((s.gb / 1000) * 10) / 10} ТБ` : s.gb ? `${s.gb} ГБ` : null,
        s.rpm ? `${s.rpm} об/мин` : null,
        s.form_factor,
      ].filter(Boolean);
    }
    if (cat === 'webcam') return [s.res_tier, s.refresh_hz ? `${s.refresh_hz} FPS` : null, s.has_mic ? 'Микрофон' : null].filter(Boolean);
    if (cat === 'microphone') return [s.connection, s.pattern, s.is_gaming ? 'Стрим/студия' : null].filter(Boolean);
    if (cat === 'case') return [s.fans_included ? `${s.fans_included} вент.` : null, s.max_gpu_length_mm ? `GPU до ${s.max_gpu_length_mm} мм` : null].filter(Boolean);
    return [];
  };

  // ---------- View Navigation ----------

  const switchView = (nextView, opts = {}) => {
    const valid = ['builder', 'catalog', 'deals', 'audit', 'compare', 'sniper', 'garage'];
    const target = valid.includes(nextView) ? nextView : 'builder';
    hub.view = target;

    document.querySelectorAll('.platform-tab').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === target);
    });
    for (const v of valid) {
      const el = $(`view-${v}`);
      if (el) el.classList.toggle('is-hidden', v !== target);
    }

    if (!opts.skipUrl) {
      try {
        const u = new URL(window.location.href);
        if (target === 'builder') u.searchParams.delete('view');
        else u.searchParams.set('view', target);
        window.history.replaceState(null, '', u.toString());
      } catch {
        // ignore
      }
    }

    if (target === 'catalog') fetchCatalog(false);
    else if (target === 'deals') fetchDeals();
    else if (target === 'compare') fetchAndRenderCompare();
    else if (target === 'sniper') fetchAlerts();
    else if (target === 'garage') window.KonfigV4?.onEnterGarage?.();
  };

  // ---------- 1. Global Instant Search Bar (< 20ms) ----------

  const closeSearchDropdown = () => {
    $('global-search-dropdown')?.classList.add('is-hidden');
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
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&city=${encodeURIComponent(city)}&limit=8`);
      const data = await res.json();
      if (!data.ok) return;
      const items = data.items || [];
      for (const it of items) hub.compareItemsCache.set(it.id, it);

      if (!items.length) {
        dd.innerHTML = `<div class="gs-empty">Ничего не найдено по запросу «${esc(q)}». Попробуйте: <strong>rtx 5070</strong>, <strong>7500ф</strong>, <strong>монитор 27 144</strong>, <strong>ноут до 90к</strong>.</div>`;
      } else {
        const parsedHint =
          data.parsed_query?.max_price
            ? `<div class="gs-hint">Умный фильтр: до ${fmtPrice(data.parsed_query.max_price)} · найдено ${data.total} за ${data.elapsed_ms} мс</div>`
            : `<div class="gs-hint">Найдено ${data.total} моделей за ${data.elapsed_ms} мс</div>`;

        dd.innerHTML =
          parsedHint +
          items
            .map((it) => {
              const specs = formatItemSpecs(it).slice(0, 3).join(' · ');
              const imgHtml = it.image_url
                ? `<img class="gs-thumb" src="${esc(it.image_url)}" alt="" width="36" height="36" referrerpolicy="no-referrer">`
                : `<span class="gs-thumb gs-thumb-empty">${esc((CAT_LABELS[it.category] || it.category).slice(0, 3))}</span>`;
              return `<div class="gs-row" data-gs-item-id="${esc(it.id)}">
                ${imgHtml}
                <div class="gs-info">
                  <div class="gs-name">${esc(it.name)}</div>
                  <div class="gs-sub">${esc(CAT_LABELS[it.category] || it.category)} · ${esc(specs)}</div>
                </div>
                <div class="gs-right">
                  <div class="gs-price">${fmtPrice(it.price)}</div>
                  <div class="gs-store">${esc(it.store)}${it.offers.length > 1 ? ` · ${it.offers.length} маг.` : ''}</div>
                </div>
              </div>`;
            })
            .join('') +
          `<button type="button" class="gs-footer-btn" id="gs-open-all-btn">Показать все результаты (${data.total}) с фильтрами →</button>`;
      }
      dd.classList.remove('is-hidden');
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
    } else if (c === 'smartphone') {
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Система (ОС)</span>
          <div class="seg-control">
            ${[['all', 'Любая'], ['iOS', 'iOS'], ['Android', 'Android']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.osPref === v ? 'is-active' : ''}" data-f-os="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">ОЗУ от</span>
          <div class="seg-control">
            ${[[0, 'Все'], [6, '6+ ГБ'], [8, '8+ ГБ'], [12, '12+ ГБ']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minRam === v ? 'is-active' : ''}" data-f-ram="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Встроенная память от</span>
          <div class="seg-control">
            ${[[0, 'Все'], [128, '128+'], [256, '256+'], [512, '512+']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minSsd === v ? 'is-active' : ''}" data-f-ssd="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Экран</span>
          <div class="seg-control">
            ${['all', 'OLED', 'IPS'].map((v) => `<button type="button" class="seg-btn ${hub.panel === v ? 'is-active' : ''}" data-f-panel="${v}">${v === 'all' ? 'Любой' : v}</button>`).join('')}
          </div>
        </div>
        <label class="toggle-row"><input type="checkbox" id="f-5g" ${hub.has5g ? 'checked' : ''}><span class="toggle-track"></span><span class="toggle-text">Поддержка 5G</span></label>
      `;
    } else if (c === 'tv') {
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Диагональ</span>
          <div class="seg-control">
            ${[['all', 'Все'], ['tv43', '≤45"'], ['tv55', '46–58"'], ['tv65', '65"+']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.diag === v ? 'is-active' : ''}" data-f-diag="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Разрешение</span>
          <select class="field-select" id="f-res-select">
            <option value="all" ${hub.resTier === 'all' ? 'selected' : ''}>Любое</option>
            <option value="4K" ${hub.resTier === '4K' ? 'selected' : ''}>4K UHD</option>
            <option value="Full HD" ${hub.resTier === 'Full HD' ? 'selected' : ''}>Full HD</option>
          </select>
        </div>
        <div class="facet-group">
          <span class="sub-label">Матрица</span>
          <div class="seg-control">
            ${['all', 'QLED', 'OLED', 'LED'].map((v) => `<button type="button" class="seg-btn ${hub.panel === v ? 'is-active' : ''}" data-f-panel="${v}">${v === 'all' ? 'Любая' : v}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Частота от (Гц)</span>
          <div class="seg-control">
            ${[[0, 'Все'], [120, '120+ Гц']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minHz === v ? 'is-active' : ''}" data-f-hz="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <label class="toggle-row"><input type="checkbox" id="f-smarttv" ${hub.smartTv ? 'checked' : ''}><span class="toggle-track"></span><span class="toggle-text">Smart TV</span></label>
      `;
    } else if (c === 'tablet') {
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Система (ОС)</span>
          <div class="seg-control">
            ${[['all', 'Любая'], ['iPadOS', 'iPadOS'], ['Android', 'Android']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.osPref === v ? 'is-active' : ''}" data-f-os="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="facet-group">
          <span class="sub-label">Память от</span>
          <div class="seg-control">
            ${[[0, 'Все'], [64, '64+'], [128, '128+'], [256, '256+']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.minSsd === v ? 'is-active' : ''}" data-f-ssd="${v}">${l}</button>`).join('')}
          </div>
        </div>
      `;
    } else if (c === 'keyboard' || c === 'mouse' || c === 'headset' || c === 'microphone') {
      el.innerHTML = `
        <div class="facet-group">
          <span class="sub-label">Подключение</span>
          <div class="seg-control">
            ${[['any', 'Любое'], ['yes', 'Беспроводные'], ['no', 'Проводные']].map(([v, l]) => `<button type="button" class="seg-btn ${hub.wireless === v ? 'is-active' : ''}" data-f-wireless="${v}">${l}</button>`).join('')}
          </div>
        </div>
        ${c === 'headset' ? `<label class="toggle-row"><input type="checkbox" id="f-anc" ${hub.hasAnc ? 'checked' : ''}><span class="toggle-track"></span><span class="toggle-text">Активное шумоподавление (ANC)</span></label>` : ''}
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
      el.innerHTML = '<p class="field-hint">Выберите конкретную категорию сверху (Смартфоны, Телевизоры, Мониторы, Ноутбуки, Видеокарты, Наушники…), чтобы открыть инженерные фильтры.</p>';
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

  const renderCatalogCard = (it) => {
    const specs = formatItemSpecs(it);
    const inCompare = hub.compareIds.includes(it.id);
    const isFav = window.KonfigV4?.isFavorite ? window.KonfigV4.isFavorite(it.id) : false;
    const ps = it.price_stats || {};
    const eff = it.efficiency || {};
    const deliv = it.delivery_est;
    const extLinks = (B().extLinks ? B().extLinks(it.name) : [])
      .map((l) => `<a class="ext-link" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`)
      .join(' · ');

    let badgeHtml = '';
    if (ps.history_drop_pct >= 2) {
      badgeHtml = `<span class="deal-pill is-drop">−${Math.round(ps.history_drop_pct)}% к истории</span>`;
    } else if (ps.store_spread_pct >= 5) {
      badgeHtml = `<span class="deal-pill is-spread">−${Math.round(ps.store_spread_pct)}% дешевле конкурентов</span>`;
    } else if (ps.is_period_low && ps.points_count >= 1) {
      badgeHtml = `<span class="deal-pill is-low">Лучшая цена в базе</span>`;
    }

    const thumb = it.image_url
      ? `<img class="part-thumb-img cat-card-img" src="${esc(it.image_url)}" alt="${esc(it.name)}" loading="lazy" referrerpolicy="no-referrer"><span class="part-thumb-fallback is-hidden">${esc((CAT_LABELS[it.category] || it.category).slice(0, 3))}</span>`
      : `<span class="part-thumb-fallback">${esc((CAT_LABELS[it.category] || it.category).slice(0, 3))}</span>`;

    const isPc = PC_CATS.has(it.category);
    const delivLine = deliv
      ? deliv.pickup_free
        ? `Самовывоз 0 ₽ · курьер ~${fmtPrice(deliv.courier_cost || 490)}`
        : `Доставка ~${fmtPrice(deliv.cost)} · ${esc(deliv.days_label)}`
      : esc(it.store);

    return `<article class="cat-card">
      <div class="cat-card-top">
        <div class="cat-card-thumb" data-open-history="${esc(it.id)}" style="cursor:pointer">${thumb}</div>
        <div class="cat-card-head">
          <div class="cat-card-tags">
            <span class="part-cat-tag">${esc(CAT_LABELS[it.category] || it.category)}</span>
            <span class="cat-brand-tag">${esc(it.brand)}</span>
            ${badgeHtml}
            <button type="button" class="fav-heart-btn ${isFav ? 'is-fav' : ''}" data-toggle-fav="${esc(it.id)}" title="${isFav ? 'Убрать из избранного' : 'В избранное'}" aria-label="В избранное">${isFav ? '♥' : '♡'}</button>
          </div>
          <button type="button" class="cat-card-title cat-card-title-btn" data-open-history="${esc(it.id)}">${esc(it.name)}</button>
          ${eff.metric_label ? `<div class="cat-eff-pill">${esc(eff.metric_label)}</div>` : ''}
        </div>
      </div>

      <div class="part-specs-line">
        ${specs.map((sp) => `<span class="spec-pill">${esc(sp)}</span>`).join('')}
      </div>

      <div class="cat-card-offers">
        ${(it.offers || [])
          .slice(0, 3)
          .map((o) => `<a class="offer-btn ${o.store_id === it.store_id ? 'is-selected' : ''}" href="${esc(o.url)}" target="_blank" rel="noopener noreferrer"><span>${esc(o.store_name)}</span><span class="offer-btn-price">${fmtPrice(o.price)}</span></a>`)
          .join('')}
      </div>

      <div class="cat-card-foot">
        <div>
          <div class="cat-card-price">${fmtPrice(it.price)}</div>
          <div class="cat-card-deliv">${delivLine}</div>
        </div>
        <div class="cat-card-btns">
          <a class="buy-link-btn btn-sm" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">Купить ↗</a>
          <button type="button" class="row-tool-btn" data-open-map-item="${esc(it.id)}" title="Показать магазины и цены на карте">На карте</button>
          <button type="button" class="row-tool-btn ${inCompare ? 'is-pinned' : ''}" data-toggle-compare="${esc(it.id)}">${inCompare ? 'В сравнении ✓' : 'Сравнить'}</button>
          <button type="button" class="row-tool-btn" data-open-history="${esc(it.id)}">График</button>
          ${isPc ? `<button type="button" class="row-tool-btn" data-pin-to-builder="${esc(it.id)}" data-pin-cat="${esc(it.category)}" title="Закрепить в Конфигураторе ПК">В ПК</button>` : ''}
        </div>
      </div>

      <div class="cat-card-ext"><span>Сверить:</span> ${extLinks}</div>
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
    if (hub.minVram > 0) q.set('min_vram', String(hub.minVram));
    if (hub.socket !== 'all') q.set('socket', hub.socket);
    if (hub.ramType !== 'all') q.set('ram_type', hub.ramType);
    if (hub.wireless !== 'any') q.set('wireless', hub.wireless);

    const grid = $('catalog-grid');
    if (!append && grid) grid.innerHTML = '<p class="field-hint">Фильтруем реальные предложения в Cloudflare D1...</p>';

    try {
      const res = await fetch(`/api/catalog?${q.toString()}`);
      const data = await res.json();
      if (!data.ok) return;

      hub.total = data.total || 0;
      hub.facets = data.facets || null;
      const incoming = data.items || [];
      for (const it of incoming) hub.compareItemsCache.set(it.id, it);
      hub.items = append ? [...hub.items, ...incoming] : incoming;

      renderCategoryChips(data.facets?.categories || {});
      renderDynamicFacets();
      renderBrandChips(data.facets?.brands || []);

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

      $('cat-result-meta').textContent = `Найдено ${hub.total} моделей в наличии · показано ${hub.items.length} · ${data.elapsed_ms || 0} мс`;

      if (grid) {
        grid.innerHTML = hub.items.length
          ? hub.items.map(renderCatalogCard).join('')
          : '<div class="empty-state"><h2 class="empty-title">По этим фильтрам ничего не найдено</h2><p class="empty-desc">Сбросьте часть фильтров или расширьте диапазон цены.</p></div>';
        if (B().attachThumbFallback) B().attachThumbFallback(grid);
      }

      const pager = $('catalog-pager');
      if (pager) pager.classList.toggle('is-hidden', hub.items.length >= hub.total);
    } catch {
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
    if (grid) grid.innerHTML = '<p class="field-hint">Анализируем историю цен и разброс по магазинам...</p>';
    const city = B().getCity ? B().getCity() : 'kamensk';
    try {
      const res = await fetch(
        `/api/deals?category=${encodeURIComponent(hub.dealCat)}&deal_type=${encodeURIComponent(hub.dealType)}&min_discount=${hub.dealMinDisc}&city=${encodeURIComponent(city)}&limit=42`
      );
      const data = await res.json();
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

      if (!deals.length) {
        grid.innerHTML = '<p class="field-hint">В этом фильтре пока нет зафиксированных падений цены. Переключитесь на «Все выгодные» или выберите другую категорию.</p>';
        return;
      }

      grid.innerHTML = deals
        .map((d) => {
          const it = d.item;
          const inCompare = hub.compareIds.includes(it.id);
          const isFav = window.KonfigV4?.isFavorite ? window.KonfigV4.isFavorite(it.id) : false;
          const cls = d.deal_type === 'history_drop' ? 'is-drop' : d.deal_type === 'store_spread' ? 'is-spread' : 'is-low';
          const thumb = it.image_url
            ? `<img class="part-thumb-img cat-card-img" src="${esc(it.image_url)}" alt="${esc(it.name)}" loading="lazy" referrerpolicy="no-referrer"><span class="part-thumb-fallback is-hidden">${esc((CAT_LABELS[it.category] || it.category).slice(0, 3))}</span>`
            : `<span class="part-thumb-fallback">${esc((CAT_LABELS[it.category] || it.category).slice(0, 3))}</span>`;
          return `<article class="cat-card deal-card">
            <div class="cat-card-top">
              <div class="cat-card-thumb" data-open-history="${esc(it.id)}" style="cursor:pointer">${thumb}</div>
              <div class="cat-card-head">
                <div class="cat-card-tags">
                  <span class="deal-pill ${cls}">${esc(d.deal_badge)}</span>
                  <span class="part-cat-tag">${esc(CAT_LABELS[it.category] || it.category)}</span>
                  <button type="button" class="fav-heart-btn ${isFav ? 'is-fav' : ''}" data-toggle-fav="${esc(it.id)}" title="В избранное">${isFav ? '♥' : '♡'}</button>
                </div>
                <button type="button" class="cat-card-title cat-card-title-btn" data-open-history="${esc(it.id)}">${esc(it.name)}</button>
                <div class="cat-eff-pill">${esc(d.efficiency?.metric_label || '')}</div>
              </div>
            </div>
            <div class="cat-card-foot">
              <div>
                <div class="deal-price-row">
                  <span class="cat-card-price">${fmtPrice(it.price)}</span>
                  ${d.savings_rub > 0 ? `<span class="deal-old-price">${fmtPrice(d.compare_price)}</span><span class="deal-save-rub">−${fmtPrice(d.savings_rub)}</span>` : ''}
                </div>
                <div class="cat-card-deliv">Лучшая цена: ${esc(it.store)}${it.offers.length > 1 ? ` (из ${it.offers.length} маг.)` : ''}</div>
              </div>
              <div class="cat-card-btns">
                <a class="buy-link-btn btn-sm" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">Купить ↗</a>
                <button type="button" class="row-tool-btn" data-open-map-item="${esc(it.id)}">На карте</button>
                <button type="button" class="row-tool-btn" data-open-history="${esc(it.id)}">График</button>
                <button type="button" class="row-tool-btn ${inCompare ? 'is-pinned' : ''}" data-toggle-compare="${esc(it.id)}">${inCompare ? 'В сравнении ✓' : 'Сравнить'}</button>
              </div>
            </div>
          </article>`;
        })
        .join('');
      if (B().attachThumbFallback) B().attachThumbFallback(grid);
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
        const thumb = it.image_url
          ? `<img class="cmp-thumb" src="${esc(it.image_url)}" alt="" width="48" height="48" referrerpolicy="no-referrer">`
          : '';
        return `<th>
          <div class="cmp-head-card">
            <button type="button" class="cmp-remove-btn" data-remove-compare="${esc(it.id)}" title="Убрать">×</button>
            ${thumb}
            <div class="cmp-head-cat">${esc(CAT_LABELS[it.category] || it.category)}</div>
            <a class="cmp-head-name" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.name)}</a>
            <div class="cmp-head-price">${fmtPrice(it.price)}</div>
            <div class="cmp-head-btns">
              <a class="buy-link-btn btn-sm" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">Купить ↗</a>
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
            .map((val, i) => `<td class="${bestSet.has(i) ? 'is-best-cell' : ''}">${esc(val)}${bestSet.has(i) ? ' <span class="best-dot" title="Лучший показатель">★</span>' : ''}</td>`)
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
    const dots = points
      .map((p, i) => {
        const cx = xOf(i).toFixed(1);
        const cy = yOf(p.min_price).toFixed(1);
        return `<g>
          <circle cx="${cx}" cy="${cy}" r="4.5" class="chart-dot"><title>${esc(p.day_key)}: ${fmtPrice(p.min_price)} (${esc(p.best_store_name)})</title></circle>
          <text x="${cx}" y="${h - 8}" text-anchor="middle" class="chart-axis-text">${esc(p.day_key.slice(5))}</text>
        </g>`;
      })
      .join('');

    const poly = points.length >= 2 ? `<polyline fill="none" class="chart-line" points="${minCoords}"/>` : '';

    return `<svg viewBox="0 0 ${w} ${h}" class="price-chart-svg" role="img" aria-label="График дневной истории цены">
      ${gridLines}
      ${poly}
      ${dots}
    </svg>`;
  };

  const openPriceHistoryModal = async (itemId) => {
    const dlg = $('price-history-dialog');
    const body = $('ph-dialog-body');
    if (!dlg || !body) return;
    $('ph-dialog-title').textContent = 'Карточка товара и аналитика цены';
    body.innerHTML = '<p class="field-hint">Загружаем аналитику, рейтинг магазинов и историю цен из Cloudflare D1...</p>';
    if (!dlg.open) dlg.showModal();

    window.KonfigV4?.recordRecentView?.(itemId);
    const city = B().getCity ? B().getCity() : 'kamensk';

    try {
      const res = await fetch(`/api/item/${encodeURIComponent(itemId)}?city=${encodeURIComponent(city)}`);
      const data = await res.json();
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
      const isFav = window.KonfigV4?.isFavorite ? window.KonfigV4.isFavorite(it.id) : false;
      const specs = formatItemSpecs(it);
      const savedContact = localStorage.getItem(CONTACT_KEY) || '';
      const defTarget = Math.max(500, Math.round((it.price * 0.92) / 100) * 100);
      const itemLink = `${window.location.origin}/?item=${encodeURIComponent(it.id)}`;

      $('ph-dialog-title').textContent = it.name;
      $('ph-dialog-sub').textContent = `${CAT_LABELS[it.category] || it.category} · ${it.brand} · Предложений в наличии: ${offers.length}`;

      const extLinks = (B().extLinks ? B().extLinks(it.name) : [])
        .map((l) => `<a class="btn-secondary btn-sm" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`)
        .join('');

      const timingCls = bt?.verdict === 'buy_now' ? 'is-ok' : bt?.verdict === 'wait_sniper' ? 'is-warn' : 'is-neutral';
      const timingHtml = bt
        ? `<div class="profile-timing-banner ${timingCls}">
            <div>
              <div class="profile-timing-badge">${esc(bt.badge)}</div>
              <div class="profile-timing-detail">${esc(bt.detail)}</div>
            </div>
            <div class="profile-timing-actions">
              <button type="button" class="btn-primary btn-sm" data-open-map-item="${esc(it.id)}">На карте</button>
              <button type="button" class="btn-secondary btn-sm" data-toggle-fav="${esc(it.id)}">${isFav ? '♥ В избранном' : '♡ В избранное'}</button>
              <button type="button" class="btn-secondary btn-sm" data-add-to-garage-id="${esc(it.id)}" data-add-to-garage-name="${esc(it.name)}" data-add-to-garage-cat="${esc(it.category)}" data-add-to-garage-price="${it.price}">В мой гараж</button>
              <button type="button" class="btn-secondary btn-sm" data-copy-item-link="${esc(itemLink)}">Ссылка</button>
            </div>
          </div>`
        : '';

      const flagsHtml = flags.length
        ? `<div class="profile-flags-box">${flags
            .map((f) => `<div class="profile-flag-item ${f.level === 'warn' ? 'is-warn' : 'is-info'}"><strong>${f.level === 'warn' ? '⚠ Красный флаг:' : 'ℹ Совет:'}</strong> ${esc(f.text)}</div>`)
            .join('')}</div>`
        : '';

      const thumbHtml = it.image_url
        ? `<img class="profile-hero-img" src="${esc(it.image_url)}" alt="${esc(it.name)}" referrerpolicy="no-referrer">`
        : '';

      const altsHtml = alts.length
        ? `<h3 class="modal-section-heading">Похожие выгодные альтернативы (${alts.length})</h3>
           <div class="profile-alts-grid">
             ${alts
               .map((a) => {
                 const diffTxt = a.price_diff < 0 ? `дешевле на ${fmtPrice(Math.abs(a.price_diff))}` : a.price_diff > 0 ? `дороже на ${fmtPrice(a.price_diff)}` : 'та же цена';
                 return `<div class="profile-alt-card">
                   <div class="profile-alt-name">${esc(a.name)}</div>
                   <div class="profile-alt-meta">${fmtPrice(a.price)} · ${esc(diffTxt)} · ${esc(a.store)}</div>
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
            <div class="part-specs-line">${specs.map((sp) => `<span class="spec-pill">${esc(sp)}</span>`).join('')}</div>
            <div class="ph-kpi-grid">
              <div class="ph-kpi"><span>Лучшая цена</span><strong>${fmtPrice(it.price)}</strong></div>
              <div class="ph-kpi"><span>Минимум (90 дн.)</span><strong>${fmtPrice(ps.min_90d || it.price)}</strong></div>
              <div class="ph-kpi"><span>Медиана (90 дн.)</span><strong>${fmtPrice(ps.median_90d || it.price)}</strong></div>
              <div class="ph-kpi"><span>Максимум (90 дн.)</span><strong>${fmtPrice(ps.max_90d || it.price)}</strong></div>
            </div>
          </div>
        </div>

        ${timingHtml}
        ${flagsHtml}

        <h3 class="modal-section-heading">Все предложения и рейтинг доверия (${offers.length})</h3>
        <div class="ph-offers-list">
          ${offers
            .map((o) => {
              const delivBadge = o.pickup_free
                ? `Самовывоз 0 ₽ (курьер ~${fmtPrice(o.courier_cost || 490)})`
                : `ПВЗ ~${fmtPrice(o.delivery_cost || 0)} · итого ${fmtPrice(o.total_with_delivery || o.price)}`;
              return `<div class="cart-item-row">
                <div class="cart-item-info">
                  <div class="cart-item-cat">
                    ${esc(o.store_name)}
                    <span class="trust-stars">★ ${Number(o.store_rating || 4.6).toFixed(1)}</span>
                    <span class="trust-meta">· ${o.years_on_market || 10} лет · ${esc(o.warranty_note || 'Гарантия')}</span>
                  </div>
                  <div class="cart-item-name">${esc(o.raw_title || it.name)}</div>
                  <div class="cart-item-deliv-note">${esc(delivBadge)} · ${esc(o.days_label || '')}</div>
                </div>
                <div class="cart-item-right">
                  <span class="cart-item-price">${fmtPrice(o.price)}</span>
                  <a class="buy-link-btn btn-sm" href="${esc(o.url)}" target="_blank" rel="noopener noreferrer">Купить ↗</a>
                </div>
              </div>`;
            })
            .join('')}
        </div>

        <div class="ph-chart-card">
          ${buildPriceChartSvg(hist)}
          <div class="ph-chart-note">Дневная история цен собирается автоматически в Cloudflare D1.</div>
        </div>

        <div class="ph-sniper-box">
          <div class="ph-sniper-head">
            <strong>🎯 Поставить Снайпер цены на этот товар</strong>
            <div class="ph-quick-pcts">
              <button type="button" class="chip-btn" data-ph-pct="0.95">−5%</button>
              <button type="button" class="chip-btn" data-ph-pct="0.90">−10%</button>
              <button type="button" class="chip-btn" data-ph-pct="0.85">−15%</button>
            </div>
          </div>
          <div class="ph-sniper-row">
            <input type="number" id="ph-target-input" class="search-input" value="${defTarget}" min="100" step="100" data-base-price="${it.price}">
            <input type="text" id="ph-contact-input" class="search-input" value="${esc(savedContact)}" placeholder="Telegram Chat ID или @username (опционально)">
            <button type="button" class="btn-primary btn-sm" id="ph-create-alert-btn" data-alert-item-id="${esc(it.id)}">Следить</button>
          </div>
        </div>

        ${altsHtml}

        <h3 class="modal-section-heading">Быстрая сверка на закрытых маркетплейсах</h3>
        <div class="ph-ext-row">${extLinks}</div>
      `;
    } catch {
      body.innerHTML = '<p class="field-hint">Не удалось загрузить карточку товара.</p>';
    }
  };

  // ---------- 6. Price Sniper View (/api/alerts) ----------

  const createAlertCall = async (itemId, targetPrice, contact) => {
    if (contact) {
      try {
        localStorage.setItem(CONTACT_KEY, contact);
      } catch {
        // ignore
      }
    }
    const res = await fetch('/api/alerts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item_id: itemId, target_price: Number(targetPrice), contact }),
    });
    const data = await res.json();
    if (!data.ok) {
      toast(data.error || 'Не удалось создать отслеживание');
      return false;
    }
    toast(data.alert?.status === 'triggered' ? 'Цена уже ниже цели! Снайпер сработал.' : 'Снайпер цены активирован');
    fetchAlerts();
    return true;
  };

  const fetchAlerts = async () => {
    try {
      const res = await fetch('/api/alerts');
      const data = await res.json();
      if (!data.ok) return;
      hub.alerts = data.alerts || [];
      const badge = $('nav-sniper-count');
      if (badge) badge.textContent = String(hub.alerts.length);

      const stEl = $('sniper-tg-status');
      if (stEl) {
        stEl.textContent = data.telegram_configured
          ? `Telegram-бот активен${data.bot_username ? ` (@${data.bot_username})` : ''} · Cron 6ч`
          : 'Cloudflare D1 активен · Cron 6ч (добавьте TG_BOT_TOKEN для пушей в Telegram)';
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
                <span class="status-tag ${triggered ? 'is-ok' : 'is-warn'}">${triggered ? 'Цель достигнута!' : `Осталось −${fmtPrice(diff)}`}</span>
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
              ${a.live_url ? `<a class="buy-link-btn btn-sm" href="${esc(a.live_url)}" target="_blank" rel="noopener noreferrer">Купить ↗</a>` : ''}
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

    // Global Search input & '/' shortcut
    const gsInput = $('global-search-input');
    if (gsInput) {
      gsInput.addEventListener('input', (e) => {
        clearTimeout(hub.globalSearchTimer);
        const val = e.target.value;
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

    // Global delegated clicks for History, Compare, Pin-to-Builder, Remove-Compare, Delete-Alert
    document.addEventListener('click', async (e) => {
      const histBtn = e.target.closest('[data-open-history]');
      if (histBtn) {
        openPriceHistoryModal(histBtn.dataset.openHistory);
        return;
      }

      const cmpBtn = e.target.closest('[data-toggle-compare]');
      if (cmpBtn) {
        toggleCompareId(cmpBtn.dataset.toggleCompare);
        return;
      }

      const rmCmp = e.target.closest('[data-remove-compare]');
      if (rmCmp) {
        hub.compareIds = hub.compareIds.filter((id) => id !== rmCmp.dataset.removeCompare);
        saveCompareIds();
        updateCompareButtonsUI();
        if (hub.view === 'compare') fetchAndRenderCompare();
        return;
      }

      const pinBld = e.target.closest('[data-pin-to-builder]');
      if (pinBld && B().pinPartInBuilder) {
        switchView('builder');
        await B().pinPartInBuilder(pinBld.dataset.pinCat, pinBld.dataset.pinToBuilder);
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
        const res = await fetch(`/api/alerts/${encodeURIComponent(delAlert.dataset.deleteAlert)}`, { method: 'DELETE' });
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

    $('cat-reset-filters-btn')?.addEventListener('click', () => {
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
    });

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
    $('price-history-dialog')?.addEventListener('click', async (e) => {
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
      if (hub.view === 'catalog') fetchCatalog(false);
      else if (hub.view === 'deals') fetchDeals();
      fetchAlerts();
    });
  };

  const initHub = () => {
    hub.compareIds = loadCompareIds();
    saveCompareIds();
    const savedContact = localStorage.getItem(CONTACT_KEY) || '';
    if ($('sniper-contact') && savedContact) $('sniper-contact').value = savedContact;

    bindHubEvents();
    fetchAlerts();

    // Respect ?view=, ?q= and ?item= on initial page load
    const qp = new URLSearchParams(window.location.search);
    const v = qp.get('view');
    const q = qp.get('q');
    const itemDeepLink = qp.get('item');
    if (q) {
      hub.q = q;
      if ($('global-search-input')) $('global-search-input').value = q;
      if ($('cat-search-input')) $('cat-search-input').value = q;
    }
    if (v && ['catalog', 'deals', 'audit', 'compare', 'sniper', 'garage'].includes(v)) {
      switchView(v, { skipUrl: true });
    }
    if (itemDeepLink) {
      setTimeout(() => openPriceHistoryModal(itemDeepLink), 180);
    }
  };

  window.KonfigHub = {
    CAT_LABELS,
    switchView,
    openProductProfile: openPriceHistoryModal,
    renderCatalogCard,
    formatItemSpecs,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initHub);
  else initHub();
})();
