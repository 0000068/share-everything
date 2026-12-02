import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { escapeHtmlAttribute } from "./lib/html-escape.mjs";
import path from "node:path";
import {
  findElement,
  findElementById,
  findLinkByRel,
  findMetaByName,
  findMetaByProperty,
  parseHtml,
  setAttribute,
} from "./lib/html-rewriter.mjs";

const localRequire = createRequire(import.meta.url);
const { getSitePresentation, formatSiteTitle } = localRequire("../js/notion-content-shared.js");

const pages = [
  { file: "index.html", pathname: "/", kind: "home", label: "", heroTitle: true },
  { file: "blog.html", pathname: "/blog.html", kind: "blog", label: "总览" },
  { file: "post.html", pathname: "/post.html", kind: "post", label: "文章" },
];
const sharedModulePreloadPaths = [
  "notion-content-shared.js",
  "runtime-core.js",
  "site-utils.js",
  "ui-effects.js",
  "seo-meta.js",
  "spa-router.js",
];
const pageModulePreloadPaths = {
  "index.html": ["common.js", "index-page.js"],
  "blog.html": [
    "blog-bootstrap.js",
    "notion-content-utils.js",
    "notion-content-url.js",
    "notion-api.js",
    "bookmark.js",
    "blog-page.js",
  ],
  "post.html": [
    "common.js",
    "notion-content-utils.js",
    "notion-content-url.js",
    "notion-article-renderer.js",
    "notion-content.js",
    "notion-api.js",
    "bookmark.js",
    "post-page.js",
  ],
};
const modulePreloadsStartMarker = "<!-- SITE_MODULE_PRELOADS_START -->";
const modulePreloadsEndMarker = "<!-- SITE_MODULE_PRELOADS_END -->";
const checkOnly = process.argv.includes("--check");
const deploy = process.argv.includes("--deploy");
const manifestPath = "/manifest.webmanifest";


function normalizeSiteOrigin(value) {
  const url = new URL(String(value || "").trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("site.config.json siteUrl must use http or https");
  }
  url.username = "";
  url.password = "";
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url.href.replace(/\/+$/, "");
}

function readAssetVersion(appSource) {
  const match = String(appSource || "").match(/const\s+ASSET_VERSION\s*=\s*"([^"]+)";/);
  if (!match) {
    throw new Error("Unable to read app.js ASSET_VERSION");
  }
  return match[1];
}

function readFeaturedName(config) {
  const featuredName = config?.categoryNavigation?.featured?.name;
  return typeof featuredName === "string" && featuredName.trim()
    ? featuredName.trim()
    : "精选";
}

function requireNode(node, label) {
  if (!node?.sourceCodeLocation) throw new Error(`Unable to update ${label}`);
  return node;
}

function attrValue(node, name) {
  return node.attrs?.find((attr) => attr.name === name)?.value || "";
}

function renderAttributes(node) {
  return (node.attrs || [])
    .map((attr) => ` ${attr.name}="${escapeHtmlAttribute(attr.value)}"`)
    .join("");
}

function renderStartTag(node) {
  return `<${node.tagName}${renderAttributes(node)}>`;
}

function renderVoidTag(node) {
  return `<${node.tagName}${renderAttributes(node)} />`;
}

function replaceNode(ranges, node, markup) {
  ranges.push({
    start: node.sourceCodeLocation.startOffset,
    end: node.sourceCodeLocation.endOffset,
    markup,
  });
}

function replaceStartTag(ranges, node, markup = renderStartTag(node)) {
  ranges.push({
    start: node.sourceCodeLocation.startTag.startOffset,
    end: node.sourceCodeLocation.startTag.endOffset,
    markup,
  });
}

function replaceInner(ranges, node, markup) {
  ranges.push({
    start: node.sourceCodeLocation.startTag.endOffset,
    end: node.sourceCodeLocation.endTag.startOffset,
    markup,
  });
}

