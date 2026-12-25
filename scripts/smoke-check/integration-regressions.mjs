import vm from "node:vm";
import { EventEmitter } from "node:events";
import * as parse5 from "parse5";
import {
  assert,
  createApiResponseRecorder,
  createJsonResponse,
  createStorageMock,
  FakeElement,
  loadBrowserScript,
  loadCommonJsModule,
  read,
  withEnvOverrides,
} from "./harness.mjs";
import { createSpaRouterHarness, createRouteDocument } from "./spa-router.mjs";

const postId = "0123456789abcdef0123456789abcdef";
const signature = "s".repeat(43);
const post = {
  id: postId,
  title: "Integration article",
  category: "Tech",
  categoryLabel: "工程实践",
  categoryColor: { bg: "#102030", color: "#aabbcc", border: "#445566" },
  date: "2020-01-01",
  updatedAt: "2026-10-15T00:00:00.000Z",
  coverImage: "https://assets.example.com/cover.png",
  coverImageSignature: signature,
  tags: [],
  content: [{ type: "paragraph", text: "Article SSR sentinel" }],
};

// Load the actual foundations and clients in one browser global. This catches
// missing wiring that isolated modules with mocked SiteUtils cannot detect.
function createContentBrowser({
  sessionStorage = createStorageMock(),
  localStorage = createStorageMock(),
  fullArticle = false,
  clock = Date,
  fetch = async () => createJsonResponse({ results: [], currentPage: 1, totalPages: 1, total: 0 }),
} = {}) {
  const browser = {
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout, console,
    sessionStorage, localStorage, fetch, Date: clock,
    location: new URL("https://example.com/blog.html"),
    innerWidth: 1280,
    navigator: {},
    CSS: { escape: String },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    CustomEvent: class {
      constructor(type, options) { this.type = type; this.detail = options?.detail; }
    },
    document: {
      querySelector: () => null,
      body: { dataset: { page: "blog" } },
      documentElement: { clientWidth: 1280, classList: { toggle() {} } },
    },
  };
  browser.window = browser;
  const context = vm.createContext(browser);
  const files = [
    "js/notion-content-shared.js", "js/site-utils.js",
    "js/notion-content-utils.js", "js/notion-content-url.js",
    ...(fullArticle ? ["js/notion-article-renderer.js", "js/notion-content.js"] : []),
    "js/notion-api.js", "js/bookmark.js",
  ];
  files.forEach((file) => vm.runInContext(read(file), context, { filename: file }));
  return browser;
}

async function checkBookmarkModuleComposition() {
  for (const fullArticle of [false, true]) {
    const browser = createContentBrowser({ fullArticle });
    browser.BookmarkManager.toggle(post);
    const saved = browser.BookmarkManager.getAll()[0];
    assert.equal(saved.coverImageSignature, signature, "listing and article entry points must preserve the actual cover signature");
    assert.equal(saved.categoryLabel, post.categoryLabel);
    assert.equal(JSON.stringify(saved.categoryColor), JSON.stringify(post.categoryColor));
    assert.match(browser.SiteUtils.resolveCoverImageUrl(saved.coverImage, { signature }), /\/api\/cover\?/);
    assert.match(browser.SiteUtils.buildCoverImageSrcSet(saved.coverImage, { signature }), /\/api\/cover\?/);
  }

  const sessionStorage = createStorageMock();
  const localStorage = createStorageMock();
  const completePost = {
    ...post,
    title: "T".repeat(200),
    excerpt: "E".repeat(400),
    tags: Array.from({ length: 12 }, (_, index) => `Tag ${index}`),
    coverImage: `${post.coverImage}?X-Amz-Signature=fixture&X-Amz-Expires=3600`,
  };
  const first = createContentBrowser({
    sessionStorage, localStorage,
    fetch: async () => createJsonResponse({ results: [completePost], currentPage: 1, totalPages: 1, total: 1 }),
  });
  await first.NotionAPI.queryPosts();
  first.BookmarkManager.toggle(completePost);
  let reloadFetches = 0;
  const reloaded = createContentBrowser({
    sessionStorage, localStorage,
    fetch: async () => { reloadFetches += 1; return createJsonResponse(completePost); },
  });
  assert.equal(reloaded.BookmarkManager.toggleById(completePost.id), false);
  assert.equal(reloaded.BookmarkManager.toggleById(completePost.id), true);
  const restored = reloaded.BookmarkManager.getAll()[0];
  for (const key of ["title", "excerpt", "coverImage", "coverImageSignature", "tags", "categoryLabel", "categoryColor", "updatedAt"]) {
    assert.equal(JSON.stringify(restored[key]), JSON.stringify(completePost[key]), `rapid re-add must preserve full ${key}`);
  }
  assert.equal(reloaded.NotionAPI.getPostSummary(postId).isPartial, true);
  assert.equal(reloaded.BookmarkManager.getDisplayEntries()[0].coverImage, completePost.coverImage);
  assert.equal(await reloaded.BookmarkManager.hydrateMissingMetadata(), false);
  assert.equal(reloadFetches, 0, "fresh bookmarks must not refetch or overwrite their complete metadata after reload");
  let persisted = JSON.parse(localStorage.getItem("bookmarked_post:" + completePost.id));
  assert.equal(persisted.coverImage, completePost.coverImage);
  assert.equal(persisted.title, completePost.title);
  assert.equal(persisted.tags.length, 12);

  const partialOnly = createContentBrowser({
    sessionStorage,
    fetch: async () => createJsonResponse(completePost),
  });
  assert.equal(partialOnly.BookmarkManager.toggleById(completePost.id), true);
  assert.equal(partialOnly.BookmarkManager.hasStaleMetadata(), true, "a compact session summary must remain marked for hydration");
  assert.equal(await partialOnly.BookmarkManager.hydrateMissingMetadata(), true);
  assert.equal(partialOnly.BookmarkManager.getAll()[0].title, completePost.title);

  // Repair records saved by the previous generation, even if that generation
  // recently persisted an omitted cover as null. Never use the compact cache
  // as a full metadata refresh.
  localStorage.removeItem("bookmarked_post:" + completePost.id);
  localStorage.setItem("bookmarked_posts", JSON.stringify([{
    ...persisted, metadataVersion: 8, coverImage: null, categoryLabel: "", categoryColor: null,
    title: persisted.title.slice(0, 160), excerpt: persisted.excerpt.slice(0, 320), tags: persisted.tags.slice(0, 8),
  }]));
  const migrated = createContentBrowser({
    sessionStorage, localStorage,
    fetch: async () => { reloadFetches += 1; return createJsonResponse(completePost); },
  });
  assert.equal(await migrated.BookmarkManager.hydrateMissingMetadata(), true);
  assert.equal(migrated.BookmarkManager.hasStaleMetadata(), false, "authoritative hydration must complete the metadata migration");
  assert.equal(reloadFetches, 1);
  persisted = createContentBrowser({ localStorage }).BookmarkManager.getAll()[0];
  assert.equal(persisted.coverImage, completePost.coverImage);
  assert.equal(persisted.title, completePost.title);
  assert.equal(persisted.tags.length, 12);
  assert.equal(persisted.categoryLabel, completePost.categoryLabel, "generation 8 records must recover their omitted category label");
  assert.equal(JSON.stringify(persisted.categoryColor), JSON.stringify(completePost.categoryColor));
}

