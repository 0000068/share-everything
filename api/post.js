const fs = require("node:fs/promises");
const path = require("node:path");
const { hasCanonicalRequestSearch } = require("../server/canonical-query");

const {
  buildArticleStructuredData,
  buildPostPath,
  buildPostUrl,
  escapeHtml,
  fetchPublicPost,
  getSiteName,
  getSiteOrigin,
  renderPostArticle,
  renderPostContent,
  resolveShareImageUrl,
} = require("../server/notion-server");
const { getSitePresentation, formatSiteTitle, DEFAULT_SHARE_IMAGE_PATH } = require("../js/notion-content-shared");
const {
  applyPublicErrorHeaders,
  getPublicPostErrorStatus,
  logServerError,
  rejectUnsupportedReadMethod,
  readPublicPostId,
} = require("../server/public-content");
const { readSiteConfig } = require("../server/notion-config");
const { escapeHtmlAttribute } = require("../server/html-escape");
const { applyHtmlSecurityHeaders } = require("../server/security-policy");
const {
  createFixedWindowRateLimiter,
  readClientKey,
  readPositiveIntegerEnv,
} = require("../server/request-guard");
const { createRequestLifecycle } = require("../server/request-lifecycle");

let templatePromise = null;
let parse5Promise = null;
let cachedTemplate = null;
const templateNodeIndexes = new WeakMap();
const IS_DEVELOPMENT = process.env.NODE_ENV === "development";
const HEAD_META_BLOCK_START = "<!--SSR_HEAD_META_START-->";
const HEAD_META_BLOCK_END = "<!--SSR_HEAD_META_END-->";
const POST_HTML_CACHE_CONTROL = "public, max-age=0, s-maxage=300, stale-while-revalidate=600";
const POST_CANONICAL_REDIRECT_CACHE_CONTROL = "public, max-age=0, s-maxage=3600, must-revalidate";
const POST_HTML_RATE_LIMIT_PER_MINUTE = readPositiveIntegerEnv("POST_HTML_RATE_LIMIT_PER_MINUTE", 120);
const postHtmlRateLimiter = createFixedWindowRateLimiter({ limit: POST_HTML_RATE_LIMIT_PER_MINUTE });

function shouldRedirectToCanonicalPost(req, routeId) {
  let requestUrl = null;
  if (typeof req?.url === "string" && req.url) {
    try {
      requestUrl = new URL(req.url, "https://local.invalid");
    } catch {
      return true;
    }
  }

  if (requestUrl?.pathname === "/post.html") return true;
  if (requestUrl?.pathname === "/api/post") {
    return !hasCanonicalRequestSearch(req, [["id", routeId]]);
  }
  if (requestUrl?.pathname.startsWith("/posts/")) {
    // Vercel can preserve the public pathname while appending destination
    // query parameters from /api/post?id=:id to req.url. That matching id is
    // routing metadata, not a reason to redirect the page back to itself.
    const hasValidSearch = hasCanonicalRequestSearch(req, [])
      || hasCanonicalRequestSearch(req, [["id", routeId]]);
    return requestUrl.pathname !== buildPostPath(routeId)
      || !hasValidSearch;
  }

  return req.query?.id !== routeId
    || Object.keys(req.query || {}).some((key) => key !== "id");
}

function formatFallbackTitle(title, siteName) {
  return `${title} - ${siteName}`;
}

function formatPostTitle(title, siteName) {
  return formatSiteTitle(getSitePresentation(readSiteConfig()).titles.article, { title, siteName });
}

function getTemplate() {
  if (IS_DEVELOPMENT) {
    return fs.readFile(path.join(process.cwd(), "post.html"), "utf8");
  }
  if (!templatePromise) {
    templatePromise = fs.readFile(path.join(process.cwd(), "post.html"), "utf8").catch((error) => {
      templatePromise = null;
      throw error;
    });
  }
  return templatePromise;
}

