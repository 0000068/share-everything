import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../lib/is-main.mjs";
import { buildStaticSite } from "../build-static.mjs";
import { buildMobileFallbacks } from "../build-mobile-fallbacks.mjs";
import { computeExpectedAssetVersion, readAssetVersion } from "../lib/asset-fingerprint.mjs";
import { findLinkByRel, findMetaByProperty, parseHtml } from "../lib/html-rewriter.mjs";
import { installVisualNotionFixture, VISUAL_POST_ID } from "../fixtures/visual-api-fixtures.mjs";
import { createApiResponseRecorder } from "./harness.mjs";
import notionConfig from "../../server/notion-config.js";
import { checkSiteBrand } from "./site-brand.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = fileURLToPath(import.meta.url);
const metaScript = path.join(root, "scripts/inject-site-meta.mjs");
const attribute = (node, key) => node?.attrs.find(attr => attr.name === key)?.value;

function checkUrls(html, origin, pathname) {
  const doc = parseHtml(html);
  assert.equal(attribute(findLinkByRel(doc, "canonical"), "href"), origin + pathname);
  assert.equal(attribute(findMetaByProperty(doc, "og:url"), "content"), origin + pathname);
  const image = new URL(attribute(findMetaByProperty(doc, "og:image"), "content"));
  assert.equal(image.origin, origin);
  assert.equal(image.pathname, "/og-image.jpg");
  assert.ok(image.searchParams.get("v"));
}

async function checkRuntime(origin) {
  installVisualNotionFixture();
  const require = createRequire(path.resolve("package.json"));
  const config = require("./site.config.json");
  const service = require("./server/post-service.js");
  assert.equal(service.DEFAULT_POST_PAGE_SIZE, config.pageSize);
  const postPath = "/posts/" + VISUAL_POST_ID;
  for (const [handler, url] of [["post", postPath], ["robots", "/robots.txt"], ["sitemap", "/sitemap.xml"], ["rss", "/rss.xml"]]) {
    const res = createApiResponseRecorder();
    await require("./api/" + handler + ".js")({ method: "GET", url, query: handler === "post" ? { id: VISUAL_POST_ID } : {}, headers: {} }, res);
    assert.equal(res.statusCode, 200, handler);
    if (handler === "post") {
      checkUrls(res.textBody, origin, postPath);
      assert.ok(res.textBody.includes("<title>SSR fixture article | " + config.siteName + "</title>"));
      assert.ok(res.textBody.includes("SSR fixture section"));
    } else if (handler === "robots") {
      assert.ok(res.textBody.includes("Sitemap: " + origin + "/sitemap.xml"));
    } else if (handler === "rss") {
      assert.ok(res.textBody.includes("<link>" + origin + postPath + "</link>"));
      assert.ok(res.textBody.includes(origin + '/rss.xml"'));
    } else {
      for (const pathname of ["/", "/blog.html", postPath]) assert.ok(res.textBody.includes("<loc>" + origin + pathname + "</loc>"));
    }
  }
}

const template = { repository: "author/blog", siteUrl: "https://source.example.invalid" };
const vercelFork = {
  VERCEL: "1", VERCEL_ENV: "production", VERCEL_GIT_REPO_OWNER: "new-owner", VERCEL_GIT_REPO_SLUG: "blog",
  VERCEL_PROJECT_PRODUCTION_URL: "fork-2.example.invalid", VERCEL_URL: "preview.example.invalid",
};

function checkOriginPolicy() {
  const config = { templateSource: template, siteUrl: template.siteUrl };
  const resolve = (overrides) => notionConfig.resolveSiteOrigin(config, { ...vercelFork, ...overrides });
  assert.equal(resolve({ VERCEL_ENV: "preview" }), "https://fork-2.example.invalid");
  assert.equal(resolve({ SITE_URL: "https://custom.example.invalid" }), "https://custom.example.invalid");
  assert.equal(notionConfig.resolveSiteOrigin({ ...config, siteUrl: "https://explicit.example" }, vercelFork), "https://explicit.example");
  for (const [host, expected] of [
    ["blog.中国", "https://blog.xn--fiqs8s"],
    ["blog.xn--fiqs8s", "https://blog.xn--fiqs8s"],
    ["BLOG.XN--FIQS8S", "https://blog.xn--fiqs8s"],
    ["xn--fiqs8s.example", "https://xn--fiqs8s.example"],
    [`a.${"b".repeat(63)}.com`, `https://a.${"b".repeat(63)}.com`],
  ]) assert.equal(resolve({ VERCEL_PROJECT_PRODUCTION_URL: host }), expected, `valid production host: ${host}`);
  for (const env of [
    { VERCEL: "" }, { VERCEL_GIT_REPO_OWNER: "AUTHOR" }, { VERCEL_GIT_REPO_OWNER: "" }, { VERCEL_GIT_REPO_SLUG: "" },
    ...[
      "", "https://bad.example", "host.invalid/path", "a@b.invalid", "host:80", "bad.example?x",
      "*.example.com", "example.com.", ".example.com", "a..b.com", "localhost", "127.0.0.1", "blog.123",
      "blog.xn--", "blog.xn--invalid---", "blog.xn--a", `a.${"b".repeat(64)}.com`, `blog.xn--${"a".repeat(60)}`,
    ].map(host => ({ VERCEL_PROJECT_PRODUCTION_URL: host })),
  ]) assert.equal(resolve(env), template.siteUrl);
}