async function checkVisibleBookmarkRefresh() {
  const ids = Array.from({ length: 6 }, (_, i) => String(i + 1).repeat(32));
  const entries = ids.map((id, i) => ({ id, title: "Old " + i, timestamp: 100 - i }));
  const item = id => ({ ...post, id, title: "New " + id });
  const localStorage = createStorageMock({ bookmarked_posts: JSON.stringify(entries) });
  const calls = [];
  const { BookmarkManager: manager, NotionAPI: api } = createContentBrowser({
    localStorage,
    fetch: async url => {
      calls.push(url);
      if (url.startsWith("/api/posts-data")) {
        const hits = url.includes("category=") ? [ids[0]] : ids.slice(1, 3);
        return createJsonResponse({ results: hits.map(item), currentPage: 1, totalPages: 3, total: 6 });
      }
      // Both cache hits and list hits are committed before waiting on the slow detail.
      assert.deepEqual(Array.from(manager.getAll().slice(0, 3), row => row.title), ids.slice(0, 3).map(id => item(id).title));
      return createJsonResponse(item(ids[3]));
    },
  });
  await api.queryPosts({ category: "AI" });
  calls.length = 0;
  const visible = new Set(ids.slice(0, 4));
  assert.equal(await manager.hydrateMissingMetadata({ ids: visible }), true);
  assert.deepEqual(calls, ["/api/posts-data", `/api/post-data?id=${ids[3]}`]);
  assert.equal(manager.hasStaleMetadata(visible), false);
  assert.equal(manager.hasStaleMetadata(), true);
  assert.equal(manager.getAll()[4].title, "Old 4");
  assert.deepEqual(Array.from(manager.getAll(), entry => entry.timestamp), entries.map(entry => entry.timestamp));
  assert.equal(await manager.hydrateMissingMetadata({ ids: visible }), false);
  assert.equal(calls.length, 2);

  for (const mode of ["abort", "offline", "remove"]) {
    const storage = createStorageMock({ bookmarked_posts: JSON.stringify(entries) });
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    const requests = [];
    const tab = createContentBrowser({ localStorage: storage, fetch: (url, { signal }) => {
      requests.push(url);
      started.resolve(signal);
      return response.promise;
    } }).BookmarkManager;
    const task = tab.hydrateMissingMetadata({ ids: visible, signal: controller.signal });
    const requestSignal = await started.promise;
    if (mode === "abort") controller.abort();
    if (mode === "remove") storage.removeItem("migrated_bookmarked_post:" + ids[0]);
    if (mode === "offline") response.reject(new TypeError("offline"));
    else response.resolve(createJsonResponse({ results: ids.map(item), totalPages: 1, currentPage: 1, total: ids.length }));
    assert.equal(await task, mode === "remove");
    assert.deepEqual(requests, ["/api/posts-data"]);
    if (mode === "abort") assert.equal(requestSignal.aborted, true);
    if (mode === "remove") {
      assert.equal(tab.isBookmarked(ids[0]), false);
      assert.equal(storage.getItem("bookmarked_post_metadata:" + ids[0]), null);
    } else {
      assert.equal(tab.hasStaleMetadata(visible), true);
      assert.equal(tab.getAll()[0].title, "Old 0");
    }
  }
}

