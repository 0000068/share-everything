(() => {
  const siteUtils = window.SiteUtils || {};
  const cursorGlow = document.getElementById("cursorGlow");
  const finePointerQuery =
    typeof siteUtils.createMediaQueryList === "function"
      ? siteUtils.createMediaQueryList("(hover: hover) and (pointer: fine)")
      : window.matchMedia?.("(hover: hover) and (pointer: fine)") || {
        matches: false,
        addEventListener: null,
        removeEventListener: null,
        addListener: () => {},
        removeListener: () => {},
      };
  const reducedMotionQuery =
    typeof siteUtils.createMediaQueryList === "function"
      ? siteUtils.createMediaQueryList("(prefers-reduced-motion: reduce)")
      : window.matchMedia?.("(prefers-reduced-motion: reduce)") || {
          matches: false,
          addEventListener: null,
          removeEventListener: null,
          addListener: () => {},
          removeListener: () => {},
        };
  let mouseAF = null;
  let cursorTrackingEnabled = false;
  let latestPointerX = 0;
  let latestPointerY = 0;

  function bindMediaQueryChange(mediaQueryList, handler) {
    if (!mediaQueryList) return;

    if (typeof mediaQueryList.addEventListener === "function") {
      mediaQueryList.addEventListener("change", handler);
      return;
    }

    mediaQueryList.addListener?.(handler);
  }

  function canUseCursorGlow() {
    return Boolean(cursorGlow) && finePointerQuery.matches && !reducedMotionQuery.matches;
  }

  function syncParticlePointer(clientX, clientY) {
    if (typeof window.ParticlesRuntime?.setPointerTarget === "function") {
      window.ParticlesRuntime.setPointerTarget(clientX, clientY);
    }
  }

  function handleMouseMove(event) {
    if (reducedMotionQuery.matches) return;
    latestPointerX = event.clientX;
    latestPointerY = event.clientY;
    syncParticlePointer(latestPointerX, latestPointerY);
    if (!cursorGlow || !cursorTrackingEnabled || mouseAF) return;
    mouseAF = requestAnimationFrame(() => {
      if (cursorGlow && cursorTrackingEnabled) {
        cursorGlow.style.transform = `translate(${latestPointerX - 200}px, ${latestPointerY - 200}px)`;
      }
      mouseAF = null;
    });
  }

  function syncCursorGlowState() {
    const enabled = canUseCursorGlow();
    document.body?.classList.toggle("has-cursor-glow", enabled);

    if (enabled === cursorTrackingEnabled) return;
    cursorTrackingEnabled = enabled;

    if (!enabled && cursorGlow) {
      cursorGlow.style.transform = "";
    }
  }

  function initBlogCardReveal() {
    const blogCards = document.querySelectorAll(".blog-card");
    if (blogCards.length === 0) return () => {};

    const isCompact = typeof siteUtils.isCompactLayout === "function" && siteUtils.isCompactLayout();
    if (reducedMotionQuery.matches || isCompact || typeof IntersectionObserver !== "function") {
      blogCards.forEach((card) => card.classList.add("visible"));
      return () => {};
    }

    const revealTimeouts = new Set();

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;

          const card = entry.target;
          const index = Number(card.dataset.revealIndex || 0);
          const timeoutId = window.setTimeout(() => {
            revealTimeouts.delete(timeoutId);
            card.classList.add("visible");
          }, reducedMotionQuery.matches ? 0 : index * 80);
          revealTimeouts.add(timeoutId);
          observer.unobserve(card);
        });
      },
      { threshold: 0.1 },
    );

    blogCards.forEach((element, index) => {
      element.dataset.revealIndex = String(index);
      observer.observe(element);
    });

    return () => {
      observer.disconnect();
      revealTimeouts.forEach((timeoutId) => window.clearTimeout(timeoutId));
      revealTimeouts.clear();
    };
  }

  document.addEventListener("mousemove", handleMouseMove, { passive: true });
  bindMediaQueryChange(finePointerQuery, syncCursorGlowState);
  bindMediaQueryChange(reducedMotionQuery, syncCursorGlowState);
  syncCursorGlowState();

  const TOUCH_PRESS_SELECTOR = [
    ".card-bookmark-btn",
    ".hero-cta-group .btn",
    ".top-actions .action-btn",
    ".filter-btn",
    ".page-btn:not(:disabled)",
    ".post-back",
    ".fab-bookmark",
    ".theme-toggle",
    ".empty-state-action",
    ".hero-search .search-icon",
    ".blog-card",
  ].join(", ");
  const TOUCH_PRESS_MIN_MS = 95;
  const TOUCH_SCROLL_SLOP_PX = 10;
  let activeTouchTarget = null;
  let activeTouchId = null;
  let activeTouchX = 0;
  let activeTouchY = 0;
  let activeTouchStartedAt = 0;
  let activeTouchReleaseTimer = null;

  function clearTouchPress(immediate = false) {
    if (activeTouchReleaseTimer != null) {
      clearTimeout(activeTouchReleaseTimer);
      activeTouchReleaseTimer = null;
    }
    const target = activeTouchTarget;
    activeTouchTarget = null;
    activeTouchId = null;
    if (!target) return;
    if (immediate) {
      delete target.dataset.touchPressed;
      return;
    }
    const elapsed = Date.now() - activeTouchStartedAt;
    const remaining = Math.max(0, TOUCH_PRESS_MIN_MS - elapsed);
    if (remaining === 0) {
      delete target.dataset.touchPressed;
      return;
    }
    activeTouchReleaseTimer = setTimeout(() => {
      activeTouchReleaseTimer = null;
      delete target.dataset.touchPressed;
    }, remaining);
  }

  document.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || event.isPrimary === false || reducedMotionQuery.matches) return;
    const target = typeof event.target?.closest === "function"
      ? event.target.closest(TOUCH_PRESS_SELECTOR)
      : null;
    if (!target) return;
    clearTouchPress(true);
    activeTouchTarget = target;
    activeTouchId = event.pointerId;
    activeTouchX = event.clientX;
    activeTouchY = event.clientY;
    activeTouchStartedAt = Date.now();
    target.dataset.touchPressed = "true";
  }, { passive: true });

  document.addEventListener("pointermove", (event) => {
    if (!activeTouchTarget || event.pointerId !== activeTouchId) return;
    if (Math.hypot(event.clientX - activeTouchX, event.clientY - activeTouchY) > TOUCH_SCROLL_SLOP_PX) {
      clearTouchPress(true);
    }
  }, { passive: true });

  document.addEventListener("pointerup", (event) => {
    if (!activeTouchTarget || event.pointerId !== activeTouchId) return;
    clearTouchPress(false);
  }, { passive: true });

  document.addEventListener("pointercancel", (event) => {
    if (!activeTouchTarget || event.pointerId !== activeTouchId) return;
    clearTouchPress(true);
  }, { passive: true });

  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    if (event.target.closest(".post-content, .post-header")) return;
    if (event.target.closest("input, textarea, select, button, a, [contenteditable='true']")) return;

    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed) {
      selection.removeAllRanges();
    }
  });

  window.UIEffects = Object.freeze({
    initBlogCardReveal,
  });
})();
