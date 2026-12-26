(() => {
  'use strict';

  const DRAFT_KEY = 'konfig_configurator_draft_v1';
  const PAGE_LIMIT = 24;

  const SLOT_META = {
    cpu: { label: 'Процессор', plural: 'Процессоры', required: true, added: 'Процессор добавлен' },
    mobo: { label: 'Материнская плата', plural: 'Материнские платы', required: true, added: 'Материнская плата добавлена' },
    psu: { label: 'Блок питания', plural: 'Блоки питания', required: true, added: 'Блок питания добавлен' },
    case: { label: 'Корпус', plural: 'Корпуса', required: true, added: 'Корпус добавлен' },
    gpu: { label: 'Видеокарта', plural: 'Видеокарты', required: false, added: 'Видеокарта добавлена' },
    cooler: { label: 'Охлаждение процессора', plural: 'Охлаждение CPU', required: true, added: 'Охлаждение добавлено' },
    ram: { label: 'Оперативная память', plural: 'Оперативная память', required: true, added: 'Оперативная память добавлена' },
    ssd: { label: 'Накопитель SSD', plural: 'SSD накопители', required: true, added: 'SSD добавлен' },
    hdd: { label: 'Жёсткий диск HDD', plural: 'Жёсткие диски HDD', required: false, added: 'Жёсткий диск добавлен' },
    monitor: { label: 'Монитор', plural: 'Мониторы', required: false, added: 'Монитор добавлен' },
  };

  const REQUIRED_GROUP_SLOTS = ['cpu', 'mobo', 'psu', 'case', 'gpu', 'cooler', 'ram', 'ssd'];
  const OPTIONAL_GROUP_SLOTS = ['hdd', 'monitor'];
  const ALL_SLOTS = [...REQUIRED_GROUP_SLOTS, ...OPTIONAL_GROUP_SLOTS];

  const STORE_LABELS = {
    dns: 'DNS',
    compday: 'CompDay',
    regard: 'Регард',
    '28bit': '28bit',
    oldi: 'ОЛДИ',
    kns: 'KNS',
  };

  const $ = (id) => document.getElementById(id);
  const B = () => window.KonfigBridge || {};
  const H = () => window.KonfigHub || {};
  const IC = () => window.KonfigIcons || {};
  const esc = (s) => (B().esc ? B().esc(s) : String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'));
  const safeImgUrl = (u) => (B().safeImgUrl ? B().safeImgUrl(u) : '');
  const fmtPrice = (v) => `${Math.round(Number(v || 0)).toLocaleString('ru-RU')} ₽`;
  const toast = (m) => (B().showToast ? B().showToast(m) : null);

  const pluralItems = (n) => {
    const abs = Math.abs(n) % 100;
    const mod = abs % 10;
    if (abs >= 11 && abs <= 19) return `${n} товаров`;
    if (mod === 1) return `${n} товар`;
    if (mod >= 2 && mod <= 4) return `${n} товара`;
    return `${n} товаров`;
  };

  const getFallbackIcon = (slot) => {
    const icons = B().CATEGORY_ICONS || {};
    if (icons[slot]) return icons[slot];
    return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><circle cx="12" cy="12" r="3"/></svg>';
  };

  const cfg = {
    partIds: {},
    selectedOffers: {},
    autoProfile: 'gaming',
    evaluation: null,
    loadingEval: false,
    evalAbort: null,
    // Picker state
    pickerSlot: null,
    pickerStores: [],
    pickerQ: '',
    pickerFilterQ: '',
    pickerSort: 'benefit_desc',
    pickerOnlyCompat: true,
    pickerMinPrice: '',
    pickerMaxPrice: '',
    pickerSpecFilters: {},
    pickerOffset: 0,
    pickerTotalFiltered: 0,
    pickerItems: [],
    pickerPayload: null,
    pickerAbort: null,
    pickerSearchTimer: null,
    pickerScrollOpen: {},
  };

  // ---------- Persistence ----------

  const loadDraft = () => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        cfg.partIds = parsed.partIds && typeof parsed.partIds === 'object' ? parsed.partIds : {};
        cfg.selectedOffers = parsed.selectedOffers && typeof parsed.selectedOffers === 'object' ? parsed.selectedOffers : {};
        if (parsed.autoProfile) cfg.autoProfile = parsed.autoProfile;
      }
    } catch {
      // ignore
    }
  };

  const saveDraft = () => {
    try {
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({
          partIds: cfg.partIds,
          selectedOffers: cfg.selectedOffers,
          autoProfile: cfg.autoProfile,
        })
      );
    } catch {
      // ignore
    }
    syncNavCountBadge();
  };

  const countSelectedParts = () => ALL_SLOTS.filter((s) => Boolean(cfg.partIds[s])).length;

  const syncNavCountBadge = () => {
    const badge = $('nav-cfg-count');
    if (!badge) return;
    const ev = cfg.evaluation;
    const filled = countSelectedParts();
    if (filled === 0) {
      badge.classList.add('is-hidden');
      return;
    }
    if (ev?.progress) {
      badge.textContent = `${ev.progress.required_filled}/${ev.progress.required_total}`;
    } else {
      badge.textContent = String(filled);
    }
    badge.classList.remove('is-hidden');
  };

  // ---------- Render Main Workbench ----------

  const renderSlotRow = (slot) => {
    const meta = SLOT_META[slot] || { label: slot, required: false };
    const ev = cfg.evaluation;
    const part = ev?.parts?.[slot] || null;
    const needsGpu = Boolean(ev?.progress?.needs_gpu);
    const isRequired = slot === 'gpu' ? needsGpu : meta.required;
    const selectedId = cfg.partIds[slot];

    if (!selectedId || !part) {
      const isPendingLoad = Boolean(selectedId && cfg.loadingEval);
      const badgeHtml = isPendingLoad
        ? '<span class="cfg-slot-req">Загрузка…</span>'
        : slot === 'gpu' && needsGpu
          ? '<span class="cfg-slot-req is-need-gpu">Нужна видеокарта</span>'
          : isRequired
            ? '<span class="cfg-slot-req">Обязательно</span>'
            : '<span class="cfg-slot-req is-opt">Опционально</span>';

      return `<div class="cfg-slot-row" data-slot="${slot}">
        <div class="cfg-slot-empty-left">
          <span class="cfg-slot-icon" aria-hidden="true">${getFallbackIcon(slot)}</span>
          <span class="cfg-slot-label">${esc(meta.label)}</span>
        </div>
        <div class="cfg-slot-empty-right">
          ${badgeHtml}
          <button type="button" class="btn-secondary btn-sm cfg-add-btn" data-cfg-pick="${slot}">Добавить</button>
        </div>
      </div>`;
    }

    const slotAudit = ev?.by_slot?.[slot] || { status: 'ok', messages: [] };
    const statusCls = slotAudit.status === 'error' ? 'is-err' : slotAudit.status === 'warning' ? 'is-warn' : 'is-ok';
    const statusText =
      slotAudit.status === 'error'
        ? 'Несовместимо'
        : slotAudit.status === 'warning'
          ? 'Предупреждение'
          : 'Совместимо';
    const statusDetail = slotAudit.messages?.[0] || '';
    const specs = (H().formatItemSpecs ? H().formatItemSpecs(part) : []).slice(0, 4).join(', ');
    const thumbSrc = safeImgUrl(part.image_url);
    const thumbHtml = thumbSrc
      ? `<img class="part-thumb-img" src="${esc(thumbSrc)}" alt="${esc(part.name)}" width="52" height="52" loading="lazy" referrerpolicy="no-referrer"><span class="part-thumb-fallback is-hidden">${getFallbackIcon(slot)}</span>`
      : `<span class="part-thumb-fallback">${getFallbackIcon(slot)}</span>`;

    const an = part.analytics || {};
    const score = Number.isFinite(Number(an.score)) ? Math.round(Number(an.score)) : Math.round(Number(part.overall_score || 50));
    const ben = Number.isFinite(Number(an.benefit)) ? Math.round(Number(an.benefit)) : Math.round(Number(part.value_index || 0));
    const storesCount = (part.offers || []).length;

    return `<div class="cfg-slot-row is-filled ${slotAudit.status !== 'ok' ? `has-${slotAudit.status}` : ''}" data-slot="${slot}">
      <div class="cfg-slot-filled-main">
        <div class="cfg-slot-thumb" data-open-history="${esc(part.id)}" tabindex="0">${thumbHtml}</div>
        <div class="cfg-slot-info">
          <div class="cfg-slot-kicker">
            <span class="cfg-slot-cat">${esc(meta.label)}</span>
            <span class="cfg-compat-pill ${statusCls}" title="${esc(statusDetail)}">
              <span class="cfg-compat-dot" aria-hidden="true"></span>
              <span>${esc(statusText)}</span>
            </span>
          </div>
          <button type="button" class="cfg-slot-title" data-open-history="${esc(part.id)}">${esc(part.name)}</button>
          ${specs ? `<div class="cfg-slot-specs">${esc(specs)}</div>` : ''}
          <div class="cfg-slot-metrics">
            <span class="part-metric-pill">Балл <strong>${score}</strong>/100</span>
            <span class="part-metric-pill is-benefit">Выгода <strong>${ben}</strong>/100</span>
            <span class="cfg-store-tag">${esc(part.store || 'РФ')}${storesCount > 1 ? `, +${storesCount - 1} маг.` : ''}</span>
          </div>
          ${statusDetail ? `<div class="cfg-slot-note ${statusCls}">${esc(statusDetail)}</div>` : ''}
        </div>
      </div>

      <div class="cfg-slot-right">
        <div class="cfg-slot-price">${fmtPrice(part.price)}</div>
        <div class="cfg-slot-actions">
          <button type="button" class="row-tool-btn" data-cfg-pick="${slot}" title="Заменить ${esc(meta.label.toLowerCase())}">Заменить</button>
          <button type="button" class="row-tool-btn cfg-rm-btn" data-cfg-remove="${slot}" title="Убрать из сборки" aria-label="Убрать">×</button>
        </div>
      </div>
    </div>`;
  };

  const renderWorkbench = () => {
    const reqBox = $('cfg-required-slots');
    const optBox = $('cfg-optional-slots');
    if (!reqBox || !optBox) return;

    reqBox.innerHTML = REQUIRED_GROUP_SLOTS.map(renderSlotRow).join('');
    optBox.innerHTML = OPTIONAL_GROUP_SLOTS.map(renderSlotRow).join('');
    B().attachThumbFallback?.(reqBox);
    B().attachThumbFallback?.(optBox);

    const ev = cfg.evaluation;
    const prog = ev?.progress || {
      required_filled: 0,
      required_total: 7,
      missing_required: [...REQUIRED_GROUP_SLOTS.filter((s) => s !== 'gpu')],
      total_selected: countSelectedParts(),
      needs_gpu: false,
      complete: false,
    };

    const pct = prog.required_total > 0 ? Math.round((prog.required_filled / prog.required_total) * 100) : 0;
    if ($('cfg-req-counter')) $('cfg-req-counter').textContent = `${prog.required_filled} / ${prog.required_total}`;
    if ($('cfg-progress-fill')) {
      $('cfg-progress-fill').style.width = `${pct}%`;
      $('cfg-progress-fill').classList.toggle('is-complete', prog.complete);
    }
    if ($('cfg-progress-dot')) {
      $('cfg-progress-dot').className = `cfg-progress-dot ${
        ev?.errors?.length ? 'is-err' : prog.complete ? 'is-ok' : prog.total_selected > 0 ? 'is-warn' : ''
      }`;
    }

    syncNavCountBadge();

    // Compatibility issues stack
    const issuesBox = $('cfg-issues-box');
    if (issuesBox) {
      const allIssues = [...(ev?.errors || []), ...(ev?.warnings || [])];
      if (!allIssues.length) {
        issuesBox.classList.add('is-hidden');
        issuesBox.innerHTML = '';
      } else {
        issuesBox.classList.remove('is-hidden');
        issuesBox.innerHTML = allIssues
          .map((iss) => {
            const cls = iss.severity === 'error' ? 'is-error' : 'is-warning';
            const icon = iss.severity === 'error' ? IC().x || '' : IC().alert || '';
            return `<div class="issue-card ${cls}">
              <div class="issue-title">${icon}<span>${esc(iss.title)}</span></div>
              <div class="issue-detail">${esc(iss.detail)}</div>
            </div>`;
          })
          .join('');
      }
    }

    // Compact Gaming & LLM Preview
    const perfCard = $('cfg-perf-preview');
    if (perfCard) {
      const bm = ev?.benchmarks;
      if (!bm || (!bm.games_by_res?.['1440p']?.length && !bm.llm_benchmarks?.length)) {
        perfCard.classList.add('is-hidden');
        perfCard.innerHTML = '';
      } else {
        const games = (bm.games_by_res?.['1440p'] || []).slice(0, 4);
        const llms = (bm.llm_benchmarks || []).slice(0, 3);
        const vComps = Array.isArray(ev.virtual_components) ? ev.virtual_components : [];
        const estMissing = [
          vComps.includes('mobo') || !ev.parts?.mobo ? 'плата' : '',
          vComps.includes('ram') || !ev.parts?.ram ? 'ОЗУ' : '',
        ].filter(Boolean);
        const labelTxt = bm.methodology_label || 'Расчётная оценка';
        const calTxt = bm.calibration_date ? ` (${bm.calibration_date})` : '';
        const estNote =
          ev.benchmarks_estimated && estMissing.length
            ? `Виртуальная подстановка: ${estMissing.join(' и ')} — уточнится после выбора`
            : 'Расчётная модель по выбранным CPU, GPU и памяти (до ±7%)';
        perfCard.classList.remove('is-hidden');
        perfCard.innerHTML = `
          <div class="cfg-perf-head">
            <div>
              <h2 class="card-heading">Прогноз производительности <span class="bench-method-badge">${esc(labelTxt)}${esc(calTxt)}</span></h2>
              <p class="field-hint">${esc(estNote)}</p>
            </div>
          </div>
          <div class="cfg-perf-cols">
            <div>
              <div class="cfg-perf-sub">Игры в 1440p (средний FPS)</div>
              <div class="cfg-perf-list">
                ${games
                  .map(
                    (g) => `<div class="cfg-perf-row">
                      <span>${esc(g.name)}</span>
                      <strong class="fps-val-mono">${esc(g.fps_range)} FPS</strong>
                    </div>`
                  )
                  .join('')}
              </div>
            </div>
            <div>
              <div class="cfg-perf-sub">Нейросети / LLM в VRAM</div>
              <div class="cfg-perf-list">
                ${llms
                  .map(
                    (m) => `<div class="cfg-perf-row">
                      <span>${esc(m.model.replace(/\s*\([^)]*\)/g, ''))}</span>
                      <strong class="fps-val-mono">${m.tok_s} tok/s</strong>
                    </div>`
                  )
                  .join('')}
              </div>
            </div>
          </div>`;
      }
    }

    // Right Summary Dock
    const emptyDock = $('cfg-summary-empty');
    const activeDock = $('cfg-summary-active');
    const hasAny = countSelectedParts() > 0;
    emptyDock?.classList.toggle('is-hidden', hasAny);
    activeDock?.classList.toggle('is-hidden', !hasAny);

    if (!hasAny) return;

    const total = Number(ev?.pricing?.total_price || 0);
    if ($('cfg-sum-count')) $('cfg-sum-count').textContent = pluralItems(prog.total_selected);
    const priceEl = $('cfg-total-price');
    if (priceEl) {
      if (window.KonfigMotion?.tweenPrice) window.KonfigMotion.tweenPrice(priceEl, total, fmtPrice);
      else priceEl.textContent = fmtPrice(total);
    }

    const deliv = ev?.pricing?.delivery;
    const delivEl = $('cfg-delivery-strip');
    if (delivEl) {
      delivEl.textContent = deliv
        ? deliv.pickup_free
          ? `Самовывоз в г. ${deliv.city?.name}: 0 ₽ (${deliv.store_shipments_count} магаз.)`
          : `Доставка в г. ${deliv.city?.name}: ~${fmtPrice(deliv.total_cost)} (${deliv.store_shipments_count} отпр., ${deliv.days_label})`
        : '';
    }

    const savEl = $('cfg-savings-strip');
    if (savEl) {
      const sav = Number(ev?.pricing?.multi_store_savings || 0);
      const storesCnt = Number(ev?.pricing?.stores_count || 0);
      savEl.innerHTML = [
        storesCnt > 0 ? `<span class="fact-chip">Магазинов: ${storesCnt}</span>` : '',
        sav > 0 ? `<span class="fact-chip is-save">Экономия на витринах: ${fmtPrice(sav)}</span>` : '',
      ]
        .filter(Boolean)
        .join('');
    }

    // Telemetry grid (Balance + Wattage/PSU + Acoustics)
    const telBox = $('cfg-telemetry-box');
    if (telBox) {
      const t = ev?.telemetry || {};
      const balVal = t.balance ? `${t.balance.score}/100` : '—';
      const balSub = t.balance ? t.balance.status : 'Баланс CPU/GPU';
      const watVal = t.peak_power_w > 0 ? `${t.peak_power_w} Вт` : '—';
      const watSub =
        t.psu_wattage > 0
          ? `БП ${t.psu_wattage} Вт${t.psu_headroom_w !== null ? ` (${t.psu_headroom_w >= 0 ? `+${t.psu_headroom_w}` : t.psu_headroom_w} Вт)` : ''}`
          : t.recommended_psu_w > 0
            ? `БП от ${t.recommended_psu_w} Вт`
            : 'Мощность';
      const watTitle =
        t.psu_wattage > 0 && t.psu_headroom_w !== null
          ? `Пиковая нагрузка ~${t.peak_power_w} Вт, блок питания ${t.psu_wattage} Вт (запас ${t.psu_headroom_w >= 0 ? '+' : ''}${t.psu_headroom_w} Вт)`
          : watSub;
      const noiseVal = t.noise_dba ? `${t.noise_dba} дБА` : '—';
      const noiseSub = t.noise_label || 'Акустика';

      telBox.innerHTML = `
        <div class="cfg-tel-cell" title="${esc(balSub)}">
          <strong>${esc(balVal)}</strong>
          <span>${esc(t.balance ? 'Баланс пары' : 'Баланс CPU/GPU')}</span>
        </div>
        <div class="cfg-tel-cell" title="${esc(watTitle)}">
          <strong>${esc(watVal)}</strong>
          <span>${esc(watSub)}</span>
        </div>
        <div class="cfg-tel-cell">
          <strong>${esc(noiseVal)}</strong>
          <span>${esc(noiseSub)}</span>
        </div>`;
    }

    // Missing required checklist
    const missBox = $('cfg-missing-box');
    if (missBox) {
      const missing = prog.missing_required || [];
      if (!missing.length) {
        missBox.classList.add('is-hidden');
        missBox.innerHTML = '';
      } else {
        missBox.classList.remove('is-hidden');
        missBox.innerHTML = `
          <div class="cfg-missing-head">Отсутствуют обязательные комплектующие</div>
          <p class="cfg-side-sub">Добавьте оставшиеся узлы для завершения сборки:</p>
          <div class="cfg-missing-chips">
            ${missing
              .map(
                (slot) =>
                  `<button type="button" class="chip-btn cfg-missing-chip" data-cfg-pick="${slot}">+ ${esc(SLOT_META[slot]?.label || slot)}</button>`
              )
              .join('')}
          </div>`;
      }
    }

    // Save button contextual text
    const saveBtn = $('cfg-save-btn');
    if (saveBtn) {
      saveBtn.textContent = prog.complete ? 'Сохранить сборку' : prog.total_selected >= 2 ? 'Сохранить связку' : 'Сохранить';
    }
    if ($('cfg-auto-profile')) $('cfg-auto-profile').value = cfg.autoProfile;
  };

  // ---------- Evaluate API Call ----------

  const evaluateBuild = async () => {
    const count = countSelectedParts();
    if (count === 0) {
      cfg.evaluation = null;
      renderWorkbench();
      return;
    }

    if (cfg.evalAbort) cfg.evalAbort.abort();
    const ctrl = new AbortController();
    cfg.evalAbort = ctrl;
    cfg.loadingEval = true;
    renderWorkbench();

    try {
      const city = B().getCity ? B().getCity() : 'kamensk';
      const res = await fetch('/api/configurator/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          city,
          profile: cfg.autoProfile,
          part_ids: cfg.partIds,
          selected_offers: cfg.selectedOffers,
        }),
      });
      const data = await res.json();
      if (!data.ok) return;
      cfg.evaluation = data;
      // Drop any invalid/deleted part IDs not found in catalog
      for (const s of ALL_SLOTS) {
        if (cfg.partIds[s] && !data.parts?.[s]) {
          delete cfg.partIds[s];
        }
      }
      saveDraft();
    } catch (err) {
      if (err?.name === 'AbortError') return;
    } finally {
      cfg.loadingEval = false;
      renderWorkbench();
    }
  };

  // ---------- DNS-Style Component Picker Modal ----------

  const fetchPickerCandidates = async (append = false) => {
    const slot = cfg.pickerSlot;
    if (!slot) return;
    if (!append) cfg.pickerOffset = 0;

    const listEl = $('cfg-cand-list');
    if (!append && listEl) {
      listEl.innerHTML = window.KonfigMotion?.skeletonCards?.(4) || '<p class="field-hint">Загрузка совместимых моделей…</p>';
    }

    if (cfg.pickerAbort) cfg.pickerAbort.abort();
    const ctrl = new AbortController();
    cfg.pickerAbort = ctrl;

    const selectedOthers = {};
    for (const [k, v] of Object.entries(cfg.partIds)) {
      if (k !== slot && v) selectedOthers[k] = v;
    }

    try {
      const res = await fetch('/api/configurator/candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          category: slot,
          selected_ids: selectedOthers,
          store_filter: cfg.pickerStores.length ? cfg.pickerStores.join(',') : 'all',
          q: cfg.pickerQ.trim(),
          sort: cfg.pickerSort,
          only_compatible: cfg.pickerOnlyCompat,
          spec_filters: cfg.pickerSpecFilters,
          min_price: Number(cfg.pickerMinPrice || 0) || undefined,
          max_price: Number(cfg.pickerMaxPrice || 0) || undefined,
          limit: PAGE_LIMIT,
          offset: cfg.pickerOffset,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        if (listEl) listEl.innerHTML = `<p class="field-hint">${esc(data.error || 'Не удалось загрузить модели')}</p>`;
        return;
      }

      cfg.pickerPayload = data;
      cfg.pickerTotalFiltered = Number(data.counts?.filtered || 0);
      const incoming = data.items || [];
      cfg.pickerItems = append ? [...cfg.pickerItems, ...incoming] : incoming;

      renderPickerHeaderAndSidebar(data);
      renderPickerChips(data);
      renderPickerCandidates();
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (listEl) listEl.innerHTML = '<p class="field-hint">Ошибка загрузки списка комплектующих.</p>';
    }
  };

  const renderPickerHeaderAndSidebar = (data) => {
    const slot = cfg.pickerSlot;
    const meta = SLOT_META[slot] || { plural: slot };
    const counts = data.counts || {};
    if ($('cfg-picker-title')) {
      $('cfg-picker-title').textContent = `${meta.plural} (${counts.filtered ?? 0} моделей)`;
    }
    if ($('cfg-picker-sub')) {
      const compatTxt =
        counts.incompatible > 0
          ? `Совместимо с вашей сборкой: ${counts.compatible} из ${counts.total}`
          : `Всего в каталоге: ${counts.total}`;
      $('cfg-picker-sub').textContent = compatTxt;
    }

    // Stores filter
    const storesEl = $('cfg-picker-stores');
    if (storesEl) {
      const metaStores = B().getMeta?.()?.stores || [];
      const storeCounts = data.store_counts || {};
      const storeRows = Object.entries(storeCounts)
        .filter(([, cnt]) => cnt > 0)
        .sort((a, b) => b[1] - a[1]);
      const selSet = new Set(cfg.pickerStores);

      storesEl.innerHTML = `
        <details class="cfg-facet-group" open>
          <summary class="cfg-facet-summary">Магазины</summary>
          <div class="cfg-facet-body">
            <div class="store-chips-wrap">
              <button type="button" class="store-chip ${!cfg.pickerStores.length ? 'is-active' : ''}" data-cfg-store="all">Все</button>
              ${storeRows
                .map(([sid, cnt]) => {
                  const found = metaStores.find((s) => s.id === sid);
                  const label = found?.name || STORE_LABELS[sid] || sid;
                  const active = selSet.has(sid);
                  return `<button type="button" class="store-chip ${active ? 'is-active' : ''}" data-cfg-store="${esc(sid)}">
                    <span>${esc(label)}</span>
                    <span class="store-chip-meta">${cnt}</span>
                  </button>`;
                })
                .join('')}
            </div>
          </div>
        </details>`;
    }

    // Price block
    const priceEl = $('cfg-picker-price-block');
    if (priceEl) {
      const pb = data.price_bounds || { min: 0, max: 0 };
      const minV = Number(pb.min || 0);
      const maxV = Number(pb.max || 0);
      const brackets = [];
      if (maxV > minV + 3000) {
        const span = maxV - minV;
        const step = Math.max(2000, Math.round(span / 4 / 1000) * 1000);
        const b1 = Math.ceil((minV + step) / 1000) * 1000;
        const b2 = Math.ceil((minV + step * 2) / 1000) * 1000;
        const b3 = Math.ceil((minV + step * 3) / 1000) * 1000;
        brackets.push([0, b1, `До ${b1.toLocaleString('ru-RU')} ₽`]);
        if (b2 > b1) brackets.push([b1 + 1, b2, `${b1.toLocaleString('ru-RU')} – ${b2.toLocaleString('ru-RU')} ₽`]);
        if (b3 > b2) brackets.push([b2 + 1, b3, `${b2.toLocaleString('ru-RU')} – ${b3.toLocaleString('ru-RU')} ₽`]);
        brackets.push([b3 + 1, 0, `${b3.toLocaleString('ru-RU')} ₽ и выше`]);
      }
      priceEl.innerHTML = `
        <details class="cfg-facet-group" open>
          <summary class="cfg-facet-summary">Цена (₽)</summary>
          <div class="cfg-facet-body">
            <div class="field-grid-2">
              <input type="number" id="cfg-price-min" class="field-input field-input-sm" min="0" step="500" value="${esc(cfg.pickerMinPrice)}" placeholder="${minV ? `от ${minV >= 100000 ? `${Math.floor(minV / 1000)}К` : minV}` : 'от'}">
              <input type="number" id="cfg-price-max" class="field-input field-input-sm" min="0" step="500" value="${esc(cfg.pickerMaxPrice)}" placeholder="${maxV ? `до ${maxV >= 100000 ? `${Math.ceil(maxV / 1000)}К` : maxV}` : 'до'}">
            </div>
            ${
              brackets.length
                ? `<div class="cfg-price-brackets">
                    ${brackets
                      .map(([lo, hi, label]) => {
                        const isCur = Number(cfg.pickerMinPrice || 0) === lo && Number(cfg.pickerMaxPrice || 0) === hi;
                        return `<button type="button" class="cfg-bracket-btn ${isCur ? 'is-active' : ''}" data-cfg-bracket-min="${lo}" data-cfg-bracket-max="${hi}">${esc(label)}</button>`;
                      })
                      .join('')}
                  </div>`
                : ''
            }
          </div>
        </details>`;
    }

    // Dynamic Spec Facets
    const facetsEl = $('cfg-picker-facets');
    if (facetsEl) {
      const fields = (data.facets?.fields || []).filter((f) => f.key !== 'price');
      const fq = cfg.pickerFilterQ.trim().toLowerCase().replaceAll('ё', 'е');
      const filteredFields = fq
        ? fields.filter((f) => {
            const hay = [f.label, f.key, ...(f.options || []).map((o) => o.label)].join(' ').toLowerCase().replaceAll('ё', 'е');
            return hay.includes(fq);
          })
        : fields;

      if (!filteredFields.length) {
        facetsEl.innerHTML = '<p class="field-hint">Нет характеристик по этому запросу.</p>';
        return;
      }

      facetsEl.innerHTML = filteredFields
        .map((f, idx) => {
          const active = cfg.pickerSpecFilters[f.key];
          const hasActive = Boolean(active);
          const isOpen = Boolean(cfg.pickerScrollOpen[`${slot}:${f.key}`] ?? (hasActive || idx < 3 || fq));
          let bodyHtml = '';

          if (f.kind === 'bool') {
            const cur = active?.kind === 'bool' ? String(active.value) : 'any';
            bodyHtml = `<div class="seg-mini">
              <button type="button" class="seg-btn ${cur === 'any' ? 'is-active' : ''}" data-cfg-bool-key="${esc(f.key)}" data-cfg-bool-val="any">Все</button>
              <button type="button" class="seg-btn ${cur === 'true' ? 'is-active' : ''}" data-cfg-bool-key="${esc(f.key)}" data-cfg-bool-val="true">Да (${f.true_count || 0})</button>
              <button type="button" class="seg-btn ${cur === 'false' ? 'is-active' : ''}" data-cfg-bool-key="${esc(f.key)}" data-cfg-bool-val="false">Нет (${f.false_count || 0})</button>
            </div>`;
          } else if (f.kind === 'range') {
            const minVal = active?.kind === 'range' && active.min !== undefined ? String(active.min) : '';
            const maxVal = active?.kind === 'range' && active.max !== undefined ? String(active.max) : '';
            const quick =
              Array.isArray(f.options) && f.options.length > 0 && f.options.length <= 8
                ? `<div class="cfg-enum-list">
                    ${f.options
                      .map((o) => {
                        const numV = Number(o.value);
                        const isExact = active?.kind === 'range' && active.min === numV && active.max === numV;
                        return `<button type="button" class="cfg-enum-opt ${isExact ? 'is-active' : ''}" data-cfg-range-chip-key="${esc(f.key)}" data-cfg-range-chip-val="${esc(o.value)}">
                          <span>${esc(o.label)}</span>
                          <span class="store-chip-meta">${o.count}</span>
                        </button>`;
                      })
                      .join('')}
                  </div>`
                : '';
            bodyHtml = `<div class="field-grid-2">
              <input type="number" class="field-input field-input-sm" data-cfg-range-key="${esc(f.key)}" data-cfg-range-bound="min" value="${esc(minVal)}" placeholder="от ${esc(f.min ?? '')}">
              <input type="number" class="field-input field-input-sm" data-cfg-range-key="${esc(f.key)}" data-cfg-range-bound="max" value="${esc(maxVal)}" placeholder="до ${esc(f.max ?? '')}">
            </div>${quick}`;
          } else {
            const opts = f.options || [];
            const selSet = new Set(active?.kind === 'enum' ? active.values : []);
            const visibleOpts = fq
              ? opts.filter((o) => o.label.toLowerCase().replaceAll('ё', 'е').includes(fq) || f.label.toLowerCase().includes(fq))
              : opts;
            const limitShow = cfg.pickerScrollOpen[`${slot}:${f.key}:all`] || fq ? visibleOpts.length : 10;
            const sliced = [
              ...visibleOpts.filter((o) => selSet.has(o.value)),
              ...visibleOpts.filter((o) => !selSet.has(o.value)),
            ].slice(0, limitShow);

            bodyHtml = `<div class="cfg-enum-list">
              ${sliced
                .map((o) => {
                  const isOn = selSet.has(o.value);
                  return `<label class="cfg-check-row">
                    <input type="checkbox" data-cfg-enum-key="${esc(f.key)}" data-cfg-enum-val="${esc(o.value)}" ${isOn ? 'checked' : ''}>
                    <span class="cfg-check-label">${esc(o.label)}</span>
                    <span class="cfg-check-cnt">${o.count}</span>
                  </label>`;
                })
                .join('')}
            </div>
            ${
              visibleOpts.length > 10 && !fq
                ? `<button type="button" class="spec-more-btn" data-cfg-facet-more="${esc(`${slot}:${f.key}:all`)}">${
                    cfg.pickerScrollOpen[`${slot}:${f.key}:all`] ? 'Свернуть' : `Показать все (${visibleOpts.length})`
                  }</button>`
                : ''
            }`;
          }

          return `<details class="cfg-facet-group" data-facet-key="${esc(f.key)}" ${isOpen ? 'open' : ''}>
            <summary class="cfg-facet-summary">
              <span>${esc(f.label)}</span>
              ${hasActive ? '<span class="cfg-facet-dot" aria-hidden="true"></span>' : ''}
            </summary>
            <div class="cfg-facet-body">${bodyHtml}</div>
          </details>`;
        })
        .join('');
    }
  };

  const renderPickerChips = (data) => {
    const chipsEl = $('cfg-active-chips');
    if (!chipsEl) return;

    const chips = [];
    // DNS-style toggleable orange "Совместимые товары" pill
    chips.push(
      `<button type="button" class="cfg-compat-chip ${cfg.pickerOnlyCompat ? 'is-active' : ''}" id="cfg-toggle-compat-btn" title="${cfg.pickerOnlyCompat ? 'Нажмите, чтобы показать все модели включая несовместимые' : 'Нажмите, чтобы скрыть несовместимые модели'}">
        <span>Совместимые товары</span>
        <span aria-hidden="true">${cfg.pickerOnlyCompat ? '×' : '+'}</span>
      </button>`
    );

    const hasUserFilters =
      cfg.pickerStores.length > 0 ||
      Boolean(cfg.pickerQ.trim()) ||
      Boolean(cfg.pickerMinPrice) ||
      Boolean(cfg.pickerMaxPrice) ||
      Object.keys(cfg.pickerSpecFilters).length > 0 ||
      !cfg.pickerOnlyCompat;

    if (hasUserFilters) {
      chips.push(
        '<button type="button" class="cfg-reset-chip" id="cfg-picker-reset-btn">Сбросить фильтры ×</button>'
      );
    }

    for (const c of data.active_constraints || []) {
      chips.push(`<span class="cfg-constraint-pill">${esc(c)}</span>`);
    }

    for (const sid of cfg.pickerStores) {
      chips.push(
        `<button type="button" class="cfg-filter-pill" data-cfg-rm-store="${esc(sid)}">${esc(STORE_LABELS[sid] || sid)} ×</button>`
      );
    }
    if (cfg.pickerMinPrice || cfg.pickerMaxPrice) {
      const pTxt = [cfg.pickerMinPrice ? `от ${Number(cfg.pickerMinPrice).toLocaleString('ru-RU')} ₽` : '', cfg.pickerMaxPrice ? `до ${Number(cfg.pickerMaxPrice).toLocaleString('ru-RU')} ₽` : '']
        .filter(Boolean)
        .join(' ');
      chips.push(`<button type="button" class="cfg-filter-pill" data-cfg-rm-price="1">${esc(pTxt)} ×</button>`);
    }
    for (const [k, f] of Object.entries(cfg.pickerSpecFilters)) {
      const label = f.kind === 'enum' ? `${k}: ${f.values.join(', ')}` : f.kind === 'bool' ? `${k}: ${f.value ? 'Да' : 'Нет'}` : `${k}: ${f.min ?? ''}–${f.max ?? ''}`;
      chips.push(`<button type="button" class="cfg-filter-pill" data-cfg-rm-spec="${esc(k)}">${esc(label)} ×</button>`);
    }

    chipsEl.innerHTML = chips.join('');
  };

  const renderPickerCandidates = () => {
    const listEl = $('cfg-cand-list');
    const pagerEl = $('cfg-cand-pager');
    if (!listEl) return;

    const slot = cfg.pickerSlot;
    const currentId = cfg.partIds[slot];

    if (!cfg.pickerItems.length) {
      listEl.innerHTML = `<div class="empty-state">
        <h3 class="empty-title">Под эти фильтры моделей не найдено</h3>
        <p class="empty-desc">Сбросьте часть фильтров или отключите «Совместимые товары», чтобы увидеть причины несовместимости.</p>
      </div>`;
      pagerEl?.classList.add('is-hidden');
      return;
    }

    listEl.innerHTML = cfg.pickerItems
      .map((it) => {
        const isCurrent = currentId === it.id;
        const specs = (H().formatItemSpecs ? H().formatItemSpecs(it) : []).slice(0, 5).join(', ');
        const thumbSrc = safeImgUrl(it.image_url);
        const thumbHtml = thumbSrc
          ? `<img class="part-thumb-img" src="${esc(thumbSrc)}" alt="${esc(it.name)}" width="72" height="72" loading="lazy" referrerpolicy="no-referrer"><span class="part-thumb-fallback is-hidden">${getFallbackIcon(slot)}</span>`
          : `<span class="part-thumb-fallback">${getFallbackIcon(slot)}</span>`;

        const an = it.analytics || {};
        const score = Math.round(Number(an.score ?? it.overall_score ?? 50));
        const ben = Math.round(Number(an.benefit ?? it.value_index ?? 0));
        const cmp = it.compatibility || { status: 'compatible', reason: '' };
        const cmpCls = cmp.status === 'incompatible' ? 'is-err' : cmp.status === 'warning' ? 'is-warn' : 'is-ok';
        const cmpText = cmp.status === 'incompatible' ? 'Несовместимо' : cmp.status === 'warning' ? 'Есть нюанс' : 'Совместимо';
        const storesCnt = (it.offers || []).length;
        const isFav = window.KonfigV4?.isFavorite ? window.KonfigV4.isFavorite(it.id) : false;

        return `<article class="cfg-cand-card ${isCurrent ? 'is-selected' : ''} ${cmp.status === 'incompatible' ? 'is-incompat' : ''}">
          <div class="cfg-cand-plinth" data-open-history="${esc(it.id)}">${thumbHtml}</div>

          <div class="cfg-cand-body">
            <button type="button" class="cfg-cand-title" data-open-history="${esc(it.id)}">${esc(it.name)}</button>
            ${specs ? `<div class="cfg-cand-specs">${esc(specs)}</div>` : ''}
            <div class="cfg-cand-pills">
              <span class="part-metric-pill">Балл <strong>${score}</strong>/100</span>
              <span class="part-metric-pill is-benefit">Выгода <strong>${ben}</strong>/100</span>
              <span class="cfg-compat-pill ${cmpCls}" title="${esc(cmp.reason || '')}">
                <span class="cfg-compat-dot" aria-hidden="true"></span>
                <span>${esc(cmpText)}</span>
              </span>
            </div>
            ${cmp.reason ? `<div class="cfg-cand-reason ${cmpCls}">${esc(cmp.reason)}</div>` : ''}
          </div>

          <div class="cfg-cand-side">
            <div class="cfg-cand-price-col">
              <div class="cfg-cand-price">${fmtPrice(it.price)}</div>
              <div class="cfg-cand-store">${esc(it.store)}${storesCnt > 1 ? `, +${storesCnt - 1} маг.` : ''}</div>
            </div>
            <div class="cfg-cand-btns">
              <button type="button" class="fav-heart-btn inline-fav-btn ${isFav ? 'is-fav' : ''}" data-toggle-fav="${esc(it.id)}" title="${isFav ? 'Убрать из избранного' : 'В избранное'}" aria-label="В избранное">${isFav ? (IC().heartFill || '') : (IC().heart || '')}</button>
              <button type="button" class="${isCurrent ? 'btn-secondary' : 'btn-primary'} btn-sm" data-cfg-choose="${esc(it.id)}">
                ${isCurrent ? 'Выбрано' : 'Добавить'}
              </button>
            </div>
          </div>
        </article>`;
      })
      .join('');

    B().attachThumbFallback?.(listEl);
    if (pagerEl) {
      pagerEl.classList.toggle('is-hidden', cfg.pickerItems.length >= cfg.pickerTotalFiltered);
    }
  };

  const openPicker = (slot) => {
    if (!SLOT_META[slot]) return;
    cfg.pickerSlot = slot;
    cfg.pickerStores = [];
    cfg.pickerQ = '';
    cfg.pickerFilterQ = '';
    cfg.pickerSort = 'benefit_desc';
    cfg.pickerOnlyCompat = true;
    cfg.pickerMinPrice = '';
    cfg.pickerMaxPrice = '';
    cfg.pickerSpecFilters = {};
    cfg.pickerOffset = 0;
    cfg.pickerItems = [];
    cfg.pickerScrollOpen = {};

    if ($('cfg-cand-search')) $('cfg-cand-search').value = '';
    if ($('cfg-filter-search')) $('cfg-filter-search').value = '';
    if ($('cfg-cand-sort')) $('cfg-cand-sort').value = 'benefit_desc';
    $('cfg-picker-sidebar')?.classList.remove('is-filters-open');

    const dlg = $('cfg-picker-dialog');
    if (dlg && !dlg.open) dlg.showModal();
    fetchPickerCandidates(false);
  };

  // ---------- Actions (Auto-Complete, Save to Collection, Cart, Map) ----------

  const autoCompleteBuild = async () => {
    const btn = $('cfg-autocomplete-btn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Подбираем…';
    }
    try {
      const city = B().getCity ? B().getCity() : 'kamensk';
      const corePinned = {};
      for (const k of ['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'psu', 'cooler', 'case', 'monitor']) {
        if (cfg.partIds[k]) corePinned[k] = cfg.partIds[k];
      }

      let filledFromSolver = false;
      try {
        const res = await fetch('/api/recommend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            profile: cfg.autoProfile,
            budget_unlimited: true,
            city,
            store_filter: 'all',
            include_monitor: Boolean(cfg.partIds.monitor),
            pinned_ids: corePinned,
          }),
        });
        const data = await res.json();
        const chosenBuild = data.builds?.value || data.builds?.max_perf || data.builds?.quiet_upgrade;
        if (data.ok && chosenBuild?.parts) {
          for (const [k, part] of Object.entries(chosenBuild.parts)) {
            if (!cfg.partIds[k] && part?.id) {
              cfg.partIds[k] = part.id;
            }
          }
          filledFromSolver = true;
        }
      } catch {
        // fallback below
      }

      // Fallback for niche/legacy sockets (e.g. LGA1200 / STR5) outside the 152-model solver subset:
      // fill remaining required slots sequentially from the full 8,700-item catalog by best benefit!
      if (!filledFromSolver) {
        const seqSlots = ['cpu', 'mobo', 'ram', 'cooler', 'gpu', 'psu', 'case', 'ssd'];
        for (const s of seqSlots) {
          if (cfg.partIds[s]) continue;
          if (s === 'gpu') {
            // Only force GPU when CPU lacks iGPU or gaming/local_ai/workstation
            const hasCpu = Boolean(cfg.partIds.cpu);
            const evRes = await fetch('/api/configurator/evaluate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ city, profile: cfg.autoProfile, part_ids: cfg.partIds }),
            }).then((r) => r.json()).catch(() => null);
            const needGpu = !hasCpu || evRes?.progress?.needs_gpu || cfg.autoProfile !== 'office';
            if (!needGpu) continue;
          }
          const cRes = await fetch('/api/configurator/candidates', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              category: s,
              selected_ids: cfg.partIds,
              sort: 'benefit_desc',
              only_compatible: true,
              limit: 1,
            }),
          }).then((r) => r.json()).catch(() => null);
          if (cRes?.ok && cRes.items?.[0]?.id) {
            cfg.partIds[s] = cRes.items[0].id;
          }
        }
      }

      saveDraft();
      await evaluateBuild();
      toast('Недостающие комплектующие подобраны по выгоде');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Дособрать';
      }
    }
  };

  const saveToCollection = () => {
    const ev = cfg.evaluation;
    const totalSel = countSelectedParts();
    if (!ev || totalSel === 0) {
      toast('Добавьте хотя бы один компонент');
      return;
    }

    if (ev.progress?.complete) {
      const cpuName = ev.parts?.cpu?.name || '';
      const gpuName = ev.parts?.gpu?.name || 'iGPU';
      const title = `${cpuName.replace(/^Процессор\s+/i, '')} + ${gpuName.replace(/^Видеокарта\s+/i, '')}`;
      B().saveBuildEntry?.({
        title,
        total_price: ev.pricing?.total_price || 0,
        city: B().getCity ? B().getCity() : 'kamensk',
        city_name: B().getCityMeta?.()?.name || 'Каменск-Уральский',
        profile: cfg.autoProfile,
        budget: ev.pricing?.total_price || 0,
        budget_unlimited: true,
        include_monitor: Boolean(ev.parts?.monitor),
        source: 'configurator',
        summary: `${cpuName} + ${gpuName}${ev.parts?.monitor ? ` + ${ev.parts.monitor.name}` : ''}`,
        part_ids: { ...cfg.partIds },
        selected_offers: { ...cfg.selectedOffers },
      });
      toast('Сборка сохранена в «Коллекция → Сборки»');
      return;
    }

    if (totalSel >= 2) {
      const items = ALL_SLOTS.filter((s) => Boolean(ev.parts?.[s])).map((s) => ({
        id: ev.parts[s].id,
        category: s,
        name: ev.parts[s].name,
        price: ev.parts[s].price,
      }));
      const title = items
        .slice(0, 3)
        .map((x) => x.name.split(' ').slice(0, 4).join(' '))
        .join(' + ');
      window.KonfigV4?.saveBundleEntry?.({ title, items });
      toast('Связка сохранена в «Коллекция → Связки»');
      return;
    }

    toast('Добавьте минимум 2 компонента, чтобы сохранить связку или сборку');
  };

  const openCart = () => {
    const ev = cfg.evaluation;
    if (!ev || countSelectedParts() === 0) {
      toast('Добавьте компоненты в сборку');
      return;
    }
    B().openCartForBuild?.({
      parts: ev.parts,
      selectedOffers: { ...cfg.selectedOffers },
      delivery: ev.pricing?.delivery || null,
      cartPlans: ev.pricing?.cart_plans || [],
      partIds: { ...cfg.partIds },
      onMap: () => {
        window.KonfigV4?.openBuildMap?.({ ...cfg.partIds }, { ...cfg.selectedOffers });
      },
      onApplyPlan: async (offerMap) => {
        cfg.selectedOffers = { ...offerMap };
        saveDraft();
        await evaluateBuild();
        openCart();
      },
    });
  };

  // ---------- Event Binding ----------

  const bindEvents = () => {
    const root = $('view-configurator');
    root?.addEventListener('click', (e) => {
      const pickBtn = e.target.closest('[data-cfg-pick]');
      if (pickBtn) {
        openPicker(pickBtn.dataset.cfgPick);
        return;
      }
      const rmBtn = e.target.closest('[data-cfg-remove]');
      if (rmBtn) {
        const slot = rmBtn.dataset.cfgRemove;
        delete cfg.partIds[slot];
        delete cfg.selectedOffers[slot];
        saveDraft();
        evaluateBuild();
      }
    });

    $('cfg-import-builder-btn')?.addEventListener('click', () => {
      const b = B().getActiveBuild?.();
      if (!b?.parts) {
        toast('Сначала сформируйте сборку во вкладке «Подбор ПК»');
        return;
      }
      const nextIds = {};
      for (const [k, v] of Object.entries(b.parts)) {
        if (v?.id) nextIds[k] = v.id;
      }
      loadParts(nextIds, B().getSelectedOffers?.() || {}, { toastMsg: 'Сборка загружена из «Подбора ПК»' });
    });

    $('cfg-cart-btn')?.addEventListener('click', openCart);
    $('cfg-save-btn')?.addEventListener('click', saveToCollection);
    $('cfg-map-btn')?.addEventListener('click', () => {
      if (countSelectedParts() === 0) return;
      window.KonfigV4?.openBuildMap?.({ ...cfg.partIds }, { ...cfg.selectedOffers });
    });
    $('cfg-clear-btn')?.addEventListener('click', () => {
      cfg.partIds = {};
      cfg.selectedOffers = {};
      cfg.evaluation = null;
      saveDraft();
      renderWorkbench();
      toast('Конфигурация очищена');
    });

    $('cfg-auto-profile')?.addEventListener('change', (e) => {
      cfg.autoProfile = e.target.value;
      saveDraft();
    });
    $('cfg-autocomplete-btn')?.addEventListener('click', autoCompleteBuild);

    // Picker Dialog events
    const dlg = $('cfg-picker-dialog');
    dlg?.addEventListener('click', (e) => {
      if (e.target.closest('#cfg-picker-filters-toggle')) {
        $('cfg-picker-sidebar')?.classList.toggle('is-filters-open');
        return;
      }
      const chooseBtn = e.target.closest('[data-cfg-choose]');
      if (chooseBtn && cfg.pickerSlot) {
        const itemId = chooseBtn.dataset.cfgChoose;
        cfg.partIds[cfg.pickerSlot] = itemId;
        delete cfg.selectedOffers[cfg.pickerSlot];
        saveDraft();
        dlg.close();
        evaluateBuild();
        toast(`${SLOT_META[cfg.pickerSlot]?.added || 'Компонент добавлен'} в сборку`);
        return;
      }
      if (e.target.closest('#cfg-toggle-compat-btn')) {
        cfg.pickerOnlyCompat = !cfg.pickerOnlyCompat;
        fetchPickerCandidates(false);
        return;
      }
      if (e.target.closest('#cfg-picker-reset-btn')) {
        cfg.pickerStores = [];
        cfg.pickerQ = '';
        cfg.pickerFilterQ = '';
        cfg.pickerOnlyCompat = true;
        cfg.pickerMinPrice = '';
        cfg.pickerMaxPrice = '';
        cfg.pickerSpecFilters = {};
        if ($('cfg-cand-search')) $('cfg-cand-search').value = '';
        if ($('cfg-filter-search')) $('cfg-filter-search').value = '';
        fetchPickerCandidates(false);
        return;
      }
      const storeBtn = e.target.closest('[data-cfg-store]');
      if (storeBtn) {
        const sid = storeBtn.dataset.cfgStore;
        if (sid === 'all') {
          cfg.pickerStores = [];
        } else {
          const idx = cfg.pickerStores.indexOf(sid);
          if (idx >= 0) cfg.pickerStores.splice(idx, 1);
          else cfg.pickerStores.push(sid);
        }
        fetchPickerCandidates(false);
        return;
      }
      const brBtn = e.target.closest('[data-cfg-bracket-min]');
      if (brBtn) {
        const lo = Number(brBtn.dataset.cfgBracketMin || 0);
        const hi = Number(brBtn.dataset.cfgBracketMax || 0);
        const already = Number(cfg.pickerMinPrice || 0) === lo && Number(cfg.pickerMaxPrice || 0) === hi;
        cfg.pickerMinPrice = already || !lo ? '' : String(lo);
        cfg.pickerMaxPrice = already || !hi ? '' : String(hi);
        fetchPickerCandidates(false);
        return;
      }
      const rmStore = e.target.closest('[data-cfg-rm-store]');
      if (rmStore) {
        cfg.pickerStores = cfg.pickerStores.filter((s) => s !== rmStore.dataset.cfgRmStore);
        fetchPickerCandidates(false);
        return;
      }
      if (e.target.closest('[data-cfg-rm-price]')) {
        cfg.pickerMinPrice = '';
        cfg.pickerMaxPrice = '';
        fetchPickerCandidates(false);
        return;
      }
      const rmSpec = e.target.closest('[data-cfg-rm-spec]');
      if (rmSpec) {
        delete cfg.pickerSpecFilters[rmSpec.dataset.cfgRmSpec];
        fetchPickerCandidates(false);
        return;
      }
      const boolBtn = e.target.closest('[data-cfg-bool-key]');
      if (boolBtn) {
        const k = boolBtn.dataset.cfgBoolKey;
        const v = boolBtn.dataset.cfgBoolVal;
        if (v === 'any') delete cfg.pickerSpecFilters[k];
        else cfg.pickerSpecFilters[k] = { kind: 'bool', value: v === 'true' };
        fetchPickerCandidates(false);
        return;
      }
      const rangeChip = e.target.closest('[data-cfg-range-chip-key]');
      if (rangeChip) {
        const k = rangeChip.dataset.cfgRangeChipKey;
        const n = Number(rangeChip.dataset.cfgRangeChipVal);
        const cur = cfg.pickerSpecFilters[k];
        if (cur?.kind === 'range' && cur.min === n && cur.max === n) {
          delete cfg.pickerSpecFilters[k];
        } else {
          cfg.pickerSpecFilters[k] = { kind: 'range', min: n, max: n };
        }
        fetchPickerCandidates(false);
        return;
      }
      const moreBtn = e.target.closest('[data-cfg-facet-more]');
      if (moreBtn) {
        const k = moreBtn.dataset.cfgFacetMore;
        cfg.pickerScrollOpen[k] = !cfg.pickerScrollOpen[k];
        if (cfg.pickerPayload) renderPickerHeaderAndSidebar(cfg.pickerPayload);
      }
    });

    dlg?.addEventListener('change', (e) => {
      if (e.target.id === 'cfg-cand-sort') {
        cfg.pickerSort = e.target.value;
        fetchPickerCandidates(false);
        return;
      }
      if (e.target.id === 'cfg-price-min' || e.target.id === 'cfg-price-max') {
        cfg.pickerMinPrice = $('cfg-price-min')?.value || '';
        cfg.pickerMaxPrice = $('cfg-price-max')?.value || '';
        fetchPickerCandidates(false);
        return;
      }
      if (e.target.dataset?.cfgEnumKey) {
        const k = e.target.dataset.cfgEnumKey;
        const v = e.target.dataset.cfgEnumVal;
        const cur = cfg.pickerSpecFilters[k]?.kind === 'enum' ? [...cfg.pickerSpecFilters[k].values] : [];
        if (e.target.checked) {
          if (!cur.includes(v)) cur.push(v);
        } else {
          const i = cur.indexOf(v);
          if (i >= 0) cur.splice(i, 1);
        }
        if (cur.length) cfg.pickerSpecFilters[k] = { kind: 'enum', values: cur };
        else delete cfg.pickerSpecFilters[k];
        fetchPickerCandidates(false);
        return;
      }
      if (e.target.dataset?.cfgRangeKey) {
        const k = e.target.dataset.cfgRangeKey;
        const bnd = e.target.dataset.cfgRangeBound;
        const prev = cfg.pickerSpecFilters[k]?.kind === 'range' ? { ...cfg.pickerSpecFilters[k] } : { kind: 'range' };
        const raw = e.target.value.trim();
        if (raw === '') delete prev[bnd];
        else if (Number.isFinite(Number(raw))) prev[bnd] = Number(raw);
        if (prev.min === undefined && prev.max === undefined) delete cfg.pickerSpecFilters[k];
        else cfg.pickerSpecFilters[k] = prev;
        fetchPickerCandidates(false);
      }
    });

    dlg?.addEventListener(
      'toggle',
      (e) => {
        const d = e.target;
        if (d.classList?.contains('cfg-facet-group') && d.dataset.facetKey && cfg.pickerSlot) {
          cfg.pickerScrollOpen[`${cfg.pickerSlot}:${d.dataset.facetKey}`] = d.open;
        }
      },
      true
    );

    $('cfg-cand-search')?.addEventListener('input', (e) => {
      clearTimeout(cfg.pickerSearchTimer);
      cfg.pickerQ = e.target.value;
      cfg.pickerSearchTimer = setTimeout(() => fetchPickerCandidates(false), 160);
    });

    $('cfg-filter-search')?.addEventListener('input', (e) => {
      cfg.pickerFilterQ = e.target.value;
      if (cfg.pickerPayload) renderPickerHeaderAndSidebar(cfg.pickerPayload);
    });

    $('cfg-cand-more-btn')?.addEventListener('click', () => {
      cfg.pickerOffset += PAGE_LIMIT;
      fetchPickerCandidates(true);
    });

    window.addEventListener('konfig:city-changed', () => {
      if (countSelectedParts() > 0) evaluateBuild();
    });
  };

  const loadParts = async (partIds, selectedOffers = {}, opts = {}) => {
    const clean = {};
    for (const slot of ALL_SLOTS) {
      if (partIds?.[slot]) clean[slot] = partIds[slot];
    }
    cfg.partIds = clean;
    cfg.selectedOffers = selectedOffers ? { ...selectedOffers } : {};
    saveDraft();
    await evaluateBuild();
    if (opts.toastMsg) toast(opts.toastMsg);
  };

  const setPart = async (slot, itemId) => {
    if (!SLOT_META[slot] || !itemId) return;
    cfg.partIds[slot] = itemId;
    delete cfg.selectedOffers[slot];
    saveDraft();
    await evaluateBuild();
    toast(`${SLOT_META[slot].added || SLOT_META[slot].label} в Конфигуратор`);
  };

  const init = () => {
    loadDraft();
    bindEvents();
    syncNavCountBadge();
    if (countSelectedParts() > 0) {
      evaluateBuild();
    } else {
      renderWorkbench();
    }
  };

  window.KonfigConfigurator = {
    onEnter: () => {
      if (countSelectedParts() > 0 && !cfg.evaluation && !cfg.loadingEval) {
        evaluateBuild();
      } else {
        renderWorkbench();
      }
    },
    loadParts,
    setPart,
    openPicker,
    openCart,
    hasParts: () => countSelectedParts() > 0,
    getSelectedPartIds: () => ({ ...cfg.partIds }),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