async function checkCategoryIdentifiers() {
  const names = ["C".repeat(48) + "first", "C".repeat(48) + "second", "L".repeat(128)];
  const browser = createContentBrowser({
    fetch: async () => createJsonResponse({
      results: names.map((category) => ({ ...post, category })),
      categories: names.map((name) => ({ name })),
      currentPage: 1, totalPages: 1, total: 3,
    }),
  });
  const data = await browser.NotionAPI.queryPosts();
  assert.deepEqual(Array.from(data.categories, (category) => category.name), names);
  assert.deepEqual(Array.from(data.results, (entry) => entry.category), names);
}

function checkTablesAndPublicPolicy() {
  const content = loadCommonJsModule("js/notion-content.js");
  const html = content.renderBlocks([{
    type: "table", hasColumnHeader: true, hasRowHeader: true,
    children: [
      { type: "table_row", cells: ["COLUMN_HEADER", "Second"] },
      { type: "table_row", cells: ["ROW_HEADER", "BODY_SENTINEL"] },
      { type: "paragraph", text: "TRAILING_SENTINEL" },
    ],
  }]);
  assert.equal((html.match(/<table /g) || []).length, 1);
  assert.equal((html.match(/<tr>/g) || []).length, 2);
  for (const sentinel of ["COLUMN_HEADER", "ROW_HEADER", "BODY_SENTINEL", "TRAILING_SENTINEL"]) {
    assert.equal(html.split(sentinel).length - 1, 1, `table content should appear once: ${sentinel}`);
  }
  assert.match(html, /<th scope="row">ROW_HEADER<\/th>/);
  assert.match(content.renderBlocks([{ type: "table_row", cells: ["Standalone"] }]), /<td>Standalone<\/td>/);

  const policy = loadCommonJsModule("server/public-policy.js");
  withEnvOverrides({ NOTION_DATABASE_ID: "11111111111111111111111111111111" }, () => {
    const page = { parent: { database_id: process.env.NOTION_DATABASE_ID } };
    const publicAccess = policy.buildPublicAccessPolicyFromDatabase();
    assert.equal(policy.assertPublicPage(page, publicAccess), page);
    for (const flags of [{ archived: true }, { in_trash: true }, { archived: true, in_trash: true }]) {
      assert.throws(() => policy.assertPublicPage({ ...page, ...flags }, publicAccess), (error) => error.status === 404);
    }
  });
}

function checkProgressRestart() {
  const timers = new Set();
  let frame;
  const { window: { PageProgress } } = loadBrowserScript("js/runtime-core.js", {
    window: {
      requestAnimationFrame(callback) { frame = callback; return 1; },
      setTimeout(callback) { timers.add(callback); return callback; },
      setInterval: () => 1,
    },
    globals: { HTMLElement: FakeElement, clearTimeout: id => timers.delete(id), clearInterval() {} },
  });
  PageProgress.start();
  PageProgress.finish();
  frame();
  PageProgress.finish();
  frame();
  assert.equal(timers.size, 1, "repeated finish must leave just one hide timer");
  PageProgress.start();
  assert.equal(timers.size, 0, "old timers must never hide a new navigation");
}

function checkArticleHydration(html) {
  const scripts = Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g));
  const initialJson = scripts.find(([, attrs]) => attrs.includes('id="initialPostData"'))?.[2];
  const serverArticle = JSON.parse(scripts.find(([, attrs]) => attrs.includes('data-structured-data="post-article"'))[2]);
  assert.ok(initialJson, "SSR must emit hydration data");
  const browser = createContentBrowser({
    fetch: () => { assert.fail("SSR hydration must not refetch article JSON"); },
  });
  const elements = new Map(["postSkeleton", "postContent", "postEmpty", "postArticle", "fabBookmark", "initialPostData"]
    .map((id) => [id, new FakeElement()]));
  const content = elements.get("postContent");
  content.innerHTML = "Article SSR sentinel";
  content.childElementCount = 1;
  elements.get("initialPostData").textContent = initialJson;
  browser.HTMLScriptElement = FakeElement;
  browser.document.getElementById = (id) => elements.get(id) || null;
  browser.location = new URL(`https://example.com/posts/${postId}`);
  browser.requestAnimationFrame = () => 0;
  let page;
  let clientArticle = serverArticle;
  browser.loadPostRenderer = () => assert.fail("SSR hydration must not request rendering modules");
  browser.PageRuntime = { register: (_, value) => { page = value; } };
  browser.StructuredData = { set: (_, value) => { clientArticle = value; }, clear() { clientArticle = null; } };
  vm.runInContext(read("js/post-page.js"), browser);
  const dispose = page.init();
  assert.equal(content.innerHTML, "Article SSR sentinel", "hydration must retain the original SSR content");
  assert.equal(clientArticle, serverArticle, "SSR JSON-LD must not be replaced during hydration");
  assert.equal(clientArticle?.dateModified, post.updatedAt, "client startup must preserve the server's modification date");
  assert.equal(clientArticle?.articleSection, post.categoryLabel, "hydration must retain the display category");
  elements.get("fabBookmark").dispatch("click");
  const saved = browser.BookmarkManager.getAll()[0];
  assert.equal(saved.updatedAt, post.updatedAt);
  assert.equal(saved.categoryLabel, post.categoryLabel);
  assert.equal(JSON.stringify(saved.categoryColor), JSON.stringify(post.categoryColor));
  dispose();
}

