import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { isMain } from "../lib/is-main.mjs";
import { assert, createJsonResponse, loadCommonJsModule, read } from "./harness.mjs";

const siteConfigPath = fileURLToPath(new URL("../../site.config.json", import.meta.url));

// Exercise the real config reader and navigation code without replacing other file reads.
export function mockSiteConfig(categoryNavigation = {}) {
  const source = JSON.stringify({ siteUrl: "https://fixture.example", categoryNavigation });
  return {
    "node:fs": {
      ...fs,
      readFileSync(file, ...args) {
        return file === siteConfigPath ? source : fs.readFileSync(file, ...args);
      },
    },
  };
}

export function assertCategoryOrder(categories, names, message) {
  assert.deepEqual(
    Array.from(categories, ({ view, name }) => [view, name]),
    [["all", "全部"], ...names.map(name => ["category", name])],
    message,
  );
}

const databaseId = "aa11bb22cc33dd44ee55ff6600112233";
const navigation = loadCommonJsModule("server/category-navigation.js");
const utils = loadCommonJsModule("js/notion-content-utils.js");
const options = [{ name: "Tech", color: "blue" }, { name: "AI", color: "purple" }, { name: "全部" }, { name: "收藏" }];
const posts = ["AI", "Tech"].map((category, index) => ({
  id: index ? "plain" : "covered",
  parent: { database_id: databaseId },
  cover: index ? null : { external: { url: "https://images.example/cover.png" } },
  properties: {
    Name: { name: "Name", type: "title", title: [{ plain_text: index ? "Plain title" : "Covered title" }] },
    Excerpt: { name: "Excerpt", type: "rich_text", rich_text: [{ plain_text: index ? "Notes" : "First excerpt" }] },
    Tags: { name: "Tags", type: "multi_select", multi_select: [{ name: index ? "TypeScript" : "Photos" }] },
    Category: { name: "Category", type: "select", select: { name: category } },
  },
}));

function postFixture({ categoryNavigation, ttl = "120000", hasSelect = true } = {}) {
  const counts = { metadata: 0, options: 0, lookups: 0, queries: 0 };
  const indexed = [];
  const service = loadCommonJsModule("server/post-service.js", [], {
    process: { env: {
      VERCEL: "1", NOTION_TOKEN: "post-fixture", NOTION_DATABASE_ID: databaseId,
      IMAGE_PROXY_SIGNING_SECRET: "post-service-fixture-signing-key-1234",
      DATABASE_METADATA_TTL_MS: ttl, PUBLIC_PAGE_SUMMARY_CACHE_TTL_MS: ttl,
    } },
    __moduleMocks: {
      ...(categoryNavigation ? mockSiteConfig(categoryNavigation) : {}),
      "./notion-content-utils": {
        ...utils,
        buildPostSearchText(post) {
          indexed.push(post.id);
          return utils.buildPostSearchText(post);
        },
      },
      "./category-navigation": {
        ...navigation,
        buildCategoryOptionLookup(entries) {
          counts.lookups += 1;
          return navigation.buildCategoryOptionLookup(entries);
        },
      },
    },
    async fetch(url, init) {
      const { pathname } = new URL(url);
      if (pathname.endsWith(`/databases/${databaseId}`)) {
        counts.metadata += 1;
        const properties = { Name: { name: "Name", type: "title" } };
        if (hasSelect) properties.Category = {
          name: "Category", type: "select",
          select: { get options() { counts.options += 1; return options; } },
        };
        // Return the object directly so encoding the fixture does not count as a read.
        return { ok: true, json: async () => ({ properties }) };
      }
      if (pathname.endsWith(`/databases/${databaseId}/query`)) {
        counts.queries += 1;
        const category = JSON.parse(init.body).filter?.select?.equals;
        const results = posts.filter(post => !category || post.properties.Category.select.name === category);
        return createJsonResponse({ results, has_more: false });
      }
      if (pathname.endsWith("/pages/covered")) return createJsonResponse(posts[0]);
      if (pathname.endsWith("/blocks/covered/children")) return createJsonResponse({ results: [], has_more: false });
      throw new Error(`Unexpected post fixture path ${pathname}`);
    },
  });
  return { service, counts, indexed };
}

