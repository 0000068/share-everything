import { readFileSync } from "node:fs";
import { createHeadMock, createStorageMock } from "./harness.mjs";
import { createSpaRouterHarness } from "./spa-router.mjs";

export async function runBlogPageChecks(context) {
  const {
    assert,
    FakeElement,
    buildBookmarkListingUrlMock,
    createClassList,
    loadBrowserScript,
    notionContentHelpers,
    notionContentSharedHelpers,
    notionContentUrlHelpers,
    notionContentUtilsHelpers,
    parseBookmarkListingHashMock,
    registeredPages,
    siteUtilsHarness,
  } = context;

const { normalizeListingQuery, normalizePageNumber } = siteUtilsHarness.window.SiteUtils;
const listingContentGlobals = Object.freeze({
  NotionContentShared: notionContentSharedHelpers,
  NotionContentUrl: notionContentUrlHelpers,
  NotionContentUtils: notionContentUtilsHelpers,
  SiteUtils: {
    normalizeListingQuery,
    normalizePageNumber,
    rememberBlogReturnUrl: () => {},
    sanitizeCoverBackground: (value, fallback) => value || fallback,
    resolveShareImageUrl: (value) => value,
    resolveDisplayImageUrl: (value) => value,
    sanitizeImageUrl: (value) => value,
    buildPostPath: (postId) => `/posts/${postId}`,
    buildBookmarkListingUrl: buildBookmarkListingUrlMock,
    parseBookmarkListingHash: parseBookmarkListingHashMock,
  },
});

function createRoutedListing({ initialHref, mobile, fetch, queryPosts = async () => ({ results: [], currentPage: 1 }) }) {
  const clock = createFakeClock();
  const elements = Object.fromEntries(["blogFilters", "blogSearch", "blogGrid", "emptyState", "pagination"].map(id => [id, new FakeElement()]));
  const title = new FakeElement();
  const seo = [], focus = [], remembered = [];
  let blog, cleanup;
  const route = createSpaRouterHarness(loadBrowserScript, {
    initialHref, fetch,
    documentElements: elements,
    siteUtils: {
      ...siteUtilsHarness.window.SiteUtils,
      isMobileDeviceViewport: () => mobile,
      isCompactLayout: () => mobile,
      rememberBlogReturnUrl: url => remembered.push(url),
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    updateSeoMeta: meta => seo.push(meta),
    focusSpaContent: ({ root }) => focus.push([root.dataset.pendingFocus, route.location.href]),
    initializePage(id, options) { if (id === "blog") cleanup = blog.init(options); },
  });
  const { window: browser } = route.harness;
  browser.PageRuntime.cleanupCurrentPage = () => { cleanup?.(); cleanup = null; };
  loadBrowserScript("js/blog-page.js", {
    window: {
      ...listingContentGlobals,
      ...browser,
      PageRuntime: { register: (_id, page) => { blog = page; } },
      NotionAPI: { getCategories: () => [], queryPosts },
    },
    document: {
      getElementById: id => elements[id],
      querySelector: selector => selector === ".page-title" ? title : null,
    },
    globals: { console: { ...console, error() {} }, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  });
  return { route, browser, clock, elements, title, seo, focus, remembered };
}

// Exercise the router and listing listeners together: history writes alone do not fire hashchange.
for (const mobile of [false, true]) {
  let htmlFetches = 0;
  const { route, browser, elements, title, seo } = createRoutedListing({
    initialHref: "https://example.com/blog.html#bookmarks", mobile,
    fetch: async () => { htmlFetches++; throw new Error("unexpected document fetch"); },
  });
  browser.PageRuntime.initializePage("blog");
  await browser.SPARouter.navigate("/blog.html");
  assert.equal(title.textContent, "总览");
  assert.equal(route.location.hash, "");
  await browser.SPARouter.navigate("/blog.html#bookmarks?search=first");
  assert.equal(title.textContent, "收藏");
  assert.equal(elements.blogSearch.value, "first");
  await browser.SPARouter.navigate("/blog.html?category=Tech");
  assert.equal(title.textContent, "Tech");
  browser.history.pushState(null, "", "#bookmarks?search=next");
  route.dispatchWindowEvent("popstate");
  route.dispatchWindowEvent("hashchange");
  assert.equal(route.location.search, "", "native bookmark fragments must replace public queries");
  assert.equal(elements.blogSearch.value, "next");
  route.traverse(-1);
  // Traversals between query and bookmark views must work with popstate alone.
  assert.equal(title.textContent, "Tech");
  assert.equal(elements.blogSearch.value, "");
  assert.equal(route.location.search, "?category=Tech");
  route.traverse(1);
  assert.equal(title.textContent, "收藏");
  assert.equal(elements.blogSearch.value, "next");
  const updates = seo.length;
  route.dispatchWindowEvent("hashchange");
  assert.equal(seo.length, updates, "a following native hashchange must not reapply the same entry");
  assert.equal(htmlFetches, 0, "bookmark traversal and hashchange must not race a full page swap");
  browser.PageRuntime.cleanupCurrentPage();
}

// The address changes before a slow Back/Forward can replace the outgoing DOM.
// Use the real router + listing and advance just the virtual debounce/exit timers.
async function checkListingTraversal({ mobile = true, delta = -1, target = "/", latePage, outcome = "commit" } = {}) {
  const source = `https://example.com/blog.html?category=Tech${latePage ? "&page=2" : ""}`;
  const destination = new URL(target, source).href;
  const html = Promise.withResolvers();
  const pageTwo = Promise.withResolvers();
  const requests = [], queries = [];
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const { route, browser, clock, elements, title, seo, focus, remembered } = createRoutedListing({
    initialHref: delta < 0 ? destination : source, mobile,
    fetch(_url, { signal }) { requests.push(signal); return html.promise; },
    async queryPosts({ page, search }, { signal }) {
      queries.push({ page, search, signal });
      if (page === 2 && queries.length === 1) return pageTwo.promise;
      return { results: [], currentPage: page };
    },
  });
  if (delta < 0) {
    browser.SPARouter.writeHistory(source, true);
    browser.SPARouter.syncCurrentUrl();
  } else {
    // Seed a Forward entry before mounting the listing, without warming its HTML.
    browser.history.pushState({ spaIndex: 1 }, "", destination);
    route.traverse(-1);
  }
  browser.PageRuntime.initializePage("blog");
  await flush();
  const entries = [...route.historyEntries];
  const type = value => { elements.blogSearch.value = value; elements.blogSearch.dispatch("input"); };
  type("late");
  clock.advanceBy(299);
  route.traverse(delta);
  assert.equal(route.location.href, destination);
  const rejectPage = () => pageTwo.reject(Object.assign(new Error("missing"), { status: 404, code: "public_page_out_of_range" }));
  if (latePage === "404") rejectPage();
  if (latePage === "clamp") pageTwo.resolve({ results: [], currentPage: 1 });
  clock.advanceBy(301);
  await flush();
  const sameListing = destination !== source && new URL(destination).pathname === new URL(source).pathname;
  assert.deepEqual(route.historyEntries, entries, "neither a debounce nor a stale page correction may modify either entry");
  assert.equal(route.location.href, destination);
  assert.deepEqual(remembered, sameListing ? [source, destination] : [source]);
  assert.equal(seo.length, sameListing ? 2 : 1, "the outgoing page must not rewrite SEO during traversal");
  assert.equal(queries[0].signal.aborted, Boolean(latePage), "abort only unfinished work");
  assert.deepEqual(focus, [], "retain focus until the new DOM is ready");
  if (destination !== source && !sameListing) {
    assert.equal(queries.length, 1, "no speculative first-page retry or stale search while the destination loads");
    assert.equal(requests.length, 1);
    assert.equal(route.content.innerHTML, "Original page");
    assert.equal(route.content.style.pointerEvents, mobile ? "" : "none");
    if (outcome === "reverse") route.traverse(-delta);
    const ok = outcome !== "failure";
    html.resolve({ ok, status: ok ? 200 : 503, text: async () => "<html></html>" });
    await flush();
    if (!ok) {
      assert.deepEqual(route.pendingTraversals, [-delta]);
      route.traverse(route.pendingTraversals.shift());
    }
    if (outcome === "reverse") assert.equal(requests[0].aborted, true);
  } else {
    assert.equal(requests.length, 0, "same-listing history transitions must reuse the mounted page without HTML fetch");
  }
  if (latePage === "after-return") rejectPage();
  await flush();
  assert.deepEqual(route.historyEntries, entries);
  assert.deepEqual(route.assignedUrls, []);
  if (sameListing) {
    assert.equal(route.location.href, destination);
    assert.equal(route.content.innerHTML, "Original page", "same-listing history must not replace #spa-content");
    assert.equal(title.textContent, "AI");
    assert.equal(elements.blogSearch.value, "", "stale search input must clear on same-listing traversal");
    assert.equal(seo.at(-1).canonicalUrl, destination);
    assert.deepEqual(focus, []);
    assert.equal(queries.at(-1).search, "");
  } else if (outcome === "commit" && destination !== source) {
    assert.equal(route.location.href, destination);
    assert.deepEqual(focus, [[target === "/" ? "index" : "blog", destination]]);
    assert.equal(seo.at(-1).canonicalUrl, destination);
    if (target !== "/") assert.equal(title.textContent, "AI");
  } else {
    assert.deepEqual(focus, []);
    assert.equal(route.location.href, source);
    assert.equal(elements.blogSearch.value, "", "do not resurrect an uncommitted search on rollback");
    assert.equal(elements.blogGrid.getAttribute("aria-busy"), "false");
    assert.deepEqual(queries.map(query => query.page), latePage ? [2, 2] : [1], "resume only the interrupted listing request");
    type("fresh");
    clock.advanceBy(300);
    await flush();
    const updated = "https://example.com/blog.html?category=Tech&search=fresh";
    assert.equal(route.location.href, updated);
    assert.equal(queries.at(-1).search, "fresh");
    assert.equal(seo.at(-1).canonicalUrl, updated);
    assert.equal(remembered.at(-1), updated);
    const activeIndex = destination === source || delta > 0 ? 0 : 1;
    assert.equal(browser.history.state.spaIndex, activeIndex);
    entries[activeIndex] = updated;
    assert.deepEqual(route.historyEntries, entries);
  }
  browser.PageRuntime.cleanupCurrentPage();
}

for (const mobile of [false, true]) {
  await checkListingTraversal({ mobile });
  await checkListingTraversal({ mobile, delta: 1, target: "/blog.html?category=AI", latePage: "clamp" });
}
await checkListingTraversal({ latePage: "404" });
await checkListingTraversal({ target: "/blog.html?category=AI", latePage: "404" });
await checkListingTraversal({ delta: 1, outcome: "failure" });
await checkListingTraversal({ outcome: "reverse", latePage: "after-return" });
await checkListingTraversal({ target: "", latePage: "after-return" });

// Same-listing Back/Forward must work offline without HTML fetch, restore mobile scroll + filter offsets,
// and show a retryable listing error instead of bouncing history when cold data fails.
{
  let htmlFetches = 0;
  let failData = false;
  const scrollCalls = [];
  const filterScrollCalls = [];
  const { route, browser, elements, title, seo } = createRoutedListing({
    initialHref: "https://example.com/blog.html",
    mobile: true,
    fetch: async () => { htmlFetches++; throw new TypeError("offline"); },
    queryPosts: async ({ category = "全部", page = 1 }) => {
      if (failData) throw Object.assign(new Error("offline data"), { status: 503 });
      return {
        results: [{ id: "a".repeat(32), title: `${category} p${page}`, category: category === "全部" ? "" : category }],
        categories: [
          { view: "all", name: "全部", label: "全部", emoji: "📋" },
          { view: "category", name: "picks", label: "编辑精选", emoji: "🌟" },
          { view: "category", name: "AI", label: "AI Lab", emoji: "🤖" },
          { view: "category", name: "全部", label: "全部合集", emoji: "🏷️" },
        ],
        total: 18,
        totalPages: 2,
        currentPage: page,
      };
    },
  });
  browser.scrollY = 0;
  browser.scrollTo = (options) => {
    scrollCalls.push(options);
    if (options && typeof options.top === "number") browser.scrollY = options.top;
  };
  elements.blogFilters.scrollLeft = 0;
  elements.blogFilters.scrollTo = (options) => {
    filterScrollCalls.push(options);
    if (options && typeof options.left === "number") elements.blogFilters.scrollLeft = options.left;
  };
  browser.PageRuntime.initializePage("blog");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(title.textContent, "总览");

  // Save overview scroll + filter position, then navigate to custom-labeled categories.
  browser.scrollY = 340;
  elements.blogFilters.scrollLeft = 95;
  await browser.SPARouter.navigate("/blog.html?category=picks");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(title.textContent, "编辑精选", "H1 must display configured featured label");
  assert.equal(seo.at(-1).title, "编辑精选 — Share Everything", "SEO title must use configured featured label");
  assert.equal(seo.at(-1).description, "浏览「编辑精选」分类下的文章");
  assert.equal(seo.at(-1).canonicalUrl, "https://example.com/blog.html?category=picks");

  browser.scrollY = 180;
  elements.blogFilters.scrollLeft = 140;
  await browser.SPARouter.navigate("/blog.html?category=AI");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(title.textContent, "AI Lab", "H1 must display configured category displayName");
  assert.equal(seo.at(-1).title, "AI Lab — Share Everything");
  assert.equal(seo.at(-1).description, "浏览「AI Lab」分类下的文章");
  assert.equal(seo.at(-1).canonicalUrl, "https://example.com/blog.html?category=AI");

  // Real category named "全部" with view=category must display its configured label, not "总览".
  await browser.SPARouter.navigate("/blog.html?category=%E5%85%A8%E9%83%A8&view=category");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(title.textContent, "全部合集");
  assert.equal(seo.at(-1).canonicalUrl, "https://example.com/blog.html?category=%E5%85%A8%E9%83%A8&view=category");

  // Back to AI and Back to picks: zero HTML fetches, mobile positions restored, DOM untouched.
  elements.blogFilters.scrollLeft = 210;
  browser.scrollY = 50;
  route.traverse(-1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(route.location.href, "https://example.com/blog.html?category=AI");
  assert.equal(title.textContent, "AI Lab");

  elements.blogFilters.scrollLeft = 220;
  browser.scrollY = 10;
  route.traverse(-1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(route.location.href, "https://example.com/blog.html?category=picks");
  assert.equal(title.textContent, "编辑精选");
  assert.equal(browser.scrollY, 180, "mobile Back within listing must restore vertical scroll");
  assert.equal(elements.blogFilters.scrollLeft, 140, "mobile Back within listing must restore filter scrollLeft");

  // Back to overview while data fetch fails offline: stay on destination and show retryable error (no history bounce).
  failData = true;
  route.traverse(-1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(route.location.href, "https://example.com/blog.html");
  assert.equal(title.textContent, "总览");
  assert.deepEqual(route.pendingTraversals, [], "cold data failure on same-listing Back must not bounce history");
  assert.equal(elements.emptyState.style.display, "flex", "offline data failure must display retryable empty state");
  assert.equal(htmlFetches, 0, "same-listing navigations and traversals must never fetch /blog.html");
  assert.equal(route.content.innerHTML, "Original page", "same-listing transitions must preserve #spa-content DOM");

  // Retry succeeds and restores the saved overview scroll position.
  failData = false;
  elements.emptyState.dispatch("click", { target: { closest: () => ({ dataset: { emptyAction: "retry" } }) } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(browser.scrollY, 340, "retrying a failed same-listing Back should restore saved scroll position");
  assert.equal(elements.blogFilters.scrollLeft, 95);
  browser.PageRuntime.cleanupCurrentPage();
}

// Delayed remote categories must update H1/SEO from raw category name to configured displayName.
{
  const delayed = Promise.withResolvers();
  const { browser, title, seo } = createRoutedListing({
    initialHref: "https://example.com/blog.html?category=AI",
    mobile: false,
    fetch: async () => { throw new Error("unexpected fetch"); },
    queryPosts: () => delayed.promise,
  });
  browser.PageRuntime.initializePage("blog");
  assert.equal(title.textContent, "AI", "before remote categories arrive, fall back to raw category name");
  delayed.resolve({
    results: [],
    categories: [
      { view: "all", name: "全部", label: "全部", emoji: "📋" },
      { view: "category", name: "AI", label: "AI Lab", emoji: "🤖" },
    ],
    total: 0,
    totalPages: 1,
    currentPage: 1,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(title.textContent, "AI Lab", "delayed categories must update H1 to displayName");
  assert.equal(seo.at(-1).title, "AI Lab — Share Everything", "delayed categories must update document/OG title");
  assert.equal(seo.at(-1).description, "浏览「AI Lab」分类下的文章");
  assert.equal(seo.at(-1).canonicalUrl, "https://example.com/blog.html?category=AI");
  browser.PageRuntime.cleanupCurrentPage();
}

// An explicit filter tap, unlike a stale timer, may supersede pending mobile Back.
{
  const html = Promise.withResolvers();
  let request;
  const { browser, route, elements, title, focus } = createRoutedListing({
    initialHref: "https://example.com/", mobile: true,
    fetch(_url, { signal }) { request = signal; return html.promise; },
  });
  browser.SPARouter.writeHistory("/blog.html?category=Tech", true);
  browser.SPARouter.syncCurrentUrl();
  browser.PageRuntime.initializePage("blog");
  route.traverse(-1);
  elements.blogFilters.dispatch("click", { target: { closest: () => ({ dataset: { category: "AI" } }) } });
  assert.equal(request.aborted, true);
  html.resolve({ ok: true, text: async () => "<html></html>" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(route.historyEntries, ["https://example.com/", "https://example.com/blog.html?category=AI"]);
  assert.equal(title.textContent, "AI");
  assert.deepEqual(focus, []);
  browser.PageRuntime.cleanupCurrentPage();
}

// Filtering inside Bookmarks must stay inside #bookmarks instead of jumping to Overview,
// highlight the active bookmark category pill, work on desktop & mobile Back/Forward,
// support search & pagination, and handle direct entry + unbookmarking the last item.
for (const mobile of [false, true]) {
  let htmlFetches = 0;
  let remoteQueries = 0;
  let storedBookmarks = [
    { id: "1".repeat(32), title: "工具文章 A", category: "工具", excerpt: "Tool alpha", tags: ["cli"] },
    { id: "2".repeat(32), title: "工具文章 B", category: "工具", excerpt: "Tool beta", tags: [] },
    { id: "3".repeat(32), title: "技术文章", category: "技术", excerpt: "Tech note", tags: [] },
    { id: "4".repeat(32), title: "AI 文章", category: "AI", categoryLabel: "AI Lab", excerpt: "Model", tags: [] },
    { id: "5".repeat(32), title: "全部同名分类文章", category: "全部", excerpt: "Literal all", tags: [] },
  ];
  const clock = createFakeClock();
  const elements = Object.fromEntries(
    ["blogFilters", "blogSearch", "blogGrid", "emptyState", "pagination", "topActions"].map((id) => [id, new FakeElement()]),
  );
  const title = new FakeElement();
  const seo = [];
  const topOverview = Object.assign(new FakeElement("a"), { dataset: { nav: "overview" } });
  const topBookmarks = Object.assign(new FakeElement("a"), { dataset: { nav: "bookmarks" } });
  let blog;
  let cleanup;
  const route = createSpaRouterHarness(loadBrowserScript, {
    initialHref: "https://example.com/blog.html#bookmarks",
    mobile,
    fetch: async () => { htmlFetches += 1; throw new Error("unexpected document fetch"); },
    documentElements: elements,
    siteUtils: {
      ...siteUtilsHarness.window.SiteUtils,
      isMobileDeviceViewport: () => mobile,
      isCompactLayout: () => mobile,
      rememberBlogReturnUrl: () => {},
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    updateSeoMeta: (meta) => seo.push(meta),
    initializePage(id, options) { if (id === "blog") cleanup = blog.init(options); },
  });
  const { window: browser } = route.harness;
  browser.PageRuntime.cleanupCurrentPage = () => { cleanup?.(); cleanup = null; };
  loadBrowserScript("js/blog-page.js", {
    window: {
      ...listingContentGlobals,
      ...browser,
      SiteUtils: {
        ...listingContentGlobals.SiteUtils,
        getSiteName: () => "Share Everything",
        isMobileDeviceViewport: () => mobile,
        isCompactLayout: () => mobile,
      },
      BookmarkManager: {
        getAll: () => storedBookmarks,
        isBookmarked: (id) => storedBookmarks.some((item) => item.id === id),
        toggleById: (id) => {
          storedBookmarks = storedBookmarks.filter((item) => item.id !== id);
          return false;
        },
        hasStaleMetadata: () => false,
      },
      PageRuntime: { register: (_id, page) => { blog = page; } },
      NotionAPI: {
        getCategories: () => [
          { view: "all", name: "全部", label: "全部", emoji: "📋" },
          { view: "category", name: "精选", label: "精选", emoji: "🌟" },
          { view: "category", name: "AI", label: "AI Lab", emoji: "🤖" },
        ],
        getPageSize: () => 1,
        queryPosts: async () => {
          remoteQueries += 1;
          return {
            results: [{ id: "9".repeat(32), title: "总览文章", category: "工具" }],
            categories: [
              { view: "all", name: "全部", label: "全部", emoji: "📋" },
              { view: "category", name: "精选", label: "精选", emoji: "🌟" },
              { view: "category", name: "工具", label: "工具", emoji: "🔧" },
              { view: "category", name: "随想", label: "随想", emoji: "💡" },
              { view: "category", name: "技术", label: "技术", emoji: "💻" },
              { view: "category", name: "AI", label: "AI Lab", emoji: "🤖" },
              { view: "category", name: "全部", label: "全部合集", emoji: "🏷️" },
            ],
            total: 1,
            totalPages: 1,
            currentPage: 1,
          };
        },
      },
    },
    document: {
      getElementById: (id) => elements[id] || null,
      querySelector: (selector) => (selector === ".page-title" ? title : null),
      querySelectorAll: (selector) => (selector === ".top-actions .action-btn" ? [topOverview, topBookmarks] : []),
      createElement: () => new FakeElement(),
    },
    globals: { console: { ...console, error() {} }, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  });
  browser.PageRuntime.initializePage("blog");
  await new Promise((resolve) => setImmediate(resolve));

  // Direct landing on #bookmarks (before visiting Overview): All is active, and bookmark categories
  // ("AI", "工具", "技术", literal "全部") are derived locally without showing empty "精选".
  assert.equal(remoteQueries, 0, "entering bookmarks directly must not trigger remote listing queries");
  assert.equal(title.textContent, "收藏");
  assert.equal(elements.topActions.dataset.activeNav, "bookmarks");
  const filterLabels = () => elements.blogFilters.children.map((btn) => [btn.dataset.view, btn.dataset.category, btn.getAttribute("aria-pressed")]);
  assert.deepEqual(
    filterLabels(),
    [
      ["all", "全部", "true"],
      ["category", "AI", "false"],
      ["category", "工具", "false"],
      ["category", "技术", "false"],
      ["category", "全部", "false"],
    ],
    "bookmark view should highlight All by default and list only categories present in bookmarks",
  );

  // Clicking "工具" inside bookmarks must stay in #bookmarks and filter local bookmarks only.
  const toolButton = elements.blogFilters.children.find((btn) => btn.dataset.category === "工具");
  elements.blogFilters.dispatch("click", { target: { closest: () => toolButton } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(remoteQueries, 0, "filtering inside bookmarks must never query remote overview posts");
  assert.equal(route.location.search, "", "bookmark category filtering must keep query string empty");
  assert.equal(route.location.hash, "#bookmarks?category=%E5%B7%A5%E5%85%B7");
  assert.equal(title.textContent, "收藏", "bookmark category filter must keep the page heading as Bookmarks");
  assert.equal(elements.topActions.dataset.activeNav, "bookmarks");
  assert.equal(seo.at(-1).title, "收藏 · 工具 — Share Everything");
  assert.equal(seo.at(-1).robots, "noindex, nofollow");
  assert.equal(toolButton.getAttribute("aria-pressed"), "true");
  assert.equal(elements.blogFilters.children[0].getAttribute("aria-pressed"), "false");
  assert.ok(elements.blogGrid.innerHTML.includes("工具文章 A"));
  assert.ok(!elements.blogGrid.innerHTML.includes("技术文章"));

  // Pagination inside filtered bookmarks stays in #bookmarks?category=工具&page=2.
  const page2Btn = { dataset: { page: "2" }, disabled: false, closest: (sel) => (sel === ".page-btn" ? page2Btn : null) };
  elements.pagination.dispatch("click", { target: page2Btn });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(route.location.hash, "#bookmarks?category=%E5%B7%A5%E5%85%B7&page=2");
  assert.ok(elements.blogGrid.innerHTML.includes("工具文章 B"));

  // Search inside filtered bookmarks narrows within the active bookmark category.
  elements.blogSearch.value = "alpha";
  elements.blogSearch.dispatch("input");
  clock.advanceBy(300);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(route.location.hash, "#bookmarks?category=%E5%B7%A5%E5%85%B7&search=alpha");
  assert.ok(elements.blogGrid.innerHTML.includes("工具文章 A"));
  assert.ok(!elements.blogGrid.innerHTML.includes("工具文章 B"));

  // Clearing search & selecting custom-labeled "AI" displays "AI Lab" in tab title.
  elements.blogSearch.value = "";
  elements.blogSearch.dispatch("input");
  clock.advanceBy(300);
  await new Promise((resolve) => setImmediate(resolve));
  const aiButton = elements.blogFilters.children.find((btn) => btn.dataset.category === "AI");
  elements.blogFilters.dispatch("click", { target: { closest: () => aiButton } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(route.location.hash, "#bookmarks?category=AI");
  assert.equal(seo.at(-1).title, "收藏 · AI Lab — Share Everything");
  assert.ok(elements.blogGrid.innerHTML.includes("AI 文章"));

  // Clicking literal "全部" category (view="category") stays distinct from system "All" bookmarks.
  const literalAllBtn = elements.blogFilters.children.find((btn) => btn.dataset.view === "category" && btn.dataset.category === "全部");
  elements.blogFilters.dispatch("click", { target: { closest: () => literalAllBtn } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(route.location.hash, "#bookmarks?category=%E5%85%A8%E9%83%A8&view=category");
  assert.ok(elements.blogGrid.innerHTML.includes("全部同名分类文章"));
  assert.ok(!elements.blogGrid.innerHTML.includes("AI 文章"));

  // Clicking system "全部" pill returns to all bookmarks while staying inside #bookmarks.
  const systemAllBtn = elements.blogFilters.children.find((btn) => btn.dataset.view === "all");
  elements.blogFilters.dispatch("click", { target: { closest: () => systemAllBtn } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(route.location.hash, "#bookmarks");
  assert.equal(elements.topActions.dataset.activeNav, "bookmarks");
  assert.equal(systemAllBtn.getAttribute("aria-pressed"), "true");

  // Browser Back restores the previous bookmark category without fetching HTML or remote posts.
  route.traverse(-1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(route.location.hash, "#bookmarks?category=%E5%85%A8%E9%83%A8&view=category");
  route.traverse(-1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(route.location.hash, "#bookmarks?category=AI");
  assert.ok(elements.blogGrid.innerHTML.includes("AI 文章"));

  // Unbookmarking the only AI bookmark keeps the active AI pill visible with a helpful empty hint
  // until the user switches back to All, after which AI disappears from bookmark filters.
  const unbookmarkBtn = {
    classList: createClassList(),
    dataset: { bookmarkId: "4".repeat(32), bookmarkTitle: "AI 文章" },
    offsetWidth: 24,
    getAttribute: (key) => (key === "aria-pressed" ? "true" : null),
    closest: (sel) => (sel === ".card-bookmark-btn" ? unbookmarkBtn : null),
    setAttribute() {},
  };
  elements.blogGrid.dispatch("click", { target: unbookmarkBtn, preventDefault() {}, stopPropagation() {} });
  clock.advanceBy(300);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements.emptyState.style.display, "flex");
  assert.ok(elements.emptyState.innerHTML.includes("AI Lab"));
  assert.ok(elements.blogFilters.children.some((btn) => btn.dataset.category === "AI" && btn.getAttribute("aria-pressed") === "true"));

  const allBtnAfterRemove = elements.blogFilters.children.find((btn) => btn.dataset.view === "all");
  elements.blogFilters.dispatch("click", { target: { closest: () => allBtnAfterRemove } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements.blogFilters.children.some((btn) => btn.dataset.category === "AI"), false);

  // Clicking top-nav Overview switches cleanly out of bookmarks to remote Overview.
  let prevented = false;
  elements.topActions.dispatch("click", {
    target: {
      href: "https://example.com/blog.html",
      hasAttribute: () => false,
      closest: (sel) => (sel === "a[href]" ? { href: "https://example.com/blog.html", hasAttribute: () => false } : null),
    },
    preventDefault: () => { prevented = true; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(prevented, true);
  assert.equal(route.location.href, "https://example.com/blog.html");
  assert.equal(remoteQueries, 1);
  assert.equal(elements.topActions.dataset.activeNav, "overview");
  assert.equal(title.textContent, "总览");
  assert.equal(htmlFetches, 0);
  browser.PageRuntime.cleanupCurrentPage();
}

const blogPageSource = readFileSync(new URL("../../js/blog-page.js", import.meta.url), "utf8");
assert.ok(
  !/确认线上已部署\s+v\d/i.test(blogPageSource),
  "blog failure guidance should not hard-code a release version that can drift",
);
assert.ok(
  blogPageSource.includes("请确认线上已部署最新版本，并检查 Vercel 的 Notion 环境变量"),
  "blog failure guidance should use version-independent deployment diagnostics",
);

const blogFiltersEl = new FakeElement();
const blogSearchEl = new FakeElement();
const blogGridEl = new FakeElement();
const blogEmptyEl = new FakeElement();
const blogPaginationEl = new FakeElement();
const blogStatusEl = new FakeElement();
const blogTopActionsEl = new FakeElement();
const blogPageTitleEl = new FakeElement();
const allCategory = notionContentHelpers.ALL_CATEGORY || "All";
const topActionOverview = {
  classList: createClassList(),
  dataset: { nav: "overview" },
  querySelector: (selector) => (selector === "span" ? { textContent: "鎬昏" } : null),
};
const topActionBookmark = {
  classList: createClassList(),
  dataset: { nav: "bookmarks" },
  querySelector: (selector) => (selector === "span" ? { textContent: "鏀惰棌" } : null),
};
const categoryQueries = [];
const blogLocation = new URL("https://example.com/blog.html");
const blogHistory = {
  pushCalls: [],
  replaceCalls: [],
  pushState(state, title, nextUrl) {
    this.pushCalls.push(String(nextUrl));
    blogLocation.href = new URL(String(nextUrl), blogLocation.href).href;
  },
  replaceState(state, title, nextUrl) {
    this.replaceCalls.push(String(nextUrl));
    blogLocation.href = new URL(String(nextUrl), blogLocation.href).href;
  },
};
loadBrowserScript("js/blog-page.js", {
  window: {
    location: blogLocation,
    history: blogHistory,
    scrollTo: () => {},
    ...listingContentGlobals,
    NotionAPI: {
      escapeHtml: (value) => String(value ?? ""),
      getCategoryColor: () => ({ bg: "#000", color: "#fff", border: "#222" }),
      getCategories: () => [
        { name: allCategory, emoji: "📚" },
        { name: "Tech", emoji: "🧠" },
        { name: "Bookmarks", emoji: "🔖" },
      ],
      getPageSize: () => 9,
      queryPosts: async options => {
        categoryQueries.push(options);
        return { results: [],
        categories: [
          { view: "all", name: allCategory, label: allCategory, emoji: "📚" },
          { view: "category", name: "全部" },
          { view: "category", name: "收藏" },
          { name: "AI", label: "AI Lab", emoji: "🤖" },
        ],
        total: 0,
        totalPages: 1,
        currentPage: 1,
        };
      },
    },
    PageRuntime: {
      register(pageId, pageModule) {
        registeredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: () => {},
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  },
  document: {
    getElementById(id) {
      return {
        blogFilters: blogFiltersEl,
        blogSearch: blogSearchEl,
        blogGrid: blogGridEl,
        emptyState: blogEmptyEl,
        pagination: blogPaginationEl,
        blogStatus: blogStatusEl,
        topActions: blogTopActionsEl,
      }[id] || null;
    },
    querySelector(selector) {
      return selector === ".page-title" ? blogPageTitleEl : null;
    },
    querySelectorAll(selector) {
      return selector === ".top-actions .action-btn"
        ? [topActionOverview, topActionBookmark]
        : [];
    },
    createElement() {
      return new FakeElement();
    },
  },
});
const blogPageCleanup = registeredPages.get("blog")?.init?.();
await Promise.resolve();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
  blogFiltersEl.children.some((child) => (
    child.dataset.categoryTone === "blue"
    && child.children[0]?.className === "filter-emoji"
    && /^<svg\b/.test(child.children[0]?.innerHTML || "")
    && child.children[1] === "AI Lab"
  )),
  true,
  "blog page should refresh category filters from API-provided Notion categories with vector icon and tone",
);
assert.equal(
  blogFiltersEl.children.find((child) => child.dataset.category === allCategory)?.getAttribute("aria-pressed"),
  "true",
  "blog page should mark the active filter with aria-pressed",
);
assert.equal(
  blogFiltersEl.children.find((child) => child.dataset.category === "AI")?.getAttribute("aria-pressed"),
  "false",
  "blog page should mark inactive filters with aria-pressed=false",
);
for (const name of ["全部", "收藏"]) {
  const button = blogFiltersEl.children.find(child => child.dataset.view === "category" && child.dataset.category === name);
  assert.ok(button, "real Notion categories should coexist with system views");
  blogFiltersEl.dispatch("click", { target: { dataset: button.dataset, closest: () => button } });
  assert.equal(blogLocation.searchParams.get("view"), "category");
  assert.equal(blogLocation.searchParams.get("category"), name);
  assert.equal(blogLocation.hash, "");
  assert.equal(categoryQueries.at(-1).category, name);
  if (name === allCategory) assert.equal(categoryQueries.at(-1).categoryView, "category");
}
const filterButton = {
    dataset: { category: "Tech" },
  closest(selector) {
    return selector === ".filter-btn" ? this : null;
  },
};
blogFiltersEl.dispatch("click", { target: filterButton });
assert.equal(
  blogHistory.pushCalls.at(-1),
  "/blog.html?category=Tech",
  "blog page should push filter state changes so browser back returns to the previous listing state",
);
blogSearchEl.value = "deep test";
blogSearchEl.dispatch("input");
await new Promise((resolve) => setTimeout(resolve, 350));
assert.equal(
  blogHistory.replaceCalls.at(-1),
  "/blog.html?category=Tech&search=deep+test",
  "blog page should replace the current history entry while live search text changes",
);
let didPreventOverviewNav = false;
for (const options of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
  let prevented = false;
  blogTopActionsEl.dispatch("click", {
    ...options,
    target: { closest: () => ({ href: "https://example.com/blog.html", hasAttribute: () => false }) },
    preventDefault: () => { prevented = true; },
  });
  assert.equal(prevented, false, "modified and non-primary clicks must retain browser navigation");
}
blogTopActionsEl.dispatch("click", {
  target: {
    href: "https://example.com/blog.html",
    hasAttribute: () => false,
    closest(selector) {
      return selector === "a[href]" ? this : null;
    },
  },
  preventDefault() {
    didPreventOverviewNav = true;
  },
});
assert.equal(
  didPreventOverviewNav,
  true,
  "blog page should intercept same-listing top action navigation for smoother in-page transitions",
);
assert.equal(
  blogHistory.pushCalls.at(-1),
  "/blog.html",
  "blog page should push overview navigation without falling back to native hash routing",
);
blogPageCleanup?.();
const dirtyQueryRegisteredPages = new Map();
const dirtyQueryFiltersEl = new FakeElement();
const dirtyQuerySearchEl = new FakeElement();
const dirtyQueryGridEl = new FakeElement();
const dirtyQueryEmptyEl = new FakeElement();
const dirtyQueryPaginationEl = new FakeElement();
const dirtyQueryStatusEl = new FakeElement();
const dirtyQueryTitleEl = new FakeElement();
const dirtyQueryCategory = "c".repeat(127) + " tail";
const dirtyQuerySearch = "s".repeat(255) + " tail";
const dirtyQueryLocation = new URL(
  `https://example.com/blog.html?category=%20${dirtyQueryCategory}%20&search=%20${dirtyQuerySearch}%20&page=2abc`,
);
const dirtyQueryHistory = {
  pushCalls: [],
  replaceCalls: [],
  pushState(state, title, nextUrl) {
    this.pushCalls.push(String(nextUrl));
    dirtyQueryLocation.href = new URL(String(nextUrl), dirtyQueryLocation.href).href;
  },
  replaceState(state, title, nextUrl) {
    this.replaceCalls.push(String(nextUrl));
    dirtyQueryLocation.href = new URL(String(nextUrl), dirtyQueryLocation.href).href;
  },
};
const dirtyQueryCalls = [];
const seoHead = createHeadMock();
const canonical = new FakeElement();
canonical.tagName = "link";
canonical.setAttribute("rel", "canonical");
canonical.href = "https://public.example/blog.html";
seoHead.appendChild(canonical);
const { window: seo } = loadBrowserScript("js/seo-meta.js", {
  window: { location: dirtyQueryLocation },
  document: {
    head: seoHead,
    querySelector: selector => seoHead.querySelector(selector),
    createElement: tagName => Object.assign(new FakeElement(), { tagName }),
  },
});
loadBrowserScript("js/blog-page.js", {
  window: {
    location: dirtyQueryLocation,
    history: dirtyQueryHistory,
    scrollTo: () => {},
    ...listingContentGlobals,
    NotionAPI: {
      escapeHtml: (value) => String(value ?? ""),
      getCategoryColor: () => ({ bg: "#000", color: "#fff", border: "#222" }),
      getCategories: () => [
        { name: allCategory, emoji: "📚" },
      ],
      getPageSize: () => 9,
      queryPosts: async (query) => {
        dirtyQueryCalls.push(query);
        return {
          results: [],
          categories: [{ name: allCategory, label: allCategory, emoji: "📚" }],
          total: 0,
          totalPages: 1,
          currentPage: 1,
        };
      },
    },
    PageRuntime: {
      register(pageId, pageModule) {
        dirtyQueryRegisteredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: seo.updateSeoMeta,
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  },
  document: {
    getElementById(id) {
      return {
        blogFilters: dirtyQueryFiltersEl,
        blogSearch: dirtyQuerySearchEl,
        blogGrid: dirtyQueryGridEl,
        emptyState: dirtyQueryEmptyEl,
        pagination: dirtyQueryPaginationEl,
        blogStatus: dirtyQueryStatusEl,
      }[id] || null;
    },
    querySelector(selector) {
      return selector === ".page-title" ? dirtyQueryTitleEl : null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return new FakeElement();
    },
  },
});
const dirtyQueryCleanup = dirtyQueryRegisteredPages.get("blog")?.init?.();
await Promise.resolve();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
  dirtyQueryCalls[0]?.category,
  "c".repeat(127),
  "blog page should cap initial category query state before loading posts",
);
assert.equal(
  dirtyQueryCalls[0]?.search,
  "s".repeat(255),
  "blog page should cap initial search query state before loading posts",
);
assert.equal(
  dirtyQueryCalls[0]?.page,
  1,
  "blog page should reject partially numeric initial page values",
);
assert.ok(
  !dirtyQueryHistory.replaceCalls.at(0)?.includes("page="),
  "blog page should remove invalid page params when normalizing the listing URL",
);
dirtyQueryCleanup?.();
dirtyQueryLocation.href = "http://localhost:4173/blog.html?utm_source=ad&category=Tech&search=js&click_id=123#top";
const trackedCleanup = dirtyQueryRegisteredPages.get("blog").init();
const expectedListing = "https://public.example/blog.html?category=Tech&search=js";
assert.equal(canonical.href, expectedListing, "canonical metadata should retain only normalized listing parameters on the public origin");
assert.equal(seoHead.querySelector('meta[property="og:url"]').content, expectedListing);
trackedCleanup();

const oversizedPageRegisteredPages = new Map();
const oversizedPageFiltersEl = new FakeElement();
const oversizedPageSearchEl = new FakeElement();
const oversizedPageGridEl = new FakeElement();
const oversizedPageEmptyEl = new FakeElement();
const oversizedPagePaginationEl = new FakeElement();
const oversizedPageStatusEl = new FakeElement();
const oversizedPageTitleEl = new FakeElement();
const oversizedPageLocation = new URL("https://example.com/blog.html?page=10001");
const oversizedPageHistory = {
  pushCalls: [],
  replaceCalls: [],
  pushState(state, title, nextUrl) {
    this.pushCalls.push(String(nextUrl));
    oversizedPageLocation.href = new URL(String(nextUrl), oversizedPageLocation.href).href;
  },
  replaceState(state, title, nextUrl) {
    this.replaceCalls.push(String(nextUrl));
    oversizedPageLocation.href = new URL(String(nextUrl), oversizedPageLocation.href).href;
  },
};
const oversizedPageCalls = [];
loadBrowserScript("js/blog-page.js", {
  window: {
    location: oversizedPageLocation,
    history: oversizedPageHistory,
    scrollTo: () => {},
    ...listingContentGlobals,
    NotionAPI: {
      escapeHtml: (value) => String(value ?? ""),
      getCategoryColor: () => ({ bg: "#000", color: "#fff", border: "#222" }),
      getCategories: () => [{ name: allCategory, emoji: "📚" }],
      getPageSize: () => 9,
      queryPosts: async (query) => {
        oversizedPageCalls.push(query);
        return {
          results: [],
          categories: [{ name: allCategory, label: allCategory, emoji: "📚" }],
          total: 0,
          totalPages: 1,
          currentPage: 1,
        };
      },
    },
    PageRuntime: {
      register(pageId, pageModule) {
        oversizedPageRegisteredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: () => {},
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  },
  document: {
    getElementById(id) {
      return {
        blogFilters: oversizedPageFiltersEl,
        blogSearch: oversizedPageSearchEl,
        blogGrid: oversizedPageGridEl,
        emptyState: oversizedPageEmptyEl,
        pagination: oversizedPagePaginationEl,
        blogStatus: oversizedPageStatusEl,
      }[id] || null;
    },
    querySelector(selector) {
      return selector === ".page-title" ? oversizedPageTitleEl : null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return new FakeElement();
    },
  },
});
const oversizedPageCleanup = oversizedPageRegisteredPages.get("blog")?.init?.();
await Promise.resolve();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
  oversizedPageCalls[0]?.page,
  1,
  "blog page should normalize initial page numbers exceeding the API max page cap back to page 1",
);
assert.equal(
  oversizedPageHistory.replaceCalls.at(0),
  "/blog.html",
  "blog page should strip out-of-cap page params from the listing URL before loading",
);
oversizedPageCleanup?.();
const defaultQueryRegisteredPages = new Map();
const defaultQueryFiltersEl = new FakeElement();
const defaultQuerySearchEl = new FakeElement();
const defaultQueryGridEl = new FakeElement();
const defaultQueryEmptyEl = new FakeElement();
const defaultQueryPaginationEl = new FakeElement();
const defaultQueryStatusEl = new FakeElement();
const defaultQueryTitleEl = new FakeElement();
const defaultQueryLocation = new URL(
  `https://example.com/blog.html?category=${encodeURIComponent(allCategory)}&search=&page=1`,
);
const defaultQueryHistory = {
  pushCalls: [],
  replaceCalls: [],
  pushState(state, title, nextUrl) {
    this.pushCalls.push(String(nextUrl));
    defaultQueryLocation.href = new URL(String(nextUrl), defaultQueryLocation.href).href;
  },
  replaceState(state, title, nextUrl) {
    this.replaceCalls.push(String(nextUrl));
    defaultQueryLocation.href = new URL(String(nextUrl), defaultQueryLocation.href).href;
  },
};
loadBrowserScript("js/blog-page.js", {
  window: {
    location: defaultQueryLocation,
    history: defaultQueryHistory,
    scrollTo: () => {},
    ...listingContentGlobals,
    NotionAPI: {
      escapeHtml: (value) => String(value ?? ""),
      getCategoryColor: () => ({ bg: "#000", color: "#fff", border: "#222" }),
      getCategories: () => [
        { name: allCategory, emoji: "📚" },
      ],
      getPageSize: () => 9,
      queryPosts: async () => ({
        results: [],
        categories: [{ name: allCategory, label: allCategory, emoji: "📚" }],
        total: 0,
        totalPages: 1,
        currentPage: 1,
      }),
    },
    PageRuntime: {
      register(pageId, pageModule) {
        defaultQueryRegisteredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: () => {},
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  },
  document: {
    getElementById(id) {
      return {
        blogFilters: defaultQueryFiltersEl,
        blogSearch: defaultQuerySearchEl,
        blogGrid: defaultQueryGridEl,
        emptyState: defaultQueryEmptyEl,
        pagination: defaultQueryPaginationEl,
        blogStatus: defaultQueryStatusEl,
      }[id] || null;
    },
    querySelector(selector) {
      return selector === ".page-title" ? defaultQueryTitleEl : null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return new FakeElement();
    },
  },
});
const defaultQueryCleanup = defaultQueryRegisteredPages.get("blog")?.init?.();
await Promise.resolve();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
  defaultQueryHistory.replaceCalls.at(0),
  "/blog.html",
  "blog page should remove default category, empty search, and first-page params from canonical listing URLs",
);
defaultQueryCleanup?.();

async function runOutOfRangeListingFixture({ initialPage, failFirstPage = false }) {
  const fixtureRegisteredPages = new Map();
  const fixtureFilters = new FakeElement();
  const fixtureSearch = new FakeElement();
  const fixtureGrid = new FakeElement();
  const fixtureEmpty = new FakeElement();
  const fixturePagination = new FakeElement();
  const fixtureStatus = new FakeElement();
  const fixtureTitle = new FakeElement();
  const fixtureLocation = new URL(
    `https://example.com/blog.html${initialPage > 1 ? `?page=${initialPage}` : ""}`,
  );
  const assignedUrls = [];
  fixtureLocation.assign = (url) => {
    const href = new URL(url, fixtureLocation.href).href;
    assignedUrls.push(href);
    fixtureLocation.href = href;
  };
  const replaceCalls = [];
  const fixtureHistory = {
    pushState(_state, _title, nextUrl) {
      fixtureLocation.href = new URL(String(nextUrl), fixtureLocation.href).href;
    },
    replaceState(_state, _title, nextUrl) {
      replaceCalls.push(String(nextUrl));
      fixtureLocation.href = new URL(String(nextUrl), fixtureLocation.href).href;
    },
  };
  const queryPages = [];

  loadBrowserScript("js/blog-page.js", {
    window: {
      location: fixtureLocation,
      history: fixtureHistory,
      scrollTo: () => {},
      ...listingContentGlobals,
      NotionAPI: {
        escapeHtml: (value) => String(value ?? ""),
        getCategoryColor: () => ({ bg: "#000", color: "#fff", border: "#222" }),
        getCategories: () => [{ name: allCategory, emoji: "📚" }],
        getPageSize: () => 9,
        async queryPosts({ page }) {
          queryPages.push(page);
          if (page > 1 || failFirstPage) {
            const error = new Error("Requested post-list page is out of range");
            error.status = 404;
            error.code = "public_page_out_of_range";
            throw error;
          }
          return {
            results: [],
            categories: [{ name: allCategory, label: allCategory, emoji: "📚" }],
            total: 0,
            totalPages: 1,
            currentPage: 1,
          };
        },
      },
      PageRuntime: {
        register(pageId, pageModule) {
          fixtureRegisteredPages.set(pageId, pageModule);
        },
      },
      updateSeoMeta: () => {},
      UIEffects: { initBlogCardReveal: () => null },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    },
    document: {
      getElementById(id) {
        return {
          blogFilters: fixtureFilters,
          blogSearch: fixtureSearch,
          blogGrid: fixtureGrid,
          emptyState: fixtureEmpty,
          pagination: fixturePagination,
          blogStatus: fixtureStatus,
        }[id] || null;
      },
      querySelector(selector) {
        return selector === ".page-title" ? fixtureTitle : null;
      },
      querySelectorAll: () => [],
      createElement: () => new FakeElement(),
    },
    globals: {
      console: { ...console, error() {} },
    },
  });

  const cleanup = fixtureRegisteredPages.get("blog")?.init?.();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return {
    assignedUrls,
    cleanup,
    empty: fixtureEmpty,
    location: fixtureLocation,
    queryPages,
    replaceCalls,
  };
}

const recoveredOutOfRangeListing = await runOutOfRangeListingFixture({ initialPage: 7 });
assert.deepEqual(
  recoveredOutOfRangeListing.queryPages,
  [7, 1],
  "a stale historical listing page should retry only once on the canonical first page",
);
assert.equal(
  recoveredOutOfRangeListing.replaceCalls.at(-1),
  "/blog.html",
  "out-of-range recovery should replace the stale page URL with the canonical overview URL",
);
assert.equal(
  recoveredOutOfRangeListing.location.href,
  "https://example.com/blog.html",
  "out-of-range recovery should leave history and rendered first-page state aligned",
);
recoveredOutOfRangeListing.cleanup?.();

const failedFirstPageListing = await runOutOfRangeListingFixture({
  initialPage: 1,
  failFirstPage: true,
});
assert.deepEqual(
  failedFirstPageListing.queryPages,
  [1],
  "an out-of-range first-page response must not enter an automatic retry loop",
);
assert.match(
  failedFirstPageListing.empty.innerHTML,
  /data-empty-action="overview"[^>]*>返回总览</,
  "an anomalous first-page range error should expose an explicit overview action",
);
failedFirstPageListing.empty.dispatch("click", {
  target: {
    dataset: { emptyAction: "overview" },
    closest(selector) {
      return selector === "[data-empty-action]" ? this : null;
    },
  },
});
assert.deepEqual(
  failedFirstPageListing.assignedUrls,
  ["https://example.com/blog.html"],
  "the overview action should hard-reload when the listing is already at canonical first-page state",
);
failedFirstPageListing.cleanup?.();

const paginationRegisteredPages = new Map();
const paginationFiltersEl = new FakeElement();
const paginationSearchEl = new FakeElement();
const paginationGridEl = new FakeElement();
const paginationEmptyEl = new FakeElement();
const paginationEl = new FakeElement();
const paginationStatusEl = new FakeElement();
const paginationTitleEl = new FakeElement();
const paginationLocation = new URL("https://example.com/blog.html?page=25");
const paginationHistory = {
  pushCalls: [],
  replaceCalls: [],
  pushState(state, title, nextUrl) {
    this.pushCalls.push(String(nextUrl));
    paginationLocation.href = new URL(String(nextUrl), paginationLocation.href).href;
  },
  replaceState(state, title, nextUrl) {
    this.replaceCalls.push(String(nextUrl));
    paginationLocation.href = new URL(String(nextUrl), paginationLocation.href).href;
  },
};
const paginationQueryPages = [];
const paginationScrollCalls = [];
const paginationPreloadNodes = [];
const paginationHead = {
  appendChild(node) {
    paginationPreloadNodes.push(node);
    node.remove = () => {
      const index = paginationPreloadNodes.indexOf(node);
      if (index >= 0) {
        paginationPreloadNodes.splice(index, 1);
      }
    };
    return node;
  },
  querySelectorAll(selector) {
    if (selector !== 'link[data-blog-cover-preload="true"]') return [];
    return paginationPreloadNodes.filter((node) => (
      node.dataset?.blogCoverPreload === "true" ||
      node.getAttribute?.("data-blog-cover-preload") === "true"
    ));
  },
};
loadBrowserScript("js/blog-page.js", {
  window: {
    location: paginationLocation,
    history: paginationHistory,
    scrollTo: (options) => paginationScrollCalls.push(options),
    ...listingContentGlobals,
    NotionAPI: {
      escapeHtml: (value) => String(value ?? ""),
      getCategoryColor: () => ({ bg: "#000", color: "#fff", border: "#222" }),
      getCategories: () => [
        { name: "All", emoji: "📚" },
        { name: "AI", emoji: "🤖" },
      ],
      getPageSize: () => 9,
      queryPosts: async ({ page }) => {
        paginationQueryPages.push(page);
        return {
          results: [
            {
              id: "pagination-window-post",
              title: "Pagination window",
              excerpt: "A fixture that keeps the listing non-empty.",
              category: "AI",
              date: "2026-05-14",
              readTime: "1 min",
              coverImage: `https://cdn.example.com/cover-${page}.jpg`,
              coverEmoji: "📝",
              coverGradient: "linear-gradient(135deg, #111111, #222222)",
              tags: ["Pagination"],
            },
            {
              id: "pagination-window-post-secondary",
              title: "Pagination secondary cover",
              coverImage: `https://cdn.example.com/cover-${page}-secondary.jpg`,
              coverEmoji: "📝",
              coverGradient: "linear-gradient(135deg, #111111, #222222)",
              tags: [],
            },
            {
              id: "pagination-window-post-tertiary",
              title: "Pagination tertiary cover",
              coverImage: `https://cdn.example.com/cover-${page}-tertiary.jpg`,
              coverEmoji: "📝",
              coverGradient: "linear-gradient(135deg, #111111, #222222)",
              tags: [],
            },
            {
              id: "pagination-window-post-quaternary",
              title: "Pagination quaternary cover",
              coverImage: `https://cdn.example.com/cover-${page}-quaternary.jpg`,
              coverEmoji: "📝",
              coverGradient: "linear-gradient(135deg, #111111, #222222)",
              tags: [],
            },
          ],
          categories: [
            { name: "All", label: "All", emoji: "📚" },
            { name: "AI", label: "AI Lab", emoji: "🤖" },
          ],
          total: 450,
          totalPages: 50,
          currentPage: page,
        };
      },
    },
    PageRuntime: {
      register(pageId, pageModule) {
        paginationRegisteredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: () => {},
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  },
  document: {
    head: paginationHead,
    getElementById(id) {
      return {
        blogFilters: paginationFiltersEl,
        blogSearch: paginationSearchEl,
        blogGrid: paginationGridEl,
        emptyState: paginationEmptyEl,
        pagination: paginationEl,
        blogStatus: paginationStatusEl,
      }[id] || null;
    },
    querySelector(selector) {
      return selector === ".page-title" ? paginationTitleEl : null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return new FakeElement();
    },
  },
});
const paginationCleanup = paginationRegisteredPages.get("blog")?.init?.();
await Promise.resolve();
await new Promise((resolve) => setTimeout(resolve, 0));
const paginationHtml = paginationEl.innerHTML;
const paginationButtonCount = (paginationHtml.match(/<button\b/g) || []).length;
const numberedPageButtonCount = (paginationHtml.match(/aria-label="第 \d+ 页"/g) || []).length;
assert.equal(
  (paginationGridEl.innerHTML.match(/loading="eager"/g) || []).length,
  3,
  "blog page should eager-load the first visible row of three cover candidates",
);
assert.equal(
  (paginationGridEl.innerHTML.match(/fetchpriority="high"/g) || []).length,
  1,
  "blog page should assign high fetch priority to only the first LCP cover",
);
assert.equal(
  (paginationGridEl.innerHTML.match(/loading="lazy"/g) || []).length,
  1,
  "blog page should keep covers below the first visible row lazy-loaded",
);
assert.equal(
  (paginationGridEl.innerHTML.match(/fetchpriority="auto"/g) || []).length,
  3,
  "blog page should leave non-LCP cover fetch priority at auto",
);
assert.equal(
  (paginationGridEl.innerHTML.match(/blog-card-cover-img is-loading/g) || []).length,
  4,
  "blog page should render remote cover containers in the translucent loading state until painted",
);
assert.equal(
  paginationGridEl.innerHTML.includes("linear-gradient(135deg, #1a1a2e, #16213e)"),
  false,
  "blog page should not paint an opaque dark fallback background on loading image covers",
);
const loadedCoverPlaceholder = new FakeElement("div");
loadedCoverPlaceholder.classList.add("blog-card-cover-placeholder", "blog-card-cover-img", "is-loading");
loadedCoverPlaceholder.dataset.coverGradient = "linear-gradient(135deg, #0d1b4b, #1a3a6b)";
paginationGridEl.appendChild(loadedCoverPlaceholder);
const loadedCoverImg = new FakeElement("img");
loadedCoverImg.closest = (selector) => (
  selector === ".blog-card-cover-placeholder.blog-card-cover-img" ? loadedCoverPlaceholder : null
);
paginationGridEl.dispatch("load", { target: loadedCoverImg });
assert.equal(
  loadedCoverPlaceholder.classList.contains("is-loading"),
  false,
  "blog page should clear the cover loading state as soon as the image loads",
);
const failedCoverPlaceholder = new FakeElement("div");
failedCoverPlaceholder.classList.add("blog-card-cover-placeholder", "blog-card-cover-img", "is-loading");
failedCoverPlaceholder.dataset.coverGradient = "linear-gradient(135deg, #0d1b4b, #1a3a6b)";
paginationGridEl.appendChild(failedCoverPlaceholder);
const failedCoverImg = new FakeElement("img");
failedCoverImg.closest = (selector) => (
  selector === ".blog-card-cover-placeholder.blog-card-cover-img" ? failedCoverPlaceholder : null
);
paginationGridEl.dispatch("error", { target: failedCoverImg });
assert.equal(
  failedCoverPlaceholder.classList.contains("is-loading"),
  false,
  "blog page should clear loading state when a cover image fails",
);
assert.equal(
  failedCoverPlaceholder.style.background,
  "linear-gradient(135deg, #0d1b4b, #1a3a6b)",
  "blog page should restore the card's sanitized category gradient when a cover image fails",
);
assert.equal(
  paginationQueryPages.at(0),
  25,
  "blog pagination fixture should start on the requested deep page",
);
assert.ok(
  paginationButtonCount <= 9,
  "blog pagination should cap the rendered button count for long result sets",
);
assert.ok(
  numberedPageButtonCount <= 7,
  "blog pagination should cap numbered page buttons while preserving prev/next controls",
);
[1, 23, 24, 25, 26, 27, 50].forEach((page) => {
  assert.ok(
    paginationHtml.includes(`data-page="${page}"`),
    `blog pagination should keep page ${page} visible in the window`,
  );
});
assert.ok(
  paginationHtml.includes('data-page="25" aria-label="第 25 页" aria-current="page"'),
  "blog pagination should mark the current page in the page window",
);
assert.ok(
  paginationHtml.includes('class="pagination-ellipsis"'),
  "blog pagination should collapse skipped ranges behind ellipsis markers",
);
assert.ok(
  paginationHtml.includes('aria-label="上一页"') && paginationHtml.includes('aria-label="下一页"'),
  "blog pagination should render previous and next controls",
);
assert.equal(
  paginationPreloadNodes.length,
  3,
  "blog page should preload up to three first-row cover links in the document head",
);
assert.equal(
  paginationPreloadNodes[0]?.fetchPriority,
  "high",
  "blog page should keep high fetch priority on the first preloaded cover only",
);
assert.equal(
  paginationPreloadNodes[1]?.fetchPriority,
  "auto",
  "blog page should keep auto fetch priority on secondary preloaded covers",
);
assert.equal(
  paginationPreloadNodes[0]?.dataset?.blogCoverPreload,
  "true",
  "blog page should mark cover preload links for later cleanup",
);
const paginationNextButton = {
  dataset: { page: "26" },
  disabled: false,
  closest(selector) {
    return selector === ".page-btn" ? this : null;
  },
};
paginationEl.dispatch("click", { target: paginationNextButton });
await Promise.resolve();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
  paginationHistory.pushCalls.at(-1),
  "/blog.html?page=26",
  "blog pagination next control should push the requested page into the listing URL",
);
assert.equal(
  paginationScrollCalls.at(-1)?.behavior,
  "auto",
  "blog pagination should keep instant scroll behavior after changing pages",
);
assert.equal(
  paginationPreloadNodes.length,
  3,
  "blog page should replace stale cover preload links instead of growing the document head",
);
assert.equal(
  paginationPreloadNodes[0]?.href,
  "https://cdn.example.com/cover-26.jpg",
  "blog page should keep the newest cover preload links after pagination changes",
);
paginationCleanup?.();
assert.equal(
  paginationPreloadNodes.length,
  0,
  "blog page should remove cover preload links when the page runtime is disposed",
);
// Mount the real listing over bootstrap preloads, including a placeholder,
// an unsafe source, a repeated signed URL and a previously proxied cover.
for (const saveData of [false, true]) {
  const signature = "a".repeat(43);
  const first = { title: "First", coverImage: "https://cdn.example.com/first.jpg#ignored", coverImageSignature: signature };
  const second = { title: "Second", coverImage: `/api/image?src=https%3A%2F%2Fcdn.example.com%2Fsecond.jpg&sig=${signature}` };
  let results = [
    { title: "No image" }, { title: "Invalid", coverImage: "javascript:invalid" },
    first, { ...first, title: "Repeated" }, second,
    { title: "Unsigned", coverImage: "https://cdn.example.com/plain.jpg" },
  ].map((post, index) => ({ ...post, id: String(index) }));
  const browser = { location: new URL("https://example.com/blog.html"), navigator: { connection: { saveData } } };
  const bootstrap = loadBrowserScript("js/blog-bootstrap.js", {
    window: browser,
    document: { head: paginationHead },
    fetch: async () => ({ ok: true, json: async () => ({ results, currentPage: 1 }) }),
  });
  const controller = new AbortController();
  const initial = bootstrap.window.BlogBootstrap.ensure(browser.location.href, { signal: controller.signal });
  await initial.promise;
  const prewarmed = [...paginationPreloadNodes];
  assert.equal(prewarmed.length, saveData ? 1 : 3);
  const resolved = [], srcSets = [];
  const elements = Object.fromEntries(["blogFilters", "blogSearch", "blogGrid", "emptyState", "pagination"].map(id => [id, new FakeElement()]));
  let blog;
  loadBrowserScript("js/blog-page.js", {
    window: {
      ...listingContentGlobals, ...browser,
      NotionContentUrl: {
        ...notionContentUrlHelpers,
        resolveCoverImageUrl(...args) { resolved.push(args[0]); return notionContentUrlHelpers.resolveCoverImageUrl(...args); },
        buildCoverImageSrcSet(...args) { srcSets.push(args[0]); return notionContentUrlHelpers.buildCoverImageSrcSet(...args); },
      },
      PageRuntime: { register: (_id, page) => { blog = page; } },
      NotionAPI: {
        getCategories: () => [],
        async queryPosts() {
          if (initial.consumed) return { results, currentPage: 1 };
          initial.consumed = true;
          return initial.promise;
        },
      },
    },
    document: { head: paginationHead, getElementById: id => elements[id] },
  });
  const cleanup = blog.init();
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  assert.deepEqual(resolved, results.slice(1).map(post => post.coverImage), "resolve each nonempty cover just once per render");
  assert.deepEqual(srcSets, results.slice(2).map(post => post.coverImage), "only valid covers need a srcset lookup");
  assert.equal(paginationPreloadNodes.length, prewarmed.length);
  prewarmed.forEach((link, index) => assert.equal(paginationPreloadNodes[index], link, "reuse the consumed bootstrap link itself"));
  const images = elements.blogGrid.innerHTML.match(/<img\b[^>]*>/g) || [];
  assert.equal(images.length, 4);
  assert.match(images[0], /alt="First".*loading="eager".*fetchpriority="high"/);
  assert.ok(images.slice(1).every(image => image.includes('fetchpriority="auto"')));
  assert.equal(images.filter(image => image.includes('loading="eager"')).length, saveData ? 1 : 3);
  assert.doesNotMatch(images.at(-1), /srcset|api\/cover/, "unsigned HTTPS covers stay direct");
  const [link] = prewarmed;
  const esc = notionContentUtilsHelpers.escapeHtml;
  assert.ok(images[0].includes(`src="${esc(link.href)}" srcset="${esc(link.imageSrcset)}" sizes="${link.imageSizes}"`));
  assert.equal(link.getAttribute("imagesizes"), link.imageSizes);
  assert.equal(new URL(link.href, browser.location).searchParams.get("sig"), signature);
  const landscape = link.imageSizes.split(", ").find(rule => Number(rule.match(/max-width: (\d+)px/)?.[1]) >= 844);
  assert.equal(landscape, "(max-width: 960px) and (max-height: 500px) and (any-pointer: coarse) 232px");
  const slot = parseInt(landscape.split(" ").at(-1), 10);
  const widths = link.imageSrcset.split(", ").map(src => parseInt(src.split(" ").at(-1), 10));
  assert.deepEqual([1, 2, 3].map(dpr => widths.find(width => width >= slot * dpr)), [320, 640, 960], "landscape DPR candidate thresholds");

  const nextSignature = "b".repeat(43);
  results = [results[4], { ...results[2], coverImageSignature: nextSignature }];
  elements.blogFilters.dispatch("click", { target: { closest: () => ({ dataset: { view: "all" } }) } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(paginationPreloadNodes.length, saveData ? 1 : 2);
  assert.equal(paginationPreloadNodes.includes(link), false, "a rotated signature must not retain the stale link");
  if (!saveData) assert.equal(paginationPreloadNodes[0], prewarmed[1], "promote a reused secondary cover without recreating it");
  assert.equal(paginationPreloadNodes[0].fetchPriority, "high");
  assert.ok(elements.blogGrid.innerHTML.includes(`sig=${nextSignature}`));
  cleanup();
  assert.equal(paginationPreloadNodes.length, 0);
}

const legacyBookmarkRegisteredPages = new Map();
const legacyBookmarkFiltersEl = new FakeElement();
const legacyBookmarkSearchEl = new FakeElement();
const legacyBookmarkGridEl = new FakeElement();
const legacyBookmarkEmptyEl = new FakeElement();
const legacyBookmarkPaginationEl = new FakeElement();
const legacyBookmarkStatusEl = new FakeElement();
const legacyBookmarkTitleEl = new FakeElement();
const legacyBookmarkOverviewAction = {
  classList: createClassList(),
  dataset: { nav: "overview" },
  querySelector: (selector) => (selector === "span" ? { textContent: "鎬昏" } : null),
};
const legacyBookmarkAction = {
  classList: createClassList(),
  dataset: { nav: "bookmarks" },
  querySelector: (selector) => (selector === "span" ? { textContent: "鏀惰棌" } : null),
};
const legacyBookmarkLocation = new URL("https://example.com/blog.html?category=%E6%94%B6%E8%97%8F&search=Alpha&page=2");
const legacyBookmarkHistory = {
  pushCalls: [],
  replaceCalls: [],
  pushState(state, title, nextUrl) {
    this.pushCalls.push(String(nextUrl));
    legacyBookmarkLocation.href = new URL(String(nextUrl), legacyBookmarkLocation.href).href;
  },
  replaceState(state, title, nextUrl) {
    this.replaceCalls.push(String(nextUrl));
    legacyBookmarkLocation.href = new URL(String(nextUrl), legacyBookmarkLocation.href).href;
  },
};
loadBrowserScript("js/blog-page.js", {
  window: {
    location: legacyBookmarkLocation,
    history: legacyBookmarkHistory,
    scrollTo: () => {},
    ...listingContentGlobals,
    NotionAPI: {
      escapeHtml: (value) => String(value ?? ""),
      getCategoryColor: () => ({ bg: "#000", color: "#fff", border: "#222" }),
      getCategories: () => [
        { name: "All", emoji: "📚" },
        { name: "Tech", emoji: "🧠" },
      ],
      getPageSize: () => 9,
      queryPosts: async () => ({
        results: [],
        total: 0,
        totalPages: 1,
        currentPage: 1,
      }),
    },
    PageRuntime: {
      register(pageId, pageModule) {
        legacyBookmarkRegisteredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: () => {},
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  },
  document: {
    getElementById(id) {
      return {
        blogFilters: legacyBookmarkFiltersEl,
        blogSearch: legacyBookmarkSearchEl,
        blogGrid: legacyBookmarkGridEl,
        emptyState: legacyBookmarkEmptyEl,
        pagination: legacyBookmarkPaginationEl,
        blogStatus: legacyBookmarkStatusEl,
      }[id] || null;
    },
    querySelector(selector) {
      return selector === ".page-title" ? legacyBookmarkTitleEl : null;
    },
    querySelectorAll(selector) {
      return selector === ".top-actions .action-btn"
        ? [legacyBookmarkOverviewAction, legacyBookmarkAction]
        : [];
    },
    createElement() {
      return new FakeElement();
    },
  },
});
const legacyBookmarkCleanup = legacyBookmarkRegisteredPages.get("blog")?.init?.();
await Promise.resolve();
assert.equal(
  legacyBookmarkHistory.replaceCalls.at(0),
  "/blog.html#bookmarks?search=Alpha&page=2",
  "blog page should normalize legacy bookmark query routes onto the hash-only bookmark view URL",
);
legacyBookmarkCleanup?.();
const emptyBookmarkQueryRegisteredPages = new Map();
const emptyBookmarkQueryFiltersEl = new FakeElement();
const emptyBookmarkQuerySearchEl = new FakeElement();
const emptyBookmarkQueryGridEl = new FakeElement();
const emptyBookmarkQueryEmptyEl = new FakeElement();
const emptyBookmarkQueryPaginationEl = new FakeElement();
const emptyBookmarkQueryStatusEl = new FakeElement();
const emptyBookmarkQueryTitleEl = new FakeElement();
const emptyBookmarkQueryLocation = new URL("https://example.com/blog.html?category=&search=&page=#bookmarks");
const emptyBookmarkQueryHistory = {
  pushCalls: [],
  replaceCalls: [],
  pushState(state, title, nextUrl) {
    this.pushCalls.push(String(nextUrl));
    emptyBookmarkQueryLocation.href = new URL(String(nextUrl), emptyBookmarkQueryLocation.href).href;
  },
  replaceState(state, title, nextUrl) {
    this.replaceCalls.push(String(nextUrl));
    emptyBookmarkQueryLocation.href = new URL(String(nextUrl), emptyBookmarkQueryLocation.href).href;
  },
};
loadBrowserScript("js/blog-page.js", {
  window: {
    location: emptyBookmarkQueryLocation,
    history: emptyBookmarkQueryHistory,
    scrollTo: () => {},
    ...listingContentGlobals,
    BookmarkManager: {
      getAll: () => [],
      isBookmarked: () => false,
      toggleById: () => null,
      hasLegacyMetadata: () => false,
    },
    PageRuntime: {
      register(pageId, pageModule) {
        emptyBookmarkQueryRegisteredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: () => {},
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  },
  document: {
    getElementById(id) {
      return {
        blogFilters: emptyBookmarkQueryFiltersEl,
        blogSearch: emptyBookmarkQuerySearchEl,
        blogGrid: emptyBookmarkQueryGridEl,
        emptyState: emptyBookmarkQueryEmptyEl,
        pagination: emptyBookmarkQueryPaginationEl,
        blogStatus: emptyBookmarkQueryStatusEl,
      }[id] || null;
    },
    querySelector(selector) {
      return selector === ".page-title" ? emptyBookmarkQueryTitleEl : null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return new FakeElement();
    },
  },
});
const emptyBookmarkQueryCleanup = emptyBookmarkQueryRegisteredPages.get("blog")?.init?.();
await Promise.resolve();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
  emptyBookmarkQueryHistory.replaceCalls.at(0),
  "/blog.html#bookmarks",
  "blog page should remove empty query params when normalizing bookmark hash routes",
);
emptyBookmarkQueryCleanup?.();
const bookmarkHashRegisteredPages = new Map();
const bookmarkHashFiltersEl = new FakeElement();
const bookmarkHashSearchEl = new FakeElement();
const bookmarkHashGridEl = new FakeElement();
const bookmarkHashEmptyEl = new FakeElement();
const bookmarkHashPaginationEl = new FakeElement();
const bookmarkHashStatusEl = new FakeElement();
const bookmarkHashTitleEl = new FakeElement();
const bookmarkHashHandlers = new Set();
const bookmarkHashUpdateHandlers = new Set();
const bookmarkHashOverviewAction = {
  classList: createClassList(),
  dataset: { nav: "overview" },
  querySelector: (selector) => (selector === "span" ? { textContent: "鎬昏" } : null),
};
const bookmarkHashAction = {
  classList: createClassList(),
  dataset: { nav: "bookmarks" },
  querySelector: (selector) => (selector === "span" ? { textContent: "鏀惰棌" } : null),
};
const bookmarkHashLocation = new URL("https://example.com/blog.html#bookmarks?search=TypeScript%20%20Testing&page=3");
const bookmarkHashHistory = {
  pushCalls: [],
  replaceCalls: [],
  pushState(state, title, nextUrl) {
    this.pushCalls.push(String(nextUrl));
    bookmarkHashLocation.href = new URL(String(nextUrl), bookmarkHashLocation.href).href;
  },
  replaceState(state, title, nextUrl) {
    this.replaceCalls.push(String(nextUrl));
    bookmarkHashLocation.href = new URL(String(nextUrl), bookmarkHashLocation.href).href;
  },
};
let bookmarkHashEntries = [{
  id: "bookmark-hit",
  title: "Bookmark hit",
  excerpt: "Local only",
  category: "",
  date: "",
  readTime: "",
  coverImage: null,
  coverEmoji: "馃摑",
  coverGradient: "linear-gradient(135deg, #111111, #222222)",
  tags: ["TypeScript", "Testing"],
}];
loadBrowserScript("js/blog-page.js", {
  window: {
    location: bookmarkHashLocation,
    history: bookmarkHashHistory,
    scrollTo: () => {},
    ...listingContentGlobals,
    BookmarkManager: {
      getAll: () => bookmarkHashEntries,
      isBookmarked: () => true,
      toggleById: () => true,
      hasLegacyMetadata: () => false,
    },
    PageRuntime: {
      register(pageId, pageModule) {
        bookmarkHashRegisteredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: () => {},
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    addEventListener(type, handler) {
      if (type === "hashchange") {
        bookmarkHashHandlers.add(handler);
      } else if (type === "bookmarks:updated") {
        bookmarkHashUpdateHandlers.add(handler);
      }
    },
    removeEventListener(type, handler) {
      if (type === "hashchange") {
        bookmarkHashHandlers.delete(handler);
      } else if (type === "bookmarks:updated") {
        bookmarkHashUpdateHandlers.delete(handler);
      }
    },
  },
  document: {
    getElementById(id) {
      return {
        blogFilters: bookmarkHashFiltersEl,
        blogSearch: bookmarkHashSearchEl,
        blogGrid: bookmarkHashGridEl,
        emptyState: bookmarkHashEmptyEl,
        pagination: bookmarkHashPaginationEl,
        blogStatus: bookmarkHashStatusEl,
      }[id] || null;
    },
    querySelector(selector) {
      return selector === ".page-title" ? bookmarkHashTitleEl : null;
    },
    querySelectorAll(selector) {
      return selector === ".top-actions .action-btn"
        ? [bookmarkHashOverviewAction, bookmarkHashAction]
        : [];
    },
    createElement() {
      return new FakeElement();
    },
  },
});
const bookmarkHashCleanup = bookmarkHashRegisteredPages.get("blog")?.init?.();
await Promise.resolve();
assert.equal(
  bookmarkHashHistory.replaceCalls.at(0),
  "/blog.html#bookmarks?search=TypeScript++Testing&page=3",
  "blog page should preserve bookmark search and page params when it falls back to its local bookmark hash URL builder",
);
assert.ok(
  bookmarkHashGridEl.innerHTML.includes("Bookmark hit"),
  "blog page should keep bookmark search matches when the query contains extra whitespace",
);
bookmarkHashEntries = [];
bookmarkHashUpdateHandlers.forEach((handler) => handler());
await Promise.resolve();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.ok(
  !bookmarkHashGridEl.innerHTML.includes("Bookmark hit"),
  "blog page should refresh the local bookmark view after cross-tab bookmark updates",
);
bookmarkHashLocation.hash = "";
bookmarkHashHandlers.forEach((handler) => handler());
assert.equal(
  bookmarkHashHistory.replaceCalls.at(-1),
  "/blog.html#bookmarks?search=TypeScript++Testing",
  "blog page should keep the local bookmark view pinned to the bookmark hash route when the remote source is unavailable",
);
bookmarkHashCleanup?.();
assert.equal(
  bookmarkHashUpdateHandlers.size,
  0,
  "blog page should remove cross-tab bookmark listeners during cleanup",
);

const abortRegisteredPages = new Map();
const abortFiltersEl = new FakeElement();
const abortSearchEl = new FakeElement();
const abortGridEl = new FakeElement();
const abortEmptyEl = new FakeElement();
const abortPaginationEl = new FakeElement();
const abortStatusEl = new FakeElement();
const abortLocation = new URL("https://example.com/blog.html");
const abortSignals = [];
loadBrowserScript("js/blog-page.js", {
  window: {
    location: abortLocation,
    history: {
      pushState() {},
      replaceState() {},
    },
    scrollTo: () => {},
    ...listingContentGlobals,
    NotionAPI: {
      escapeHtml: (value) => String(value ?? ""),
      getCategoryColor: () => ({ bg: "#000", color: "#fff", border: "#222" }),
      getCategories: () => [
        { name: allCategory, emoji: "📚" },
        { name: "Tech", emoji: "🧠" },
      ],
      getPageSize: () => 9,
      queryPosts(query, { signal } = {}) {
        abortSignals.push(signal);
        return new Promise(() => {});
      },
    },
    PageRuntime: {
      register(pageId, pageModule) {
        abortRegisteredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: () => {},
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  },
  document: {
    getElementById(id) {
      return {
        blogFilters: abortFiltersEl,
        blogSearch: abortSearchEl,
        blogGrid: abortGridEl,
        emptyState: abortEmptyEl,
        pagination: abortPaginationEl,
        blogStatus: abortStatusEl,
      }[id] || null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => new FakeElement(),
  },
});
const abortCleanup = abortRegisteredPages.get("blog")?.init?.();
assert.equal(abortSignals.length, 1, "blog page should start its initial remote request immediately");
assert.equal(abortSignals[0]?.aborted, false, "blog page should pass a live AbortSignal to NotionAPI");
abortFiltersEl.dispatch("click", {
  target: {
    dataset: { category: "Tech" },
    closest(selector) {
      return selector === ".filter-btn" ? this : null;
    },
  },
});
assert.equal(abortSignals.length, 2, "blog page should start a replacement request after filter changes");
assert.equal(abortSignals[0]?.aborted, true, "blog page should abort the stale listing request");
assert.equal(abortSignals[1]?.aborted, false, "blog page should keep the replacement request active");
abortCleanup?.();
assert.equal(abortSignals[1]?.aborted, true, "blog page cleanup should abort the active listing request");

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map();

  return {
    setTimeout(callback, delay = 0) {
      const id = nextId;
      nextId += 1;
      tasks.set(id, { callback, dueAt: now + Math.max(0, Number(delay) || 0) });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    advanceBy(duration) {
      const target = now + duration;
      while (true) {
        const nextTask = Array.from(tasks.entries())
          .filter(([, task]) => task.dueAt <= target)
          .sort((left, right) => left[1].dueAt - right[1].dueAt || left[0] - right[0])[0];
        if (!nextTask) break;
        const [id, task] = nextTask;
        tasks.delete(id);
        now = task.dueAt;
        task.callback();
      }
      now = target;
    },
  };
}

function createBookmarkHydrationPageHarness(bookmarkManager, clock) {
  const pages = new Map();
  const handlers = new Map();
  const location = new URL("https://example.com/blog.html#bookmarks");
  const elements = {
    blogFilters: new FakeElement(),
    blogSearch: new FakeElement(),
    blogGrid: new FakeElement(),
    emptyState: new FakeElement(),
    pagination: new FakeElement(),
    blogStatus: new FakeElement(),
  };

  loadBrowserScript("js/blog-page.js", {
    window: {
      location,
      history: {
        pushState() {},
        replaceState() {},
      },
      scrollTo: () => {},
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      NotionAPI: {
        getCategories: () => [{ name: allCategory }],
        queryPosts: async () => ({ results: [], currentPage: 1 }),
      },
      ...listingContentGlobals,
      BookmarkManager: {
        getAll: () => [],
        isBookmarked: () => false,
        toggleById: () => null,
        ...bookmarkManager,
      },
      PageRuntime: {
        register(pageId, pageModule) {
          pages.set(pageId, pageModule);
        },
      },
      updateSeoMeta: () => {},
      UIEffects: { initBlogCardReveal: () => null },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      addEventListener(type, handler) {
        if (!handlers.has(type)) handlers.set(type, new Set());
        handlers.get(type).add(handler);
      },
      removeEventListener(type, handler) {
        handlers.get(type)?.delete(handler);
      },
    },
    document: {
      getElementById: (id) => elements[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => new FakeElement(),
    },
    globals: {
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    },
  });

  const cleanup = pages.get("blog")?.init?.();
  return {
    cleanup,
    location,
    dispatch(type) {
      handlers.get(type)?.forEach((handler) => handler());
    },
    listenerCount(type) {
      return handlers.get(type)?.size || 0;
    },
  };
}

async function flushBookmarkHydrationTasks() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const retryBookmarkEntry = {
  id: "bookmark-hydration-retry",
  title: "Retry bookmark hydration",
  excerpt: "Keep retryable metadata refreshes live.",
  category: "Tech",
  date: "2026-07-17",
  readTime: "1 min",
  coverImage: null,
  coverEmoji: "📝",
  coverGradient: "linear-gradient(135deg, #111111, #222222)",
  tags: [],
};

const lifetimeSignals = [];
const lifetime = createBookmarkHydrationPageHarness({
  getAll: () => [retryBookmarkEntry],
  hasStaleMetadata: () => true,
  hydrateMissingMetadata({ signal }) {
    lifetimeSignals.push(signal);
    return new Promise(() => {});
  },
}, createFakeClock());
await flushBookmarkHydrationTasks();
lifetime.location.hash = "";
lifetime.dispatch("hashchange");
assert.equal(lifetimeSignals[0].aborted, true, "leaving bookmarks must abort the current batch");
lifetime.location.hash = "bookmarks";
lifetime.dispatch("hashchange");
await flushBookmarkHydrationTasks();
assert.equal(lifetimeSignals[1].aborted, false, "a new visit must not join a cancelled batch");
lifetime.cleanup();
assert.equal(lifetimeSignals[1].aborted, true, "page disposal must abort hydration");

const batches = [];
const scopedClock = createFakeClock();
const scoped = createBookmarkHydrationPageHarness({
  getAll: () => Array.from({ length: 30 }, (_, i) => ({ ...retryBookmarkEntry, id: String(i), title: `Item ${i}` })),
  hasStaleMetadata: ids => !ids.has("29"),
  hydrateMissingMetadata({ ids, signal }) {
    batches.push({ ids: [...ids], signal });
    return new Promise(() => {});
  },
}, scopedClock);
await flushBookmarkHydrationTasks();
assert.deepEqual(batches[0].ids, Array.from({ length: 9 }, (_, i) => String(i)));
scoped.location.hash = "bookmarks?page=2";
scoped.dispatch("hashchange");
await flushBookmarkHydrationTasks();
assert.equal(batches[0].signal.aborted, true);
assert.deepEqual(batches[1].ids, Array.from({ length: 9 }, (_, i) => String(i + 9)));
scoped.location.hash = "bookmarks?search=Item%2017";
scoped.dispatch("hashchange");
await flushBookmarkHydrationTasks();
assert.equal(batches[1].signal.aborted, true);
assert.deepEqual(batches[2].ids, ["17"]);
scoped.location.hash = "bookmarks?search=Item%2029";
scoped.dispatch("hashchange");
await flushBookmarkHydrationTasks();
scopedClock.advanceBy(60_000);
scoped.dispatch("online");
await flushBookmarkHydrationTasks();
assert.equal(batches[2].signal.aborted, true);
assert.equal(batches.length, 3, "invisible stale bookmarks must not trigger retries");
scoped.cleanup();

const quotaClock = createFakeClock();
let quotaAttempts = 0;
const quotaStorage = createStorageMock({
  ["bookmarked_post:" + retryBookmarkEntry.id]: JSON.stringify({ ...retryBookmarkEntry, timestamp: 1 }),
});
quotaStorage.setItem = () => {
  quotaAttempts++;
  throw new DOMException("Storage full", "QuotaExceededError");
};
const quotaManager = loadBrowserScript("js/bookmark.js", {
  localStorage: quotaStorage,
  window: { NotionAPI: { getPostSummary: () => retryBookmarkEntry } },
  globals: { console: { ...console, debug() {} } },
}).window.BookmarkManager;
const quotaHarness = createBookmarkHydrationPageHarness(quotaManager, quotaClock);
await flushBookmarkHydrationTasks();
for (let i = 0; i < 9; i++) {
  quotaClock.advanceBy(60_000);
  await flushBookmarkHydrationTasks();
}
assert.equal(quotaAttempts, 6, "failed metadata writes should stop after the bounded retry schedule");
quotaHarness.cleanup();

const onlineRetryClock = createFakeClock();
let onlineRetryIsStale = true;
let onlineRetryCalls = 0;
const onlineRetryHarness = createBookmarkHydrationPageHarness({
  getAll: () => [retryBookmarkEntry],
  hasStaleMetadata: () => onlineRetryIsStale,
  async hydrateMissingMetadata() {
    onlineRetryCalls += 1;
    if (onlineRetryCalls === 1) return false;
    onlineRetryIsStale = false;
    return true;
  },
}, onlineRetryClock);
await flushBookmarkHydrationTasks();
assert.equal(onlineRetryCalls, 1, "bookmark metadata hydration should make one initial attempt");
onlineRetryHarness.dispatch("online");
await flushBookmarkHydrationTasks();
assert.equal(
  onlineRetryCalls,
  2,
  "an online event should immediately retry a failed bookmark hydration without reloading the page",
);
onlineRetryHarness.dispatch("online");
await flushBookmarkHydrationTasks();
assert.equal(
  onlineRetryCalls,
  2,
  "online events should not refresh bookmark metadata again after every stale entry has recovered",
);
onlineRetryHarness.cleanup?.();
assert.equal(
  onlineRetryHarness.listenerCount("online"),
  0,
  "blog page cleanup should remove the bookmark hydration online listener",
);

const partialRetryClock = createFakeClock();
let partialRetryIsStale = true;
let partialRetryCalls = 0;
const partialRetryHarness = createBookmarkHydrationPageHarness({
  getAll: () => [retryBookmarkEntry],
  hasStaleMetadata: () => partialRetryIsStale,
  async hydrateMissingMetadata() {
    partialRetryCalls += 1;
    if (partialRetryCalls === 1) return true;
    partialRetryIsStale = false;
    return true;
  },
}, partialRetryClock);
await flushBookmarkHydrationTasks();
assert.equal(
  partialRetryCalls,
  1,
  "a partial hydration should re-render without immediately starting a request loop",
);
partialRetryClock.advanceBy(4_999);
await flushBookmarkHydrationTasks();
assert.equal(partialRetryCalls, 1, "partial hydration retries should honor their bounded backoff");
partialRetryClock.advanceBy(1);
await flushBookmarkHydrationTasks();
assert.equal(
  partialRetryCalls,
  2,
  "remaining stale bookmarks should retry after the initial backoff window",
);
partialRetryClock.advanceBy(60_000);
await flushBookmarkHydrationTasks();
assert.equal(
  partialRetryCalls,
  2,
  "successful retry completion should cancel further automatic hydration attempts",
);
partialRetryHarness.cleanup?.();

const bookmarkToggleClock = createFakeClock();
const bookmarkToggleRegisteredPages = new Map();
const bookmarkToggleFiltersEl = new FakeElement();
const bookmarkToggleSearchEl = new FakeElement();
const bookmarkToggleGridEl = new FakeElement();
const bookmarkToggleEmptyEl = new FakeElement();
const bookmarkTogglePaginationEl = new FakeElement();
const bookmarkToggleStatusEl = new FakeElement();
const bookmarkToggleHandlers = new Set();
const bookmarkToggleLocation = new URL("https://example.com/blog.html#bookmarks");
const bookmarkToggleEntry = {
  id: "bookmark-animation-post",
  title: "Bookmark animation",
  excerpt: "Wait for the button animation before removing this card.",
  category: "Tech",
  date: "2026-07-17",
  readTime: "1 min",
  coverImage: null,
  coverEmoji: "📝",
  coverGradient: "linear-gradient(135deg, #111111, #222222)",
  tags: [],
};
let bookmarkToggleEntries = [bookmarkToggleEntry];
let bookmarkToggleReadCount = 0;
const bookmarkToggleManager = {
  getAll() {
    bookmarkToggleReadCount += 1;
    return bookmarkToggleEntries;
  },
  isBookmarked: (postId) => bookmarkToggleEntries.some((entry) => entry.id === postId),
  toggleById(postId, displayed) {
    assert.equal(displayed, true, "the action should reflect the pressed state the user saw");
    const wasBookmarked = this.isBookmarked(postId);
    bookmarkToggleEntries = bookmarkToggleEntries.filter((entry) => entry.id !== postId);
    bookmarkToggleHandlers.forEach((handler) => handler());
    return !wasBookmarked;
  },
  hasLegacyMetadata: () => false,
};
loadBrowserScript("js/blog-page.js", {
  window: {
    location: bookmarkToggleLocation,
    history: {
      pushState() {},
      replaceState() {},
    },
    scrollTo: () => {},
    setTimeout: bookmarkToggleClock.setTimeout,
    clearTimeout: bookmarkToggleClock.clearTimeout,
    ...listingContentGlobals,
    BookmarkManager: bookmarkToggleManager,
    PageRuntime: {
      register(pageId, pageModule) {
        bookmarkToggleRegisteredPages.set(pageId, pageModule);
      },
    },
    updateSeoMeta: () => {},
    UIEffects: { initBlogCardReveal: () => null },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    addEventListener(type, handler) {
      if (type === "bookmarks:updated") bookmarkToggleHandlers.add(handler);
    },
    removeEventListener(type, handler) {
      if (type === "bookmarks:updated") bookmarkToggleHandlers.delete(handler);
    },
  },
  document: {
    getElementById(id) {
      return {
        blogFilters: bookmarkToggleFiltersEl,
        blogSearch: bookmarkToggleSearchEl,
        blogGrid: bookmarkToggleGridEl,
        emptyState: bookmarkToggleEmptyEl,
        pagination: bookmarkTogglePaginationEl,
        blogStatus: bookmarkToggleStatusEl,
      }[id] || null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => new FakeElement(),
  },
  globals: {
    setTimeout: bookmarkToggleClock.setTimeout,
    clearTimeout: bookmarkToggleClock.clearTimeout,
  },
});
const bookmarkToggleCleanup = bookmarkToggleRegisteredPages.get("blog")?.init?.();
await Promise.resolve();
await Promise.resolve();
const bookmarkReadsAfterInitialRender = bookmarkToggleReadCount;
const bookmarkButton = {
  classList: createClassList(),
  dataset: {
    bookmarkId: "bookmark-animation-post",
    bookmarkTitle: "Bookmark animation",
  },
  offsetWidth: 24,
  getAttribute: key => key === "aria-pressed" ? "true" : null,
  closest(selector) {
    return selector === ".card-bookmark-btn" ? this : null;
  },
  setAttribute() {},
};
bookmarkToggleGridEl.dispatch("click", {
  target: bookmarkButton,
  preventDefault() {},
  stopPropagation() {},
});
assert.equal(
  bookmarkToggleReadCount,
  bookmarkReadsAfterInitialRender,
  "bookmark view should suppress its own synchronous update event until the removal animation ends",
);
bookmarkToggleClock.advanceBy(299);
await Promise.resolve();
assert.equal(
  bookmarkToggleReadCount,
  bookmarkReadsAfterInitialRender,
  "bookmark view should keep the removed card mounted for the full animation window",
);
bookmarkToggleClock.advanceBy(1);
await Promise.resolve();
assert.equal(
  bookmarkToggleReadCount,
  bookmarkReadsAfterInitialRender + 1,
  "bookmark view should render exactly once after the removal animation",
);

bookmarkToggleEntries = [bookmarkToggleEntry];
bookmarkToggleGridEl.dispatch("click", {
  target: bookmarkButton,
  preventDefault() {},
  stopPropagation() {},
});
const bookmarkReadsBeforeCleanup = bookmarkToggleReadCount;
bookmarkToggleCleanup?.();
bookmarkToggleClock.advanceBy(300);
await Promise.resolve();
assert.equal(
  bookmarkToggleReadCount,
  bookmarkReadsBeforeCleanup,
  "blog page cleanup should cancel delayed bookmark renders",
);

async function renderBlogFailureGuidance(errorToThrow) {
  const failurePages = new Map();
  const failureEmptyEl = new FakeElement();
  loadBrowserScript("js/blog-page.js", {
    window: {
      location: new URL("https://example.com/blog.html"),
      history: { pushState() {}, replaceState() {} },
      scrollTo: () => {},
      ...listingContentGlobals,
      NotionAPI: {
        escapeHtml: (value) => String(value ?? ""),
        getCategoryColor: () => ({ bg: "#000", color: "#fff", border: "#222" }),
        getCategories: () => [{ name: allCategory, emoji: "📚" }],
        getPageSize: () => 9,
        queryPosts: async () => { throw errorToThrow; },
      },
      PageRuntime: {
        register(pageId, pageModule) { failurePages.set(pageId, pageModule); },
      },
      updateSeoMeta: () => {},
      UIEffects: { initBlogCardReveal: () => null },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    },
    document: {
      getElementById(id) {
        return {
          blogFilters: new FakeElement(),
          blogSearch: new FakeElement(),
          blogGrid: new FakeElement(),
          emptyState: failureEmptyEl,
          pagination: new FakeElement(),
          blogStatus: new FakeElement(),
        }[id] || null;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => new FakeElement(),
    },
    globals: {
      console: { ...console, error() {} },
    },
  });
  const cleanup = failurePages.get("blog")?.init?.();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  cleanup?.();
  return failureEmptyEl.innerHTML;
}

const redactedObjectNotFoundHtml = await renderBlogFailureGuidance(
  Object.assign(new Error("HTTP 500"), { status: 500, notionCode: "object_not_found" }),
);
assert.ok(
  redactedObjectNotFoundHtml.includes("NOTION_DATABASE_ID 无效"),
  "blog page should surface database guidance when production returns HTTP 500 with notionCode object_not_found",
);
const genericServerErrorHtml = await renderBlogFailureGuidance(
  Object.assign(new Error("HTTP 500"), { status: 500 }),
);
assert.ok(
  genericServerErrorHtml.includes("内容服务暂时不可用，请稍后重试。"),
  "blog page should surface generic service unavailability for HTTP 500 errors without object_not_found",
);
const databaseNotFound404Html = await renderBlogFailureGuidance(
  Object.assign(new Error("Could not find database"), { status: 404, detail: "Could not find database" }),
);
assert.ok(
  databaseNotFound404Html.includes("NOTION_DATABASE_ID 无效"),
  "blog page should surface database guidance for HTTP 404 database lookup errors",
);

}