function serializeJsonForScript(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function loadParse5() {
  if (globalThis.__parse5ForSmokeCheck) {
    return Promise.resolve(globalThis.__parse5ForSmokeCheck);
  }
  if (!parse5Promise) {
    parse5Promise = import("parse5").catch((error) => {
      parse5Promise = null;
      throw error;
    });
  }
  return parse5Promise;
}

async function parseTemplate(html) {
  const parse5 = await loadParse5();
  return parse5.parse(html, { sourceCodeLocationInfo: true });
}

function getAttribute(node, name) {
  return node?.attrs?.find((attr) => attr.name === name)?.value || "";
}

function hasAttribute(node, name) {
  return Boolean(node?.attrs?.some((attr) => attr.name === name));
}

function isElement(node, tagName = "") {
  return Boolean(node?.tagName) && (!tagName || node.tagName === tagName);
}

function walk(node, visitor) {
  if (!node) return null;
  if (visitor(node)) return node;
  for (const child of node.childNodes || []) {
    const match = walk(child, visitor);
    if (match) return match;
  }
  return null;
}

// The shared parse tree is read-only. Cache lookups (including absent nodes) for its lifetime.
function findTemplateNode(doc, key, predicate) {
  let index = templateNodeIndexes.get(doc);
  if (!index) {
    index = new Map();
    templateNodeIndexes.set(doc, index);
  }
  if (!index.has(key)) index.set(key, walk(doc, predicate));
  return index.get(key);
}

function findElementById(doc, id) {
  return findTemplateNode(doc, "slot:" + id, node => getAttribute(node, "data-post-slot") === id) || findTemplateNode(doc, "id:" + id, (node) => getAttribute(node, "id") === id);
}

function findElementByTag(doc, tagName) {
  return findTemplateNode(doc, "tag:" + tagName, (node) => node.tagName === tagName);
}

function findMeta(doc, attrName, attrValue) {
  return findTemplateNode(doc, `meta:${attrName}:${attrValue}`, (node) =>
    node.tagName === "meta" && getAttribute(node, attrName) === attrValue);
}

function findLink(doc, rel) {
  return findTemplateNode(doc, "link:" + rel, (node) => node.tagName === "link" && getAttribute(node, "rel") === rel);
}

function findComment(doc, marker) {
  const expected = marker.replace(/^<!--|-->$/g, "");
  return findTemplateNode(doc, marker, (node) => node.nodeName === "#comment" && String(node.data || "").trim() === expected);
}

function sourceRange(node) {
  const location = node?.sourceCodeLocation;
  if (!location) return null;
  return { start: location.startOffset, end: location.endOffset };
}

function startTagRange(node) {
  const location = node?.sourceCodeLocation?.startTag;
  if (!location) return null;
  return { start: location.startOffset, end: location.endOffset };
}

function innerRange(node) {
  const location = node?.sourceCodeLocation;
  if (!location?.startTag || !location?.endTag) return null;
  return { start: location.startTag.endOffset, end: location.endTag.startOffset };
}

function endTagStart(node) {
  return node?.sourceCodeLocation?.endTag?.startOffset;
}

function applyPatches(html, patches) {
  const sorted = patches
    .filter((patch) => Number.isInteger(patch.start) && Number.isInteger(patch.end))
    .sort((a, b) => b.start - a.start);

  // Detect overlapping ranges. Patches are applied right-to-left against
  // the original offsets, so a lower-start patch whose end reaches into a
  // higher-start patch's range would silently corrupt the template. Throw
  // loudly instead so future SSR edits surface the conflict immediately.
  // Pure same-offset insertions (start === end) are allowed to coexist.
  for (let i = 0; i < sorted.length - 1; i += 1) {
    if (sorted[i + 1].end > sorted[i].start) {
      throw new Error(
        `applyPatches: overlapping ranges [${sorted[i + 1].start},${sorted[i + 1].end}) and [${sorted[i].start},${sorted[i].end})`,
      );
    }
  }

  return sorted.reduce((nextHtml, patch) => (
    `${nextHtml.slice(0, patch.start)}${patch.markup}${nextHtml.slice(patch.end)}`
  ), html);
}

function isTemplateEditor(value) {
  return Boolean(value?.__templateEditor);
}

async function createTemplateEditor(html) {
  let parsed = cachedTemplate;
  if (IS_DEVELOPMENT || parsed?.html !== html) {
    parsed = { html, document: parseTemplate(html) };
    if (!IS_DEVELOPMENT) cachedTemplate = parsed;
  }
  let doc;
  try {
    doc = await parsed.document;
  } catch (error) {
    if (cachedTemplate === parsed) cachedTemplate = null;
    throw error;
  }
  const patches = [];
  return {
    __templateEditor: true,
    html,
    doc,
    patches,
    addPatch(patch) {
      if (patch && Number.isInteger(patch.start) && Number.isInteger(patch.end)) {
        patches.push(patch);
      }
      return this;
    },
    apply() {
      return applyPatches(html, patches);
    },
  };
}

function withTemplateEditor(htmlOrEditor, mutator) {
  if (isTemplateEditor(htmlOrEditor)) {
    mutator(htmlOrEditor);
    return htmlOrEditor;
  }

  return createTemplateEditor(htmlOrEditor).then((editor) => {
    mutator(editor);
    return editor.apply();
  });
}

function insertBeforeEndTag(editor, node, markup, indentation = "") {
  const offset = endTagStart(node);
  if (!Number.isInteger(offset)) return editor;
  return editor.addPatch({ start: offset, end: offset, markup: `${markup}\n${indentation}` });
}

function serializeAttribute(name, value) {
  if (value === "" || value === true) return ` ${name}`;
  return ` ${name}="${escapeHtmlAttribute(value)}"`;
}

function replaceElement(editor, node, markup, label) {
  const range = sourceRange(node);
  if (!range) {
    if (label) {
      console.warn(`SSR: Node for "${label}" did not expose a source range. The post.html structure may have changed.`);
    }
    return editor;
  }
  return editor.addPatch({ ...range, markup });
}

function upsertStructuredDataScript(htmlOrEditor, key, payload) {
  const marker = `data-structured-data="${escapeHtmlAttribute(key)}"`;
  const scriptTag = `    <script type="application/ld+json" ${marker}>${serializeJsonForScript(payload)}</script>`;
  return withTemplateEditor(htmlOrEditor, (editor) => {
    const existing = findTemplateNode(
      editor.doc,
      "jsonld:" + key,
      (node) => (
        node.tagName === "script"
          && getAttribute(node, "type") === "application/ld+json"
          && getAttribute(node, "data-structured-data") === key
      ),
    );

    if (existing) {
      replaceElement(editor, existing, scriptTag, `structuredData:${key}`);
      return;
    }

    const head = findElementByTag(editor.doc, "head");
    if (head) {
      insertBeforeEndTag(editor, head, scriptTag, "  ");
      return;
    }

    editor.addPatch({ start: editor.html.length, end: editor.html.length, markup: `\n${scriptTag}` });
  });
}

function injectInitialPostData(htmlOrEditor, payload) {
  const scriptTag = `    <script id="initialPostData" type="application/json">${serializeJsonForScript(payload)}</script>`;
  return withTemplateEditor(htmlOrEditor, (editor) => {
    const main = findElementByTag(editor.doc, "main");
    if (!main) {
      console.warn('SSR: Node for "initialPostData" did not match template. The post.html structure may have changed.');
      return;
    }
    insertBeforeEndTag(editor, main, scriptTag, "    ");
  });
}

function replacePostContent(htmlOrEditor, post, { renderedContent, baseOrigin }) {
  const articleMarkup = renderPostArticle(post, { renderedContent, baseOrigin });
  const replacement = `<div data-post-slot="postContent" id="postContent" style="display: block;">${articleMarkup}</div>`;
  return withTemplateEditor(htmlOrEditor, (editor) => {
    const postContent = findElementById(editor.doc, "postContent");
    if (postContent) {
      replaceStartTag(editor, postContent, { style: "display: block;" }, "postContent");
      editor.addPatch({ ...innerRange(postContent), markup: articleMarkup });
      return;
    }

    console.warn('SSR: Pattern for "postContent" did not match template. Falling back to article insertion.');
    const article = findElementById(editor.doc, "postArticle") || findElementByTag(editor.doc, "article");
    if (article) {
      insertBeforeEndTag(editor, article, replacement, "        ");
    }
  });
}

function buildHeadMetaBlock({ title, description, url, image, imageAlt, canonicalUrl, robots, ogType }) {
  return [
    `    ${HEAD_META_BLOCK_START}`,
    `    <title>${escapeHtml(title)}</title>`,
    `    <meta name="description" content="${escapeHtmlAttribute(description)}" />`,
    `    <meta property="og:title" content="${escapeHtmlAttribute(title)}" />`,
    `    <meta property="og:description" content="${escapeHtmlAttribute(description)}" />`,
    `    <meta property="og:type" content="${escapeHtmlAttribute(ogType || "website")}" />`,
    `    <meta property="og:url" content="${escapeHtmlAttribute(url)}" />`,
    `    <meta property="og:image" content="${escapeHtmlAttribute(image)}" />`,
    `    <meta property="og:image:alt" content="${escapeHtmlAttribute(imageAlt)}" />`,
    ...(typeof robots === "string" && robots ? [`    <meta name="robots" content="${escapeHtmlAttribute(robots)}" />`] : []),
    `    <link rel="canonical" href="${escapeHtmlAttribute(canonicalUrl)}" />`,
    `    ${HEAD_META_BLOCK_END}`,
  ].join("\n");
}

function tagPatch(node, markup) {
  const range = sourceRange(node);
  return range ? { ...range, markup } : null;
}

function innerPatch(node, markup) {
  const range = node ? {
    start: node.sourceCodeLocation?.startTag?.endOffset,
    end: node.sourceCodeLocation?.endTag?.startOffset,
  } : null;
  return range && Number.isInteger(range.start) && Number.isInteger(range.end)
    ? { ...range, markup }
    : null;
}

function insertionPatchBeforeEnd(node, markup, indentation = "  ") {
  const offset = endTagStart(node);
  return Number.isInteger(offset) ? { start: offset, end: offset, markup: `${markup}\n${indentation}` } : null;
}

function replaceHeadMeta(htmlOrEditor, { title, description, url, image, imageAlt, canonicalUrl, robots, ogType }) {
  return withTemplateEditor(htmlOrEditor, (editor) => {
    const doc = editor.doc;
    const start = findComment(doc, HEAD_META_BLOCK_START);
    const end = findComment(doc, HEAD_META_BLOCK_END);
    const startOffset = start?.sourceCodeLocation?.startOffset;
    const endOffset = end?.sourceCodeLocation?.endOffset;

    if (Number.isInteger(startOffset) && Number.isInteger(endOffset) && startOffset < endOffset) {
      editor.addPatch({
        start: startOffset,
        end: endOffset,
        markup: buildHeadMetaBlock({ title, description, url, image, imageAlt, canonicalUrl, robots, ogType }),
      });
      return;
    }

    const head = findElementByTag(doc, "head");
    const titleNode = findElementByTag(doc, "title");
    const robotsNode = findMeta(doc, "name", "robots");
    const canonical = findLink(doc, "canonical");
    const patches = [
      titleNode
        ? innerPatch(titleNode, escapeHtml(title))
        : insertionPatchBeforeEnd(head, `    <title>${escapeHtml(title)}</title>`),
      tagPatch(findMeta(doc, "name", "description"), `    <meta name="description" content="${escapeHtmlAttribute(description)}" />`),
      tagPatch(findMeta(doc, "property", "og:title"), `    <meta property="og:title" content="${escapeHtmlAttribute(title)}" />`),
      tagPatch(findMeta(doc, "property", "og:description"), `    <meta property="og:description" content="${escapeHtmlAttribute(description)}" />`),
      tagPatch(findMeta(doc, "property", "og:type"), `    <meta property="og:type" content="${escapeHtmlAttribute(ogType || "website")}" />`),
      tagPatch(findMeta(doc, "property", "og:url"), `    <meta property="og:url" content="${escapeHtmlAttribute(url)}" />`),
      tagPatch(findMeta(doc, "property", "og:image"), `    <meta property="og:image" content="${escapeHtmlAttribute(image)}" />`),
      tagPatch(findMeta(doc, "property", "og:image:alt"), `    <meta property="og:image:alt" content="${escapeHtmlAttribute(imageAlt)}" />`),
      canonical
        ? tagPatch(canonical, `    <link rel="canonical" href="${escapeHtmlAttribute(canonicalUrl)}" />`)
        : insertionPatchBeforeEnd(head, `    <link rel="canonical" href="${escapeHtmlAttribute(canonicalUrl)}" />`),
    ];

    if (typeof robots === "string" && robots) {
      patches.push(robotsNode
        ? tagPatch(robotsNode, `    <meta name="robots" content="${escapeHtmlAttribute(robots)}" />`)
        : insertionPatchBeforeEnd(head, `    <meta name="robots" content="${escapeHtmlAttribute(robots)}" />`));
    } else if (robotsNode) {
      patches.push(tagPatch(robotsNode, ""));
    }

    patches.filter(Boolean).forEach((patch) => editor.addPatch(patch));
  });
}

function replaceEmptyStateContent(htmlOrEditor, { message, linkText = "返回博客列表" }) {
  return withTemplateEditor(htmlOrEditor, (editor) => {
    const emptyState = findElementById(editor.doc, "postEmpty");
    if (!emptyState) {
      console.warn('SSR: Node for "postEmpty" did not match template. The post.html structure may have changed.');
      return;
    }

    const messageNode = walk(emptyState, node => hasAttribute(node, "data-post-message")) || walk(emptyState, (node) => (
      isElement(node, "p") && getAttribute(node, "class") !== "empty-state-helper"
    ));
    const emptyLink = walk(emptyState, (node) => isElement(node, "a") && hasAttribute(node, "data-empty-link"));

    if (messageNode) {
      editor.addPatch({ ...innerRange(messageNode), markup: escapeHtml(message) });
    }

    if (emptyLink) {
      const linkAttrs = new Map((emptyLink.attrs || []).map((attr) => [attr.name, attr.value]));
      linkAttrs.set("href", "/blog.html");
      const attrs = Array.from(linkAttrs, ([name, value]) => serializeAttribute(name, value)).join("");
      editor.addPatch({ ...sourceRange(emptyLink), markup: `<a${attrs}>${escapeHtml(linkText)}</a>` });
    }
  });
}
function buildInitialPostPayload(post) {
  return {
    id: post.id,
    title: post.title,
    excerpt: post.excerpt,
    category: post.category,
    categoryLabel: post.categoryLabel,
    categoryColor: post.categoryColor,
    date: post.date,
    updatedAt: post.updatedAt,
    readTime: post.readTime,
    coverImage: post.coverImage,
    coverImageSignature: post.coverImageSignature,
    coverEmoji: post.coverEmoji,
    coverGradient: post.coverGradient,
    tags: Array.isArray(post.tags) ? post.tags : [],
  };
}

function buildNotFoundContent(siteName = getSiteName()) {
  return {
    emptyKind: "not-found",
    title: formatFallbackTitle("文章不存在", siteName),
    description: "未找到对应的文章内容。",
    message: "文章不存在",
    linkText: "返回博客列表",
    ogType: "website",
    robots: "noindex, nofollow",
  };
}

function buildUnavailableContent(siteName = getSiteName()) {
  return {
    emptyKind: "unavailable",
    title: formatFallbackTitle("文章暂时不可用", siteName),
    description: "文章内容暂时无法加载，请稍后再试。",
    message: "文章暂时不可用",
    linkText: "返回博客列表",
    ogType: "website",
    robots: null,
  };
}

function setElementDisplay(htmlOrEditor, id, display, label) {
  return withTemplateEditor(htmlOrEditor, (editor) => {
    const node = findElementById(editor.doc, id);
    if (!node) {
      console.warn(`SSR: Node for "${label}" did not match template. The post.html structure may have changed.`);
      return;
    }
    replaceStartTag(editor, node, { style: `display: ${display};` }, label);
  });
}

function replaceStartTag(editor, node, updates, label) {
  const range = startTagRange(node);
  if (!range) {
    if (label) {
      console.warn(`SSR: Node for "${label}" did not expose a source range. The post.html structure may have changed.`);
    }
    return editor;
  }
  const attrMap = new Map((node.attrs || []).map((attr) => [attr.name, attr.value]));
  Object.entries(updates).forEach(([name, value]) => {
    if (value == null) attrMap.delete(name);
    else attrMap.set(name, value);
  });
  const attrs = Array.from(attrMap, ([name, value]) => serializeAttribute(name, value)).join("");
  return editor.addPatch({ ...range, markup: `<${node.tagName}${attrs}>` });
}

function stripContentSecurityPolicyMeta(editor) {
  const cspMeta = findMeta(editor.doc, "http-equiv", "Content-Security-Policy");
  if (!cspMeta) return editor;
  return replaceElement(editor, cspMeta, "", "cspMeta");
}

function renderFallbackPage(editor, fallback, { url, canonicalUrl, image, imageAlt }) {
  stripContentSecurityPolicyMeta(editor);
  replaceHeadMeta(editor, {
    title: fallback.title,
    description: fallback.description,
    url,
    image,
    imageAlt,
    canonicalUrl,
    robots: fallback.robots,
    ogType: fallback.ogType,
  });
  replaceEmptyStateContent(editor, {
    message: fallback.message,
    linkText: fallback.linkText,
  });
  setElementDisplay(editor, "postSkeleton", "none", "fallback:postSkeleton");
  const postBackNode = findElementById(editor.doc, "postBack");
  if (postBackNode) {
    replaceStartTag(editor, postBackNode, { style: "display: none;" }, "fallback:postBack");
  }
  const postEmptyNode = findElementById(editor.doc, "postEmpty");
  if (postEmptyNode) {
    replaceStartTag(editor, postEmptyNode, {
      style: "display: flex;",
      ...(fallback.emptyKind ? { "data-ssr-empty": fallback.emptyKind } : {}),
    }, "fallback:postEmpty");
  } else {
    setElementDisplay(editor, "postEmpty", "flex", "fallback:postEmpty");
  }
  return editor.apply();
}

module.exports = async function handler(req, res) {
  if (rejectUnsupportedReadMethod(req, res)) {
    return undefined;
  }

  const routeId = readPublicPostId(req.query?.id);
  const siteOrigin = getSiteOrigin();
  const siteName = getSiteName();
  const defaultShareImageUrl = `${siteOrigin}${DEFAULT_SHARE_IMAGE_PATH}`;

  if (routeId && shouldRedirectToCanonicalPost(req, routeId)) {
    res.setHeader("Location", buildPostPath(routeId));
    res.setHeader("Cache-Control", POST_CANONICAL_REDIRECT_CACHE_CONTROL);
    applyHtmlSecurityHeaders(res);
    return res.status(308).end();
  }

  const lifecycle = createRequestLifecycle(req, res);
  const rateLimit = postHtmlRateLimiter.consume(readClientKey(req));
  const limitError = rateLimit.allowed ? null : { retryAfter: String(rateLimit.retryAfterSeconds) };

  function sendFallback(status, editor, error) {
    const fallback = status === 404 ? buildNotFoundContent(siteName) : buildUnavailableContent(siteName);
    let body;
    if (editor) {
      try {
        const url = routeId ? buildPostUrl(routeId) : `${siteOrigin}/post.html`;
        body = renderFallbackPage(editor, fallback, {
          url, canonicalUrl: url, image: defaultShareImageUrl, imageAlt: siteName,
        });
      } catch (renderError) {
        logServerError("Failed to render post fallback", renderError);
      }
    }
    // A broken template must never expose raw markup or partial article patches.
    if (!body) {
      body = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${fallback.message}</title><p>${fallback.message}</p><a href="/blog.html">${fallback.linkText}</a></html>`;
    }
    applyPublicErrorHeaders(res, status === 404 ? undefined : error);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    applyHtmlSecurityHeaders(res);
    return res.status(status).send(body);
  }

  try {
    if (lifecycle.abortKind === "client") return undefined;
    if (limitError) {
      // Keep valid articles hydratable from the warm template, but never start
      // a template read or parse for an over-budget request.
      const editor = routeId && cachedTemplate ? await createTemplateEditor(cachedTemplate.html) : null;
      if (lifecycle.abortKind === "client") return undefined;
      return sendFallback(429, editor, limitError);
    }
    let html = await getTemplate();
    if (lifecycle.abortKind === "client") return undefined;
    const editor = await createTemplateEditor(html);
    if (lifecycle.abortKind === "client") return undefined;
    if (!routeId) return sendFallback(404, editor);

    let post;
    try {
      post = await fetchPublicPost(routeId, { signal: lifecycle.signal });
    } catch (error) {
      if (lifecycle.abortKind === "client") return undefined;
      const status = getPublicPostErrorStatus(error);
      if (status !== 404) logServerError("Failed to render post route", error);
      return sendFallback(status, editor, error);
    }
    const postUrl = buildPostUrl(post.id);
    const pageTitle = formatPostTitle(post.title, siteName);
    const pageDescription = post.excerpt || post.title;
    const pageImage = resolveShareImageUrl(post.coverImage, defaultShareImageUrl, siteOrigin);
    const articleStructuredData = buildArticleStructuredData(post);
    const renderedContent = renderPostContent(post);

    stripContentSecurityPolicyMeta(editor);
    replaceHeadMeta(editor, {
      title: pageTitle,
      description: pageDescription,
      url: postUrl,
      image: pageImage,
      imageAlt: post.title,
      canonicalUrl: postUrl,
      robots: "index, follow",
      ogType: "article",
    });
    setElementDisplay(editor, "postSkeleton", "none", "postSkeleton");
    replacePostContent(editor, post, { renderedContent });
    injectInitialPostData(editor, buildInitialPostPayload(post));
    upsertStructuredDataScript(editor, "post-article", articleStructuredData);
    html = editor.apply();

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", POST_HTML_CACHE_CONTROL);
    applyHtmlSecurityHeaders(res);
    return res.status(200).send(html);
  } catch (error) {
    if (lifecycle.abortKind === "client") return undefined;
    logServerError("Failed to render post template", error);
    return sendFallback(limitError ? 429 : routeId ? 500 : 404, null, limitError);
  } finally {
    lifecycle.dispose();
  }
};
