(() => {
  const DEFAULT_FEATURED_CATEGORY = "精选";
  const PUBLIC_SEARCH_QUERY_MAX_LENGTH = 256;

  function resolveFeaturedCategoryName(sharedContent, cta) {
    // The build step writes the configured category into this link. Preserve
    // it on first load and after an SPA visit instead of replacing it with a
    // category from the shared fallback list.
    try {
      const href = cta?.getAttribute?.("href") || cta?.href;
      const configured = href && new URL(href, window.location.href).searchParams.get("category")?.trim();
      if (configured) return configured;
    } catch {
      // A malformed/missing template link can still use the default category.
    }
    if (typeof sharedContent.getRemoteBlogCategories !== "function") {
      return DEFAULT_FEATURED_CATEGORY;
    }

    const allCategoryName = sharedContent.ALL_CATEGORY || "全部";
    const featured = sharedContent
      .getRemoteBlogCategories()
      .find((category) => category.name !== allCategoryName);
    return featured?.name || DEFAULT_FEATURED_CATEGORY;
  }

  function initIndexPage() {
    const sharedContent = window.NotionContent || window.NotionContentShared || {};
    const siteUtils = window.SiteUtils || {};
    const searchForm = document.getElementById("heroSearchForm");
    const searchInput = document.getElementById("heroSearch");
    const ctaHome = document.getElementById("ctaHome");
    const ctaStart = document.querySelector?.("[data-featured-link]") || document.getElementById("ctaStart");
    const ctaWiki = document.getElementById("ctaWiki");

    if (!searchForm || !searchInput || !ctaHome || !ctaStart || !ctaWiki) {
      return null;
    }
    const featuredCategory = resolveFeaturedCategoryName(sharedContent, ctaStart);

    function navigateTo(url) {
      if (window.SPARouter?.navigate) {
        window.SPARouter.navigate(url);
      } else {
        window.location.href = url;
      }
    }

    function executeSearch() {
      const query = siteUtils.normalizeListingQuery(searchInput.value, PUBLIC_SEARCH_QUERY_MAX_LENGTH);
      if (searchInput.value !== query) {
        searchInput.value = query;
      }
      if (query) {
        navigateTo(`/blog.html?search=${encodeURIComponent(query)}`);
      }
    }

    function handleSearchSubmit(event) {
      event.preventDefault();
      executeSearch();
    }

    function syncButtonLabel(button, label) {
      button.setAttribute("aria-label", label);
      const tooltip = button.querySelector("[data-featured-label]") || button.querySelector(".btn-tooltip");
      if (tooltip) {
        tooltip.textContent = label;
      }
    }

    ctaHome.href = "/blog.html";
    ctaStart.href = `/blog.html?category=${encodeURIComponent(featuredCategory)}${["全部", "收藏"].includes(featuredCategory) ? "&view=category" : ""}`;
    syncButtonLabel(ctaStart, featuredCategory);
    ctaWiki.href =
      typeof siteUtils.buildBookmarkListingUrl === "function"
        ? siteUtils.buildBookmarkListingUrl()
        : "/blog.html#bookmarks";

    searchForm.addEventListener("submit", handleSearchSubmit);

    return () => {
      searchForm.removeEventListener("submit", handleSearchSubmit);
    };
  }

  window.PageRuntime?.register("index", {
    init: initIndexPage,
  });
})();
