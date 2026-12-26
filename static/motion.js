(() => {
  'use strict';

  const prefersReduced = () =>
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const isFineHover = () =>
    typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  // Unified Lucide-grade SVG icon library (zero emojis / unicode glyphs)
  const ICONS = {
    star: '<svg class="inline-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d="M12 2.5 14.9 8.4l6.5.9-4.7 4.6 1.1 6.5L12 17.3l-5.8 3.1 1.1-6.5-4.7-4.6 6.5-.9L12 2.5z"/></svg>',
    heart: '<svg class="inline-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
    heartFill: '<svg class="inline-icon" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
    target: '<svg class="inline-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
    alert: '<svg class="inline-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/></svg>',
    info: '<svg class="inline-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>',
    check: '<svg class="inline-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    x: '<svg class="inline-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    compare: '<svg class="inline-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4"/><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="M12 2v20"/></svg>',
    arrowUpRight: '<svg class="inline-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg>',
    lock: '<svg class="inline-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    unlock: '<svg class="inline-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>',
  };

  // Interruptible number tween for prices + delta flash (skips first paint & reduced motion)
  const activeTweens = new WeakMap();
  const deltaTimers = new WeakMap();
  const tweenPrice = (el, targetVal, formatter) => {
    if (!el) return;
    const fmt = formatter || ((v) => `${Math.round(Number(v || 0)).toLocaleString('ru-RU')} ₽`);
    const prevVal = Number(el.dataset.numVal);
    el.dataset.numVal = String(targetVal);

    if (!Number.isFinite(prevVal) || prevVal === targetVal || prefersReduced()) {
      el.textContent = fmt(targetVal);
      return;
    }

    const prevDeltaTimer = deltaTimers.get(el);
    if (prevDeltaTimer) clearTimeout(prevDeltaTimer);
    el.classList.remove('is-delta-down', 'is-delta-up');
    el.classList.add(targetVal < prevVal ? 'is-delta-down' : 'is-delta-up');
    deltaTimers.set(
      el,
      setTimeout(() => {
        el.classList.remove('is-delta-down', 'is-delta-up');
        deltaTimers.delete(el);
      }, 420)
    );

    const prevRaf = activeTweens.get(el);
    if (prevRaf) cancelAnimationFrame(prevRaf);

    const start = performance.now();
    const duration = 220;
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const cur = prevVal + (targetVal - prevVal) * eased;
      el.textContent = fmt(cur);
      if (t < 1) {
        activeTweens.set(el, requestAnimationFrame(step));
      } else {
        activeTweens.delete(el);
      }
    };
    activeTweens.set(el, requestAnimationFrame(step));
  };

  // Radial telemetry balance gauge
  const CIRCUMFERENCE = 2 * Math.PI * 35; // r=35 -> 219.911
  const setBalanceGauge = (score, level) => {
    const arc = document.getElementById('hero-balance-arc');
    const num = document.getElementById('hero-balance-num');
    const clamped = Math.max(0, Math.min(100, Math.round(Number(score || 0))));
    if (num) num.textContent = String(clamped);
    if (arc) {
      const offset = CIRCUMFERENCE * (1 - clamped / 100);
      arc.style.strokeDasharray = CIRCUMFERENCE.toFixed(2);
      arc.style.strokeDashoffset = offset.toFixed(2);
      arc.classList.toggle('is-warn', level === 'warn');
      arc.classList.toggle('is-err', level === 'err');
    }
  };

  const triggerEnter = (container) => {
    if (!container || prefersReduced()) return;
    container.classList.remove('is-entering');
    void container.offsetWidth;
    container.classList.add('is-entering');
    setTimeout(() => container.classList.remove('is-entering'), 460);
  };

  const skeletonCards = (count = 6) =>
    `<div class="skeleton-grid" aria-busy="true" aria-label="Загрузка">${Array.from({ length: count }, () => '<div class="skeleton-card"></div>').join('')}</div>`;

  // Event-driven 1px PCB signal pulse across topbar seam
  let busTimer = null;
  const pulseBus = () => {
    if (prefersReduced()) return;
    const seam = document.getElementById('pcb-bus-seam');
    if (!seam) return;
    seam.classList.remove('is-firing');
    const pkt = seam.querySelector('.pcb-bus-packet');
    if (pkt) void pkt.offsetWidth;
    seam.classList.add('is-firing');
    clearTimeout(busTimer);
    busTimer = setTimeout(() => seam.classList.remove('is-firing'), 560);
  };

  // Living Silicon Eye (gaze tracking + natural blink + active scan spin)
  let eyePulseTimer = null;
  const setScanning = (active) => {
    document.querySelectorAll('[data-konfig-eye]').forEach((svg) => {
      svg.classList.toggle('is-scanning', Boolean(active));
    });
  };

  const pulseEye = () => {
    if (prefersReduced()) return;
    document.querySelectorAll('[data-konfig-eye]').forEach((svg) => svg.classList.add('is-pulsing'));
    clearTimeout(eyePulseTimer);
    eyePulseTimer = setTimeout(() => {
      document.querySelectorAll('[data-konfig-eye]').forEach((svg) => svg.classList.remove('is-pulsing'));
    }, 420);
  };

  const initLivingEye = () => {
    if (prefersReduced()) return;

    // Rare natural blink every 11–16s when tab is visible
    let blinkTimeout = null;
    const scheduleBlink = () => {
      const delay = 11000 + Math.random() * 5000;
      blinkTimeout = setTimeout(() => {
        if (!document.hidden && !prefersReduced()) {
          document.querySelectorAll('[data-konfig-eye]').forEach((svg) => svg.classList.add('is-blinking'));
          setTimeout(() => {
            document.querySelectorAll('[data-konfig-eye]').forEach((svg) => svg.classList.remove('is-blinking'));
          }, 240);
        }
        scheduleBlink();
      }, delay);
    };
    scheduleBlink();

    // Brand hover & click tactility
    document.querySelectorAll('.brand-lockup, .audit-hero-emblem').forEach((link) => {
      link.addEventListener('pointerenter', pulseEye);
    });
    document.querySelectorAll('.brand-lockup').forEach((link) => {
      link.addEventListener('click', () => {
        pulseEye();
        pulseBus();
      });
    });

    if (!isFineHover()) return;

    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;
    let eyeRaf = 0;
    let cachedEyes = [];

    const refreshEyeCache = () => {
      cachedEyes = [...document.querySelectorAll('[data-konfig-eye]')].map((svg) => ({
        svg,
        pupil: svg.querySelector('.konfig-emblem-pupil'),
        chip: svg.querySelector('.konfig-emblem-chip'),
      }));
    };
    refreshEyeCache();

    const stepEye = () => {
      eyeRaf = 0;
      if (document.hidden || prefersReduced()) return;
      curX += (targetX - curX) * 0.22;
      curY += (targetY - curY) * 0.22;

      for (const item of cachedEyes) {
        if (item.pupil) {
          item.pupil.style.transform = `translate3d(${curX.toFixed(2)}px, ${curY.toFixed(2)}px, 0)`;
        }
        if (item.chip) {
          item.chip.style.transform = `translate3d(${(curX * 0.38).toFixed(2)}px, ${(curY * 0.38).toFixed(2)}px, 0)`;
        }
      }

      if (Math.hypot(targetX - curX, targetY - curY) > 0.04) {
        eyeRaf = requestAnimationFrame(stepEye);
      } else {
        curX = targetX;
        curY = targetY;
      }
    };

    const kickEye = () => {
      if (!eyeRaf && !document.hidden) eyeRaf = requestAnimationFrame(stepEye);
    };

    document.addEventListener(
      'pointermove',
      (e) => {
        if (document.hidden) return;
        const primaryEye =
          document.querySelector('#view-audit:not(.is-hidden) [data-konfig-eye="audit"]') ||
          document.querySelector('[data-konfig-eye="rail"]');
        if (!primaryEye) return;
        const rect = primaryEye.getBoundingClientRect();
        if (rect.width === 0) return;
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.6;
        const dx = e.clientX - cx;
        const dy = e.clientY - cy;
        const dist = Math.hypot(dx, dy) || 1;
        const factor = Math.min(1, dist / 260);
        targetX = (dx / dist) * 2.2 * factor;
        targetY = (dy / dist) * 2.2 * factor;
        kickEye();
      },
      { passive: true }
    );

    document.addEventListener('pointerleave', () => {
      targetX = 0;
      targetY = 0;
      kickEye();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && eyeRaf) {
        cancelAnimationFrame(eyeRaf);
        eyeRaf = 0;
      }
    });

    // Expose cleanup hook if needed
    window.addEventListener('beforeunload', () => clearTimeout(blinkTimeout), { once: true });
  };

  // Liquid Sliding Nav Rail Glider
  const syncNavRail = () => {
    const nav = document.getElementById('platform-nav-track');
    const glider = document.getElementById('rail-active-glider');
    if (!nav || !glider) return;
    const activeItem = nav.querySelector('.rail-item.is-active');
    if (!activeItem) {
      nav.classList.remove('has-glider');
      return;
    }
    const navRect = nav.getBoundingClientRect();
    const itemRect = activeItem.getBoundingClientRect();
    if (navRect.height === 0 || itemRect.height === 0) return;

    const y = itemRect.top - navRect.top + nav.scrollTop;
    nav.style.setProperty('--rail-y', `${y.toFixed(1)}px`);
    nav.style.setProperty('--rail-h', `${itemRect.height.toFixed(1)}px`);
    nav.classList.add('has-glider');
    if (!nav.classList.contains('is-ready')) {
      requestAnimationFrame(() => nav.classList.add('is-ready'));
    }
  };

  // Segmented Control Gliders (Mission Profiles & Telemetry Tabs)
  const GLIDER_SPECS = [
    { selector: '.mission-profiles', itemSel: '.profile-card.is-active' },
    { selector: '.deck-tabs', itemSel: '.deck-tab.is-active' },
  ];

  const syncGliders = () => {
    for (const spec of GLIDER_SPECS) {
      const tracks = document.querySelectorAll(spec.selector);
      tracks.forEach((track) => {
        let glider = track.querySelector(':scope > .seg-glider');
        if (!glider) {
          glider = document.createElement('span');
          glider.className = 'seg-glider';
          glider.setAttribute('aria-hidden', 'true');
          track.prepend(glider);
        }
        const activeBtn = track.querySelector(spec.itemSel);
        if (!activeBtn) {
          track.classList.remove('has-glider');
          return;
        }
        const trackRect = track.getBoundingClientRect();
        const btnRect = activeBtn.getBoundingClientRect();
        if (trackRect.width === 0 || btnRect.width === 0) return;

        const x = btnRect.left - trackRect.left + track.scrollLeft;
        const y = btnRect.top - trackRect.top + track.scrollTop;
        track.style.setProperty('--seg-x', `${x.toFixed(1)}px`);
        track.style.setProperty('--seg-y', `${y.toFixed(1)}px`);
        track.style.setProperty('--seg-w', `${btnRect.width.toFixed(1)}px`);
        track.style.setProperty('--seg-h', `${btnRect.height.toFixed(1)}px`);
        track.classList.add('has-glider');
        if (!track.classList.contains('is-ready')) {
          requestAnimationFrame(() => track.classList.add('is-ready'));
        }
      });
    }
  };

  // Flat 1px Cursor Border Tracer (single passive delegated listener)
  const initCardTracers = () => {
    if (!isFineHover() || prefersReduced()) return;
    const CARD_SEL = '.part-bento-card, .showroom-card, .deals-spotlight-card, .variant-card, .adm-kpi-card, .home-stat-card, .upgrade-step-card, .home-mode-card';
    let lastCard = null;
    let pendingEvent = null;
    let tracerRaf = 0;

    const flushTracer = () => {
      tracerRaf = 0;
      const e = pendingEvent;
      pendingEvent = null;
      if (!e) return;

      const card = e.target?.closest?.(CARD_SEL) || null;
      if (lastCard && lastCard !== card) {
        lastCard.classList.remove('is-ptr-hover');
      }
      lastCard = card;
      if (!card) return;

      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${(e.clientX - rect.left).toFixed(1)}px`);
      card.style.setProperty('--my', `${(e.clientY - rect.top).toFixed(1)}px`);
      card.classList.add('is-ptr-hover');
    };

    document.addEventListener(
      'pointermove',
      (e) => {
        pendingEvent = e;
        if (!tracerRaf) tracerRaf = requestAnimationFrame(flushTracer);
      },
      { passive: true }
    );

    document.addEventListener(
      'pointerleave',
      () => {
        if (lastCard) {
          lastCard.classList.remove('is-ptr-hover');
          lastCard = null;
        }
      },
      { passive: true }
    );
  };

  // Bidirectional Budget Allocation Ribbon <-> Hardware Card Highlight
  const initBudgetCardLink = () => {
    const bar = document.getElementById('budget-stacked-bar');
    const parts = document.getElementById('parts-list');
    if (!bar || !parts) return;

    const setLinkedCat = (cat) => {
      bar.classList.toggle('has-link', Boolean(cat));
      bar.querySelectorAll('.stacked-seg').forEach((seg) => {
        seg.classList.toggle('is-seg-linked', Boolean(cat && seg.dataset.segCat === cat));
      });
      parts.querySelectorAll('.part-bento-card').forEach((card) => {
        card.classList.toggle('is-bar-linked', Boolean(cat && card.dataset.cat === cat));
      });
    };

    bar.addEventListener('pointerover', (e) => {
      const seg = e.target?.closest?.('.stacked-seg[data-seg-cat]');
      if (seg) setLinkedCat(seg.dataset.segCat);
    });
    bar.addEventListener('pointerleave', () => setLinkedCat(null));

    parts.addEventListener('pointerover', (e) => {
      const card = e.target?.closest?.('.part-bento-card[data-cat]');
      if (card) setLinkedCat(card.dataset.cat);
    });
    parts.addEventListener('pointerleave', () => setLinkedCat(null));
  };

  // Machined Budget Slider Fill Track
  const syncSliderFill = () => {
    const slider = document.getElementById('budget-slider');
    if (!slider) return;
    const min = Number(slider.min || 0);
    const max = Number(slider.max || 100);
    const val = Number(slider.value || min);
    const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
    slider.style.setProperty('--slider-pct', `${pct.toFixed(1)}%`);
  };

  // Auto-observe #view-builder loading state for reticle scan & PCB bus completion pulse
  const initBuilderLoadingObserver = () => {
    const builderView = document.getElementById('view-builder');
    if (!builderView || typeof MutationObserver === 'undefined') return;
    let wasLoading = builderView.classList.contains('is-loading');

    const obs = new MutationObserver(() => {
      const isLoading = builderView.classList.contains('is-loading');
      if (isLoading === wasLoading) return;
      wasLoading = isLoading;
      setScanning(isLoading);
      if (!isLoading) {
        pulseBus();
        pulseEye();
        requestAnimationFrame(() => {
          syncNavRail();
          syncGliders();
          syncSliderFill();
        });
      }
    });
    obs.observe(builderView, { attributes: true, attributeFilter: ['class'] });
  };

  // Command Search Keyboard Navigation (ArrowUp / ArrowDown / Enter / Cmd+K)
  const wireSearchKeyboard = () => {
    const input = document.getElementById('global-search-input');
    const dd = document.getElementById('global-search-dropdown');
    if (!input || !dd) return;

    let focusIdx = -1;
    const syncFocus = () => {
      const rows = [...dd.querySelectorAll('.gs-row')];
      rows.forEach((r, i) => r.classList.toggle('is-kbd-focus', i === focusIdx));
      if (focusIdx >= 0 && rows[focusIdx]) {
        rows[focusIdx].scrollIntoView({ block: 'nearest' });
      }
    };

    const obs = new MutationObserver(() => {
      focusIdx = -1;
    });
    obs.observe(dd, { childList: true });

    input.addEventListener(
      'keydown',
      (e) => {
        if (dd.classList.contains('is-hidden')) return;
        const rows = [...dd.querySelectorAll('.gs-row')];
        if (!rows.length) return;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          focusIdx = (focusIdx + 1) % rows.length;
          syncFocus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          focusIdx = focusIdx <= 0 ? rows.length - 1 : focusIdx - 1;
          syncFocus();
        } else if (e.key === 'Enter' && focusIdx >= 0 && rows[focusIdx]) {
          e.preventDefault();
          e.stopImmediatePropagation();
          rows[focusIdx].click();
        }
      },
      true
    );

    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        input.focus();
        input.select();
      }
    });
  };

  let revealObs = null;
  const initScrollReveals = (root = document) => {
    const els = [...root.querySelectorAll('.reveal-item:not(.is-revealed)')];
    if (!els.length) return;
    if (prefersReduced() || typeof IntersectionObserver === 'undefined') {
      els.forEach((el) => el.classList.add('is-revealed'));
      return;
    }
    document.documentElement.classList.add('has-reveal-anim');
    if (!revealObs) {
      revealObs = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-revealed');
              revealObs.unobserve(entry.target);
            }
          }
        },
        { threshold: 0.04, rootMargin: '0px 0px -16px 0px' }
      );
    }
    els.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.96) {
        el.classList.add('is-revealed');
      } else {
        revealObs.observe(el);
      }
    });
  };

  const tweenCount = (el, targetVal, suffix = '') => {
    if (!el) return;
    const n = Number(targetVal || 0);
    if (!Number.isFinite(n) || prefersReduced()) {
      el.textContent = `${Math.round(n).toLocaleString('ru-RU')}${suffix}`;
      return;
    }
    const prev = Number(el.dataset.countCurrent ?? 0);
    el.dataset.countCurrent = String(n);
    if (prev === n) {
      el.textContent = `${Math.round(n).toLocaleString('ru-RU')}${suffix}`;
      return;
    }
    const start = performance.now();
    const duration = 280;
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const cur = Math.round(prev + (n - prev) * eased);
      el.textContent = `${cur.toLocaleString('ru-RU')}${suffix}`;
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  const initHomeParallax = () => {
    if (!isFineHover() || prefersReduced()) return;
    const hero = document.querySelector('#view-home .home-hero');
    const card = document.querySelector('.home-emblem-card');
    if (!hero || !card) return;
    let rafId = 0;
    let tx = 0;
    let ty = 0;
    const commit = () => {
      rafId = 0;
      card.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
    };
    hero.addEventListener(
      'pointermove',
      (e) => {
        const rect = hero.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = (e.clientX - rect.left) / rect.width - 0.5;
        const ny = (e.clientY - rect.top) / rect.height - 0.5;
        tx = nx * 10;
        ty = ny * 8;
        if (!rafId) rafId = requestAnimationFrame(commit);
      },
      { passive: true }
    );
    hero.addEventListener('pointerleave', () => {
      tx = 0;
      ty = 0;
      if (!rafId) rafId = requestAnimationFrame(commit);
    });
  };

  const initMotion = () => {
    wireSearchKeyboard();
    initLivingEye();
    initCardTracers();
    initBudgetCardLink();
    initBuilderLoadingObserver();
    initScrollReveals();
    initHomeParallax();

    const slider = document.getElementById('budget-slider');
    if (slider) {
      slider.addEventListener('input', syncSliderFill);
      slider.addEventListener('change', syncSliderFill);
    }

    // Re-sync gliders on tab clicks & viewport resize
    document.addEventListener('click', (e) => {
      if (e.target?.closest?.('.profile-card, .deck-tab, .platform-tab')) {
        requestAnimationFrame(() => {
          syncNavRail();
          syncGliders();
        });
      }
    });

    const onViewportChange = () => {
      requestAnimationFrame(() => {
        syncNavRail();
        syncGliders();
      });
    };
    window.addEventListener('resize', onViewportChange, { passive: true });
    if (typeof window.matchMedia === 'function') {
      window.matchMedia('(max-width: 900px)').addEventListener?.('change', onViewportChange);
    }

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(onViewportChange);
      const nav = document.getElementById('platform-nav-track');
      if (nav) ro.observe(nav);
      const rail = document.querySelector('.studio-rail');
      if (rail) ro.observe(rail);
      document.querySelectorAll('.mission-profiles, .deck-tabs').forEach((el) => ro.observe(el));
    }

    requestAnimationFrame(() => {
      syncNavRail();
      syncGliders();
      syncSliderFill();
    });
  };

  window.KonfigIcons = ICONS;
  window.KonfigMotion = {
    syncNavRail,
    syncGliders,
    syncSliderFill,
    tweenPrice,
    tweenCount,
    setBalanceGauge,
    triggerEnter,
    skeletonCards,
    pulseBus,
    pulseEye,
    setScanning,
    initScrollReveals,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initMotion);
  else initMotion();
})();
