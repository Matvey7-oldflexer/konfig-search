(() => {
  'use strict';

  const FAV_KEY = 'konfig_favorites_v1';
  const RECENT_KEY = 'konfig_recent_v1';
  const SAVED_BUNDLES_KEY = 'konfig_saved_bundles_v1';
  const OWNER_KEY = 'konfig_garage_owner_v1';
  const HAS_GARAGE_KEY = 'konfig_has_garage_v1';
  const PC_GARAGE_CATS = new Set(['cpu', 'gpu', 'mobo', 'ram', 'ssd', 'hdd', 'psu', 'cooler', 'case', 'monitor']);

  const $ = (id) => document.getElementById(id);
  const B = () => window.KonfigBridge || {};
  const H = () => window.KonfigHub || {};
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
  const fmtPrice = (v) => `${Math.round(Number(v || 0)).toLocaleString('ru-RU')} ₽`;
  const toast = (m) => (B().showToast ? B().showToast(m) : null);

  let fallbackOwnerKey = '';
  const getOwnerKey = () => {
    if (typeof B().getOwnerKey === 'function') return B().getOwnerKey();
    try {
      let k = localStorage.getItem(OWNER_KEY);
      if (!k || k === 'default' || k.length < 12) {
        if (window.crypto?.getRandomValues) {
          const bytes = new Uint8Array(16);
          window.crypto.getRandomValues(bytes);
          k = `usr_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
        } else {
          k = `usr_${Date.now().toString(36)}_${performance.now().toString(36).replace('.', '')}`;
        }
        localStorage.setItem(OWNER_KEY, k);
      }
      return k;
    } catch {
      if (!fallbackOwnerKey) fallbackOwnerKey = `usr_${Date.now().toString(36)}`;
      return fallbackOwnerKey;
    }
  };

  const loadList = (key) => {
    try {
      const arr = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  };

  const saveList = (key, arr) => {
    try {
      localStorage.setItem(key, JSON.stringify(arr));
    } catch {
      // ignore
    }
  };

  const v4 = {
    favorites: loadList(FAV_KEY),
    recent: loadList(RECENT_KEY),
    savedBundles: loadList(SAVED_BUNDLES_KEY),
    garageItems: [],
    garageTab: 'builds',
    bundleItems: [],
    // Leaflet map instance
    leafletMap: null,
    leafletLayer: null,
    markerRefs: new Map(),
    activeMarkerId: null,
    garageSuggestTimer: null,
    bundleSuggestTimer: null,
  };

  // ---------- Favorites, Collection Counts & Saved Builds ----------

  const updateBadges = () => {
    const savedBuilds = B().getSavedBuilds ? B().getSavedBuilds() : [];
    const buildsCnt = $('col-builds-cnt');
    if (buildsCnt) buildsCnt.textContent = String(savedBuilds.length);
    const bundlesCnt = $('col-bundles-cnt');
    if (bundlesCnt) bundlesCnt.textContent = String(v4.savedBundles.length);
    const garageCnt = $('col-garage-cnt');
    if (garageCnt) garageCnt.textContent = String(v4.garageItems.length);
    const favCnt = $('fav-sub-cnt');
    if (favCnt) favCnt.textContent = String(v4.favorites.length);

    const navCnt = $('nav-garage-count');
    const total = savedBuilds.length + v4.savedBundles.length + v4.garageItems.length + v4.favorites.length;
    if (navCnt) {
      navCnt.textContent = String(total);
      navCnt.classList.toggle('is-hidden', total === 0);
    }
  };

  const renderCollectionBuilds = () => {
    const box = $('collection-builds-list');
    if (!box) return;
    const list = B().getSavedBuilds ? B().getSavedBuilds() : [];
    updateBadges();

    if (!list.length) {
      box.innerHTML = `<div class="empty-state">
        <h2 class="empty-title">В Коллекции пока нет сборок</h2>
        <p class="empty-desc">Сохраняйте готовые сборки из «Подбора ПК» или «Конфигуратора» — они появятся здесь с быстрым запуском.</p>
        <div class="empty-actions">
          <button type="button" class="btn-primary" data-open-view="configurator">Собрать в Конфигураторе</button>
          <button type="button" class="btn-secondary" data-open-view="builder">Подобрать автоматически</button>
        </div>
      </div>`;
      return;
    }

    box.innerHTML = list
      .map((item) => {
        const srcTag = item.source === 'configurator' ? 'Конфигуратор' : 'Подбор ПК';
        return `<article class="col-build-card">
          <div class="col-build-main">
            <div class="cat-card-tags">
              <span class="part-cat-tag">${esc(srcTag)}</span>
              <span class="spec-pill">${esc(item.city_name || 'РФ')}</span>
              ${item.date ? `<span class="spec-pill">${esc(item.date)}</span>` : ''}
            </div>
            <h3 class="col-build-title">${esc(item.title)}</h3>
            <p class="col-build-summary">${esc(item.summary || '')}</p>
          </div>
          <div class="col-build-side">
            <div class="col-build-price">${fmtPrice(item.total_price)}</div>
            <div class="col-build-actions">
              <button type="button" class="btn-primary btn-sm" data-col-load-cfg="${esc(item.id)}">В Конфигуратор</button>
              <button type="button" class="btn-secondary btn-sm" data-col-load-builder="${esc(item.id)}">В Подбор</button>
              <button type="button" class="row-tool-btn" data-col-del-build="${esc(item.id)}">Удалить</button>
            </div>
          </div>
        </article>`;
      })
      .join('');
  };

  const updateFavButtonsUI = () => {
    const set = new Set(v4.favorites);
    document.querySelectorAll('[data-toggle-fav]').forEach((btn) => {
      const active = set.has(btn.dataset.toggleFav);
      btn.classList.toggle('is-fav', active);
      if (btn.classList.contains('fav-heart-btn')) {
        btn.innerHTML = active ? (IC().heartFill || '') : (IC().heart || '');
      } else {
        btn.innerHTML = active ? `${IC().heartFill || ''}<span>В избранном</span>` : `${IC().heart || ''}<span>В избранное</span>`;
      }
    });
  };

  const toggleFavorite = (itemId) => {
    const idx = v4.favorites.indexOf(itemId);
    if (idx >= 0) {
      v4.favorites.splice(idx, 1);
      toast('Убрано из избранного');
    } else {
      v4.favorites.unshift(itemId);
      v4.favorites = v4.favorites.slice(0, 40);
      toast('Добавлено в избранное');
    }
    saveList(FAV_KEY, v4.favorites);
    updateBadges();
    updateFavButtonsUI();
    if (v4.garageTab === 'favorites' && !$('view-garage')?.classList.contains('is-hidden')) {
      renderIdsGrid('favorites-grid', v4.favorites, 'В избранном пока пусто. Нажимайте «♡» на карточках товаров в Каталоге или Скидках.');
    }
  };

  const recordRecentView = (itemId) => {
    if (!itemId) return;
    v4.recent = [itemId, ...v4.recent.filter((x) => x !== itemId)].slice(0, 18);
    saveList(RECENT_KEY, v4.recent);
  };

  // ---------- 1. Interactive Leaflet Store & Full-PC-Build Map ----------

  const ensureLeafletMap = (lat, lon, zoom) => {
    const el = $('leaflet-map');
    if (!el || typeof window.L === 'undefined') return null;
    if (!v4.leafletMap) {
      v4.leafletMap = window.L.map(el, { zoomControl: true, scrollWheelZoom: true }).setView([lat, lon], zoom || 11);
      const primaryLayer = window.L.tileLayer('https://tile{s}.maps.2gis.com/tiles?x={x}&y={y}&z={z}&v=1', {
        subdomains: ['0', '1', '2', '3'],
        attribution: '&copy; 2GIS',
        maxZoom: 18,
      }).addTo(v4.leafletMap);
      let errCount = 0;
      let switchedFallback = false;
      primaryLayer.on('tileerror', () => {
        errCount += 1;
        if (!switchedFallback && errCount >= 3 && v4.leafletMap) {
          switchedFallback = true;
          v4.leafletMap.removeLayer(primaryLayer);
          window.L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
            subdomains: 'abcd',
            attribution: '&copy; CARTO',
            maxZoom: 19,
          }).addTo(v4.leafletMap);
        }
      });
      v4.leafletLayer = window.L.layerGroup().addTo(v4.leafletMap);
    } else {
      v4.leafletMap.setView([lat, lon], zoom || 11);
    }
    return v4.leafletMap;
  };

  const highlightMapMarker = (markerId) => {
    v4.activeMarkerId = markerId;
    document.querySelectorAll('.map-store-card').forEach((card) => {
      card.classList.toggle('is-active', card.dataset.mapCardId === markerId);
    });
    document.querySelectorAll('.map-price-pin').forEach((pin) => {
      pin.classList.toggle('is-active', pin.dataset.pinId === markerId);
    });
    const ref = v4.markerRefs.get(markerId);
    if (ref && v4.leafletMap) {
      v4.leafletMap.flyTo(ref.getLatLng(), Math.max(13, v4.leafletMap.getZoom()), { duration: 0.45 });
      ref.openPopup();
    }
  };

  const renderMapPayload = (data) => {
    const dlg = $('store-map-dialog');
    const summaryEl = $('map-summary-bar');
    const listEl = $('map-stores-list');
    const extEl = $('map-ext-footer');
    if (!dlg || !listEl) return;

    if (!data || !data.ok) {
      if (summaryEl) summaryEl.innerHTML = '';
      listEl.innerHTML = `<p class="field-hint">${esc(data?.error || 'Не удалось построить карту магазинов.')}</p>`;
      return;
    }

    $('map-dialog-title').textContent = data.title || 'Карта магазинов';
    const cityName = data.city?.name || 'Москва';
    const markers = data.markers || [];
    $('map-dialog-sub').textContent = `г. ${cityName} — ${markers.length} ${markers.length === 1 ? 'точка' : markers.length <= 4 ? 'точки' : 'точек'} выдачи и самовывоза`;

    if (summaryEl) {
      const delivTxt = data.total_delivery_cost > 0 ? `доставка ~${fmtPrice(data.total_delivery_cost)}` : 'бесплатный самовывоз 0 ₽';
      summaryEl.innerHTML = `
        <div class="map-sum-kpis">
          <div class="map-sum-pill"><span>Город:</span><strong>${esc(cityName)}</strong></div>
          <div class="map-sum-pill"><span>Товары:</span><strong>${fmtPrice(data.total_items_price)}</strong></div>
          <div class="map-sum-pill"><span>Получение:</span><strong>${esc(delivTxt)}</strong></div>
          <div class="map-sum-pill is-accent"><span>Лучший итог:</span><strong>${fmtPrice(data.grand_total)}</strong></div>
        </div>
        <button type="button" class="btn-secondary btn-sm" id="map-change-city-btn">Сменить город</button>
      `;
    }

    // Sidebar store cards
    if (!markers.length) {
      listEl.innerHTML = '<p class="field-hint">Нет активных предложений для отображения на карте.</p>';
    } else {
      listEl.innerHTML = markers
        .map((m) => {
          const modeLabel = m.pickup_free ? 'Самовывоз 0 ₽' : `ПВЗ СДЭК ~${fmtPrice(m.delivery_cost)}`;
          const modeCls = m.pickup_free ? 'is-ok' : 'is-warn';
          const itemsHtml = (m.items || [])
            .map(
              (it) => `<div class="map-item-line">
                <a href="${esc(safeUrl(it.url))}" target="_blank" rel="noopener noreferrer">${esc(it.name)}</a>
                <span>${fmtPrice(it.price)}</span>
              </div>`
            )
            .join('');
          return `<div class="map-store-card ${m.is_best ? 'is-best' : ''} ${m.is_branch ? 'is-branch' : ''}" data-map-card-id="${esc(m.id)}">
            <div class="map-store-head">
              <div>
                <div class="map-store-name">
                  ${esc(m.store_name)}
                  ${m.branches_count > 1 ? `<span class="status-tag">Филиал ${(m.branch_index || 0) + 1}/${m.branches_count}</span>` : ''}
                  <span class="trust-stars">${IC().star || ''} ${Number(m.store_rating || 4.6).toFixed(1)}</span>
                  ${m.is_best && !m.is_branch ? '<span class="status-tag is-ok">Лучший итог</span>' : ''}
                </div>
                <div class="map-store-addr">${esc(m.address)}</div>
                <div class="map-store-hours">${esc(m.hours)}, ${esc(m.days_label)}</div>
              </div>
              <div class="map-store-price-col">
                <div class="map-store-total">${fmtPrice(m.total_price)}</div>
                <span class="status-tag ${modeCls}">${esc(modeLabel)}</span>
              </div>
            </div>
            <div class="map-store-items">${itemsHtml}</div>
            <div class="map-store-links">
              ${m.url && safeUrl(m.url) !== '#' ? `<a class="buy-link-btn btn-sm" href="${esc(safeUrl(m.url))}" target="_blank" rel="noopener noreferrer">В магазин ↗</a>` : ''}
              <a class="row-tool-btn" href="${esc(safeUrl(m.yandex_maps_url))}" target="_blank" rel="noopener noreferrer">Яндекс Карты ↗</a>
              <a class="row-tool-btn" href="${esc(safeUrl(m.twogis_url))}" target="_blank" rel="noopener noreferrer">2ГИС ↗</a>
            </div>
          </div>`;
        })
        .join('');
    }

    if (extEl) {
      const ext = data.external_city_maps || [];
      extEl.innerHTML = ext.length
        ? `<span>Также в г. ${esc(cityName)}:</span> ${ext
            .map((l) => `<a class="ext-link" href="${esc(safeUrl(l.href))}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`)
            .join(', ')}`
        : '';
    }

    // Plot Leaflet markers after dialog layout settles
    setTimeout(() => {
      const center = data.center || { lat: 55.7558, lon: 37.6178, zoom: 11 };
      const map = ensureLeafletMap(center.lat, center.lon, center.zoom);
      if (!map || !v4.leafletLayer) {
        const box = $('leaflet-map');
        if (box) box.innerHTML = '<div class="map-fallback-msg">Карта 2ГИС временно недоступна — используйте список адресов и прямые ссылки справа.</div>';
        return;
      }
      map.invalidateSize();
      v4.leafletLayer.clearLayers();
      v4.markerRefs.clear();

      const bounds = [];
      for (const m of markers) {
        bounds.push([m.lat, m.lon]);
        const icon = window.L.divIcon({
          className: 'map-pin-wrapper',
          html: `<div class="map-price-pin ${m.is_best ? 'is-best' : ''} ${m.is_branch ? 'is-branch' : ''}" data-pin-id="${esc(m.id)}">
            <span class="map-pin-store">${esc(m.store_name)}</span>
            <span class="map-pin-val">${fmtPrice(m.total_price)}</span>
          </div>`,
          iconSize: [140, 34],
          iconAnchor: [70, 34],
        });
        const popupHtml = `
          <div class="map-popup">
            <strong>${esc(m.store_name)}</strong> (${IC().star || ''} ${Number(m.store_rating || 4.6).toFixed(1)})<br>
            <span>${esc(m.address)}</span><br>
            <b>Итого: ${fmtPrice(m.total_price)}</b> (${m.pickup_free ? 'самовывоз 0 ₽' : `доставка ~${fmtPrice(m.delivery_cost)}`})<br>
            <div style="margin-top:6px;display:flex;gap:8px;">
              ${m.url && safeUrl(m.url) !== '#' ? `<a href="${esc(safeUrl(m.url))}" target="_blank" rel="noopener noreferrer">Купить ↗</a>` : ''}
              <a href="${esc(safeUrl(m.yandex_maps_url))}" target="_blank" rel="noopener noreferrer">Маршрут ↗</a>
            </div>
          </div>`;
        const marker = window.L.marker([m.lat, m.lon], { icon }).addTo(v4.leafletLayer).bindPopup(popupHtml);
        marker.on('click', () => highlightMapMarker(m.id));
        v4.markerRefs.set(m.id, marker);
      }

      if (bounds.length >= 2) {
        map.fitBounds(bounds, { paddingTopLeft: [86, 56], paddingBottomRight: [86, 58], maxZoom: 13 });
      } else if (bounds.length === 1) {
        map.setView(bounds[0], 13);
      }
    }, 80);
  };

  const openItemMap = async (itemId) => {
    const dlg = $('store-map-dialog');
    if (!dlg) return;
    $('map-dialog-title').textContent = 'Загрузка карты магазинов...';
    $('map-stores-list').innerHTML = '<p class="field-hint">Определяем точки самовывоза и ПВЗ...</p>';
    if (!dlg.open) dlg.showModal();
    const city = B().getCity ? B().getCity() : 'kamensk';
    try {
      const res = await fetch(`/api/map?item_id=${encodeURIComponent(itemId)}&city=${encodeURIComponent(city)}`);
      const data = await res.json();
      renderMapPayload(data);
    } catch {
      $('map-stores-list').innerHTML = '<p class="field-hint">Ошибка загрузки карты.</p>';
    }
  };

  const openBuildMap = async (partIds, selectedOffers = {}) => {
    const dlg = $('store-map-dialog');
    if (!dlg) return;
    $('map-dialog-title').textContent = 'Карта сборки ПК...';
    $('map-stores-list').innerHTML = '<p class="field-hint">Собираем все магазины вашей конфигурации на карте...</p>';
    if (!dlg.open) dlg.showModal();
    const city = B().getCity ? B().getCity() : 'kamensk';
    try {
      const res = await fetch('/api/map', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ city, part_ids: partIds, selected_offers: selectedOffers }),
      });
      const data = await res.json();
      renderMapPayload(data);
    } catch {
      $('map-stores-list').innerHTML = '<p class="field-hint">Ошибка загрузки карты сборки.</p>';
    }
  };

  // ---------- 2. "Check Before Buying" Marketplace Link & Price Auditor ----------

  const runAudit = async (selectedItemId = '') => {
    const inputEl = $('audit-input');
    const priceEl = $('audit-price-input');
    const box = $('audit-result-box');
    if (!inputEl || !box) return;
    const raw = inputEl.value.trim();
    const userPrice = Number(priceEl?.value || 0);
    if (!raw && !selectedItemId) {
      toast('Вставьте ссылку с маркетплейса или название модели');
      inputEl.focus();
      return;
    }

    box.innerHTML = '<div class="card-surface" style="padding:20px"><p class="field-hint">Разбираем ссылку и ищем точное совпадение в базе каталога...</p></div>';
    const omnibox = document.querySelector('.audit-omnibox');
    omnibox?.classList.add('is-scanning');
    window.KonfigMotion?.setScanning?.(true);
    const city = B().getCity ? B().getCity() : 'kamensk';
    try {
      const res = await fetch('/api/audit-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url_or_text: raw, user_price: userPrice || undefined, city, selected_item_id: selectedItemId || undefined }),
      });
      const d = await res.json();
      if (!d.ok) {
        box.innerHTML = `<div class="empty-state"><h2 class="empty-title">Ошибка проверки</h2><p class="empty-desc">${esc(d.error || 'Попробуйте ещё раз')}</p></div>`;
        return;
      }
      if (!d.found) {
        box.innerHTML = `<div class="empty-state">
          <h2 class="empty-title">${esc(d.headline)}</h2>
          <p class="empty-desc">${esc(d.detail)}</p>
        </div>`;
        return;
      }

      const bm = d.best_match;
      const needsConfirm = Boolean(d.needs_confirmation || d.verdict === 'needs_confirmation');
      const verdictCls = needsConfirm ? 'is-fair' : d.verdict === 'overpriced' ? 'is-overpriced' : d.verdict === 'great_deal' ? 'is-great' : 'is-fair';
      const flagsHtml = (d.red_flags || []).length
        ? `<div class="profile-flags-box">${d.red_flags
            .map((f) => `<div class="profile-flag-item ${f.level === 'warn' ? 'is-warn' : 'is-info'}">${f.level === 'warn' ? (IC().alert || '') : (IC().info || '')}<div><strong>${f.level === 'warn' ? 'Красный флаг:' : 'Совет:'}</strong> ${esc(f.text)}</div></div>`)
            .join('')}</div>`
        : '';

      const altsHtml = (d.alternatives || []).length
        ? `<h3 class="modal-section-heading">Более выгодные или близкие альтернативы</h3>
           <div class="profile-alts-grid">${d.alternatives
             .map(
               (a) => `<div class="profile-alt-card">
                 <div class="profile-alt-name">${esc(a.name)}</div>
                 <div class="profile-alt-meta">${fmtPrice(a.price)}, ${esc(a.store)}</div>
                 <div class="profile-alt-btns">
                   <button type="button" class="row-tool-btn" data-open-history="${esc(a.id)}">Карточка</button>
                   <button type="button" class="row-tool-btn" data-open-map-item="${esc(a.id)}">На карте</button>
                 </div>
               </div>`
             )
             .join('')}</div>`
        : '';

      const matchesHtml = (d.candidates || d.matches || []).length > 1 || needsConfirm
        ? `<h3 class="modal-section-heading">${needsConfirm ? 'Выберите точную модель для расчёта' : `Другие совпадения в базе (${(d.candidates || d.matches || []).length})`}</h3>
           <div class="ph-offers-list">${(d.candidates || d.matches || [])
             .map(
               (m) => `<div class="cart-item-row">
                 <div class="cart-item-info">
                   <div class="cart-item-cat">${esc(H().CAT_LABELS?.[m.category] || m.category)}, ${esc(m.store)}</div>
                   <div class="cart-item-name">${esc(m.name)}</div>
                 </div>
                 <div class="cart-item-right">
                   <span class="cart-item-price">${fmtPrice(m.price)}</span>
                   <button type="button" class="btn-secondary btn-sm" data-audit-confirm="${esc(m.id)}">Это эта модель</button>
                   <button type="button" class="row-tool-btn" data-open-history="${esc(m.id)}">Открыть</button>
                 </div>
               </div>`
             )
             .join('')}</div>`
        : '';

      box.innerHTML = `
        <div class="audit-verdict-card ${verdictCls}">
          <div class="audit-verdict-top">
            <div>
              <div class="audit-source-tag">Источник: ${esc(d.source)} — распознано: «${esc(d.extracted_query)}»</div>
              <h2 class="audit-headline">${esc(d.headline)}</h2>
              ${!needsConfirm && d.buy_timing ? `<p class="audit-sub">${esc(d.buy_timing.badge)} — ${esc(d.buy_timing.detail)}</p>` : ''}
            </div>
            ${
              needsConfirm
                ? ''
                : `<div class="audit-price-compare">
              ${d.user_price ? `<div class="audit-kpi"><span>Цена продавца</span><strong>${fmtPrice(d.user_price)}</strong></div>` : ''}
              <div class="audit-kpi is-best"><span>Лучшая в КОНФИГ</span><strong>${fmtPrice(bm.price)}</strong></div>
              <div class="audit-kpi"><span>С доставкой</span><strong>${fmtPrice(d.best_total_with_delivery)}</strong></div>
            </div>`
            }
          </div>

          ${
            needsConfirm
              ? '<p class="field-hint">Нажмите «Это эта модель» на нужной позиции ниже, чтобы сравнить цены и риски переплаты.</p>'
              : `<div class="audit-match-bar">
            <div>
              <strong>${esc(bm.name)}</strong>
              <span class="audit-match-store">, в наличии в ${esc(bm.store)} (${(bm.offers || []).length} маг.)</span>
            </div>
            <div class="cat-card-btns">
              <a class="buy-link-btn btn-sm" href="${esc(safeUrl(bm.url))}" target="_blank" rel="noopener noreferrer">Купить дешевле ↗</a>
              <button type="button" class="row-tool-btn" data-open-map-item="${esc(bm.id)}">На карте</button>
              <button type="button" class="row-tool-btn" data-open-history="${esc(bm.id)}">График и Снайпер</button>
            </div>
          </div>`
          }
          ${flagsHtml}
        </div>
        ${matchesHtml}
        ${altsHtml}
      `;
      box.querySelectorAll('[data-audit-confirm]').forEach((btn) => {
        btn.addEventListener('click', () => runAudit(btn.dataset.auditConfirm || ''));
      });
    } catch {
      box.innerHTML = '<div class="empty-state"><h2 class="empty-title">Ошибка сети</h2><p class="empty-desc">Не удалось выполнить проверку ссылки.</p></div>';
    } finally {
      omnibox?.classList.remove('is-scanning');
      window.KonfigMotion?.setScanning?.(false);
      window.KonfigMotion?.pulseBus?.();
      window.KonfigMotion?.pulseEye?.();
    }
  };

  // ---------- 3. Virtual Garage + Warranty Countdown + Upgrade Advisor ----------

  const fetchGarage = async () => {
    const listEl = $('garage-items-list');
    try {
      let res = await fetch('/api/garage', { credentials: 'same-origin' });
      let data = await res.json();
      if (res.ok && data?.ok && data.authenticated === false && !data.degraded_mode && getOwnerKey() && B().ensureUserSession) {
        await B().ensureUserSession();
        res = await fetch('/api/garage', { credentials: 'same-origin' });
        data = await res.json();
      }
      if (!res.ok || !data?.ok) return;
      v4.garageItems = data.items || [];
      if (!data.degraded_mode && res.headers?.get?.('X-Data-Origin') !== 'snapshot') {
        try {
          if (v4.garageItems.length > 0) localStorage.setItem(HAS_GARAGE_KEY, '1');
          else if (data.authenticated) localStorage.removeItem(HAS_GARAGE_KEY);
        } catch {
          // ignore
        }
      }
      updateBadges();
      if (!listEl) return;

      if (!v4.garageItems.length) {
        listEl.innerHTML = '<div class="empty-state"><h2 class="empty-title">Моих компонентов пока нет</h2><p class="empty-desc">Добавьте свои комплектующие или технику выше (видеокарту, процессор, монитор, SSD), чтобы отслеживать гарантию и переносить их в Конфигуратор.</p></div>';
        return;
      }

      listEl.innerHTML = v4.garageItems
        .map((g) => {
          let wBadge = '<span class="status-tag">Гарантия не указана</span>';
          if (g.warranty_status === 'active') wBadge = `<span class="status-tag is-ok">Гарантия ещё ${g.warranty_days_left} дн.</span>`;
          else if (g.warranty_status === 'expiring') wBadge = `<span class="status-tag is-warn">Истекает через ${g.warranty_days_left} дн.</span>`;
          else if (g.warranty_status === 'expired') wBadge = `<span class="status-tag is-err">Гарантия истекла (${Math.abs(g.warranty_days_left)} дн. назад)</span>`;

          const upgradesHtml = (g.upgrades || []).length
            ? `<div class="garage-upgrades-box">
                <div class="garage-upg-label">Алгоритмические апгрейды в наличии:</div>
                <div class="garage-upg-grid">
                  ${g.upgrades
                    .map(
                      (u) => `<div class="garage-upg-card">
                        <div class="garage-upg-top">
                          <span class="deal-pill is-drop">+${u.gain_pct}% мощнее</span>
                          <strong class="garage-upg-price">${fmtPrice(u.price)}</strong>
                        </div>
                        <div class="garage-upg-name">${esc(u.name)}</div>
                        <div class="garage-upg-btns">
                          <button type="button" class="row-tool-btn" data-open-history="${esc(u.id)}">Карточка</button>
                          <button type="button" class="row-tool-btn" data-open-map-item="${esc(u.id)}">На карте</button>
                        </div>
                      </div>`
                    )
                    .join('')}
                </div>
              </div>`
            : '';

          return `<article class="garage-card">
            <div class="garage-card-head">
              <div>
                <div class="cat-card-tags">
                  <span class="part-cat-tag">${esc(H().CAT_LABELS?.[g.category] || g.category)}</span>
                  ${wBadge}
                </div>
                <h3 class="garage-card-title">${esc(g.name)}</h3>
                <div class="garage-card-meta">
                  ${g.purchase_date ? `Куплено: ${esc(g.purchase_date)}` : 'Дата не указана'}
                  ${g.purchase_price > 0 ? `, за ${fmtPrice(g.purchase_price)}` : ''}
                  ${g.warranty_months > 0 ? `, гарантия ${g.warranty_months} мес.` : ''}
                </div>
              </div>
              <div class="cat-card-btns">
                ${g.item_id && PC_GARAGE_CATS.has(g.category) ? `<button type="button" class="row-tool-btn" data-add-to-configurator="${esc(g.item_id)}" data-cfg-slot-cat="${esc(g.category)}">В Конфигуратор</button>` : ''}
                ${g.item_id ? `<button type="button" class="row-tool-btn" data-open-history="${esc(g.item_id)}">Текущая цена</button>` : ''}
                <button type="button" class="row-tool-btn" data-delete-garage="${esc(g.id)}">Удалить</button>
              </div>
            </div>
            ${upgradesHtml}
          </article>`;
        })
        .join('');
    } catch {
      // ignore
    }
  };

  const addGarageDevice = async (payload) => {
    if (B().ensureUserSession) {
      const okSess = await B().ensureUserSession();
      if (!okSess) {
        toast('Не удалось открыть защищённую пользовательскую сессию');
        return false;
      }
    }
    const res = await fetch('/api/garage', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const d = await res.json();
    if (!d.ok) {
      toast(d.error || 'Не удалось добавить устройство');
      return false;
    }
    toast(`«${payload.name}» добавлено в Мой гараж`);
    try {
      localStorage.setItem(HAS_GARAGE_KEY, '1');
    } catch {
      // ignore
    }
    await fetchGarage();
    return true;
  };

  const renderIdsGrid = async (elId, ids, emptyText) => {
    const grid = $(elId);
    if (!grid) return;
    if (!ids.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><h2 class="empty-title">Пусто</h2><p class="empty-desc">${esc(emptyText)}</p></div>`;
      return;
    }
    grid.innerHTML = '<p class="field-hint">Загружаем актуальные цены...</p>';
    const city = B().getCity ? B().getCity() : 'kamensk';
    try {
      const res = await fetch(`/api/compare?ids=${encodeURIComponent(ids.slice(0, 12).join(','))}&city=${encodeURIComponent(city)}`);
      const d = await res.json();
      const items = d.items || [];
      if (!items.length) {
        grid.innerHTML = `<p class="field-hint">${esc(emptyText)}</p>`;
        return;
      }
      grid.innerHTML = items.map((it) => (H().renderCatalogCard ? H().renderCatalogCard(it) : '')).join('');
      if (B().attachThumbFallback) B().attachThumbFallback(grid);
    } catch {
      grid.innerHTML = '<p class="field-hint">Не удалось загрузить список.</p>';
    }
  };

  // ---------- 4. Universal Device Bundle Compatibility Checker ----------

  const renderBundleChips = () => {
    const box = $('bundle-selected-chips');
    if (!box) return;
    if (!v4.bundleItems.length) {
      box.innerHTML = '<span class="field-hint">Добавьте 2–6 устройств выше (например: RTX 5070 + монитор 27 144 Гц + мышь).</span>';
      return;
    }
    box.innerHTML = v4.bundleItems
      .map(
        (it) => `<span class="tray-chip"><span>${esc(it.name)} (${fmtPrice(it.price)})</span><button type="button" class="tray-x" data-rm-bundle="${esc(it.id)}">×</button></span>`
      )
      .join('');
  };

  const runBundleCheck = async () => {
    const box = $('bundle-result-box');
    if (!box) return;
    if (v4.bundleItems.length < 2) {
      toast('Добавьте минимум 2 устройства для проверки связки');
      return;
    }
    box.innerHTML = '<p class="field-hint">Проверяем совместимость интерфейсов и баланса связки...</p>';
    try {
      const res = await fetch('/api/bundle-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item_ids: v4.bundleItems.map((x) => x.id) }),
      });
      const d = await res.json();
      if (!d.ok) {
        box.innerHTML = `<p class="field-hint">${esc(d.error || 'Ошибка проверки')}</p>`;
        return;
      }
      box.innerHTML = `
        <div class="card-surface bundle-result-card">
          <div class="bundle-res-head">
            <h3>Результат проверки связки (${(d.items || []).length} устр.)</h3>
            <strong class="cat-card-price">${fmtPrice(d.total_price)}</strong>
          </div>
          <div class="bundle-checks-list">
            ${(d.checks || [])
              .map(
                (c) => `<div class="issue-card ${c.status === 'error' ? 'is-error' : c.status === 'warn' || c.status === 'unknown' ? 'is-warning' : 'is-ok-card'}">
                  <div class="issue-title">${c.status === 'ok' ? (IC().check || '') : c.status === 'warn' || c.status === 'unknown' ? (IC().alert || '') : (IC().x || '')}<span>${esc(c.title)}</span></div>
                  <div class="issue-detail">${esc(c.detail)}</div>
                </div>`
              )
              .join('')}
          </div>
        </div>`;
    } catch {
      box.innerHTML = '<p class="field-hint">Не удалось выполнить проверку связки.</p>';
    }
  };

  const renderSavedBundles = () => {
    const box = $('saved-bundles-list');
    if (!box) return;
    if (!v4.savedBundles.length) {
      box.innerHTML = '<p class="field-hint">Сохранённых связок пока нет — добавьте 2+ деталей выше или сохраните частичную подборку в Конфигураторе.</p>';
      return;
    }
    box.innerHTML = `
      <h3 class="modal-section-heading" style="margin-top:8px">Сохранённые связки (${v4.savedBundles.length})</h3>
      <div class="col-builds-grid">
        ${v4.savedBundles
          .map((b) => {
            const total = Number(b.total_price || (b.items || []).reduce((s, x) => s + Number(x.price || 0), 0));
            const names = (b.items || []).map((x) => x.name).join(' + ');
            return `<article class="col-build-card">
              <div class="col-build-main">
                <div class="cat-card-tags">
                  <span class="part-cat-tag">${(b.items || []).length} комп.</span>
                  ${b.date ? `<span class="spec-pill">${esc(b.date)}</span>` : ''}
                </div>
                <h4 class="col-build-title">${esc(b.title)}</h4>
                <p class="col-build-summary">${esc(names)}</p>
              </div>
              <div class="col-build-side">
                <div class="col-build-price">${fmtPrice(total)}</div>
                <div class="col-build-actions">
                  <button type="button" class="btn-primary btn-sm" data-bundle-to-cfg="${esc(b.id)}">В Конфигуратор</button>
                  <button type="button" class="btn-secondary btn-sm" data-bundle-load="${esc(b.id)}">Проверить</button>
                  <button type="button" class="row-tool-btn" data-bundle-del="${esc(b.id)}">Удалить</button>
                </div>
              </div>
            </article>`;
          })
          .join('')}
      </div>`;
  };

  const saveBundleEntry = ({ title, items }) => {
    const cleanItems = (items || []).filter((x) => x && x.id).slice(0, 10);
    if (cleanItems.length < 2) return null;
    const total = cleanItems.reduce((s, x) => s + Number(x.price || 0), 0);
    const entry = {
      id: `bnd_${Date.now()}`,
      title: (title || '').trim() || cleanItems.slice(0, 3).map((x) => x.name).join(' + '),
      total_price: total,
      date: new Date().toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
      items: cleanItems,
    };
    v4.savedBundles.unshift(entry);
    v4.savedBundles = v4.savedBundles.slice(0, 30);
    saveList(SAVED_BUNDLES_KEY, v4.savedBundles);
    updateBadges();
    renderSavedBundles();
    return entry;
  };

  const loadBundleItemsIntoConfigurator = (items) => {
    const partIds = {};
    for (const it of items || []) {
      if (it.id && it.category && PC_GARAGE_CATS.has(it.category)) {
        partIds[it.category] = it.id;
      }
    }
    if (!Object.keys(partIds).length) {
      toast('В связке нет комплектующих для Конфигуратора ПК');
      return;
    }
    H().switchView?.('configurator');
    window.KonfigConfigurator?.loadParts?.(partIds, {}, { toastMsg: 'Связка перенесена в Конфигуратор ПК' });
  };

  const switchGarageTab = (tab) => {
    v4.garageTab = tab;
    document.querySelectorAll('[data-garage-tab]').forEach((b) => b.classList.toggle('is-active', b.dataset.garageTab === tab));
    ['builds', 'garage', 'favorites', 'recent', 'bundle'].forEach((t) => {
      $(`garage-panel-${t}`)?.classList.toggle('is-hidden', t !== tab);
    });
    if (tab === 'builds') renderCollectionBuilds();
    else if (tab === 'garage') fetchGarage();
    else if (tab === 'favorites') renderIdsGrid('favorites-grid', v4.favorites, 'В избранном пока пусто. Нажимайте «♡» на карточках товаров.');
    else if (tab === 'recent') renderIdsGrid('recent-grid', v4.recent, 'Вы пока не открывали карточки товаров.');
    else if (tab === 'bundle') {
      renderBundleChips();
      renderSavedBundles();
    }
  };

  // ---------- Event Wiring ----------

  const bindV4Events = () => {
    // Global delegated clicks for Map, Favorites, Quick-Add to Garage
    document.addEventListener('click', async (e) => {
      const mapItemBtn = e.target.closest('[data-open-map-item]');
      if (mapItemBtn) {
        openItemMap(mapItemBtn.dataset.openMapItem);
        return;
      }
      const favBtn = e.target.closest('[data-toggle-fav]');
      if (favBtn) {
        toggleFavorite(favBtn.dataset.toggleFav);
        return;
      }
      const addGar = e.target.closest('[data-add-to-garage-id]');
      if (addGar) {
        await addGarageDevice({
          item_id: addGar.dataset.addToGarageId,
          name: addGar.dataset.addToGarageName,
          category: addGar.dataset.addToGarageCat,
          purchase_date: new Date().toISOString().slice(0, 10),
          purchase_price: Number(addGar.dataset.addToGaragePrice || 0),
          warranty_months: 12,
        });
        return;
      }
      const delGar = e.target.closest('[data-delete-garage]');
      if (delGar) {
        const res = await fetch(`/api/garage/${encodeURIComponent(delGar.dataset.deleteGarage)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        });
        if (res.ok) {
          toast('Устройство удалено из гаража');
          fetchGarage();
        }
        return;
      }
      const rmBund = e.target.closest('[data-rm-bundle]');
      if (rmBund) {
        v4.bundleItems = v4.bundleItems.filter((x) => x.id !== rmBund.dataset.rmBundle);
        renderBundleChips();
      }
    });

    // Map modal sidebar card click & change city button
    $('store-map-dialog')?.addEventListener('click', (e) => {
      if (e.target.closest('#map-change-city-btn')) {
        $('store-map-dialog').close();
        B().openCityDialog?.();
        return;
      }
      const card = e.target.closest('[data-map-card-id]');
      if (card && !e.target.closest('a,button')) {
        highlightMapMarker(card.dataset.mapCardId);
      }
    });

    // Audit view
    $('audit-submit-btn')?.addEventListener('click', runAudit);
    $('audit-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runAudit();
    });
    document.querySelectorAll('[data-audit-example]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if ($('audit-input')) $('audit-input').value = btn.dataset.auditExample || '';
        if ($('audit-price-input')) $('audit-price-input').value = btn.dataset.auditPrice || '';
        runAudit();
      });
    });

    // Garage sub-tabs
    document.querySelectorAll('[data-garage-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchGarageTab(btn.dataset.garageTab));
    });

    // Garage search autocomplete
    $('garage-name-input')?.addEventListener('input', (e) => {
      clearTimeout(v4.garageSuggestTimer);
      const q = e.target.value.trim();
      const box = $('garage-suggest-list');
      if (q.length < 2) {
        box?.classList.add('is-hidden');
        return;
      }
      v4.garageSuggestTimer = setTimeout(async () => {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=6`);
        const d = await res.json();
        if (!d.ok || !box) return;
        const items = d.items || [];
        box.innerHTML = items.length
          ? items
              .map(
                (it) => `<button type="button" class="sniper-sug-row" data-pick-gar-id="${esc(it.id)}" data-pick-gar-name="${esc(it.name)}" data-pick-gar-cat="${esc(it.category)}" data-pick-gar-price="${it.price}">
                  <span>${esc(it.name)}</span><strong>${fmtPrice(it.price)}</strong>
                </button>`
              )
              .join('')
          : '<div class="gs-empty">Можно добавить своё название вручную</div>';
        box.classList.remove('is-hidden');
      }, 160);
    });

    $('garage-suggest-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-gar-id]');
      if (!btn) return;
      $('garage-item-id').value = btn.dataset.pickGarId;
      $('garage-name-input').value = btn.dataset.pickGarName;
      if ($('garage-cat-select')) $('garage-cat-select').value = btn.dataset.pickGarCat;
      if ($('garage-price-input') && !$('garage-price-input').value) $('garage-price-input').value = btn.dataset.pickGarPrice;
      $('garage-suggest-list').classList.add('is-hidden');
    });

    $('garage-add-btn')?.addEventListener('click', async () => {
      const name = ($('garage-name-input')?.value || '').trim();
      const category = $('garage-cat-select')?.value || 'gpu';
      if (!name) {
        toast('Введите название устройства');
        return;
      }
      const ok = await addGarageDevice({
        item_id: $('garage-item-id')?.value || '',
        name,
        category,
        purchase_date: $('garage-date-input')?.value || '',
        purchase_price: Number($('garage-price-input')?.value || 0),
        warranty_months: Number($('garage-warranty-input')?.value || 12),
      });
      if (ok) {
        $('garage-name-input').value = '';
        $('garage-item-id').value = '';
        $('garage-price-input').value = '';
      }
    });

    // Bundle checker search autocomplete
    $('bundle-search-input')?.addEventListener('input', (e) => {
      clearTimeout(v4.bundleSuggestTimer);
      const q = e.target.value.trim();
      const box = $('bundle-suggest-list');
      if (q.length < 2) {
        box?.classList.add('is-hidden');
        return;
      }
      v4.bundleSuggestTimer = setTimeout(async () => {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=6`);
        const d = await res.json();
        if (!d.ok || !box) return;
        const items = d.items || [];
        box.innerHTML = items.length
          ? items
              .map(
                (it) => `<button type="button" class="sniper-sug-row" data-pick-bundle-id="${esc(it.id)}" data-pick-bundle-name="${esc(it.name)}" data-pick-bundle-cat="${esc(it.category || '')}" data-pick-bundle-price="${it.price}">
                  <span>${esc(it.name)}</span><strong>${fmtPrice(it.price)}</strong>
                </button>`
              )
              .join('')
          : '<div class="gs-empty">Ничего не найдено</div>';
        box.classList.remove('is-hidden');
      }, 150);
    });

    $('bundle-suggest-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-bundle-id]');
      if (!btn) return;
      const id = btn.dataset.pickBundleId;
      if (!v4.bundleItems.some((x) => x.id === id)) {
        v4.bundleItems.push({
          id,
          name: btn.dataset.pickBundleName,
          category: btn.dataset.pickBundleCat || '',
          price: Number(btn.dataset.pickBundlePrice || 0),
        });
      }
      $('bundle-search-input').value = '';
      $('bundle-suggest-list').classList.add('is-hidden');
      renderBundleChips();
    });

    $('bundle-run-btn')?.addEventListener('click', runBundleCheck);
    $('bundle-clear-btn')?.addEventListener('click', () => {
      v4.bundleItems = [];
      renderBundleChips();
      if ($('bundle-result-box')) $('bundle-result-box').innerHTML = '';
    });
    $('bundle-save-btn')?.addEventListener('click', () => {
      if (v4.bundleItems.length < 2) {
        toast('Добавьте минимум 2 компонента для сохранения связки');
        return;
      }
      saveBundleEntry({
        title: $('bundle-save-name')?.value || '',
        items: v4.bundleItems,
      });
      if ($('bundle-save-name')) $('bundle-save-name').value = '';
      toast('Связка сохранена в Коллекцию');
    });
    $('bundle-to-cfg-btn')?.addEventListener('click', () => {
      loadBundleItemsIntoConfigurator(v4.bundleItems);
    });

    $('collection-builds-list')?.addEventListener('click', (e) => {
      const cfgBtn = e.target.closest('[data-col-load-cfg]');
      if (cfgBtn) {
        const entry = (B().getSavedBuilds?.() || []).find((x) => x.id === cfgBtn.dataset.colLoadCfg);
        if (entry?.part_ids) {
          H().switchView?.('configurator');
          window.KonfigConfigurator?.loadParts?.(entry.part_ids, entry.selected_offers || {}, {
            toastMsg: `Сборка «${entry.title}» открыта в Конфигураторе`,
          });
        }
        return;
      }
      const bldBtn = e.target.closest('[data-col-load-builder]');
      if (bldBtn) {
        B().loadSavedBuildInBuilder?.(bldBtn.dataset.colLoadBuilder);
        return;
      }
      const delBtn = e.target.closest('[data-col-del-build]');
      if (delBtn) {
        B().deleteSavedBuild?.(delBtn.dataset.colDelBuild);
        renderCollectionBuilds();
        toast('Сборка удалена');
      }
    });

    $('saved-bundles-list')?.addEventListener('click', (e) => {
      const cfgBtn = e.target.closest('[data-bundle-to-cfg]');
      if (cfgBtn) {
        const b = v4.savedBundles.find((x) => x.id === cfgBtn.dataset.bundleToCfg);
        if (b) loadBundleItemsIntoConfigurator(b.items);
        return;
      }
      const loadBtn = e.target.closest('[data-bundle-load]');
      if (loadBtn) {
        const b = v4.savedBundles.find((x) => x.id === loadBtn.dataset.bundleLoad);
        if (b) {
          v4.bundleItems = [...(b.items || [])];
          renderBundleChips();
          runBundleCheck();
        }
        return;
      }
      const delBtn = e.target.closest('[data-bundle-del]');
      if (delBtn) {
        v4.savedBundles = v4.savedBundles.filter((x) => x.id !== delBtn.dataset.bundleDel);
        saveList(SAVED_BUNDLES_KEY, v4.savedBundles);
        updateBadges();
        renderSavedBundles();
        toast('Связка удалена');
      }
    });

    window.addEventListener('konfig:saved-builds-changed', () => {
      updateBadges();
      if (v4.garageTab === 'builds') renderCollectionBuilds();
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.sniper-picker-wrap')) {
        $('garage-suggest-list')?.classList.add('is-hidden');
        $('bundle-suggest-list')?.classList.add('is-hidden');
      }
    });
  };

  const initV4 = () => {
    bindV4Events();
    updateBadges();
    try {
      if (localStorage.getItem(HAS_GARAGE_KEY) === '1') {
        fetchGarage();
      }
    } catch {
      // ignore
    }

    // Register PWA Service Worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  };

  window.KonfigV4 = {
    openItemMap,
    openBuildMap,
    isFavorite: (id) => v4.favorites.includes(id),
    toggleFavorite,
    recordRecentView,
    saveBundleEntry,
    onEnterGarage: () => switchGarageTab(v4.garageTab),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initV4);
  else initV4();
})();