async function checkClientArticleRecovery() {
  for (const mode of ["missing-body", "wrong-id", "cancel", "traversal"]) {
    const calls = [];
    const browser = createContentBrowser({ fetch: async url => {
      calls.push(url);
      return createJsonResponse(post);
    } });
    const elements = Object.fromEntries(["postSkeleton", "postContent", "postEmpty", "postArticle", "initialPostData"]
      .map(id => [id, new FakeElement()]));
    const content = elements.postContent;
    content.childElementCount = mode === "missing-body" ? 0 : 1;
    content.innerHTML = content.childElementCount ? "wrong article" : "";
    elements.initialPostData.textContent = JSON.stringify({ id: mode === "missing-body" ? postId : "a".repeat(32) });
    browser.document.getElementById = id => elements[id] || null;
    browser.HTMLScriptElement = FakeElement;
    browser.location = new URL(`https://example.com/posts/${postId}`);
    browser.requestAnimationFrame = callback => callback();
    const loading = Promise.withResolvers();
    const loaded = Promise.withResolvers();
    browser.loadPostRenderer = async () => {
      loading.resolve();
      await loaded.promise;
      for (const file of ["js/notion-article-renderer.js", "js/notion-content.js"]) vm.runInContext(read(file), browser);
    };
    let page;
    const writes = [];
    browser.StructuredData = { set: (key, data) => writes.push([key, data.url]) };
    browser.PageRuntime = { register: (_, value) => { page = value; } };
    vm.runInContext(read("js/post-page.js"), browser);
    const dispose = page.init();
    await loading.promise;
    assert.deepEqual(calls, [`/api/post-data?id=${postId}`]);
    const articleUrl = browser.location.href;
    if (mode === "cancel") dispose();
    if (mode === "traversal") {
      browser.location.href = "https://example.com/blog.html";
      browser.SPARouter = { getActiveHistoryEntry: () => null, syncCurrentUrl: () => assert.fail("obsolete URL write") };
      browser.history = { replaceState: () => assert.fail("obsolete history write") };
    }
    loaded.resolve();
    await new Promise(resolve => setImmediate(resolve));
    if (mode === "cancel") {
      assert.equal(content.innerHTML, "wrong article");
      assert.deepEqual(writes, [], "stale module completion must not write metadata");
    } else {
      assert.match(content.innerHTML, /Integration article/);
      assert.deepEqual(writes, [["post-article", articleUrl]]);
      dispose();
    }
  }
}

async function checkRewrittenArticleRoutes() {
  const serverHelpers = loadCommonJsModule("server/notion-server.js");
  let rendered = 0;
  const handler = loadCommonJsModule("api/post.js", [], {
    __parse5ForSmokeCheck: parse5,
    __moduleMocks: {
      "../server/notion-server": {
        ...serverHelpers,
        getSiteOrigin: () => "https://example.com",
        buildPostUrl: (id) => `https://example.com/posts/${id}`,
        fetchPublicPost: async () => { rendered += 1; return post; },
      },
    },
  });
  for (const url of [`/posts/${postId}`, `/posts/${postId}?id=${postId}`, `/api/post?id=${postId}`]) {
    const res = createApiResponseRecorder();
    await handler({ method: "GET", url, query: { id: postId } }, res);
    assert.equal(res.statusCode, 200, `canonical/rewrite requests must render instead of redirecting to themselves: ${url}`);
    assert.equal(res.getHeader("location"), undefined);
    assert.match(res.textBody, /Article SSR sentinel/);
    assert.match(res.textBody, new RegExp(`rel="canonical" href="https://example.com/posts/${postId}"`));
    checkArticleHydration(res.textBody);
  }
  assert.equal(rendered, 3);
  for (const suffix of ["?tracking=1", `?id=${postId}&tracking=1`, `?id=${postId}&id=${postId}`, "?id=wrong", "?"]) {
    const res = createApiResponseRecorder();
    await handler({ method: "GET", url: `/posts/${postId}${suffix}`, query: { id: postId } }, res);
    assert.equal(res.statusCode, 308);
    assert.equal(res.getHeader("location"), `/posts/${postId}`);
    assert.match(res.getHeader("cache-control"), /max-age=0/);
  }
  assert.equal(rendered, 3, "invalid query variants should redirect before loading content");
}

