(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const CAT_RU = {
    cpu: 'Процессор (CPU)',
    gpu: 'Видеокарта (GPU)',
    ram: 'Оперативная память',
    case: 'Корпус',
    mobo: 'Материнская плата',
    ssd: 'Накопитель SSD',
    psu: 'Блок питания',
    cooler: 'Кулер CPU',
    hdd: 'Жёсткий диск HDD',
  };

  const GPU_TO_CPU_TARGET = 1.25;
  const OPTIMAL_DIFF_EPS = 250.0;
  const CURVE_BAND_MAX_PCT = 10.0;
  const RIDGE_GAP_MAX = 4.0;
  const FLAG_PERF_OPTIMAL = 1;
  const FLAG_ON_CURVE = 2;
  const FLAG_RIDGE = 4;
  const FLAG_IN_PRICE = 8;

  const hm = {
    cpuBrand: 'all',
    gpuBrand: 'all',
    maxPairPrice: 0,
    onlyCorridor: false,
    showWeights: false,
    fullscreen: false,
    // Raw compact dataset from /api/heatmap?compact=1 (fetched once per store_filter)
    rawStoreKey: '',
    rawCpus: [],
    rawGpus: [],
    supportBaseline: 0,
    normBounds: null,
    methodology: null,
    // Filtered & computed typed-array view (recomputed client-side in < 2ms)
    cpus: [],
    gpus: [],
    zArr: new Float32Array(0),
    zRawArr: new Float32Array(0),
    zNormArr: new Uint8Array(0),
    diffArr: new Float32Array(0),
    flagsArr: new Uint8Array(0),
    boundColArr: new Int32Array(0),
    maxZ: 0,
    topPairs: [],
    loading: false,
    error: null,
    activeCi: 0,
    activeGi: 0,
    hoverCi: -1,
    hoverGi: -1,
  };

  // Cached DOM references for zero-thrash hover updates
  let inspRefs = null;
  let canvasEl = null;
  let canvasCtx = null;
  let stageEl = null;
  let resizeObserver = null;
  let themeObserver = null;
  let drawRafId = 0;
  let lastPointerType = 'mouse';
  let palette = null;

  const bridge = () => window.KonfigBridge || {};
  const esc = (s) =>
    bridge().esc
      ? bridge().esc(s)
      : String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtPrice = (v) =>
    bridge().fmtPrice ? bridge().fmtPrice(v) : `${Math.round(Number(v || 0)).toLocaleString('ru-RU')} ₽`;

  const shortAxisName = (name, kind) => {
    const s = String(name || '').replace(/^(Процессор|Видеокарта)\s+/i, '');
    if (kind === 'gpu') {
      return s
        .replace(/^NVIDIA\s+GeForce\s+/i, '')
        .replace(/^AMD\s+Radeon\s+/i, '')
        .replace(/^Intel\s+Arc\s+/i, 'Arc ');
    }
    return s
      .replace(/^AMD\s+Ryzen\s+/i, 'R')
      .replace(/^Intel\s+Core\s+/i, '')
      .replace(/\s+(OEM|BOX|MPK|Tray)$/i, '');
  };

  // ---------- Precomputed 256-entry Silicon-Phosphor Color LUT ----------

  const PLASMA_STOPS = [
    [0.0, 14, 20, 20],
    [0.16, 13, 45, 48],
    [0.34, 6, 95, 118],
    [0.52, 0, 158, 212],
    [0.68, 0, 194, 178],
    [0.82, 0, 217, 77],
    [0.93, 62, 245, 92],
    [1.0, 184, 255, 87],
  ];

  const relLuminance = (r, g, b) => {
    const ch = (c) => {
      const u = c / 255;
      return u <= 0.03928 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
  };

  const PLASMA_LUT = new Array(256);
  for (let idx = 0; idx < 256; idx++) {
    const rawT = idx / 255;
    const t = rawT;
    let lo = PLASMA_STOPS[0];
    let hi = PLASMA_STOPS[PLASMA_STOPS.length - 1];
    for (let i = 1; i < PLASMA_STOPS.length; i++) {
      if (t <= PLASMA_STOPS[i][0]) {
        lo = PLASMA_STOPS[i - 1];
        hi = PLASMA_STOPS[i];
        break;
      }
    }
    const span = hi[0] - lo[0];
    const u = span > 0 ? (t - lo[0]) / span : 0;
    const r = Math.round(lo[1] + (hi[1] - lo[1]) * u);
    const g = Math.round(lo[2] + (hi[2] - lo[2]) * u);
    const b = Math.round(lo[3] + (hi[3] - lo[3]) * u);
    const lum = relLuminance(r, g, b);
    const isLight = lum > 0.23;
    // Desaturated dimmed variant for "only corridor" mode (avoids slow CSS filter)
    const gray = Math.round(0.3 * r + 0.59 * g + 0.11 * b);
    const dr = Math.round((r * 0.35 + gray * 0.65) * 0.2 + 12);
    const dg = Math.round((g * 0.35 + gray * 0.65) * 0.2 + 15);
    const db = Math.round((b * 0.35 + gray * 0.65) * 0.2 + 15);
    PLASMA_LUT[idx] = {
      bg: `rgb(${r},${g},${b})`,
      bgDim: `rgb(${dr},${dg},${db})`,
      fg: isLight ? '#0A0A0A' : rawT < 0.2 ? '#A0A6AD' : '#FFFFFF',
      fgDim: 'rgba(160,166,173,0.34)',
      isLight,
      weight: isLight ? '700' : rawT >= 0.65 ? '600' : '500',
    };
  }

  // ---------- Theme & Layout Metrics ----------

  const readThemePalette = () => {
    const cs = getComputedStyle(document.documentElement);
    const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
    const isLightTheme = document.documentElement.getAttribute('data-theme') === 'light';
    palette = {
      isLightTheme,
      gridBg: isLightTheme ? '#E8ECE9' : '#0A0A0A',
      railBg: v('--rail-bg', isLightTheme ? '#ECEEEB' : '#111111'),
      surface: v('--surface', isLightTheme ? '#FFFFFF' : '#161616'),
      surface2: v('--surface-2', isLightTheme ? '#F0F2EF' : '#1C1C1C'),
      border: v('--border', isLightTheme ? '#DCDFD9' : '#242424'),
      borderStrong: v('--border-strong', isLightTheme ? '#C4C9C1' : '#333333'),
      ink: v('--ink', isLightTheme ? '#111312' : '#E0E0E0'),
      ink2: v('--ink-2', isLightTheme ? '#4D534F' : '#A0A6AD'),
      ink3: v('--ink-3', isLightTheme ? '#757C77' : '#6F767D'),
      accent: v('--accent', isLightTheme ? '#00802E' : '#00D94D'),
      accentHover: v('--accent-hover', isLightTheme ? '#009B38' : '#00FF41'),
      fontMono: v('--font-mono', '"JetBrains Mono", monospace'),
      fontSans: v('--font-sans', '"Onest", system-ui, sans-serif'),
    };
    return palette;
  };

  const getMetrics = () => {
    const narrow = window.innerWidth <= 640;
    return {
      rowHeaderW: narrow ? 124 : 154,
      colHeaderH: narrow ? 110 : 132,
      cellW: narrow ? 32 : 36,
      cellH: narrow ? 22 : 23,
    };
  };

  // ---------- Client-Side Z Computation (< 2ms for 24,168 cells) ----------

  const round1 = (val) => Math.round(val * 10) / 10;

  const computeGlobalNormBounds = (rawCpus, rawGpus, eps = OPTIMAL_DIFF_EPS) => {
    const safeEps = Math.max(1e-6, Number(eps) || OPTIMAL_DIFF_EPS);
    let minRaw = Infinity;
    let maxRaw = 0;
    for (let ci = 0; ci < rawCpus.length; ci++) {
      const c = rawCpus[ci];
      const cBen = Math.max(0, Number(c.benefit) || 0);
      if (cBen <= 0) continue;
      const cTarget = Math.max(0, Number(c.raw_score) || 0) * GPU_TO_CPU_TARGET;
      for (let gi = 0; gi < rawGpus.length; gi++) {
        const g = rawGpus[gi];
        const gBen = Math.max(0, Number(g.benefit) || 0);
        if (gBen <= 0) continue;
        const absDiff = Math.abs(cTarget - Math.max(0, Number(g.raw_score) || 0));
        const zRaw = cBen * gBen * Math.sqrt(1 / Math.max(safeEps, absDiff));
        if (zRaw > 0) {
          if (zRaw < minRaw) minRaw = zRaw;
          if (zRaw > maxRaw) maxRaw = zRaw;
        }
      }
    }
    if (!Number.isFinite(minRaw) || maxRaw <= 0) {
      return { z_raw_min: 0.002, z_raw_max: 500.0, eps: safeEps };
    }
    return { z_raw_min: minRaw, z_raw_max: maxRaw, eps: safeEps };
  };

  const normalizeZ = (zRaw, logLo, logSpan) => {
    if (zRaw <= 0) return 0;
    if (logSpan <= 1e-9) return 100;
    const t = Math.max(0, Math.min(1, (Math.log1p(zRaw) - logLo) / logSpan));
    return Math.max(0.1, Math.min(100, round1(100 * t)));
  };

  const getCellDetails = (ci, gi) => {
    const c = hm.cpus[ci];
    const g = hm.gpus[gi];
    if (!c || !g) return null;
    const cols = hm.gpus.length;
    const idx = ci * cols + gi;
    if (idx < 0 || idx >= hm.zArr.length) return null;
    const cpuRaw = Math.max(0, Number(c.raw_score) || 0);
    const gpuRaw = Math.max(0, Number(g.raw_score) || 0);
    const targetGpu = Math.round(cpuRaw * GPU_TO_CPU_TARGET);
    const targetCpu = Math.round(gpuRaw / GPU_TO_CPU_TARGET);
    const pairPrice = c.price + g.price;
    const flags = hm.flagsArr[idx];
    return {
      z: hm.zArr[idx],
      z_raw: hm.zRawArr[idx],
      diff: hm.diffArr[idx],
      perf_optimal: Boolean(flags & FLAG_PERF_OPTIMAL),
      on_curve: Boolean(flags & FLAG_ON_CURVE),
      is_ridge: Boolean(flags & FLAG_RIDGE),
      in_price: Boolean(flags & FLAG_IN_PRICE),
      target_gpu: targetGpu,
      target_cpu: targetCpu,
      pair_price: pairPrice,
      est_build_price: pairPrice + hm.supportBaseline,
    };
  };

  const recomputeMatrix = () => {
    const cpuBrand = hm.cpuBrand;
    const gpuBrand = hm.gpuBrand;
    const maxPrice = Number(hm.maxPairPrice || 0);

    const bounds =
      hm.normBounds && hm.normBounds.z_raw_max > 0
        ? hm.normBounds
        : computeGlobalNormBounds(hm.rawCpus, hm.rawGpus, OPTIMAL_DIFF_EPS);
    const eps = Math.max(1e-6, Number(bounds.eps) || OPTIMAL_DIFF_EPS);
    const logLo = Math.log1p(Math.max(0, Number(bounds.z_raw_min) || 0));
    const logHi = Math.log1p(Math.max((Number(bounds.z_raw_min) || 0) + 1e-6, Number(bounds.z_raw_max) || 1));
    const logSpan = logHi - logLo;

    const cpus = hm.rawCpus
      .filter((c) => cpuBrand === 'all' || String(c.brand || '').toLowerCase() === cpuBrand)
      .map((c) => ({ ...c, _short: c._short || shortAxisName(c.name, 'cpu') }));

    const gpus = hm.rawGpus
      .filter((g) => gpuBrand === 'all' || String(g.vendor || g.brand || '').toLowerCase() === gpuBrand)
      .map((g) => ({ ...g, _short: g._short || shortAxisName(g.name, 'gpu') }));

    const rows = cpus.length;
    const cols = gpus.length;
    const total = rows * cols;
    const zArr = new Float32Array(total);
    const zRawArr = new Float32Array(total);
    const zNormArr = new Uint8Array(total);
    const diffArr = new Float32Array(total);
    const flagsArr = new Uint8Array(total);
    const boundColArr = new Int32Array(rows);

    let maxZ = 0;
    const topPairs = [];
    const pushTop = (cand) => {
      if (topPairs.length < 8) {
        topPairs.push(cand);
        topPairs.sort((a, b) => b.z_raw - a.z_raw || b.z - a.z || a.diff - b.diff || a.pair_price - b.pair_price);
        return;
      }
      const worst = topPairs[topPairs.length - 1];
      if (
        cand.z_raw > worst.z_raw ||
        (cand.z_raw === worst.z_raw &&
          (cand.diff < worst.diff || (cand.diff === worst.diff && cand.pair_price < worst.pair_price)))
      ) {
        topPairs[topPairs.length - 1] = cand;
        topPairs.sort((a, b) => b.z_raw - a.z_raw || b.z - a.z || a.diff - b.diff || a.pair_price - b.pair_price);
      }
    };

    for (let ci = 0; ci < rows; ci++) {
      const c = cpus[ci];
      const cpuRaw = Math.max(0, Number(c.raw_score) || 0);
      const exactTargetGpu = cpuRaw * GPU_TO_CPU_TARGET;
      const ref = Math.max(1, exactTargetGpu);
      const cpuBen = Math.max(0, Number(c.benefit) || 0);
      const cpuPrice = Number(c.price) || 0;
      const rowOffset = ci * cols;
      let boundCol = -1;

      for (let gi = 0; gi < cols; gi++) {
        const g = gpus[gi];
        const gpuRaw = Math.max(0, Number(g.raw_score) || 0);
        const absDiff = Math.abs(exactTargetGpu - gpuRaw);
        const diff = round1((absDiff / ref) * 100);
        const perfOptimal = gpuRaw > 0 && gpuRaw + 1e-6 >= exactTargetGpu;
        if (perfOptimal) boundCol = gi;
        const onCurve = diff <= CURVE_BAND_MAX_PCT;
        const isRidge = diff <= RIDGE_GAP_MAX;
        const pairPrice = cpuPrice + (Number(g.price) || 0);
        const inPrice = maxPrice <= 0 || pairPrice <= maxPrice;
        const gpuBen = Math.max(0, Number(g.benefit) || 0);
        const optFactor = Math.sqrt(1 / Math.max(eps, absDiff));
        const zRaw = inPrice && cpuBen > 0 && gpuBen > 0 ? cpuBen * gpuBen * optFactor : 0;
        const z = zRaw > 0 ? normalizeZ(zRaw, logLo, logSpan) : 0;

        const idx = rowOffset + gi;
        zArr[idx] = z;
        zRawArr[idx] = zRaw;
        zNormArr[idx] = z > 0 ? Math.max(1, Math.min(255, Math.round((z / 100) * 255))) : 0;
        diffArr[idx] = diff;
        flagsArr[idx] =
          (perfOptimal ? FLAG_PERF_OPTIMAL : 0) |
          (onCurve ? FLAG_ON_CURVE : 0) |
          (isRidge ? FLAG_RIDGE : 0) |
          (inPrice ? FLAG_IN_PRICE : 0);

        if (z > maxZ) maxZ = z;
        if (z > 0 && (!hm.onlyCorridor || perfOptimal)) {
          if (topPairs.length < 8 || zRaw >= topPairs[topPairs.length - 1].z_raw) {
            pushTop({
              ci,
              gi,
              cpu_id: c.id,
              gpu_id: g.id,
              cpu_name: c.name,
              gpu_name: g.name,
              z,
              z_raw: zRaw,
              diff,
              perf_optimal: perfOptimal,
              pair_price: pairPrice,
              est_build_price: pairPrice + hm.supportBaseline,
            });
          }
        }
      }

      boundColArr[ci] = boundCol;
    }

    hm.cpus = cpus;
    hm.gpus = gpus;
    hm.zArr = zArr;
    hm.zRawArr = zRawArr;
    hm.zNormArr = zNormArr;
    hm.diffArr = diffArr;
    hm.flagsArr = flagsArr;
    hm.boundColArr = boundColArr;
    hm.maxZ = round1(maxZ);
    hm.topPairs = topPairs;

    if (topPairs.length > 0) {
      hm.activeCi = topPairs[0].ci;
      hm.activeGi = topPairs[0].gi;
    } else {
      hm.activeCi = 0;
      hm.activeGi = 0;
    }
  };

  // ---------- Fullscreen ----------

  const setFullscreen = (next) => {
    hm.fullscreen = Boolean(next);
    document.body.classList.toggle('hm-fullscreen-mode', hm.fullscreen);
    renderToolbar();
    syncCanvasSize();
    scheduleDraw();
  };

  // ---------- Toolbar, Top Strip, Legend, Methodology ----------

  const renderToolbar = () => {
    const el = $('hm-toolbar');
    if (!el) return;

    const dimsText = hm.cpus.length && hm.gpus.length ? `${hm.cpus.length} × ${hm.gpus.length}` : '';

    if (el.dataset.hmBuilt === '1') {
      el.querySelectorAll('[data-hm-filter]').forEach((btn) => {
        const key = btn.dataset.hmFilter;
        const val = btn.dataset.hmVal;
        btn.classList.toggle('is-active', Boolean(key && hm[key] === val));
      });
      const sel = $('hm-max-price');
      if (sel && Number(sel.value) !== Number(hm.maxPairPrice || 0)) {
        sel.value = String(hm.maxPairPrice || 0);
      }
      const chk = $('hm-corridor-only');
      if (chk && chk.checked !== hm.onlyCorridor) {
        chk.checked = hm.onlyCorridor;
      }
      const dimsEl = $('hm-dims-badge');
      if (dimsEl) {
        dimsEl.textContent = dimsText;
        dimsEl.classList.toggle('is-hidden', !dimsText);
      }
      const fsBtn = $('hm-toggle-fullscreen');
      if (fsBtn) {
        fsBtn.setAttribute('aria-pressed', hm.fullscreen ? 'true' : 'false');
        fsBtn.textContent = hm.fullscreen ? 'Свернуть (Esc)' : 'Во весь экран';
      }
      const wBtn = $('hm-toggle-weights');
      if (wBtn) {
        wBtn.setAttribute('aria-expanded', hm.showWeights ? 'true' : 'false');
        wBtn.textContent = hm.showWeights ? 'Скрыть формулы' : 'Формулы и веса';
      }
      return;
    }

    const segBtn = (group, val, current, label) =>
      `<button type="button" class="hm-seg-btn ${current === val ? 'is-active' : ''}" data-hm-filter="${group}" data-hm-val="${val}">${esc(label)}</button>`;

    el.innerHTML = `
      <div class="hm-filter-group">
        <span class="hm-filter-label">CPU</span>
        <div class="hm-seg-group" role="group" aria-label="Бренд CPU">
          ${segBtn('cpuBrand', 'all', hm.cpuBrand, 'Все')}
          ${segBtn('cpuBrand', 'amd', hm.cpuBrand, 'AMD')}
          ${segBtn('cpuBrand', 'intel', hm.cpuBrand, 'Intel')}
        </div>
      </div>

      <div class="hm-filter-group">
        <span class="hm-filter-label">GPU</span>
        <div class="hm-seg-group" role="group" aria-label="Бренд GPU">
          ${segBtn('gpuBrand', 'all', hm.gpuBrand, 'Все')}
          ${segBtn('gpuBrand', 'nvidia', hm.gpuBrand, 'NVIDIA')}
          ${segBtn('gpuBrand', 'amd', hm.gpuBrand, 'AMD')}
        </div>
      </div>

      <div class="hm-filter-group">
        <label class="hm-filter-label" for="hm-max-price">Цена пары</label>
        <select id="hm-max-price" class="hm-select">
          <option value="0" ${hm.maxPairPrice === 0 ? 'selected' : ''}>Любая</option>
          <option value="50000" ${hm.maxPairPrice === 50000 ? 'selected' : ''}>до 50 000 ₽</option>
          <option value="90000" ${hm.maxPairPrice === 90000 ? 'selected' : ''}>до 90 000 ₽</option>
          <option value="140000" ${hm.maxPairPrice === 140000 ? 'selected' : ''}>до 140 000 ₽</option>
          <option value="220000" ${hm.maxPairPrice === 220000 ? 'selected' : ''}>до 220 000 ₽</option>
        </select>
      </div>

      <label class="hm-check-label">
        <input type="checkbox" id="hm-corridor-only" ${hm.onlyCorridor ? 'checked' : ''}>
        <span>Только GPU ≥ 1,25 × CPU</span>
      </label>

      <div class="hm-toolbar-actions">
        <span class="hm-dims-badge ${dimsText ? '' : 'is-hidden'}" id="hm-dims-badge" title="Размер видимой матрицы">${esc(dimsText)}</span>
        <button type="button" class="btn-secondary btn-sm" id="hm-toggle-fullscreen" aria-pressed="${hm.fullscreen ? 'true' : 'false'}">
          ${hm.fullscreen ? 'Свернуть (Esc)' : 'Во весь экран'}
        </button>
        <button type="button" class="btn-secondary btn-sm" id="hm-toggle-weights" aria-expanded="${hm.showWeights ? 'true' : 'false'}">
          ${hm.showWeights ? 'Скрыть формулы' : 'Формулы и веса'}
        </button>
      </div>
    `;
    el.dataset.hmBuilt = '1';
  };

  const renderTopStrip = () => {
    const el = $('hm-top-strip');
    if (!el) return;
    const tops = hm.topPairs.slice(0, 3);
    if (!tops.length) {
      el.innerHTML = '';
      return;
    }

    el.innerHTML = tops
      .map(
        (p, idx) => `<button type="button" class="hm-top-chip" data-hm-build-cpu="${esc(p.cpu_id)}" data-hm-build-gpu="${esc(p.gpu_id)}" data-hm-build-budget="${Number(p.est_build_price || 0)}">
          <div class="hm-top-chip-head">
            <span class="hm-top-names">#${idx + 1} ${esc(shortAxisName(p.cpu_name, 'cpu'))} + ${esc(shortAxisName(p.gpu_name, 'gpu'))}</span>
            <span class="hm-top-z">Z&nbsp;${Math.round(Number(p.z || 0))}/100</span>
          </div>
          <div class="hm-top-meta">Пара ${fmtPrice(p.pair_price)}, ПК ~${fmtPrice(p.est_build_price)}</div>
        </button>`
      )
      .join('');
  };

  // ---------- Cached-Node Inspector (Zero innerHTML Thrash on Hover) ----------

  const ensureInspectorDom = () => {
    const el = $('hm-inspector');
    if (!el) return null;
    if (inspRefs && inspRefs.root === el && el.contains(inspRefs.cpuName)) {
      return inspRefs;
    }
    el.innerHTML = `
      <div class="hm-insp-col">
        <div class="hm-insp-name" id="hm-i-cpu-name">Наведите на ячейку матрицы</div>
        <div class="hm-insp-metrics" id="hm-i-cpu-metrics">
          <span>Балл <strong id="hm-i-cpu-score">—</strong></span>
          <span class="is-ok">Выгода <strong id="hm-i-cpu-ben">—</strong></span>
          <span id="hm-i-cpu-price">—</span>
        </div>
      </div>

      <div class="hm-insp-col">
        <div class="hm-insp-name" id="hm-i-gpu-name">—</div>
        <div class="hm-insp-metrics" id="hm-i-gpu-metrics">
          <span>Балл <strong id="hm-i-gpu-score">—</strong></span>
          <span class="is-ok">Выгода <strong id="hm-i-gpu-ben">—</strong></span>
          <span id="hm-i-gpu-price">—</span>
        </div>
      </div>

      <div class="hm-insp-col">
        <div class="hm-insp-name" id="hm-i-pair-title">—</div>
        <div class="hm-insp-metrics">
          <span id="hm-i-corr" class="is-ok">—</span>
          <span id="hm-i-pair-price">—</span>
        </div>
      </div>

      <div class="hm-insp-cta">
        <button type="button" class="btn-primary btn-sm" id="hm-insp-build-btn" data-hm-build-cpu="" data-hm-build-gpu="" data-hm-build-budget="0">
          Собрать ПК
        </button>
      </div>
    `;
    inspRefs = {
      root: el,
      cpuName: $('hm-i-cpu-name'),
      cpuScore: $('hm-i-cpu-score'),
      cpuBen: $('hm-i-cpu-ben'),
      cpuPrice: $('hm-i-cpu-price'),
      gpuName: $('hm-i-gpu-name'),
      gpuScore: $('hm-i-gpu-score'),
      gpuBen: $('hm-i-gpu-ben'),
      gpuPrice: $('hm-i-gpu-price'),
      pairTitle: $('hm-i-pair-title'),
      corr: $('hm-i-corr'),
      pairPrice: $('hm-i-pair-price'),
      buildBtn: $('hm-insp-build-btn'),
    };
    return inspRefs;
  };

  const updateInspector = () => {
    const r = ensureInspectorDom();
    if (!r) return;
    const cpu = hm.cpus[hm.activeCi];
    const gpu = hm.gpus[hm.activeGi];
    const cell = getCellDetails(hm.activeCi, hm.activeGi);

    if (!cpu || !gpu || !cell) {
      r.cpuName.textContent = 'Наведите на ячейку матрицы';
      r.cpuName.title = '';
      r.cpuScore.textContent = '—';
      r.cpuBen.textContent = '—';
      r.cpuPrice.textContent = '—';
      r.gpuName.textContent = '—';
      r.gpuName.title = '';
      r.gpuScore.textContent = '—';
      r.gpuBen.textContent = '—';
      r.gpuPrice.textContent = '—';
      r.pairTitle.textContent = '—';
      r.corr.textContent = '—';
      r.corr.className = '';
      r.pairPrice.textContent = '—';
      r.buildBtn.disabled = true;
      r.buildBtn.dataset.hmBuildCpu = '';
      r.buildBtn.dataset.hmBuildGpu = '';
      r.buildBtn.dataset.hmBuildBudget = '0';
      return;
    }

    const diffPct = Math.round(cell.diff);
    r.cpuName.textContent = cpu.name;
    r.cpuName.title = cpu.name;
    r.cpuScore.textContent = String(cpu.score);
    r.cpuBen.textContent = String(cpu.benefit);
    r.cpuPrice.textContent = fmtPrice(cpu.price);

    r.gpuName.textContent = gpu.name;
    r.gpuName.title = gpu.name;
    r.gpuScore.textContent = String(gpu.score);
    r.gpuBen.textContent = String(gpu.benefit);
    r.gpuPrice.textContent = fmtPrice(gpu.price);

    const corrText = cell.perf_optimal
      ? `GPU ≥ 1,25 × CPU (откл. от кривой ${diffPct}%)`
      : `Ниже 1,25 × CPU (откл. ${diffPct}%)`;
    r.pairTitle.textContent = `Z = ${round1(cell.z)} / 100, порог GPU ≥ ${cell.target_gpu.toLocaleString('ru-RU')} G3D`;
    r.corr.textContent = corrText;
    r.corr.className = cell.perf_optimal ? 'is-ok' : 'is-warn';
    r.pairPrice.textContent = `Пара ${fmtPrice(cell.pair_price)}`;

    r.buildBtn.disabled = false;
    r.buildBtn.dataset.hmBuildCpu = cpu.id;
    r.buildBtn.dataset.hmBuildGpu = gpu.id;
    r.buildBtn.dataset.hmBuildBudget = String(Math.round(cell.est_build_price || 0));

    if (canvasEl) {
      const ariaCorr = cell.perf_optimal
        ? `GPU больше или равна 1,25 CPU (отклонение от кривой ${diffPct}%)`
        : `GPU ниже порога 1,25 CPU (отклонение ${diffPct}%)`;
      canvasEl.setAttribute(
        'aria-label',
        `${cpu.name} (${cpu.score}) + ${gpu.name} (${gpu.score}): Z=${round1(cell.z)} из 100, ${ariaCorr}`
      );
    }
  };

  const renderLegend = () => {
    const leg = $('hm-legend');
    if (!leg) return;
    const maxZ = round1(Number(hm.maxZ || 0));
    const sliceHint = maxZ > 0 && maxZ < 99.5 ? `100 (макс. среза ${Math.round(maxZ)})` : '100';
    leg.innerHTML = `
      <div class="hm-legend-scale">
        <span>Z: 0</span>
        <div class="hm-colorbar-wrap">
          <div class="hm-colorbar" aria-hidden="true"></div>
          <div class="hm-colorbar-ticks"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
        </div>
        <span>${sliceHint}</span>
      </div>
      <div class="hm-legend-markers">
        <span class="hm-marker-item"><span class="hm-marker-corridor" aria-hidden="true"></span><span>Кривая 1,25 × CPU (±10%) и порог GPU ≥ 1,25 × CPU</span></span>
        <span class="hm-marker-item"><span class="hm-marker-ridge" aria-hidden="true"></span><span>Точное попадание в кривую (≤ 4%)</span></span>
      </div>
    `;
  };

  const renderMethodology = () => {
    const box = $('hm-methodology');
    if (!box) return;
    box.classList.toggle('is-hidden', !hm.showWeights);
    if (!hm.showWeights) return;

    const meth = hm.methodology || {};
    const weights = meth.category_weights || {};
    const cards = Object.entries(weights)
      .map(([cat, list]) => {
        const rows = (Array.isArray(list) ? list : [])
          .map(
            (w) => `<div class="hm-weight-row"><span>${esc(w.label)}</span><strong>${Math.round(Number(w.weight || 0) * 100)}%</strong></div>`
          )
          .join('');
        return `<div class="hm-weight-card">
          <div class="hm-weight-title">${esc(CAT_RU[cat] || cat)}</div>
          ${rows}
        </div>`;
      })
      .join('');

    const formulaOptimal = meth.formula_optimal || 'optimal(cpu, gpu) = sqrt(1 / |1,25 × score_cpu − score_gpu|)';
    const formulaZ = meth.formula_z || 'Z = normalize_0_100(benefit_CPU × benefit_GPU × optimal(cpu, gpu))';
    box.innerHTML = `
      <div class="hm-formula-grid">
        <div class="hm-formula-card">
          <div class="hm-formula-label">Выгодность пары (benefit 0–100 в категории)</div>
          <div class="hm-formula-code">${esc(meth.formula_benefit || 'benefit_pair = benefit_CPU × benefit_GPU, где benefit = normalize_0_100(score / price)')}</div>
        </div>
        <div class="hm-formula-card">
          <div class="hm-formula-label">Соответствие производительности (PassMark)</div>
          <div class="hm-formula-code">${esc(meth.gpu_target || 'PassMark GPU ≥ 1,25 × PassMark CPU')} (${esc(meth.cpu_target || 'PassMark CPU ≤ PassMark GPU / 1,25')})</div>
        </div>
        <div class="hm-formula-card">
          <div class="hm-formula-label">Итоговая кривая и нормализация (0, 100)</div>
          <div class="hm-formula-code">${esc(`${formulaOptimal}; ${formulaZ}`)}</div>
        </div>
      </div>
      <div class="hm-weights-grid">${cards}</div>
    `;
  };

  // ---------- Virtualized High-DPI Canvas Renderer ----------

  const fitText = (ctx, text, maxPx) => {
    if (ctx.measureText(text).width <= maxPx) return text;
    let lo = 1;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxPx) lo = mid;
      else hi = mid - 1;
    }
    return lo <= 1 ? text.slice(0, 1) : `${text.slice(0, lo)}…`;
  };

  const syncCanvasSize = () => {
    const wrap = $('hm-matrix-wrap');
    if (!wrap || !canvasEl || !stageEl) return;
    const rows = hm.cpus.length;
    const cols = hm.gpus.length;
    if (!rows || !cols) return;

    const m = getMetrics();
    const totalW = m.rowHeaderW + cols * m.cellW;
    const totalH = m.colHeaderH + rows * m.cellH;

    stageEl.style.width = `${totalW}px`;
    stageEl.style.height = `${totalH}px`;

    const viewW = Math.max(1, Math.min(wrap.clientWidth || totalW, totalW));
    const viewH = Math.max(1, Math.min(wrap.clientHeight || totalH, totalH));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvasEl.style.width = `${viewW}px`;
    canvasEl.style.height = `${viewH}px`;

    const targetW = Math.round(viewW * dpr);
    const targetH = Math.round(viewH * dpr);
    if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
      canvasEl.width = targetW;
      canvasEl.height = targetH;
    }
  };

  const drawCanvas = () => {
    drawRafId = 0;
    const wrap = $('hm-matrix-wrap');
    if (!wrap || !canvasEl || !canvasCtx) return;
    const rows = hm.cpus.length;
    const cols = hm.gpus.length;
    if (!rows || !cols) return;

    const p = palette || readThemePalette();
    const m = getMetrics();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = canvasEl.width / dpr;
    const cssH = canvasEl.height / dpr;
    if (cssW <= 1 || cssH <= 1) return;

    const ctx = canvasCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const scrollLeft = wrap.scrollLeft;
    const scrollTop = wrap.scrollTop;

    // 1. Base grid background
    ctx.fillStyle = p.gridBg;
    ctx.fillRect(0, 0, cssW, cssH);

    // 2. Visible cell window
    const firstCol = Math.max(0, Math.floor(scrollLeft / m.cellW));
    const lastCol = Math.min(cols - 1, Math.ceil((scrollLeft + cssW - m.rowHeaderW) / m.cellW));
    const firstRow = Math.max(0, Math.floor(scrollTop / m.cellH));
    const lastRow = Math.min(rows - 1, Math.ceil((scrollTop + cssH - m.colHeaderH) / m.cellH));

    // Clip cells region so nothing bleeds under sticky headers
    ctx.save();
    ctx.beginPath();
    ctx.rect(m.rowHeaderW, m.colHeaderH, cssW - m.rowHeaderW, cssH - m.colHeaderH);
    ctx.clip();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fontMonoNormal = `500 10px ${p.fontMono}`;
    const fontMonoSemi = `600 10px ${p.fontMono}`;
    const fontMonoBold = `700 10px ${p.fontMono}`;
    let curFont = '';

    for (let ci = firstRow; ci <= lastRow; ci++) {
      const y = m.colHeaderH + ci * m.cellH - scrollTop;
      const rowOffset = ci * cols;
      const isRowHl = ci === hm.activeCi;

      for (let gi = firstCol; gi <= lastCol; gi++) {
        const x = m.rowHeaderW + gi * m.cellW - scrollLeft;
        const idx = rowOffset + gi;
        const flags = hm.flagsArr[idx];
        const perfOptimal = (flags & FLAG_PERF_OPTIMAL) !== 0;
        const onCurve = (flags & FLAG_ON_CURVE) !== 0;
        const isRidge = (flags & FLAG_RIDGE) !== 0;
        const dimmed = hm.onlyCorridor && !perfOptimal;
        const lut = PLASMA_LUT[hm.zNormArr[idx]];
        const rawZ = hm.zArr[idx];
        const zVal = rawZ <= 0 ? 0 : Math.max(1, Math.round(rawZ));
        const isColHl = gi === hm.activeGi;

        // Cell fill (1px dark gap on top/left matching border-spacing: 1px)
        const cx = x + 1;
        const cy = y + 1;
        const cw = m.cellW - 1;
        const ch = m.cellH - 1;

        ctx.fillStyle = dimmed ? lut.bgDim : lut.bg;
        ctx.fillRect(cx, cy, cw, ch);

        // Optimal curve band inset border (within ±10% of GPU = 1.25 * CPU)
        if (onCurve && !dimmed) {
          const isHl = isRowHl || isColHl;
          ctx.strokeStyle = lut.isLight
            ? isHl
              ? '#0A0A0A'
              : 'rgba(10,10,10,0.62)'
            : isHl
              ? '#ffffff'
              : 'rgba(255,255,255,0.72)';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(cx + 0.75, cy + 0.75, cw - 1.5, ch - 1.5);
        } else if ((isRowHl || isColHl) && !dimmed) {
          ctx.strokeStyle = lut.isLight ? 'rgba(10,10,10,0.45)' : 'rgba(255,255,255,0.45)';
          ctx.lineWidth = 1;
          ctx.strokeRect(cx + 0.5, cy + 0.5, cw - 1, ch - 1);
        }

        // Optimal ridge marker dot (diff <= 4%)
        if (isRidge && !dimmed) {
          ctx.beginPath();
          ctx.arc(cx + cw - 4, cy + 4, 2, 0, Math.PI * 2);
          ctx.fillStyle = lut.isLight ? '#0A0A0A' : '#00FF41';
          ctx.fill();
          ctx.lineWidth = 0.85;
          ctx.strokeStyle = lut.isLight ? 'rgba(255,255,255,0.78)' : 'rgba(10,10,10,0.85)';
          ctx.stroke();
        }

        // Numeric normalized Z (0..100) label
        const wantFont = lut.weight === '700' ? fontMonoBold : lut.weight === '600' ? fontMonoSemi : fontMonoNormal;
        if (wantFont !== curFont) {
          ctx.font = wantFont;
          curFont = wantFont;
        }
        ctx.fillStyle = dimmed ? lut.fgDim : lut.fg;
        ctx.fillText(String(zVal), cx + cw * 0.5, cy + ch * 0.52);
      }
    }

    // Stepped threshold boundary curve: PassMark GPU = 1.25 * PassMark CPU
    if (hm.boundColArr.length === rows) {
      ctx.beginPath();
      const bFirst = Math.max(0, firstRow - 1);
      const bLast = Math.min(rows - 1, lastRow + 1);
      for (let ci = bFirst; ci <= bLast; ci++) {
        const b = hm.boundColArr[ci];
        const yTop = m.colHeaderH + ci * m.cellH - scrollTop + 0.5;
        const yBot = yTop + m.cellH;
        if (ci > 0) {
          const prevB = hm.boundColArr[ci - 1];
          if (prevB !== b) {
            const c0 = Math.min(prevB + 1, b + 1);
            const c1 = Math.max(prevB + 1, b + 1);
            const x0 = m.rowHeaderW + c0 * m.cellW - scrollLeft + 0.5;
            const x1 = m.rowHeaderW + c1 * m.cellW - scrollLeft + 0.5;
            ctx.moveTo(x0, yTop);
            ctx.lineTo(x1, yTop);
          }
        }
        if (b >= 0 && b < cols - 1) {
          const vx = m.rowHeaderW + (b + 1) * m.cellW - scrollLeft + 0.5;
          ctx.moveTo(vx, yTop);
          ctx.lineTo(vx, yBot);
        }
      }
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      ctx.strokeStyle = 'rgba(10,10,10,0.82)';
      ctx.lineWidth = 3.2;
      ctx.stroke();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Active cell crisp double-outline highlight
    if (hm.activeCi >= firstRow && hm.activeCi <= lastRow && hm.activeGi >= firstCol && hm.activeGi <= lastCol) {
      const sx = m.rowHeaderW + hm.activeGi * m.cellW - scrollLeft + 1;
      const sy = m.colHeaderH + hm.activeCi * m.cellH - scrollTop + 1;
      const sw = m.cellW - 1;
      const sh = m.cellH - 1;
      ctx.strokeStyle = '#0A0A0A';
      ctx.lineWidth = 3;
      ctx.strokeRect(sx - 0.5, sy - 0.5, sw + 1, sh + 1);
      ctx.strokeStyle = p.accentHover || '#00FF41';
      ctx.lineWidth = 1.75;
      ctx.strokeRect(sx + 1, sy + 1, sw - 2, sh - 2);
    }

    ctx.restore();

    // 3. Sticky Column Headers (GPU axis, rotated vertical text)
    ctx.save();
    ctx.beginPath();
    ctx.rect(m.rowHeaderW, 0, cssW - m.rowHeaderW, m.colHeaderH);
    ctx.clip();

    ctx.fillStyle = p.railBg;
    ctx.fillRect(m.rowHeaderW, 0, cssW - m.rowHeaderW, m.colHeaderH);

    for (let gi = firstCol; gi <= lastCol; gi++) {
      const g = hm.gpus[gi];
      const x = m.rowHeaderW + gi * m.cellW - scrollLeft;
      const isHl = gi === hm.activeGi;

      if (isHl) {
        ctx.fillStyle = p.surface2;
        ctx.fillRect(x, 0, m.cellW, m.colHeaderH);
      }

      // Subtle vertical separator
      ctx.fillStyle = p.border;
      ctx.fillRect(x, 0, 1, m.colHeaderH);

      ctx.save();
      ctx.translate(x + m.cellW * 0.5, m.colHeaderH - 7);
      ctx.rotate(-Math.PI / 2);
      ctx.textBaseline = 'middle';

      // Score pill at bottom of vertical label (left in rotated coords)
      ctx.font = `500 9.5px ${p.fontMono}`;
      const scoreStr = String(g.score);
      const scoreW = ctx.measureText(scoreStr).width;
      ctx.textAlign = 'left';
      ctx.fillStyle = isHl ? p.accent : p.ink3;
      ctx.fillText(scoreStr, 0, 0);

      // Short GPU name above score
      ctx.font = `600 10.5px ${p.fontSans}`;
      ctx.fillStyle = isHl ? p.accent : p.ink;
      const avail = m.colHeaderH - 18 - scoreW;
      const label = fitText(ctx, g._short, Math.max(24, avail));
      ctx.fillText(label, scoreW + 5, 0);
      ctx.restore();
    }

    // Bottom header border
    ctx.fillStyle = p.borderStrong;
    ctx.fillRect(m.rowHeaderW, m.colHeaderH - 1, cssW - m.rowHeaderW, 1);
    ctx.restore();

    // 4. Sticky Row Headers (CPU axis)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, m.colHeaderH, m.rowHeaderW, cssH - m.colHeaderH);
    ctx.clip();

    ctx.fillStyle = p.surface;
    ctx.fillRect(0, m.colHeaderH, m.rowHeaderW, cssH - m.colHeaderH);

    for (let ci = firstRow; ci <= lastRow; ci++) {
      const c = hm.cpus[ci];
      const y = m.colHeaderH + ci * m.cellH - scrollTop;
      const isHl = ci === hm.activeCi;

      if (isHl) {
        ctx.fillStyle = p.surface2;
        ctx.fillRect(0, y, m.rowHeaderW, m.cellH);
      }

      ctx.fillStyle = p.border;
      ctx.fillRect(0, y, m.rowHeaderW, 1);

      const midY = y + m.cellH * 0.53;
      ctx.textBaseline = 'middle';

      // CPU score right-aligned
      ctx.font = `500 10px ${p.fontMono}`;
      ctx.textAlign = 'right';
      ctx.fillStyle = isHl ? p.accent : p.ink3;
      ctx.fillText(String(c.score), m.rowHeaderW - 8, midY);

      // CPU short name left-aligned
      ctx.font = `600 11px ${p.fontSans}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = isHl ? p.accent : p.ink;
      const nameLabel = fitText(ctx, c._short, m.rowHeaderW - 46);
      ctx.fillText(nameLabel, 8, midY);
    }

    // Right border of row headers
    ctx.fillStyle = p.borderStrong;
    ctx.fillRect(m.rowHeaderW - 1, m.colHeaderH, 1, cssH - m.colHeaderH);
    ctx.restore();

    // 5. Sticky Top-Left Corner
    ctx.fillStyle = p.railBg;
    ctx.fillRect(0, 0, m.rowHeaderW, m.colHeaderH);
    ctx.fillStyle = p.borderStrong;
    ctx.fillRect(m.rowHeaderW - 1, 0, 1, m.colHeaderH);
    ctx.fillRect(0, m.colHeaderH - 1, m.rowHeaderW, 1);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.font = `500 10.5px ${p.fontSans}`;
    ctx.fillStyle = p.ink2;
    ctx.fillText('CPU ↓  \\  GPU →', 9, m.colHeaderH - 9);

    ctx.font = `500 10px ${p.fontMono}`;
    ctx.fillStyle = p.ink3;
    ctx.fillText(`${rows} CPU × ${cols} GPU`, 9, m.colHeaderH - 25);
  };

  const scheduleDraw = () => {
    if (drawRafId) return;
    drawRafId = window.requestAnimationFrame(drawCanvas);
  };

  // ---------- Mount / Unmount Matrix Container ----------

  const detachCanvasObservers = () => {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (drawRafId) {
      window.cancelAnimationFrame(drawRafId);
      drawRafId = 0;
    }
    canvasEl = null;
    canvasCtx = null;
    stageEl = null;
  };

  const ensureCellInView = (ci, gi) => {
    const wrap = $('hm-matrix-wrap');
    if (!wrap) return;
    const m = getMetrics();
    const cellLeft = gi * m.cellW;
    const cellRight = cellLeft + m.cellW;
    const cellTop = ci * m.cellH;
    const cellBottom = cellTop + m.cellH;
    const visW = Math.max(m.cellW, wrap.clientWidth - m.rowHeaderW);
    const visH = Math.max(m.cellH, wrap.clientHeight - m.colHeaderH);

    if (cellLeft < wrap.scrollLeft) wrap.scrollLeft = cellLeft;
    else if (cellRight > wrap.scrollLeft + visW) wrap.scrollLeft = cellRight - visW;

    if (cellTop < wrap.scrollTop) wrap.scrollTop = cellTop;
    else if (cellBottom > wrap.scrollTop + visH) wrap.scrollTop = cellBottom - visH;
  };

  const hitTestCanvas = (clientX, clientY) => {
    const wrap = $('hm-matrix-wrap');
    if (!wrap || !canvasEl) return null;
    const rect = canvasEl.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const m = getMetrics();

    if (localX < m.rowHeaderW || localY < m.colHeaderH) {
      // Allow hovering headers to inspect that row/col while preserving the other axis
      if (localX < m.rowHeaderW && localY >= m.colHeaderH) {
        const ci = Math.floor((localY - m.colHeaderH + wrap.scrollTop) / m.cellH);
        if (ci >= 0 && ci < hm.cpus.length) return { zone: 'row', ci, gi: hm.activeGi };
      }
      if (localY < m.colHeaderH && localX >= m.rowHeaderW) {
        const gi = Math.floor((localX - m.rowHeaderW + wrap.scrollLeft) / m.cellW);
        if (gi >= 0 && gi < hm.gpus.length) return { zone: 'col', ci: hm.activeCi, gi };
      }
      return null;
    }

    const gi = Math.floor((localX - m.rowHeaderW + wrap.scrollLeft) / m.cellW);
    const ci = Math.floor((localY - m.colHeaderH + wrap.scrollTop) / m.cellH);
    if (ci < 0 || ci >= hm.cpus.length || gi < 0 || gi >= hm.gpus.length) return null;
    return { zone: 'cell', ci, gi };
  };

  const setActiveCell = (ci, gi, scrollIntoView = false) => {
    if (ci < 0 || ci >= hm.cpus.length || gi < 0 || gi >= hm.gpus.length) return;
    const changed = ci !== hm.activeCi || gi !== hm.activeGi;
    hm.activeCi = ci;
    hm.activeGi = gi;
    if (scrollIntoView) ensureCellInView(ci, gi);
    if (changed) {
      updateInspector();
      scheduleDraw();
    }
  };

  const triggerBuildPair = async (cpuId, gpuId, estBudget) => {
    if (!cpuId || !gpuId) return;
    if (typeof bridge().buildFromCpuGpuPair === 'function') {
      await bridge().buildFromCpuGpuPair(cpuId, gpuId, Number(estBudget || 0));
    }
  };

  const renderMatrix = () => {
    const wrap = $('hm-matrix-wrap');
    if (!wrap) return;

    if (hm.loading) {
      detachCanvasObservers();
      wrap.innerHTML = `<div class="hm-empty-box">Расчёт матрицы PassMark × Выгода…</div>`;
      return;
    }

    if (hm.error) {
      detachCanvasObservers();
      wrap.innerHTML = `<div class="hm-empty-box">
        <div>Не удалось загрузить карту сочетаний: ${esc(hm.error)}</div>
        <button type="button" class="btn-secondary btn-sm" id="hm-retry-btn" style="margin-top:10px">Повторить</button>
      </div>`;
      return;
    }

    if (!hm.cpus.length || !hm.gpus.length) {
      detachCanvasObservers();
      wrap.innerHTML = `<div class="hm-empty-box">По текущим фильтрам не найдено сочетаний CPU и GPU. Ослабьте ограничение цены пары или брендов.</div>`;
      return;
    }

    if (!canvasEl || !stageEl || !wrap.contains(canvasEl)) {
      wrap.innerHTML = '';
      stageEl = document.createElement('div');
      stageEl.className = 'hm-canvas-stage';

      canvasEl = document.createElement('canvas');
      canvasEl.className = 'hm-canvas';
      canvasEl.tabIndex = 0;
      canvasEl.setAttribute('role', 'application');
      canvasEl.setAttribute('aria-label', 'Тепловая карта CPU и GPU. Используйте стрелки для навигации и Enter для сборки ПК.');

      stageEl.appendChild(canvasEl);
      wrap.appendChild(stageEl);
      canvasCtx = canvasEl.getContext('2d', { alpha: false });

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => {
          syncCanvasSize();
          scheduleDraw();
        });
        resizeObserver.observe(wrap);
      }

      canvasEl.addEventListener('pointerdown', (e) => {
        lastPointerType = e.pointerType || 'mouse';
      });

      canvasEl.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch') return;
        const hit = hitTestCanvas(e.clientX, e.clientY);
        if (!hit) {
          canvasEl.style.cursor = 'default';
          return;
        }
        canvasEl.style.cursor = hit.zone === 'cell' ? 'pointer' : 'default';
        if (hit.zone === 'cell') {
          setActiveCell(hit.ci, hit.gi, false);
        }
      });

      canvasEl.addEventListener('click', (e) => {
        const hit = hitTestCanvas(e.clientX, e.clientY);
        if (!hit) return;
        if (hit.zone !== 'cell') {
          setActiveCell(hit.ci, hit.gi, false);
          return;
        }
        const alreadyActive = hit.ci === hm.activeCi && hit.gi === hm.activeGi;
        if (lastPointerType === 'touch' && !alreadyActive) {
          setActiveCell(hit.ci, hit.gi, false);
          return;
        }
        setActiveCell(hit.ci, hit.gi, false);
        const cpu = hm.cpus[hit.ci];
        const gpu = hm.gpus[hit.gi];
        const cell = getCellDetails(hit.ci, hit.gi);
        if (cpu && gpu && cell) {
          triggerBuildPair(cpu.id, gpu.id, cell.est_build_price);
        }
      });

      canvasEl.addEventListener('keydown', (e) => {
        const ci = hm.activeCi;
        const gi = hm.activeGi;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          const cpu = hm.cpus[ci];
          const gpu = hm.gpus[gi];
          const cell = getCellDetails(ci, gi);
          if (cpu && gpu && cell) triggerBuildPair(cpu.id, gpu.id, cell.est_build_price);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          setActiveCell(ci, Math.min(hm.gpus.length - 1, gi + 1), true);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setActiveCell(ci, Math.max(0, gi - 1), true);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          setActiveCell(Math.min(hm.cpus.length - 1, ci + 1), gi, true);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setActiveCell(Math.max(0, ci - 1), gi, true);
        } else if (e.key === 'Home') {
          e.preventDefault();
          setActiveCell(ci, 0, true);
        } else if (e.key === 'End') {
          e.preventDefault();
          setActiveCell(ci, hm.gpus.length - 1, true);
        }
      });
    }

    readThemePalette();
    syncCanvasSize();
    scheduleDraw();
  };

  const renderAll = () => {
    renderToolbar();
    renderTopStrip();
    updateInspector();
    renderMatrix();
    renderLegend();
    renderMethodology();
  };

  const applyLocalFiltersAndRender = () => {
    if (!hm.rawCpus.length && !hm.rawGpus.length) {
      renderAll();
      return;
    }
    recomputeMatrix();
    const wrap = $('hm-matrix-wrap');
    if (wrap) {
      wrap.scrollLeft = 0;
      wrap.scrollTop = 0;
    }
    renderAll();
  };

  // ---------- Network Loader (Compact JSON, Fetched Once per store_filter) ----------

  const load = async (force = false) => {
    const st = bridge().getState ? bridge().getState() : { storeFilter: 'all' };
    const storeFilter = st.storeFilter || 'all';

    if (!force && hm.rawCpus.length && hm.rawStoreKey === storeFilter) {
      renderAll();
      return;
    }

    hm.loading = true;
    hm.error = null;
    hm.rawStoreKey = storeFilter;
    renderAll();

    try {
      const qs = new URLSearchParams({ store_filter: storeFilter, compact: '1' });
      const resp = await fetch(`/api/heatmap?${qs.toString()}`);
      const json = await resp.json();
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${resp.status}`);
      }
      hm.rawCpus = Array.isArray(json.cpus) ? json.cpus : [];
      hm.rawGpus = Array.isArray(json.gpus) ? json.gpus : [];
      hm.supportBaseline = Number(json.support_baseline || 0);
      hm.normBounds = json.norm_bounds || null;
      hm.methodology = json.methodology || null;
      hm.loading = false;
      recomputeMatrix();
      renderAll();
    } catch (err) {
      hm.loading = false;
      hm.error = err?.message || 'Ошибка сети';
      renderAll();
    }
  };

  // ---------- Events ----------

  const bindEvents = () => {
    const view = $('view-heatmap');
    if (!view || view.dataset.hmBound) return;
    view.dataset.hmBound = '1';

    view.addEventListener('click', (e) => {
      const segBtn = e.target.closest('[data-hm-filter]');
      if (segBtn) {
        const key = segBtn.dataset.hmFilter;
        const val = segBtn.dataset.hmVal;
        if (key && val && hm[key] !== val) {
          hm[key] = val;
          applyLocalFiltersAndRender();
        }
        return;
      }

      if (e.target.closest('#hm-toggle-fullscreen')) {
        setFullscreen(!hm.fullscreen);
        return;
      }

      if (e.target.closest('#hm-toggle-weights')) {
        hm.showWeights = !hm.showWeights;
        renderToolbar();
        renderMethodology();
        return;
      }

      if (e.target.closest('#hm-retry-btn')) {
        load(true);
        return;
      }

      const buildBtn = e.target.closest('[data-hm-build-cpu][data-hm-build-gpu]');
      if (buildBtn && !buildBtn.disabled) {
        triggerBuildPair(
          buildBtn.dataset.hmBuildCpu,
          buildBtn.dataset.hmBuildGpu,
          Number(buildBtn.dataset.hmBuildBudget || 0)
        );
      }
    });

    view.addEventListener('change', (e) => {
      if (e.target.id === 'hm-max-price') {
        hm.maxPairPrice = Number(e.target.value || 0);
        applyLocalFiltersAndRender();
      } else if (e.target.id === 'hm-corridor-only') {
        hm.onlyCorridor = Boolean(e.target.checked);
        applyLocalFiltersAndRender();
      }
    });

    const wrap = $('hm-matrix-wrap');
    wrap?.addEventListener(
      'scroll',
      () => {
        scheduleDraw();
      },
      { passive: true }
    );

    if (typeof MutationObserver !== 'undefined') {
      themeObserver = new MutationObserver(() => {
        readThemePalette();
        scheduleDraw();
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }

    if (document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (canvasEl && hm.cpus.length) scheduleDraw();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && hm.fullscreen) {
        setFullscreen(false);
      }
    });
  };

  bindEvents();

  window.KonfigHeatmap = {
    load,
    refresh: () => load(true),
    exitFullscreen: () => {
      if (hm.fullscreen) setFullscreen(false);
    },
  };
})();
