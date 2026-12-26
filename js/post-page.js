(() => {
  function initPostPage({ restoration } = {}) {
    const notionApi = window.NotionAPI;
    const siteUtils = window.SiteUtils || {};
    const bookmarkManager = window.BookmarkManager || null;
    const siteName =
      typeof siteUtils.getSiteName === "function" ? siteUtils.getSiteName() : "Site";
    const skeletonEl = document.getElementById("postSkeleton");
    const contentEl = document.getElementById("postContent");
    const emptyEl = document.getElementById("postEmpty");
    const emptyLink = emptyEl?.querySelector?.("[data-empty-link]");
    const articleEl = document.getElementById("postArticle");
    const fab = document.getElementById("fabBookmark");
    const postBack = document.getElementById("postBack");
    const statusEl = document.getElementById("postStatus");

    if (!skeletonEl || !contentEl || !emptyEl || !articleEl) {
      return null;
    }

    const postId = getCurrentPostId();
    const declaredCanonical = document.querySelector?.('link[rel="canonical"]')?.href;
    function getPostSeoUrl(id) {
      const route = new URL(id ? getCanonicalPostUrl(id) : "/post.html", window.location.origin);
      if (declaredCanonical) {
        const declared = new URL(declaredCanonical, window.location.href);
        if (["http:", "https:"].includes(declared.protocol) && declared.pathname === route.pathname) {
          return declared.origin + route.pathname;
        }
      }
      return route.href;
    }
    const seoOrigin = new URL(getPostSeoUrl(postId)).origin;
    const defaultShareImageUrl = new URL(
      window.NotionContentShared?.DEFAULT_SHARE_IMAGE_PATH || "/og-image.jpg?v=20261226-v829-2286e3ce45c7", seoOrigin,
    ).href;
    let isDisposed = false;
    let bookmarkClickHandler = null;
    let backClickHandler = null;
    let statusAnnouncementHandle = null;
    let activeBookmarkPostId = null;
    let bookmarksUpdatedHandler = null;
    let activePostLoadController = null;

    function getCurrentPostId() {
      if (typeof siteUtils.getPostIdFromUrl === "function") {
        return siteUtils.getPostIdFromUrl(window.location.href);
      }

      const params = new URLSearchParams(window.location.search);
      return params.get("id");
    }

    function isCurrentPostId(candidate) {
      if (typeof siteUtils.arePostIdsEquivalent === "function") {
        return siteUtils.arePostIdsEquivalent(candidate, postId);
      }

      const normalize = typeof siteUtils.normalizePostId === "function"
        ? siteUtils.normalizePostId
        : (value) => String(value || "").trim() || null;
      return Boolean(postId) && normalize(candidate) === normalize(postId);
    }

    function readInitialPostData() {
      const script = document.getElementById("initialPostData");
      if (!(script instanceof HTMLScriptElement) || !script.textContent) {
        return null;
      }

      try {
        return JSON.parse(script.textContent);
      } catch (error) {
        return null;
      }
    }

    function getCanonicalPostUrl(postId) {
      if (typeof siteUtils.buildPostUrl === "function") {
        return siteUtils.buildPostUrl(postId);
      }

      return new URL(`/posts/${encodeURIComponent(postId)}`, window.location.origin).href;
    }

    function syncCanonicalLocation(postId) {
      // A pending Back/Forward can leave the old article mounted during recovery.
      if (window.SPARouter?.getActiveHistoryEntry?.() === null) return getPostSeoUrl(postId);
      const canonicalHref = new URL(getCanonicalPostUrl(postId)).href;
      const currentUrl = new URL(window.location.href);
      const nextUrl = new URL(canonicalHref);

      if (currentUrl.hash) {
        nextUrl.hash = currentUrl.hash;
      }

      if (nextUrl.href !== currentUrl.href) {
        history.replaceState(history.state, "", nextUrl.href);
      }

      window.SPARouter?.syncCurrentUrl?.(nextUrl.href);

      return getPostSeoUrl(postId);
    }

    function cleanupBookmarkHandler() {
      if (bookmarkClickHandler) fab.removeEventListener("click", bookmarkClickHandler);
      bookmarkClickHandler = null;
    }

    function cleanupBookmarkUpdates() {
      if (!bookmarksUpdatedHandler) return;

      window.removeEventListener?.("bookmarks:updated", bookmarksUpdatedHandler);
      bookmarksUpdatedHandler = null;
    }

    function clearStatusAnnouncement() {
      if (statusAnnouncementHandle == null) return;
      clearTimeout(statusAnnouncementHandle);
      statusAnnouncementHandle = null;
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

    function isMissingPostError(error) {
      return Number(error?.status) === 404;
    }

    function setBookmarkControlsVisible(isVisible) {
      if (fab) fab.style.display = isVisible ? "flex" : "none";
    }

    function syncBookmarkControls(isBookmarked) {
      const labelText = isBookmarked ? "已收藏" : "收藏";
      fab.classList.toggle("bookmarked", isBookmarked);
      fab.setAttribute("aria-pressed", String(isBookmarked));
      fab.setAttribute("aria-label", labelText);
      fab.setAttribute("title", labelText);
      const label = fab.querySelector(".fab-bookmark-label");
      if (label) label.textContent = labelText;
    }

    function bindBookmarkUpdates() {
      if (!bookmarkManager || bookmarksUpdatedHandler) return;

      bookmarksUpdatedHandler = () => {
        if (isDisposed || !activeBookmarkPostId) return;
        syncBookmarkControls(bookmarkManager.isBookmarked(activeBookmarkPostId));
      };
      window.addEventListener?.("bookmarks:updated", bookmarksUpdatedHandler);
    }

    function cleanupBackHandler() {
      if (postBack && backClickHandler) {
        postBack.removeEventListener("click", backClickHandler);
        emptyLink?.removeEventListener("click", backClickHandler);
        backClickHandler = null;
      }
    }

    function initBackButton() {
      if (!postBack) return;

      cleanupBackHandler();
      backClickHandler = (event) => {
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const trigger = event.currentTarget === postBack ? postBack : null;
        if (window.SPARouter?.returnToListing?.(trigger)) {
          event.preventDefault();
          return;
        }
        // Keep the empty state's normal link when no mobile return is known.
        if (emptyLink && event.currentTarget === emptyLink) return;
        event.preventDefault();
        const blogIndexUrl =
          typeof siteUtils.getPreferredBlogReturnUrl === "function"
            ? siteUtils.getPreferredBlogReturnUrl()
            : new URL("/blog.html", window.location.origin).href;
        if (window.SPARouter?.navigate) {
          window.SPARouter.navigate(blogIndexUrl, true, trigger);
        } else {
          window.location.href = blogIndexUrl;
        }
      };
      postBack.addEventListener("click", backClickHandler);
      emptyLink?.addEventListener("click", backClickHandler);
    }

    function getEmptySeoState(kind = "not-found") {
      if (kind === "unavailable") {
        return {
          title: `文章暂时不可用 - ${siteName}`,
          description: "文章内容暂时无法加载，请稍后再试。",
          message: "文章暂时不可用",
        };
      }

      return {
        title: `文章不存在 - ${siteName}`,
        description: "未找到对应的文章内容。",
        message: "文章不存在",
      };
    }

    function hasServerRenderedContent() {
      return Boolean(contentEl.innerHTML.trim());
    }

    function showArticle() {
      skeletonEl.style.display = "none";
      contentEl.style.display = "block";
      emptyEl.style.display = "none";
      delete emptyEl.dataset.ssrEmpty;
      if (postBack) postBack.style.display = "";
      restoration?.apply();
    }

    function showServerRenderedFallback({ hasBookmarkControls = false } = {}) {
      showArticle();
      announceStatus(
        hasBookmarkControls
          ? "文章内容已加载，已切换到首屏内容。"
          : "文章内容已加载，部分互动功能暂时不可用。",
      );
    }

    function showEmpty(kind = "not-found") {
      const emptyState = getEmptySeoState(kind);
      const emptyMessage = emptyEl.querySelector("p");

      skeletonEl.style.display = "none";
      contentEl.style.display = "none";
      if (postBack) postBack.style.display = "none";
      setBookmarkControlsVisible(false);
      emptyEl.style.display = "flex";
      if (emptyMessage) {
        emptyMessage.textContent = emptyState.message;
      }
      if (emptyLink) {
        emptyLink.textContent = "返回博客列表";
      }
      announceStatus(emptyState.message);

      const fallbackCanonicalUrl = getPostSeoUrl(postId);
      if (typeof window.updateSeoMeta === "function") {
        window.updateSeoMeta({
          title: emptyState.title,
          description: emptyState.description,
          url: fallbackCanonicalUrl,
          canonicalUrl: fallbackCanonicalUrl,
          ogType: "website",
          ogImage: defaultShareImageUrl,
          ogImageAlt: siteName,
          robots: kind === "not-found" ? "noindex, nofollow" : null,
        });
      }
      window.StructuredData?.clear?.("post-article");
      const spaContent = document.getElementById("spa-content");
      if (spaContent) delete spaContent.dataset.pendingFocus;
    }

    function initBookmark(post) {
      if (!bookmarkManager || !fab) {
        setBookmarkControlsVisible(false);
        return;
      }

      cleanupBookmarkHandler();
      activeBookmarkPostId = post.id;
      setBookmarkControlsVisible(true);
      syncBookmarkControls(bookmarkManager.isBookmarked(post.id));
      bindBookmarkUpdates();

      bookmarkClickHandler = () => {
        const nowBookmarked = bookmarkManager.toggle(post, fab.getAttribute("aria-pressed") === "true");
        if (nowBookmarked === null) {
          console.warn("Failed to persist bookmark state for post:", post.id);
          announceStatus(`收藏失败，请稍后重试：${post.title || "Untitled"}。`);
          return;
        }
        syncBookmarkControls(nowBookmarked);
        fab.classList.remove("bounce");
        void fab.offsetWidth;
        fab.classList.add("bounce");
        announceStatus(nowBookmarked ? `已收藏文章：${post.title || "Untitled"}。` : `已取消收藏文章：${post.title || "Untitled"}。`);
      };
      fab.addEventListener("click", bookmarkClickHandler);
    }

    function disposePostPage({ clearStructuredData = false } = {}) {
      isDisposed = true;
      activePostLoadController?.abort();
      activePostLoadController = null;
      cleanupBookmarkHandler();
      cleanupBookmarkUpdates();
      cleanupBackHandler();
      clearStatusAnnouncement();
      if (statusEl) statusEl.textContent = "";
      if (clearStructuredData) {
        window.StructuredData?.clear?.("post-article");
      }
    }

    if (!notionApi) {
      console.warn("NotionAPI is unavailable on post page.");
      initBackButton();
      setBookmarkControlsVisible(false);
      const initialPostData = readInitialPostData();
      const canBookmarkFromInitialData = isCurrentPostId(initialPostData?.id);

      if (hasServerRenderedContent()) {
        showServerRenderedFallback({
          hasBookmarkControls: canBookmarkFromInitialData,
        });
        if (canBookmarkFromInitialData) {
          initBookmark(initialPostData);
        }
      } else {
        showEmpty(!postId || emptyEl.dataset?.ssrEmpty === "not-found" ? "not-found" : "unavailable");
      }

      return () => disposePostPage();
    }

    function renderClientArticle(post, canonicalUrl) {
      const sharedContent = window.NotionContent;
      const structuredDataImage =
        typeof siteUtils.resolveShareImageUrl === "function"
          ? siteUtils.resolveShareImageUrl(post.coverImage, defaultShareImageUrl, seoOrigin)
          : defaultShareImageUrl;
      const title = window.NotionContentShared.formatSiteTitle(document.documentElement?.dataset?.articleTitle || "{title} — {siteName}", { title: post.title, siteName });
      const description = post.excerpt || post.title;
      if (typeof window.updateSeoMeta === "function") {
        window.updateSeoMeta({
          title,
          description,
          url: canonicalUrl,
          canonicalUrl,
          ogImage: structuredDataImage,
          ogImageAlt: post.title,
          ogType: "article",
          robots: "index, follow",
        });
      } else {
        document.title = title;
        const metaDescription = document.querySelector('meta[name="description"]');
        if (metaDescription) {
          metaDescription.content = description;
        }
      }

      // SAFETY: notionApi.renderPostArticle() delegates to the shared
      // NotionContent renderer, which escapes text and sanitizes URLs/CSS.
      contentEl.innerHTML = notionApi.renderPostArticle(post);
      window.StructuredData?.set?.("post-article", sharedContent.buildArticleStructuredData(post, {
        canonicalUrl,
        baseOrigin: seoOrigin,
        defaultShareImageUrl,
        imageUrl: structuredDataImage,
        siteName,
      }));
    }

    async function loadPost() {
      if (!postId) {
        showEmpty("not-found");
        return;
      }
      if (emptyEl?.dataset?.ssrEmpty === "not-found" && !hasServerRenderedContent()) {
        showEmpty("not-found");
        return;
      }

      let loadController = null;
      try {
        const initialPostData = readInitialPostData();
        const canHydrateFromInitialData = isCurrentPostId(initialPostData?.id) && contentEl.childElementCount > 0;
        let post = initialPostData;
        if (!canHydrateFromInitialData) {
          loadController = new AbortController();
          activePostLoadController = loadController;
          post = await notionApi.getPost(postId, { signal: loadController.signal });
          if (isDisposed || loadController.signal.aborted) return;
          if (!post) {
            showEmpty("not-found");
            return;
          }
          await window.loadPostRenderer();
          if (isDisposed || loadController.signal.aborted) return;
        }
        const canonicalUrl = syncCanonicalLocation(post.id);
        // The router transfers the SSR head (including JSON-LD) before init.
        // Do not serialize the body or replace valid metadata on this path.
        if (!canHydrateFromInitialData) renderClientArticle(post, canonicalUrl);

        const recovered = emptyEl.dataset.ssrEmpty === "unavailable";
        showArticle();
        if (recovered) announceStatus("文章内容已恢复。");
        contentEl.style.animation = canHydrateFromInitialData || siteUtils.isCompactLayout?.()
          ? "" : "fadeInUp 0.6s ease both";
        const spaContent = document.getElementById("spa-content");
        if (!canHydrateFromInitialData) {
          window.requestAnimationFrame(() => {
            if (!isDisposed) window.scrollToPageFragment?.();
          });
        }
        if (spaContent?.dataset.pendingFocus) {
          window.requestAnimationFrame(() => {
            if (!isDisposed && spaContent.dataset.pendingFocus) {
              window.focusSpaContent?.({
                root: spaContent,
                preferredSelectors: [".post-title"],
              });
            }
          });
        }

        initBookmark(post);
      } catch (error) {
        if (isDisposed || loadController?.signal.aborted || error?.name === "AbortError") return;
        console.error("Failed to load post:", error);
        showEmpty(isMissingPostError(error) ? "not-found" : "unavailable");
      } finally {
        if (activePostLoadController === loadController) {
          activePostLoadController = null;
        }
      }
    }

    initBackButton();
    loadPost();

    return () => disposePostPage({ clearStructuredData: true });
  }

  window.PageRuntime?.register("post", {
    init: initPostPage,
  });
})();