function insertAfter(ranges, node, markup) {
  ranges.push({
    start: node.sourceCodeLocation.endOffset,
    end: node.sourceCodeLocation.endOffset,
    markup,
  });
}

function applyRanges(source, ranges) {
  const indexed = ranges.map((range, order) => ({ ...range, order }));
  indexed.sort((a, b) => (b.start !== a.start ? b.start - a.start : b.order - a.order));
  for (let i = 0; i < indexed.length - 1; i += 1) {
    if (indexed[i + 1].end > indexed[i].start) {
      throw new Error(
        `applyRanges: overlapping ranges [${indexed[i + 1].start},${indexed[i + 1].end}) and [${indexed[i].start},${indexed[i].end})`,
      );
    }
  }
  return indexed.reduce((nextSource, { start, end, markup }) => (
    `${nextSource.slice(0, start)}${markup}${nextSource.slice(end)}`
  ), source);
}

function upsertNamedMeta(doc, ranges, { name, content, insertAfterName, fallbackAnchor = null, label }) {
  const node = findMetaByName(doc, name);
  if (node) {
    setAttribute(node, "name", name);
    setAttribute(node, "content", content);
    replaceNode(ranges, requireNode(node, label), renderVoidTag(node));
    return node;
  }

  const anchor = requireNode(findMetaByName(doc, insertAfterName) || fallbackAnchor, label);
  insertAfter(ranges, anchor, `\n    <meta name="${name}" content="${escapeHtmlAttribute(content)}" />`);
  return anchor;
}

function upsertApplicationName(doc, ranges, siteName) {
  const node = findMetaByName(doc, "application-name");
  if (node) {
    setAttribute(node, "content", siteName);
    replaceNode(ranges, requireNode(node, "application-name"), renderVoidTag(node));
    return node;
  }

  const anchor = requireNode(findMetaByName(doc, "theme-color"), "application-name");
  insertAfter(ranges, anchor, `\n    <meta name="application-name" content="${escapeHtmlAttribute(siteName)}" />`);
  return anchor;
}

function upsertLinkNode(doc, ranges, { rel, href, attrs = {}, insertAfterRel, label }) {
  const node = findLinkByRel(doc, rel);
  if (node) {
    setAttribute(node, "rel", rel);
    setAttribute(node, "href", href);
    for (const [name, value] of Object.entries(attrs)) {
      setAttribute(node, name, value);
    }
    replaceNode(ranges, requireNode(node, label), renderVoidTag(node));
    return node;
  }

  const attrMarkup = Object.entries(attrs)
    .map(([name, value]) => ` ${name}="${escapeHtmlAttribute(value)}"`)
    .join("");
  const anchor = requireNode(findLinkByRel(doc, insertAfterRel), label);
  insertAfter(ranges, anchor, `\n    <link rel="${rel}"${attrMarkup} href="${escapeHtmlAttribute(href)}" />`);
  return anchor;
}

function upsertStandaloneMetadata(doc, ranges, siteName) {
  const applicationName = upsertApplicationName(doc, ranges, siteName);
  const mobileCapable = upsertNamedMeta(doc, ranges, {
    name: "mobile-web-app-capable",
    content: "yes",
    insertAfterName: "application-name",
    fallbackAnchor: applicationName,
    label: "mobile web app capable",
  });
  const appleCapable = upsertNamedMeta(doc, ranges, {
    name: "apple-mobile-web-app-capable",
    content: "yes",
    insertAfterName: "mobile-web-app-capable",
    fallbackAnchor: mobileCapable,
    label: "apple mobile web app capable",
  });
  const appleStatus = upsertNamedMeta(doc, ranges, {
    name: "apple-mobile-web-app-status-bar-style",
    content: "black-translucent",
    insertAfterName: "apple-mobile-web-app-capable",
    fallbackAnchor: appleCapable,
    label: "apple mobile status bar style",
  });
  upsertNamedMeta(doc, ranges, {
    name: "apple-mobile-web-app-title",
    content: siteName,
    insertAfterName: "apple-mobile-web-app-status-bar-style",
    fallbackAnchor: appleStatus,
    label: "apple mobile web app title",
  });
  upsertLinkNode(doc, ranges, {
    rel: "manifest",
    href: manifestPath,
    insertAfterRel: "icon",
    label: "web app manifest link",
  });
  return applicationName;
}