function checkConfiguredHomeLink() {
  let pageModule;
  const cta = new FakeElement();
  cta.setAttribute("href", "/blog.html?category=Custom%20Featured");
  const elements = { heroSearchForm: new FakeElement(), heroSearch: new FakeElement(), ctaHome: new FakeElement(), ctaStart: cta, ctaWiki: new FakeElement() };
  const location = new URL("https://example.com/");
  loadBrowserScript("js/index-page.js", {
    window: {
      location,
      SPARouter: { navigate(url) { location.href = new URL(url, location).href; } },
      SiteUtils: createContentBrowser().SiteUtils,
      NotionContentShared: loadCommonJsModule("js/notion-content-shared.js"),
      PageRuntime: { register(_id, value) { pageModule = value; } },
    },
    document: { getElementById: (id) => elements[id] || null },
  });
  const cleanup = pageModule.init();
  assert.equal(new URL(cta.href, "https://example.com").searchParams.get("category"), "Custom Featured");
  assert.equal(cta.getAttribute("aria-label"), "Custom Featured");
  for (const suffix of [" 😊", "😊"]) {
    elements.heroSearch.value = "a".repeat(255) + suffix;
    location.href = "https://example.com/";
    elements.heroSearchForm.dispatch("submit", { preventDefault() {} });
    assert.equal(location.searchParams.get("search"), "a".repeat(255));
  }
  cleanup?.();

  // Preserve custom featured.label distinct from featured.name across initial load and SPA return.
  for (const [name, label, expectViewCategory] of [
    ["picks", "编辑精选", false],
    ["全部", "精选合集", true],
  ]) {
    let customPageModule;
    const tooltip = new FakeElement();
    tooltip.textContent = label;
    const customCta = new FakeElement();
    customCta.setAttribute("href", `/blog.html?category=${encodeURIComponent(name)}${expectViewCategory ? "&view=category" : ""}`);
    customCta.setAttribute("aria-label", label);
    customCta.querySelector = (selector) => (
      selector === "[data-featured-label]" || selector === ".btn-tooltip" ? tooltip : null
    );
    const customElements = {
      heroSearchForm: new FakeElement(),
      heroSearch: new FakeElement(),
      ctaHome: new FakeElement(),
      ctaStart: customCta,
      ctaWiki: new FakeElement(),
    };
    const customLocation = new URL("https://example.com/");
    loadBrowserScript("js/index-page.js", {
      window: {
        location: customLocation,
        SPARouter: { navigate(url) { customLocation.href = new URL(url, customLocation).href; } },
        SiteUtils: createContentBrowser().SiteUtils,
        NotionContentShared: loadCommonJsModule("js/notion-content-shared.js"),
        PageRuntime: { register(_id, value) { customPageModule = value; } },
      },
      document: {
        documentElement: { dataset: { featuredName: name, featuredTitle: label, featuredEmoji: "🌟" } },
        getElementById: (id) => customElements[id] || null,
        querySelector: (selector) => selector === "[data-featured-link]" ? customCta : null,
      },
    });
    const disposeCustom = customPageModule.init();
    const ctaUrl = new URL(customCta.href, "https://example.com");
    assert.equal(ctaUrl.searchParams.get("category"), name, `featured href must keep query name ${name}`);
    assert.equal(ctaUrl.searchParams.get("view"), expectViewCategory ? "category" : null);
    assert.equal(customCta.getAttribute("aria-label"), label, `featured aria-label must keep display label ${label}`);
    assert.equal(tooltip.textContent, label, `featured tooltip must keep display label ${label}`);
    disposeCustom?.();
  }
}

async function checkRouterPageComposition() {
  const browser = createContentBrowser();
  for (const routePath of ["/blog.html?category=Tech", "/blog.html#bookmarks"]) {
    const seoUpdates = [];
    const elements = Object.fromEntries(["blogFilters", "blogSearch", "blogGrid", "emptyState", "pagination", "blogStatus", "topActions"].map((key) => [key, new FakeElement()]));
    const pageTitle = new FakeElement();
    let cleanup;
    const updateSeoMeta = (value) => seoUpdates.push(value);
    const routeDocument = createRouteDocument();
    routeDocument.title = "总览 — Integration";
    const route = createSpaRouterHarness((file, options) => loadBrowserScript(file, {
      ...options, window: { ...options.window, updateSeoMeta },
    }), {
      routeDocument,
      fetch: async () => createJsonResponse("<html></html>"),
      initializePage() {
        let pageModule;
        loadBrowserScript("js/blog-page.js", {
          window: {
            NotionContentShared: browser.NotionContentShared,
            NotionContentUrl: browser.NotionContentUrl,
            NotionContentUtils: browser.NotionContentUtils,
            location: route.location,
            history: route.harness.window.history,
            SiteUtils: { ...browser.SiteUtils, getSiteName: () => "Integration" },
            NotionAPI: { ...browser.NotionAPI, queryPosts: async ({ page = 1 }) => ({ results: [], currentPage: page, total: 18, totalPages: 2 }) },
            PageRuntime: { register(_id, value) { pageModule = value; } },
            updateSeoMeta, scrollTo() {},
          },
          document: {
            getElementById: (id) => elements[id] || null,
            querySelector: (selector) => selector === ".page-title" ? pageTitle : null,
          },
        });
        cleanup = pageModule.init();
      },
    });
    await route.harness.window.SPARouter.navigate(`https://example.com${routePath}`);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const isBookmark = routePath.includes("#bookmarks");
    assert.equal(seoUpdates.at(-1).title, `${isBookmark ? "收藏" : "Tech"} — Integration`);
    assert.equal(seoUpdates.at(-1).robots, isBookmark ? "noindex, nofollow" : null);
    assert.equal(pageTitle.textContent, isBookmark ? "收藏" : "Tech");
    if (!isBookmark) {
      const nextPage = new FakeElement();
      nextPage.dataset.page = "2";
      elements.pagination.appendChild(nextPage);
      elements.pagination.dispatch("click", { target: { closest: () => nextPage } });
      assert.equal(new URL(seoUpdates.at(-1).canonicalUrl).searchParams.get("page"), "2");
    }
    cleanup?.();
  }
}

