import { loadCommonJsModule } from "./harness.mjs";

export function runServerModuleChecks(context) {
  const {
    assert,
    expectIncludes,
    expectNotIncludes,
    serverBlockServiceJs,
    serverCacheStoreJs,
    serverCacheStoreHelpers,
    serverCategoryNavigationHelpers,
    serverCategoryNavigationJs,
    serverNotionClientJs,
    serverNotionConfigHelpers,
    serverNotionConfigJs,
    serverNotionJs,
    serverNotionSchemaJs,
    serverPostServiceJs,
    serverPublicPolicyJs,
    serverRenderServiceJs,
  } = context;

  expectIncludes(serverNotionJs, 'require("./notion-client")', "Notion server should re-export the focused client helpers");
  expectIncludes(serverNotionJs, 'require("./post-service")', "Notion server should re-export the focused post service helpers");
  expectIncludes(serverNotionJs, 'require("./render-service")', "Notion server should re-export the focused render helpers");
  expectNotIncludes(serverNotionJs, 'require("node:fs")', "Notion server should leave filesystem config reads to notion-config.js");
  expectNotIncludes(serverNotionJs, "function normalizeSiteOrigin", "Notion server should not keep site-origin normalization inline");
  expectNotIncludes(serverNotionJs, "function createCategoryNavigation", "Notion server should not keep category navigation assembly inline");
  expectIncludes(serverNotionClientJs, 'require("./notion-config")', "notion-client.js should import shared configuration helpers");
  expectIncludes(serverPostServiceJs, 'require("./category-navigation")', "post-service.js should import focused category navigation helpers");
  expectIncludes(serverNotionSchemaJs, "function buildContentSchema", "notion-schema.js should own content schema resolution");
  expectIncludes(serverPublicPolicyJs, "function buildPublicAccessPolicyFromDatabase", "public-policy.js should own public access policy assembly");
  expectIncludes(serverPostServiceJs, "function queryPublicPosts", "post-service.js should own public list and pagination behavior");
  expectIncludes(serverBlockServiceJs, "function fetchAllBlockChildren", "block-service.js should own recursive block loading");
  expectIncludes(serverBlockServiceJs, "NOTION_BLOCK_TOTAL_LIMIT", "block-service.js should bound total recursive block loading");
  expectIncludes(serverCacheStoreJs, "function createLruTtlCache", "cache-store.js should own reusable TTL/LRU caches");
  expectIncludes(serverCacheStoreJs, "errorCooldownMs", "cache-store.js should support optional single-flight error cooldowns");
  expectIncludes(serverPostServiceJs, "shouldStartCacheSweepTimer", "post-service.js should gate cache sweep timers by runtime");
  expectIncludes(serverRenderServiceJs, "function buildArticleStructuredData", "render-service.js should own SSR structured data helpers");
  expectIncludes(serverRenderServiceJs, "siteName: getSiteName()", "render-service.js should pass the configured site name into JSON-LD");
  expectIncludes(serverNotionConfigJs, "function normalizeSiteOrigin", "notion-config.js should own site-origin normalization");
  expectIncludes(serverNotionConfigJs, "function getSiteName", "notion-config.js should own site-name normalization");
  expectIncludes(serverNotionConfigJs, "function createAsyncLimiter", "notion-config.js should own the async concurrency limiter");
  expectIncludes(serverCategoryNavigationJs, 'require("../js/notion-content-shared")', "category-navigation.js should import lightweight shared content constants");
  expectIncludes(serverCategoryNavigationJs, 'require("../js/notion-content-utils")', "category-navigation.js should import lightweight content utility helpers");
  expectNotIncludes(serverCategoryNavigationJs, 'require("../js/notion-content")', "category-navigation.js should not load the full renderer for constants");
  expectIncludes(serverCategoryNavigationJs, "function createCategoryNavigation", "category-navigation.js should own category presentation assembly");
  expectIncludes(serverCategoryNavigationJs, "function readCategorySelectOptions", "category-navigation.js should own Notion select option extraction");

  assert.equal(
    serverNotionConfigHelpers.normalizeSiteOrigin("https://user:pass@example.com/blog/?preview=1#top"),
    "https://example.com",
    "notion-config.js should normalize configured site URLs before server use",
  );
  assert.equal(
    serverNotionConfigHelpers.normalizePositiveNumber("0", 12),
    12,
    "notion-config.js should reject non-positive numeric env overrides",
  );
  for (const invalidNumber of ["", "   ", null, undefined, false, true]) {
    assert.equal(
      serverNotionConfigHelpers.normalizePositiveNumber(invalidNumber, 12),
      12,
      `normalizePositiveNumber should reject blank/non-numeric value ${JSON.stringify(invalidNumber)}`,
    );
    assert.equal(
      serverNotionConfigHelpers.normalizeNonNegativeNumber(invalidNumber, 5),
      5,
      `normalizeNonNegativeNumber should reject blank/non-numeric value ${JSON.stringify(invalidNumber)}`,
    );
  }
  assert.equal(serverNotionConfigHelpers.normalizeNonNegativeNumber("0", 5), 0);

  const externalSources = [];
  for (const fork of ["primary", "alternate"]) {
    const siteOrigin = `https://${fork}.example.org`;
    const env = { SITE_URL: siteOrigin, IMAGE_PROXY_SIGNING_SECRET: `smoke-test-signing-secret-for-fork-${fork}` };
    const sandbox = { process: { env } };
    const policy = loadCommonJsModule("server/image-source-policy.js", [], sandbox);
    const renderer = loadCommonJsModule("server/render-service.js", [], sandbox);
    const blocks = policy.withBlockImageSignatures([
      { type: "toggle", children: [{ type: "image", url: `${siteOrigin}/local.png` }] },
      { type: "image", url: "/relative.png" },
      { type: "image", url: "https://assets.example.org/picture.png" },
    ]);
    const local = blocks[0].children[0];
    const before = JSON.stringify(blocks);
    const html = renderer.renderPostContent(blocks);
    assert.ok(html.includes(`src="${local.url}"`), "site images must not be proxied through this site");
    assert.ok(html.includes('src="/relative.png"'), "relative images must stay on the actual deployment");
    assert.equal(JSON.stringify(blocks), before, "SSR must not strip signatures from cached public data");
    const alias = renderer.renderPostContent(blocks, { baseOrigin: "https://alias.example.org" });
    assert.ok(alias.includes(`sig=${local.imageProxySignature}`));
    const proxy = html.match(/src="(\/api\/image\?[^"]+)"/)?.[1];
    assert.ok(proxy?.includes(`sig=${blocks[2].imageProxySignature}`));
    externalSources.push(proxy);
  }
  assert.notEqual(...externalSources, "external image paths must keep each deployment's own signature");

  const nonVercelGuard = context.withEnvOverrides
    ? context.withEnvOverrides({ VERCEL: null }, () => context.loadCommonJsModule("server/request-guard.js"))
    : null;
  if (nonVercelGuard) {
    assert.equal(
      nonVercelGuard.readClientKey({
        headers: { "x-forwarded-for": "198.51.100.99" },
        socket: { remoteAddress: "127.0.0.1" },
      }),
      "127.0.0.1",
      "readClientKey should prefer req.socket.remoteAddress outside Vercel to prevent X-Forwarded-For spoofing",
    );
  }
  const ttlSlot = serverCacheStoreHelpers.createTtlSlot();
  ttlSlot.set(0, Date.now() + 1_000);
  assert.equal(
    ttlSlot.get(),
    0,
    "cache-store.js should preserve falsy cached values until they expire",
  );
  const lruTtlCache = serverCacheStoreHelpers.createLruTtlCache({ maxEntries: 1 });
  lruTtlCache.set("", "empty-key", Date.now() + 1_000);
  lruTtlCache.set("next", "next-key", Date.now() + 1_000);
  assert.equal(
    lruTtlCache.get(""),
    null,
    "cache-store.js should evict an empty-string key when pruning LRU overflow",
  );
  assert.equal(
    lruTtlCache.get("next"),
    "next-key",
    "cache-store.js should retain the newest entry after LRU overflow pruning",
  );
  assert.equal(
    serverCacheStoreHelpers.readRetryAfterMs({ retryAfter: "2.5" }, 1_000),
    2_500,
    "cache-store.js should convert Retry-After seconds into a cooldown duration",
  );
  assert.equal(
    serverCacheStoreHelpers.readRetryAfterMs({ retryAfter: "Thu, 01 Jan 1970 00:00:05 GMT" }, 1_000),
    4_000,
    "cache-store.js should support HTTP-date Retry-After values",
  );
  const categoryNavigationHarness = serverCategoryNavigationHelpers.createCategoryNavigation({
    featured: {
      name: "\u7cbe\u9009",
      label: "\u7cbe\u9009\u6587\u7ae0",
      emoji: "*",
    },
    order: ["Tech"],
    displayNames: { Tech: "\u6280\u672f" },
    emojis: { Tech: "T" },
  });
  const publicCategoriesFromSplitModule = categoryNavigationHarness.buildPublicCategories({
    database: {
      properties: {
        Category: {
          id: "category-id",
          name: "Category",
          type: "select",
          select: {
            options: [
              { name: "Tech", color: "blue" },
            ],
          },
        },
      },
    },
    schema: { category: { id: "category-id", name: "Category", type: "select" } },
    posts: [{ category: "Life" }],
  });
  assert.equal(
    publicCategoriesFromSplitModule[0].name,
    "\u5168\u90e8",
    "category-navigation.js should keep the all-posts category pinned first",
  );
  assert.equal(
    publicCategoriesFromSplitModule[1].label,
    "\u7cbe\u9009\u6587\u7ae0",
    "category-navigation.js should apply configured featured category labels",
  );
  assert.ok(
    publicCategoriesFromSplitModule.some((category) => category.label === "\u6280\u672f"),
    "category-navigation.js should apply configured display labels to Notion categories",
  );

  const repeatedColorCategoryNavigation = serverCategoryNavigationHelpers.createCategoryNavigation({
    featured: {
      name: "\u7cbe\u9009",
      emoji: "\u{1f31f}",
    },
  });
  const repeatedColorCategories = repeatedColorCategoryNavigation.buildPublicCategories({
    database: {
      properties: {
        Category: {
          id: "category-id",
          name: "Category",
          type: "select",
          select: {
            options: [
              { name: "\u5de5\u5177", color: "yellow" },
              { name: "\u6280\u672f", color: "yellow" },
              { name: "\u6559\u7a0b", color: "yellow" },
            ],
          },
        },
      },
    },
    schema: { category: { id: "category-id", name: "Category", type: "select" } },
  });
  const repeatedColorEmojis = repeatedColorCategories.map((category) => category.emoji).filter(Boolean);
  assert.equal(
    new Set(repeatedColorEmojis).size,
    repeatedColorEmojis.length,
    "category-navigation.js should avoid duplicate automatic category icons when Notion colors repeat",
  );
}