function buildWebManifest(brand, assetVersion) {
  const versionedIcon = (filename) => `/assets/${filename}?v=${encodeURIComponent(assetVersion)}`;
  return `${JSON.stringify({
    name: brand.name,
    short_name: brand.shortName,
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: brand.backgroundColor,
    theme_color: brand.themeColor,
    icons: [
      {
        src: versionedIcon("icon-192.png"),
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: versionedIcon("icon-512.png"),
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: versionedIcon("icon-maskable-512.png"),
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  }, null, 2)}\n`;
}

function updateHeroTitle(doc, ranges, siteName) {
  const node = requireNode(findElement(doc, node => node.attrs?.some(attr => attr.name === "data-site-title")) || findElement(doc, (candidate) => candidate.tagName === "h1" && attrValue(candidate, "class").split(/\s+/).includes("hero-title")), "hero title");
  replaceInner(ranges, node, escapeHtmlAttribute(siteName));
}

function updateMetaProperty(doc, ranges, property, content) {
  const node = requireNode(findMetaByProperty(doc, property), property);
  setAttribute(node, "content", content);
  replaceNode(ranges, node, renderVoidTag(node));
}

function updateMetaName(doc, ranges, name, content) {
  const node = requireNode(findMetaByName(doc, name), name);
  setAttribute(node, "content", content);
  replaceNode(ranges, node, renderVoidTag(node));
}

function updatePageMeta(doc, ranges, { canonicalUrl, ogImageUrl, page, brand, faviconPath }) {
  const siteName = brand.name;
  const title = formatSiteTitle(brand.titles[page.kind], { siteName, title: page.label });
  const ogTitle = page.kind === "post" ? siteName : title;
  const description = page.heroTitle ? [siteName, brand.subtitle].filter(Boolean).join(" — ") : null;
  const root = requireNode(findElement(doc, node => node.tagName === "html"), "html");
  setAttribute(root, "data-page-size", String(brand.pageSize));
  setAttribute(root, "data-blog-title", brand.titles.blog);
  setAttribute(root, "data-article-title", brand.titles.article);
  replaceStartTag(ranges, root);
  updateMetaName(doc, ranges, "theme-color", brand.themeColor);
  if (page.heroTitle) updateMetaProperty(doc, ranges, "og:description", brand.subtitle);
  upsertStandaloneMetadata(doc, ranges, siteName);
  replaceInner(ranges, requireNode(findElement(doc, (node) => node.tagName === "title"), "title"), escapeHtmlAttribute(title));
  if (typeof description === "string" && description) {
    updateMetaName(doc, ranges, "description", description);
  }
  updateMetaProperty(doc, ranges, "og:title", ogTitle);
  updateMetaProperty(doc, ranges, "og:url", canonicalUrl);
  updateMetaProperty(doc, ranges, "og:image", ogImageUrl);
  updateMetaProperty(doc, ranges, "og:image:alt", siteName);
  upsertLinkNode(doc, ranges, {
    rel: "canonical",
    href: canonicalUrl,
    label: "canonical",
  });
  upsertLinkNode(doc, ranges, {
    rel: "icon",
    href: faviconPath,
    attrs: { type: "image/png" },
    label: "favicon",
  });
  if (page.heroTitle) {
    updateHeroTitle(doc, ranges, siteName);
  }
}

function findUniqueMarker(source, marker, label) {
  const index = source.indexOf(marker);
  if (index < 0) throw new Error(`Unable to update ${label}: missing ${marker}`);
  if (source.indexOf(marker, index + marker.length) >= 0) {
    throw new Error(`Unable to update ${label}: duplicate ${marker}`);
  }
  return index;
}