async function checkArticleTransportRecovery() {
  const browser = createContentBrowser();
  const calls = [];
  const route = createSpaRouterHarness((file, options) => loadBrowserScript(file, {
    ...options,
    window: {
      ...options.window,
      SiteUtils: browser.SiteUtils,
      PageRuntime: { ...options.window.PageRuntime, getPageIdFromUrl: () => "post" },
    },
  }), {
    fetch: async (url) => {
      calls.push(String(url));
      if (calls.length === 1) throw new TypeError("Failed to fetch: redirect loop");
      return createJsonResponse("<html></html>");
    },
  });
  await route.harness.window.SPARouter.navigate(`https://example.com/posts/${postId}`);
  assert.deepEqual(calls, [`https://example.com/posts/${postId}`, `https://example.com/api/post?id=${postId}`]);
  assert.equal(route.location.pathname, `/posts/${postId}`, "transport recovery must retain the public address");
  assert.equal(route.feedbackEvents.some((event) => event.type === "show"), false);
}

async function checkSlowArticleResponse() {
  const browser = createContentBrowser();
  const deadlines = new Map();
  let resolveHtml;
  let requestSignal;
  const clearTimer = (id) => {
    if (!deadlines.delete(id)) clearTimeout(id);
  };
  const route = createSpaRouterHarness((file, options) => loadBrowserScript(file, {
    ...options,
    window: {
      ...options.window,
      clearTimeout: clearTimer,
      SiteUtils: browser.SiteUtils,
      PageRuntime: { ...options.window.PageRuntime, getPageIdFromUrl: () => "post" },
    },
    globals: { ...options.globals, clearTimeout: clearTimer },
  }), {
    fetch: (_url, { signal }) => {
      requestSignal = signal;
      return new Promise((resolve) => { resolveHtml = resolve; });
    },
    setTimeout(callback, delay) {
      if (delay >= 10_000) {
        const id = Symbol("virtual deadline");
        deadlines.set(id, { callback, delay });
        return id;
      }
      return setTimeout(callback, 0);
    },
  });
  const navigation = route.harness.window.SPARouter.navigate(`https://example.com/posts/${postId}`);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(typeof resolveHtml, "function");
  // Advance just past the old 15s deadline while the server is still inside
  // its supported 30s operation budget. No wall-clock delay is needed.
  for (const { callback, delay } of deadlines.values()) {
    if (delay <= 16_000) callback();
  }
  await Promise.resolve();
  assert.equal(requestSignal.aborted, false, "a valid 16 second article response must not be cancelled");
  resolveHtml(createJsonResponse("<html></html>"));
  await navigation;
  assert.equal(route.location.pathname, `/posts/${postId}`);
  assert.equal(route.feedbackEvents.some((event) => event.type === "show"), false);
  assert.equal(deadlines.size, 0, "a completed navigation must clear its deadlines");
}

