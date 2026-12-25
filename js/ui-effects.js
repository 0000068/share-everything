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
  let heroTitleAF = null;
  let lastHeroTitleFrame = 0;
  let heroTitleDrift = 0;
  let heroTitlePointer = 90;
  let heroTitlePointerRatio = 0.5;
  let heroTitlePointerActive = false;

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

  function getInteractiveLightHeroTitle() {
    if (!cursorTrackingEnabled || document.hidden) return null;
    if (document.documentElement?.dataset?.theme !== "light") return null;
    if (document.body?.dataset?.page !== "index") return null;
    return document.querySelector(".hero-title");
  }

  function stopHeroTitleShift({ clearStyle = false } = {}) {
    if (heroTitleAF !== null) {
      cancelAnimationFrame(heroTitleAF);
      heroTitleAF = null;
    }
    lastHeroTitleFrame = 0;
    if (clearStyle) {
      document.querySelector(".hero-title")?.style?.removeProperty("--hero-title-shift");
    }
  }

  function tickHeroTitleShift(now) {
    heroTitleAF = null;
    const title = getInteractiveLightHeroTitle();
    if (!title) {
      lastHeroTitleFrame = 0;
      return;
    }

    const dt =
      lastHeroTitleFrame > 0
        ? Math.min(Math.max((now - lastHeroTitleFrame) / 16.667, 0.25), 3)
        : 1;
    lastHeroTitleFrame = now;

    // Decreasing background-position moves a 200% gradient rightward with the cursor.
    heroTitleDrift += (heroTitlePointerActive ? 0.03 : 0.12) * dt;
    if (heroTitleDrift >= 200000) {
      heroTitleDrift -= 200000;
    }
    const targetPointer = heroTitlePointerActive ? (1 - heroTitlePointerRatio) * 180 : heroTitlePointer;
    const easing = 1 - Math.pow(1 - 0.12, dt);
    heroTitlePointer += (targetPointer - heroTitlePointer) * easing;

    const shift = (((heroTitlePointer - heroTitleDrift) % 200) + 200) % 200;
    title.style.setProperty("--hero-title-shift", `${shift.toFixed(2)}%`);
    heroTitleAF = requestAnimationFrame(tickHeroTitleShift);
  }

  function syncHeroTitleShift() {
    const title = getInteractiveLightHeroTitle();
    if (!title) {
      stopHeroTitleShift({ clearStyle: document.documentElement?.dataset?.theme !== "light" || !cursorTrackingEnabled });
      return;
    }
    if (heroTitleAF === null) {
      lastHeroTitleFrame = 0;
      heroTitleAF = requestAnimationFrame(tickHeroTitleShift);
    }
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
    if (cursorTrackingEnabled) {
      const viewportWidth = Math.max(window.innerWidth || 1, 1);
      heroTitlePointerRatio = Math.max(0, Math.min(1, latestPointerX / viewportWidth));
      heroTitlePointerActive = true;
      syncHeroTitleShift();
    }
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

    if (enabled !== cursorTrackingEnabled) {
      cursorTrackingEnabled = enabled;
      if (!enabled && cursorGlow) {
        cursorGlow.style.transform = "";
      }
      if (!enabled) {
        heroTitlePointerActive = false;
      }
    }
    syncHeroTitleShift();
  }

  function initBlogCardReveal() {
    const blogCards = document.querySelectorAll(".blog-card");
    if (blogCards.length === 0) return () => {};

    if (reducedMotionQuery.matches || typeof IntersectionObserver !== "function") {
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
  document.documentElement?.addEventListener("mouseleave", () => {
    heroTitlePointerActive = false;
  });
  document.addEventListener("visibilitychange", syncHeroTitleShift);
  if (typeof MutationObserver === "function") {
    const stateObserver = new MutationObserver(syncHeroTitleShift);
    if (document.documentElement) {
      stateObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
    if (document.body) {
      stateObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ["data-page"],
      });
    }
  }
  bindMediaQueryChange(finePointerQuery, syncCursorGlowState);
  bindMediaQueryChange(reducedMotionQuery, syncCursorGlowState);
  syncCursorGlowState();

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