function checkFork(directory, number) {
  const origin = "https://fork-" + number + ".example.invalid";
  const siteName = "Fork " + number;
  const config = {
    siteName, templateSource: template, siteUrl: template.siteUrl, shortName: "F" + number,
    subtitle: "Independent & open", pageSize: 2 + number,
    titles: { home: "{siteName} Journal", blog: "{siteName} / {title}", article: "{title} | {siteName}" },
    theme_color: "#334455", background_color: "#eef0ff",
    categoryNavigation: { featured: { name: number === 1 ? "全部" : "收藏" } },
  };
  fs.mkdirSync(directory);
  for (const name of ["index.html", "blog.html", "post.html", "manifest.webmanifest", "favicon.png", "og-image.jpg", "css", "js", "assets", "api", "server"]) {
    fs.cpSync(path.join(root, name), path.join(directory, name), { recursive: true });
  }
  fs.symlinkSync(path.join(root, "node_modules"), path.join(directory, "node_modules"), "junction");
  const file = name => path.join(directory, name);
  const read = name => fs.readFileSync(file(name), "utf8");
  fs.writeFileSync(file("site.config.json"), JSON.stringify(config));
  fs.writeFileSync(file("index.html"), read("index.html").replace("hero-title", "new-heading").replaceAll("btn-tooltip", "new-label").replace('id="ctaStart"', 'id="new-cta"'));
  fs.writeFileSync(file("post.html"), read("post.html").replace('id="postContent"', 'id="new-article-body"'));
  const override = number === 1 ? origin : "";
  const env = { ...process.env, ...vercelFork, SITE_URL: override, VISUAL_SITE_URL: override };
  const run = (args) => execFileSync(process.execPath, args, { cwd: directory, env, timeout: 20_000 });
  run([metaScript]);
  const version = computeExpectedAssetVersion(directory);
  for (const image of ["favicon.png", "og-image.jpg"]) {
    const original = fs.readFileSync(file(image));
    fs.appendFileSync(file(image), Buffer.from([number]));
    assert.notEqual(computeExpectedAssetVersion(directory), version, image + " must change the content fingerprint");
    fs.writeFileSync(file(image), original);
  }
  fs.cpSync(path.join(root, "scripts/lib"), file("scripts/lib"), { recursive: true });
  fs.copyFileSync(path.join(root, "scripts/stamp-asset-version.mjs"), file("scripts/stamp-asset-version.mjs"));
  fs.appendFileSync(file("og-image.jpg"), Buffer.from([number]));
  run([file("scripts/stamp-asset-version.mjs")]);
  assert.notEqual(readAssetVersion(directory), version);
  run([metaScript]);
  checkUrls(read("index.html"), template.siteUrl, "/");
  checkUrls(read("blog.html"), template.siteUrl, "/blog.html");
  buildStaticSite(directory);
  run([metaScript, "--deploy"]);
  assert.equal(fs.existsSync(file("dist/post.html")), false);
  const indexHtml = read("dist/index.html"), blogHtml = read("dist/blog.html");
  const icon = attribute(findLinkByRel(parseHtml(indexHtml), "icon"), "href");
  assert.equal(icon, "/favicon.png?v=" + readAssetVersion(directory));
  assert.ok(indexHtml.includes(origin + "/og-image.jpg?v=" + readAssetVersion(directory)));
  checkUrls(indexHtml, origin, "/");
  checkUrls(blogHtml, origin, "/blog.html");
  checkSiteBrand({ config, siteName, indexHtml, blogHtml, postHtml: read("post.html"), manifest: JSON.parse(read("dist/manifest.webmanifest")) });
  assert.ok(indexHtml.includes('data-page-size="' + config.pageSize + '"'));
  assert.ok(indexHtml.includes("&amp;view=category"));
  run([script, "--fork-worker", origin]);
}

export function checkForkDeployments() {
  checkOriginPolicy();
  const css = "main { color: navy; }\n";
  assert.equal(buildMobileFallbacks(css), css);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blog-forks-"));
  try {
    for (const number of [1, 2]) checkFork(path.join(tmp, String(number)), number);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (isMain(import.meta) && process.argv[2] === "--fork-worker") {
  await checkRuntime(process.argv[3]);
}
