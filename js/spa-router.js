(() => {
  const siteUtils = window.SiteUtils || {};
  const updateSeoMeta =
    typeof window.updateSeoMeta === "function"
      ? window.updateSeoMeta
      : () => {};
  const PageProgress = window.PageProgress || Object.freeze({
    start() {},
    finish() {},
  });
  const PageRuntime = window.PageRuntime || Object.freeze({
    getPageIdFromUrl: () => null,
    initializePage: () => null,
    cleanupCurrentPage: () => {},
    register: () => {},
  });
  const focusSpaContent = typeof window.focusSpaContent === "function"
    ? window.focusSpaContent
    : () => null;
  function findSpaContent(doc) {
    return doc.querySelector?.("[data-spa-content]") || doc.getElementById("spa-content");
  }

  const DEFAULT_OG_IMAGE_URL = new URL(
    (window.NotionContentShared?.DEFAULT_SHARE_IMAGE_PATH || "/og-image.jpg?v=20261226-v829-2286e3ce45c7"),
    window.location.origin,
  ).href;
  const DEFAULT_OG_IMAGE_ALT =
    typeof siteUtils.getSiteName === "function" ? siteUtils.getSiteName() : "Site";
  const connectionInfo = navigator.connection || null;
  const getPostIdFromUrl =
    typeof siteUtils.getPostIdFromUrl === "function"
      ? siteUtils.getPostIdFromUrl
      : () => null;
  const buildPostUrl =
    typeof siteUtils.buildPostUrl === "function"
      ? siteUtils.buildPostUrl
      : (postId) => new URL(`/posts/${encodeURIComponent(postId)}`, window.location.origin).href;
  const rememberBlogReturnUrl =
    typeof siteUtils.rememberBlogReturnUrl === "function"
      ? siteUtils.rememberBlogReturnUrl
      : () => null;
  const ROUTE_EXIT_TRANSITION = "opacity 0.15s ease, transform 0.15s ease";
  const ROUTE_ENTER_TRANSITION = "opacity 0.25s ease, transform 0.25s var(--transition-smooth)";
  const ROUTE_EXIT_TRANSFORM = "translateY(-8px)";
  const ROUTE_ENTER_START_TRANSFORM = "translateY(12px)";
  const ROUTE_ENTER_END_TRANSFORM = "translateY(0)";
  const ROUTE_TRANSITION_RESET_MS = 300;
  const ROUTE_EXIT_CUE_MS = 150;
  const ROUTE_NETWORK_TIMEOUT_MS = 35000;
  const ROUTE_PREPARE_TIMEOUT_MS = 10000;

  let navigationToken = 0;
  let activeNavigationController = null;
  const loadedStylesheets = new Set();
  const pendingStylesheets = new Map();
  const loadedModulePreloads = new Set();
  const hardNavigationTargets = new Set();
  const MAX_PAGE_CACHE_ENTRIES = 6;
  const MAX_PAGE_CACHE_BYTES = 2 * 1024 * 1024;
  const MAX_PER_ENTRY_CACHE_BYTES = 1 * 1024 * 1024;
  const MAX_PENDING_PAGE_FETCHES = 4;
  const PAGE_CACHE_TTL_MS = 1000 * 60 * 5;
  const pageCache = new Map();
  let pageCacheTotalBytes = 0;
  const prefetched = new Map();
  const pendingPageFetches = new Map();
  let activePageUrl = normalizeSiteUrl(window.location.href).href;
  function currentHistoryIndex() {
    const nativeIndex = window.navigation?.currentEntry?.index;
    return Number.isSafeInteger(nativeIndex) && nativeIndex >= 0 ? nativeIndex : history.state?.spaIndex;
  }
  let activeHistoryIndex = currentHistoryIndex() ?? 0;
  let pendingRestore = null;
  let historyRevision = 0;
  let activeMobileTrigger = null;
  let pendingDockRestore = null;

  function clearMobileNavigatingState({ restoreDock = false } = {}) {
    if (activeMobileTrigger) {
      delete activeMobileTrigger.dataset?.mobileNavigating;
      activeMobileTrigger = null;
    }
    if (pendingDockRestore) {
      if (restoreDock && pendingDockRestore.dock?.isConnected) {
        pendingDockRestore.dock.dataset.activeNav = pendingDockRestore.previousNav;
      }
      pendingDockRestore = null;
    }
  }

  function markMobileNavigatingTrigger(trigger) {
    clearMobileNavigatingState({ restoreDock: true });
    if (!trigger || !isMobileNavigation()) return;
    const visualTarget = typeof trigger.closest === "function"
      ? (trigger.closest(".blog-card") || trigger)
      : trigger;
    if (visualTarget?.dataset) {
      visualTarget.dataset.mobileNavigating = "true";
      activeMobileTrigger = visualTarget;
    }
    if (trigger.dataset?.nav === "home") {
      const dock = typeof trigger.closest === "function" ? trigger.closest("#topActions") : null;
      if (dock?.dataset) {
        pendingDockRestore = { dock, previousNav: dock.dataset.activeNav || "overview" };
        dock.dataset.activeNav = "home";
      }
    }
  }

  // Unlike the compact layout, this excludes narrow desktop windows. Include
  // touch phones that use the compact layout in landscape, too.
  function isMobileNavigation() {
    return siteUtils.isMobileDeviceViewport?.()
      || (siteUtils.isCompactLayout?.() && window.matchMedia?.("(pointer: coarse)")?.matches);
  }

  const MAX_MOBILE_POSITIONS = 16;
  const mobilePositions = new Map();
  const samePageHandlers = new Map();
  let listingBackRequested = false;
  let ownsScrollRestoration = false;

  function setSamePageHandler(pageId, handler) {
    if (!pageId) return;
    if (typeof handler === "function") samePageHandlers.set(pageId, handler);
    else samePageHandlers.delete(pageId);
  }

  function isNonBookmarkFragmentOnlyChange(previousUrl, nextUrl) {
    const previous = resolveUrl(previousUrl);
    const next = resolveUrl(nextUrl);
    return (
      previous.origin === next.origin
      && previous.pathname === next.pathname
      && previous.search === next.search
      && previous.hash !== next.hash
      && !siteUtils.isBookmarkListingHash?.(previous.hash)
      && !siteUtils.isBookmarkListingHash?.(next.hash)
    );
  }

  function getSamePageHandler(previousUrl, nextUrl) {
    const previous = resolveUrl(previousUrl);
    const next = resolveUrl(nextUrl);
    if (previous.href === next.href) return null;
    if (previous.origin !== next.origin || previous.pathname !== next.pathname) return null;
    if (isNonBookmarkFragmentOnlyChange(previous.href, next.href)) return null;
    const pageId = PageRuntime.getPageIdFromUrl(previous.href);
    if (!pageId || pageId !== PageRuntime.getPageIdFromUrl(next.href)) return null;
    return samePageHandlers.get(pageId) || null;
  }

  function useNativeScrollRestoration() {
    if (ownsScrollRestoration && history.scrollRestoration === "manual") history.scrollRestoration = "auto";
  }

  // Keep only coordinates for this document, not page contents or persistent
  // reading history. On popstate the URL has changed but the old DOM is live.
  function saveMobilePosition() {
    if (!Number.isSafeInteger(activeHistoryIndex) || !isMobileNavigation()) return;
    mobilePositions.delete(activeHistoryIndex);
    mobilePositions.set(activeHistoryIndex, {
      href: activePageUrl,
      top: Math.max(0, window.scrollY || 0),
      filterLeft: document.getElementById("blogFilters")?.scrollLeft || 0,
    });
    if (mobilePositions.size > MAX_MOBILE_POSITIONS) {
      mobilePositions.delete(mobilePositions.keys().next().value);
    }
  }

  function getMobileRestoration() {
    const index = currentHistoryIndex();
    const position = mobilePositions.get(index);
    if (!position || !isMobileNavigation()) return null;
    const url = resolveUrl(window.location.href);
    if (position.href !== url.href) return null;
    // Only the listing's bookmark hash is application state, not an anchor.
    if (url.hash && !(url.pathname === "/blog.html" && siteUtils.isBookmarkListingHash?.(url.hash))) return null;
    const token = navigationToken;
    return {
      applied: false,
      waitingFrom: null,
      apply() {
        if (this.applied || token !== navigationToken || index !== currentHistoryIndex()
          || position.href !== resolveUrl(window.location.href).href || !isMobileNavigation()
          || (this.waitingFrom != null && window.scrollY !== this.waitingFrom)) return;
        this.applied = true;
        document.getElementById("blogFilters")?.scrollTo?.({ left: position.filterLeft, behavior: "instant" });
        window.scrollTo({ top: position.top, behavior: "instant" });
      },
    };
  }

  function returnToListing(trigger = null) {
    if (!isMobileNavigation() || PageRuntime.getPageIdFromUrl(activePageUrl) !== "post"
      || typeof history.go !== "function") return false;
    // Only traverse a known in-document path. Direct visits, reloads and unknown
    // predecessors still use the original, same-origin listing URL fallback.
    let index = activeHistoryIndex - 1;
    const article = getRouteKey(activePageUrl);
    while (mobilePositions.has(index) && getRouteKey(mobilePositions.get(index).href) === article) index--;
    const listing = mobilePositions.get(index);
    if (!listing || PageRuntime.getPageIdFromUrl(listing.href) !== "blog") return false;
    if (listingBackRequested || (activeNavigationController && currentHistoryIndex() === index)) return true;
    if (pendingRestore || currentHistoryIndex() !== activeHistoryIndex) return false;
    const entries = window.navigation?.entries?.();
    if (entries && (!entries[index]?.sameDocument || entries[index].url !== listing.href)) return false;
    cancelPendingNavigation();
    if (trigger) markMobileNavigatingTrigger(trigger);
    listingBackRequested = true;
    try {
      history.go(index - activeHistoryIndex);
      return true;
    } catch {
      listingBackRequested = false;
      clearMobileNavigatingState({ restoreDock: true });
      return false;
    }
  }

  function writeHistory(url, push = false) {
    const currentIndex = currentHistoryIndex() ?? activeHistoryIndex;
    if (push) {
      pendingRestore = null;
      historyRevision++;
      if (currentIndex === activeHistoryIndex) saveMobilePosition();
      for (const key of mobilePositions.keys()) {
        if (key > currentIndex) mobilePositions.delete(key);
      }
      // Native auto restoration can scroll the outgoing article to the list's
      // offset while the list request is still pending. Own only mobile SPA entries.
      if (!isMobileNavigation() || (PageRuntime.getPageIdFromUrl(activePageUrl) === "post"
        && isHashOnlyHistoryChange(activePageUrl, url))) {
        useNativeScrollRestoration();
      } else if (history.scrollRestoration === "auto") {
        history.scrollRestoration = "manual";
        ownsScrollRestoration = true;
      }
    }
    const index = push ? currentIndex + 1 : currentIndex;
    history[push ? "pushState" : "replaceState"]({ ...history.state, spaIndex: index }, "", url);
    activeHistoryIndex = index;
  }

  function estimateHtmlByteSize(html) {
    return typeof html === "string" ? html.length * 2 : 0;
  }

  function dropCacheEntry(cacheKey) {
    const entry = pageCache.get(cacheKey);
    if (!entry) return;
    pageCache.delete(cacheKey);
    prefetched.delete(cacheKey);
    pageCacheTotalBytes -= entry.byteSize || 0;
    if (pageCacheTotalBytes < 0) pageCacheTotalBytes = 0;
  }

  function evictOldestCacheEntry() {
    const oldestCacheKey = pageCache.keys().next().value;
    if (!oldestCacheKey) return false;
    dropCacheEntry(oldestCacheKey);
    return true;
  }

  function canWarmResources() {
    return !(connectionInfo?.saveData || /(^|-)2g$/.test(connectionInfo?.effectiveType || ""));
  }

  function normalizeSiteUrl(url) {
    const resolved = new URL(url, window.location.href);
    if (resolved.origin === window.location.origin && resolved.pathname === "/index.html") {
      resolved.pathname = "/";
    }
    return resolved;
  }

  function isSameOriginUrl(url) {
    try {
      const resolved = normalizeSiteUrl(url);
      return (resolved.protocol === "http:" || resolved.protocol === "https:")
        && resolved.origin === window.location.origin;
    } catch (error) {
      return false;
    }
  }

  function resolveUrl(url) {
    return normalizeSiteUrl(url);
  }

  function getRouteKey(url) {
    const resolved = resolveUrl(url);
    const postId = getPostIdFromUrl(resolved.href);
    if (postId) {
      return buildPostUrl(postId);
    }
    resolved.hash = "";
    return resolved.href;
  }

  function getPageCacheKey(url) {
    const resolved = resolveUrl(getRouteKey(url));
    const pageId = PageRuntime.getPageIdFromUrl(resolved.href);
    if (pageId && pageId !== "post") {
      resolved.search = "";
    }

    return resolved.href;
  }

  const getRouteRequestUrl = getPageCacheKey;

  function isRouteHtmlCacheable(url) {
    return PageRuntime.getPageIdFromUrl(url) !== "post";
  }

  function buildPostTemplateFallbackUrl(url) {
    const resolved = resolveUrl(url);
    const postId = getPostIdFromUrl(resolved.href);
    if (!postId) return null;

    const templateUrl = new URL("/api/post", resolved.origin);
    templateUrl.searchParams.set("id", postId);
    return templateUrl.href;
  }

  function shouldUsePostTemplateFallbackFirst(url) {
    const resolved = resolveUrl(url);
    if (!buildPostTemplateFallbackUrl(resolved.href)) return false;

    return ["localhost", "127.0.0.1", "::1"].includes(resolved.hostname);
  }

  async function requestPageHtml(url, { signal, cacheMode = "no-store", allowNotFoundDocument = false } = {}) {
    const response = await fetch(url, {
      cache: cacheMode,
      signal,
    });
    if (!response.ok) {
      if (allowNotFoundDocument && response.status === 404) {
        const html = await response.text();
        if ((html.includes("data-spa-content") || html.includes('id="spa-content"')) && (html.includes('data-post-slot="postEmpty"') || html.includes('id="postEmpty"'))) {
          return html;
        }
      }
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      error.url = url;
      throw error;
    }

    return response.text();
  }

  async function requestRouteHtml(routeKey, { signal, cacheMode = "no-store" } = {}) {
    const fallbackUrl = buildPostTemplateFallbackUrl(routeKey);
    const allowNotFoundDocument = Boolean(fallbackUrl) || PageRuntime.getPageIdFromUrl(routeKey) === "post";
    if (fallbackUrl && shouldUsePostTemplateFallbackFirst(routeKey)) {
      return requestPageHtml(fallbackUrl, { signal, cacheMode, allowNotFoundDocument });
    }

    try {
      return await requestPageHtml(routeKey, { signal, cacheMode, allowNotFoundDocument });
    } catch (error) {
      const transportFailed = error?.name === "TypeError";
      if (signal?.aborted || !fallbackUrl || (error?.status !== 404 && !transportFailed)) throw error;

      return requestPageHtml(fallbackUrl, {
        signal,
        cacheMode,
        allowNotFoundDocument,
      });
    }
  }

  function rememberPageHtml(cacheKey, html) {
    const byteSize = estimateHtmlByteSize(html);
    if (byteSize > MAX_PER_ENTRY_CACHE_BYTES) {
      dropCacheEntry(cacheKey);
      return;
    }

    dropCacheEntry(cacheKey);
    pageCache.set(cacheKey, {
      html,
      cachedAt: Date.now(),
      byteSize,
    });
    pageCacheTotalBytes += byteSize;

    while (
      pageCache.size > MAX_PAGE_CACHE_ENTRIES
      || pageCacheTotalBytes > MAX_PAGE_CACHE_BYTES
    ) {
      if (!evictOldestCacheEntry()) break;
    }
  }

  function readPageHtmlFromCache(cacheKey) {
    const entry = pageCache.get(cacheKey);
    if (!entry) return null;

    if (
      typeof entry.html !== "string" ||
      !Number.isFinite(entry.cachedAt) ||
      Date.now() - entry.cachedAt >= PAGE_CACHE_TTL_MS
    ) {
      dropCacheEntry(cacheKey);
      return null;
    }

    pageCache.delete(cacheKey);
    pageCache.set(cacheKey, entry);
    return entry.html;
  }

  function rememberPrefetchedPage(cacheKey) {
    if (prefetched.has(cacheKey)) {
      prefetched.delete(cacheKey);
    }
    prefetched.set(cacheKey, Date.now());

    while (prefetched.size > MAX_PAGE_CACHE_ENTRIES) {
      const oldestPrefetchedKey = prefetched.keys().next().value;
      if (!oldestPrefetchedKey) break;
      prefetched.delete(oldestPrefetchedKey);
    }
  }

  function hasFreshPrefetch(cacheKey) {
    const prefetchedAt = prefetched.get(cacheKey);
    if (!Number.isFinite(prefetchedAt)) {
      prefetched.delete(cacheKey);
      return false;
    }

    if (Date.now() - prefetchedAt >= PAGE_CACHE_TTL_MS) {
      prefetched.delete(cacheKey);
      return false;
    }

    return true;
  }

  function ensureStylesheet(href) {
    const resolvedHref = resolveUrl(href).href;
    if (loadedStylesheets.has(resolvedHref)) {
      return Promise.resolve();
    }

    const pendingStylesheet = pendingStylesheets.get(resolvedHref);
    if (pendingStylesheet) {
      return pendingStylesheet;
    }

    const existingLink = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).find(
      (link) => link.href === resolvedHref,
    );
    if (existingLink) {
      loadedStylesheets.add(resolvedHref);
      return Promise.resolve();
    }

    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = resolvedHref;
    const stylesheetPromise = new Promise((resolve, reject) => {
      link.onload = () => {
        pendingStylesheets.delete(resolvedHref);
        loadedStylesheets.add(resolvedHref);
        resolve();
      };
      link.onerror = () => {
        pendingStylesheets.delete(resolvedHref);
        loadedStylesheets.delete(resolvedHref);
        link.remove();
        reject(new Error(`Failed to load stylesheet: ${resolvedHref}`));
      };
    });
    pendingStylesheets.set(resolvedHref, stylesheetPromise);
    try {
      document.head.appendChild(link);
    } catch (error) {
      pendingStylesheets.delete(resolvedHref);
      return Promise.reject(error);
    }
    return stylesheetPromise;
  }

  function readDocumentAssetVersion(doc) {
    const runtimeScript = doc?.querySelector?.('script[data-spa-runtime][src]');
    const runtimeSrc = runtimeScript?.getAttribute?.("src");
    if (!runtimeSrc) return "";

    try {
      return new URL(runtimeSrc, window.location.href).searchParams.get("v") || "";
    } catch (error) {
      return "";
    }
  }

  function hasDocumentAssetVersionMismatch(doc) {
    const currentVersion = typeof window.AppAssetVersion === "string"
      ? window.AppAssetVersion.trim()
      : "";
    const documentVersion = readDocumentAssetVersion(doc);
    return !currentVersion || !documentVersion || currentVersion !== documentVersion;
  }

  function ensureModulePreload(sourceLink) {
    const rawHref = sourceLink?.getAttribute?.("href");
    if (!rawHref) return false;

    let resolvedHref;
    try {
      resolvedHref = resolveUrl(rawHref).href;
    } catch (error) {
      return false;
    }
    const parsedHref = new URL(resolvedHref);
    if ((parsedHref.protocol !== "http:" && parsedHref.protocol !== "https:") || parsedHref.origin !== window.location.origin) {
      return false;
    }

    const existingLink = Array.from(
      document.querySelectorAll('link[rel="modulepreload"][href]'),
    ).find((link) => link.href === resolvedHref);
    if (loadedModulePreloads.has(resolvedHref) || existingLink) {
      loadedModulePreloads.add(resolvedHref);
      return false;
    }

    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.href = resolvedHref;
    ["crossorigin", "fetchpriority", "integrity", "referrerpolicy"].forEach((attribute) => {
      const value = sourceLink.getAttribute?.(attribute);
      if (value != null) link.setAttribute(attribute, value);
    });
    loadedModulePreloads.add(resolvedHref);
    document.head.appendChild(link);
    return true;
  }

  function preloadDocumentModules(doc) {
    Array.from(doc?.querySelectorAll?.('link[rel="modulepreload"][href]') || [])
      .forEach(ensureModulePreload);
  }

  function syncCurrentUrl(url = window.location.href) {
    activePageUrl = resolveUrl(url).href;
    return activePageUrl;
  }

  // During a traversal the old page is still mounted, but the browser already
  // points at the destination. Only the displayed entry can accept local edits.
  function getActiveHistoryEntry() {
    const index = currentHistoryIndex() ?? activeHistoryIndex;
    if (index !== activeHistoryIndex || activePageUrl !== resolveUrl(window.location.href).href) return null;
    return `${index}:${activePageUrl}`;
  }

  function isHashOnlyHistoryChange(previousUrl, nextUrl) {
    const previous = resolveUrl(previousUrl);
    const next = resolveUrl(nextUrl);
    return (
      previous.origin === next.origin
      && previous.pathname === next.pathname
      && previous.hash !== next.hash
      // The bookmark fragment replaces (rather than supplements) listing queries.
      && (previous.search === next.search || (previous.pathname === "/blog.html"
        && (siteUtils.isBookmarkListingHash?.(previous.hash) || siteUtils.isBookmarkListingHash?.(next.hash))))
    );
  }

  function hardNavigateOnce(url, { replace = false } = {}) {
    const targetHref = resolveUrl(url).href;
    if (hardNavigationTargets.has(targetHref)) return false;

    hardNavigationTargets.add(targetHref);
    try {
      if (targetHref === window.location.href && targetHref.includes("#") && typeof window.location.reload === "function") {
        window.location.reload();
      } else if (replace && typeof window.location.replace === "function") {
        window.location.replace(targetHref);
      } else if (typeof window.location.assign === "function") {
        window.location.assign(targetHref);
      } else {
        window.location.href = targetHref;
      }
    } catch (error) {
      hardNavigationTargets.delete(targetHref);
      throw error;
    }
    return true;
  }

  function showHardNavigationRetry(targetUrl, { replace = false } = {}) {
    const targetHref = resolveUrl(targetUrl).href;
    window.NavigationFeedback?.show?.({
      message: "页面资源已更新，正在打开最新版本。若未跳转，请重试。",
      actionLabel: "打开页面",
      onAction: () => {
        hardNavigationTargets.delete(targetHref);
        hardNavigateOnce(targetHref, { replace });
      },
    });
  }

  async function fetchPageHtml(url, { signal, cacheMode = "no-store" } = {}) {
    if (signal?.aborted) {
      throw signal.reason || createNavigationAbortError();
    }

    const routeKey = getRouteKey(url);
    const requestUrl = getRouteRequestUrl(routeKey);
    const cacheKey = getPageCacheKey(routeKey);
    const canCacheHtml = isRouteHtmlCacheable(routeKey);
    if (!canCacheHtml) {
      dropCacheEntry(cacheKey);
    }

    const cachedHtml = canCacheHtml ? readPageHtmlFromCache(cacheKey) : null;
    if (cachedHtml) {
      return cachedHtml;
    }

    if (canCacheHtml) {
      const pendingEntry = pendingPageFetches.get(cacheKey);
      if (pendingEntry && !pendingEntry.controller.signal.aborted) {
        return consumePendingPageFetch(pendingEntry, signal);
      }
    }

    if (canCacheHtml) {
      const pendingEntry = createPendingPageFetch(requestUrl, cacheKey, cacheMode);
      return consumePendingPageFetch(pendingEntry, signal);
    }

    return requestRouteHtml(requestUrl, {
      signal,
      cacheMode,
    });
  }

  function warmPage(url) {
    if (!canWarmResources() || !isSameOriginUrl(url)) return false;
    const routeKey = getRouteKey(url);
    const pageId = PageRuntime.getPageIdFromUrl(routeKey);
    if (!pageId || !isRouteHtmlCacheable(routeKey)) return false;

    const cacheKey = getPageCacheKey(routeKey);
    if (cacheKey === getPageCacheKey(activePageUrl)) return false;
    if (hasFreshPrefetch(cacheKey) || readPageHtmlFromCache(cacheKey)) return false;
    if (pendingPageFetches.size >= MAX_PENDING_PAGE_FETCHES) return false;

    rememberPrefetchedPage(cacheKey);
    fetchPageHtml(routeKey, { cacheMode: "default" }).catch(() => {
      prefetched.delete(cacheKey);
    });
    return true;
  }

  function waitForRouteExitCue() {
    return new Promise((resolve) => setTimeout(resolve, ROUTE_EXIT_CUE_MS));
  }

  function createNavigationTimeout(message) {
    const error = new Error(message);
    error.name = "NavigationTimeoutError";
    return error;
  }

  function createNavigationAbortError() {
    const error = new Error("SPA navigation request was aborted");
    error.name = "AbortError";
    return error;
  }

  function waitForTaskWithSignal(task, signal) {
    if (!signal) return Promise.resolve(task);
    if (signal.aborted) {
      Promise.resolve(task).catch(() => {});
      return Promise.reject(signal.reason || createNavigationAbortError());
    }

    return new Promise((resolve, reject) => {
      let didSettle = false;
      const settle = (handler, value) => {
        if (didSettle) return;
        didSettle = true;
        signal.removeEventListener?.("abort", handleAbort);
        handler(value);
      };
      const handleAbort = () => settle(
        reject,
        signal.reason || createNavigationAbortError(),
      );

      signal.addEventListener?.("abort", handleAbort, { once: true });
      Promise.resolve(task).then(
        (value) => settle(resolve, value),
        (error) => settle(reject, error),
      );
    });
  }

  function consumePendingPageFetch(entry, signal) {
    if (signal?.aborted) {
      if (entry.consumers === 0 && !entry.didSettle) {
        entry.controller.abort(signal.reason || createNavigationAbortError());
      }
      entry.promise.catch(() => {});
      return Promise.reject(signal.reason || createNavigationAbortError());
    }

    entry.consumers += 1;
    return new Promise((resolve, reject) => {
      let didSettle = false;
      const settle = (handler, value, wasAborted = false) => {
        if (didSettle) return;
        didSettle = true;
        signal?.removeEventListener?.("abort", handleAbort);
        entry.consumers = Math.max(0, entry.consumers - 1);
        if (wasAborted && entry.consumers === 0 && !entry.didSettle) {
          entry.controller.abort(signal?.reason || createNavigationAbortError());
        }
        handler(value);
      };
      const handleAbort = () => settle(
        reject,
        signal?.reason || createNavigationAbortError(),
        true,
      );

      signal?.addEventListener?.("abort", handleAbort, { once: true });
      entry.promise.then(
        (value) => settle(resolve, value),
        (error) => settle(reject, error),
      );
    });
  }

  function createPendingPageFetch(routeKey, cacheKey, cacheMode) {
    const controller = new AbortController();
    const entry = {
      controller,
      consumers: 0,
      didSettle: false,
      promise: null,
    };
    const timeoutId = window.setTimeout(() => {
      controller.abort(createNavigationTimeout("SPA page fetch timed out"));
    }, ROUTE_NETWORK_TIMEOUT_MS);
    const request = requestRouteHtml(routeKey, {
      signal: controller.signal,
      cacheMode,
    });

    entry.promise = waitForTaskWithSignal(request, controller.signal)
      .then((html) => {
        rememberPageHtml(cacheKey, html);
        return html;
      })
      .finally(() => {
        entry.didSettle = true;
        window.clearTimeout(timeoutId);
        if (pendingPageFetches.get(cacheKey) === entry) {
          pendingPageFetches.delete(cacheKey);
        }
      });
    pendingPageFetches.set(cacheKey, entry);
    return entry;
  }

  function withDeadline(task, timeoutMs, onTimeout, message) {
    let timeoutId = null;
    const timeout = new Promise((resolve, reject) => {
      timeoutId = window.setTimeout(() => {
        onTimeout?.();
        reject(createNavigationTimeout(message));
      }, timeoutMs);
    });

    return Promise.race([Promise.resolve(task), timeout]).finally(() => {
      window.clearTimeout(timeoutId);
    });
  }

  function clearRouteTransition(content) {
    content.style.transition = "";
    content.style.opacity = "";
    content.style.transform = "";
    content.style.pointerEvents = "";
  }

  function restoreCurrentPage(content, currentToken) {
    if (currentToken !== navigationToken) return;
    if (isMobileNavigation()) return clearRouteTransition(content);
    content.style.transition = ROUTE_ENTER_TRANSITION;
    content.style.opacity = "1";
    if (content.style.transform) {
      content.style.transform = ROUTE_ENTER_END_TRANSFORM;
    }
    content.style.pointerEvents = "";

    window.setTimeout(() => {
      if (currentToken !== navigationToken) return;
      clearRouteTransition(content);
    }, ROUTE_TRANSITION_RESET_MS);
  }

  function cancelPendingNavigation() {
    clearMobileNavigatingState({ restoreDock: true });
    if (!activeNavigationController) return;
    navigationToken++;
    activeNavigationController.abort();
    activeNavigationController = null;
    const content = findSpaContent(document);
    if (content) restoreCurrentPage(content, navigationToken);
    PageProgress.finish();
  }

  async function navigate(url, pushState = true, trigger = null) {
    if (!isSameOriginUrl(url)) {
      return;
    }

    pendingRestore = null;
    const content = findSpaContent(document);
    if (!content) {
      window.location.href = url;
      return;
    }

    const targetUrl = resolveUrl(url);
    const currentRouteKey = getRouteKey(activePageUrl);
    const targetRouteKey = getRouteKey(targetUrl.href);
    const fragmentChange = isHashOnlyHistoryChange(activePageUrl, targetUrl.href);
    const samePageHandler = pushState ? getSamePageHandler(activePageUrl, targetUrl.href) : null;
    if (pushState && samePageHandler) {
      cancelPendingNavigation();
      window.NavigationFeedback?.clear?.();
      writeHistory(targetUrl.href, true);
      syncCurrentUrl(targetUrl.href);
      if (samePageHandler({ url: targetUrl.href, pushState: true, restoration: null })) {
        return;
      }
    }
    if (pushState && (targetRouteKey === currentRouteKey || fragmentChange)) {
      const oldURL = activePageUrl;
      cancelPendingNavigation();
      if (fragmentChange || resolveUrl(window.location.href).href !== oldURL) {
        writeHistory(targetUrl.href, true);
        syncCurrentUrl(targetUrl.href);
      }
      if (fragmentChange) {
        // Unlike native fragment traversal, pushState does not fire hashchange.
        window.dispatchEvent?.(new window.HashChangeEvent("hashchange", { oldURL, newURL: targetUrl.href }));
        window.scrollToPageFragment?.();
      }
      return;
    }

    window.NavigationFeedback?.clear?.();
    PageProgress.start();

    const currentPageId = PageRuntime.getPageIdFromUrl(activePageUrl);
    const targetPageId = PageRuntime.getPageIdFromUrl(targetRouteKey);
    const currentToken = ++navigationToken;
    const previousPageUrl = activePageUrl;
    const previousIndex = activeHistoryIndex;
    const previousRevision = historyRevision;
    const targetIndex = currentHistoryIndex();
    const previousPageMarkup = content.innerHTML;
    const hadPendingFocus = Object.prototype.hasOwnProperty.call(content.dataset, "pendingFocus");
    const previousPendingFocus = content.dataset.pendingFocus;
    let pageSwapPendingCommit = false;
    let didPushHistoryEntry = false;

    function rollbackPageSwap() {
      if (!pageSwapPendingCommit || currentToken !== navigationToken) return;

      PageRuntime.cleanupCurrentPage();
      content.innerHTML = previousPageMarkup;
      if (hadPendingFocus) {
        content.dataset.pendingFocus = previousPendingFocus;
      } else {
        delete content.dataset.pendingFocus;
      }
      if (pushState && window.location.href !== previousPageUrl) {
        writeHistory(previousPageUrl);
      }
      activePageUrl = previousPageUrl;
      if (!pushState) activeHistoryIndex = previousIndex;
      pageSwapPendingCommit = false;

      try {
        PageRuntime.initializePage(currentPageId);
      } catch (rollbackError) {
        console.error("Failed to restore the previous page runtime:", rollbackError);
      }
    }

    if (currentPageId === "blog" && targetPageId === "post") {
      rememberBlogReturnUrl(window.location.href);
    }

    activeNavigationController?.abort();
    const navigationController = new AbortController();
    activeNavigationController = navigationController;
    if (pushState && trigger) {
      markMobileNavigatingTrigger(trigger);
    }

    // Keep the old page painted while mobile networks load the next route.
    // Only the desktop exit needs a delay and a whole-page transform.
    const compact = siteUtils.isCompactLayout?.() ?? window.matchMedia?.("(max-width: 768px)")?.matches;
    const mobile = isMobileNavigation();
    const resumeListing = mobile && targetPageId === "blog" && (!pushState || currentPageId === "post");
    const animateRoute = !compact
      && !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (animateRoute) {
      content.style.pointerEvents = "none";
      content.style.transition = ROUTE_EXIT_TRANSITION;
      content.style.opacity = "0";
      content.style.transform = ROUTE_EXIT_TRANSFORM;
    } else {
      clearRouteTransition(content);
    }
    const exitCuePromise = animateRoute ? waitForRouteExitCue() : null;
    let navigationStage = "network";
    try {
      const html = await withDeadline(
        fetchPageHtml(targetRouteKey, {
          signal: navigationController.signal,
        }),
        ROUTE_NETWORK_TIMEOUT_MS,
        () => navigationController.abort(),
        "SPA navigation network request timed out",
      );
      if (currentToken !== navigationToken) return;
      navigationStage = "prepare";

      const preparedPage = await withDeadline(
        (async () => {
          await exitCuePromise;
          if (currentToken !== navigationToken) return null;

          const doc = new DOMParser().parseFromString(html, "text/html");
          const newContent = findSpaContent(doc);
          if (!newContent) {
            throw new Error("SPA response did not contain #spa-content");
          }

          if (hasDocumentAssetVersionMismatch(doc)) {
            restoreCurrentPage(content, currentToken);
            showHardNavigationRetry(targetUrl.href);
            hardNavigateOnce(targetUrl.href);
            return null;
          }

          preloadDocumentModules(doc);

          const extStylesheets = Array.from(
            doc.querySelectorAll('link[rel="stylesheet"][href]'),
          ).filter((link) => {
            const styleHref = link.getAttribute("href");
            if (!styleHref) return false;
            try {
              return new URL(styleHref, window.location.href).pathname !== "/css/style.css";
            } catch (error) {
              return false;
            }
          });
          await Promise.all(
            extStylesheets.map((link) => ensureStylesheet(link.getAttribute("href"))),
          );
          if (currentToken !== navigationToken) return null;

          const pageLoader = window.PageLoaders?.[targetPageId];
          const page = typeof pageLoader === "function"
            ? await pageLoader({
              url: targetUrl.href,
              signal: navigationController.signal,
            })
            : null;

          return { doc, newContent, listing: page?.listing };
        })(),
        ROUTE_PREPARE_TIMEOUT_MS,
        () => navigationController.abort(),
        "SPA navigation page preparation timed out",
      );
      if (!preparedPage || currentToken !== navigationToken) return;
      const { doc, newContent, listing } = preparedPage;
      // A cold return should not paint an empty grid. The bootstrap already has
      // its own network deadline; do not charge it to module/style preparation.
      let listingError;
      if (resumeListing && listing) {
        try {
          await waitForTaskWithSignal(listing, navigationController.signal);
        } catch (error) {
          // Let the listing handle out-of-range pages and retries without refetching.
          listingError = error;
        }
        if (currentToken !== navigationToken) return;
      }

      const nextTitle = doc.title || DEFAULT_OG_IMAGE_ALT;
      const nextDescription = doc.querySelector('meta[name="description"]')?.content || "";
      const nextOgTitle = doc.querySelector('meta[property="og:title"]')?.content || nextTitle;
      const nextOgDescription =
        doc.querySelector('meta[property="og:description"]')?.content || nextDescription;
      const nextOgImage =
        doc.querySelector('meta[property="og:image"]')?.content || DEFAULT_OG_IMAGE_URL;
      const nextOgImageAlt =
        doc.querySelector('meta[property="og:image:alt"]')?.content || nextTitle || DEFAULT_OG_IMAGE_ALT;
      const nextOgType = doc.querySelector('meta[property="og:type"]')?.content || "website";
      const nextRobots = doc.querySelector('meta[name="robots"]')?.content ?? null;
      const nextCanonicalUrl = doc.querySelector('link[rel="canonical"]')?.href || targetUrl.href;

      if (pushState) {
        writeHistory(targetUrl.href, true);
        didPushHistoryEntry = true;
      }
      PageRuntime.cleanupCurrentPage();
      content.innerHTML = newContent.innerHTML;
      content.dataset.pendingFocus = targetPageId || "page";
      pageSwapPendingCommit = true;

      content.querySelectorAll("[data-spa-transition], .page-transition-wrapper").forEach((element) => {
        element.style.animation = "none";
      });
      content.querySelectorAll("[data-spa-actions], .top-actions").forEach((element) => {
        element.style.animation = "none";
        element.style.opacity = "1";
        element.style.transform = "none";
      });

      updateSeoMeta({
        title: nextTitle,
        description: nextDescription,
        url: targetPageId === "post" ? nextCanonicalUrl : targetUrl.href,
        canonicalUrl: nextCanonicalUrl,
        ogTitle: nextOgTitle,
        ogDescription: nextOgDescription,
        ogImage: nextOgImage,
        ogImageAlt: nextOgImageAlt,
        ogType: nextOgType,
        robots: nextRobots,
      });
      window.StructuredData?.syncFromDocument?.(doc);
      if (mobile && !pushState && targetPageId === "index") {
        content.querySelector?.(".hero-section")?.setAttribute("data-mobile-resume", "");
      } else if (resumeListing) {
        content.querySelector?.(".page-container")?.setAttribute("data-mobile-resume", "");
      } else if (mobile && pushState && targetPageId === "post" && !targetUrl.hash) {
        content.querySelector?.("#postContent")?.setAttribute("data-mobile-entry", "");
      }
      clearMobileNavigatingState();
      const restoration = !pushState ? getMobileRestoration() : null;
      // The new listing owns this entry before it normalizes the URL in init.
      activePageUrl = targetUrl.href;
      if (!pushState && Number.isSafeInteger(targetIndex)) activeHistoryIndex = targetIndex;
      PageRuntime.initializePage(targetPageId, { restoration, resumeListing, listingError });
      syncCurrentUrl();
      pageSwapPendingCommit = false;
      window.NavigationFeedback?.clear?.();

      function positionPage() {
        if (restoration?.applied || window.scrollToPageFragment?.()) return;
        window.scrollTo({ top: 0, behavior: "auto" });
        // A late client-rendered article must not override an intervening scroll.
        if (restoration) restoration.waitingFrom = window.scrollY;
      }

      // A long SSR article can otherwise spend its first frame at the list offset.
      const positionNow = mobile && targetPageId === "post";
      if (positionNow) positionPage();
      window.requestAnimationFrame(() => {
        if (currentToken !== navigationToken) return;
        focusSpaContent({
          root: content,
          clearPendingFocus: targetPageId !== "post",
        });
        if (!positionNow) positionPage();
      });

      if (animateRoute) {
        content.style.opacity = "0";
        content.style.transform = ROUTE_ENTER_START_TRANSFORM;
        void content.offsetHeight;
        content.style.transition = ROUTE_ENTER_TRANSITION;
        content.style.opacity = "1";
        content.style.transform = ROUTE_ENTER_END_TRANSFORM;
        setTimeout(() => {
          if (currentToken === navigationToken) clearRouteTransition(content);
        }, ROUTE_TRANSITION_RESET_MS);
      }

      scheduleIdleNavWarm();
    } catch (error) {
      if (currentToken !== navigationToken) {
        return;
      }
      navigationController.abort();
      if (error?.name !== "AbortError") {
        console.error("SPA navigation failed; keeping the current page interactive:", error);
      }
      const shouldReplaceFailedHistoryEntry = pageSwapPendingCommit && didPushHistoryEntry;
      rollbackPageSwap();
      clearMobileNavigatingState({ restoreDock: true });
      if (!pushState && navigationStage === "network" && Number.isSafeInteger(targetIndex)
        && targetIndex !== previousIndex && typeof history.go === "function") {
        pendingRestore = { url: previousPageUrl, index: previousIndex, retry: null };
        history.go(previousIndex - targetIndex);
      }
      restoreCurrentPage(content, currentToken);

      if (navigationStage === "prepare") {
        showHardNavigationRetry(targetUrl.href, {
          replace: shouldReplaceFailedHistoryEntry,
        });
        try {
          hardNavigateOnce(targetUrl.href, {
            replace: shouldReplaceFailedHistoryEntry,
          });
        } catch (hardNavigationError) {
          console.error("Hard navigation fallback failed:", hardNavigationError);
        }
      } else {
        window.NavigationFeedback?.show?.({
          message: "页面暂时无法打开，请检查网络后重试。",
          actionLabel: "重试",
          onAction: function retry() {
            if (pendingRestore?.url === previousPageUrl && window.location.href === targetUrl.href) {
              pendingRestore.retry = retry;
              return;
            }
            if (!pushState && historyRevision === previousRevision && window.location.href === previousPageUrl
              && Number.isSafeInteger(targetIndex) && currentHistoryIndex() === previousIndex
              && targetIndex !== previousIndex && typeof history.go === "function") {
              history.go(targetIndex - previousIndex);
            } else {
              navigate(targetUrl.href, pushState || window.location.href !== targetUrl.href);
            }
          },
        });
      }
      return;
    } finally {
      if (currentToken === navigationToken) {
        if (activeNavigationController === navigationController) {
          activeNavigationController = null;
        }
        PageProgress.finish();
      }
    }
  }

  document.addEventListener("click", (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    const target = event.target;
    if (!(target instanceof Element)) return;

    const link = target.closest("a");
    if (!link || !link.href || (link.target && link.target.toLowerCase() !== "_self") || link.hasAttribute("download")) return;

    const nextUrl = resolveUrl(link.href);
    const currentUrl = resolveUrl(window.location.href);
    if ((nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") || nextUrl.origin !== currentUrl.origin) return;
    if (!PageRuntime.getPageIdFromUrl(nextUrl.href)) return;
    if (nextUrl.pathname === currentUrl.pathname && nextUrl.search === currentUrl.search
      && (nextUrl.hash || currentUrl.hash)) {
      // WebKit may scroll to a native anchor before popstate, so leave both
      // the jump and its Back position to the browser.
      useNativeScrollRestoration();
      return;
    }

    event.preventDefault();
    navigate(nextUrl.href, true, link);
  });

  window.addEventListener("pagehide", useNativeScrollRestoration);
  window.addEventListener("popstate", () => {
    listingBackRequested = false;
    const targetHref = resolveUrl(window.location.href).href;
    const restore = pendingRestore;
    pendingRestore = null;
    if (restore?.url === targetHref && restore.index === currentHistoryIndex()) {
      restore.retry?.();
      return;
    }
    if (!activeNavigationController) saveMobilePosition();
    const samePageHandler = targetHref !== activePageUrl
      ? getSamePageHandler(activePageUrl, targetHref)
      : null;
    if (samePageHandler) {
      historyRevision++;
      cancelPendingNavigation();
      window.NavigationFeedback?.clear?.();
      const index = currentHistoryIndex();
      if (Number.isSafeInteger(index)) {
        activeHistoryIndex = index;
      } else {
        // Native fragment links can create history entries without state.
        activeHistoryIndex++;
        writeHistory(targetHref);
      }
      syncCurrentUrl(targetHref);
      const restoration = getMobileRestoration();
      if (samePageHandler({ url: targetHref, pushState: false, restoration })) {
        return;
      }
    }
    if (targetHref === activePageUrl || isHashOnlyHistoryChange(activePageUrl, targetHref)) {
      const oldURL = activePageUrl;
      const oldIndex = activeHistoryIndex;
      historyRevision++;
      cancelPendingNavigation();
      const index = currentHistoryIndex();
      if (Number.isSafeInteger(index)) {
        activeHistoryIndex = index;
      } else {
        // Native fragment links can create history entries without state.
        activeHistoryIndex++;
        writeHistory(targetHref);
      }
      syncCurrentUrl(targetHref);
      if (oldURL === targetHref && oldIndex !== activeHistoryIndex) {
        getMobileRestoration()?.apply();
      } else if (isMobileNavigation() && resolveUrl(oldURL).search !== resolveUrl(targetHref).search) {
        // Going between filtered results and #bookmarks changes the query too.
        // WebKit and Chromium don't emit a native hashchange for this traversal.
        window.dispatchEvent?.(new window.HashChangeEvent("hashchange", { oldURL, newURL: targetHref }));
      }
      return;
    }

    navigate(targetHref, false);
  });
  window.addEventListener("hashchange", () => {
    if (getRouteKey(window.location.href) === getRouteKey(activePageUrl)) syncCurrentUrl(window.location.href);
  });

  document.addEventListener(
    "pointerover",
    (event) => {
      if (event.pointerType === "touch" || !canWarmResources()) return;

      const target = event.target;
      if (!(target instanceof Element)) return;

      const link = target.closest("a");
      if (link && link.href && isSameOriginUrl(link.href)) {
        warmPage(link.href);
      }
    },
    {
      passive: true,
    },
  );

  document.addEventListener(
    "touchstart",
    (event) => {
      if (!canWarmResources()) return;

      const target = event.target;
      if (!(target instanceof Element)) return;

      const link = target.closest("a");
      if (link && link.href && isSameOriginUrl(link.href)) {
        warmPage(link.href);
      }
    },
    {
      passive: true,
      capture: true,
    },
  );

  document.addEventListener("focusin", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const link = target.closest("a");
    if (link && link.href && isSameOriginUrl(link.href)) {
      warmPage(link.href);
    }
  });

  const IDLE_WARM_SELECTOR = 'a[data-nav], a.btn-home, a.btn-primary, a.action-btn';
  const IDLE_WARM_MAX_LINKS = 4;

  function warmVisibleNavLinks() {
    if (!canWarmResources()) return;
    const candidates = document.querySelectorAll(IDLE_WARM_SELECTOR);
    let warmed = 0;
    for (const link of candidates) {
      if (warmed >= IDLE_WARM_MAX_LINKS) break;
      if (!(link instanceof HTMLAnchorElement)) continue;
      if (!link.href || !isSameOriginUrl(link.href)) continue;
      if (warmPage(link.href)) warmed += 1;
    }
  }

  function scheduleIdleNavWarm() {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(warmVisibleNavLinks, { timeout: 2000 });
    } else {
      window.setTimeout(warmVisibleNavLinks, 1500);
    }
  }

  writeHistory(resolveUrl(window.location.href).href);

  if (document.readyState === "complete") {
    scheduleIdleNavWarm();
  } else {
    window.addEventListener("load", scheduleIdleNavWarm, { once: true });
  }

  window.SPARouter = {
    navigate, cancelPendingNavigation, warmPage, scheduleIdleNavWarm, syncCurrentUrl, writeHistory,
    returnToListing, getMobileRestoration, getActiveHistoryEntry, setSamePageHandler,
  };
})();
