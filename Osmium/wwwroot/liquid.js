(() => {
  // Subtle parallax reserved strictly for large Hub launcher cards (zero button drift)
  const CARD_MAG_SELECTOR = '.app-card';
  const PRESS_SELECTOR = '.pill-btn, .tb-btn, .nav-item, .seg-btn, .icon-pill-btn, .draw-tool-btn, .app-card, .folder-card, .file-card, .spot-item, .mini-doc, .mini-folder-row, .hub-back-pill';

  let activeMagEl = null;
  let rafId = 0;
  let pendingEvt = null;

  function prefersReducedMotion() {
    return !!(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  }

  function clearMag(el) {
    if (!el) return;
    el.classList.remove('mag-hover', 'mag-press');
    el.style.removeProperty('--mag-x');
    el.style.removeProperty('--mag-y');
  }

  function updateMagneticFrame() {
    rafId = 0;
    const e = pendingEvt;
    pendingEvt = null;
    if (!e || !activeMagEl || !activeMagEl.isConnected || prefersReducedMotion()) return;
    if (activeMagEl.disabled) { clearMag(activeMagEl); return; }

    const r = activeMagEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;

    const lx = e.clientX - r.left;
    const ly = e.clientY - r.top;
    activeMagEl.style.setProperty('--mx', `${lx.toFixed(1)}px`);
    activeMagEl.style.setProperty('--my', `${ly.toFixed(1)}px`);

    const nx = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / Math.max(r.width / 2, 1)));
    const ny = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / Math.max(r.height / 2, 1)));

    // Ultra-subtle 1px Apple TV / VisionOS card parallax
    activeMagEl.style.setProperty('--mag-x', `${(nx * 1.0).toFixed(2)}px`);
    activeMagEl.style.setProperty('--mag-y', `${(ny * 1.0).toFixed(2)}px`);
    activeMagEl.classList.add('mag-hover');
  }

  document.addEventListener('pointermove', (e) => {
    const el = e.target.closest?.(CARD_MAG_SELECTOR);
    if (el !== activeMagEl) {
      clearMag(activeMagEl);
      activeMagEl = el && !el.closest('#writeEditor') ? el : null;
    }
    if (!activeMagEl) return;
    pendingEvt = e;
    if (!rafId) rafId = requestAnimationFrame(updateMagneticFrame);
  }, { passive: true });

  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest?.(PRESS_SELECTOR);
    if (el && !el.disabled && !el.closest('#writeEditor')) {
      el.classList.add('mag-press');
    }
  }, { passive: true });

  const releasePress = () => {
    document.querySelectorAll('.mag-press').forEach(el => el.classList.remove('mag-press'));
  };
  document.addEventListener('pointerup', releasePress, { passive: true });
  document.addEventListener('pointercancel', releasePress, { passive: true });
  document.addEventListener('mouseleave', () => { clearMag(activeMagEl); activeMagEl = null; }, { passive: true });

  const pillPrevMap = new WeakMap();

  function ensureLiquidIndicator(container) {
    let ind = container.querySelector(':scope > .liquid-pill-indicator');
    if (!ind) {
      ind = document.createElement('span');
      ind.className = 'liquid-pill-indicator';
      ind.setAttribute('aria-hidden', 'true');
      ind.style.transformOrigin = 'left top';
      container.prepend(ind);
    }
    return ind;
  }

  function syncPill(container, activeEl) {
    if (!container || !activeEl || !container.contains(activeEl)) return;
    const cRect = container.getBoundingClientRect();
    const aRect = activeEl.getBoundingClientRect();
    if (aRect.width <= 0 || aRect.height <= 0) return;

    const ind = ensureLiquidIndicator(container);
    const targetLeft = aRect.left - cRect.left + container.scrollLeft;
    const targetTop = aRect.top - cRect.top + container.scrollTop;
    const targetW = aRect.width;
    const targetH = aRect.height;

    const prev = pillPrevMap.get(container);
    pillPrevMap.set(container, { left: targetLeft, top: targetTop, width: targetW, height: targetH });

    ind.style.transformOrigin = 'left top';
    ind.style.width = `${targetW.toFixed(1)}px`;
    ind.style.height = `${targetH.toFixed(1)}px`;
    ind.style.opacity = '1';

    const unchanged = !prev || prefersReducedMotion() || (
      Math.abs(prev.left - targetLeft) < 1 &&
      Math.abs(prev.top - targetTop) < 1 &&
      Math.abs(prev.width - targetW) < 1.5 &&
      Math.abs(prev.height - targetH) < 1.5
    );
    if (unchanged) {
      ind.style.transform = `translate3d(${targetLeft.toFixed(1)}px, ${targetTop.toFixed(1)}px, 0) scale(1, 1)`;
      return;
    }

    const sx0 = Math.max(0.35, Math.min(2.8, prev.width / Math.max(1, targetW)));
    const sy0 = Math.max(0.35, Math.min(2.8, prev.height / Math.max(1, targetH)));

    ind.classList.add('is-morphing');
    ind.style.transform = `translate3d(${targetLeft.toFixed(1)}px, ${targetTop.toFixed(1)}px, 0) scale(1, 1)`;

    // Pure GPU transform glide (macOS Segmented Control — zero filter blur, zero slime distortion)
    if (typeof ind.animate === 'function') {
      ind.getAnimations().forEach(a => a.cancel());
      const anim = ind.animate([
        {
          transform: `translate3d(${prev.left.toFixed(1)}px, ${prev.top.toFixed(1)}px, 0) scale(${sx0.toFixed(4)}, ${sy0.toFixed(4)})`
        },
        {
          transform: `translate3d(${targetLeft.toFixed(1)}px, ${targetTop.toFixed(1)}px, 0) scale(1, 1)`
        }
      ], {
        duration: 250,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards'
      });
      anim.onfinish = () => ind.classList.remove('is-morphing');
      anim.oncancel = () => ind.classList.remove('is-morphing');
    } else {
      setTimeout(() => ind.classList.remove('is-morphing'), 250);
    }
  }

  function syncAllPills() {
    document.querySelectorAll('.nav-pills').forEach(c => {
      const act = c.querySelector('.nav-item.active');
      if (act) syncPill(c, act);
    });
    const hubFilter = document.getElementById('hubFilterBar');
    if (hubFilter) {
      const act = hubFilter.querySelector('.seg-btn.active');
      if (act) syncPill(hubFilter, act);
    }
    const drawDock = document.getElementById('drawToolDock');
    if (drawDock) {
      const act = drawDock.querySelector('[data-draw-tool].active');
      if (act) syncPill(drawDock, act);
    }
    const sheetTabs = document.getElementById('sheetTabsBar');
    if (sheetTabs) {
      const act = sheetTabs.querySelector('.sheet-tab.active');
      if (act) syncPill(sheetTabs, act);
    }
  }

  function setOriginFromPoint(el, clickX, clickY, boxLeft, boxTop) {
    if (!el) return;
    const ox = Math.max(8, Math.round(clickX - boxLeft));
    const oy = Math.max(8, Math.round(clickY - boxTop));
    el.style.transformOrigin = `${ox}px ${oy}px`;
  }

  function setOriginFromTrigger(popover, triggerEl) {
    if (!popover || !triggerEl) return;
    const tr = triggerEl.getBoundingClientRect();
    const pr = popover.getBoundingClientRect();
    const cx = tr.left + tr.width / 2;
    const cy = tr.top + tr.height / 2;
    popover.style.transformOrigin = `${Math.round(cx - pr.left)}px ${Math.round(cy - pr.top)}px`;
  }

  function closeAnimated(el, duration = 120) {
    if (!el || !el.classList.contains('open')) return;
    if (prefersReducedMotion()) {
      el.classList.remove('open', 'is-closing');
      return;
    }
    if (el.classList.contains('is-closing')) return;
    el.classList.add('is-closing');
    setTimeout(() => {
      if (el.classList.contains('is-closing')) {
        el.classList.remove('open', 'is-closing');
      }
    }, duration);
  }

  function staggerChildren(container, selector, maxItems = 8) {
    if (!container || prefersReducedMotion()) return;
    const nodes = container.querySelectorAll(selector);
    const cap = Math.min(maxItems, 8);
    nodes.forEach((n, idx) => {
      n.style.setProperty('--stagger', String(Math.min(idx, cap)));
      n.classList.add('stagger-in');
    });
  }

  window.addEventListener('resize', () => requestAnimationFrame(syncAllPills), { passive: true });

  window.OsmiumLiquid = {
    syncPill,
    syncAllPills,
    setOriginFromPoint,
    setOriginFromTrigger,
    closeAnimated,
    staggerChildren
  };
})();
