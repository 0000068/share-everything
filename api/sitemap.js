const {
  buildPostUrl,
  getSiteOrigin,
  queryPublicPages,
} = require("../server/notion-server");
const { hasCanonicalRequestSearch } = require("../server/canonical-query");
const {
  applyPublicErrorHeaders,
  getPublicContentErrorStatus,
  logServerError,
  rejectUnsupportedReadMethod,
  serializePublicError,
} = require("../server/public-content");
const { createRequestLifecycle } = require("../server/request-lifecycle");
const {
  createFixedWindowRateLimiter,
  readClientKey,
  readPositiveIntegerEnv,
} = require("../server/request-guard");

const { escapeXml, PUBLIC_XML_CACHE_CONTROL } = require("../server/public-xml");
const SITEMAP_RATE_LIMIT_PER_MINUTE = readPositiveIntegerEnv("SITEMAP_RATE_LIMIT_PER_MINUTE", 120);
const sitemapRateLimiter = createFixedWindowRateLimiter({ limit: SITEMAP_RATE_LIMIT_PER_MINUTE });

function formatUrlEntry(loc, { lastmod, changefreq, priority } = {}) {
  const lastmodTag = lastmod ? `\n    <lastmod>${escapeXml(lastmod)}</lastmod>` : "";
  const changefreqTag = changefreq ? `\n    <changefreq>${escapeXml(changefreq)}</changefreq>` : "";
  const priorityTag = priority != null ? `\n    <priority>${escapeXml(String(priority))}</priority>` : "";
  return `  <url>\n    <loc>${escapeXml(loc)}</loc>${lastmodTag}${changefreqTag}${priorityTag}\n  </url>`;
}

module.exports = async function handler(req, res) {
  if (rejectUnsupportedReadMethod(req, res)) {
    return undefined;
  }
  if (
    (typeof req?.url === "string" && req.url && !hasCanonicalRequestSearch(req, []))
    || Object.keys(req?.query || {}).length > 0
  ) {
    applyPublicErrorHeaders(res);
    return res.status(400).json({ error: "Invalid sitemap request URL" });
  }

  const rateLimit = sitemapRateLimiter.consume(readClientKey(req));
  if (!rateLimit.allowed) {
    applyPublicErrorHeaders(res, { retryAfter: String(rateLimit.retryAfterSeconds) });
    return res.status(429).json({ error: "Too many sitemap requests" });
  }

  const lifecycle = createRequestLifecycle(req, res);
  try {
    const siteOrigin = getSiteOrigin();
    const posts = await queryPublicPages({}, { signal: lifecycle.signal });
    const entries = [
      formatUrlEntry(`${siteOrigin}/`, { changefreq: "daily", priority: 1.0 }),
      formatUrlEntry(`${siteOrigin}/blog.html`, { changefreq: "daily", priority: 0.9 }),
      ...posts.map((post) => formatUrlEntry(buildPostUrl(post.id), {
        lastmod: post.updatedAt || undefined,
        changefreq: "weekly",
        priority: 0.7,
      })),
    ];

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</urlset>\n`;

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", PUBLIC_XML_CACHE_CONTROL);
    return res.status(200).send(xml);
  } catch (error) {
    if (lifecycle.abortKind === "client") return undefined;
    const status = getPublicContentErrorStatus(error);
    logServerError("Failed to generate sitemap", error);

    applyPublicErrorHeaders(res, error);
    return res.status(status).json(
      serializePublicError(
        error,
        status === 500 ? "Sitemap unavailable" : "Sitemap request failed",
      ),
    );
  } finally {
    lifecycle.dispose();
  }
};
