(() => {
  function createListingContentFacade() {
    const s = window.NotionContentShared, u = window.NotionContentUtils, r = window.NotionContentUrl;
    const specs = [
      ["ALL_CATEGORY", s, "string"], ["BOOKMARK_CATEGORY", s, "string"], ["CALENDAR_ICON_SVG", s, "string"],
      ["CLOCK_ICON_SVG", s, "string"], ["DEFAULT_CATEGORY_COLOR", s, "object"], ["DEFAULT_COVER_GRADIENT", s, "string"],
      ["getBookmarkOnlyCategories", s, "function"], ["getCategoryColor", s, "function"],
      ["buildPostSearchText", u, "function"], ["escapeHtml", u, "function"], ["normalizeSearchText", u, "function"],
      ["sanitizeCssColorValue", u, "function"], ["buildCoverImageSrcSet", r, "function"], ["resolveCoverImageUrl", r, "function"],
    ];
    const facade = {};
    const missing = [];
    for (const [name, source, type] of specs) {
      facade[name] = source?.[name];
      if (typeof facade[name] !== type) missing.push(name);
    }
    facade.getCategoryPresentation = typeof s?.getCategoryPresentation === "function" ? s.getCategoryPresentation : null;
    if (missing.length > 0) {
      throw new Error(
        `blog-page.js listing dependencies missing or wrong type: ${missing.join(", ")}. `
        + "Ensure notion-content-shared.js, notion-content-utils.js, and notion-content-url.js load first.",
      );
    }
    return Object.freeze(facade);
  }

  const LISTING_CONTENT = createListingContentFacade();
  const ALL_CATEGORY = Symbol("all");
  const VIEW_OVERVIEW = "overview";
  const VIEW_BOOKMARKS = "bookmarks";

  function filterCategoryKey(name, view) {
    if (view === "category" && name) return name;
    if (view === "all" || !name || name === LISTING_CONTENT.ALL_CATEGORY) return ALL_CATEGORY;
    return name;
  }

  function isSameFilterCategory(left, right) {
    if (left === right) return true;
    if (typeof left !== "string" || typeof right !== "string") return false;
    return LISTING_CONTENT.normalizeSearchText(left) === LISTING_CONTENT.normalizeSearchText(right);
  }

  function readListingQueryState(params) {
    const rawView = params.get("view");
    const rawName = normalizeListingCategory(params.get("category"));
    if (rawView === "bookmarks") {
      const category = rawName && rawName !== LISTING_CONTENT.ALL_CATEGORY && rawName !== LISTING_CONTENT.BOOKMARK_CATEGORY
        ? rawName
        : ALL_CATEGORY;
      return { view: VIEW_BOOKMARKS, category };
    }
    if (rawView !== "category" && rawName === LISTING_CONTENT.BOOKMARK_CATEGORY) {
      return { view: VIEW_BOOKMARKS, category: ALL_CATEGORY };
    }
    return { view: VIEW_OVERVIEW, category: filterCategoryKey(rawName, rawView) };
  }
  const PRIORITY_COVER_IMAGE_COUNT = 1;
  const EAGER_COVER_IMAGE_COUNT = 3;
  const PAGINATION_SIBLING_COUNT = 2;
  const PAGINATION_MAX_NUMBERED_BUTTONS = (PAGINATION_SIBLING_COUNT * 2) + 3;
  const BOOKMARK_ONLY_CATEGORIES = Object.freeze(LISTING_CONTENT.getBookmarkOnlyCategories());
  const FALLBACK_CATEGORY_COLOR = LISTING_CONTENT.DEFAULT_CATEGORY_COLOR;
  const DEFAULT_COVER_GRADIENT = LISTING_CONTENT.DEFAULT_COVER_GRADIENT;
  const sanitizeCssColor = LISTING_CONTENT.sanitizeCssColorValue;
  const normalizeBookmarkSearchQuery = LISTING_CONTENT.normalizeSearchText;
  const buildSharedPostSearchText = LISTING_CONTENT.buildPostSearchText;
  const HISTORY_MODE_REPLACE = "replace";
  const HISTORY_MODE_PUSH = "push";
  // The compact grid, including wide phones in landscape, caps two columns at (480 - 16) / 2.
  const COVER_IMAGE_SIZES = "(max-width: 512px) calc(50vw - 24px), (max-width: 768px) 232px, (max-width: 960px) and (max-height: 500px) and (any-pointer: coarse) 232px, (max-width: 900px) 100vw, (max-width: 1200px) 50vw, 400px";
  const PUBLIC_CATEGORY_QUERY_MAX_LENGTH = 128;
  const PUBLIC_SEARCH_QUERY_MAX_LENGTH = 256;
  const BOOKMARK_METADATA_RETRY_DELAYS = [5_000, 10_000, 20_000, 40_000, 60_000];
  const normalizeListingCategory = (value) => window.SiteUtils.normalizeListingQuery(value, PUBLIC_CATEGORY_QUERY_MAX_LENGTH);
  const normalizeListingSearch = (value) => window.SiteUtils.normalizeListingQuery(value, PUBLIC_SEARCH_QUERY_MAX_LENGTH);
  const normalizeListingPage = window.SiteUtils.normalizePageNumber;

  function buildBookmarkPageData({ bookmarkManager, category = ALL_CATEGORY, search, page, pageSize, resolveCategoryName }) {
    const allBookmarks = bookmarkManager.getAll();
    let bookmarks = allBookmarks;
    if (category !== ALL_CATEGORY) {
      const targetKey = normalizeBookmarkSearchQuery(category);
      bookmarks = bookmarks.filter((post) => {
        const resolved = typeof resolveCategoryName === "function"
          ? resolveCategoryName(post)
          : normalizeListingCategory(post?.category);
        return Boolean(resolved) && normalizeBookmarkSearchQuery(resolved) === targetKey;
      });
    }
    if (search) {
      const query = normalizeBookmarkSearchQuery(search);
      bookmarks = bookmarks.filter((post) => buildSharedPostSearchText(post).includes(query));
    }
    const total = bookmarks.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const currentPage = Math.max(1, Math.min(page, totalPages));
    const start = (currentPage - 1) * pageSize;
    const visible = bookmarks.slice(start, start + pageSize);
    const results = bookmarkManager.getDisplayEntries?.(visible) || visible;
    return { results, total, totalPages, currentPage, allBookmarks };
  }

  function initBlogPage({ restoration, resumeListing, listingError } = {}) {
    const notionApi = window.NotionAPI;
    const sharedContent = LISTING_CONTENT;
    const siteUtils = window.SiteUtils || {};
    const siteName =
      typeof siteUtils.getSiteName === "function" ? siteUtils.getSiteName() : "Site";
    const parseBookmarkListingHash = siteUtils.parseBookmarkListingHash;
    const buildBookmarkListingUrl = siteUtils.buildBookmarkListingUrl;
    const bookmarkManager = window.BookmarkManager || {
      getAll: () => [],
      isBookmarked: () => false,
      toggleById: () => null,
    };
    const mobileDeviceQuery =
      typeof siteUtils.createMobileDeviceQueryList === "function"
        ? siteUtils.createMobileDeviceQueryList()
        : typeof siteUtils.createMediaQueryList === "function"
          ? siteUtils.createMediaQueryList("(max-width: 768px) and (hover: none) and (pointer: coarse)")
          : window.matchMedia?.("(max-width: 768px) and (hover: none) and (pointer: coarse)") || { matches: false };
    function isMobileDeviceViewport() {
      return typeof siteUtils.isMobileDeviceViewport === "function"
        ? siteUtils.isMobileDeviceViewport()
        : mobileDeviceQuery.matches;
    }

    const hasRemoteSource = Boolean(notionApi);
    const defaultView = hasRemoteSource ? VIEW_OVERVIEW : VIEW_BOOKMARKS;

    const filtersEl = document.getElementById("blogFilters");
    const searchInput = document.getElementById("blogSearch");
    const gridEl = document.getElementById("blogGrid");
    const emptyEl = document.getElementById("emptyState");
    const paginationEl = document.getElementById("pagination");
    const statusEl = document.getElementById("blogStatus");
    const topActionsEl = document.getElementById("topActions");
    const escapeText = notionApi?.escapeHtml || sharedContent.escapeHtml;
    const getCategoryColor =
      notionApi?.getCategoryColor ||
      sharedContent.getCategoryColor ||
      (() => FALLBACK_CATEGORY_COLOR);

    if (!filtersEl || !searchInput || !gridEl || !emptyEl || !paginationEl) {
      return null;
    }

    let currentView = defaultView;
    let currentCategory = ALL_CATEGORY;
    let currentSearch = "";
    let currentPage = 1;
    let renderToken = 0;
    let searchDebounce = null;
    let bookmarkRemovalTimer = null;
    let revealFrame = null;
    let cleanupCardReveal = null;
    let statusAnnouncementHandle = null;
    let visibleBookmarkIds = new Set();
    let metadataHydrationController = null;
    let metadataHydrationRetryTimer = null;
    let metadataHydrationRetryAttempt = 0;
    let shouldRetryHydrationImmediately = false;
    let didCompleteInitialRender = false;
    let isDisposed = false;
    let isHandlingBookmarkToggle = false;
    let activeRenderController = null;
    let interruptedRender = false;
    const listingPath = window.location.pathname;
    let listingEntry = getListingEntry();
    let didNormalizeRoute = false;
    const preloadedCoverLinks = new Set();
    let categories = hasRemoteSource ? notionApi.getCategories() : BOOKMARK_ONLY_CATEGORIES;

    const params = new URLSearchParams(window.location.search);
    const rawCategory = params.get("category");
    const rawSearch = params.get("search");
    const rawPage = params.get("page");
    const bookmarkHashState = parseBookmarkListingHash(window.location.hash);

    if (rawCategory !== null || params.has("view")) {
      const parsedQuery = readListingQueryState(params);
      currentView = parsedQuery.view;
      currentCategory = parsedQuery.category;
      if (
        currentView === VIEW_BOOKMARKS
        || currentCategory === ALL_CATEGORY
        || currentCategory !== rawCategory
      ) {
        didNormalizeRoute = true;
      }
    }
    if (rawSearch !== null) {
      currentSearch = normalizeListingSearch(rawSearch);
      if (currentSearch !== rawSearch || !currentSearch) {
        didNormalizeRoute = true;
      }
    }
    if (rawPage !== null) {
      currentPage = normalizeListingPage(rawPage, 1);
      if (String(currentPage) !== rawPage || currentPage === 1) {
        didNormalizeRoute = true;
      }
    }
    if (bookmarkHashState.active) {
      currentView = VIEW_BOOKMARKS;
      currentCategory = filterCategoryKey(
        normalizeListingCategory(bookmarkHashState.category || ""),
        bookmarkHashState.categoryView || "",
      );
      currentSearch = normalizeListingSearch(bookmarkHashState.search);
      currentPage = normalizeListingPage(bookmarkHashState.page, 1);
      if (
        window.location.search ||
        (window.location.hash || "") !== bookmarkHashState.normalizedHash
      ) {
        didNormalizeRoute = true;
      }
    } else if (currentView === VIEW_BOOKMARKS) {
      didNormalizeRoute = true;
    }
    if (!hasRemoteSource && currentView !== VIEW_BOOKMARKS) {
      currentView = VIEW_BOOKMARKS;
      currentCategory = ALL_CATEGORY;
      didNormalizeRoute = true;
    }

    if (!hasRemoteSource && currentView !== VIEW_BOOKMARKS) {
      console.error("NotionAPI is unavailable on blog page.");
      if (didNormalizeRoute) {
        syncListingUrl();
      }
      searchInput.value = currentSearch;
      updatePageUI();
      if (typeof siteUtils.rememberBlogReturnUrl === "function") {
        siteUtils.rememberBlogReturnUrl(window.location.href);
      }
      filtersEl.replaceChildren();
      showEmptyState({
        title: "加载失败",
        hint: currentSearch
          ? `搜索“${currentSearch}”的文章数据暂时不可用，请稍后重试。`
          : "文章数据暂时不可用，请稍后重试。",
        announcement: currentSearch
          ? `搜索“${currentSearch}”的文章数据暂时不可用。`
          : "文章数据暂时不可用。",
      });
      return null;
    }

    const pageSize = notionApi?.getPageSize?.() || Number(document.documentElement?.dataset?.pageSize) || 9;
    searchInput.setAttribute("aria-controls", "blogGrid");

    function clearCardReveal() {
      if (revealFrame != null) {
        window.cancelAnimationFrame(revealFrame);
        revealFrame = null;
      }

      if (typeof cleanupCardReveal === "function") {
        cleanupCardReveal();
      }
      cleanupCardReveal = null;
    }

    function clearStatusAnnouncement() {
      if (statusAnnouncementHandle == null) return;
      clearTimeout(statusAnnouncementHandle);
      statusAnnouncementHandle = null;
    }

    function clearBookmarkRemovalTimer() {
      if (bookmarkRemovalTimer == null) return;
      window.clearTimeout(bookmarkRemovalTimer);
      bookmarkRemovalTimer = null;
    }

    function announceStatus(message) {
      if (!statusEl || typeof message !== "string" || !message.trim()) return;

      clearStatusAnnouncement();
      statusEl.textContent = "";
      statusAnnouncementHandle = window.setTimeout(() => {
        statusEl.textContent = message;
        statusAnnouncementHandle = null;
      }, 30);
    }

    function setGridBusy(isBusy) {
      gridEl.setAttribute("aria-busy", isBusy ? "true" : "false");
    }

    function describeLoadFailure(error) {
      const status = Number(error?.status);
      const code = typeof error?.code === "string" ? error.code : "";
      const notionCode = typeof error?.notionCode === "string" ? error.notionCode : "";
      const detail = typeof error?.detail === "string" ? error.detail.trim() : typeof error?.message === "string" ? error.message.trim() : "";
      const normalizedDetail = detail.toLowerCase();

      if (code === "notion_config_error") {
        if (detail.includes("NOTION_DATABASE_ID")) return "文章数据库 ID 未配置，请检查 Vercel 环境变量。";
        if (detail.includes("NOTION_TOKEN")) return "Notion Token 未配置，请检查 Vercel 环境变量。";
        return "站点的 Notion 环境变量配置不完整。";
      }
      if (code === "notion_public_config_error") {
        return "当前部署仍在返回旧版公开字段错误，请确认线上已部署最新版本，并检查 Vercel 的 Notion 环境变量。";
      }
      if (status === 401 || status === 403 || notionCode === "unauthorized" || notionCode === "restricted_resource") {
        return "Notion integration 暂无数据库访问权限，请确认已把集成邀请到该数据库。";
      }
      if (notionCode === "object_not_found" || (status === 404 && normalizedDetail.includes("database"))) {
        return "NOTION_DATABASE_ID 无效，或当前 integration 无权访问这个数据库。";
      }
      if (status === 429 || notionCode === "rate_limited") {
        const retryAfter = Number(error?.retryAfter);
        return Number.isFinite(retryAfter) && retryAfter > 0
          ? `Notion API 限流，约 ${retryAfter} 秒后重试。`
          : "Notion API 当前限流，请稍后重试。";
      }
      if (status === 504 || code === "notion_timeout_error") return "Notion API 响应超时，请稍后重试。";
      if (status >= 500) return "内容服务暂时不可用，请稍后重试。";
      return "请检查网络后重试";
    }

    const isPublicPageOutOfRangeError = (error) => error?.code === "public_page_out_of_range";
    const isBookmarkView = () => currentView === VIEW_BOOKMARKS;

    function getListingEntry() {
      if (window.location.pathname !== listingPath) return null;
      return window.SPARouter?.getActiveHistoryEntry ? window.SPARouter.getActiveHistoryEntry() : window.location.href;
    }

    function ownsListingEntry() {
      return !isDisposed && listingEntry !== null && listingEntry === getListingEntry();
    }

    function isSameBlogListingPath(url) {
      try {
        const target = new URL(url, window.location.href);
        return target.origin === window.location.origin && target.pathname === listingPath;
      } catch {
        return false;
      }
    }

    function readListingStateFromUrl(url, allowFragment = false) {
      const targetUrl = new URL(url, window.location.href);
      const bookmarkState = parseBookmarkListingHash(targetUrl.hash);
      if (bookmarkState.active) {
        return {
          view: VIEW_BOOKMARKS,
          category: filterCategoryKey(
            normalizeListingCategory(bookmarkState.category || ""),
            bookmarkState.categoryView || "",
          ),
          search: normalizeListingSearch(bookmarkState.search),
          page: normalizeListingPage(bookmarkState.page, 1),
        };
      }
      if (targetUrl.hash && !allowFragment) return null;
      const { view, category } = readListingQueryState(targetUrl.searchParams);
      return {
        view,
        category,
        search: normalizeListingSearch(targetUrl.searchParams.get("search") || ""),
        page: normalizeListingPage(targetUrl.searchParams.get("page"), 1),
      };
    }

    function clearPendingSearch() {
      clearTimeout(searchDebounce);
      searchDebounce = null;
    }

    function applyListingState({ view = VIEW_OVERVIEW, category = ALL_CATEGORY, search = "", page = 1 } = {}, historyMode = HISTORY_MODE_PUSH, restore = null) {
      clearPendingSearch();
      clearBookmarkRemovalTimer();
      const nextView = hasRemoteSource
        ? (view === VIEW_BOOKMARKS ? VIEW_BOOKMARKS : VIEW_OVERVIEW)
        : VIEW_BOOKMARKS;
      const nextCategory = category === ALL_CATEGORY ? ALL_CATEGORY : normalizeListingCategory(category) || ALL_CATEGORY;
      const nextSearch = normalizeListingSearch(search);
      const nextPage = normalizeListingPage(page, 1);
      const didChange = currentView !== nextView
        || currentCategory !== nextCategory
        || currentSearch !== nextSearch
        || currentPage !== nextPage;

      currentView = nextView;
      currentCategory = nextCategory;
      currentSearch = nextSearch;
      currentPage = nextPage;
      searchInput.value = currentSearch;
      if (historyMode) syncListingUrl(historyMode);
      updatePageUI();
      renderFilters(restore);
      if (!didChange && !interruptedRender) {
        restore?.apply?.();
        return false;
      }
      renderPosts({ restore });
      if (didChange && !restore) window.scrollTo({ top: 0, behavior: "auto" });
      return true;
    }

    function hasBookmarkMetadataNeedingHydration() {
      const check = typeof bookmarkManager.hasStaleMetadata === "function"
        ? bookmarkManager.hasStaleMetadata
        : bookmarkManager.hasLegacyMetadata;
      if (typeof check !== "function") return false;
      try { return Boolean(check.call(bookmarkManager, visibleBookmarkIds)); } catch { return false; }
    }

    function clearBookmarkMetadataHydrationRetry() {
      if (metadataHydrationRetryTimer === null) return;
      window.clearTimeout(metadataHydrationRetryTimer);
      metadataHydrationRetryTimer = null;
    }

    function resetBookmarkMetadataHydrationRetry() {
      clearBookmarkMetadataHydrationRetry();
      metadataHydrationRetryAttempt = 0;
      shouldRetryHydrationImmediately = false;
    }

    function cancelBookmarkMetadataHydration() {
      metadataHydrationController?.abort();
      metadataHydrationController = null;
      resetBookmarkMetadataHydrationRetry();
    }

    function scheduleBookmarkMetadataHydrationRetry() {
      const delay = BOOKMARK_METADATA_RETRY_DELAYS[metadataHydrationRetryAttempt];
      if (delay === undefined) return;
      metadataHydrationRetryAttempt++;
      metadataHydrationRetryTimer = window.setTimeout(() => {
        metadataHydrationRetryTimer = null;
        scheduleBookmarkMetadataHydration();
      }, delay);
    }

    function scheduleBookmarkMetadataHydration({ posts, resetRetryDelay = false } = {}) {
      if (!isBookmarkView() || !ownsListingEntry()) return;
      if (posts && (visibleBookmarkIds.size !== posts.length || posts.some(post => !visibleBookmarkIds.has(post.id)))) {
        cancelBookmarkMetadataHydration();
        visibleBookmarkIds = new Set(posts.map(post => post.id));
      }
      if (!visibleBookmarkIds.size) return;
      if (resetRetryDelay) {
        clearBookmarkMetadataHydrationRetry();
        metadataHydrationRetryAttempt = 0;
      } else if (metadataHydrationRetryTimer !== null) return;

      if (metadataHydrationController) {
        if (resetRetryDelay) shouldRetryHydrationImmediately = true;
        return;
      }
      if (typeof bookmarkManager.hydrateMissingMetadata !== "function") return;
      if (!hasBookmarkMetadataNeedingHydration()) { resetBookmarkMetadataHydrationRetry(); return; }

      metadataHydrationController = new AbortController();
      const { signal } = metadataHydrationController;
      const options = { signal, ids: visibleBookmarkIds, prewarm: metadataHydrationRetryAttempt === 0 };
      Promise.resolve()
        .then(() => !signal.aborted && bookmarkManager.hydrateMissingMetadata(options))
        .then((didHydrate) => {
          if (didHydrate && !signal.aborted && bookmarkRemovalTimer === null) renderPosts();
        })
        .catch(() => {})
        .finally(() => {
          if (signal.aborted) return;
          metadataHydrationController = null;
          if (!hasBookmarkMetadataNeedingHydration()) { resetBookmarkMetadataHydrationRetry(); return; }
          if (shouldRetryHydrationImmediately) {
            shouldRetryHydrationImmediately = false;
            scheduleBookmarkMetadataHydration();
            return;
          }
          scheduleBookmarkMetadataHydrationRetry();
        });
    }

    function handleOnline() {
      scheduleBookmarkMetadataHydration({ resetRetryDelay: true });
    }

    function buildResultsAnnouncement(data) {
      const total = Number(data?.total) || 0;
      const currentPageValue = Number(data?.currentPage) || 1;
      const totalPagesValue = Number(data?.totalPages) || 1;

      if (total === 0) {
        return currentSearch
          ? `没有找到与“${currentSearch}”匹配的文章。`
          : "当前没有可显示的文章。";
      }

      if (currentSearch) {
        return `搜索结果已更新，共 ${total} 篇文章，当前第 ${currentPageValue} 页，共 ${totalPagesValue} 页。`;
      }

      return `文章列表已更新，共 ${total} 篇文章，当前第 ${currentPageValue} 页，共 ${totalPagesValue} 页。`;
    }

    function renderEmptyStateMarkup({
      title = "没有找到匹配的文章",
      hint = "试试其他关键词或分类",
      actionLabel = "",
      action = "retry",
    } = {}) {
      const resolvedAction = action === "overview" ? "overview" : "retry";
      const actionHtml = actionLabel
        ? `<button type="button" class="empty-state-action" data-empty-action="${resolvedAction}">${escapeText(actionLabel)}</button>`
        : "";

      return `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <p>${escapeText(title)}</p>
        <p class="empty-state-hint">${escapeText(hint)}</p>
        ${actionHtml}
      `;
    }

    function resolveSafeCoverImage(post) {
      const candidate = post?.coverImage;
      if (!candidate) return null;
      const options = { signature: post.coverImageSignature };
      const href = LISTING_CONTENT.resolveCoverImageUrl(candidate, window.location.origin, options);
      if (!href) return null;
      return { href, srcSet: LISTING_CONTENT.buildCoverImageSrcSet(candidate, window.location.origin, options) };
    }

    function prepareCoverImages(posts) {
      const limit = window.navigator?.connection?.saveData ? PRIORITY_COVER_IMAGE_COUNT : EAGER_COVER_IMAGE_COUNT;
      const preloads = new Map();
      let count = 0;
      const covers = posts.map(post => {
        const cover = resolveSafeCoverImage(post);
        if (!cover) return null;
        cover.eager = count < limit;
        cover.priority = count < PRIORITY_COVER_IMAGE_COUNT ? "high" : "auto";
        count++;
        // Eager loading counts cards; a duplicate URL needs only one preload.
        if (preloads.size < limit && !preloads.has(cover.href)) preloads.set(cover.href, cover);
        return cover;
      });
      preloadCoverImages(preloads);
      return covers;
    }

    function preloadCoverImages(specs) {
      const existing = new Map();
      const nodes = new Set(preloadedCoverLinks);
      document.head?.querySelectorAll?.('link[data-blog-cover-preload="true"]').forEach((n) => nodes.add(n));
      nodes.forEach((link) => {
        const href = link?.getAttribute?.("href") || link?.href || "";
        if (specs.has(href) && !existing.has(href)) existing.set(href, link);
        else link.remove?.();
      });
      preloadedCoverLinks.clear();

      for (const spec of specs.values()) {
        const reused = existing.get(spec.href);
        const link = reused || document.createElement("link");
        if (!reused) {
          link.rel = "preload";
          link.as = "image";
          link.href = spec.href;
          if (spec.srcSet) {
            link.imageSrcset = spec.srcSet;
            link.imageSizes = COVER_IMAGE_SIZES;
            link.setAttribute("imagesrcset", spec.srcSet);
            link.setAttribute("imagesizes", COVER_IMAGE_SIZES);
          }
          link.dataset.blogCoverPreload = "true";
          link.setAttribute("data-blog-cover-preload", "true");
        }
        if (!reused || link.fetchPriority !== spec.priority) {
          link.fetchPriority = spec.priority;
          link.setAttribute("fetchpriority", spec.priority);
        }
        preloadedCoverLinks.add(link);
        if (!reused) document.head?.appendChild(link);
      }
    }

    function cleanupPreloadedCoverLinks() {
      const links = new Set(preloadedCoverLinks);
      document.head?.querySelectorAll?.('link[data-blog-cover-preload="true"]').forEach((link) => {
        links.add(link);
      });

      links.forEach((link) => {
        link.remove?.();
      });
      preloadedCoverLinks.clear();
    }

    function showEmptyState(options = {}) {
      clearCardReveal();
      cleanupPreloadedCoverLinks();
      setGridBusy(false);
      gridEl.innerHTML = "";
      emptyEl.innerHTML = renderEmptyStateMarkup(options);
      emptyEl.style.display = "flex";
      paginationEl.innerHTML = "";
      announceStatus(options.announcement || options.title || "没有找到匹配的文章。");
    }

    function revealRenderedCards() {
      const shouldAnimateCards = !didCompleteInitialRender && !(siteUtils.isCompactLayout?.() ?? isMobileDeviceViewport());
      didCompleteInitialRender = true;

      if (!shouldAnimateCards) {
        gridEl.querySelectorAll(".blog-card").forEach((card) => {
          card.classList.add("visible");
        });
        return;
      }

      revealFrame = window.requestAnimationFrame(() => {
        revealFrame = null;
        cleanupCardReveal = window.UIEffects?.initBlogCardReveal?.() || null;
      });
    }

    function buildRemoteCategoryLookup() {
      const byName = new Map();
      const byLabel = new Map();
      for (const cat of categories) {
        if (!cat || cat.view === "all" || cat.view === "bookmarks") continue;
        const nameKey = LISTING_CONTENT.normalizeSearchText(cat.name);
        if (nameKey && !byName.has(nameKey)) byName.set(nameKey, cat);
        const labelKey = LISTING_CONTENT.normalizeSearchText(cat.label);
        if (labelKey && !byLabel.has(labelKey)) byLabel.set(labelKey, cat);
      }
      return { byName, byLabel };
    }

    function resolveBookmarkCategoryName(post, remoteLookup = buildRemoteCategoryLookup()) {
      const rawName = normalizeListingCategory(post?.category);
      if (!rawName) return "";
      const nameKey = LISTING_CONTENT.normalizeSearchText(rawName);
      if (remoteLookup.byName.has(nameKey)) {
        return remoteLookup.byName.get(nameKey).name;
      }
      if (!normalizeListingCategory(post?.categoryLabel) && remoteLookup.byLabel.has(nameKey)) {
        return remoteLookup.byLabel.get(nameKey).name;
      }
      return rawName;
    }

    function getBookmarkFilterCategories(bookmarks) {
      const allItem = categories.find((cat) => cat.view === "all") || {
        view: "all",
        name: LISTING_CONTENT.ALL_CATEGORY,
        label: LISTING_CONTENT.ALL_CATEGORY,
        emoji: "\u{1f4cb}",
        color: "cyan",
      };
      const remoteLookup = buildRemoteCategoryLookup();
      const presentByKey = new Map();
      const sourceBookmarks = Array.isArray(bookmarks) ? bookmarks : bookmarkManager.getAll();

      for (const post of sourceBookmarks) {
        const canonicalName = resolveBookmarkCategoryName(post, remoteLookup);
        if (!canonicalName) continue;
        const key = LISTING_CONTENT.normalizeSearchText(canonicalName);
        if (!key || presentByKey.has(key)) continue;
        const remote = remoteLookup.byName.get(key);
        presentByKey.set(
          key,
          remote
            ? { ...remote, view: "category" }
            : {
                view: "category",
                name: canonicalName,
                label: normalizeListingCategory(post?.categoryLabel) || canonicalName,
                emoji: "",
                color: "",
              },
        );
      }

      if (currentCategory !== ALL_CATEGORY) {
        const activeKey = LISTING_CONTENT.normalizeSearchText(currentCategory);
        if (activeKey && !presentByKey.has(activeKey)) {
          const remote = remoteLookup.byName.get(activeKey);
          presentByKey.set(
            activeKey,
            remote
              ? { ...remote, view: "category" }
              : {
                  view: "category",
                  name: currentCategory,
                  label: currentCategory,
                  emoji: "",
                  color: "",
                },
          );
        }
      }

      const ordered = [allItem];
      const addedKeys = new Set();
      for (const cat of categories) {
        if (!cat || cat.view === "all" || cat.view === "bookmarks") continue;
        const key = LISTING_CONTENT.normalizeSearchText(cat.name);
        if (!key || addedKeys.has(key) || !presentByKey.has(key)) continue;
        ordered.push(presentByKey.get(key));
        addedKeys.add(key);
      }
      for (const [key, item] of presentByKey.entries()) {
        if (addedKeys.has(key)) continue;
        ordered.push(item);
        addedKeys.add(key);
      }
      return ordered;
    }

    function getCategoryDisplayLabel(category, bookmarks = null) {
      if (category === ALL_CATEGORY) return "总览";
      const normalizedTarget = LISTING_CONTENT.normalizeSearchText(category);
      const matched = categories.find((cat) => filterCategoryKey(cat.name, cat.view) === category)
        || categories.find((cat) => (
          cat.view !== "all"
          && cat.view !== "bookmarks"
          && LISTING_CONTENT.normalizeSearchText(cat.name) === normalizedTarget
        ));
      if (matched?.label) return matched.label;
      if (Array.isArray(bookmarks)) {
        const matchedBookmark = bookmarks.find((post) => (
          post?.categoryLabel
          && LISTING_CONTENT.normalizeSearchText(post.category) === normalizedTarget
        ));
        if (matchedBookmark?.categoryLabel) return matchedBookmark.categoryLabel;
      }
      return category;
    }

    function updatePageUI(bookmarks = null) {
      if (!ownsListingEntry()) return;
      const isLocalBookmarkView = isBookmarkView();
      const displayCategory = isLocalBookmarkView && currentCategory === ALL_CATEGORY
        ? LISTING_CONTENT.BOOKMARK_CATEGORY
        : getCategoryDisplayLabel(currentCategory, bookmarks);
      const titleEl = document.querySelector(".page-title");
      if (titleEl) titleEl.textContent = isLocalBookmarkView ? LISTING_CONTENT.BOOKMARK_CATEGORY : displayCategory;

      const pageTitleText = isLocalBookmarkView
        ? (currentCategory === ALL_CATEGORY
            ? LISTING_CONTENT.BOOKMARK_CATEGORY
            : `${LISTING_CONTENT.BOOKMARK_CATEGORY} · ${displayCategory}`)
        : displayCategory;
      const title = window.NotionContentShared.formatSiteTitle(document.documentElement?.dataset?.blogTitle || "{title} — {siteName}", { title: pageTitleText, siteName });
      const description = isLocalBookmarkView
        ? (currentCategory === ALL_CATEGORY
            ? "浏览当前浏览器中保存的本地收藏文章。"
            : `浏览当前浏览器中「${displayCategory}」分类下的本地收藏文章。`)
        : currentSearch
          ? `搜索“${currentSearch}”的相关文章`
          : currentCategory === ALL_CATEGORY
            ? "探索所有文章，按分类浏览，搜索你感兴趣的内容。"
            : `浏览「${displayCategory}」分类下的文章`;
      const seoUrl = isLocalBookmarkView ? "/blog.html" : new URL(buildListingUrl(), window.location.origin).href;
      const seoRobots = isLocalBookmarkView ? "noindex, nofollow" : null;
      if (typeof window.updateSeoMeta === "function") {
        window.updateSeoMeta({ title, description, url: seoUrl, canonicalUrl: seoUrl, robots: seoRobots });
      } else {
        document.title = title;
        const metaDescription = document.querySelector('meta[name="description"]');
        if (metaDescription) metaDescription.content = description;
      }

      const activeNav = isLocalBookmarkView ? "bookmarks" : "overview";
      if (topActionsEl) topActionsEl.dataset.activeNav = activeNav;
      document.querySelectorAll(".top-actions .action-btn").forEach((button) => {
        const active = button.dataset.nav === activeNav;
        button.classList.toggle("active", active);
        if (active) button.setAttribute?.("aria-current", "page");
        else button.removeAttribute?.("aria-current");
      });
    }

    function normalizeCategoryNavItem(category) {
      const name = normalizeListingCategory(category?.name);
      if (!name) return null;
      return {
        ...category,
        name,
        label: typeof category.label === "string" && category.label.trim() ? category.label.trim() : name,
        emoji: typeof category.emoji === "string" && category.emoji.trim() ? category.emoji.trim() : "",
      };
    }

    function updateRemoteCategories(nextCategories) {
      if (!hasRemoteSource || !Array.isArray(nextCategories) || nextCategories.length === 0) return false;
      const seen = new Set();
      const normalized = nextCategories.map(normalizeCategoryNavItem).filter((cat) => {
        if (!cat) return false;
        const key = `${cat.view === "all" ? "all" : "category"}:${cat.name.toLowerCase()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (normalized.length === 0) return false;
      if (
        normalized.length === categories.length
        && normalized.every((next, i) => categories[i]?.view === next.view && categories[i]?.name === next.name && categories[i]?.label === next.label && categories[i]?.emoji === next.emoji)
      ) return false;

      categories = normalized;
      return true;
    }

    function renderFilters(restore = null, bookmarks = null, { smoothReveal = false } = {}) {
      const visibleCategories = isBookmarkView()
        ? getBookmarkFilterCategories(bookmarks)
        : categories;
      const buttons = Array.from(filtersEl.children);
      const reusable = buttons.length === visibleCategories.length && buttons.every((button, i) =>
        button.dataset.category === visibleCategories[i].name && button.dataset.view === (visibleCategories[i].view || ""));
      const focusedCategory = document.activeElement?.dataset?.category && filtersEl.contains(document.activeElement)
        ? filterCategoryKey(document.activeElement?.dataset?.category, document.activeElement?.dataset?.view) : null;
      let selectedButton;
      if (!reusable) filtersEl.replaceChildren();
      visibleCategories.forEach((category, index) => {
        const key = filterCategoryKey(category.name, category.view);
        const active = isSameFilterCategory(key, currentCategory);
        const button = reusable ? buttons[index] : document.createElement("button");
        const presentation = LISTING_CONTENT.getCategoryPresentation
          ? LISTING_CONTENT.getCategoryPresentation(category.name, {
              view: category.view || "",
              color: category.color || "",
              label: category.label || "",
            })
          : null;
        button.type = "button";
        button.className = `filter-btn${active ? " active" : ""}`;
        button.dataset.category = category.name;
        button.dataset.view = category.view || "";
        if (presentation?.tone) {
          button.dataset.categoryTone = presentation.tone;
        } else {
          delete button.dataset.categoryTone;
        }
        button.setAttribute("aria-pressed", String(active));
        if (active) selectedButton = button;
        const label = category.label || category.name;
        if (presentation?.icon) {
          const icon = document.createElement("span");
          icon.className = "filter-emoji";
          icon.setAttribute("aria-hidden", "true");
          icon.innerHTML = presentation.icon;
          button.replaceChildren(icon, label);
        } else if (category.emoji) {
          const icon = document.createElement("span");
          icon.className = "filter-emoji";
          icon.setAttribute("aria-hidden", "true");
          icon.textContent = category.emoji + " ";
          button.replaceChildren(icon, label);
        } else {
          button.textContent = label;
        }
        if (!reusable) {
          filtersEl.appendChild(button);
          if (focusedCategory !== null && isSameFilterCategory(key, focusedCategory)) button.focus();
        }
      });

      // A smooth recenter can keep moving even after restoring scrollLeft.
      // Only reveal a deep-linked or newly selected tab, not a resumed one.
      if (!restore && selectedButton && siteUtils.isCompactLayout?.() && filtersEl.scrollWidth > filtersEl.clientWidth) {
        const center = selectedButton.offsetLeft + selectedButton.offsetWidth / 2;
        const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
        filtersEl.scrollTo({
          left: center - filtersEl.clientWidth / 2,
          behavior: smoothReveal && !reducedMotion ? "smooth" : "auto",
        });
      }
    }

    function buildListingUrl() {
      if (isBookmarkView()) {
        return buildBookmarkListingUrl({
          pathname: listingPath,
          category: currentCategory === ALL_CATEGORY ? "" : currentCategory,
          categoryView: currentCategory === LISTING_CONTENT.ALL_CATEGORY ? "category" : "",
          search: currentSearch,
          page: currentPage,
        });
      }
      const nextParams = new URLSearchParams();
      if (currentCategory !== ALL_CATEGORY) {
        nextParams.set("category", currentCategory);
        if ([LISTING_CONTENT.ALL_CATEGORY, LISTING_CONTENT.BOOKMARK_CATEGORY].includes(currentCategory)) nextParams.set("view", "category");
      }
      if (currentSearch) nextParams.set("search", currentSearch);
      if (currentPage > 1) nextParams.set("page", String(currentPage));
      const qs = nextParams.toString();
      return qs ? `${listingPath}?${qs}` : listingPath;
    }

    function syncListingUrl(historyMode = HISTORY_MODE_REPLACE) {
      const push = historyMode === HISTORY_MODE_PUSH;
      if (isDisposed || (!push && !ownsListingEntry())) return;
      if (push) window.SPARouter?.cancelPendingNavigation?.();
      const nextUrl = buildListingUrl();
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentUrl || !ownsListingEntry()) {
        if (window.SPARouter?.writeHistory) window.SPARouter.writeHistory(nextUrl, push);
        else history[push ? "pushState" : "replaceState"](history.state, "", nextUrl);
      }
      window.SPARouter?.syncCurrentUrl?.(window.location.href);
      listingEntry = getListingEntry();
      siteUtils.rememberBlogReturnUrl?.(window.location.href);
    }

    function renderCard(post, cover) {
      const esc = escapeText;
      // Defense-in-depth: category colors may come from site config via the API.
      const catColor = post.categoryColor || getCategoryColor(post.category);
      const bookmarked = bookmarkManager.isBookmarked(post.id);

      const safeTitle = esc(post.title);
      const safeExcerpt = esc(post.excerpt);
      const safeCategory = esc(post.categoryLabel || post.category);
      const safeCoverEmoji = esc(post.coverEmoji || "📝");
      const safeCoverGradient =
        typeof siteUtils.sanitizeCoverBackground === "function"
          ? siteUtils.sanitizeCoverBackground(post.coverGradient, DEFAULT_COVER_GRADIENT)
          : DEFAULT_COVER_GRADIENT;
      const safeCoverImage = cover?.href;
      const safeCoverImageSrcSet = cover?.srcSet;
      const coverSrcSetAttributes = safeCoverImageSrcSet
        ? ` srcset="${esc(safeCoverImageSrcSet)}" sizes="${COVER_IMAGE_SIZES}"`
        : "";
      const safePostUrl =
        typeof siteUtils.buildPostPath === "function"
          ? siteUtils.buildPostPath(post.id)
          : `/posts/${encodeURIComponent(post.id)}`;
      const coverLoading = cover?.eager ? "eager" : "lazy";
      const coverFetchPriority = cover?.priority;
      const serializedTags = esc(JSON.stringify(Array.isArray(post.tags) ? post.tags : []));
      const bookmarkTitle = bookmarked ? "取消收藏" : "收藏";
      const bookmarkAriaLabel = `${bookmarkTitle}文章：${post.title || "Untitled"}`;
      const categoryPresentation = post.category && LISTING_CONTENT.getCategoryPresentation
        ? LISTING_CONTENT.getCategoryPresentation(post.category, {
            label: post.categoryLabel || "",
          })
        : null;
      const categoryHtml = post.category
        ? (categoryPresentation
          ? `<div class="blog-card-category" data-category-tone="${esc(categoryPresentation.tone)}">${categoryPresentation.icon}<span>${safeCategory}</span></div>`
          : `<div class="blog-card-category" style="background: ${sanitizeCssColor(catColor.bg, FALLBACK_CATEGORY_COLOR.bg)}; color: ${sanitizeCssColor(catColor.color, FALLBACK_CATEGORY_COLOR.color)}; border-color: ${sanitizeCssColor(catColor.border, FALLBACK_CATEGORY_COLOR.border)}">${safeCategory}</div>`)
        : "";
      const metaItems = [];

      if (post.date) {
        metaItems.push(`<span>${LISTING_CONTENT.CALENDAR_ICON_SVG}${esc(post.date)}</span>`);
      }

      if (post.readTime) {
        metaItems.push(`<span class="card-time">${LISTING_CONTENT.CLOCK_ICON_SVG}${esc(post.readTime)}</span>`);
      }
      const coverHtml = safeCoverImage
        ? `<div class="blog-card-cover-placeholder blog-card-cover-img is-loading" data-cover-gradient="${esc(safeCoverGradient)}" data-cover-emoji="${safeCoverEmoji}">
             <span class="blog-card-cover-fallback" aria-hidden="true"></span>
             <img src="${esc(safeCoverImage)}"${coverSrcSetAttributes} alt="${safeTitle}" width="640" height="360" loading="${coverLoading}" decoding="async" fetchpriority="${coverFetchPriority}">
           </div>`
        : `<div class="blog-card-cover-placeholder" data-cover-gradient="${esc(safeCoverGradient)}" data-cover-emoji="${safeCoverEmoji}" style="background: ${safeCoverGradient}">
             <span class="blog-card-cover-fallback" aria-hidden="true"></span>
           </div>`;

      return `
        <article class="blog-card" data-reveal data-post-id="${esc(post.id)}" data-post-tags="${serializedTags}" data-cover-signature="${esc(post.coverImageSignature || "")}" role="listitem">
          <a href="${safePostUrl}" class="blog-card-link" aria-label="阅读文章：${safeTitle}"></a>
          ${coverHtml}
          <div class="blog-card-body">
            ${categoryHtml}
            <h3 class="blog-card-title">${safeTitle}</h3>
            <p class="blog-card-excerpt">${safeExcerpt}</p>
            <div class="blog-card-meta">
              ${metaItems.join("")}
              <button type="button" class="card-bookmark-btn${bookmarked ? " bookmarked" : ""}" data-bookmark-id="${esc(post.id)}" data-bookmark-title="${safeTitle}" title="${bookmarkTitle}" aria-label="${esc(bookmarkAriaLabel)}" aria-pressed="${bookmarked ? "true" : "false"}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path>
                </svg>
              </button>
            </div>
          </div>
        </article>
      `;
    }

    function restoreCoverPlaceholder(placeholder) {
      if (typeof HTMLElement !== "undefined" && !(placeholder instanceof HTMLElement)) return;
      if (!placeholder) return;

      const fallbackGradient = typeof siteUtils.sanitizeCoverBackground === "function"
        ? siteUtils.sanitizeCoverBackground(placeholder.dataset?.coverGradient, DEFAULT_COVER_GRADIENT)
        : DEFAULT_COVER_GRADIENT;
      placeholder.classList.remove("blog-card-cover-img", "is-loading");
      placeholder.style.background = fallbackGradient;
      placeholder.replaceChildren();

      const fallback = document.createElement("span");
      fallback.className = "blog-card-cover-fallback";
      fallback.setAttribute("aria-hidden", "true");
      placeholder.appendChild(fallback);
    }

    function markCoverImageLoaded(image) {
      const placeholder = image?.closest?.(".blog-card-cover-placeholder.blog-card-cover-img");
      if (!placeholder || !gridEl.contains(placeholder)) return;

      placeholder.classList.remove("is-loading");
    }

    function syncRenderedCoverImages() {
      gridEl.querySelectorAll?.(".blog-card-cover-img img")?.forEach((image) => {
        if (!image.complete) return;
        if (image.naturalWidth > 0) {
          markCoverImageLoaded(image);
          return;
        }
        const placeholder = image.closest?.(".blog-card-cover-placeholder.blog-card-cover-img");
        image.remove?.();
        restoreCoverPlaceholder(placeholder);
      });
    }

    function buildPaginationPages(currentPageValue, totalPagesValue) {
      if (totalPagesValue <= PAGINATION_MAX_NUMBERED_BUTTONS) {
        return Array.from({ length: totalPagesValue }, (_, index) => index + 1);
      }

      const innerLastPage = totalPagesValue - 1;
      const windowSize = (PAGINATION_SIBLING_COUNT * 2) + 1;
      let windowStart = Math.max(2, currentPageValue - PAGINATION_SIBLING_COUNT);
      let windowEnd = Math.min(innerLastPage, currentPageValue + PAGINATION_SIBLING_COUNT);
      const visibleWindowSize = windowEnd - windowStart + 1;

      if (visibleWindowSize < windowSize) {
        const missingPages = windowSize - visibleWindowSize;
        if (windowStart === 2) {
          windowEnd = Math.min(innerLastPage, windowEnd + missingPages);
        } else if (windowEnd === innerLastPage) {
          windowStart = Math.max(2, windowStart - missingPages);
        }
      }

      const pages = [1];
      for (let page = windowStart; page <= windowEnd; page += 1) {
        pages.push(page);
      }
      pages.push(totalPagesValue);

      return [...new Set(pages)].sort((left, right) => left - right);
    }

    function renderPaginationNavButton({ direction, page, disabled }) {
      const label = direction === "previous" ? "上一页" : "下一页";
      const symbol = direction === "previous" ? "&lsaquo;" : "&rsaquo;";
      const disabledAttributes = disabled ? ' disabled aria-disabled="true"' : "";
      return `<button type="button" class="page-btn page-btn-nav page-btn-${direction}" data-page="${page}" aria-label="${label}" title="${label}"${disabledAttributes}>${symbol}</button>`;
    }

    function renderPaginationPageButton(page, currentPageValue) {
      const isCurrentPage = page === currentPageValue;
      return `<button type="button" class="page-btn${isCurrentPage ? " active" : ""}" data-page="${page}" aria-label="第 ${page} 页"${isCurrentPage ? ' aria-current="page"' : ""}>${page}</button>`;
    }

    function renderPagination(data) {
      const totalPages = normalizeListingPage(data.totalPages);
      const current = Math.min(normalizeListingPage(data.currentPage), totalPages);
      if (totalPages <= 1) { paginationEl.innerHTML = ""; return; }

      const pages = buildPaginationPages(current, totalPages);
      let html = renderPaginationNavButton({ direction: "previous", page: Math.max(1, current - 1), disabled: current <= 1 });
      let prev = 0;
      for (const page of pages) {
        if (prev > 0 && page - prev > 1) html += '<span class="pagination-ellipsis" aria-hidden="true">&hellip;</span>';
        html += renderPaginationPageButton(page, current);
        prev = page;
      }
      html += renderPaginationNavButton({ direction: "next", page: Math.min(totalPages, current + 1), disabled: current >= totalPages });
      paginationEl.innerHTML = html;
    }

    async function loadCurrentPageData(signal) {
      if (!isBookmarkView()) {
        return notionApi.queryPosts({ category: currentCategory === ALL_CATEGORY ? LISTING_CONTENT.ALL_CATEGORY : currentCategory,
          ...(currentCategory === LISTING_CONTENT.ALL_CATEGORY ? { categoryView: "category" } : {}), search: currentSearch, page: currentPage }, { signal });
      }
      const remoteLookup = buildRemoteCategoryLookup();
      return buildBookmarkPageData({
        bookmarkManager,
        category: currentCategory,
        search: currentSearch,
        page: currentPage,
        pageSize,
        resolveCategoryName: (post) => resolveBookmarkCategoryName(post, remoteLookup),
      });
    }

    async function renderPosts({ didRetryOutOfRange = false, restore = null, resume = false, initialError } = {}) {
      if (isDisposed) return;
      if (!ownsListingEntry()) { interruptedRender = true; return; }
      interruptedRender = false;
      if (!isBookmarkView()) cancelBookmarkMetadataHydration();
      activeRenderController?.abort();
      const renderController = new AbortController();
      activeRenderController = renderController;
      const currentToken = ++renderToken;
      clearCardReveal();
      setGridBusy(true);
      announceStatus(currentSearch ? "正在更新搜索结果。" : "正在加载文章列表。");

      try {
        if (initialError) throw initialError;
        const data = await loadCurrentPageData(renderController.signal);

        if (renderController.signal.aborted || currentToken !== renderToken || !ownsListingEntry()) return;
        if (isBookmarkView()) {
          scheduleBookmarkMetadataHydration({ posts: data.results });
          renderFilters(restore, data.allBookmarks);
          updatePageUI(data.allBookmarks);
        }
        if (updateRemoteCategories(data.categories)) {
          renderFilters(restore);
          updatePageUI();
        }
        if (currentPage !== data.currentPage) {
          currentPage = data.currentPage;
          syncListingUrl();
          updatePageUI(data.allBookmarks);
        }

        if (data.results.length === 0) {
          if (isBookmarkView() && currentCategory !== ALL_CATEGORY && !currentSearch) {
            const label = getCategoryDisplayLabel(currentCategory, data.allBookmarks);
            showEmptyState({
              hint: `当前收藏的「${label}」分类下暂无文章，试试其他分类或点击「全部」查看全部收藏`,
            });
          } else {
            showEmptyState();
          }
          didCompleteInitialRender = true;
          return;
        }

        emptyEl.style.display = "none";
        const covers = prepareCoverImages(data.results);
        gridEl.innerHTML = data.results.map((post, index) => renderCard(post, covers[index])).join("");
        syncRenderedCoverImages();
        renderPagination(data);
        setGridBusy(false);
        announceStatus(buildResultsAnnouncement(data));
        gridEl.toggleAttribute?.("data-mobile-resume", resume || Boolean(restore));
        revealRenderedCards();
        // Restore before the new grid's first paint, once the rows have height.
        restore?.apply();
      } catch (error) {
        if (
          renderController.signal.aborted ||
          error?.name === "AbortError" ||
          currentToken !== renderToken ||
          !ownsListingEntry()
        ) return;

        if (isPublicPageOutOfRangeError(error) && currentPage > 1 && !didRetryOutOfRange) {
          currentPage = 1;
          syncListingUrl(HISTORY_MODE_REPLACE);
          updatePageUI();
          window.scrollTo({ top: 0, behavior: "auto" });
          return renderPosts({ didRetryOutOfRange: true });
        }

        console.error("Failed to load posts:", error);
        if (isPublicPageOutOfRangeError(error)) {
          showEmptyState({
            title: "当前页已不存在",
            hint: "文章数量可能已发生变化，请返回总览重新浏览。",
            actionLabel: "返回总览",
            action: "overview",
            announcement: "当前页已不存在，请返回文章总览。",
          });
          didCompleteInitialRender = true;
          return;
        }
        showEmptyState({
          title: "加载失败",
          hint: describeLoadFailure(error),
          actionLabel: "重试",
          announcement: "文章加载失败，请重试。",
        });
        didCompleteInitialRender = true;
      } finally {
        if (activeRenderController === renderController) {
          activeRenderController = null;
          if (!ownsListingEntry()) interruptedRender = true;
          else if (didCompleteInitialRender) window.loadPageParticles?.();
        }
      }
    }

    function commitPendingSearch() {
      clearPendingSearch();
      const next = normalizeListingSearch(searchInput.value);
      if (next === currentSearch) return false;
      currentSearch = next;
      currentPage = 1;
      return true;
    }

    function handleFilterClick(event) {
      const button = event.target.closest(".filter-btn");
      if (!button || !filtersEl.contains(button)) return;

      commitPendingSearch();
      clearBookmarkRemovalTimer();
      currentCategory = filterCategoryKey(normalizeListingCategory(button.dataset.category), button.dataset.view);
      currentPage = 1;
      syncListingUrl(HISTORY_MODE_PUSH);
      updatePageUI();
      renderFilters(null, null, { smoothReveal: true });
      renderPosts();
    }

    function handleSearchInput() {
      clearPendingSearch();
      if (!ownsListingEntry()) return;
      searchDebounce = setTimeout(() => {
        if (!ownsListingEntry() || !commitPendingSearch()) return;
        syncListingUrl(HISTORY_MODE_REPLACE);
        updatePageUI();
        renderPosts();
      }, 300);
    }

    function handlePaginationClick(event) {
      const button = event.target.closest(".page-btn");
      if (!button || !paginationEl.contains(button)) return;
      if (button.disabled) return;

      const nextPage = normalizeListingPage(button.dataset.page, currentPage);
      const searchChanged = commitPendingSearch();
      if (!searchChanged && nextPage === currentPage) return;
      clearBookmarkRemovalTimer();
      if (!searchChanged) currentPage = nextPage;
      syncListingUrl(HISTORY_MODE_PUSH);
      updatePageUI();
      renderPosts();
      window.scrollTo({ top: 0, behavior: "auto" });
    }

    function handleTopActionsClick(event) {
      if (event.defaultPrevented || (event.button != null && event.button !== 0)
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest("a[href]");
      if (!link || !topActionsEl?.contains(link)) return;
      if ((link.target && link.target.toLowerCase() !== "_self") || link.hasAttribute("download")) return;
      if (!isSameBlogListingPath(link.href)) return;

      const nextState = readListingStateFromUrl(link.href);
      if (!nextState) return;

      event.preventDefault();
      applyListingState(nextState, HISTORY_MODE_PUSH);
    }

    function applyBookmarkButtonState(button, bookmarked, postTitle) {
      const action = bookmarked ? "取消收藏" : "收藏";
      button.classList.toggle("bookmarked", bookmarked);
      button.title = action;
      button.setAttribute("aria-pressed", bookmarked ? "true" : "false");
      button.setAttribute("aria-label", `${action}文章：${postTitle}`);
    }

    function handleGridClick(event) {
      const button = event.target.closest(".card-bookmark-btn");
      if (!button || !gridEl.contains(button)) return;

      event.preventDefault();
      event.stopPropagation();

      const postId = button.dataset.bookmarkId;
      let nowBookmarked;
      isHandlingBookmarkToggle = true;
      try {
        nowBookmarked = bookmarkManager.toggleById(postId, button.getAttribute("aria-pressed") === "true");
      } finally {
        isHandlingBookmarkToggle = false;
      }
      const postTitle = button.dataset.bookmarkTitle || "Untitled";
      if (nowBookmarked === null) {
        announceStatus(`收藏失败，请稍后重试：${postTitle}。`);
        return;
      }

      applyBookmarkButtonState(button, nowBookmarked, postTitle);
      button.classList.remove("bounce");
      void button.offsetWidth;
      button.classList.add("bounce");
      announceStatus(nowBookmarked ? `已收藏文章：${postTitle}。` : `已取消收藏文章：${postTitle}。`);

      if (!nowBookmarked && isBookmarkView()) {
        // Delay re-render so the 260ms bounce animation finishes before card removal.
        clearBookmarkRemovalTimer();
        bookmarkRemovalTimer = window.setTimeout(() => {
          bookmarkRemovalTimer = null;
          renderPosts();
        }, 300);
      }
    }

    function syncBookmarkButton(button) {
      const postId = button.dataset.bookmarkId;
      if (!postId) return;
      applyBookmarkButtonState(button, bookmarkManager.isBookmarked(postId), button.dataset.bookmarkTitle || "Untitled");
    }

    function syncRenderedBookmarkButtons() {
      gridEl.querySelectorAll(".card-bookmark-btn").forEach(syncBookmarkButton);
    }

    function handleBookmarksUpdated() {
      if (isDisposed) return;

      if (isBookmarkView()) {
        if (isHandlingBookmarkToggle) return;
        clearBookmarkRemovalTimer();
        renderPosts();
        return;
      }

      syncRenderedBookmarkButtons();
    }

    function isGridCoverImage(node) {
      if (typeof HTMLImageElement !== "undefined" && !(node instanceof HTMLImageElement)) return false;
      return !node?.tagName || String(node.tagName).toUpperCase() === "IMG";
    }

    function handleGridMediaLoad(event) {
      if (isGridCoverImage(event.target)) markCoverImageLoaded(event.target);
    }

    function handleGridMediaError(event) {
      const image = event.target;
      if (!isGridCoverImage(image)) return;
      const placeholder = image.closest?.(".blog-card-cover-placeholder.blog-card-cover-img");
      if (!placeholder || !gridEl.contains(placeholder)) return;
      image.remove?.();
      restoreCoverPlaceholder(placeholder);
    }

    function handleEmptyStateClick(event) {
      const button = event.target.closest("[data-empty-action]");
      if (!button || !emptyEl.contains(button)) return;
      if (button.dataset.emptyAction === "overview") {
        if (!applyListingState({ view: VIEW_OVERVIEW, category: ALL_CATEGORY, search: "", page: 1 }, HISTORY_MODE_PUSH)) {
          window.location.assign?.(new URL(window.location.pathname, window.location.origin).href);
        }
        return;
      }
      // Retrying a failed return should still resume the saved listing entry.
      renderPosts({ restore: window.SPARouter?.getMobileRestoration?.() });
    }

    function handleListingRouteTransition({ url = window.location.href, restoration = null } = {}) {
      if (isDisposed) return false;
      const next = readListingStateFromUrl(url, true);
      if (!next) return false;
      listingEntry = getListingEntry();
      clearPendingSearch();
      clearBookmarkRemovalTimer();
      if (activeRenderController) {
        activeRenderController.abort();
        activeRenderController = null;
        interruptedRender = true;
      }
      if (!hasRemoteSource && next.view !== VIEW_BOOKMARKS) {
        syncListingUrl(HISTORY_MODE_REPLACE);
        updatePageUI();
        return true;
      }
      const targetUrl = new URL(url, window.location.href);
      const preserveAnchor = next.view !== VIEW_BOOKMARKS && Boolean(targetUrl.hash);
      if (restoration) restoration.waitingFrom = window.scrollY;
      const didApply = applyListingState(next, preserveAnchor ? null : HISTORY_MODE_REPLACE, restoration);
      if (!didApply && interruptedRender) {
        renderPosts({ restore: restoration });
      }
      if (preserveAnchor) {
        window.requestAnimationFrame(() => {
          if (!isDisposed) window.scrollToPageFragment?.();
        });
      }
      return true;
    }

    function handleListingHistory(event) {
      if (isDisposed || (event?.newURL && event.newURL !== window.location.href)) return;
      const entry = getListingEntry();
      if (entry === listingEntry) return; // A traversal can also emit hashchange.
      listingEntry = entry;
      clearPendingSearch();
      searchInput.value = currentSearch;
      if (activeRenderController) {
        activeRenderController.abort();
        activeRenderController = null;
        interruptedRender = true;
      }
      // Keep the old grid painted while the router prepares the destination.
      // If navigation fails or is reversed, resume only work that was interrupted.
      if (entry === null) return;
      const restore = window.SPARouter?.getMobileRestoration?.();
      const next = readListingStateFromUrl(window.location.href, true);
      if (next.view === VIEW_BOOKMARKS || isBookmarkView()) {
        if (!hasRemoteSource && next.view !== VIEW_BOOKMARKS) syncListingUrl();
        else {
          // Normalize mixed query/bookmark URLs, but preserve unrelated anchors.
          const preserveAnchor = next.view !== VIEW_BOOKMARKS && window.location.hash;
          applyListingState(next, preserveAnchor ? null : HISTORY_MODE_REPLACE, restore);
        }
      }
      if (interruptedRender) renderPosts({ restore });
    }

    if (didNormalizeRoute) {
      syncListingUrl();
    }
    updatePageUI();
    renderFilters(restoration);
    searchInput.value = currentSearch;
    if (typeof siteUtils.rememberBlogReturnUrl === "function") {
      siteUtils.rememberBlogReturnUrl(window.location.href);
    }

    filtersEl.addEventListener("click", handleFilterClick);
    searchInput.addEventListener("input", handleSearchInput);
    paginationEl.addEventListener("click", handlePaginationClick);
    gridEl.addEventListener("click", handleGridClick);
    gridEl.addEventListener("load", handleGridMediaLoad, true);
    gridEl.addEventListener("error", handleGridMediaError, true);
    emptyEl.addEventListener("click", handleEmptyStateClick);
    topActionsEl?.addEventListener("click", handleTopActionsClick);
    window.addEventListener?.("bookmarks:updated", handleBookmarksUpdated);
    window.addEventListener?.("online", handleOnline);
    window.SPARouter?.setSamePageHandler?.("blog", handleListingRouteTransition);
    window.addEventListener("popstate", handleListingHistory);
    window.addEventListener("hashchange", handleListingHistory);

    renderPosts({ restore: restoration, resume: resumeListing, initialError: listingError });

    return () => {
      isDisposed = true;
      renderToken += 1;
      window.SPARouter?.setSamePageHandler?.("blog", null);
      activeRenderController?.abort();
      activeRenderController = null;
      clearPendingSearch();
      clearBookmarkRemovalTimer();
      cancelBookmarkMetadataHydration();
      filtersEl.removeEventListener("click", handleFilterClick);
      searchInput.removeEventListener("input", handleSearchInput);
      paginationEl.removeEventListener("click", handlePaginationClick);
      gridEl.removeEventListener("click", handleGridClick);
      gridEl.removeEventListener("load", handleGridMediaLoad, true);
      gridEl.removeEventListener("error", handleGridMediaError, true);
      emptyEl.removeEventListener("click", handleEmptyStateClick);
      topActionsEl?.removeEventListener("click", handleTopActionsClick);
      window.removeEventListener?.("bookmarks:updated", handleBookmarksUpdated);
      window.removeEventListener?.("online", handleOnline);
      window.removeEventListener("popstate", handleListingHistory);
      window.removeEventListener("hashchange", handleListingHistory);
      cleanupPreloadedCoverLinks();
      clearStatusAnnouncement();
      setGridBusy(false);
      if (statusEl) statusEl.textContent = "";
      clearCardReveal();
    };
  }

  window.PageRuntime?.register("blog", {
    init: initBlogPage,
  });
})();
