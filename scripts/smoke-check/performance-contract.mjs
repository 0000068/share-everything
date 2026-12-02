import { gzipSync } from "node:zlib";
import fs from "node:fs";
import path from "node:path";

const PAGE_BUDGETS = Object.freeze({
  "index.html": { maxRequests: 14, maxGzip: 44 * 1024 },
  "blog.html": { maxRequests: 21, maxGzip: 82 * 1024 },
  "post.html": { maxRequests: 23, maxGzip: 94 * 1024 },
});

function readAttribute(tag, name) {
  return tag.match(new RegExp(`\\b${name}="([^"]+)"`, "i"))?.[1] || "";
}

function collectCriticalAssetUrls(html) {
  const urls = [];
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const rel = readAttribute(tag, "rel");
    if (rel !== "stylesheet" && rel !== "modulepreload") continue;
    const href = readAttribute(tag, "href");
    if (href.startsWith("/")) urls.push(href);
  }
  for (const match of html.matchAll(/<script\b[^>]*\bsrc="[^"]+"[^>]*>/gi)) {
    const src = readAttribute(match[0], "src");
    if (src.startsWith("/")) urls.push(src);
  }
  return [...new Set(urls)];
}

function readLocalAsset(rootDir, assetUrl) {
  const pathname = new URL(assetUrl, "https://local.invalid").pathname;
  const file = path.resolve(rootDir, `.${pathname}`);
  const relativePath = path.relative(rootDir, file);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new Error(`Critical asset escaped project root: ${assetUrl}`);
  }
  return fs.readFileSync(file);
}

export function collectPagePerformanceMetrics(rootDir, html) {
  const assetUrls = collectCriticalAssetUrls(html);
  let gzipBytes = gzipSync(html, { level: 6 }).length;
  let rawJsBytes = 0;
  for (const url of assetUrls) {
    const bytes = readLocalAsset(rootDir, url);
    gzipBytes += gzipSync(bytes, { level: 6 }).length;
    if (new URL(url, "https://local.invalid").pathname.endsWith(".js")) rawJsBytes += bytes.length;
  }
  return { assetUrls, requestCount: 1 + assetUrls.length, gzipBytes, rawJsBytes };
}

function assertBudget(assert, label, metrics) {
  const budget = PAGE_BUDGETS[label];
  assert.ok(metrics.requestCount <= budget.maxRequests, `${label} critical request count ${metrics.requestCount} exceeded ${budget.maxRequests}`);
  assert.ok(metrics.gzipBytes <= budget.maxGzip, `${label} critical bytes ${metrics.gzipBytes} exceeded ${budget.maxGzip}`);
}

export function runPerformanceContractChecks({ assert, pageHtmlByLabel, rootDir, sourceText }) {
  for (const [label, html] of pageHtmlByLabel) {
    const metrics = collectPagePerformanceMetrics(rootDir, html);
    assertBudget(assert, label, metrics);
    console.log(label + ": " + metrics.requestCount + " critical requests, " + metrics.gzipBytes + " gzip B, " + metrics.rawJsBytes + " uncompressed JS B");
    const { maxRequests, maxGzip } = PAGE_BUDGETS[label];
    assert.throws(() => assertBudget(assert, label, { requestCount: maxRequests + 1, gzipBytes: 0 }), /request count/);
    assert.throws(() => assertBudget(assert, label, { requestCount: 0, gzipBytes: maxGzip + 1 }), /critical bytes/);
  }

  assert.doesNotMatch(sourceText, /fonts\.(?:googleapis|gstatic)(?:\.cn)?/i, "critical source should contain no external Google font host");
  const blogHtml = pageHtmlByLabel.find(([label]) => label === "blog.html")?.[1] || "";
  assert.ok(
    blogHtml.includes("data-blog-bootstrap") && blogHtml.indexOf("data-blog-bootstrap") < blogHtml.indexOf("data-spa-runtime"),
    "blog data bootstrap should execute before app.js",
  );
  assert.doesNotMatch(
    blogHtml,
    /\/js\/notion-article-renderer\.js(?:\?|")/,
    "blog critical assets should not include the article shell renderer",
  );
  assert.doesNotMatch(
    blogHtml,
    /\/js\/notion-content\.js(?:\?|")/,
    "blog critical assets should not include the full article block renderer",
  );
}