function updateModulePreloads(source, ranges, assetVersion, pageFile) {
  const start = findUniqueMarker(source, modulePreloadsStartMarker, "modulepreload hints");
  const end = findUniqueMarker(source, modulePreloadsEndMarker, "modulepreload hints");
  const contentStart = start + modulePreloadsStartMarker.length;
  if (end <= contentStart) {
    throw new Error("Unable to update modulepreload hints: end marker must follow start marker");
  }

  const paths = [...new Set([
    ...sharedModulePreloadPaths,
    ...(pageModulePreloadPaths[pageFile] || []),
  ])];
  const markup = paths
    .map((filename) => `    <link rel="modulepreload" href="/js/${filename}?v=${escapeHtmlAttribute(assetVersion)}" />`)
    .join("\n");
  ranges.push({
    start: contentStart,
    end,
    markup: `\n${markup}\n    `,
  });
}

function updateFeaturedCta(doc, ranges, featuredName) {
  const cta = requireNode(findElement(doc, node => node.attrs?.some(attr => attr.name === "data-featured-link")) || findElementById(doc, "ctaStart"), "featured CTA");
  const featuredHref = `/blog.html?category=${encodeURIComponent(featuredName)}${["全部", "收藏"].includes(featuredName) ? "&view=category" : ""}`;
  setAttribute(cta, "href", featuredHref);
  setAttribute(cta, "aria-label", featuredName);
  replaceStartTag(ranges, cta);
  const tooltip = requireNode(findElement(cta, node => node.attrs?.some(attr => attr.name === "data-featured-label")) || findElement(cta, (node) => node.tagName === "span" && attrValue(node, "class").split(/\s+/).includes("btn-tooltip")), "featured CTA tooltip");
  replaceInner(ranges, tooltip, escapeHtmlAttribute(featuredName));
}

const config = JSON.parse(await readFile("site.config.json", "utf8"));
const appSource = await readFile("js/app.js", "utf8");
const siteOrigin = normalizeSiteOrigin((deploy && process.env.SITE_URL) || config.siteUrl);
const brand = getSitePresentation(config);
const featuredName = readFeaturedName(config);
const assetVersion = readAssetVersion(appSource);
const changedFiles = [];
const ogImagePath = `/og-image.jpg?v=${assetVersion}`;
const faviconPath = `/favicon.png?v=${assetVersion}`;

for (const page of pages) {
  if (deploy && page.file === "post.html") continue;
  const output = deploy ? path.join("dist", page.file) : page.file;
  const source = await readFile(output, "utf8");
  const canonicalUrl = `${siteOrigin}${page.pathname}`;
  const ogImageUrl = `${siteOrigin}${ogImagePath}`;
  const doc = parseHtml(source);
  const ranges = [];
  updatePageMeta(doc, ranges, { canonicalUrl, ogImageUrl, page, brand, faviconPath });
  updateModulePreloads(source, ranges, assetVersion, page.file);
  if (page.file === "index.html") {
    updateFeaturedCta(doc, ranges, featuredName);
  }
  const nextSource = applyRanges(source, ranges);

  if (nextSource !== source) {
    changedFiles.push(page.file);
    if (!checkOnly) {
      await writeFile(output, nextSource);
    }
  }
}

const manifestFile = deploy ? path.join("dist", "manifest.webmanifest") : "manifest.webmanifest";
const manifestSource = await readFile(manifestFile, "utf8");
const nextManifestSource = buildWebManifest(brand, assetVersion);
if (nextManifestSource !== manifestSource) {
  changedFiles.push("manifest.webmanifest");
  if (!checkOnly) {
    await writeFile(manifestFile, nextManifestSource);
  }
}

if (checkOnly && changedFiles.length > 0) {
  console.error(`Static site metadata is out of sync: ${changedFiles.join(", ")}`);
  process.exit(1);
}

if (!checkOnly && changedFiles.length > 0) {
  console.log(`Updated static site metadata: ${changedFiles.join(", ")}`);
}
