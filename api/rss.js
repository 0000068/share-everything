const { buildPostUrl, getSiteName, getSiteOrigin, queryPublicPages } = require("../server/notion-server");
const { hasCanonicalRequestSearch } = require("../server/canonical-query");
const { applyPublicErrorHeaders, getPublicContentErrorStatus, logServerError, rejectUnsupportedReadMethod, serializePublicError } = require("../server/public-content");
const { escapeXml, PUBLIC_XML_CACHE_CONTROL } = require("../server/public-xml");
const { createRequestLifecycle } = require("../server/request-lifecycle");
const {
  createFixedWindowRateLimiter,
  readClientKey,
  readPositiveIntegerEnv,
} = require("../server/request-guard");

const FEED_ITEM_LIMIT = 30;
const RSS_RATE_LIMIT_PER_MINUTE = readPositiveIntegerEnv("RSS_RATE_LIMIT_PER_MINUTE", 120);
const rssRateLimiter = createFixedWindowRateLimiter({ limit: RSS_RATE_LIMIT_PER_MINUTE });

function publishedAt(post) {
  const date = Date.parse(post.date);
  return Number.isFinite(date) ? date : Date.parse(post.updatedAt);
}

function renderItem({ post, timestamp }) {
  const url = escapeXml(buildPostUrl(post.id));
  const title = escapeXml(post.title || "Untitled");
  // Readers can interpret item descriptions as HTML after decoding the XML.
  const description = escapeXml(escapeXml(post.excerpt || post.title || ""));
  const pubDate = Number.isFinite(timestamp) ? "<pubDate>" + new Date(timestamp).toUTCString() + "</pubDate>" : "";
  return `    <item><title>${title}</title><link>${url}</link><guid isPermaLink="true">${url}</guid><description>${description}</description>${pubDate}</item>`;
}

function renderFeed(posts) {
  const origin = getSiteOrigin();
  const siteName = escapeXml(getSiteName());
  const items = posts.map(post => ({ post, timestamp: publishedAt(post) }))
    .sort((a, b) => (Number.isFinite(b.timestamp) ? b.timestamp : -Infinity) - (Number.isFinite(a.timestamp) ? a.timestamp : -Infinity))
    .slice(0, FEED_ITEM_LIMIT)
    .map(renderItem);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    `    <title>${siteName}</title><link>${escapeXml(origin + "/")}</link><description>${siteName} 最新文章</description>`,
    `    <atom:link href="${escapeXml(origin + "/rss.xml")}" rel="self" type="application/rss+xml" />`,
    ...items, '  </channel>', '</rss>', '',
  ].join("\n");
}

module.exports = async function handler(req, res) {
  if (rejectUnsupportedReadMethod(req, res)) return;
  if (!hasCanonicalRequestSearch(req, []) || Object.keys(req.query || {}).length) {
    applyPublicErrorHeaders(res);
    return res.status(400).json({ error: "Invalid RSS request URL" });
  }

  const rateLimit = rssRateLimiter.consume(readClientKey(req));
  if (!rateLimit.allowed) {
    applyPublicErrorHeaders(res, { retryAfter: String(rateLimit.retryAfterSeconds) });
    return res.status(429).json({ error: "Too many RSS requests" });
  }

  const lifecycle = createRequestLifecycle(req, res);
  try {
    const posts = await queryPublicPages({}, { signal: lifecycle.signal });
    const xml = renderFeed(posts);
    res.setHeader("Content-Type", "application/rss+xml; charset=utf-8");
    res.setHeader("Cache-Control", PUBLIC_XML_CACHE_CONTROL);
    return req.method === "HEAD" ? res.status(200).end() : res.status(200).send(xml);
  } catch (error) {
    if (lifecycle.abortKind === "client") return;
    const status = getPublicContentErrorStatus(error);
    logServerError("Failed to generate RSS", error);
    applyPublicErrorHeaders(res, error);
    return res.status(status).json(serializePublicError(error, "Feed unavailable"));
  } finally {
    lifecycle.dispose();
  }
};
