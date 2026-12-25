const { fetchPublicPost } = require("../server/notion-server");
const { hasCanonicalRequestSearch } = require("../server/canonical-query");
const {
  applyPublicErrorHeaders,
  getPublicPostErrorStatus,
  logServerError,
  rejectUnsupportedReadMethod,
  readPublicPostId,
  serializePublicError,
} = require("../server/public-content");
const { createRequestLifecycle } = require("../server/request-lifecycle");
const {
  createFixedWindowRateLimiter,
  readClientKey,
  readPositiveIntegerEnv,
} = require("../server/request-guard");

const POST_DATA_CACHE_CONTROL = "public, max-age=0, s-maxage=300, stale-while-revalidate=600";
const POST_DATA_RATE_LIMIT_PER_MINUTE = readPositiveIntegerEnv("POST_DATA_RATE_LIMIT_PER_MINUTE", 120);
const postDataRateLimiter = createFixedWindowRateLimiter({ limit: POST_DATA_RATE_LIMIT_PER_MINUTE });

function sendPostNotFound(res) {
  // Do not reveal which visibility or upstream check failed, even in debug mode.
  applyPublicErrorHeaders(res);
  return res.status(404).json({ error: "Post not found" });
}

module.exports = async function handler(req, res) {
  if (rejectUnsupportedReadMethod(req, res)) {
    return undefined;
  }

  const routeId = readPublicPostId(req.query?.id);

  if (!routeId) return sendPostNotFound(res);
  if (req.query?.id !== routeId || !hasCanonicalRequestSearch(req, [["id", routeId]])) {
    applyPublicErrorHeaders(res);
    return res.status(400).json({ error: "Invalid post query" });
  }

  const rateLimit = postDataRateLimiter.consume(readClientKey(req));
  if (!rateLimit.allowed) {
    applyPublicErrorHeaders(res, { retryAfter: String(rateLimit.retryAfterSeconds) });
    return res.status(429).json({ error: "Too many post requests" });
  }

  const lifecycle = createRequestLifecycle(req, res);
  try {
    const post = await fetchPublicPost(routeId, { signal: lifecycle.signal });
    res.setHeader("Cache-Control", POST_DATA_CACHE_CONTROL);
    return res.status(200).json(post);
  } catch (error) {
    if (lifecycle.abortKind === "client") return undefined;
    const status = getPublicPostErrorStatus(error);
    if (status === 404) return sendPostNotFound(res);
    logServerError("Failed to load post data", error);
    applyPublicErrorHeaders(res, error);
    return res.status(status).json(serializePublicError(error, "Post unavailable"));
  } finally {
    lifecycle.dispose();
  }
};

module.exports.__test = Object.freeze({ POST_DATA_CACHE_CONTROL });
