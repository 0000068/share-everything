import path from "node:path";
import * as parse5 from "parse5";

export async function runApiContractChecks(context) {
  const {
    assert,
    createApiResponseRecorder,
    expectIncludes,
    loadCommonJsModule,
  } = context;

  const publicContentHelpers = loadCommonJsModule("server/public-content.js");
  const canonicalQueryHelpers = loadCommonJsModule("server/canonical-query.js");
  const requestGuardHelpers = loadCommonJsModule("server/request-guard.js");
  const requestLifecycleHelpers = loadCommonJsModule("server/request-lifecycle.js");
  assert.equal(
    canonicalQueryHelpers.hasCanonicalRequestSearch({ url: "/api/posts-data" }, []),
    true,
    "canonical query matching should accept a request target with no query delimiter",
  );
  for (const url of ["/api/posts-data?", "/api/posts-data#fragment"]) {
    assert.equal(
      canonicalQueryHelpers.hasCanonicalRequestSearch({ url }, []),
      false,
      `canonical query matching should reject raw request-target noise: ${url}`,
    );
  }
  const queryCalls = [];
  const expectedPayload = {
    results: [
      {
        id: "post-1",
        title: "Contract Post",
        category: "AI",
        categoryLabel: "AI Lab",
        categoryColor: {
          bg: "rgba(41, 121, 255, 0.1)",
          color: "#2979ff",
          border: "rgba(41, 121, 255, 0.2)",
        },
        coverGradient: "linear-gradient(135deg, #0d1b4b, #1a3a6b)",
      },
    ],
    categories: [
      {
        name: "\u5168\u90e8",
        label: "\u5168\u90e8",
        emoji: "\u{1f4cb}",
        categoryColor: {
          bg: "rgba(0, 229, 255, 0.1)",
          color: "#00e5ff",
          border: "rgba(0, 229, 255, 0.2)",
        },
        coverGradient: "linear-gradient(135deg, #1a1a2e, #16213e)",
      },
      {
        name: "AI",
        label: "AI Lab",
        emoji: "\u{1f916}",
        categoryColor: {
          bg: "rgba(41, 121, 255, 0.1)",
          color: "#2979ff",
          border: "rgba(41, 121, 255, 0.2)",
        },
        coverGradient: "linear-gradient(135deg, #0d1b4b, #1a3a6b)",
      },
    ],
    total: 1,
    totalPages: 1,
    currentPage: 1,
  };

  const postsDataHandler = loadCommonJsModule("api/posts-data.js", [], {
    require(specifier) {
      if (specifier === "../server/notion-server") {
        return {
          ALL_CATEGORY: "\u5168\u90e8",
          PUBLIC_CATEGORY_QUERY_MAX_LENGTH: 128,
          PUBLIC_SEARCH_QUERY_MAX_LENGTH: 256,
          async queryPublicPosts(query) {
            queryCalls.push(query);
            return expectedPayload;
          },
        };
      }

      if (specifier === "../server/public-content") {
        return publicContentHelpers;
      }
      if (specifier === "../server/canonical-query") {
        return canonicalQueryHelpers;
      }
      if (specifier === "../server/request-lifecycle") {
        return requestLifecycleHelpers;
      }

      if (specifier === "../server/request-guard") return requestGuardHelpers;
      throw new Error(`Unexpected api/posts-data.js dependency in contract test: ${specifier}`);
    },
  });

  const response = createApiResponseRecorder();
  await postsDataHandler({
    method: "GET",
    url: "/api/posts-data?category=AI&search=semantic&page=2",
    query: {
      category: "AI",
      search: "semantic",
      page: "2",
    },
  }, response);

  assert.equal(response.statusCode, 200, "posts-data contract should return HTTP 200 for successful public list requests");
  assert.equal(
    response.getHeader("cache-control"),
    "public, max-age=0, s-maxage=60, stale-while-revalidate=300",
    "posts-data contract should allow short-lived CDN caching while forcing browser revalidation",
  );
  assert.equal(
    JSON.stringify(queryCalls),
    JSON.stringify([{ category: "AI", search: "semantic", page: 2 }]),
    "posts-data contract should pass normalized list query parameters to the Notion server layer",
  );
  assert.equal(
    JSON.stringify(response.jsonBody),
    JSON.stringify(expectedPayload),
    "posts-data contract should preserve category presentation fields returned by the server layer",
  );
  assert.equal(
    JSON.stringify(response.jsonBody.categories[1].categoryColor),
    JSON.stringify(expectedPayload.categories[1].categoryColor),
    "posts-data contract should keep category color metadata for browser filter UI",
  );
  assert.equal(
    response.jsonBody.results[0].categoryLabel,
    "AI Lab",
    "posts-data contract should keep per-post display category labels",
  );
  assert.equal(
    response.jsonBody.results[0].coverGradient,
    "linear-gradient(135deg, #0d1b4b, #1a3a6b)",
    "posts-data contract should keep per-post cover gradient fallbacks",
  );

  expectIncludes(
    JSON.stringify(response.jsonBody),
    "categoryColor",
    "posts-data contract should expose category color fields in the final JSON payload",
  );

  for (const category of ["全部", "收藏"]) {
    const realCategory = createApiResponseRecorder();
    await postsDataHandler({ method: "GET", url: "/api/posts-data?" + new URLSearchParams({ category }), query: { category } }, realCategory);
    assert.equal(realCategory.statusCode, 200);
    assert.equal(queryCalls.at(-1).category, category);
  }

  for (const invalidQuery of [
    { page: "1" },
    { page: "02" },
    { page: "10001" },
    { search: " padded " },
    { search: ["duplicate", "query"] },
    { unexpected: "1" },
  ]) {
    const invalidQueryResponse = createApiResponseRecorder();
    await postsDataHandler({ method: "GET", query: invalidQuery }, invalidQueryResponse);
    assert.equal(
      invalidQueryResponse.statusCode,
      400,
      `posts-data should reject non-canonical query input: ${JSON.stringify(invalidQuery)}`,
    );
  }
  const nonCanonicalOrderResponse = createApiResponseRecorder();
  await postsDataHandler({
    method: "GET",
    url: "/api/posts-data?search=semantic&category=AI&page=2",
    query: { category: "AI", search: "semantic", page: "2" },
  }, nonCanonicalOrderResponse);
  assert.equal(
    nonCanonicalOrderResponse.statusCode,
    400,
    "posts-data should reject semantically duplicate cache keys with non-canonical query ordering",
  );
  assert.equal(queryCalls.length, 3, "invalid post-list query variants should not reach Notion");
  for (const url of ["/api/posts-data?", "/api/posts-data#fragment"]) {
    const rawVariantResponse = createApiResponseRecorder();
    await postsDataHandler({ method: "GET", url, query: {} }, rawVariantResponse);
    assert.equal(rawVariantResponse.statusCode, 400, `posts-data should reject raw query variants: ${url}`);
  }

  const listErrors = [];
  let listCalls = 0;
  const limitedList = loadCommonJsModule("api/posts-data.js", [], {
    process: { env: { POSTS_DATA_RATE_LIMIT_PER_MINUTE: "1" } },
    console: { error: (...args) => listErrors.push(args) },
    __moduleMocks: {
      "../server/notion-server": {
        PUBLIC_CATEGORY_QUERY_MAX_LENGTH: 128,
        PUBLIC_SEARCH_QUERY_MAX_LENGTH: 256,
        async queryPublicPosts({ page }) {
          listCalls += 1;
          if (page > 1) throw Object.assign(new Error("out of range"), { status: 404, code: "public_page_out_of_range" });
          return expectedPayload;
        },
      },
    },
  });
  for (const [ip, page, status] of [[1, "01", 400], [1, "2", 404], [1, "", 429], [2, "", 200]]) {
    const res = createApiResponseRecorder();
    await limitedList({
      method: "GET", socket: { remoteAddress: `203.0.113.${ip}` },
      url: "/api/posts-data" + (page ? `?page=${page}` : ""), query: page ? { page } : {},
    }, res);
    assert.equal(res.statusCode, status);
    if (status !== 200) assert.equal(res.getHeader("cache-control"), "no-store");
    if (status === 429) assert.ok(Number(res.getHeader("retry-after")) > 0);
  }
  assert.equal(listCalls, 2, "invalid and rate-limited list queries must not reach Notion");
  assert.equal(listErrors.length, 0, "expected page-range 404s are not server errors");

  const postDataFetchCalls = [];
  const postDataHandler = loadCommonJsModule("api/post-data.js", [], {
    require(specifier) {
      if (specifier === "../server/notion-server") {
        return {
          async fetchPublicPost(postId) {
            postDataFetchCalls.push(postId);
            return {
              id: postId,
              title: "Contract detail",
              content: [],
            };
          },
        };
      }

      if (specifier === "../server/public-content") {
        return publicContentHelpers;
      }
      if (specifier === "../server/canonical-query") {
        return canonicalQueryHelpers;
      }
      if (specifier === "../server/request-lifecycle") {
        return requestLifecycleHelpers;
      }
      if (specifier === "../server/request-guard") {
        return requestGuardHelpers;
      }

      throw new Error(`Unexpected api/post-data.js dependency in contract test: ${specifier}`);
    },
  });

  const invalidPostDataResponse = createApiResponseRecorder();
  await postDataHandler({
    method: "GET",
    query: { id: "unsafe/post?debug=1" },
  }, invalidPostDataResponse);

  assert.equal(
    invalidPostDataResponse.statusCode,
    404,
    "post-data contract should reject path-like ids before contacting the Notion layer",
  );
  assert.equal(
    postDataFetchCalls.length,
    0,
    "post-data contract should avoid upstream work for invalid public post ids",
  );

  const validPostDataResponse = createApiResponseRecorder();
  const canonicalPostId = "550e8400e29b41d4a716446655440000";
  await postDataHandler({
    method: "GET",
    url: `/api/post-data?id=${canonicalPostId}`,
    query: { id: canonicalPostId },
  }, validPostDataResponse);

  assert.equal(validPostDataResponse.statusCode, 200, "post-data contract should accept canonical Notion page ids");
  assert.equal(
    validPostDataResponse.getHeader("cache-control"),
    "public, max-age=0, s-maxage=300, stale-while-revalidate=600",
    "successful public post JSON should use short edge caching with stale revalidation",
  );
  assert.equal(
    JSON.stringify(postDataFetchCalls),
    JSON.stringify([canonicalPostId]),
    "post-data contract should pass the unique compact lowercase page id to the Notion layer",
  );

  for (const request of [
    {
      url: "/api/post-data?id=550e8400-e29b-41d4-a716-446655440000",
      query: { id: "550e8400-e29b-41d4-a716-446655440000" },
    },
    {
      url: `/api/post-data?id=${canonicalPostId}&debug=1`,
      query: { id: canonicalPostId, debug: "1" },
    },
    {
      url: `/api/post-data?id=${canonicalPostId}&id=${canonicalPostId}`,
      query: { id: [canonicalPostId, canonicalPostId] },
    },
    {
      url: `/api/post-data?id=${canonicalPostId.toUpperCase()}`,
      query: { id: canonicalPostId.toUpperCase() },
    },
    {
      url: `/api/post-data?id=${canonicalPostId}#fragment`,
      query: { id: canonicalPostId },
    },
  ]) {
    const nonCanonicalResponse = createApiResponseRecorder();
    await postDataHandler({ method: "GET", ...request }, nonCanonicalResponse);
    assert.equal(
      nonCanonicalResponse.statusCode,
      request.query.id instanceof Array ? 404 : 400,
      `post-data should reject non-canonical cache-key variants: ${request.url}`,
    );
  }
  assert.equal(
    postDataFetchCalls.length,
    1,
    "non-canonical post-data query variants should not reach Notion",
  );

  const missingId = "1".repeat(32);
  const archivedId = "2".repeat(32);
  const databaseId = "3".repeat(32);
  const upstreamReads = [];
  const invisiblePostHandler = loadCommonJsModule("api/post-data.js", [], {
    process: { env: { NODE_ENV: "production", NOTION_TOKEN: "fixture", NOTION_DATABASE_ID: databaseId } },
    async fetch(url) {
      const pathname = new URL(url).pathname;
      upstreamReads.push(pathname);
      if (pathname.endsWith(`/databases/${databaseId}`)) return Response.json({ properties: {} });
      if (pathname.endsWith(`/pages/${archivedId}`)) {
        return Response.json({ id: archivedId, archived: true, parent: { database_id: databaseId } });
      }
      if (pathname.endsWith(`/pages/${missingId}`)) {
        return Response.json({ code: "object_not_found", message: "missing fixture" }, {
          status: 404, headers: { "Retry-After": "5" },
        });
      }
      throw new Error(`Unexpected Notion fetch: ${pathname}`);
    },
  });
  for (const id of [archivedId, missingId, missingId]) {
    const res = createApiResponseRecorder();
    await invisiblePostHandler({ method: "GET", url: `/api/post-data?id=${id}`, query: { id } }, res);
    assert.equal(res.statusCode, 404);
    assert.deepEqual({ ...res.jsonBody }, { error: "Post not found" });
    assert.equal(res.getHeader("cache-control"), "no-store");
    assert.equal(res.getHeader("retry-after"), undefined);
  }
  assert.equal(upstreamReads.filter(p => p.endsWith(`/pages/${missingId}`)).length, 1);
  assert.ok(!upstreamReads.some(p => p.includes("/blocks/")), "invisible posts must not load blocks");

  const busyError = Object.assign(new Error("Too many concurrent content queries"), {
    status: 503,
    code: "single_flight_busy",
    retryAfter: "1",
  });
  const silentConsole = { ...console, error() {}, warn() {} };
  const busyPublicContent = loadCommonJsModule("server/public-content.js", [], {
    console: silentConsole,
  });
  const busyHtmlEscape = loadCommonJsModule("server/html-escape.js");
  const busySecurityPolicy = loadCommonJsModule("server/security-policy.js");
  const busySharedContent = loadCommonJsModule("js/notion-content-shared.js");
  const busyPostsDataHandler = loadCommonJsModule("api/posts-data.js", [], {
    require(specifier) {
      if (specifier === "../server/notion-server") {
        return {
          ALL_CATEGORY: "\u5168\u90e8",
          PUBLIC_CATEGORY_QUERY_MAX_LENGTH: 128,
          PUBLIC_SEARCH_QUERY_MAX_LENGTH: 256,
          async queryPublicPosts() {
            throw busyError;
          },
        };
      }
      if (specifier === "../server/public-content") return busyPublicContent;
      if (specifier === "../server/canonical-query") return canonicalQueryHelpers;
      if (specifier === "../server/request-lifecycle") return requestLifecycleHelpers;
      if (specifier === "../server/request-guard") return requestGuardHelpers;
      throw new Error(`Unexpected api/posts-data.js dependency in busy test: ${specifier}`);
    },
  });
  const busyPostDataHandler = loadCommonJsModule("api/post-data.js", [], {
    require(specifier) {
      if (specifier === "../server/notion-server") {
        return {
          async fetchPublicPost() {
            throw busyError;
          },
        };
      }
      if (specifier === "../server/public-content") return busyPublicContent;
      if (specifier === "../server/canonical-query") return canonicalQueryHelpers;
      if (specifier === "../server/request-lifecycle") return requestLifecycleHelpers;
      if (specifier === "../server/request-guard") return requestGuardHelpers;
      throw new Error(`Unexpected api/post-data.js dependency in busy test: ${specifier}`);
    },
  });
  const busySitemapHandler = loadCommonJsModule("api/sitemap.js", [], {
    require(specifier) {
      if (specifier === "../server/notion-server") {
        return {
          buildPostUrl: (id) => `https://example.com/posts/${id}`,
          getSiteOrigin: () => "https://example.com",
          async queryPublicPages() {
            throw busyError;
          },
        };
      }
      if (specifier === "../server/public-content") return busyPublicContent;
      if (specifier === "../server/canonical-query") return canonicalQueryHelpers;
      if (specifier === "../server/request-lifecycle") return requestLifecycleHelpers;
      if (specifier === "../server/request-guard") return requestGuardHelpers;
      if (specifier === "../server/public-xml") return loadCommonJsModule("server/public-xml.js");
      throw new Error(`Unexpected api/sitemap.js dependency in busy test: ${specifier}`);
    },
  });
  const busyPostSsrHandler = loadCommonJsModule("api/post.js", [], {
    __parse5ForSmokeCheck: parse5,
    console: silentConsole,
    require(specifier) {
      if (specifier === "node:path") return path;
      if (specifier === "node:fs/promises") {
        return {
          async readFile() {
            return '<!doctype html><html><head><title>Post</title></head><body><div id="postSkeleton"></div><div id="postContent"></div><div id="postEmpty"><p></p><a data-empty-link href="/blog.html">Back</a></div></body></html>';
          },
        };
      }
      if (specifier === "../server/notion-server") {
        return {
          buildPostPath: (id) => `/posts/${id}`,
          buildPostUrl: (id) => `https://example.com/posts/${id}`,
          escapeHtml: (value) => String(value ?? ""),
          async fetchPublicPost() {
            throw busyError;
          },
          getSiteName: () => "Share Everything",
          getSiteOrigin: () => "https://example.com",
        };
      }
      if (specifier === "../server/notion-config") return { readSiteConfig: () => ({}) };
      if (specifier === "../js/notion-content-shared") return busySharedContent;
      if (specifier === "../server/public-content") return busyPublicContent;
      if (specifier === "../server/canonical-query") return canonicalQueryHelpers;
      if (specifier === "../server/html-escape") return busyHtmlEscape;
      if (specifier === "../server/security-policy") return busySecurityPolicy;
      if (specifier === "../server/request-lifecycle") return requestLifecycleHelpers;
      if (specifier === "../server/request-guard") return requestGuardHelpers;
      throw new Error(`Unexpected api/post.js dependency in busy test: ${specifier}`);
    },
  });

  for (const [label, runBusyRequest] of [
    ["posts-data", (res) => busyPostsDataHandler({ method: "GET", url: "/api/posts-data", query: {} }, res)],
    ["post-data", (res) => busyPostDataHandler({ method: "GET", url: `/api/post-data?id=${canonicalPostId}`, query: { id: canonicalPostId } }, res)],
    ["sitemap", (res) => busySitemapHandler({ method: "GET", url: "/sitemap.xml", query: {} }, res)],
    ["post-ssr", (res) => busyPostSsrHandler({ method: "GET", url: `/posts/${canonicalPostId}`, query: { id: canonicalPostId } }, res)],
  ]) {
    const busyRes = createApiResponseRecorder();
    await runBusyRequest(busyRes);
    if (label === "post-ssr") assert.doesNotMatch(busyRes.textBody, /noindex/i);
    assert.equal(busyRes.statusCode, 503, `${label} should preserve single_flight_busy overload as HTTP 503`);
    assert.equal(busyRes.getHeader("retry-after"), "1", `${label} should forward Retry-After on single_flight_busy`);
    assert.equal(busyRes.getHeader("cache-control"), "no-store", `${label} should keep single_flight_busy responses uncacheable`);
  }

  const robotsHandler = loadCommonJsModule("api/robots.js");
  const noisyRobotsRes = createApiResponseRecorder();
  await robotsHandler({ method: "GET", url: "/robots.txt?cb=1", query: { cb: "1" } }, noisyRobotsRes);
  assert.equal(noisyRobotsRes.statusCode, 400, "robots.txt must reject unexpected query parameters to protect CDN cache keys");
  assert.equal(noisyRobotsRes.getHeader("cache-control"), "no-store");

  const noisySitemapRes = createApiResponseRecorder();
  await busySitemapHandler({ method: "GET", url: "/sitemap.xml?cb=1", query: { cb: "1" } }, noisySitemapRes);
  assert.equal(noisySitemapRes.statusCode, 400, "sitemap.xml must reject unexpected query parameters to protect CDN cache keys");
  assert.equal(noisySitemapRes.getHeader("cache-control"), "no-store");

  let sitemapReads = 0;
  const sitemapLimitEnv = { process: { ...process, env: { ...process.env, SITEMAP_RATE_LIMIT_PER_MINUTE: "1" } } };
  const limitedSitemapHandler = loadCommonJsModule("api/sitemap.js", [], {
    ...sitemapLimitEnv,
    require(specifier) {
      if (specifier === "../server/notion-server") {
        return {
          buildPostUrl: (id) => `https://example.com/posts/${id}`,
          getSiteOrigin: () => "https://example.com",
          async queryPublicPages() {
            sitemapReads += 1;
            return [];
          },
        };
      }
      if (specifier === "../server/public-content") return publicContentHelpers;
      if (specifier === "../server/canonical-query") return canonicalQueryHelpers;
      if (specifier === "../server/request-lifecycle") return requestLifecycleHelpers;
      if (specifier === "../server/request-guard") return loadCommonJsModule("server/request-guard.js", [], sitemapLimitEnv);
      if (specifier === "../server/public-xml") return loadCommonJsModule("server/public-xml.js");
      throw new Error(`Unexpected api/sitemap.js dependency in rate-limit test: ${specifier}`);
    },
  });
  for (const [ip, status] of [[21, 200], [21, 429], [22, 200]]) {
    const res = createApiResponseRecorder();
    await limitedSitemapHandler({
      method: "GET",
      url: "/sitemap.xml",
      query: {},
      socket: { remoteAddress: `203.0.113.${ip}` },
    }, res);
    assert.equal(res.statusCode, status, `sitemap rate limit status for client ${ip}`);
    if (status === 429) {
      assert.equal(res.getHeader("cache-control"), "no-store");
      assert.ok(Number(res.getHeader("retry-after")) > 0);
    }
  }
  assert.equal(sitemapReads, 2, "rate-limited sitemap requests must not reach Notion");

  const postDataLimitEnv = { process: { ...process, env: { ...process.env, POST_DATA_RATE_LIMIT_PER_MINUTE: "1" } } };
  const rateLimitedPostDataHandler = loadCommonJsModule("api/post-data.js", [], {
    ...postDataLimitEnv,
    require(specifier) {
      if (specifier === "../server/notion-server") {
        return {
          async fetchPublicPost(postId) {
            return { id: postId, title: "Rate limited detail", content: [] };
          },
        };
      }
      if (specifier === "../server/public-content") return publicContentHelpers;
      if (specifier === "../server/canonical-query") return canonicalQueryHelpers;
      if (specifier === "../server/request-lifecycle") return requestLifecycleHelpers;
      if (specifier === "../server/request-guard") return loadCommonJsModule("server/request-guard.js", [], postDataLimitEnv);
      throw new Error(`Unexpected api/post-data.js dependency in rate-limit test: ${specifier}`);
    },
  });
  const firstRateLimitRes = createApiResponseRecorder();
  await rateLimitedPostDataHandler({
    method: "GET",
    url: `/api/post-data?id=${canonicalPostId}`,
    query: { id: canonicalPostId },
    socket: { remoteAddress: "203.0.113.10" },
  }, firstRateLimitRes);
  assert.equal(firstRateLimitRes.statusCode, 200);
  const secondRateLimitRes = createApiResponseRecorder();
  await rateLimitedPostDataHandler({
    method: "GET",
    url: `/api/post-data?id=${canonicalPostId}`,
    query: { id: canonicalPostId },
    socket: { remoteAddress: "203.0.113.10" },
  }, secondRateLimitRes);
  assert.equal(secondRateLimitRes.statusCode, 429, "post-data should enforce per-client rate limits");
  assert.equal(secondRateLimitRes.getHeader("cache-control"), "no-store");
  assert.ok(secondRateLimitRes.getHeader("retry-after"), "post-data 429 should include Retry-After");

  const postHtmlLimitEnv = { process: { ...process, env: { ...process.env, NODE_ENV: "production", POST_HTML_RATE_LIMIT_PER_MINUTE: "1" } } };
  const rateLimitedPostSsrHandler = loadCommonJsModule("api/post.js", [], {
    __parse5ForSmokeCheck: parse5,
    console: silentConsole,
    ...postHtmlLimitEnv,
    require(specifier) {
      if (specifier === "node:path") return path;
      if (specifier === "node:fs/promises") {
        return {
          async readFile() {
            return '<!doctype html><html><head><title>Post</title></head><body><div id="postSkeleton"></div><div id="postContent"></div><div id="postEmpty"><p></p><a data-empty-link href="/blog.html">Back</a></div></body></html>';
          },
        };
      }
      if (specifier === "../server/notion-server") {
        return {
          buildPostPath: (id) => `/posts/${id}`,
          buildPostUrl: (id) => `https://example.com/posts/${id}`,
          escapeHtml: (value) => String(value ?? ""),
          async fetchPublicPost() {
            throw busyError;
          },
          getSiteName: () => "Share Everything",
          getSiteOrigin: () => "https://example.com",
        };
      }
      if (specifier === "../server/notion-config") return { readSiteConfig: () => ({}) };
      if (specifier === "../js/notion-content-shared") return busySharedContent;
      if (specifier === "../server/public-content") return busyPublicContent;
      if (specifier === "../server/canonical-query") return canonicalQueryHelpers;
      if (specifier === "../server/html-escape") return busyHtmlEscape;
      if (specifier === "../server/security-policy") return busySecurityPolicy;
      if (specifier === "../server/request-lifecycle") return requestLifecycleHelpers;
      if (specifier === "../server/request-guard") return loadCommonJsModule("server/request-guard.js", [], postHtmlLimitEnv);
      throw new Error(`Unexpected api/post.js dependency in rate-limit test: ${specifier}`);
    },
  });
  const invalidSsrRequest = {
    method: "GET", url: "/posts/invalid", query: { id: "invalid" }, socket: { remoteAddress: "203.0.113.12" },
  };
  const invalidSsrRes = createApiResponseRecorder();
  await rateLimitedPostSsrHandler(invalidSsrRequest, invalidSsrRes);
  assert.equal(invalidSsrRes.statusCode, 404);
  const repeatedInvalidRes = createApiResponseRecorder();
  await rateLimitedPostSsrHandler(invalidSsrRequest, repeatedInvalidRes);
  assert.equal(repeatedInvalidRes.statusCode, 429, "invalid ids must still consume the HTML request budget");
  assert.doesNotMatch(repeatedInvalidRes.textBody, /postSkeleton/);
  assert.ok(repeatedInvalidRes.getHeader("retry-after"));
  const firstSsrLimitRes = createApiResponseRecorder();
  await rateLimitedPostSsrHandler({
    method: "GET",
    url: `/posts/${canonicalPostId}`,
    query: { id: canonicalPostId },
    socket: { remoteAddress: "203.0.113.11" },
  }, firstSsrLimitRes);
  assert.equal(firstSsrLimitRes.statusCode, 503, "independent clients retain their own HTML request budgets");
  const secondSsrLimitRes = createApiResponseRecorder();
  await rateLimitedPostSsrHandler({
    method: "GET",
    url: `/posts/${canonicalPostId}`,
    query: { id: canonicalPostId },
    socket: { remoteAddress: "203.0.113.11" },
  }, secondSsrLimitRes);
  assert.equal(secondSsrLimitRes.statusCode, 429, "post SSR should enforce per-client rate limits");
  assert.match(secondSsrLimitRes.textBody, /data-ssr-empty="unavailable"/, "valid routes can recover using the warm shell");
  assert.equal(secondSsrLimitRes.getHeader("content-type"), "text/html; charset=utf-8");
  assert.equal(secondSsrLimitRes.getHeader("cache-control"), "no-store");
  assert.ok(secondSsrLimitRes.getHeader("retry-after"), "post SSR 429 should include Retry-After");

  let parseAttempts = 0;
  let postLoads = 0;
  const recoveringHandler = loadCommonJsModule("api/post.js", [], {
    ...postHtmlLimitEnv,
    console: silentConsole,
    __parse5ForSmokeCheck: {
      parse(...args) {
        if (++parseAttempts <= 2) throw new Error("internal template failure");
        return parse5.parse(...args);
      },
    },
    __moduleMocks: {
      "../server/notion-server": {
        ...loadCommonJsModule("server/notion-server.js"),
        async fetchPublicPost() { postLoads += 1; throw busyError; },
      },
    },
  });
  for (const [client, status] of [[1, 500], [1, 429], [2, 500], [3, 503]]) {
    const res = createApiResponseRecorder();
    await recoveringHandler({
      method: "GET", url: `/posts/${canonicalPostId}`, query: { id: canonicalPostId },
      socket: { remoteAddress: `203.0.113.${client}` },
    }, res);
    assert.equal(res.statusCode, status);
    assert.equal(res.getHeader("cache-control"), "no-store");
    assert.equal(res.getHeader("content-type"), "text/html; charset=utf-8");
    assert.ok(res.getHeader("content-security-policy"));
    if (status === 500 || status === 429) {
      if (status === 429) assert.equal(parseAttempts, 1, "over-budget requests must not retry a failed parse");
      assert.match(res.textBody, /文章暂时不可用/);
      assert.doesNotMatch(res.textBody, /<script|internal template failure|postSkeleton/);
    } else {
      assert.match(res.textBody, /data-ssr-empty="unavailable"/);
      assert.equal(res.getHeader("retry-after"), "1");
    }
  }
  assert.equal(parseAttempts, 3, "a failed template should be retried on the next request, not in its fallback");
  assert.equal(postLoads, 1);
}