export async function runPostServiceRegressionChecks() {
  const gradient = "linear-gradient(135deg, #112233, #445566)";
  const { service, counts, indexed } = postFixture({ categoryNavigation: {
    featured: { name: "全部", label: "推荐" },
    order: ["AI", "收藏", "Tech"], displayNames: { AI: "AI Lab" }, emojis: { AI: "🤖" },
    colors: { AI: { text: "#123456", gradient } },
  } });
  const list = await service.queryPublicPosts();
  const detail = await service.fetchPublicPost("covered");
  assertCategoryOrder(list.categories, ["全部", "AI", "收藏", "Tech"], "real categories may share system view names");
  assert.equal(list.categories[1].label, "推荐");
  assert.equal(list.categories[2].emoji, "🤖");
  assert.equal(list.categories[2].label, "AI Lab");
  for (const post of [list.results[0], detail]) {
    assert.equal(post.categoryLabel, "AI Lab");
    assert.equal(post.categoryColor.color, "#123456");
    assert.equal(post.coverGradient, gradient);
    assert.match(post.coverImageSignature, /^[\w-]{43}$/);
  }
  assert.equal(detail.coverImageSignature, list.results[0].coverImageSignature);
  assert.equal(Object.hasOwn(list.results[1], "coverImageSignature"), false);
  assert.deepEqual(indexed, [], "listing and detail mapping must not index text eagerly");

  const cached = service.getCachedPublicPageSummaries().pages;
  const before = JSON.stringify(cached);
  for (const post of cached) {
    assert.equal(Object.hasOwn(post, "_searchText"), false);
    Object.freeze(post);
  }
  const first = await service.queryPublicPosts({ category: "AI", search: " COVERED  title " });
  assert.equal(first.results[0].coverImageSignature, detail.coverImageSignature);
  assert.deepEqual(indexed, ["covered"], "index only summaries that passed the category filter");
  for (const [search, ids] of [
    ["script", ["plain"]],
    ["First\texcerpt", ["covered"]],
    ["TITLE", ["covered", "plain"]],
    ["AI Lab", []],
  ]) {
    const page = await service.queryPublicPosts({ search });
    assert.deepEqual(Array.from(page.results, post => post.id), ids);
    assert.ok(!JSON.stringify(page).includes("_searchText"));
  }
  assert.deepEqual(indexed, ["covered", "plain"], "index each signed or unsigned summary once across searches");
  assert.equal(JSON.stringify(cached), before, "search and decoration must not alter cached summaries");
  assert.deepEqual(counts, { metadata: 1, options: 1, lookups: 1, queries: 1 }, "listing and detail share category metadata");

  const uncached = postFixture({ ttl: "0", categoryNavigation: {
    featured: { name: "Tech", label: "技术精选", color: { text: "#654321" } },
  } });
  const [tech] = await Promise.all(["", "plain"].map(search => uncached.service.queryPublicPosts({ category: "Tech", search })));
  assert.equal(tech.results[0].categoryLabel, "技术精选");
  assert.equal(tech.results[0].categoryColor.color, "#654321");
  assert.deepEqual(uncached.counts, { metadata: 1, options: 1, lookups: 1, queries: 1 }, "one snapshot per cold category flight even at TTL zero");
  assert.equal(uncached.service.getCachedDatabaseMetadata(), null);
  await uncached.service.queryPublicPosts();
  assert.equal(uncached.service.getCachedPublicPageSummaries(), null);
  assert.deepEqual(uncached.counts, { metadata: 2, options: 2, lookups: 2, queries: 2 }, "the next operation needs a fresh snapshot");

  const drift = postFixture({ categoryNavigation: {}, ttl: "0", hasSelect: false });
  assert.equal((await drift.service.queryPublicPosts({ category: "Tech" })).total, 1);
  assert.equal(drift.counts.metadata, 1, "falling back to a full query must reuse the original metadata");
  assert.equal((await drift.service.queryPublicPages({ category: "Tech" })).length, 1);
  assert.equal(drift.counts.metadata, 2, "direct page queries also reuse metadata on schema drift");

  const feed = postFixture({ categoryNavigation: {} });
  await feed.service.queryPublicPages();
  assert.deepEqual(feed.counts, { metadata: 1, options: 0, lookups: 0, queries: 1 }, "feed queries need no category presentation");

  const configured = await postFixture().service.queryPublicPosts({ pageSize: 2 });
  const site = navigation.createCategoryNavigation(JSON.parse(read("site.config.json")).categoryNavigation);
  const expected = site.buildPublicCategories({
    database: { properties: { Category: { select: { options } } } },
    schema: { category: { name: "Category", type: "select" } },
  });
  assert.equal(JSON.stringify(configured.categories), JSON.stringify(expected), "the site's config must reach list navigation");
}

if (isMain(import.meta)) {
  await runPostServiceRegressionChecks();
  console.log("Post service regressions passed.");
}
