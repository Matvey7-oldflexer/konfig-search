(() => {
  'use strict';

  const PC_CATEGORY_ORDER = ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case'];
  const CATEGORY_ORDER = ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case', 'monitor'];
  const BENTO_ORDER = ['gpu', 'cpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case', 'monitor'];
  const SAVED_STORAGE_KEY = 'konfig_saved_builds_v2';

  const CATEGORY_META = {
    cpu: { label: 'Процессор', short: 'CPU', color: 'var(--seg-cpu)' },
    gpu: { label: 'Видеокарта', short: 'GPU', color: 'var(--seg-gpu)' },
    mobo: { label: 'Материнская плата', short: 'Плата', color: 'var(--seg-mobo)' },
    ram: { label: 'Оперативная память', short: 'ОЗУ', color: 'var(--seg-ram)' },
    ssd: { label: 'Накопитель SSD', short: 'SSD', color: 'var(--seg-ssd)' },
    hdd: { label: 'Жёсткий диск HDD', short: 'HDD', color: 'var(--seg-ssd)' },
    psu: { label: 'Блок питания', short: 'БП', color: 'var(--seg-psu)' },
    cooler: { label: 'Охлаждение', short: 'Кулер', color: 'var(--seg-cooler)' },
    case: { label: 'Корпус', short: 'Корпус', color: 'var(--seg-case)' },
    monitor: { label: 'Монитор', short: 'Монитор', color: 'var(--seg-monitor)' },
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
    hdd: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="10" r="4"/><circle cx="12" cy="10" r="1"/><path d="M8 17h8"/></svg>',
    psu: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="10" cy="12" r="4"/><path d="M17 9v6"/></svg>',
    cooler: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 4v6M12 14v6M4 12h6M14 12h6"/></svg>',
    case: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="6" y="3" width="12" height="18" rx="1.5"/><path d="M6 8h12M10 12h4M10 15h4"/></svg>',
    monitor: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  };

  const state = {
    budget: 160000,
    budgetUnlimited: false,
    profile: 'gaming',
    resolution: '1440p',
    targetHz: 144,
    gameGenre: 'mixed',
    aiFocus: 'llm',
    workFocus: 'video',
    officeFocus: 'compact',
    city: 'kamensk',
    selectedCityMeta: null,
    selectedStores: [],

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
    includeMonitor: false,
    specFilters: {},
    pinnedIds: {},

    activeSpecCat: 'cpu',
    specSearch: '',
    builderFacets: null,
    builderFacetsStoreKey: null,
    expandedSpecFields: {},
    specRangeTimer: null,

    activeMode: 'value',
    lastMinFeasibleBudget: 0,
    builderLoaded: false,
    ssrBootConsumed: false,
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
    facetsAbort: null,
    debounceTimer: null,
    citySearchTimer: null,

    swapCategory: null,
    swapItems: [],
  };

  const getStoreFilterParam = () => (state.selectedStores.length ? [...state.selectedStores].sort().join(',') : 'all');
  const setStoreFilterFromParam = (raw) => {
    const tokens = String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s && s !== 'all');
    state.selectedStores = [...new Set(tokens)];
  };

  const $ = (id) => document.getElementById(id);
  const fmtPrice = (val) => `${Math.round(Number(val || 0)).toLocaleString('ru-RU')} ₽`;
  const fmtRes = (r) => (r === '4k' ? '4K' : r);

  const OWNER_STORAGE_KEY = 'konfig_garage_owner_v1';
  const RECOMMEND_CACHE_TTL_MS = 90_000;
  const RECOMMEND_CACHE_MAX = 20;
  const recommendCache = new Map();

  const esc = (str) =>
    String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');

  const safeUrl = (raw) => {
    const s = String(raw ?? '').trim();
    if (!s) return '#';
    try {
      const parsed = new URL(s, window.location.origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch {
      // reject malformed URLs
    }
    return '#';
  };

  const safeImgUrl = (raw) => {
    const s = String(raw ?? '').trim();
    if (!s) return '';
    try {
      const parsed = new URL(s, window.location.origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch {
      // reject malformed image URLs
    }
    return '';
  };

  let memoryOwnerKey = '';
  const generateOwnerKey = () => {
    if (window.crypto?.getRandomValues) {
      const bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `usr_${hex}`;
    }
    return `usr_${Date.now().toString(36)}_${performance.now().toString(36).replace('.', '')}`;
  };

  const getOwnerKey = () => {
    try {
      let k = localStorage.getItem(OWNER_STORAGE_KEY);
      if (!k || k === 'default' || k.length < 12) {
        return '';
      }
      return k;
    } catch {
      return memoryOwnerKey || '';
    }
  };

  let sessionReadyPromise = null;
  const ensureUserSession = async (force = false) => {
    if (!force && sessionReadyPromise) return sessionReadyPromise;
    sessionReadyPromise = (async () => {
      let legacyOwner = '';
      try {
        const stored = localStorage.getItem(OWNER_STORAGE_KEY) || '';
        if (/^usr_[a-zA-Z0-9_-]{8,56}$/.test(stored)) legacyOwner = stored;
      } catch {
        // ignore
      }
      try {
        const res = await fetch('/api/session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(legacyOwner ? { legacy_owner: legacyOwner } : {}),
        });
        const data = await res.json();
        return Boolean(res.ok && data?.ok && data?.authenticated);
      } catch {
        return false;
      }
    })();
    const ok = await sessionReadyPromise;
    if (!ok) sessionReadyPromise = null;
    return ok;
  };

  const updateDegradedBanner = (res, data) => {
    const el = $('degraded-mode-banner');
    if (!el) return;
    const originHeader = res?.headers?.get?.('X-Data-Origin') || '';
    const isDegraded = originHeader === 'snapshot' || Boolean(data?.degraded_mode);
    if (!isDegraded && originHeader === 'd1') {
      el.classList.add('is-hidden');
      el.textContent = '';
      return;
    }
    if (!isDegraded) return;
    const rawDate = res?.headers?.get?.('X-Snapshot-Date') || data?.snapshot_date || '';
    let dateLabel = '';
    if (rawDate) {
      const parsed = new Date(rawDate);
      if (!Number.isNaN(parsed.getTime())) {
        dateLabel = ` от ${parsed.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
      }
    }
    el.innerHTML = `<strong>Режим резервного снимка${esc(dateLabel)}:</strong> <span>база D1 временно недоступна (до 00:00 UTC). Поиск, каталог и конфигуратор работают по снимку; графики истории цен и персональные данные временно скрыты.</span>`;
    el.classList.remove('is-hidden');
  };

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
    const isDark = theme !== 'light';
    root.setAttribute('data-theme', isDark ? 'dark' : 'light');
    $('theme-icon-moon')?.classList.toggle('is-hidden', isDark);
    $('theme-icon-sun')?.classList.toggle('is-hidden', !isDark);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', isDark ? '#0A0A0A' : '#F4F5F4');
    try {
      localStorage.setItem('konfig_theme', isDark ? 'dark' : 'light');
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
    if (q.get('b') === 'unlimited' || q.get('b') === '0') {
      state.budgetUnlimited = true;
    } else if (q.has('b')) {
      state.budgetUnlimited = false;
      state.budget = Math.max(1, num('b', 160000));
    }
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
    if (q.get('s')) setStoreFilterFromParam(q.get('s'));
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
    if (state.profile === 'local_ai' && q.has('vram')) state.minVramGb = num('vram', 0);
    if (q.has('ramg')) state.minRamGb = num('ramg', 0);
    if (q.has('ssd')) state.minSsdGb = num('ssd', 0);
    if (q.get('rt') === '1') state.rayTracing = true;
    if (state.profile === 'local_ai' && q.get('cuda') === '0') state.preferCuda = false;
    if (q.get('wifi') === '1') state.needWifi = true;
    if (q.get('quiet') === '1') state.quietPriority = true;
    if (q.get('incd') === '1') state.includeDelivery = true;
    if (q.get('mon') === '1') state.includeMonitor = true;
    if (q.get('sf')) {
      try {
        const parsed = JSON.parse(q.get('sf'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          state.specFilters = parsed;
        }
      } catch {
        // ignore invalid sf query param
      }
    }
  };

  const buildShareUrl = () => {
    const q = new URLSearchParams();
    q.set('b', state.budgetUnlimited ? 'unlimited' : String(state.budget));
    q.set('p', state.profile);
    if (state.profile === 'gaming' || state.profile === 'all_round') q.set('r', state.resolution);
    if (state.profile === 'gaming' && state.targetHz !== 144) q.set('hz', String(state.targetHz));
    if (state.profile === 'gaming' && state.gameGenre !== 'mixed') q.set('g', state.gameGenre);
    if (state.profile === 'local_ai' && state.aiFocus !== 'llm') q.set('aif', state.aiFocus);
    if (state.profile === 'workstation' && state.workFocus !== 'video') q.set('wf', state.workFocus);
    if (state.profile === 'office' && state.officeFocus !== 'compact') q.set('of', state.officeFocus);
    const sfParam = getStoreFilterParam();
    if (sfParam !== 'all') q.set('s', sfParam);
    if (state.city !== 'kamensk') q.set('c', state.city);
    if (state.activeMode !== 'value') q.set('m', state.activeMode);
    if (state.cpuBrand !== 'any') q.set('cb', state.cpuBrand);
    if (state.gpuBrand !== 'any') q.set('gb', state.gpuBrand);
    if (state.ramTypePref !== 'any') q.set('ramt', state.ramTypePref);
    if (state.formFactorPref !== 'any') q.set('ff', state.formFactorPref);
    if (state.coolerPref !== 'any') q.set('cool', state.coolerPref);
    if (state.rayTracing) q.set('rt', '1');
    if (state.profile === 'local_ai' && !state.preferCuda) q.set('cuda', '0');
    if (state.profile === 'local_ai' && state.minVramGb > 0) q.set('vram', String(state.minVramGb));
    if (state.minRamGb > 0) q.set('ramg', String(state.minRamGb));
    if (state.minSsdGb > 0) q.set('ssd', String(state.minSsdGb));
    if (state.needWifi) q.set('wifi', '1');
    if (state.quietPriority) q.set('quiet', '1');
    if (state.includeDelivery) q.set('incd', '1');
    if (state.includeMonitor) q.set('mon', '1');
    if (Object.keys(state.specFilters || {}).length > 0) {
      try {
        q.set('sf', JSON.stringify(state.specFilters));
      } catch {
        // ignore
      }
    }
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
      budgetDiff: state.budgetUnlimited ? 0 : state.budget - effectiveCompare,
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
    if (cat === 'monitor') {
      return [
        s.diagonal_in ? `${s.diagonal_in}"` : null,
        s.panel_type,
        s.resolution || s.res_tier,
        s.refresh_hz ? `${s.refresh_hz} Гц` : null,
        s.response_ms ? `${s.response_ms} мс` : null,
        s.has_dp ? 'DP' : null,
        s.has_usbc ? 'USB-C' : null,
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
    if ($('header-city-name')) $('header-city-name').textContent = cityMeta.name;
    if ($('mobile-city-name')) $('mobile-city-name').textContent = cityMeta.name;
    const localStores = Array.isArray(est.local_pickup_stores) ? est.local_pickup_stores : [];
    let delivSummary = cityMeta.region || 'Доставка по РФ';
    if (est.pickup_free) {
      delivSummary = `Самовывоз 0 ₽, ${est.days_label || '1–2 дн.'}`;
    } else if (localStores.length) {
      delivSummary = `Самовывоз (${localStores[0]}), ПВЗ ~${fmtPrice(est.estimated_cost_1_store || 0)}`;
    } else if (est.estimated_cost_1_store) {
      delivSummary = `ПВЗ ~${fmtPrice(est.estimated_cost_1_store)}, ${est.days_label || ''}`;
    }
    if ($('rail-city-delivery')) $('rail-city-delivery').textContent = delivSummary;
  };

  // ---------- Sync Controls UI ----------

  const countCategorySpecFilters = (cat) => Object.keys(state.specFilters?.[cat] || {}).length;
  const countAllSpecFilters = () =>
    CATEGORY_ORDER.reduce((sum, cat) => sum + countCategorySpecFilters(cat), 0);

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
    if (state.selectedStores.length > 0) n++;
    n += countAllSpecFilters();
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

    const editWrap = document.querySelector('.budget-edit-wrap');
    editWrap?.classList.toggle('is-unlimited', state.budgetUnlimited);
    $('budget-slider')?.classList.toggle('is-unlimited', state.budgetUnlimited);
    $('budget-input').value = state.budgetUnlimited ? '' : String(state.budget);
    $('budget-slider').value = state.budgetUnlimited
      ? '1000000'
      : String(Math.min(1000000, Math.max(5000, state.budget)));
    document.querySelectorAll('.preset-row [data-budget]').forEach((btn) => {
      btn.classList.toggle('is-active', !state.budgetUnlimited && Number(btn.dataset.budget) === state.budget);
    });
    document.querySelector('.preset-row [data-budget-unlimited]')?.classList.toggle('is-active', state.budgetUnlimited);

    $('opt-rt').checked = state.rayTracing;
    $('opt-cuda').checked = state.preferCuda;
    $('opt-ram-gb').value = String(state.minRamGb);
    $('opt-ssd').value = String(state.minSsdGb);
    $('opt-wifi').checked = state.needWifi;
    $('opt-quiet').checked = state.quietPriority;
    $('opt-include-delivery').checked = state.includeDelivery;
    if ($('opt-include-monitor')) $('opt-include-monitor').checked = state.includeMonitor;
    if ($('opt-include-monitor-drawer')) $('opt-include-monitor-drawer').checked = state.includeMonitor;

    if (state.meta) renderStoreFilterChips();
    if (state.builderFacets) renderSpecFiltersUI();

    const advCnt = countActiveAdvancedFilters();
    const badge = $('adv-filter-badge');
    badge.textContent = String(advCnt);
    badge.classList.toggle('is-hidden', advCnt === 0);
    $('reset-filters-btn').classList.toggle('is-hidden', advCnt === 0);
    $('reset-spec-filters-btn')?.classList.toggle('is-hidden', countAllSpecFilters() === 0);

    const pinCount = Object.keys(state.pinnedIds).length;
    $('pinned-bar').classList.toggle('is-hidden', pinCount === 0);
    if (pinCount > 0) $('pinned-bar-title').textContent = `Закреплено позиций: ${pinCount}`;
    window.KonfigMotion?.syncSliderFill?.();
    window.KonfigMotion?.syncGliders?.();
  };

  // ---------- Render Meta & Multi-Store Filter ----------

  const renderStoreFilterChips = () => {
    const meta = state.meta;
    const listEl = $('store-filter-list');
    if (!meta || !listEl) return;

    const stores = (meta.stores || []).filter((s) => s.in_stock_models > 0);
    const pcInStock = Number(meta.pc_in_stock || 0);
    const monInStock = Number(meta.counts?.monitor || 0);
    const totalBuilderModels = pcInStock + (state.includeMonitor ? monInStock : 0);
    const allSelected = state.selectedStores.length === 0;
    const selectedSet = new Set(state.selectedStores);
    const checkSvg = window.KonfigIcons?.check || '';

    listEl.innerHTML = [
      `<button type="button" class="store-chip ${allSelected ? 'is-active' : ''}" data-store="all" role="checkbox" aria-checked="${allSelected}" title="Использовать все доступные магазины">
        ${allSelected ? checkSvg : ''}
        <span>Все магазины</span>
        <span class="store-chip-meta">${totalBuilderModels}</span>
      </button>`,
      ...stores.map((s) => {
        const isSel = selectedSet.has(s.id);
        const pcCnt = Number(s.pc_in_stock_models ?? 0);
        const monCnt = state.includeMonitor ? Number(s.monitor_in_stock_models ?? 0) : 0;
        const builderCnt = s.pc_in_stock_models !== undefined ? pcCnt + monCnt : s.in_stock_models;
        const hintTitle = `В конфигураторе ПК: ${pcCnt} мод.${state.includeMonitor ? `, мониторов: ${Number(s.monitor_in_stock_models ?? 0)}` : ''}, всего в каталоге магазина: ${s.in_stock_models} поз.`;
        return `<button type="button" class="store-chip ${isSel ? 'is-active' : ''}" data-store="${esc(s.id)}" role="checkbox" aria-checked="${isSel}" title="${esc(hintTitle)}">
          ${isSel ? checkSvg : ''}
          <span>${esc(s.name)}</span>
          <span class="store-chip-meta">${builderCnt}</span>
        </button>`;
      }),
    ].join('');

    const hintEl = $('store-filter-hint');
    if (hintEl) {
      const selNames = stores.filter((s) => selectedSet.has(s.id)).map((s) => s.name);
      const selLabel = selNames.length ? `Выбрано: ${selNames.join(', ')}` : 'Выбраны все магазины';
      const monNote = state.includeMonitor && monInStock > 0 ? ` + ${monInStock} мониторов` : '';
      const totalAll = Number(meta.total_in_stock || 0);
      hintEl.textContent = `${selLabel}. База конфигуратора: ${pcInStock} проверенных моделей ПК${monNote} (в общем каталоге ${totalAll.toLocaleString('ru-RU')} товаров)`;
    }
  };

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
    renderStoreFilterChips();

    const verifiedAt = meta.last_sync?.verified_at || Math.max(0, ...stores.map((s) => s.verified_at || 0));
    const storeWord = stores.length === 1 ? 'магазин' : stores.length <= 4 ? 'магазина' : 'магазинов';
    if ($('header-sync-label')) $('header-sync-label').textContent = `${stores.length} ${storeWord} онлайн`;
    if ($('open-stores-btn')) $('open-stores-btn').title = `Магазины в базе, обновлено ${formatTimestamp(verifiedAt)}`;
    const catBadge = $('nav-catalog-count');
    if (catBadge && meta.total_in_stock) {
      catBadge.textContent = String(meta.total_in_stock);
      catBadge.classList.remove('is-hidden');
    }
    window.KonfigHub?.renderHomeStats?.(meta);
  };

  // ---------- Dynamic Component Spec Filters ----------

  const formatSpecFilterSummary = (cat, field, filter) => {
    const catShort = CATEGORY_META[cat]?.short || cat;
    const fLabel = field?.label || 'Параметр';
    const unit = field?.unit ? ` ${field.unit}` : '';
    if (filter.kind === 'bool') {
      return `${catShort}: ${fLabel} — ${filter.value ? 'Да' : 'Нет'}`;
    }
    if (filter.kind === 'range') {
      const hasMin = filter.min !== undefined;
      const hasMax = filter.max !== undefined;
      if (hasMin && hasMax && filter.min === filter.max) {
        return `${catShort}: ${fLabel} — ${filter.min}${unit}`;
      }
      const parts = [];
      if (hasMin) parts.push(`от ${filter.min}`);
      if (hasMax) parts.push(`до ${filter.max}`);
      return `${catShort}: ${fLabel} — ${parts.join(' ')}${unit}`;
    }
    if (filter.kind === 'enum') {
      const labels = (filter.values || []).map((v) => {
        const opt = field?.options?.find((o) => o.value === v);
        return opt ? opt.label : v;
      });
      const shown = labels.length > 2 ? `${labels.slice(0, 2).join(', ')} +${labels.length - 2}` : labels.join(', ');
      return `${catShort}: ${fLabel} — ${shown}`;
    }
    return `${catShort}: ${fLabel}`;
  };

  const renderSpecActiveBarAndTabs = () => {
    const facetsMap = state.builderFacets?.categories || {};
    const activeBar = $('spec-filters-active-bar');
    const tabsEl = $('spec-filter-tabs');
    const resetBtn = $('reset-spec-filters-btn');
    const totalSpecCnt = countAllSpecFilters();
    if (resetBtn) resetBtn.classList.toggle('is-hidden', totalSpecCnt === 0);

    if (activeBar) {
      const chips = [];
      for (const cat of CATEGORY_ORDER) {
        const catFilters = state.specFilters?.[cat];
        if (!catFilters) continue;
        const fields = facetsMap[cat]?.fields || [];
        for (const [key, filter] of Object.entries(catFilters)) {
          const fMeta = fields.find((f) => f.key === key);
          chips.push(
            `<span class="spec-active-chip">
              <span>${esc(formatSpecFilterSummary(cat, fMeta, filter))}</span>
              <button type="button" class="spec-active-chip-x" data-remove-spec-cat="${esc(cat)}" data-remove-spec-key="${esc(key)}" aria-label="Удалить фильтр">×</button>
            </span>`
          );
        }
      }
      activeBar.innerHTML = chips.join('');
      activeBar.classList.toggle('is-hidden', chips.length === 0);
    }

    if (tabsEl) {
      tabsEl.innerHTML = CATEGORY_ORDER.map((cat) => {
        const cnt = countCategorySpecFilters(cat);
        const isActive = state.activeSpecCat === cat;
        const meta = CATEGORY_META[cat];
        return `<button type="button" class="spec-tab-btn ${isActive ? 'is-active' : ''}" data-spec-cat="${esc(cat)}" role="tab" aria-selected="${isActive}">
          <span>${esc(meta?.short || cat)}</span>
          ${cnt > 0 ? `<span class="spec-tab-count">${cnt}</span>` : ''}
        </button>`;
      }).join('');
    }
  };

  const renderSpecFieldsList = () => {
    const fieldsEl = $('spec-filter-fields');
    if (!fieldsEl) return;
    if (!state.builderFacets) {
      fieldsEl.innerHTML = '<p class="field-hint">Загружаем характеристики компонентов...</p>';
      return;
    }

    const cat = state.activeSpecCat || 'cpu';
    const catBundle = state.builderFacets.categories?.[cat];
    const allFields = catBundle?.fields || [];
    const q = state.specSearch.trim().toLowerCase().replaceAll('ё', 'е');
    const fields = q
      ? allFields.filter((f) => {
          const hay = [f.label, f.key, ...(f.options || []).map((o) => o.label)].join(' ').toLowerCase().replaceAll('ё', 'е');
          return hay.includes(q);
        })
      : allFields;

    if (!fields.length) {
      fieldsEl.innerHTML = '<p class="field-hint">По этому запросу характеристики не найдены.</p>';
      return;
    }

    const catFilters = state.specFilters?.[cat] || {};
    const checkSvg = window.KonfigIcons?.check || '';

    fieldsEl.innerHTML = fields
      .map((f) => {
        const active = catFilters[f.key];
        const metaTxt =
          f.kind === 'range' && f.min !== undefined && f.max !== undefined
            ? `${f.min}–${f.max}${f.unit && f.unit !== 'CL' ? ` ${f.unit}` : ''}`
            : f.unit || '';

        if (f.kind === 'bool') {
          const cur = active?.kind === 'bool' ? String(active.value) : 'any';
          return `<div class="spec-field-card" data-spec-field="${esc(f.key)}">
            <div class="spec-field-head">
              <span class="spec-field-title">${esc(f.label)}</span>
              ${metaTxt ? `<span class="spec-field-meta">${esc(metaTxt)}</span>` : ''}
            </div>
            <div class="seg-mini" role="radiogroup" aria-label="${esc(f.label)}">
              <button type="button" class="seg-btn ${cur === 'any' ? 'is-active' : ''}" data-spec-bool-key="${esc(f.key)}" data-spec-bool-val="any" role="radio" aria-checked="${cur === 'any'}">Любое</button>
              <button type="button" class="seg-btn ${cur === 'true' ? 'is-active' : ''}" data-spec-bool-key="${esc(f.key)}" data-spec-bool-val="true" role="radio" aria-checked="${cur === 'true'}">Да (${f.true_count || 0})</button>
              <button type="button" class="seg-btn ${cur === 'false' ? 'is-active' : ''}" data-spec-bool-key="${esc(f.key)}" data-spec-bool-val="false" role="radio" aria-checked="${cur === 'false'}">Нет (${f.false_count || 0})</button>
            </div>
          </div>`;
        }

        if (f.kind === 'range') {
          const minVal = active?.kind === 'range' && active.min !== undefined ? String(active.min) : '';
          const maxVal = active?.kind === 'range' && active.max !== undefined ? String(active.max) : '';
          const quickHtml =
            Array.isArray(f.options) && f.options.length > 0 && f.options.length <= 8
              ? `<div class="spec-chips-wrap">
                  ${f.options
                    .map((o) => {
                      const numV = Number(o.value);
                      const isExact = active?.kind === 'range' && active.min === numV && active.max === numV;
                      return `<button type="button" class="store-chip ${isExact ? 'is-active' : ''}" data-spec-range-chip-key="${esc(f.key)}" data-spec-range-chip-val="${esc(o.value)}">
                        ${isExact ? checkSvg : ''}
                        <span>${esc(o.label)}</span>
                        <span class="store-chip-meta">${o.count}</span>
                      </button>`;
                    })
                    .join('')}
                </div>`
              : '';
          return `<div class="spec-field-card" data-spec-field="${esc(f.key)}">
            <div class="spec-field-head">
              <span class="spec-field-title">${esc(f.label)}</span>
              ${metaTxt ? `<span class="spec-field-meta">${esc(metaTxt)}</span>` : ''}
            </div>
            <div class="spec-range-inputs">
              <input type="number" class="field-input" data-spec-range-key="${esc(f.key)}" data-spec-range-bound="min" value="${esc(minVal)}" min="${esc(f.min ?? '')}" max="${esc(f.max ?? '')}" step="${esc(f.step ?? 1)}" placeholder="От ${esc(f.min ?? '')}" aria-label="${esc(f.label)} от">
              <input type="number" class="field-input" data-spec-range-key="${esc(f.key)}" data-spec-range-bound="max" value="${esc(maxVal)}" min="${esc(f.min ?? '')}" max="${esc(f.max ?? '')}" step="${esc(f.step ?? 1)}" placeholder="До ${esc(f.max ?? '')}" aria-label="${esc(f.label)} до">
            </div>
            ${quickHtml}
          </div>`;
        }

        // Enum chips
        const opts = f.options || [];
        const selVals = new Set(active?.kind === 'enum' ? active.values : []);
        const expandKey = `${cat}:${f.key}`;
        const isExpanded = Boolean(state.expandedSpecFields[expandKey]) || Boolean(q);
        const visibleOpts =
          isExpanded || opts.length <= 12
            ? opts
            : [...opts.filter((o) => selVals.has(o.value)), ...opts.filter((o) => !selVals.has(o.value)).slice(0, Math.max(0, 12 - selVals.size))];
        const hiddenCount = Math.max(0, opts.length - visibleOpts.length);

        return `<div class="spec-field-card" data-spec-field="${esc(f.key)}">
          <div class="spec-field-head">
            <span class="spec-field-title">${esc(f.label)}</span>
            <span class="spec-field-meta">${opts.length} вар.</span>
          </div>
          <div class="spec-chips-wrap">
            ${visibleOpts
              .map((o) => {
                const isOn = selVals.has(o.value);
                return `<button type="button" class="store-chip ${isOn ? 'is-active' : ''}" data-spec-enum-key="${esc(f.key)}" data-spec-enum-val="${esc(o.value)}">
                  ${isOn ? checkSvg : ''}
                  <span>${esc(o.label)}</span>
                  <span class="store-chip-meta">${o.count}</span>
                </button>`;
              })
              .join('')}
          </div>
          ${
            opts.length > 12 && !q
              ? `<button type="button" class="spec-more-btn" data-spec-expand-key="${esc(expandKey)}">
                  ${isExpanded ? 'Свернуть список' : `Показать все (${opts.length}, ещё ${hiddenCount})`}
                </button>`
              : ''
          }
        </div>`;
      })
      .join('');
  };

  const renderSpecFiltersUI = () => {
    renderSpecActiveBarAndTabs();
    renderSpecFieldsList();
  };

  const fetchBuilderFacets = async (force = false) => {
    const sf = getStoreFilterParam();
    if (!force && state.builderFacets && state.builderFacetsStoreKey === sf) {
      renderSpecFiltersUI();
      return;
    }
    if (state.facetsAbort) state.facetsAbort.abort();
    const ctrl = new AbortController();
    state.facetsAbort = ctrl;
    renderSpecFiltersUI();
    try {
      const res = await fetch(`/api/builder-facets?store_filter=${encodeURIComponent(sf)}`, { signal: ctrl.signal });
      const data = await res.json();
      if (data.ok && data.categories) {
        state.builderFacets = data;
        state.builderFacetsStoreKey = sf;
        renderSpecFiltersUI();
      }
    } catch (err) {
      if (err?.name !== 'AbortError' && $('spec-filter-fields')) {
        $('spec-filter-fields').innerHTML = '<p class="field-hint">Не удалось загрузить характеристики.</p>';
      }
    }
  };

  // ---------- Render Variants Strip ----------

  const buildVariantSnippet = (build) => {
    if (!build) return 'Нет варианта';
    const bm = build.benchmarks || {};
    if (state.profile === 'gaming' || state.profile === 'all_round') {
      const fps = bm.summary_fps?.[state.resolution]?.geomean_fps;
      if (fps) return `~${fps} FPS в ${fmtRes(state.resolution)}, ${build.parts?.gpu?.name || 'iGPU'}`;
    } else if (state.profile === 'local_ai') {
      const llmList = bm.llm_benchmarks || [];
      const vram = Number(build.parts?.gpu?.specs?.vram_gb || 0);
      const llm70Full = vram >= 48 ? llmList.find((m) => String(m.model || '').includes('70B') && m.fit_level === 'full') : null;
      const llm8 = llmList[0];
      if (llm70Full && vram) return `${vram} ГБ VRAM, ${llm70Full.tok_s} tok/s (70B)`;
      if (llm8 && vram) return `${vram} ГБ VRAM, ${llm8.tok_s} tok/s (8B)`;
    } else if (state.profile === 'workstation') {
      const cb = bm.synthetics?.cinebench_r24_mc;
      if (cb) return `CB R24: ${cb}, ${build.parts?.cpu?.name || ''}`;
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
        const priceEl = $(`var-price-${m}`);
        if (window.KonfigMotion?.tweenPrice) window.KonfigMotion.tweenPrice(priceEl, displayPrice, fmtPrice);
        else priceEl.textContent = fmtPrice(displayPrice);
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
      const swap = () => {
        img.classList.add('is-hidden');
        const fb = img.nextElementSibling;
        if (fb) fb.classList.remove('is-hidden');
      };
      if (img.complete && img.naturalWidth < 8) {
        swap();
        return;
      }
      img.addEventListener('error', swap, { once: true });
      img.addEventListener(
        'load',
        () => {
          if (img.naturalWidth < 8) swap();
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
    if ($('hero-mode-subtitle')) {
      $('hero-mode-subtitle').textContent = state.customBuild
        ? 'Ручная конфигурация'
        : build.mode_subtitle;
    }
    const heroTotalEl = $('hero-total-price');
    if (window.KonfigMotion?.tweenPrice) window.KonfigMotion.tweenPrice(heroTotalEl, eff.total, fmtPrice);
    else heroTotalEl.textContent = fmtPrice(eff.total);

    const deltaEl = $('hero-budget-delta');
    const budgetTag = state.includeDelivery ? 'с доставкой ' : '';
    if (state.budgetUnlimited) {
      deltaEl.textContent = 'Без лимита бюджета';
      deltaEl.className = 'budget-delta-pill is-under';
    } else if (eff.budgetDiff >= 0) {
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

    const facts = [];
    if (eff.savings > 0) {
      facts.push(`<span class="hero-fact-savings">Экономия на сравнении магазинов: ${fmtPrice(eff.savings)}</span>`);
    }
    if ($('hero-facts')) $('hero-facts').innerHTML = facts.join('');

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
        `<div class="stacked-seg" data-seg-cat="${cat}" style="flex-grow:${pct.toFixed(2)};background:${meta.color}" title="${esc(meta.label)}: ${fmtPrice(pOffer.price)} (${pct.toFixed(0)}%)"></div>`
      );
      if (pct >= 3.5) {
        legendItems.push(
          `<span class="legend-item"><span class="legend-dot" style="background:${meta.color}"></span>${esc(meta.short)} ${Math.round(pct)}%</span>`
        );
      }
    }
    $('budget-stacked-bar').innerHTML = barSegs.join('');
    if ($('budget-stacked-legend')) $('budget-stacked-legend').innerHTML = legendItems.join('');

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
    const balLevel = errors.length ? 'err' : warnings.length || bal < 80 ? 'warn' : 'ok';
    const balBadge = $('health-balance-badge');
    balBadge.textContent = `Баланс ${bal} / 100`;
    balBadge.className = `health-score-badge${balLevel === 'err' ? ' is-err' : balLevel === 'warn' ? ' is-warn' : ''}`;
    window.KonfigMotion?.setBalanceGauge?.(bal, balLevel);

    const pw = build.power_profile || {};
    if ($('health-power-badge')) {
      $('health-power-badge').textContent = pw.load_w
        ? `~${pw.load_w} Вт в нагрузке, ${pw.noise_dba} дБА (${pw.noise_label}), ~${pw.monthly_rub} ₽/мес`
        : '—';
    }
    if ($('dock-watts-val')) $('dock-watts-val').textContent = pw.load_w ? `${pw.load_w} Вт` : '—';
    if ($('dock-noise-val')) $('dock-noise-val').textContent = pw.noise_dba ? `${pw.noise_dba} дБА` : '—';

    const gpuTargetHint =
      diag.cpu_gpu_status === 'Флагманская связка без ботлнека' || Number(diag.target_gpu_score) > 45000
        ? ' — флагманский потолок'
        : Number.isFinite(Number(diag.target_gpu_score))
          ? ` — цель GPU ≥ ${Number(diag.target_gpu_score).toLocaleString('ru-RU')} G3D (Z=${Math.round(Number(diag.heatmap_z || 0))})`
          : '';
    const healthCells = [
      { label: 'Связка CPU / GPU', val: `${diag.cpu_gpu_status || '—'}${gpuTargetHint}` },
      {
        label: 'Питание (БП)',
        val: `~${diag.peak_power_w || 0} / ${diag.psu_wattage_w || 0} Вт (${diag.psu_load_pct || 0}%), ${diag.psu_tier_label || ''}`,
      },
      { label: 'Питание платы (VRM)', val: diag.vrm_status || '—' },
      { label: 'Охлаждение CPU', val: diag.cooler_status || '—' },
      { label: 'Память и PCIe', val: `${diag.ram_status || ''}, ${diag.pcie_status || ''}` },
      { label: 'Корпус и габариты', val: `${diag.airflow_status || ''}, ${diag.clearance_status || ''}` },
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
    if ($('parts-verified-stamp')) $('parts-verified-stamp').textContent = `Проверено: ${formatTimestamp(eff.oldestVerified)}`;

    // 5. Visual Bento Hardware Showcase (Hero GPU/CPU + 6 Compact Precision Cards)
    const lockSvg = window.KonfigIcons?.lock || '';
    const unlockSvg = window.KonfigIcons?.unlock || '';

    const partsHtml = BENTO_ORDER.map((cat) => {
      const part = build.parts?.[cat];
      if (cat === 'monitor' && !part) return '';
      const meta = CATEGORY_META[cat];
      const isHero = cat === 'gpu' || cat === 'cpu';
      const isMonitor = cat === 'monitor';

      if (!part) {
        return `<article class="part-bento-card ${isHero ? 'is-hero-part' : ''}" data-cat="${cat}">
          ${
            isHero
              ? `<div class="part-hero-plinth">
                  <span class="part-hero-kicker"><span class="part-hero-kicker-dot" style="background:${meta.color}"></span>${esc(meta.label)}</span>
                  <span class="part-thumb-fallback">${CATEGORY_ICONS[cat]}</span>
                </div>`
              : ''
          }
          <div class="part-bento-meta">
            ${!isHero ? `<div class="part-cat-eyebrow"><span>${esc(meta.label)}</span></div>` : ''}
            <h2 class="part-bento-name">Встроенная графика процессора (iGPU)</h2>
            <p class="stage-sub">${esc(build.part_reasons?.[cat] || 'Для офисных задач дискретная карта не требуется.')}</p>
          </div>
          <div class="part-bento-foot">
            <div>
              <div class="part-price-val">0 ₽</div>
              <div class="part-store-caption">В составе CPU</div>
            </div>
            <div class="part-card-controls">
              <button type="button" class="row-tool-btn" data-swap-cat="${cat}">Добавить GPU</button>
            </div>
          </div>
        </article>`;
      }

      const effOffer = getEffectivePartOffer(cat, part);
      const isPinned = state.pinnedIds[cat] === part.id;
      const offers = Array.isArray(part.offers) ? part.offers : [];
      const specs = getSpecPills(cat, part).slice(0, isHero ? 3 : 2);
      const displayTitle = effOffer.raw_title || part.name;
      const thumbUrl = safeImgUrl(effOffer.image_url || part.image_url || '');
      const moreStores = offers.length > 1 ? `, <span class="part-store-more">+${offers.length - 1} маг.</span>` : '';
      const an = part.analytics;
      const analyticsHtml =
        an && Number.isFinite(Number(an.score))
          ? `<div class="part-analytics-row">
               <span class="part-metric-pill" title="${an.score_source?.startsWith('passmark') ? `PassMark: ${Math.round(an.raw_score || 0)}` : 'Взвешенные характеристики'}">Балл <strong>${esc(String(an.score))}</strong>/100</span>
               <span class="part-metric-pill is-benefit">Выгода <strong>${esc(String(an.benefit ?? 0))}</strong>/100</span>
             </div>`
          : '';

      const thumbImg = thumbUrl
        ? `<img class="part-thumb-img" src="${esc(thumbUrl)}" alt="${esc(part.name)}" loading="lazy" referrerpolicy="no-referrer">
           <span class="part-thumb-fallback is-hidden">${CATEGORY_ICONS[cat]}</span>`
        : `<span class="part-thumb-fallback">${CATEGORY_ICONS[cat]}</span>`;

      if (isHero) {
        return `<article class="part-bento-card is-hero-part ${isPinned ? 'is-pinned' : ''}" data-cat="${cat}" data-part-id="${esc(part.id)}" data-store-id="${esc(effOffer.store_id)}" tabindex="0" role="button" aria-label="Открыть характеристики ${esc(meta.label)} ${esc(part.name)}">
          <div class="part-hero-plinth">
            <span class="part-hero-kicker"><span class="part-hero-kicker-dot" style="background:${meta.color}"></span>${esc(meta.label)}${isPinned ? ' (закреплено)' : ''}</span>
            ${thumbImg}
          </div>
          <div class="part-bento-meta">
            <h2 class="part-bento-name">${esc(displayTitle)}</h2>
            ${specs.length ? `<div class="part-specs-summary">${esc(specs.slice(0, 2).join(', '))}</div>` : ''}
            ${analyticsHtml}
          </div>
          <div class="part-bento-foot">
            <div>
              <div class="part-price-val">${fmtPrice(effOffer.price)}</div>
              <div class="part-store-caption">${esc(effOffer.store_name)}${moreStores}</div>
            </div>
            <div class="part-card-controls">
              <button type="button" class="row-tool-btn" data-swap-cat="${cat}">Заменить</button>
              <button type="button" class="row-tool-btn part-pin-icon-btn ${isPinned ? 'is-pinned' : ''}" data-pin-cat="${cat}" data-pin-id="${esc(part.id)}" aria-label="${isPinned ? 'Открепить' : 'Закрепить'}" title="${isPinned ? 'Открепить компонент' : 'Закрепить и пересчитать сборку вокруг него'}">
                ${isPinned ? lockSvg : unlockSvg}
              </button>
            </div>
          </div>
        </article>`;
      }

      return `<article class="part-bento-card ${isMonitor ? 'is-monitor-part' : ''} ${isPinned ? 'is-pinned' : ''}" data-cat="${cat}" data-part-id="${esc(part.id)}" data-store-id="${esc(effOffer.store_id)}" tabindex="0" role="button" aria-label="Открыть характеристики ${esc(meta.label)} ${esc(part.name)}">
        <div class="part-compact-top">
          <div class="part-mini-plinth">${thumbImg}</div>
          <div class="part-bento-meta">
            <div class="part-cat-eyebrow">
              <span class="part-hero-kicker-dot" style="background:${meta.color}"></span>
              <span>${esc(meta.label)}</span>
              ${isPinned ? '<span class="part-pin-dot">(закреплено)</span>' : ''}
            </div>
            <h2 class="part-bento-name">${esc(displayTitle)}</h2>
            ${specs.length ? `<div class="part-specs-summary">${esc(specs.slice(0, 2).join(', '))}</div>` : ''}
            ${analyticsHtml}
          </div>
        </div>
        <div class="part-bento-foot">
          <div>
            <div class="part-price-val">${fmtPrice(effOffer.price)}</div>
            <div class="part-store-caption">${esc(effOffer.store_name)}${moreStores}</div>
          </div>
          <div class="part-card-controls">
            <button type="button" class="row-tool-btn" data-swap-cat="${cat}">Заменить</button>
            <button type="button" class="row-tool-btn part-pin-icon-btn ${isPinned ? 'is-pinned' : ''}" data-pin-cat="${cat}" data-pin-id="${esc(part.id)}" aria-label="${isPinned ? 'Открепить' : 'Закрепить'}" title="${isPinned ? 'Открепить компонент' : 'Закрепить и пересчитать сборку вокруг него'}">
              ${isPinned ? lockSvg : unlockSvg}
            </button>
          </div>
        </div>
      </article>`;
    }).join('');

    const partsEl = $('parts-list');
    partsEl.innerHTML = partsHtml;
    attachThumbFallback(partsEl);
    window.KonfigMotion?.triggerEnter?.(partsEl);

    // 5b. Future Upgrade Plan (for "Под апгрейд" mode)
    const upgBox = $('upgrade-plan-box');
    const upgPlan = !state.customBuild && build.mode === 'quiet_upgrade' ? build.upgrade_plan : null;
    if (upgBox) {
      if (upgPlan && (Array.isArray(upgPlan.steps) && upgPlan.steps.length > 0 || upgPlan.summary)) {
        const strengthsHtml = Array.isArray(upgPlan.platform_strengths) && upgPlan.platform_strengths.length
          ? `<div class="upgrade-strengths">${upgPlan.platform_strengths.map((s) => `<span class="upgrade-strength-pill">${esc(s)}</span>`).join('')}</div>`
          : '';
        const stepsHtml = Array.isArray(upgPlan.steps) && upgPlan.steps.length
          ? `<div class="upgrade-steps-list">${upgPlan.steps
              .map(
                (st) => `<div class="upgrade-step-card">
                  <div class="upgrade-step-head">
                    <span class="upgrade-step-badge">Шаг ${Number(st.priority || 1)}: ${esc(st.label)}</span>
                    <span class="upgrade-step-gain">${esc(st.gain_label)}</span>
                  </div>
                  <div class="upgrade-step-path">
                    <span class="upgrade-step-cur">${esc(st.current_name)}</span>
                    <span class="upgrade-step-arrow" aria-hidden="true">→</span>
                    <strong class="upgrade-step-target">${esc(st.target_name)}</strong>
                    ${st.target_price ? `<span class="upgrade-step-price tabular-nums">${fmtPrice(st.target_price)}</span>` : ''}
                  </div>
                  <p class="upgrade-step-reason">${esc(st.reason)}</p>
                  ${st.target_id ? `<div class="upgrade-step-actions"><button type="button" class="row-tool-btn" data-open-history="${esc(st.target_id)}">Посмотреть цену и график →</button></div>` : ''}
                </div>`
              )
              .join('')}</div>`
          : '';
        upgBox.innerHTML = `
          <div class="upgrade-plan-head">
            <div>
              <h2 class="upgrade-plan-title">План дальнейшего апгрейда</h2>
              <p class="upgrade-plan-summary">${esc(upgPlan.summary || '')}</p>
            </div>
            <span class="status-tag is-ok">Запас платформы: ${Math.round(build.upgradability_score || 0)}/100</span>
          </div>
          ${strengthsHtml}
          ${stepsHtml}
        `;
        upgBox.classList.remove('is-hidden');
      } else {
        upgBox.classList.add('is-hidden');
        upgBox.innerHTML = '';
      }
    }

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

    const labelTxt = bm.methodology_label || 'Расчётная оценка';
    const calTxt = bm.calibration_date ? `, калибровка ${bm.calibration_date}` : '';
    const bandTxt = bm.error_band_pct ? `, отклонение до ±${bm.error_band_pct}%` : '';
    const noteEl = $('methodology-note');
    if (noteEl) {
      noteEl.innerHTML = `<span class="bench-method-badge">${esc(labelTxt)}${esc(calTxt)}${esc(bandTxt)}</span><span>${esc(bm.methodology || '')}</span>`;
    }
  };

  // ---------- API Calls ----------

  const buildRequestPayload = (opts = {}) => {
    const isAi = state.profile === 'local_ai';
    return {
      budget: state.budgetUnlimited ? 0 : state.budget,
      budget_unlimited: state.budgetUnlimited,
      profile: state.profile,
      resolution: state.resolution,
      target_hz: state.targetHz,
      game_genre: state.gameGenre,
      ai_focus: isAi ? state.aiFocus : 'llm',
      work_focus: state.workFocus,
      office_focus: state.officeFocus,
      city: state.city,
      store_filter: getStoreFilterParam(),
      prefer_cuda: isAi ? state.preferCuda : false,
      ray_tracing: state.rayTracing,
      min_vram_gb: isAi ? state.minVramGb : 0,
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
      include_monitor: state.includeMonitor,
      spec_filters: state.specFilters,
      pinned_ids: state.pinnedIds,
      ...(opts.autoBudget ? { auto_budget: true } : {}),
    };
  };

  const fetchMeta = async () => {
    const cityArg = state.cityExplicit ? state.city : 'auto';
    if (!state.ssrBootConsumed) {
      state.ssrBootConsumed = true;
      const bootEl = $('ssr-boot-meta');
      if (bootEl && bootEl.textContent) {
        try {
          const bootMeta = JSON.parse(bootEl.textContent);
          if (bootMeta && bootMeta.ok && (!state.cityExplicit || state.city === bootMeta.selected_city?.id)) {
            if (bootMeta.degraded_mode) updateDegradedBanner({ headers: { get: () => null } }, bootMeta);
            renderMeta(bootMeta);
            return;
          }
        } catch {
          // fallback to network /api/meta
        }
      }
    }
    const res = await fetch(`/api/meta?city=${encodeURIComponent(cityArg)}&store_filter=all`, { credentials: 'same-origin' });
    const data = await res.json();
    updateDegradedBanner(res, data);
    if (data.ok) renderMeta(data);
  };

  const applyRecommendationResponse = (data) => {
    if (data.meta?.city) updateCityDisplay(data.meta.city);

    if (!data.ok) {
      state.builds = null;
      state.customBuild = null;
      state.overrideDelivery = null;
      state.lastMinFeasibleBudget = Number(data.meta?.min_feasible_budget || 0);
      $('build-content').classList.add('is-hidden');
      $('custom-banner').classList.add('is-hidden');
      const upgBox = $('upgrade-plan-box');
      if (upgBox) {
        upgBox.classList.add('is-hidden');
        upgBox.innerHTML = '';
      }
      if ($('hero-total-price')) $('hero-total-price').textContent = '—';
      if ($('hero-budget-delta')) {
        $('hero-budget-delta').textContent = '';
        $('hero-budget-delta').className = 'budget-delta-pill';
      }
      if ($('hero-delivery-strip')) $('hero-delivery-strip').innerHTML = '';
      if ($('hero-facts')) $('hero-facts').innerHTML = '';
      if ($('dock-watts-val')) $('dock-watts-val').textContent = '—';
      if ($('dock-noise-val')) $('dock-noise-val').textContent = '—';
      if ($('budget-stacked-bar')) $('budget-stacked-bar').innerHTML = '';
      if ($('cart-count-badge')) $('cart-count-badge').textContent = '0';
      window.KonfigMotion?.setBalanceGauge?.(0, 'err');
      $('empty-state').classList.remove('is-hidden');
      $('empty-desc').textContent = data.error || 'Попробуйте увеличить бюджет или ослабить часть фильтров.';
      const raiseBtn = $('empty-raise-budget-btn');
      if (raiseBtn) {
        raiseBtn.classList.toggle('is-hidden', state.budgetUnlimited);
        raiseBtn.textContent =
          !state.budgetUnlimited && state.lastMinFeasibleBudget > state.budget
            ? `Установить ${fmtPrice(state.lastMinFeasibleBudget)}`
            : 'Добавить +25 000 ₽';
      }
      $('empty-relax-store-btn').classList.toggle('is-hidden', getStoreFilterParam() === 'all');
      const hasAiVram = state.profile === 'local_ai' && state.minVramGb > 0;
      $('empty-reset-filters-btn').classList.toggle(
        'is-hidden',
        countActiveAdvancedFilters() === 0 && Object.keys(state.pinnedIds).length === 0 && !hasAiVram
      );
      renderVariants();
      return;
    }

    state.lastMinFeasibleBudget = 0;

    if (data.ok && (data.meta?.auto_budget_unlimited || Number(data.meta?.auto_budget) > 0)) {
      if (data.meta.auto_budget_unlimited) {
        state.budgetUnlimited = true;
      } else {
        state.budgetUnlimited = false;
        state.budget = Number(data.meta.auto_budget);
      }
      syncControlsUI();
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
  };

  const fetchRecommendations = async (bypassCache = false, opts = {}) => {
    state.builderLoaded = true;
    const payload = buildRequestPayload(opts);
    const cacheKey = JSON.stringify(payload);
    if (!bypassCache) {
      const hit = recommendCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        recommendCache.delete(cacheKey);
        recommendCache.set(cacheKey, hit);
        applyRecommendationResponse(hit.data);
        return hit.data;
      }
      if (hit) recommendCache.delete(cacheKey);
    }

    if (state.recommendAbort) state.recommendAbort.abort();
    const ctrl = new AbortController();
    state.recommendAbort = ctrl;

    const ws = document.querySelector('.workspace');
    ws.classList.add('is-loading');

    try {
      const res = await fetch('/api/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: cacheKey,
        signal: ctrl.signal,
      });
      const data = await res.json();
      updateDegradedBanner(res, data);
      ws.classList.remove('is-loading');

      if (res.ok && data) {
        if (recommendCache.size >= RECOMMEND_CACHE_MAX) {
          const oldest = recommendCache.keys().next().value;
          if (oldest !== undefined) recommendCache.delete(oldest);
        }
        recommendCache.set(cacheKey, { data, expiresAt: Date.now() + RECOMMEND_CACHE_TTL_MS });
      }
      applyRecommendationResponse(data);
      return data;
    } catch (err) {
      if (err.name !== 'AbortError') {
        ws.classList.remove('is-loading');
        showToast('Ошибка связи с сервером');
      }
      return null;
    }
  };

  const scheduleRecommend = (immediate = false) => {
    clearTimeout(state.debounceTimer);
    if (immediate) fetchRecommendations();
    else state.debounceTimer = setTimeout(fetchRecommendations, 340);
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
          ? `Самовывоз 0 ₽, курьер ~${fmtPrice(est.courier_cost || 750)}`
          : localStores.length
            ? `Самовывоз 0 ₽ (${localStores[0]}), ПВЗ ~${fmtPrice(est.estimated_cost_1_store || 0)}`
            : `ПВЗ ~${fmtPrice(est.estimated_cost_1_store || 0)}`;
        const distTxt = est.distance_km ? `${est.distance_km.toLocaleString('ru-RU')} км от складов` : 'Склады в городе';
        const isSel = c.id === state.city;
        return `<button type="button" class="city-result-row ${isSel ? 'is-selected' : ''}" data-pick-city-id="${esc(c.id)}">
          <div class="city-picker-main">
            <span class="city-picker-name">${esc(c.name)}</span>
            <span class="city-picker-region">${esc(c.region || '')}${c.region ? ', ' : ''}${esc(distTxt)}</span>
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
    else if (sortMode === 'benefit_desc') items.sort((a, b) => (b.analytics?.benefit ?? 0) - (a.analytics?.benefit ?? 0) || a.price - b.price);
    else if (sortMode === 'price_desc') items.sort((a, b) => b.price - a.price);
    else if (sortMode === 'tier_desc') items.sort((a, b) => b.tier - a.tier || a.price - b.price);

    const rows = [];
    if (cat === 'gpu' && state.profile === 'office') {
      rows.push(`<div class="swap-item ${!currentPart ? 'is-current' : ''}">
        <div class="swap-thumb">${CATEGORY_ICONS.gpu}</div>
        <div class="swap-meta">
          <div class="swap-name">Без дискретной видеокарты (встроенная графика iGPU)</div>
          <div class="swap-sub">Экономичная и бесшумная работа для офиса и браузера</div>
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
      const specsText = getSpecPills(cat, it).join(', ');
      const cmp = it.compat || { status: 'ok', reason: 'Совместимо' };
      const cmpCls = cmp.status === 'error' ? 'is-err' : cmp.status === 'warning' ? 'is-warn' : 'is-ok';
      const anText =
        it.analytics && Number.isFinite(Number(it.analytics.score))
          ? `, Балл ${it.analytics.score}/100, Выгода ${it.analytics.benefit}/100`
          : '';

      rows.push(`<div class="swap-item ${isCur ? 'is-current' : ''}">
        <div class="swap-thumb">
          ${
            safeImgUrl(it.image_url)
              ? `<img class="part-thumb-img" src="${esc(safeImgUrl(it.image_url))}" alt="${esc(it.name)}" width="44" height="44" loading="lazy" referrerpolicy="no-referrer"><span class="part-thumb-fallback is-hidden">${CATEGORY_ICONS[cat]}</span>`
              : `<span class="part-thumb-fallback">${CATEGORY_ICONS[cat]}</span>`
          }
        </div>
        <div class="swap-meta">
          <div class="swap-name">
            ${esc(it.raw_title || it.name)}
            <span class="swap-compat-badge ${cmpCls}" title="${esc(cmp.detail || '')}">${esc(cmp.reason)}</span>
          </div>
          <div class="swap-sub">${esc(it.name)}${specsText ? `, ${esc(specsText)}` : ''}${esc(anText)}, ${esc(it.store)}${storeCount > 1 ? ` (+${storeCount - 1})` : ''}</div>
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

    const compareCats = bs.some((b) => b?.parts?.monitor) ? CATEGORY_ORDER : PC_CATEGORY_ORDER;
    const rowsSpec = [
      ...compareCats.map((cat) => ({
        label: CATEGORY_META[cat].label,
        vals: bs.map((b) => (b?.parts?.[cat] ? `${b.parts[cat].name} (${fmtPrice(b.parts[cat].price)})` : cat === 'gpu' ? 'Встроенная iGPU' : '—')),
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
          return pw ? `~${pw.load_w} Вт, ${pw.noise_dba} дБА (${pw.noise_label})` : '—';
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

  const updateSavedBadge = (len) => {
    const b = $('saved-count-badge');
    if (!b) return;
    b.textContent = String(len);
    b.classList.toggle('is-hidden', len === 0);
  };

  const persistSavedBuilds = (list) => {
    try {
      localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // ignore
    }
    updateSavedBadge(list.length);
    window.dispatchEvent(new CustomEvent('konfig:saved-builds-changed', { detail: { count: list.length } }));
  };

  const saveBuildEntry = (entry) => {
    if (!entry || !entry.part_ids) return null;
    const list = loadSavedBuilds();
    const item = {
      id: entry.id || `sb_${Date.now()}`,
      title: String(entry.title || 'Сборка ПК').trim().slice(0, 120),
      total_price: Math.round(Number(entry.total_price || 0)),
      city: entry.city || state.city,
      city_name: entry.city_name || state.selectedCityMeta?.name || state.city,
      profile: entry.profile || state.profile,
      budget: Number(entry.budget || 0),
      budget_unlimited: Boolean(entry.budget_unlimited),
      include_monitor: Boolean(entry.include_monitor || entry.part_ids?.monitor),
      summary: String(entry.summary || '').slice(0, 220),
      date: entry.date || new Date().toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
      source: entry.source || 'builder',
      part_ids: { ...entry.part_ids },
      selected_offers: entry.selected_offers ? { ...entry.selected_offers } : {},
    };
    list.unshift(item);
    persistSavedBuilds(list.slice(0, 30));
    renderSavedBuilds();
    return item;
  };

  const deleteSavedBuild = (id) => {
    const next = loadSavedBuilds().filter((x) => x.id !== id);
    persistSavedBuilds(next);
    renderSavedBuilds();
    return next;
  };

  const loadSavedBuildInBuilder = async (id) => {
    const item = loadSavedBuilds().find((x) => x.id === id);
    if (!item) return false;
    state.city = item.city || state.city;
    state.profile = item.profile || state.profile;
    state.budgetUnlimited = Boolean(item.budget_unlimited || item.budget === 0);
    state.includeMonitor = Boolean(item.include_monitor || item.part_ids?.monitor);
    if (item.selected_offers) state.selectedOffers = { ...item.selected_offers };
    if (!state.budgetUnlimited && item.budget) state.budget = item.budget;
    syncControlsUI();
    window.KonfigHub?.switchView?.('builder');
    if ($('saved-dialog')?.open) $('saved-dialog').close();
    await evaluatePartIds(item.part_ids, `Загружена сборка «${item.title}»`);
    return true;
  };

  const renderSavedBuilds = () => {
    const list = loadSavedBuilds();
    updateSavedBadge(list.length);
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
            <div class="saved-card-meta">${fmtPrice(item.total_price)}, ${esc(item.summary)}, ${esc(item.city_name)}, ${esc(item.date)}</div>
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
      ? `${PROFILE_LABELS[state.profile] || 'ПК'}: ${build.parts?.gpu?.name || build.parts?.cpu?.name || ''} (${fmtPrice(eff.total)})`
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
    saveBuildEntry({
      title: (customTitle || '').trim() || `${PROFILE_LABELS[state.profile] || 'Сборка ПК'} (${fmtPrice(eff.total)})`,
      total_price: eff.total,
      city: state.city,
      city_name: state.selectedCityMeta?.name || state.city,
      profile: state.profile,
      budget: state.budgetUnlimited ? 0 : state.budget,
      budget_unlimited: state.budgetUnlimited,
      include_monitor: state.includeMonitor,
      source: 'builder',
      selected_offers: { ...state.selectedOffers },
      summary: `${build.parts?.cpu?.name || ''} + ${build.parts?.gpu?.name || 'iGPU'}${build.parts?.monitor ? ` + ${build.parts.monitor.name}` : ''}`,
      part_ids: partIds,
    });
    showToast('Сборка сохранена в Коллекцию');
  };

  // ---------- Dialog 5: Live Russian Stores & Sync ----------

  const renderStoresTable = (stores) => {
    $('stores-table-body').innerHTML = (stores || [])
      .map((s) => {
        const active = (s.in_stock_models || 0) > 0;
        const starSvg = window.KonfigIcons?.star || '';
        const ratingHtml = s.rating ? `<span class="trust-stars">${starSvg} ${Number(s.rating).toFixed(1)}</span>` : '';
        const yearsHtml = s.years_on_market ? `, ${s.years_on_market} лет на рынке` : '';
        const pickupCount = Array.isArray(s.pickup_cities) ? s.pickup_cities.length : 1;
        const cleanDeliv = String(s.delivery || 'Доставка по РФ').replace(/\s*[\u00b7\u2022\u2219\u22c5\u2027]\s*/g, ', ');
        return `<tr>
          <td>
            <div class="game-name">${esc(s.name)} ${ratingHtml}</div>
            <div class="game-preset">${esc(s.domain || 'YML-фид')}${esc(yearsHtml)}, ${esc(s.warranty_note || 'Официальная гарантия')}</div>
          </td>
          <td>${esc(cleanDeliv)}<div class="game-preset">Бесплатный самовывоз: ${pickupCount} ${pickupCount === 1 ? 'город' : pickupCount <= 4 ? 'города' : 'городов'}</div></td>
          <td><span class="fps-val-mono">${(s.in_stock_models || 0).toLocaleString('ru-RU')}</span></td>
          <td><span class="status-tag ${active ? 'is-ok' : 'is-warn'}">${active ? 'Активен, в наличии' : 'Нет позиций'}</span></td>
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
      const ts = data.last_sync_at || data.last_sync?.verified_at || data.last_result?.verified_at;
      const totalOffers = Number(data.last_result?.total_verified_offers ?? data.total_verified_offers ?? 0);
      const covered = Number(data.last_result?.models_covered ?? data.models_covered ?? 0);
      const totalModels = Number(data.last_result?.total_models ?? data.total_models ?? 0);
      const srcList = Array.isArray(data.stores_status) ? data.stores_status : [];
      const completeSrc = srcList.filter((s) => s.status === 'complete' || Number(s.complete || 0) === 1).length;
      const errSrc = srcList.filter((s) => s.status === 'error' || Number(s.error_count || 0) > 0).length;
      if (data.error) {
        $('sync-modal-status').textContent = `Ошибка обновления: ${data.error}`;
      } else if (data.last_result || totalOffers > 0) {
        const modelsPart = totalModels > 0 ? ` (${covered}/${totalModels} моделей)` : '';
        const srcPart = srcList.length ? `, источников: ${completeSrc}/${srcList.length}${errSrc ? ` (ошибок: ${errSrc})` : ''}` : '';
        $('sync-modal-status').textContent = `Обновлено: ${totalOffers.toLocaleString('ru-RU')} предложений${modelsPart}${srcPart}`;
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
    const isAdmin = Boolean(window.KonfigAdmin?.isAdmin?.());
    if (!isAdmin) {
      $('yandex-status-box').textContent = 'Диагностика API и ручная синхронизация доступны только в режиме администратора.';
      return;
    }
    try {
      const r = await fetch('/api/yandex-status', { credentials: 'same-origin' });
      const d = await r.json();
      if (r.status === 401 || r.status === 403) {
        $('yandex-status-box').textContent = 'Требуется авторизация администратора.';
        return;
      }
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

  let activeCartCtx = null;

  const formatShoppingTextFromEff = (eff, shareUrl) => {
    if (!eff) return '';
    const deliv = eff.delivery;
    const shipMap = new Map((deliv?.by_store || []).map((s) => [s.store_id, s]));
    const lines = [
      `КОНФИГ — Сборка ПК (${fmtPrice(eff.total)})`,
      deliv
        ? `Город доставки: ${deliv.city?.name} — ${deliv.pickup_free ? 'самовывоз 0 ₽' : `~${fmtPrice(deliv.total_cost)} (${deliv.days_label})`}`
        : '',
      shareUrl ? `Ссылка на сборку: ${shareUrl}` : '',
      '',
    ].filter((x) => x !== null && x !== '');

    for (const grp of eff.groups) {
      const sh = shipMap.get(grp.store_id);
      const shipNote = sh ? (sh.pickup_free ? 'самовывоз 0 ₽' : `доставка ~${fmtPrice(sh.cost)}, ${sh.weight_kg} кг`) : '';
      lines.push(`=== ${grp.store_name} (${grp.items.length} шт., ${fmtPrice(grp.subtotal)}${shipNote ? `, ${shipNote}` : ''}) ===`);
      for (const { cat, part, offer } of grp.items) {
        const catLabel = CATEGORY_META[cat]?.label || cat;
        lines.push(`- ${catLabel}: ${offer.raw_title || part.name} — ${fmtPrice(offer.price)}`);
        if (offer.url) lines.push(`  ${offer.url}`);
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

  const buildShoppingText = () => {
    const build = getActiveBuild();
    if (!build) return '';
    return formatShoppingTextFromEff(computeEffectiveTotals(build), buildShareUrl());
  };

  const openCartForContext = (ctx) => {
    if (!ctx || !ctx.eff) return;
    activeCartCtx = ctx;
    const eff = ctx.eff;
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
            <span>${esc(grp.store_name)}, ${grp.items.length} поз.</span>
            <span class="cart-group-subtotal">${fmtPrice(grp.subtotal)}</span>
          </div>
          ${grp.items
            .map(
              ({ cat, part, offer }) => `<div class="cart-item-row">
                <div class="cart-item-info">
                  <div class="cart-item-cat">${esc(CATEGORY_META[cat]?.label || cat)}</div>
                  <div class="cart-item-name">${esc(offer.raw_title || part.name)}</div>
                </div>
                <div class="cart-item-right">
                  <span class="cart-item-price">${fmtPrice(offer.price)}</span>
                  <a class="buy-link-btn btn-sm" href="${esc(safeUrl(offer.url))}" target="_blank" rel="noopener noreferrer">Купить ↗</a>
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
      <span class="game-preset">Товары ${fmtPrice(eff.total)}${deliv && !deliv.pickup_free ? ` + доставка ~${fmtPrice(eff.deliveryCost)}` : ''}${eff.savings > 0 ? `, экономия ${fmtPrice(eff.savings)}` : ''}</span>
    `;

    $('cart-dialog').showModal();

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
                <div class="cart-opt-meta">Товары ${fmtPrice(p.items_subtotal)} + доставка ~${fmtPrice(p.delivery_cost)} (${p.store_count} отпр.), ${esc(saveTxt)}</div>
                <button type="button" class="${p.recommended ? 'btn-primary' : 'btn-secondary'} btn-sm" data-apply-cart-plan="${idx}">Применить этот вариант</button>
              </div>`;
            })
            .join('')}
        </div>
      `;
      box._plans = plans;
    };

    if (Array.isArray(ctx.cartPlans) && ctx.cartPlans.length) {
      renderPlans(ctx.cartPlans);
    } else if (ctx.partIds && Object.keys(ctx.partIds).length) {
      fetch('/api/cart-optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ city: state.city, part_ids: ctx.partIds }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (d.ok) renderPlans(d.plans || []);
        })
        .catch(() => {});
    }
  };

  const openCartDialog = () => {
    const build = getActiveBuild();
    if (!build) return;
    const eff = computeEffectiveTotals(build);
    const partIds = {};
    for (const c of CATEGORY_ORDER) if (build.parts?.[c]?.id) partIds[c] = build.parts[c].id;
    openCartForContext({
      eff,
      partIds,
      selectedOffers: { ...state.selectedOffers },
      cartPlans: build.cart_plans,
      shareUrl: buildShareUrl(),
      onMap: () => {
        window.KonfigV4?.openBuildMap?.(partIds, { ...state.selectedOffers });
      },
      onApplyPlan: async (offerMap) => {
        state.selectedOffers = { ...offerMap };
        renderActiveBuild();
        await recalcDeliveryForOverrides();
        openCartDialog();
      },
    });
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
    if (state.profile === 'local_ai') state.minVramGb = 0;
    state.formFactorPref = 'any';
    state.coolerPref = 'any';
    state.needWifi = false;
    state.quietPriority = false;
    state.selectedStores = [];
    state.specFilters = {};
    state.expandedSpecFields = {};
    state.pinnedIds = {};
    state.builderFacetsStoreKey = null;
    syncControlsUI();
    if ($('builder-filters-dialog')?.open) fetchBuilderFacets(true);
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

    const onIncludeMonitorToggle = (checked) => {
      state.includeMonitor = Boolean(checked);
      if (!state.includeMonitor) {
        delete state.pinnedIds.monitor;
        delete state.selectedOffers.monitor;
      }
      syncControlsUI();
      scheduleRecommend(true);
    };
    $('opt-include-monitor')?.addEventListener('change', (e) => onIncludeMonitorToggle(e.target.checked));
    $('opt-include-monitor-drawer')?.addEventListener('change', (e) => onIncludeMonitorToggle(e.target.checked));

    $('reset-filters-btn').addEventListener('click', resetAdvancedFilters);
    $('empty-reset-filters-btn').addEventListener('click', resetAdvancedFilters);
    $('reset-spec-filters-btn')?.addEventListener('click', () => {
      state.specFilters = {};
      state.expandedSpecFields = {};
      syncControlsUI();
      scheduleRecommend(true);
      showToast('Фильтры характеристик сброшены');
    });

    // Budget
    $('budget-slider').addEventListener('input', (e) => {
      state.budgetUnlimited = false;
      state.budget = Number(e.target.value);
      syncControlsUI();
      scheduleRecommend(false);
    });

    $('budget-input').addEventListener('change', (e) => {
      const rawStr = String(e.target.value || '').trim();
      const val = parseInt(rawStr, 10);
      if (!rawStr || (Number.isFinite(val) && val <= 0)) {
        state.budgetUnlimited = true;
      } else if (Number.isFinite(val)) {
        state.budgetUnlimited = false;
        state.budget = val;
      }
      syncControlsUI();
      scheduleRecommend(true);
    });

    document.querySelectorAll('.preset-row [data-budget]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.budgetUnlimited = false;
        state.budget = Number(btn.dataset.budget);
        syncControlsUI();
        scheduleRecommend(true);
      });
    });

    document.querySelector('.preset-row [data-budget-unlimited]')?.addEventListener('click', () => {
      state.budgetUnlimited = true;
      syncControlsUI();
      scheduleRecommend(true);
    });

    // Multi-Store filter
    $('store-filter-list').addEventListener('click', (e) => {
      const btn = e.target.closest('.store-chip');
      if (!btn) return;
      const sid = String(btn.dataset.store || '').toLowerCase();
      if (!sid || sid === 'all') {
        state.selectedStores = [];
      } else {
        const next = new Set(state.selectedStores);
        if (next.has(sid)) next.delete(sid);
        else next.add(sid);
        const visibleStores = (state.meta?.stores || []).filter((s) => s.in_stock_models > 0).map((s) => s.id);
        if (next.size === 0 || (visibleStores.length > 0 && visibleStores.every((id) => next.has(id)))) {
          state.selectedStores = [];
        } else {
          state.selectedStores = [...next].sort();
        }
      }
      state.builderFacetsStoreKey = null;
      syncControlsUI();
      if ($('builder-filters-dialog')?.open) fetchBuilderFacets(true);
      scheduleRecommend(true);
    });

    // Dynamic Component Spec Filters
    const ensureMonitorEnabledForSpecCat = (cat) => {
      if (cat === 'monitor' && !state.includeMonitor) {
        state.includeMonitor = true;
        showToast('Монитор включён в сборку');
      }
    };

    const setCatSpecFilter = (cat, key, val) => {
      if (!state.specFilters[cat]) state.specFilters[cat] = {};
      if (val === null) {
        delete state.specFilters[cat][key];
        if (Object.keys(state.specFilters[cat]).length === 0) delete state.specFilters[cat];
      } else {
        state.specFilters[cat][key] = val;
        ensureMonitorEnabledForSpecCat(cat);
      }
    };

    $('spec-filter-tabs')?.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-spec-cat]');
      if (!tab) return;
      state.activeSpecCat = tab.dataset.specCat;
      renderSpecFiltersUI();
    });

    $('spec-filter-search')?.addEventListener('input', (e) => {
      state.specSearch = e.target.value || '';
      renderSpecFieldsList();
    });

    $('spec-filters-active-bar')?.addEventListener('click', (e) => {
      const rmBtn = e.target.closest('[data-remove-spec-key]');
      if (!rmBtn) return;
      setCatSpecFilter(rmBtn.dataset.removeSpecCat, rmBtn.dataset.removeSpecKey, null);
      syncControlsUI();
      scheduleRecommend(true);
    });

    $('spec-filter-fields')?.addEventListener('click', (e) => {
      const cat = state.activeSpecCat || 'cpu';

      const expBtn = e.target.closest('[data-spec-expand-key]');
      if (expBtn) {
        const k = expBtn.dataset.specExpandKey;
        state.expandedSpecFields[k] = !state.expandedSpecFields[k];
        renderSpecFieldsList();
        return;
      }

      const enumBtn = e.target.closest('[data-spec-enum-key]');
      if (enumBtn) {
        const key = enumBtn.dataset.specEnumKey;
        const val = enumBtn.dataset.specEnumVal;
        const cur = state.specFilters?.[cat]?.[key];
        const nextVals = new Set(cur?.kind === 'enum' ? cur.values : []);
        if (nextVals.has(val)) nextVals.delete(val);
        else nextVals.add(val);
        setCatSpecFilter(cat, key, nextVals.size ? { kind: 'enum', values: [...nextVals] } : null);
        syncControlsUI();
        scheduleRecommend(true);
        return;
      }

      const boolBtn = e.target.closest('[data-spec-bool-key]');
      if (boolBtn) {
        const key = boolBtn.dataset.specBoolKey;
        const val = boolBtn.dataset.specBoolVal;
        setCatSpecFilter(cat, key, val === 'any' ? null : { kind: 'bool', value: val === 'true' });
        syncControlsUI();
        scheduleRecommend(true);
        return;
      }

      const rChip = e.target.closest('[data-spec-range-chip-key]');
      if (rChip) {
        const key = rChip.dataset.specRangeChipKey;
        const numVal = Number(rChip.dataset.specRangeChipVal);
        const cur = state.specFilters?.[cat]?.[key];
        const isSame = cur?.kind === 'range' && cur.min === numVal && cur.max === numVal;
        setCatSpecFilter(cat, key, isSame ? null : { kind: 'range', min: numVal, max: numVal });
        syncControlsUI();
        scheduleRecommend(true);
      }
    });

    const applyRangeInput = (inputEl, immediate) => {
      const cat = state.activeSpecCat || 'cpu';
      const key = inputEl.dataset.specRangeKey;
      const card = inputEl.closest('[data-spec-field]');
      if (!key || !card) return;
      const minStr = card.querySelector('[data-spec-range-bound="min"]')?.value?.trim() || '';
      const maxStr = card.querySelector('[data-spec-range-bound="max"]')?.value?.trim() || '';
      const minVal = minStr !== '' && Number.isFinite(Number(minStr)) ? Number(minStr) : undefined;
      const maxVal = maxStr !== '' && Number.isFinite(Number(maxStr)) ? Number(maxStr) : undefined;
      if (minVal === undefined && maxVal === undefined) {
        setCatSpecFilter(cat, key, null);
      } else {
        setCatSpecFilter(cat, key, {
          kind: 'range',
          ...(minVal !== undefined ? { min: minVal } : {}),
          ...(maxVal !== undefined ? { max: maxVal } : {}),
        });
      }
      renderSpecActiveBarAndTabs();
      if ($('opt-include-monitor')) $('opt-include-monitor').checked = state.includeMonitor;
      if ($('opt-include-monitor-drawer')) $('opt-include-monitor-drawer').checked = state.includeMonitor;
      if (state.meta) renderStoreFilterChips();
      const advCnt = countActiveAdvancedFilters();
      const badge = $('adv-filter-badge');
      badge.textContent = String(advCnt);
      badge.classList.toggle('is-hidden', advCnt === 0);
      $('reset-filters-btn').classList.toggle('is-hidden', advCnt === 0);
      clearTimeout(state.specRangeTimer);
      if (immediate) scheduleRecommend(true);
      else state.specRangeTimer = setTimeout(() => scheduleRecommend(true), 450);
    };

    $('spec-filter-fields')?.addEventListener('input', (e) => {
      if (e.target.matches('[data-spec-range-key]')) applyRangeInput(e.target, false);
    });
    $('spec-filter-fields')?.addEventListener('change', (e) => {
      if (e.target.matches('[data-spec-range-key]')) applyRangeInput(e.target, true);
    });

    // Pins
    $('clear-pins-btn').addEventListener('click', () => {
      state.pinnedIds = {};
      syncControlsUI();
      scheduleRecommend(true);
      showToast('Закрепления сброшены');
    });

    // City picker & Builder Filters drawer triggers
    $('header-city-btn')?.addEventListener('click', openCityDialog);
    $('mobile-city-btn')?.addEventListener('click', openCityDialog);
    $('open-builder-filters-btn')?.addEventListener('click', () => {
      $('builder-filters-dialog')?.showModal();
      fetchBuilderFacets();
    });

    // Unified Telemetry Deck tab switcher (Performance vs Engineering Audit)
    document.querySelectorAll('[data-deck-panel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const panel = btn.dataset.deckPanel;
        document.querySelectorAll('[data-deck-panel]').forEach((b) => {
          const active = b.dataset.deckPanel === panel;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-selected', String(active));
        });
        $('deck-panel-perf')?.classList.toggle('is-hidden', panel !== 'perf');
        $('deck-panel-audit')?.classList.toggle('is-hidden', panel !== 'audit');
        $('perf-subtabs')?.classList.toggle('is-hidden', panel !== 'perf');
      });
    });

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
      state.selectedStores = [];
      state.builderFacetsStoreKey = null;
      syncControlsUI();
      scheduleRecommend(true);
    });

    $('empty-raise-budget-btn').addEventListener('click', () => {
      if (!state.budgetUnlimited && state.lastMinFeasibleBudget > state.budget) {
        state.budget = state.lastMinFeasibleBudget;
      } else if (state.budget >= 3000000) {
        state.budgetUnlimited = true;
      } else {
        state.budgetUnlimited = false;
        const stepUp = Math.max(25000, Math.ceil((state.budget * 0.25) / 5000) * 5000);
        state.budget += stepUp;
      }
      syncControlsUI();
      scheduleRecommend(true);
    });

    // Parts Bento actions (swap, pin, or click card to open full Product Inspector with store switcher)
    const openBentoInspector = (card) => {
      if (!card || !card.dataset.partId) return;
      window.KonfigHub?.openProductProfile?.(card.dataset.partId, {
        builderCat: card.dataset.cat,
        selectedStoreId: card.dataset.storeId,
      });
    };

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
        e.stopPropagation();
        openSwapDialog(swapBtn.dataset.swapCat);
        return;
      }

      const pinBtn = e.target.closest('[data-pin-cat]');
      if (pinBtn) {
        e.stopPropagation();
        const cat = pinBtn.dataset.pinCat;
        const pid = pinBtn.dataset.pinId;
        if (state.pinnedIds[cat] === pid) {
          delete state.pinnedIds[cat];
          showToast('Закрепление снято');
        } else {
          state.pinnedIds[cat] = pid;
          showToast('Компонент закреплён — пересчитываем сборку');
        }
        syncControlsUI();
        scheduleRecommend(true);
        return;
      }

      const card = e.target.closest('.part-bento-card[data-part-id]');
      if (card && !e.target.closest('a,button')) {
        openBentoInspector(card);
      }
    });

    $('parts-list').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.part-bento-card[data-part-id]');
      if (card && e.target === card) {
        e.preventDefault();
        openBentoInspector(card);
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
        await loadSavedBuildInBuilder(loadBtn.dataset.loadSaved);
        return;
      }
      const delBtn = e.target.closest('[data-del-saved]');
      if (delBtn) {
        deleteSavedBuild(delBtn.dataset.delSaved);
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
    $('open-cart-btn').addEventListener('click', () => {
      const activeView = document.querySelector('.platform-tab.is-active')?.dataset.view;
      if (activeView === 'configurator' && window.KonfigConfigurator?.hasParts?.()) {
        window.KonfigConfigurator.openCart();
      } else {
        openCartDialog();
      }
    });
    $('hero-cart-btn').addEventListener('click', openCartDialog);

    $('builder-to-cfg-btn')?.addEventListener('click', () => {
      const build = getActiveBuild();
      if (!build?.parts) return;
      const partIds = {};
      for (const [k, v] of Object.entries(build.parts)) {
        if (v?.id) partIds[k] = v.id;
      }
      window.KonfigHub?.switchView?.('configurator');
      window.KonfigConfigurator?.loadParts?.(partIds, { ...state.selectedOffers }, { toastMsg: 'Сборка перенесена в Конфигуратор' });
    });

    const triggerBuildMap = () => {
      if (activeCartCtx?.onMap) {
        activeCartCtx.onMap();
        return;
      }
      const build = getActiveBuild();
      if (!build || !window.KonfigV4?.openBuildMap) return;
      const partIds = {};
      for (const c of CATEGORY_ORDER) if (build.parts?.[c]?.id) partIds[c] = build.parts[c].id;
      window.KonfigV4.openBuildMap(partIds, { ...state.selectedOffers });
    };
    $('hero-map-btn')?.addEventListener('click', () => {
      const build = getActiveBuild();
      if (!build || !window.KonfigV4?.openBuildMap) return;
      const partIds = {};
      for (const c of CATEGORY_ORDER) if (build.parts?.[c]?.id) partIds[c] = build.parts[c].id;
      window.KonfigV4.openBuildMap(partIds, { ...state.selectedOffers });
    });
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
      const txt = activeCartCtx?.eff ? formatShoppingTextFromEff(activeCartCtx.eff, activeCartCtx.shareUrl || '') : buildShoppingText();
      copyTextToClipboard(txt, 'Список покупок скопирован в буфер');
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
        const res = await fetch('/api/sync-live', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        const data = await res.json();
        if (res.status === 401 || res.status === 403) {
          showToast(data.error || 'Ручное обновление цен доступно только администратору');
        } else if (data.ok && data.running) {
          recommendCache.clear();
          state.syncPollTimer = setTimeout(pollSyncStatus, 500);
          pollSyncStatus();
        } else if (data.ok) {
          recommendCache.clear();
          await fetchMeta();
          await fetchRecommendations(true);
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
      if (activeCartCtx?.onApplyPlan) {
        await activeCartCtx.onApplyPlan(plan.offer_map, plan);
      } else {
        state.selectedOffers = { ...plan.offer_map };
        renderActiveBuild();
        await recalcDeliveryForOverrides();
        openCartDialog();
      }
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
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ city: state.city, xml_content: text }),
        });
        const data = await res.json();
        if (data.ok) {
          recommendCache.clear();
          fb.textContent = `Импортировано предложений: ${data.sync?.matched || 0} из ${data.sync?.total_offers || 0}`;
          await fetchMeta();
          fetchRecommendations(true);
          pollSyncStatus();
        } else {
          fb.classList.add('is-err');
          fb.textContent = data.error || (res.status === 403 ? 'Импорт YML доступен только администратору.' : 'Не удалось разобрать YML-файл.');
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
    let savedTheme = 'dark';
    try {
      savedTheme = localStorage.getItem('konfig_theme') || 'dark';
    } catch {
      // ignore
    }
    applyTheme(savedTheme);
    updateSavedBadge(loadSavedBuilds().length);
    readUrlState();
    syncControlsUI();
    bindEvents();

    await fetchMeta();
    syncControlsUI();

    const qp = new URLSearchParams(window.location.search);
    const urlView = qp.get('view');
    const hasBuilderParams = ['b', 'p', 'r', 'm', 'sf', 'cb', 'gb', 's', 'mon', 'incd', 'vram', 'ramg', 'ssd'].some((k) => qp.has(k));
    const startsInBuilder = urlView === 'builder' || (!urlView && hasBuilderParams && !qp.has('q') && !qp.has('item') && !qp.has('cat'));
    if (startsInBuilder) {
      await fetchRecommendations();
    }
  };

  // Expose lightweight bridge for multi-category Search / Catalog / Deals / Compare / Sniper / v4 Maps & Collection / Configurator
  window.KonfigBridge = {
    getState: () => ({ city: state.city, storeFilter: getStoreFilterParam(), budget: state.budget, includeMonitor: state.includeMonitor }),
    ensureBuilderLoaded: () => (state.builderLoaded ? Promise.resolve() : fetchRecommendations()),
    getCity: () => state.city,
    getCityMeta: () => state.selectedCityMeta,
    getMeta: () => state.meta,
    getActiveBuild,
    getSelectedOffers: () => ({ ...state.selectedOffers }),
    getCategoryOrder: () => [...CATEGORY_ORDER],
    CATEGORY_META,
    CATEGORY_ICONS,
    openCityDialog,
    openSavedDialog,
    getSavedBuilds: loadSavedBuilds,
    saveBuildEntry,
    deleteSavedBuild,
    loadSavedBuildInBuilder,
    openCartForBuild: (opts) => {
      const { parts, selectedOffers = {}, delivery = null, cartPlans = [], partIds = {}, shareUrl = '', onApplyPlan, onMap } = opts || {};
      let total = 0;
      let savings = 0;
      let count = 0;
      const byStore = new Map();
      for (const [cat, part] of Object.entries(parts || {})) {
        if (!part) continue;
        count += 1;
        const offers = Array.isArray(part.offers) ? part.offers : [];
        const wantedStore = selectedOffers[cat];
        const chosen = (wantedStore && offers.find((o) => o.store_id === wantedStore && o.in_stock)) || offers[0] || {
          store_id: part.store_id || 'store',
          store_name: part.store || 'Магазин',
          price: Number(part.price || 0),
          url: part.url || '',
          raw_title: part.raw_title || part.name,
        };
        const effPrice = Number(chosen.price || part.price || 0);
        total += effPrice;
        if (offers.length >= 2) {
          const maxP = Math.max(...offers.map((o) => Number(o.price || 0)));
          savings += Math.max(0, maxP - effPrice);
        }
        const sid = chosen.store_id || 'store';
        if (!byStore.has(sid)) {
          byStore.set(sid, { store_id: sid, store_name: chosen.store_name || sid, subtotal: 0, items: [] });
        }
        const grp = byStore.get(sid);
        grp.subtotal += effPrice;
        grp.items.push({ cat, part, offer: chosen });
      }
      const deliveryCost = delivery ? Number(delivery.total_cost || 0) : 0;
      openCartForContext({
        eff: {
          total,
          deliveryCost,
          grandTotal: total + deliveryCost,
          savings,
          count,
          groups: [...byStore.values()].sort((a, b) => b.subtotal - a.subtotal),
          delivery,
        },
        partIds,
        selectedOffers,
        cartPlans,
        shareUrl,
        onMap,
        onApplyPlan,
      });
    },
    fmtPrice,
    formatTimestamp,
    esc,
    safeUrl,
    safeImgUrl,
    getOwnerKey,
    ensureUserSession,
    updateDegradedBanner,
    getMeta: () => state.meta,
    showToast,
    extLinks: buildExternalSearchLinks,
    attachThumbFallback,
    pinPartInBuilder: async (category, partId, itemPrice = 0) => {
      if (!CATEGORY_ORDER.includes(category)) return;
      if (category === 'monitor') state.includeMonitor = true;
      state.pinnedIds[category] = partId;
      state.customBuild = null;
      const priceNum = Number(itemPrice || 0);
      let switchedUnlimited = false;
      if (priceNum > 0 && !state.budgetUnlimited && priceNum >= state.budget - 40000) {
        if (priceNum >= 1000000) {
          state.budgetUnlimited = true;
          switchedUnlimited = true;
        } else {
          state.budget = Math.ceil((priceNum + 150000) / 10000) * 10000;
        }
      }
      syncControlsUI();
      await fetchRecommendations();
      showToast(
        switchedUnlimited
          ? 'Бюджет переведён в режим «Без лимита» под выбранный компонент'
          : 'Деталь закреплена в Конфигураторе ПК'
      );
    },
    buildFromCpuGpuPair: async (cpuId, gpuId, suggestedBudget) => {
      if (!cpuId || !gpuId) return;
      if (state.profile === 'office') state.profile = 'gaming';
      state.pinnedIds = { cpu: cpuId, gpu: gpuId };
      state.customBuild = null;
      state.budgetUnlimited = false;
      const targetBudget = Number(suggestedBudget || 0);
      if (targetBudget > 0) {
        state.budget = Math.max(5000, Math.min(1000000, Math.ceil(targetBudget / 5000) * 5000));
      }
      syncControlsUI();
      window.KonfigHub?.switchView?.('builder');
      const data = await fetchRecommendations(true, { autoBudget: true });
      if (!data?.ok) {
        showToast(data?.error || 'Не удалось собрать конфигурацию для выбранной пары');
      } else if (state.budgetUnlimited) {
        showToast('Сборка собрана вокруг пары CPU + GPU, бюджет переведён в «Без лимита»');
      } else {
        showToast(`Бюджет подобран автоматически: ${fmtPrice(state.budget)}`);
      }
    },
    selectBuilderOffer: (cat, storeId) => {
      if (!CATEGORY_ORDER.includes(cat) || !storeId) return;
      state.selectedOffers[cat] = storeId;
      renderActiveBuild();
      recalcDeliveryForOverrides();
      showToast('Магазин выбран — доставка пересчитана');
    },
  };

  init();
})();
