(() => {
  const DEFAULT_FEATURED_CATEGORY = "精选";
  const PUBLIC_SEARCH_QUERY_MAX_LENGTH = 256;

  function resolveFeaturedCategory(sharedContent, cta) {
    const rootDataset = document.documentElement?.dataset || {};
    const datasetName = typeof rootDataset.featuredName === "string" ? rootDataset.featuredName.trim() : "";
    const datasetTitle = typeof rootDataset.featuredTitle === "string" ? rootDataset.featuredTitle.trim() : "";

    let hrefName = "";
    try {
      const href = cta?.getAttribute?.("href") || cta?.href;
      hrefName = (href && new URL(href, window.location.href).searchParams.get("category")?.trim()) || "";
    } catch {
      // A malformed/missing template link can still use the configured/default category.
    }

    const remoteFeatured = typeof sharedContent.getRemoteBlogCategories === "function"
      ? sharedContent
        .getRemoteBlogCategories(rootDataset)
        .find((category) => category.view === "category" || category.name !== (sharedContent.ALL_CATEGORY || "全部"))
      : null;

    // Keep the query identity (`name`) separate from the display text (`label`).
    const name = hrefName || datasetName || remoteFeatured?.name || DEFAULT_FEATURED_CATEGORY;
    const existingLabel = cta?.querySelector?.("[data-featured-label]")?.textContent?.trim()
      || cta?.getAttribute?.("aria-label")?.trim()
      || "";
    const matchedRemoteLabel = remoteFeatured?.name === name ? remoteFeatured.label : "";
    const label = (datasetTitle && (!datasetName || datasetName === name))
      ? datasetTitle
      : (existingLabel || matchedRemoteLabel || name);

    return { name, label };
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
    const { name: featuredCategory, label: featuredLabel } = resolveFeaturedCategory(sharedContent, ctaStart);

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
    syncButtonLabel(ctaStart, featuredLabel);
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
