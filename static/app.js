(() => {
  'use strict';

  const CATEGORY_ORDER = ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case'];
  const SAVED_STORAGE_KEY = 'konfig_saved_builds_v2';

  const CATEGORY_META = {
    cpu: { label: 'Процессор', short: 'CPU', color: 'var(--seg-cpu)' },
    gpu: { label: 'Видеокарта', short: 'GPU', color: 'var(--seg-gpu)' },
    mobo: { label: 'Материнская плата', short: 'Плата', color: 'var(--seg-mobo)' },
    ram: { label: 'Оперативная память', short: 'ОЗУ', color: 'var(--seg-ram)' },
    ssd: { label: 'Накопитель SSD', short: 'SSD', color: 'var(--seg-ssd)' },
    psu: { label: 'Блок питания', short: 'БП', color: 'var(--seg-psu)' },
    cooler: { label: 'Охлаждение', short: 'Кулер', color: 'var(--seg-cooler)' },
    case: { label: 'Корпус', short: 'Корпус', color: 'var(--seg-case)' },
  };

  const PROFILE_LABELS = {
    gaming: 'Игры',
    local_ai: 'Нейросети',
    workstation: '3D и видео',
    office: 'Офис',
    all_round: 'Универсальный',
  };

  const CATEGORY_ICONS = {
    cpu: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>',
    gpu: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2" y="6" width="20" height="11" rx="2"/><circle cx="8.5" cy="11.5" r="2.5"/><circle cx="15.5" cy="11.5" r="2.5"/><path d="M6 17v2M10 17v2"/></svg>',
    mobo: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="1.5"/><rect x="7" y="6" width="5" height="5"/><path d="M15 6v6M17 6v6M7 15h10M7 18h6"/></svg>',
    ram: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2" y="7" width="20" height="9" rx="1.5"/><path d="M6 16v3M10 16v3M14 16v3M18 16v3M6 10h2M11 10h2M16 10h2"/></svg>',
    ssd: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="8" width="18" height="8" rx="1.5"/><path d="M7 12h4M15 11v2M17 11v2"/></svg>',
    psu: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="10" cy="12" r="4"/><path d="M17 9v6"/></svg>',
    cooler: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 4v6M12 14v6M4 12h6M14 12h6"/></svg>',
    case: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="6" y="3" width="12" height="18" rx="1.5"/><path d="M6 8h12M10 12h4M10 15h4"/></svg>',
  };

  const state = {
    budget: 160000,
    profile: 'gaming',
    resolution: '1440p',
    targetHz: 144,
    gameGenre: 'mixed',
    aiFocus: 'llm',
    workFocus: 'video',
    officeFocus: 'compact',
    city: 'kamensk',
    selectedCityMeta: null,
    storeFilter: 'all',

    preferCuda: true,
    rayTracing: false,
    minVramGb: 0,
    minRamGb: 0,
    minSsdGb: 0,
    cpuBrand: 'any',
    gpuBrand: 'any',
    ramTypePref: 'any',
    formFactorPref: 'any',
    coolerPref: 'any',
    needWifi: false,
    quietPriority: false,
    includeDelivery: false,
    pinnedIds: {},

    activeMode: 'value',
    builds: null,
    customBuild: null,
    selectedOffers: {},
    overrideDelivery: null,

    benchRes: '1440p',
    benchUpscale: false,
    perfTab: 'games',

    meta: null,
    popularCities: [],
    syncPollTimer: null,
    recommendAbort: null,
    debounceTimer: null,
    citySearchTimer: null,

    swapCategory: null,
    swapItems: [],
  };

  const $ = (id) => document.getElementById(id);
  const fmtPrice = (val) => `${Math.round(Number(val || 0)).toLocaleString('ru-RU')} ₽`;
  const fmtRes = (r) => (r === '4k' ? '4K' : r);

  const esc = (str) =>
    String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');

  const formatTimestamp = (ts) => {
    if (!ts || Number(ts) <= 0) return 'нет данных';
    const d = new Date(Number(ts) * 1000);
    if (Number.isNaN(d.getTime())) return 'нет данных';
    return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };

  let toastTimer = null;
  const showToast = (msg) => {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2800);
  };

  // ---------- Theme ----------

  const applyTheme = (theme) => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.setAttribute('data-theme', 'dark');
      $('theme-icon-moon').classList.add('is-hidden');
      $('theme-icon-sun').classList.remove('is-hidden');
    } else {
      root.removeAttribute('data-theme');
      $('theme-icon-moon').classList.remove('is-hidden');
      $('theme-icon-sun').classList.add('is-hidden');
    }
    try {
      localStorage.setItem('konfig_theme', theme);
    } catch {
      // ignore
    }
  };

  // ---------- Native <dialog> closedby fallback ----------

  const wireDialogBackdropDismiss = (dialog) => {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    let pointerDownOnBackdrop = false;
    dialog.addEventListener('pointerdown', (e) => {
      pointerDownOnBackdrop = e.target === dialog;
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pointerDownOnBackdrop && e.target === dialog) dialog.close();
      pointerDownOnBackdrop = false;
    });
  };

  // ---------- URL Query Persistence ----------

  const readUrlState = () => {
    const q = new URLSearchParams(window.location.search);
    const num = (k, def) => {
      const v = parseInt(q.get(k), 10);
      return Number.isFinite(v) ? v : def;
    };
    if (q.has('b')) state.budget = Math.max(45000, Math.min(1200000, num('b', 160000)));
    if (['gaming', 'local_ai', 'workstation', 'office', 'all_round'].includes(q.get('p'))) state.profile = q.get('p');
    if (['1080p', '1440p', '4k'].includes(q.get('r'))) {
      state.resolution = q.get('r');
      state.benchRes = q.get('r');
    }
    if ([60, 144, 240].includes(num('hz', 0))) state.targetHz = num('hz', 144);
    if (['mixed', 'esports', 'aaa'].includes(q.get('g'))) state.gameGenre = q.get('g');
    if (['llm', 'image_video', 'training'].includes(q.get('aif'))) state.aiFocus = q.get('aif');
    if (['video', '3d', 'dev'].includes(q.get('wf'))) state.workFocus = q.get('wf');
    if (['compact', 'multitask', 'upgradeable'].includes(q.get('of'))) state.officeFocus = q.get('of');
    if (q.get('s')) state.storeFilter = q.get('s');
    if (q.get('c')) {
      state.city = q.get('c');
      state.cityExplicit = true;
    } else {
      try {
        const savedCity = localStorage.getItem('konfig_city');
        if (savedCity) {
          state.city = savedCity;
          state.cityExplicit = true;
        }
      } catch {
        // ignore
      }
    }
    if (['value', 'max_perf', 'quiet_upgrade'].includes(q.get('m'))) state.activeMode = q.get('m');
    if (['any', 'amd', 'intel'].includes(q.get('cb'))) state.cpuBrand = q.get('cb');
    if (['any', 'nvidia', 'amd'].includes(q.get('gb'))) state.gpuBrand = q.get('gb');
    if (['any', 'ddr5', 'ddr4'].includes(q.get('ramt'))) state.ramTypePref = q.get('ramt');
    if (['any', 'matx', 'atx'].includes(q.get('ff'))) state.formFactorPref = q.get('ff');
    if (['any', 'air', 'aio'].includes(q.get('cool'))) state.coolerPref = q.get('cool');
    if (q.has('vram')) state.minVramGb = num('vram', 0);
    if (q.has('ramg')) state.minRamGb = num('ramg', 0);
    if (q.has('ssd')) state.minSsdGb = num('ssd', 0);
    if (q.get('rt') === '1') state.rayTracing = true;
    if (q.get('cuda') === '0') state.preferCuda = false;
    if (q.get('wifi') === '1') state.needWifi = true;
    if (q.get('quiet') === '1') state.quietPriority = true;
    if (q.get('incd') === '1') state.includeDelivery = true;
  };

  const buildShareUrl = () => {
    const q = new URLSearchParams();
    q.set('b', String(state.budget));
    q.set('p', state.profile);
    if (state.profile === 'gaming' || state.profile === 'all_round') q.set('r', state.resolution);
    if (state.profile === 'gaming' && state.targetHz !== 144) q.set('hz', String(state.targetHz));
    if (state.profile === 'gaming' && state.gameGenre !== 'mixed') q.set('g', state.gameGenre);
    if (state.profile === 'local_ai' && state.aiFocus !== 'llm') q.set('aif', state.aiFocus);
    if (state.profile === 'workstation' && state.workFocus !== 'video') q.set('wf', state.workFocus);
    if (state.profile === 'office' && state.officeFocus !== 'compact') q.set('of', state.officeFocus);
    if (state.storeFilter !== 'all') q.set('s', state.storeFilter);
    if (state.city !== 'kamensk') q.set('c', state.city);
    if (state.activeMode !== 'value') q.set('m', state.activeMode);
    if (state.cpuBrand !== 'any') q.set('cb', state.cpuBrand);
    if (state.gpuBrand !== 'any') q.set('gb', state.gpuBrand);
    if (state.ramTypePref !== 'any') q.set('ramt', state.ramTypePref);
    if (state.formFactorPref !== 'any') q.set('ff', state.formFactorPref);
    if (state.coolerPref !== 'any') q.set('cool', state.coolerPref);
    if (state.rayTracing) q.set('rt', '1');
    if (!state.preferCuda) q.set('cuda', '0');
    if (state.minVramGb > 0) q.set('vram', String(state.minVramGb));
    if (state.minRamGb > 0) q.set('ramg', String(state.minRamGb));
    if (state.minSsdGb > 0) q.set('ssd', String(state.minSsdGb));
    if (state.needWifi) q.set('wifi', '1');
    if (state.quietPriority) q.set('quiet', '1');
    if (state.includeDelivery) q.set('incd', '1');
    return `${window.location.origin}${window.location.pathname}?${q.toString()}`;
  };

  const syncUrlSilently = () => {
    try {
      window.history.replaceState(null, '', buildShareUrl());
    } catch {
      // ignore
    }
  };

  // ---------- Active Build & Effective Offer Resolution ----------

  const getActiveBuild = () => {
    if (state.customBuild) return state.customBuild;
    if (!state.builds) return null;
    return state.builds[state.activeMode] || state.builds.value || null;
  };

  const getEffectivePartOffer = (cat, part) => {
    if (!part) return null;
    const offers = Array.isArray(part.offers) ? part.offers : [];
    const overrideSid = state.selectedOffers[cat];
    if (overrideSid) {
      const match = offers.find((o) => o.store_id === overrideSid && o.in_stock !== false);
      if (match) return match;
    }
    return {
      store_id: part.store_id,
      store_name: part.store,
      price: part.price,
      url: part.url,
      raw_title: part.raw_title || part.name,
      image_url: part.image_url,
      verified_at: part.verified_at,
    };
  };

  const getEffectiveDelivery = (build) => state.overrideDelivery || build?.delivery || null;

  const computeEffectiveTotals = (build) => {
    let total = 0;
    let savings = 0;
    let count = 0;
    let oldestVerified = 0;
    const byStore = new Map();

    for (const cat of CATEGORY_ORDER) {
      const part = build.parts?.[cat];
      if (!part) continue;
      count += 1;
      const eff = getEffectivePartOffer(cat, part);
      total += eff.price;
      const offers = Array.isArray(part.offers) ? part.offers : [];
      if (offers.length >= 2) {
        const maxPrice = Math.max(...offers.map((o) => o.price));
        savings += Math.max(0, maxPrice - eff.price);
      }
      if (eff.verified_at > 0 && (oldestVerified === 0 || eff.verified_at < oldestVerified)) {
        oldestVerified = eff.verified_at;
      }
      const sid = eff.store_id || 'store';
      if (!byStore.has(sid)) {
        byStore.set(sid, { store_id: sid, store_name: eff.store_name || sid, subtotal: 0, items: [] });
      }
      const grp = byStore.get(sid);
      grp.subtotal += eff.price;
      grp.items.push({ cat, part, offer: eff });
    }

    const deliv = getEffectiveDelivery(build);
    const deliveryCost = deliv ? Number(deliv.total_cost || 0) : 0;
    const grandTotal = total + deliveryCost;
    const effectiveCompare = state.includeDelivery ? grandTotal : total;
    const groups = [...byStore.values()].sort((a, b) => b.subtotal - a.subtotal);
    return {
      total,
      deliveryCost,
      grandTotal,
      budgetDiff: state.budget - effectiveCompare,
      savings,
      count,
      groups,
      delivery: deliv,
      oldestVerified,
    };
  };

  const recalcDeliveryForOverrides = async () => {
    const build = getActiveBuild();
    if (!build) return;
    const items = [];
    for (const cat of CATEGORY_ORDER) {
      const part = build.parts?.[cat];
      if (!part) continue;
      const eff = getEffectivePartOffer(cat, part);
      items.push({ store_id: eff.store_id, store_name: eff.store_name, category: cat, specs: part.specs });
    }
    try {
      const res = await fetch('/api/delivery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ city: state.city, items }),
      });
      const data = await res.json();
      if (data.ok && data.delivery) {
        state.overrideDelivery = data.delivery;
        renderActiveBuild();
      }
    } catch {
      // ignore transient network errors
    }
  };

  // ---------- Spec Pill Extraction ----------

  const getSpecPills = (cat, part) => {
    const s = part.specs || {};
    if (cat === 'cpu') {
      return [
        s.socket,
        s.cores ? `${s.cores} ядер / ${s.threads || s.cores} пот.` : null,
        s.pcie_gen ? `PCIe ${s.pcie_gen}.0` : null,
        s.pl2_tdp ? `до ${s.pl2_tdp} Вт` : null,
      ].filter(Boolean);
    }
    if (cat === 'gpu') {
      return [
        s.vram_gb ? `${s.vram_gb} ГБ VRAM` : null,
        s.mem_bw_gbs ? `${s.mem_bw_gbs} ГБ/с` : null,
        s.pcie_gen ? `PCIe ${s.pcie_gen}.0 x${s.pcie_lanes || 16}` : null,
        s.tdp ? `${s.tdp} Вт` : null,
        s.length_mm ? `${s.length_mm} мм` : null,
      ].filter(Boolean);
    }
    if (cat === 'mobo') {
      return [s.socket, s.ram_type, s.form_factor, s.pcie_gen ? `PCIe ${s.pcie_gen}.0` : null, s.has_wifi ? 'Wi-Fi' : null].filter(Boolean);
    }
    if (cat === 'ram') {
      return [
        s.gb ? `${s.gb} ГБ (${s.sticks || 2}×${Math.round(s.gb / (s.sticks || 2))})` : null,
        s.ram_type && s.mhz ? `${s.ram_type}-${s.mhz}` : null,
        s.cl ? `CL${s.cl}` : null,
      ].filter(Boolean);
    }
    if (cat === 'ssd') {
      return [
        s.gb ? (s.gb >= 1000 ? `${s.gb / 1000} ТБ` : `${s.gb} ГБ`) : null,
        s.pcie_gen ? `NVMe PCIe ${s.pcie_gen}.0` : null,
        s.read_mbs ? `${s.read_mbs} МБ/с` : null,
        s.tbw ? `${s.tbw} TBW` : null,
      ].filter(Boolean);
    }
    if (cat === 'psu') {
      return [s.wattage ? `${s.wattage} Вт` : null, s.efficiency, s.tier_label, s.has_12vhpwr ? 'ATX 3.1 / 12V-2x6' : null].filter(Boolean);
    }
    if (cat === 'cooler') {
      return [
        s.radiator_mm > 0 ? `СЖО ${s.radiator_mm} мм` : 'Воздух',
        s.tdp_rating ? `до ${s.tdp_rating} Вт` : null,
        s.noise_dba ? `${s.noise_dba} дБА` : null,
      ].filter(Boolean);
    }
    if (cat === 'case') {
      return [
        s.fans_included ? `${s.fans_included} вент.` : null,
        s.max_gpu_length_mm ? `GPU до ${s.max_gpu_length_mm} мм` : null,
        s.max_cooler_height_mm ? `Кулер до ${s.max_cooler_height_mm} мм` : null,
      ].filter(Boolean);
    }
    return [];
  };

  const buildExternalSearchLinks = (canonicalName) => {
    const q = encodeURIComponent(canonicalName);
    return [
      { label: 'Ozon', href: `https://www.ozon.ru/search/?text=${q}&from_global=true` },
      { label: 'DNS', href: `https://www.dns-shop.ru/search/?q=${q}` },
      { label: 'Яндекс Маркет', href: `https://market.yandex.ru/search?text=${q}` },
      { label: 'Ситилинк', href: `https://www.citilink.ru/search/?text=${q}` },
      { label: 'Авито', href: `https://www.avito.ru/rossiya?q=${q}` },
    ];
  };

  // ---------- City Badge Update ----------

  const updateCityDisplay = (cityMeta) => {
    if (!cityMeta) return;
    state.selectedCityMeta = cityMeta;
    const est = cityMeta.delivery_estimate || {};
    $('header-city-name').textContent = cityMeta.name;
    $('sidebar-city-name').textContent = cityMeta.name;
    const localStores = Array.isArray(est.local_pickup_stores) ? est.local_pickup_stores : [];
    const regionBase = cityMeta.region || cityMeta.district || 'Россия';
    $('sidebar-city-region').textContent =
      localStores.length && !est.pickup_free
        ? `${regionBase} · самовывоз 0 ₽: ${localStores.join(', ')}`
        : regionBase;
    if (est.pickup_free) {
      const cCost = est.courier_cost ? `курьер ~${fmtPrice(est.courier_cost)}` : 'курьер от 450 ₽';
      $('sidebar-city-cost').textContent = `Самовывоз 0 ₽`;
      $('sidebar-city-days').textContent = `${cCost} · ${est.days_label || '1–2 дн.'}`;
    } else {
      $('sidebar-city-cost').textContent = `ПВЗ ~${fmtPrice(est.estimated_cost_1_store || 0)}`;
      $('sidebar-city-days').textContent = est.days_label || '';
    }
  };

  // ---------- Sync Controls UI ----------

  const countActiveAdvancedFilters = () => {
    let n = 0;
    if (state.cpuBrand !== 'any') n++;
    if (state.gpuBrand !== 'any') n++;
    if (state.ramTypePref !== 'any') n++;
    if (state.minRamGb > 0) n++;
    if (state.minSsdGb > 0) n++;
    if (state.formFactorPref !== 'any') n++;
    if (state.coolerPref !== 'any') n++;
    if (state.needWifi) n++;
    if (state.quietPriority) n++;
    return n;
  };

  const setRadioGroup = (selector, attr, val) => {
    document.querySelectorAll(selector).forEach((btn) => {
      const active = String(btn.dataset[attr]) === String(val);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
  };

  const syncControlsUI = () => {
    setRadioGroup('.profile-card', 'profile', state.profile);

    $('gaming-options').classList.toggle('is-hidden', state.profile !== 'gaming');
    $('ai-options').classList.toggle('is-hidden', state.profile !== 'local_ai');
    $('work-options').classList.toggle('is-hidden', state.profile !== 'workstation');
    $('office-options').classList.toggle('is-hidden', state.profile !== 'office');
    $('allround-options').classList.toggle('is-hidden', state.profile !== 'all_round');

    setRadioGroup('[data-res]', 'res', state.resolution);
    setRadioGroup('[data-hz]', 'hz', state.targetHz);
    setRadioGroup('[data-genre]', 'genre', state.gameGenre);
    setRadioGroup('[data-ai-focus]', 'aiFocus', state.aiFocus);
    setRadioGroup('[data-vram]', 'vram', state.minVramGb);
    setRadioGroup('[data-work-focus]', 'workFocus', state.workFocus);
    setRadioGroup('[data-office-focus]', 'officeFocus', state.officeFocus);

    setRadioGroup('[data-cpu-brand]', 'cpuBrand', state.cpuBrand);
    setRadioGroup('[data-gpu-brand]', 'gpuBrand', state.gpuBrand);
    setRadioGroup('[data-ram-type]', 'ramType', state.ramTypePref);
    setRadioGroup('[data-ff]', 'ff', state.formFactorPref);
    setRadioGroup('[data-cooler]', 'cooler', state.coolerPref);
    setRadioGroup('.store-chip', 'store', state.storeFilter);

    $('budget-input').value = String(state.budget);
    $('budget-slider').value = String(Math.min(450000, Math.max(50000, state.budget)));
    document.querySelectorAll('.preset-row .chip-btn').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.budget) === state.budget);
    });

    $('opt-rt').checked = state.rayTracing;
    $('opt-cuda').checked = state.preferCuda;
    $('opt-ram-gb').value = String(state.minRamGb);
    $('opt-ssd').value = String(state.minSsdGb);
    $('opt-wifi').checked = state.needWifi;
    $('opt-quiet').checked = state.quietPriority;
    $('opt-include-delivery').checked = state.includeDelivery;

    const advCnt = countActiveAdvancedFilters();
    const badge = $('adv-filter-badge');
    badge.textContent = String(advCnt);
    badge.classList.toggle('is-hidden', advCnt === 0);
    $('reset-filters-btn').classList.toggle('is-hidden', advCnt === 0);

    const pinCount = Object.keys(state.pinnedIds).length;
    $('pinned-bar').classList.toggle('is-hidden', pinCount === 0);
    if (pinCount > 0) $('pinned-bar-title').textContent = `Закреплено позиций: ${pinCount}`;
  };

  // ---------- Render Meta ----------

  const renderMeta = (meta) => {
    state.meta = meta;
    state.popularCities = meta.cities || [];
    if (!state.cityExplicit && meta.detected_city?.id) {
      state.city = meta.detected_city.id;
      updateCityDisplay(meta.detected_city);
    } else if (meta.selected_city) {
      updateCityDisplay(meta.selected_city);
    }
    if (meta.total_cities) {
      $('total-cities-hint').textContent = `${meta.total_cities.toLocaleString('ru-RU')} города`;
    }

    const stores = (meta.stores || []).filter((s) => s.in_stock_models > 0);
    const totalModels = meta.pc_in_stock || meta.total_in_stock || 0;
    const listEl = $('store-filter-list');
    listEl.innerHTML = [
      `<button type="button" class="store-chip ${state.storeFilter === 'all' ? 'is-active' : ''}" data-store="all" role="radio" aria-checked="${state.storeFilter === 'all'}">
        <span>Все магазины</span>
        <span class="store-chip-meta">${totalModels}</span>
      </button>`,
      ...stores.map(
        (s) =>
          `<button type="button" class="store-chip ${state.storeFilter === s.id ? 'is-active' : ''}" data-store="${esc(s.id)}" role="radio" aria-checked="${state.storeFilter === s.id}">
            <span>${esc(s.name)}</span>
            <span class="store-chip-meta">${s.in_stock_models}</span>
          </button>`
      ),
    ].join('');

    const verifiedAt = meta.last_sync?.verified_at || Math.max(0, ...stores.map((s) => s.verified_at || 0));
    const storeWord = stores.length === 1 ? 'магазин' : stores.length <= 4 ? 'магазина' : 'магазинов';
    $('header-sync-label').innerHTML = `${stores.length} ${storeWord}<span class="hide-xs"> · ${esc(formatTimestamp(verifiedAt))}</span>`;
    const catBadge = $('nav-catalog-count');
    if (catBadge && meta.total_in_stock) catBadge.textContent = String(meta.total_in_stock);
  };

  // ---------- Render Variants Strip ----------

  const buildVariantSnippet = (build) => {
    if (!build) return 'Нет варианта';
    const bm = build.benchmarks || {};
    if (state.profile === 'gaming' || state.profile === 'all_round') {
      const fps = bm.summary_fps?.[state.resolution]?.geomean_fps;
      if (fps) return `~${fps} FPS в ${fmtRes(state.resolution)} · ${build.parts?.gpu?.name || 'iGPU'}`;
    } else if (state.profile === 'local_ai') {
      const llm8 = (bm.llm_benchmarks || [])[0];
      const vram = build.parts?.gpu?.specs?.vram_gb;
      if (llm8 && vram) return `${vram} ГБ VRAM · ${llm8.tok_s} tok/s (8B)`;
    } else if (state.profile === 'workstation') {
      const cb = bm.synthetics?.cinebench_r24_mc;
      if (cb) return `CB R24: ${cb} · ${build.parts?.cpu?.name || ''}`;
    }
    return build.parts?.cpu?.name || build.mode_subtitle;
  };

  const renderVariants = () => {
    const modes = ['value', 'max_perf', 'quiet_upgrade'];
    for (const m of modes) {
      const b = state.builds?.[m];
      const card = document.querySelector(`.variant-card[data-mode="${m}"]`);
      if (!card) continue;
      const active = !state.customBuild && state.activeMode === m;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-selected', String(active));

      if (b) {
        const displayPrice = state.includeDelivery ? b.total_price + (b.delivery?.total_cost || 0) : b.total_price;
        $(`var-price-${m}`).textContent = fmtPrice(displayPrice);
        $(`var-bal-${m}`).textContent = `Баланс ${Math.round(b.diagnostics?.balance_index || 0)}`;
        $(`var-meta-${m}`).textContent = buildVariantSnippet(b);
      } else {
        $(`var-price-${m}`).textContent = '—';
        $(`var-bal-${m}`).textContent = '—';
        $(`var-meta-${m}`).textContent = 'Нет данных';
      }
    }
    $('open-compare-btn').disabled = !state.builds;
  };

  // ---------- Render Active Build ----------

  const attachThumbFallback = (container) => {
    container.querySelectorAll('img.part-thumb-img').forEach((img) => {
      img.addEventListener(
        'error',
        () => {
          img.classList.add('is-hidden');
          const fb = img.nextElementSibling;
          if (fb) fb.classList.remove('is-hidden');
        },
        { once: true }
      );
    });
  };

  const renderActiveBuild = () => {
    const build = getActiveBuild();
    if (!build) return;

    $('empty-state').classList.add('is-hidden');
    $('build-content').classList.remove('is-hidden');
    $('custom-banner').classList.toggle('is-hidden', !state.customBuild);

    const eff = computeEffectiveTotals(build);
    $('cart-count-badge').textContent = String(eff.count);

    // 1. Hero Card
    $('hero-mode-subtitle').textContent = state.customBuild
      ? 'Своя конфигурация с живой проверкой совместимости и доставки'
      : build.mode_subtitle;
    $('hero-total-price').textContent = fmtPrice(eff.total);

    const deltaEl = $('hero-budget-delta');
    const budgetTag = state.includeDelivery ? 'с доставкой ' : '';
    if (eff.budgetDiff >= 0) {
      deltaEl.textContent = `В бюджете ${budgetTag}(−${fmtPrice(eff.budgetDiff)})`;
      deltaEl.className = 'budget-delta-pill is-under';
    } else {
      deltaEl.textContent = `Выше бюджета ${budgetTag}(+${fmtPrice(Math.abs(eff.budgetDiff))})`;
      deltaEl.className = 'budget-delta-pill is-over';
    }

    // Delivery strip inside Hero
    const deliv = eff.delivery;
    if (deliv) {
      const cityName = deliv.city?.name || state.selectedCityMeta?.name || '';
      const shipText = deliv.pickup_free
        ? `Самовывоз в г. ${cityName}: 0 ₽ (курьер от 450 ₽)`
        : `Доставка в г. ${cityName}: ~${fmtPrice(deliv.total_cost)} (${deliv.store_shipments_count} отпр., ${deliv.total_weight_kg} кг, ${deliv.days_label})`;
      const grandHtml = deliv.pickup_free
        ? ''
        : `<span class="hero-delivery-grand">Итого с доставкой: ${fmtPrice(eff.grandTotal)}</span>`;
      const splitWarn =
        deliv.extra_multi_store_shipping > 0
          ? `<span class="hero-delivery-warn">Разделение на ${deliv.store_shipments_count} маг. добавляет +${fmtPrice(deliv.extra_multi_store_shipping)} к доставке</span>`
          : '';
      $('hero-delivery-strip').innerHTML = `<span>${esc(shipText)}</span>${grandHtml}${splitWarn}`;
    } else {
      $('hero-delivery-strip').innerHTML = '';
    }

    const storeNames = eff.groups.map((g) => `${g.store_name} (${g.items.length})`).join(', ');
    const facts = [];
    if (eff.savings > 0) {
      facts.push(`<span class="hero-fact-savings">Экономия на сравнении магазинов: ${fmtPrice(eff.savings)}</span>`);
    }
    facts.push(`<span>Магазины: ${esc(storeNames)}</span>`);
    if (build.diagnostics?.performance_estimate) {
      facts.push(`<span>${esc(build.diagnostics.performance_estimate)}</span>`);
    }
    $('hero-facts').innerHTML = facts.join('');

    // Stacked Budget Bar
    const barSegs = [];
    const legendItems = [];
    for (const cat of CATEGORY_ORDER) {
      const part = build.parts?.[cat];
      if (!part) continue;
      const pOffer = getEffectivePartOffer(cat, part);
      const pct = eff.total > 0 ? (pOffer.price / eff.total) * 100 : 0;
      const meta = CATEGORY_META[cat];
      barSegs.push(
        `<div class="stacked-seg" style="flex-grow:${pct.toFixed(2)};background:${meta.color}" title="${esc(meta.label)}: ${fmtPrice(pOffer.price)} (${pct.toFixed(0)}%)"></div>`
      );
      if (pct >= 3.5) {
        legendItems.push(
          `<span class="legend-item"><span class="legend-dot" style="background:${meta.color}"></span>${esc(meta.short)} ${Math.round(pct)}%</span>`
        );
      }
    }
    $('budget-stacked-bar').innerHTML = barSegs.join('');
    $('budget-stacked-legend').innerHTML = legendItems.join('');

    // 2. Compatibility Issues
    const diag = build.diagnostics || {};
    const errors = diag.errors || [];
    const warnings = diag.warnings || [];
    const issuesEl = $('issues-container');
    if (errors.length || warnings.length) {
      issuesEl.classList.remove('is-hidden');
      issuesEl.innerHTML = [
        ...errors.map(
          (e) => `<div class="issue-card is-error">
            <div class="issue-title">Несовместимость: ${esc(e.title)}</div>
            <div class="issue-detail">${esc(e.detail)}</div>
          </div>`
        ),
        ...warnings.map(
          (w) => `<div class="issue-card is-warning">
            <div class="issue-title">Обратите внимание: ${esc(w.title)}</div>
            <div class="issue-detail">${esc(w.detail)}</div>
          </div>`
        ),
      ].join('');
    } else {
      issuesEl.classList.add('is-hidden');
      issuesEl.innerHTML = '';
    }

    // 3. Health, Power & Acoustics
    const bal = Math.round(diag.balance_index || 0);
    const balBadge = $('health-balance-badge');
    balBadge.textContent = `Баланс ${bal} / 100`;
    balBadge.className = `health-score-badge${errors.length ? ' is-err' : warnings.length || bal < 80 ? ' is-warn' : ''}`;

    const pw = build.power_profile || {};
    $('health-power-badge').textContent = pw.load_w
      ? `~${pw.load_w} Вт в нагрузке · ${pw.noise_dba} дБА (${pw.noise_label}) · ~${pw.monthly_rub} ₽/мес`
      : '—';

    const healthCells = [
      { label: 'Связка CPU / GPU', val: diag.cpu_gpu_status || '—' },
      {
        label: 'Питание (БП)',
        val: `~${diag.peak_power_w || 0} / ${diag.psu_wattage_w || 0} Вт (${diag.psu_load_pct || 0}%) · ${diag.psu_tier_label || ''}`,
      },
      { label: 'Питание платы (VRM)', val: diag.vrm_status || '—' },
      { label: 'Охлаждение CPU', val: diag.cooler_status || '—' },
      { label: 'Память и PCIe', val: `${diag.ram_status || ''} · ${diag.pcie_status || ''}` },
      { label: 'Корпус и габариты', val: `${diag.airflow_status || ''} · ${diag.clearance_status || ''}` },
    ];
    $('health-grid').innerHTML = healthCells
      .map(
        (c) => `<div class="health-cell">
          <div class="health-cell-label">${esc(c.label)}</div>
          <div class="health-cell-val">${esc(c.val)}</div>
        </div>`
      )
      .join('');

    // 4. Verified Timestamp
    $('parts-verified-stamp').textContent = `Цены проверены: ${formatTimestamp(eff.oldestVerified)}`;

    // 5. Store-Grade Component Rows
    const partsHtml = CATEGORY_ORDER.map((cat) => {
      const part = build.parts?.[cat];
      const meta = CATEGORY_META[cat];
      if (!part) {
        return `<article class="part-row">
          <div class="part-thumb-box"><span class="part-thumb-fallback">${CATEGORY_ICONS[cat]}</span></div>
          <div class="part-info">
            <div class="part-cat-line"><span class="part-cat-tag">${esc(meta.label)}</span></div>
            <div class="part-title-link">Используется встроенная графика процессора (iGPU)</div>
            <p class="part-reason">${esc(build.part_reasons?.[cat] || 'Для офисных задач дискретная видеокарта не требуется.')}</p>
          </div>
          <div class="part-action-col">
            <div class="part-price-main">0 ₽</div>
            <div class="part-btn-row">
              <button type="button" class="row-tool-btn" data-swap-cat="${cat}">Добавить GPU</button>
            </div>
          </div>
        </article>`;
      }

      const effOffer = getEffectivePartOffer(cat, part);
      const isPinned = state.pinnedIds[cat] === part.id;
      const offers = Array.isArray(part.offers) ? part.offers : [];
      const specs = getSpecPills(cat, part);
      const reason = build.part_reasons?.[cat] || '';
      const displayTitle = effOffer.raw_title || part.name;
      const thumbUrl = effOffer.image_url || part.image_url || '';

      const thumbHtml = thumbUrl
        ? `<img class="part-thumb-img" src="${esc(thumbUrl)}" alt="${esc(part.name)}" width="56" height="56" referrerpolicy="no-referrer">
           <span class="part-thumb-fallback is-hidden">${CATEGORY_ICONS[cat]}</span>`
        : `<span class="part-thumb-fallback">${CATEGORY_ICONS[cat]}</span>`;

      const offersBtnsHtml = offers
        .map((o) => {
          const isSel = o.store_id === effOffer.store_id;
          return `<button type="button" class="offer-btn ${isSel ? 'is-selected' : ''}" data-select-offer-cat="${cat}" data-select-offer-store="${esc(o.store_id)}" title="Выбрать магазин ${esc(o.store_name)}">
            <span>${esc(o.store_name)}</span>
            <span class="offer-btn-price">${fmtPrice(o.price)}</span>
          </button>`;
        })
        .join('');

      const extLinksHtml = buildExternalSearchLinks(part.name)
        .map((l) => `<a class="ext-link" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`)
        .join(' · ');

      return `<article class="part-row ${isPinned ? 'is-pinned' : ''}" data-cat="${cat}">
        <div class="part-thumb-box">${thumbHtml}</div>

        <div class="part-info">
          <div class="part-cat-line">
            <span class="part-cat-tag">${esc(meta.label)}</span>
            <span class="part-canonical-tag">${esc(part.name)}</span>
            ${isPinned ? '<span class="part-pin-badge">Закреплено</span>' : ''}
          </div>

          <a class="part-title-link" href="${esc(effOffer.url)}" target="_blank" rel="noopener noreferrer">${esc(displayTitle)}</a>

          <div class="part-specs-line">
            ${specs.map((sp) => `<span class="spec-pill">${esc(sp)}</span>`).join('')}
          </div>

          ${reason ? `<p class="part-reason">${esc(reason)}</p>` : ''}

          <div class="part-offers-strip">
            ${offersBtnsHtml}
            <span class="ext-compare-group">
              <span>Сравнить:</span>
              ${extLinksHtml}
            </span>
          </div>
        </div>

        <div class="part-action-col">
          <div>
            <div class="part-price-main">${fmtPrice(effOffer.price)}</div>
            <div class="part-store-status">В наличии · ${esc(effOffer.store_name)}</div>
          </div>

          <div class="part-btn-row">
            <a class="buy-link-btn" href="${esc(effOffer.url)}" target="_blank" rel="noopener noreferrer">
              <span>Купить</span>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                <path d="M7 17 17 7M7 7h10v10"/>
              </svg>
            </a>
            <button type="button" class="row-tool-btn" data-swap-cat="${cat}" title="Заменить модель">Заменить</button>
            <button type="button" class="row-tool-btn" data-open-map-item="${esc(part.id)}" title="Показать магазины и цены на карте города">На карте</button>
            <button type="button" class="row-tool-btn" data-open-history="${esc(part.id)}" title="Карточка, график цены и Снайпер">График</button>
            <button type="button" class="row-tool-btn" data-toggle-compare="${esc(part.id)}" title="Добавить в сравнение">Сравнить</button>
            <button type="button" class="row-tool-btn ${isPinned ? 'is-pinned' : ''}" data-pin-cat="${cat}" data-pin-id="${esc(part.id)}" aria-label="${isPinned ? 'Открепить' : 'Закрепить'} ${esc(meta.label)}" title="${isPinned ? 'Открепить деталь' : 'Закрепить и пересчитать сборку вокруг неё'}">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                ${
                  isPinned
                    ? '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'
                    : '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>'
                }
              </svg>
            </button>
          </div>
        </div>
      </article>`;
    }).join('');

    const partsEl = $('parts-list');
    partsEl.innerHTML = partsHtml;
    attachThumbFallback(partsEl);

    // 6. Benchmarks
    renderBenchmarks(build);
  };

  // ---------- Render Benchmarks ----------

  const renderBenchmarks = (build) => {
    const bm = build.benchmarks;
    if (!bm) return;

    document.querySelectorAll('.perf-tab').forEach((btn) => {
      const active = btn.dataset.perfTab === state.perfTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('perf-panel-games').classList.toggle('is-hidden', state.perfTab !== 'games');
    $('perf-panel-llm').classList.toggle('is-hidden', state.perfTab !== 'llm');
    $('perf-panel-synth').classList.toggle('is-hidden', state.perfTab !== 'synth');

    document.querySelectorAll('[data-bench-res]').forEach((btn) => {
      const active = btn.dataset.benchRes === state.benchRes;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    const games = bm.games_by_res?.[state.benchRes] || [];
    const summary = bm.summary_fps?.[state.benchRes] || {};
    $('fps-summary-pills').innerHTML = summary.geomean_fps
      ? `<span class="metric-pill">Среднее: ${summary.geomean_fps} FPS</span>
         <span class="metric-pill">1% Low: ${summary.geomean_1pct} FPS</span>`
      : '';

    $('fps-tbody').innerHTML = games
      .map((g) => {
        const displayFps = state.benchUpscale ? g.upscaled_fps : g.avg_fps;
        const labelFps = state.benchUpscale ? `~${g.upscaled_fps} FPS` : `${g.fps_range} FPS`;
        const fillPct = Math.min(100, Math.round((displayFps / 240) * 100));
        const fillCls = displayFps >= 90 ? 'is-high' : displayFps >= 55 ? 'is-mid' : 'is-low';
        const tagCls = g.vram_clipped ? 'is-err' : g.bottleneck.includes('CPU') ? 'is-warn' : 'is-ok';

        return `<tr>
          <td>
            <div class="game-name">${esc(g.name)}</div>
            <div class="game-preset">${esc(g.preset)}</div>
          </td>
          <td>
            <div class="fps-bar-cell">
              <span class="fps-val-mono">${esc(labelFps)}</span>
              <div class="fps-bar-track"><div class="fps-bar-fill ${fillCls}" style="width:${fillPct}%"></div></div>
            </div>
          </td>
          <td><span class="fps-val-mono">${g.low_1pct} FPS</span></td>
          <td><span class="status-tag ${tagCls}">${esc(g.bottleneck)}</span></td>
        </tr>`;
      })
      .join('');

    const sdxl = bm.synthetics?.sdxl_speed || '—';
    $('llm-sdxl-strip').innerHTML = `<strong>Генерация изображений (SDXL 1024×1024):</strong><span>${esc(sdxl)}</span>`;

    $('llm-grid').innerHTML = (bm.llm_benchmarks || [])
      .map((m) => {
        const cls = m.fit_level === 'full' ? 'is-ok' : m.fit_level === 'partial' ? 'is-warn' : 'is-err';
        return `<div class="bench-tile">
          <div class="bench-tile-top">
            <span class="bench-tile-name">${esc(m.model)}</span>
            <span class="bench-tile-val">${m.tok_s} tok/s</span>
          </div>
          <div><span class="status-tag ${cls}">${esc(m.status)}</span></div>
        </div>`;
      })
      .join('');

    const syn = bm.synthetics || {};
    const tiles = [
      { name: '3DMark Time Spy (Общий)', val: (syn.timespy_combined || 0).toLocaleString('ru-RU'), sub: 'Комплексный индекс игровой графики и CPU' },
      { name: '3DMark Time Spy GPU / CPU', val: `${(syn.timespy_gpu || 0).toLocaleString('ru-RU')} / ${(syn.timespy_cpu || 0).toLocaleString('ru-RU')}`, sub: 'Раздельная оценка видеокарты и процессора' },
      { name: 'Cinebench R24 (Multi / Single)', val: `${syn.cinebench_r24_mc || 0} / ${syn.cinebench_r24_sc || 0}`, sub: 'Рендеринг CPU в многопотоке и на одно ядро' },
      { name: 'Blender OpenData GPU', val: (syn.blender_gpu || 0).toLocaleString('ru-RU'), sub: 'Рендеринг сцен Cycles на видеокарте' },
    ];
    $('synth-grid').innerHTML = tiles
      .map(
        (t) => `<div class="bench-tile">
          <div class="bench-tile-top">
            <span class="bench-tile-name">${esc(t.name)}</span>
            <span class="bench-tile-val">${esc(t.val)}</span>
          </div>
          <div class="game-preset">${esc(t.sub)}</div>
        </div>`
      )
      .join('');

    $('methodology-note').textContent = bm.methodology || '';
  };

  // ---------- API Calls ----------

  const buildRequestPayload = () => ({
    budget: state.budget,
    profile: state.profile,
    resolution: state.resolution,
    target_hz: state.targetHz,
    game_genre: state.gameGenre,
    ai_focus: state.aiFocus,
    work_focus: state.workFocus,
    office_focus: state.officeFocus,
    city: state.city,
    store_filter: state.storeFilter,
    prefer_cuda: state.preferCuda,
    ray_tracing: state.rayTracing,
    min_vram_gb: state.minVramGb,
    min_ram_gb: state.minRamGb,
    min_ssd_gb: state.minSsdGb,
    cpu_brand: state.cpuBrand,
    gpu_brand: state.gpuBrand,
    ram_type_pref: state.ramTypePref,
    form_factor_pref: state.formFactorPref,
    cooler_pref: state.coolerPref,
    need_wifi: state.needWifi,
    quiet_priority: state.quietPriority,
    include_delivery: state.includeDelivery,
    pinned_ids: state.pinnedIds,
  });

  const fetchMeta = async () => {
    const cityArg = state.cityExplicit ? state.city : 'auto';
    const res = await fetch(`/api/meta?city=${encodeURIComponent(cityArg)}&store_filter=all`);
    const data = await res.json();
    if (data.ok) renderMeta(data);
  };

  const fetchRecommendations = async () => {
    if (state.recommendAbort) state.recommendAbort.abort();
    const ctrl = new AbortController();
    state.recommendAbort = ctrl;

    const ws = document.querySelector('.workspace');
    ws.classList.add('is-loading');

    try {
      const res = await fetch('/api/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRequestPayload()),
        signal: ctrl.signal,
      });
      const data = await res.json();
      ws.classList.remove('is-loading');

      if (data.meta?.city) updateCityDisplay(data.meta.city);

      if (!data.ok) {
        state.builds = null;
        state.customBuild = null;
        state.overrideDelivery = null;
        $('build-content').classList.add('is-hidden');
        $('custom-banner').classList.add('is-hidden');
        $('empty-state').classList.remove('is-hidden');
        $('empty-desc').textContent = data.error || 'Попробуйте увеличить бюджет или ослабить часть фильтров.';
        $('empty-relax-store-btn').classList.toggle('is-hidden', state.storeFilter === 'all');
        $('empty-reset-filters-btn').classList.toggle('is-hidden', countActiveAdvancedFilters() === 0 && Object.keys(state.pinnedIds).length === 0);
        renderVariants();
        return;
      }

      state.builds = data.builds;
      state.customBuild = null;
      state.selectedOffers = {};
      state.overrideDelivery = null;

      if (state.profile === 'local_ai' && state.perfTab === 'games') state.perfTab = 'llm';
      else if ((state.profile === 'gaming' || state.profile === 'all_round') && state.perfTab === 'llm') state.perfTab = 'games';

      renderVariants();
      renderActiveBuild();
      syncUrlSilently();
    } catch (err) {
      if (err.name !== 'AbortError') {
        ws.classList.remove('is-loading');
        showToast('Ошибка связи с локальным сервером');
      }
    }
  };

  const scheduleRecommend = (immediate = false) => {
    clearTimeout(state.debounceTimer);
    if (immediate) fetchRecommendations();
    else state.debounceTimer = setTimeout(fetchRecommendations, 140);
  };

  const evaluatePartIds = async (partIds, toastMsg = 'Деталь заменена, совместимость проверена') => {
    const res = await fetch('/api/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request: buildRequestPayload(), part_ids: partIds }),
    });
    const data = await res.json();
    if (data.ok && data.build) {
      if (data.meta?.city) updateCityDisplay(data.meta.city);
      state.customBuild = data.build;
      state.overrideDelivery = null;
      renderVariants();
      renderActiveBuild();
      if (toastMsg) showToast(toastMsg);
    }
  };

  const evaluateCustomSwap = async (cat, newPartId) => {
    const base = getActiveBuild();
    if (!base) return;
    const partIds = {};
    for (const c of CATEGORY_ORDER) partIds[c] = base.parts?.[c]?.id || null;
    partIds[cat] = newPartId;
    delete state.selectedOffers[cat];
    await evaluatePartIds(partIds);
  };

  // ---------- Dialog 1: All-Russia City Picker ----------

  const renderCityResults = (cities) => {
    const listEl = $('city-results-list');
    if (!cities.length) {
      listEl.innerHTML = '<p class="field-hint">Город не найден. Попробуйте ввести часть названия города или области.</p>';
      return;
    }
    listEl.innerHTML = cities
      .map((c) => {
        const est = c.delivery_estimate || {};
        const localStores = Array.isArray(est.local_pickup_stores) ? est.local_pickup_stores : [];
        const costTxt = est.pickup_free
          ? `Самовывоз 0 ₽ · курьер ~${fmtPrice(est.courier_cost || 750)}`
          : localStores.length
            ? `Самовывоз 0 ₽ (${localStores[0]}) · ПВЗ ~${fmtPrice(est.estimated_cost_1_store || 0)}`
            : `ПВЗ ~${fmtPrice(est.estimated_cost_1_store || 0)}`;
        const distTxt = est.distance_km ? `${est.distance_km.toLocaleString('ru-RU')} км от складов` : 'Склады в городе';
        const isSel = c.id === state.city;
        return `<button type="button" class="city-result-row ${isSel ? 'is-selected' : ''}" data-pick-city-id="${esc(c.id)}">
          <div class="city-picker-main">
            <span class="city-picker-name">${esc(c.name)}</span>
            <span class="city-picker-region">${esc(c.region || '')} · ${esc(distTxt)}</span>
          </div>
          <div class="city-picker-right">
            <span class="city-picker-cost">${esc(costTxt)}</span>
            <span class="city-picker-days">${esc(est.days_label || '')}</span>
          </div>
        </button>`;
      })
      .join('');
  };

  const queryCities = async (q) => {
    const res = await fetch(`/api/cities?q=${encodeURIComponent(q)}&limit=30`);
    const data = await res.json();
    if (data.ok) renderCityResults(data.cities || []);
  };

  const openCityDialog = () => {
    $('city-search-input').value = '';
    const quickIds = ['moscow', 'spb', 'ekb', 'kamensk', 'novosibirsk', 'kazan', 'sochi', 'vladivostok', 'kaliningrad'];
    const pops = state.popularCities.filter((c) => quickIds.includes(c.id));
    $('popular-cities-chips').innerHTML = pops
      .map(
        (c) => `<button type="button" class="store-chip ${c.id === state.city ? 'is-active' : ''}" data-pick-city-id="${esc(c.id)}">${esc(c.name)}</button>`
      )
      .join('');
    renderCityResults(state.popularCities);
    $('city-dialog').showModal();
    $('city-search-input').focus();
  };

  const selectCity = async (cityId) => {
    state.city = cityId;
    state.cityExplicit = true;
    try {
      localStorage.setItem('konfig_city', cityId);
    } catch {
      // ignore
    }
    state.overrideDelivery = null;
    $('city-dialog').close();
    if (state.customBuild) {
      const partIds = {};
      for (const c of CATEGORY_ORDER) partIds[c] = state.customBuild.parts?.[c]?.id || null;
      await evaluatePartIds(partIds, 'Город изменён, доставка пересчитана');
    } else {
      await fetchRecommendations();
      showToast(`Доставка пересчитана для г. ${state.selectedCityMeta?.name || cityId}`);
    }
    syncUrlSilently();
    window.dispatchEvent(new CustomEvent('konfig:city-changed', { detail: { city: state.city, meta: state.selectedCityMeta } }));
  };

  // ---------- Dialog 2: Component Swap with Live Compatibility ----------

  const renderSwapList = () => {
    const build = getActiveBuild();
    const cat = state.swapCategory;
    const currentPart = build?.parts?.[cat] || null;
    const currentPrice = currentPart ? getEffectivePartOffer(cat, currentPart).price : 0;

    const query = $('swap-search-input').value.trim().toLowerCase();
    const sortMode = $('swap-sort-select').value;
    const onlyCompat = $('swap-only-compat').checked;

    let items = [...state.swapItems];
    if (onlyCompat) {
      items = items.filter((it) => !it.compat || it.compat.compatible || (currentPart && currentPart.id === it.id));
    }
    if (query) {
      items = items.filter((it) => {
        const hay = `${it.name} ${it.raw_title} ${it.brand} ${it.store} ${JSON.stringify(it.specs)}`.toLowerCase();
        return hay.includes(query);
      });
    }

    if (sortMode === 'price_asc') items.sort((a, b) => a.price - b.price);
    else if (sortMode === 'price_desc') items.sort((a, b) => b.price - a.price);
    else if (sortMode === 'tier_desc') items.sort((a, b) => b.tier - a.tier || a.price - b.price);

    const rows = [];
    if (cat === 'gpu' && state.profile === 'office') {
      rows.push(`<div class="swap-item ${!currentPart ? 'is-current' : ''}">
        <div class="swap-thumb">${CATEGORY_ICONS.gpu}</div>
        <div class="swap-meta">
          <div class="swap-name">Без дискретной видеокарты (встроенная графика iGPU)</div>
          <div class="swap-sub">Тихая и экономичная работа для офиса и браузера</div>
        </div>
        <div class="swap-right">
          <div class="swap-price">0 ₽</div>
          <button type="button" class="btn-secondary btn-sm" data-choose-swap="">Выбрать</button>
        </div>
      </div>`);
    }

    for (const it of items) {
      const isCur = currentPart && currentPart.id === it.id;
      const diff = it.price - currentPrice;
      const diffText = diff === 0 ? 'текущая цена' : diff < 0 ? `−${fmtPrice(Math.abs(diff))}` : `+${fmtPrice(diff)}`;
      const diffCls = diff < 0 ? 'is-cheaper' : 'is-pricier';
      const storeCount = (it.offers || []).length;
      const specsText = getSpecPills(cat, it).join(' · ');
      const cmp = it.compat || { status: 'ok', reason: 'Совместимо' };
      const cmpCls = cmp.status === 'error' ? 'is-err' : cmp.status === 'warning' ? 'is-warn' : 'is-ok';

      rows.push(`<div class="swap-item ${isCur ? 'is-current' : ''}">
        <div class="swap-thumb">
          ${
            it.image_url
              ? `<img class="part-thumb-img" src="${esc(it.image_url)}" alt="${esc(it.name)}" width="44" height="44" loading="lazy" referrerpolicy="no-referrer"><span class="part-thumb-fallback is-hidden">${CATEGORY_ICONS[cat]}</span>`
              : `<span class="part-thumb-fallback">${CATEGORY_ICONS[cat]}</span>`
          }
        </div>
        <div class="swap-meta">
          <div class="swap-name">
            ${esc(it.raw_title || it.name)}
            <span class="swap-compat-badge ${cmpCls}" title="${esc(cmp.detail || '')}">${esc(cmp.reason)}</span>
          </div>
          <div class="swap-sub">${esc(it.name)} · ${esc(specsText)} · ${esc(it.store)}${storeCount > 1 ? ` (+${storeCount - 1})` : ''}</div>
        </div>
        <div class="swap-right">
          <div class="swap-price">${fmtPrice(it.price)}</div>
          <div class="swap-delta ${diffCls}">${esc(diffText)}</div>
          <button type="button" class="${isCur ? 'btn-secondary' : 'btn-primary'} btn-sm" data-choose-swap="${esc(it.id)}" ${isCur ? 'disabled' : ''}>
            ${isCur ? 'Выбрано' : 'Выбрать'}
          </button>
        </div>
      </div>`);
    }

    const listEl = $('swap-list');
    listEl.innerHTML = rows.length
      ? rows.join('')
      : '<p class="field-hint">Нет подходящих моделей по фильтру. Попробуйте снять галочку «Только совместимые» или изменить запрос.</p>';
    attachThumbFallback(listEl);
  };

  const openSwapDialog = async (cat) => {
    const build = getActiveBuild();
    if (!build) return;
    state.swapCategory = cat;
    const meta = CATEGORY_META[cat];
    $('swap-dialog-title').textContent = `Замена: ${meta.label}`;
    $('swap-search-input').value = '';
    $('swap-only-compat').checked = true;
    $('swap-list').innerHTML = '<p class="field-hint">Проверяем совместимость всех моделей в наличии...</p>';
    $('swap-dialog').showModal();

    const partIds = {};
    for (const c of CATEGORY_ORDER) partIds[c] = build.parts?.[c]?.id || null;

    const res = await fetch('/api/swap-candidates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request: buildRequestPayload(), part_ids: partIds, category: cat }),
    });
    const data = await res.json();
    state.swapItems = data.ok ? data.items || [] : [];
    renderSwapList();
  };

  // ---------- Dialog 3: Side-by-Side 3-Variant Comparison ----------

  const openCompareDialog = () => {
    if (!state.builds) return;
    const modes = ['value', 'max_perf', 'quiet_upgrade'];
    const bs = modes.map((m) => state.builds[m]);

    const rowsSpec = [
      ...CATEGORY_ORDER.map((cat) => ({
        label: CATEGORY_META[cat].label,
        vals: bs.map((b) => (b?.parts?.[cat] ? `${b.parts[cat].name} (${fmtPrice(b.parts[cat].price)})` : 'Встроенная iGPU')),
        keys: bs.map((b) => b?.parts?.[cat]?.id || 'none'),
      })),
      {
        label: 'Комплектующие',
        vals: bs.map((b) => fmtPrice(b?.total_price || 0)),
        keys: bs.map((b) => b?.total_price),
      },
      {
        label: 'Доставка',
        vals: bs.map((b) => (b?.delivery?.pickup_free ? 'Самовывоз 0 ₽' : `~${fmtPrice(b?.delivery?.total_cost || 0)} (${b?.delivery?.store_shipments_count || 1} отпр.)`)),
        keys: bs.map((b) => b?.delivery?.total_cost),
      },
      {
        label: 'Итого с доставкой',
        vals: bs.map((b) => fmtPrice((b?.total_price || 0) + (b?.delivery?.total_cost || 0))),
        keys: bs.map((b) => (b?.total_price || 0) + (b?.delivery?.total_cost || 0)),
      },
      {
        label: `Игры (${fmtRes(state.resolution)})`,
        vals: bs.map((b) => {
          const s = b?.benchmarks?.summary_fps?.[state.resolution];
          return s ? `${s.geomean_fps} FPS (1% Low: ${s.geomean_1pct})` : '—';
        }),
        keys: bs.map((b) => b?.benchmarks?.summary_fps?.[state.resolution]?.geomean_fps),
      },
      {
        label: 'Нейросети (8B / 14B)',
        vals: bs.map((b) => {
          const l = b?.benchmarks?.llm_benchmarks || [];
          return l.length >= 2 ? `${l[0].tok_s} / ${l[1].tok_s} tok/s` : '—';
        }),
        keys: bs.map((b) => (b?.benchmarks?.llm_benchmarks || [])[0]?.tok_s),
      },
      {
        label: 'Питание и шум',
        vals: bs.map((b) => {
          const pw = b?.power_profile;
          return pw ? `~${pw.load_w} Вт · ${pw.noise_dba} дБА (${pw.noise_label})` : '—';
        }),
        keys: bs.map((b) => `${b?.power_profile?.load_w}|${b?.power_profile?.noise_dba}`),
      },
      {
        label: 'Баланс сборки',
        vals: bs.map((b) => `${Math.round(b?.diagnostics?.balance_index || 0)} / 100`),
        keys: bs.map((b) => Math.round(b?.diagnostics?.balance_index || 0)),
      },
    ];

    const thead = `<tr>
      <th>Параметр</th>
      ${bs
        .map(
          (b, i) => `<th>
            <div class="compare-col-head">
              <span>${esc(b?.mode_title || modes[i])}</span>
              <span class="compare-col-price">${fmtPrice(b?.total_price || 0)}</span>
              <button type="button" class="${!state.customBuild && state.activeMode === modes[i] ? 'btn-secondary' : 'btn-primary'} btn-sm" data-pick-compare-mode="${modes[i]}">
                ${!state.customBuild && state.activeMode === modes[i] ? 'Активен' : 'Выбрать'}
              </button>
            </div>
          </th>`
        )
        .join('')}
    </tr>`;

    const tbody = rowsSpec
      .map((r) => {
        const differs = new Set(r.keys).size > 1;
        return `<tr class="${differs ? 'compare-diff-row' : ''}">
          <td>${esc(r.label)}</td>
          ${r.vals.map((v) => `<td>${esc(v)}</td>`).join('')}
        </tr>`;
      })
      .join('');

    $('compare-dialog-body').innerHTML = `<div class="compare-table-wrap"><table class="data-table compare-table"><thead>${thead}</thead><tbody>${tbody}</tbody></table></div>`;
    $('compare-dialog').showModal();
  };

  // ---------- Dialog 4: Saved Builds (localStorage) ----------

  const loadSavedBuilds = () => {
    try {
      const raw = localStorage.getItem(SAVED_STORAGE_KEY);
      const parsed = JSON.parse(raw || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const persistSavedBuilds = (list) => {
    try {
      localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // ignore
    }
    $('saved-count-badge').textContent = String(list.length);
  };

  const renderSavedBuilds = () => {
    const list = loadSavedBuilds();
    $('saved-count-badge').textContent = String(list.length);
    const body = $('saved-builds-list');
    if (!list.length) {
      body.innerHTML = '<p class="field-hint">Пока нет сохранённых сборок. Нажмите «Сохранить текущую», чтобы зафиксировать конфигурацию.</p>';
      return;
    }
    body.innerHTML = list
      .map(
        (item) => `<div class="saved-card">
          <div class="saved-card-info">
            <div class="saved-card-title">${esc(item.title)}</div>
            <div class="saved-card-meta">${fmtPrice(item.total_price)} · ${esc(item.summary)} · ${esc(item.city_name)} · ${esc(item.date)}</div>
          </div>
          <div class="saved-card-actions">
            <button type="button" class="btn-primary btn-sm" data-load-saved="${esc(item.id)}">Открыть</button>
            <button type="button" class="btn-secondary btn-sm" data-del-saved="${esc(item.id)}">Удалить</button>
          </div>
        </div>`
      )
      .join('');
  };

  const openSavedDialog = () => {
    const build = getActiveBuild();
    const eff = build ? computeEffectiveTotals(build) : null;
    $('save-name-input').value = build
      ? `${PROFILE_LABELS[state.profile] || 'ПК'} · ${build.parts?.gpu?.name || build.parts?.cpu?.name || ''} (${fmtPrice(eff.total)})`
      : '';
    renderSavedBuilds();
    $('saved-dialog').showModal();
  };

  const saveCurrentBuild = (customTitle) => {
    const build = getActiveBuild();
    if (!build) return;
    const eff = computeEffectiveTotals(build);
    const partIds = {};
    for (const c of CATEGORY_ORDER) partIds[c] = build.parts?.[c]?.id || null;
    const list = loadSavedBuilds();
    const entry = {
      id: `sb_${Date.now()}`,
      title: (customTitle || '').trim() || `${PROFILE_LABELS[state.profile] || 'Сборка ПК'} (${fmtPrice(eff.total)})`,
      total_price: eff.total,
      city: state.city,
      city_name: state.selectedCityMeta?.name || state.city,
      profile: state.profile,
      budget: state.budget,
      summary: `${build.parts?.cpu?.name || ''} + ${build.parts?.gpu?.name || 'iGPU'}`,
      date: new Date().toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
      part_ids: partIds,
    };
    list.unshift(entry);
    persistSavedBuilds(list.slice(0, 30));
    renderSavedBuilds();
    showToast('Сборка сохранена');
  };

  // ---------- Dialog 5: Live Russian Stores & Sync ----------

  const renderStoresTable = (stores) => {
    $('stores-table-body').innerHTML = (stores || [])
      .map((s) => {
        const active = (s.in_stock_models || 0) > 0;
        const ratingHtml = s.rating ? `<span class="trust-stars">★ ${Number(s.rating).toFixed(1)}</span>` : '';
        const yearsHtml = s.years_on_market ? ` · ${s.years_on_market} лет на рынке` : '';
        const pickupCount = Array.isArray(s.pickup_cities) ? s.pickup_cities.length : 1;
        return `<tr>
          <td>
            <div class="game-name">${esc(s.name)} ${ratingHtml}</div>
            <div class="game-preset">${esc(s.domain || 'YML-фид')}${esc(yearsHtml)} · ${esc(s.warranty_note || 'Официальная гарантия')}</div>
          </td>
          <td>${esc(s.delivery || 'Доставка по РФ')}<div class="game-preset">Бесплатный самовывоз: ${pickupCount} ${pickupCount === 1 ? 'город' : pickupCount <= 4 ? 'города' : 'городов'}</div></td>
          <td><span class="fps-val-mono">${(s.in_stock_models || 0).toLocaleString('ru-RU')}</span></td>
          <td><span class="status-tag ${active ? 'is-ok' : 'is-warn'}">${active ? 'Активен · в наличии' : 'Нет позиций'}</span></td>
        </tr>`;
      })
      .join('');
  };

  const pollSyncStatus = async () => {
    const res = await fetch('/api/sync-live-status');
    const data = await res.json();
    if (!data.ok) return;

    renderStoresTable(data.stores);
    const dot = document.querySelector('.live-dot');
    const btn = $('trigger-live-sync-btn');
    const label = $('trigger-live-sync-label');

    if (data.running) {
      dot?.classList.add('is-syncing');
      btn.disabled = true;
      label.textContent = 'Обновляем витрины...';
      $('sync-modal-status').textContent = 'Идёт синхронизация CompDay, Регард, 28bit и ОЛДИ (~35 сек)';
      $('sync-modal-timestamp').textContent = 'Собираем реальные цены и прямые ссылки...';
      clearTimeout(state.syncPollTimer);
      state.syncPollTimer = setTimeout(pollSyncStatus, 1800);
    } else {
      dot?.classList.remove('is-syncing');
      btn.disabled = false;
      label.textContent = 'Обновить цены сейчас';
      const ts = data.last_sync?.verified_at || data.last_result?.verified_at;
      if (data.error) {
        $('sync-modal-status').textContent = `Ошибка обновления: ${data.error}`;
      } else if (data.last_result) {
        $('sync-modal-status').textContent = `Обновлено: ${data.last_result.total_verified_offers} предложений (${data.last_result.models_covered}/${data.last_result.total_models} моделей)`;
      } else {
        $('sync-modal-status').textContent = 'Все цены проверены и актуальны';
      }
      $('sync-modal-timestamp').textContent = `Последняя проверка: ${formatTimestamp(ts)}`;
      if (state.syncPollTimer) {
        clearTimeout(state.syncPollTimer);
        state.syncPollTimer = null;
        await fetchMeta();
        fetchRecommendations();
        showToast('Цены в магазинах успешно обновлены');
      }
    }
  };

  const openStoresDialog = async () => {
    $('stores-dialog').showModal();
    if (state.meta?.stores) renderStoresTable(state.meta.stores);
    pollSyncStatus();
    try {
      const r = await fetch('/api/yandex-status');
      const d = await r.json();
      if (d.ok && d.yandex) {
        const y = d.yandex;
        const pTxt = y.partner_api?.ok ? 'Подключён' : `HTTP ${y.partner_api?.code || '—'} (${y.partner_api?.detail || 'нет доступа'})`;
        const distTxt = y.distribution_api?.ok ? 'Подключён' : `HTTP ${y.distribution_api?.code || '—'} (${y.distribution_api?.detail || 'нет доступа'})`;
        $('yandex-status-box').innerHTML = `
          <div><strong>Токен в .env:</strong> ${y.configured ? `${esc(y.token_type)} (${esc(y.token_masked)})` : 'не задан'}</div>
          <div><strong>Partner API:</strong> ${esc(pTxt)}</div>
          <div><strong>Яндекс Дистрибуция:</strong> ${esc(distTxt)}</div>
          <div class="game-preset yandex-rec">${esc(y.recommendation || '')}</div>
        `;
      }
    } catch {
      $('yandex-status-box').textContent = 'Не удалось проверить статус Яндекс API.';
    }
  };

  // ---------- Dialog 6: Delivery-Aware Shopping List ----------

  const buildShoppingText = () => {
    const build = getActiveBuild();
    if (!build) return '';
    const eff = computeEffectiveTotals(build);
    const deliv = eff.delivery;
    const shipMap = new Map((deliv?.by_store || []).map((s) => [s.store_id, s]));
    const lines = [
      `КОНФИГ — Сборка ПК (${fmtPrice(eff.total)})`,
      deliv
        ? `Город доставки: ${deliv.city?.name} — ${deliv.pickup_free ? 'самовывоз 0 ₽' : `~${fmtPrice(deliv.total_cost)} (${deliv.days_label})`}`
        : '',
      `Ссылка на сборку: ${buildShareUrl()}`,
      '',
    ].filter((x) => x !== null);

    for (const grp of eff.groups) {
      const sh = shipMap.get(grp.store_id);
      const shipNote = sh ? (sh.pickup_free ? 'самовывоз 0 ₽' : `доставка ~${fmtPrice(sh.cost)}, ${sh.weight_kg} кг`) : '';
      lines.push(`=== ${grp.store_name} (${grp.items.length} шт. · ${fmtPrice(grp.subtotal)}${shipNote ? ` · ${shipNote}` : ''}) ===`);
      for (const { cat, part, offer } of grp.items) {
        lines.push(`- ${CATEGORY_META[cat].label}: ${offer.raw_title || part.name} — ${fmtPrice(offer.price)}`);
        lines.push(`  ${offer.url}`);
      }
      lines.push('');
    }
    lines.push(`Товары: ${fmtPrice(eff.total)}`);
    if (deliv && !deliv.pickup_free) {
      lines.push(`Доставка (${deliv.city?.name}): ~${fmtPrice(eff.deliveryCost)}`);
      lines.push(`Итого с доставкой: ${fmtPrice(eff.grandTotal)}`);
    }
    if (eff.savings > 0) lines.push(`Экономия на сравнении магазинов: ${fmtPrice(eff.savings)}`);
    return lines.join('\n');
  };

  const openCartDialog = () => {
    const build = getActiveBuild();
    if (!build) return;
    const eff = computeEffectiveTotals(build);
    const deliv = eff.delivery;
    const shipMap = new Map((deliv?.by_store || []).map((s) => [s.store_id, s]));

    $('cart-dialog-body').innerHTML = [
      `<div class="cart-optimizer-box" id="cart-optimizer-box"><p class="field-hint">Сравниваем выгодность: всё в 1 магазине vs разбить по магазинам с доставкой...</p></div>`,
      ...eff.groups.map((grp) => {
        const sh = shipMap.get(grp.store_id);
        const shipHtml = sh
          ? `<div class="cart-group-ship">
              <span>${sh.pickup_free ? 'Самовывоз в Москве: 0 ₽ (курьер ~' + fmtPrice(sh.courier_cost) + ')' : `Доставка (${sh.method}, ${sh.weight_kg} кг, ${sh.days_label})`}</span>
              <span class="cart-group-subtotal">${sh.pickup_free ? '0 ₽' : `~${fmtPrice(sh.cost)}`}</span>
            </div>`
          : '';
        return `<div class="cart-group">
          <div class="cart-group-head">
            <span>${esc(grp.store_name)} · ${grp.items.length} поз.</span>
            <span class="cart-group-subtotal">${fmtPrice(grp.subtotal)}</span>
          </div>
          ${grp.items
            .map(
              ({ cat, part, offer }) => `<div class="cart-item-row">
                <div class="cart-item-info">
                  <div class="cart-item-cat">${esc(CATEGORY_META[cat].label)}</div>
                  <div class="cart-item-name">${esc(offer.raw_title || part.name)}</div>
                </div>
                <div class="cart-item-right">
                  <span class="cart-item-price">${fmtPrice(offer.price)}</span>
                  <a class="buy-link-btn btn-sm" href="${esc(offer.url)}" target="_blank" rel="noopener noreferrer">Купить ↗</a>
                </div>
              </div>`
            )
            .join('')}
          ${shipHtml}
        </div>`;
      }),
      deliv?.note ? `<p class="cart-delivery-note">${esc(deliv.note)}</p>` : '',
    ].join('');

    $('cart-foot-summary').innerHTML = `
      <span class="cart-foot-total">Итого${deliv && !deliv.pickup_free ? ' с доставкой' : ''}: ${fmtPrice(eff.grandTotal)}</span>
      <span class="game-preset">Товары ${fmtPrice(eff.total)}${deliv && !deliv.pickup_free ? ` + доставка ~${fmtPrice(eff.deliveryCost)}` : ''}${eff.savings > 0 ? ` · экономия ${fmtPrice(eff.savings)}` : ''}</span>
    `;

    $('cart-dialog').showModal();

    // Render Cart 1-Store vs Multi-Store Optimizer
    const renderPlans = (plans) => {
      const box = $('cart-optimizer-box');
      if (!box) return;
      if (!plans || !plans.length) {
        box.innerHTML = '';
        return;
      }
      box.innerHTML = `
        <div class="cart-opt-head">
          <strong>Оптимизатор доставки (${esc(state.selectedCityMeta?.name || state.city)})</strong>
          <span>Сравнение «1 магазин и 1 посылка» против «разных магазинов»</span>
        </div>
        <div class="cart-opt-grid">
          ${plans
            .map((p, idx) => {
              const saveTxt =
                p.savings_vs_split > 0
                  ? `Выгоднее на ${fmtPrice(p.savings_vs_split)}`
                  : p.savings_vs_split < 0
                    ? `Дороже на ${fmtPrice(Math.abs(p.savings_vs_split))}`
                    : 'Базовый расчёт';
              return `<div class="cart-opt-card ${p.recommended ? 'is-best' : ''}">
                <div class="cart-opt-top">
                  <span class="cart-opt-title">${esc(p.label)}</span>
                  ${p.recommended ? '<span class="status-tag is-ok">Самый выгодный итог</span>' : ''}
                </div>
                <div class="cart-opt-price">${fmtPrice(p.grand_total)}</div>
                <div class="cart-opt-meta">Товары ${fmtPrice(p.items_subtotal)} + доставка ~${fmtPrice(p.delivery_cost)} (${p.store_count} отпр.) · ${esc(saveTxt)}</div>
                <button type="button" class="${p.recommended ? 'btn-primary' : 'btn-secondary'} btn-sm" data-apply-cart-plan="${idx}">Применить этот вариант</button>
              </div>`;
            })
            .join('')}
        </div>
      `;
      box._plans = plans;
    };

    if (Array.isArray(build.cart_plans) && build.cart_plans.length) {
      renderPlans(build.cart_plans);
    } else {
      const partIds = {};
      for (const c of CATEGORY_ORDER) if (build.parts?.[c]?.id) partIds[c] = build.parts[c].id;
      fetch('/api/cart-optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ city: state.city, part_ids: partIds }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (d.ok) renderPlans(d.plans || []);
        })
        .catch(() => {});
    }
  };

  const copyTextToClipboard = async (text, successMsg) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(successMsg);
    }
  };

  // ---------- Reset Advanced Filters ----------

  const resetAdvancedFilters = () => {
    state.cpuBrand = 'any';
    state.gpuBrand = 'any';
    state.ramTypePref = 'any';
    state.minRamGb = 0;
    state.minSsdGb = 0;
    state.formFactorPref = 'any';
    state.coolerPref = 'any';
    state.needWifi = false;
    state.quietPriority = false;
    state.pinnedIds = {};
    syncControlsUI();
    scheduleRecommend(true);
    showToast('Тонкие фильтры сброшены');
  };

  // ---------- Event Binding ----------

  const bindEvents = () => {
    document.querySelectorAll('dialog').forEach(wireDialogBackdropDismiss);
    document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => $(btn.dataset.closeDialog)?.close());
    });

    $('theme-toggle-btn').addEventListener('click', () => {
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      applyTheme(isDark ? 'light' : 'dark');
    });

    // Profile cards
    document.querySelectorAll('.profile-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.profile = btn.dataset.profile;
        state.pinnedIds = {};
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    // Sub-parameters
    document.querySelectorAll('[data-res]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.resolution = btn.dataset.res;
        state.benchRes = btn.dataset.res;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-hz]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.targetHz = Number(btn.dataset.hz);
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-genre]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.gameGenre = btn.dataset.genre;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-ai-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.aiFocus = btn.dataset.aiFocus;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-vram]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.minVramGb = Number(btn.dataset.vram);
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-work-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.workFocus = btn.dataset.workFocus;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-office-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.officeFocus = btn.dataset.officeFocus;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    // Deep hardware filters
    document.querySelectorAll('[data-cpu-brand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.cpuBrand = btn.dataset.cpuBrand;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-gpu-brand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.gpuBrand = btn.dataset.gpuBrand;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-ram-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.ramTypePref = btn.dataset.ramType;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-ff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.formFactorPref = btn.dataset.ff;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelectorAll('[data-cooler]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.coolerPref = btn.dataset.cooler;
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    $('opt-ram-gb').addEventListener('change', (e) => {
      state.minRamGb = Number(e.target.value) || 0;
      syncControlsUI();
      scheduleRecommend(true);
    });

    $('opt-ssd').addEventListener('change', (e) => {
      state.minSsdGb = Number(e.target.value) || 0;
      syncControlsUI();
      scheduleRecommend(true);
    });

    $('opt-rt').addEventListener('change', (e) => {
      state.rayTracing = e.target.checked;
      scheduleRecommend(true);
    });

    $('opt-cuda').addEventListener('change', (e) => {
      state.preferCuda = e.target.checked;
      scheduleRecommend(true);
    });

    $('opt-wifi').addEventListener('change', (e) => {
      state.needWifi = e.target.checked;
      syncControlsUI();
      scheduleRecommend(true);
    });

    $('opt-quiet').addEventListener('change', (e) => {
      state.quietPriority = e.target.checked;
      syncControlsUI();
      scheduleRecommend(true);
    });

    $('opt-include-delivery').addEventListener('change', (e) => {
      state.includeDelivery = e.target.checked;
      scheduleRecommend(true);
    });

    $('reset-filters-btn').addEventListener('click', resetAdvancedFilters);
    $('empty-reset-filters-btn').addEventListener('click', resetAdvancedFilters);

    // Budget
    $('budget-slider').addEventListener('input', (e) => {
      state.budget = Number(e.target.value);
      syncControlsUI();
      scheduleRecommend(false);
    });

    $('budget-input').addEventListener('change', (e) => {
      const val = parseInt(e.target.value, 10);
      if (Number.isFinite(val)) state.budget = Math.max(45000, Math.min(1200000, val));
      syncControlsUI();
      scheduleRecommend(true);
    });

    document.querySelectorAll('.preset-row .chip-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.budget = Number(btn.dataset.budget);
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    // Store filter
    $('store-filter-list').addEventListener('click', (e) => {
      const btn = e.target.closest('.store-chip');
      if (!btn) return;
      state.storeFilter = btn.dataset.store;
      syncControlsUI();
      scheduleRecommend(true);
    });

    // Pins
    $('clear-pins-btn').addEventListener('click', () => {
      state.pinnedIds = {};
      syncControlsUI();
      scheduleRecommend(true);
      showToast('Закрепления сброшены');
    });

    // City picker triggers & search
    $('header-city-btn').addEventListener('click', openCityDialog);
    $('sidebar-city-btn').addEventListener('click', openCityDialog);

    $('city-search-input').addEventListener('input', (e) => {
      clearTimeout(state.citySearchTimer);
      const val = e.target.value.trim();
      state.citySearchTimer = setTimeout(() => queryCities(val), 110);
    });

    $('city-dialog').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-city-id]');
      if (!btn) return;
      selectCity(btn.dataset.pickCityId);
    });

    // Variant switcher & Compare modal
    $('variant-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.variant-card');
      if (!btn || !state.builds) return;
      state.activeMode = btn.dataset.mode;
      state.customBuild = null;
      state.selectedOffers = {};
      state.overrideDelivery = null;
      renderVariants();
      renderActiveBuild();
      syncUrlSilently();
    });

    $('open-compare-btn').addEventListener('click', openCompareDialog);
    $('compare-dialog').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-compare-mode]');
      if (!btn || !state.builds) return;
      state.activeMode = btn.dataset.pickCompareMode;
      state.customBuild = null;
      state.selectedOffers = {};
      state.overrideDelivery = null;
      $('compare-dialog').close();
      renderVariants();
      renderActiveBuild();
      syncUrlSilently();
    });

    $('reset-custom-btn').addEventListener('click', () => {
      state.customBuild = null;
      state.selectedOffers = {};
      state.overrideDelivery = null;
      renderVariants();
      renderActiveBuild();
    });

    $('empty-relax-store-btn').addEventListener('click', () => {
      state.storeFilter = 'all';
      syncControlsUI();
      scheduleRecommend(true);
    });

    $('empty-raise-budget-btn').addEventListener('click', () => {
      state.budget = Math.min(1200000, state.budget + 25000);
      syncControlsUI();
      scheduleRecommend(true);
    });

    // Parts list actions (offer switch -> live delivery recalc!, swap, pin)
    $('parts-list').addEventListener('click', (e) => {
      const offerBtn = e.target.closest('[data-select-offer-cat]');
      if (offerBtn) {
        const cat = offerBtn.dataset.selectOfferCat;
        const sid = offerBtn.dataset.selectOfferStore;
        state.selectedOffers[cat] = sid;
        renderActiveBuild();
        recalcDeliveryForOverrides();
        return;
      }

      const swapBtn = e.target.closest('[data-swap-cat]');
      if (swapBtn) {
        openSwapDialog(swapBtn.dataset.swapCat);
        return;
      }

      const pinBtn = e.target.closest('[data-pin-cat]');
      if (pinBtn) {
        const cat = pinBtn.dataset.pinCat;
        const pid = pinBtn.dataset.pinId;
        if (state.pinnedIds[cat] === pid) {
          delete state.pinnedIds[cat];
          showToast('Закрепление снято');
        } else {
          state.pinnedIds[cat] = pid;
          showToast('Деталь закреплена — пересчитываем сборку');
        }
        syncControlsUI();
        scheduleRecommend(true);
      }
    });

    // Swap modal controls
    $('swap-search-input').addEventListener('input', renderSwapList);
    $('swap-sort-select').addEventListener('change', renderSwapList);
    $('swap-only-compat').addEventListener('change', renderSwapList);
    $('swap-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-choose-swap]');
      if (!btn || btn.disabled) return;
      const newId = btn.dataset.chooseSwap || null;
      $('swap-dialog').close();
      evaluateCustomSwap(state.swapCategory, newId);
    });

    // Saved builds modal
    $('open-saved-btn').addEventListener('click', openSavedDialog);
    $('hero-save-btn').addEventListener('click', () => {
      saveCurrentBuild('');
    });
    $('confirm-save-build-btn').addEventListener('click', () => {
      saveCurrentBuild($('save-name-input').value);
    });
    $('saved-builds-list').addEventListener('click', async (e) => {
      const loadBtn = e.target.closest('[data-load-saved]');
      if (loadBtn) {
        const item = loadSavedBuilds().find((x) => x.id === loadBtn.dataset.loadSaved);
        if (item) {
          state.city = item.city || state.city;
          state.profile = item.profile || state.profile;
          state.budget = item.budget || state.budget;
          syncControlsUI();
          $('saved-dialog').close();
          await evaluatePartIds(item.part_ids, `Загружена сборка «${item.title}»`);
        }
        return;
      }
      const delBtn = e.target.closest('[data-del-saved]');
      if (delBtn) {
        const next = loadSavedBuilds().filter((x) => x.id !== delBtn.dataset.delSaved);
        persistSavedBuilds(next);
        renderSavedBuilds();
        showToast('Сборка удалена');
      }
    });

    // Performance tabs & FPS toggles
    document.querySelectorAll('.perf-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.perfTab = btn.dataset.perfTab;
        const b = getActiveBuild();
        if (b) renderBenchmarks(b);
      });
    });

    document.querySelectorAll('[data-bench-res]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.benchRes = btn.dataset.benchRes;
        const b = getActiveBuild();
        if (b) renderBenchmarks(b);
      });
    });

    $('bench-upscale-toggle').addEventListener('change', (e) => {
      state.benchUpscale = e.target.checked;
      const b = getActiveBuild();
      if (b) renderBenchmarks(b);
    });

    // Modals & Copy
    $('open-stores-btn').addEventListener('click', openStoresDialog);
    $('inline-stores-btn').addEventListener('click', openStoresDialog);
    $('open-cart-btn').addEventListener('click', openCartDialog);
    $('hero-cart-btn').addEventListener('click', openCartDialog);

    const triggerBuildMap = () => {
      const build = getActiveBuild();
      if (!build || !window.KonfigV4?.openBuildMap) return;
      const partIds = {};
      for (const c of CATEGORY_ORDER) if (build.parts?.[c]?.id) partIds[c] = build.parts[c].id;
      window.KonfigV4.openBuildMap(partIds, { ...state.selectedOffers });
    };
    $('hero-map-btn')?.addEventListener('click', triggerBuildMap);
    $('cart-map-btn')?.addEventListener('click', () => {
      $('cart-dialog')?.close();
      triggerBuildMap();
    });

    $('share-link-btn').addEventListener('click', () => {
      syncUrlSilently();
      copyTextToClipboard(buildShareUrl(), 'Ссылка на сборку скопирована');
    });

    $('hero-copy-btn').addEventListener('click', () => {
      copyTextToClipboard(buildShoppingText(), 'Список комплектующих с доставкой скопирован');
    });

    $('cart-copy-btn').addEventListener('click', () => {
      copyTextToClipboard(buildShoppingText(), 'Список покупок скопирован в буфер');
    });

    $('cart-print-btn').addEventListener('click', () => {
      $('cart-dialog').close();
      window.print();
    });

    // Live sync & YML upload
    $('trigger-live-sync-btn').addEventListener('click', async () => {
      const btn = $('trigger-live-sync-btn');
      const label = $('trigger-live-sync-label');
      btn.disabled = true;
      label.textContent = 'Обновляем цены...';
      try {
        const res = await fetch('/api/sync-live', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const data = await res.json();
        if (data.ok && data.running) {
          state.syncPollTimer = setTimeout(pollSyncStatus, 500);
          pollSyncStatus();
        } else if (data.ok) {
          await fetchMeta();
          await fetchRecommendations();
          pollSyncStatus();
          window.dispatchEvent(new CustomEvent('konfig:catalog-updated'));
          showToast(`Цены обновлены (${data.result?.total_verified_offers || 0} предложений)`);
        } else {
          showToast(data.error || 'Не удалось обновить цены');
        }
      } catch {
        showToast('Ошибка при синхронизации магазинов');
      } finally {
        btn.disabled = false;
        label.textContent = 'Обновить цены сейчас';
      }
    });

    // Apply cart optimizer plan
    $('cart-dialog').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-apply-cart-plan]');
      if (!btn) return;
      const box = $('cart-optimizer-box');
      const plan = box?._plans?.[Number(btn.dataset.applyCartPlan)];
      if (!plan || !plan.offer_map) return;
      state.selectedOffers = { ...plan.offer_map };
      renderActiveBuild();
      await recalcDeliveryForOverrides();
      openCartDialog();
      showToast(`Применён вариант: ${plan.label}`);
    });

    $('yml-file-input').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const fb = $('yml-feedback');
      fb.classList.remove('is-hidden', 'is-err');
      fb.textContent = `Обработка ${file.name}...`;
      try {
        const text = await file.text();
        const res = await fetch('/api/sync-yml', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ city: state.city, xml_content: text }),
        });
        const data = await res.json();
        if (data.ok) {
          fb.textContent = `Импортировано предложений: ${data.sync?.matched || 0} из ${data.sync?.total_offers || 0}`;
          await fetchMeta();
          fetchRecommendations();
          pollSyncStatus();
        } else {
          fb.classList.add('is-err');
          fb.textContent = data.error || 'Не удалось разобрать YML-файл.';
        }
      } catch {
        fb.classList.add('is-err');
        fb.textContent = 'Ошибка чтения файла.';
      }
      e.target.value = '';
    });
  };

  // ---------- Init ----------

  const init = async () => {
    let savedTheme = 'light';
    try {
      savedTheme = localStorage.getItem('konfig_theme') || 'light';
    } catch {
      // ignore
    }
    applyTheme(savedTheme);
    $('saved-count-badge').textContent = String(loadSavedBuilds().length);
    readUrlState();
    syncControlsUI();
    bindEvents();

    await fetchMeta();
    syncControlsUI();
    await fetchRecommendations();
  };

  // Expose lightweight bridge for multi-category Search / Catalog / Deals / Compare / Sniper / v4 Maps & Garage
  window.KonfigBridge = {
    getCity: () => state.city,
    getCityMeta: () => state.selectedCityMeta,
    getMeta: () => state.meta,
    getActiveBuild,
    getSelectedOffers: () => ({ ...state.selectedOffers }),
    getCategoryOrder: () => [...CATEGORY_ORDER],
    openCityDialog,
    fmtPrice,
    formatTimestamp,
    esc,
    showToast,
    extLinks: buildExternalSearchLinks,
    attachThumbFallback,
    pinPartInBuilder: async (category, partId) => {
      if (!CATEGORY_ORDER.includes(category)) return;
      state.pinnedIds[category] = partId;
      state.customBuild = null;
      syncControlsUI();
      await fetchRecommendations();
      showToast('Деталь закреплена в Конфигураторе ПК');
    },
  };

  init();
})();