async function checkBootstrapDiagnostics() {
  for (const response of [
    { status: 503, payload: { code: "notion_config_error", detail: "Missing configuration" } },
    { status: 429, payload: { notionCode: "rate_limited", message: "Slow down" }, retryAfter: "12" },
    { status: 502, invalidJson: true },
  ]) {
    const bootstrap = loadBrowserScript("js/blog-bootstrap.js", {
      window: { location: new URL("https://example.com/blog.html") },
      document: { body: { dataset: { page: "" } } },
      fetch: async () => ({
        ok: false,
        status: response.status,
        headers: { get: () => response.retryAfter || "" },
        json: async () => {
          if (response.invalidJson) throw new SyntaxError("Invalid JSON");
          return response.payload;
        },
      }),
    });
    const entry = bootstrap.window.BlogBootstrap.ensure();
    await assert.rejects(entry.promise, (error) => {
      assert.equal(error.status, response.status);
      assert.equal(error.code, response.payload?.code);
      assert.equal(error.notionCode, response.payload?.notionCode);
      assert.equal(error.retryAfter, response.retryAfter || "");
      if (response.payload) assert.equal(error.detail, response.payload.detail || response.payload.message);
      return true;
    });
  }

  const pageCapBootstrap = loadBrowserScript("js/blog-bootstrap.js", {
    window: { location: new URL("https://example.com/blog.html") },
    document: { body: { dataset: { page: "" } } },
  });
  assert.equal(
    pageCapBootstrap.window.BlogBootstrap.buildRequestUrl("https://example.com/blog.html?page=10000"),
    "/api/posts-data?page=10000",
    "blog bootstrap should retain page numbers up to the server max page cap",
  );
  assert.equal(
    pageCapBootstrap.window.BlogBootstrap.buildRequestUrl("https://example.com/blog.html?page=10001"),
    "/api/posts-data",
    "blog bootstrap should normalize page numbers above the server max page cap to page 1",
  );

  const prewarmSig = "b".repeat(43);
  const prewarmLinks = [];
  const prewarmHead = {
    appendChild(node) {
      prewarmLinks.push(node);
      return node;
    },
    querySelectorAll() {
      return prewarmLinks;
    },
  };
  const prewarmBootstrap = loadBrowserScript("js/blog-bootstrap.js", {
    window: {
      location: new URL("https://example.com/blog.html"),
      navigator: { connection: { saveData: false } },
    },
    document: {
      head: prewarmHead,
      body: { dataset: { page: "" } },
      createElement: () => new FakeElement("link"),
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "" },
      json: async () => ({
        results: [1, 2, 3, 4].map((index) => ({
          id: `${String(index).repeat(32)}`,
          coverImage: `https://images.example.com/cover-${index}.png#frag`,
          coverImageSignature: prewarmSig,
        })),
      }),
    }),
  });
  await prewarmBootstrap.window.BlogBootstrap.ensure().promise;
  await Promise.resolve();
  assert.equal(prewarmLinks.length, 3, "blog bootstrap should prewarm the first row of three covers");
  assert.equal(prewarmLinks[0].fetchPriority, "high", "first prewarmed cover should receive high fetchPriority");
  assert.equal(prewarmLinks[1].fetchPriority, "auto", "secondary prewarmed covers should keep auto fetchPriority");
  assert.equal(
    prewarmLinks[0].href,
    `/api/cover?format=webp&src=${encodeURIComponent("https://images.example.com/cover-1.png")}&sig=${prewarmSig}&w=640`,
    "bootstrap cover preload should emit the exact canonical /api/cover URL",
  );
  assert.ok(
    prewarmLinks[0].imageSrcset.includes("w=320 320w") && prewarmLinks[0].imageSrcset.includes("w=960 960w"),
    "bootstrap cover preload should include responsive srcset candidates matching blog-page.js",
  );

  const saveDataLinks = [];
  const saveDataBootstrap = loadBrowserScript("js/blog-bootstrap.js", {
    window: {
      location: new URL("https://example.com/blog.html"),
      navigator: { connection: { saveData: true } },
    },
    document: {
      head: {
        appendChild(node) { saveDataLinks.push(node); return node; },
        querySelectorAll: () => saveDataLinks,
      },
      body: { dataset: { page: "" } },
      createElement: () => new FakeElement("link"),
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "" },
      json: async () => ({
        results: [1, 2, 3].map((index) => ({
          id: `${String(index).repeat(32)}`,
          coverImage: `https://images.example.com/save-data-${index}.png`,
          coverImageSignature: prewarmSig,
        })),
      }),
    }),
  });
  await saveDataBootstrap.window.BlogBootstrap.ensure().promise;
  await Promise.resolve();
  assert.equal(saveDataLinks.length, 1, "blog bootstrap should restrict cover prewarming to 1 image under saveData");

  const abortPrewarmLinks = [];
  const abortController = new AbortController();
  const abortBootstrap = loadBrowserScript("js/blog-bootstrap.js", {
    window: {
      location: new URL("https://example.com/blog.html"),
      navigator: { connection: { saveData: false } },
    },
    document: {
      head: {
        appendChild(node) {
          abortPrewarmLinks.push(node);
          node.remove = () => {
            const index = abortPrewarmLinks.indexOf(node);
            if (index >= 0) abortPrewarmLinks.splice(index, 1);
          };
          return node;
        },
        querySelectorAll: () => abortPrewarmLinks,
      },
      body: { dataset: { page: "" } },
      createElement: () => new FakeElement("link"),
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "" },
      json: async () => ({
        results: [1, 2, 3].map((index) => ({
          id: `${String(index).repeat(32)}`,
          coverImage: `https://images.example.com/abort-${index}.png`,
          coverImageSignature: prewarmSig,
        })),
      }),
    }),
  });
  const abortEntry = abortBootstrap.window.BlogBootstrap.ensure("https://example.com/blog.html", {
    signal: abortController.signal,
  });
  await abortEntry.promise;
  await Promise.resolve();
  assert.equal(abortPrewarmLinks.length, 3, "prewarm links should attach before navigation finishes");
  abortController.abort();
  assert.equal(
    abortPrewarmLinks.length,
    0,
    "blog bootstrap should remove unconsumed cover preload links when an SPA navigation aborts after settlement",
  );
  assert.equal(
    abortBootstrap.window.PageBootstrap.blogInitialData,
    null,
    "blog bootstrap should clear stale unconsumed entries on post-settlement abort",
  );

  const existingCoverUrl = `/api/cover?format=webp&src=${encodeURIComponent("https://images.example.com/slot-1.png")}&sig=${prewarmSig}&w=640`;
  const existingPreloadNode = new FakeElement("link");
  existingPreloadNode.href = existingCoverUrl;
  existingPreloadNode.fetchPriority = "high";
  const slotPrewarmLinks = [existingPreloadNode];
  const slotBootstrap = loadBrowserScript("js/blog-bootstrap.js", {
    window: {
      location: new URL("https://example.com/blog.html"),
      navigator: { connection: { saveData: false } },
    },
    document: {
      head: {
        appendChild(node) { slotPrewarmLinks.push(node); return node; },
        querySelectorAll: () => slotPrewarmLinks,
      },
      body: { dataset: { page: "" } },
      createElement: () => new FakeElement("link"),
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "" },
      json: async () => ({
        results: [1, 2, 3, 4].map((index) => ({
          id: `${String(index).repeat(32)}`,
          coverImage: `https://images.example.com/slot-${index}.png`,
          coverImageSignature: prewarmSig,
        })),
      }),
    }),
  });
  await slotBootstrap.window.BlogBootstrap.ensure().promise;
  await Promise.resolve();
  assert.equal(
    slotPrewarmLinks.length,
    3,
    "existing cover preload links should count toward the 3-card prewarm cap instead of overflowing to a 4th card",
  );
  assert.equal(
    slotPrewarmLinks[1].fetchPriority,
    "auto",
    "secondary prewarmed covers should stay at auto priority when the first cover is already preloaded",
  );

  const cachedBrowser = createContentBrowser();
  let cachedFetchCalls = 0;
  const cachedApiHarness = loadBrowserScript("js/notion-api.js", {
    window: {
      location: new URL("https://example.com/blog.html"),
      NotionContentShared: cachedBrowser.NotionContentShared,
      NotionContentUtils: cachedBrowser.NotionContentUtils,
      NotionContentUrl: cachedBrowser.NotionContentUrl,
    },
    fetch: async () => {
      cachedFetchCalls += 1;
      return createJsonResponse({
        results: [],
        categories: [],
        total: 0,
        totalPages: 1,
        currentPage: 1,
      });
    },
  });
  assert.equal(
    cachedApiHarness.window.NotionAPI.hasCachedPosts("/api/posts-data"),
    false,
    "NotionAPI.hasCachedPosts should report false before the listing response is cached",
  );
  await cachedApiHarness.window.NotionAPI.queryPosts({});
  assert.equal(
    cachedApiHarness.window.NotionAPI.hasCachedPosts("/api/posts-data"),
    true,
    "NotionAPI.hasCachedPosts should report true while the listing response is warm in cache",
  );
  assert.equal(
    cachedApiHarness.window.NotionAPI.hasCachedPosts("/api/posts-data?category=Tech"),
    false,
    "NotionAPI.hasCachedPosts should only match the exact cached query key",
  );
  let bootstrapFetchCalls = 0;
  const skipBootstrap = loadBrowserScript("js/blog-bootstrap.js", {
    window: {
      location: new URL("https://example.com/blog.html"),
      NotionAPI: cachedApiHarness.window.NotionAPI,
    },
    document: { body: { dataset: { page: "" } } },
    fetch: async () => {
      bootstrapFetchCalls += 1;
      return createJsonResponse({ results: [] });
    },
  });
  assert.equal(
    skipBootstrap.window.BlogBootstrap.ensure("https://example.com/blog.html"),
    null,
    "blog bootstrap should skip prefetching when NotionAPI already holds a fresh cached response",
  );
  assert.equal(bootstrapFetchCalls, 0, "skipped bootstrap must not issue a redundant /api/posts-data fetch");
  assert.equal(cachedFetchCalls, 1, "initial cache population should have issued only one network request");
}

export async function runIntegrationRegressionChecks() {
  checkProgressRestart();
  for (const [mode, expectedReads] of [["production", 1], ["development", 2]]) {
    withEnvOverrides({ NODE_ENV: mode }, () => {
      let reads = 0;
      const config = loadCommonJsModule("server/notion-config.js", [], { __moduleMocks: {
        "node:fs": { readFileSync: () => JSON.stringify({ siteName: "name-" + ++reads }) },
      } });
      assert.equal(config.getSiteName(), "name-1");
      assert.equal(config.getSiteName(), "name-" + expectedReads);
      assert.equal(reads, expectedReads);
    });
  }
  const guarded = loadCommonJsModule("server/public-content.js");
  for (const context of [{ NODE_ENV: "production" }, { VERCEL: "1" }]) {
    withEnvOverrides({ EXPOSE_PUBLIC_ERROR_DETAILS: "true", ...context }, () =>
      assert.equal(guarded.serializePublicError({ detail: "local fixture" }, "unavailable").detail, undefined));
  }
  const { createRequestLifecycle } = loadCommonJsModule("server/request-lifecycle.js");
  const abort = new AbortController();
  const lifecycle = createRequestLifecycle({ signal: abort.signal }, {});
  abort.abort();
  assert.equal(lifecycle.abortKind, "client");
  lifecycle.dispose();
  const request = new EventEmitter();
  const disconnected = createRequestLifecycle(request, {});
  request.emit("error", new Error("aborted"));
  assert.equal(disconnected.abortKind, "client");
  disconnected.dispose();
  assert.equal(request.listenerCount("aborted"), 0);

  const cache = createStorageMock();
  const key = "notion_post_summary_" + postId;
  let now = Date.now();
  const browser = createContentBrowser({
    sessionStorage: cache, clock: class extends Date { static now() { return now; } },
    fetch: async () => createJsonResponse({ results: [post], currentPage: 1, totalPages: 1, total: 1 }),
  });
  await browser.NotionAPI.queryPosts({});
  assert.equal(browser.NotionAPI.getPostSummary(postId).title, post.title);
  assert.ok(cache.getItem(key));
  now -= 3600_000;
  assert.equal(browser.NotionAPI.getPostSummary(postId), null, "future memory and session copies must both expire");
  assert.equal(cache.getItem(key), null);
  await checkBookmarkModuleComposition();
  await checkVisibleBookmarkRefresh();
  await checkClientArticleRecovery();
  await checkCategoryIdentifiers();
  checkTablesAndPublicPolicy();
  await checkRewrittenArticleRoutes();
  checkConfiguredHomeLink();
  await checkRouterPageComposition();
  await checkArticleTransportRecovery();
  await checkSlowArticleResponse();
  await checkBootstrapDiagnostics();
}
