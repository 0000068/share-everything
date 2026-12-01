const PUBLIC_POST_ID_MAX_LENGTH = 36;
const PUBLIC_POST_ID_PATTERN = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;

function readQueryString(value) {
  const rawValue = Array.isArray(value) ? value[0] : value;
  return typeof rawValue === "string" ? rawValue.trim() : "";
}

function readPositiveInteger(value, fallback = 1) {
  const normalizedFallback = Number.isSafeInteger(Number(fallback)) && Number(fallback) > 0
    ? Number(fallback)
    : 1;
  const rawValue = readQueryString(value);
  if (!/^\d+$/.test(rawValue)) {
    return normalizedFallback;
  }

  const parsed = Number(rawValue);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : normalizedFallback;
}

function readPublicPostId(value) {
  if (typeof value !== "string") return "";

  const postId = value.trim();
  if (postId.length === 0 || postId.length > PUBLIC_POST_ID_MAX_LENGTH) {
    return "";
  }

  return PUBLIC_POST_ID_PATTERN.test(postId)
    ? postId.replace(/-/g, "").toLowerCase()
    : "";
}

function readRetryAfter(error) {
  const rawValue = Array.isArray(error?.retryAfter) ? error.retryAfter[0] : error?.retryAfter;
  return typeof rawValue === "string" ? rawValue.trim() : "";
}

function applyPublicErrorHeaders(res, error) {
  if (!res.headersSent) {
    ["Content-Length", "Content-Range", "Vary"].forEach((name) => {
      res.removeHeader?.(name);
    });
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const retryAfter = readRetryAfter(error);
    if (retryAfter) {
      res.setHeader("Retry-After", retryAfter);
    }
  }
}

function logServerError(label, error) {
  const payload = {};
  const message = typeof error?.message === "string" ? error.message.trim() : "";
  const status = Number(error?.status);

  if (message) {
    payload.message = message;
  }
  if (Number.isFinite(status)) {
    payload.status = status;
  }
  if (typeof error?.code === "string" && error.code) {
    payload.code = error.code;
  }
  if (typeof error?.notionCode === "string" && error.notionCode) {
    payload.notionCode = error.notionCode;
  }

  console.error(`${label}:`, payload);
}

function rejectUnsupportedReadMethod(req, res) {
  if (req.method === "GET" || req.method === "HEAD") {
    return false;
  }

  res.setHeader("Allow", "GET, HEAD");
  applyPublicErrorHeaders(res);
  res.status(405).json({ error: "Method not allowed" });
  return true;
}

function readErrorDetail(error) {
  const rawValue = Array.isArray(error?.detail) ? error.detail[0] : error?.detail;
  if (typeof rawValue === "string" && rawValue.trim()) {
    return rawValue.trim();
  }

  return typeof error?.message === "string" ? error.message.trim() : "";
}

function readNotionResourceType(error) {
  const rawValue = Array.isArray(error?.resourceType) ? error.resourceType[0] : error?.resourceType;
  return typeof rawValue === "string" ? rawValue.trim().toLowerCase() : "";
}

function getNormalizedErrorDetail(error) {
  return readErrorDetail(error).toLowerCase();
}

function shouldExposePublicErrorDetail() {
  return process.env.EXPOSE_PUBLIC_ERROR_DETAILS === "true"
    && process.env.NODE_ENV !== "production" && process.env.VERCEL !== "1";
}

function serializePublicError(error, fallbackError) {
  const payload = {
    error: fallbackError,
  };
  const detail = readErrorDetail(error);

  if (typeof error?.code === "string" && error.code) {
    payload.code = error.code;
  }

  if (typeof error?.notionCode === "string" && error.notionCode) {
    payload.notionCode = error.notionCode;
  }

  if (detail && shouldExposePublicErrorDetail()) {
    payload.detail = detail;
  }

  return payload;
}

function isPublicContentConfigError(error) {
  return error?.code === "notion_config_error";
}

function isUpstreamAuthOrPermissionError(error) {
  const status = Number(error?.status);
  return (
    status === 401 ||
    status === 403 ||
    error?.notionCode === "unauthorized" ||
    error?.notionCode === "restricted_resource"
  );
}

function isUpstreamObjectNotFoundError(error) {
  return (
    Number(error?.status) === 404 &&
    error?.notionCode === "object_not_found"
  );
}

function hasDatabaseErrorContext(error) {
  const resourceType = readNotionResourceType(error);
  if (resourceType) {
    return resourceType === "database";
  }

  return getNormalizedErrorDetail(error).includes("database");
}

function isUpstreamDatabaseReferenceError(error) {
  const status = Number(error?.status);
  return (
    hasDatabaseErrorContext(error) &&
    (
      status === 404 ||
      (status === 400 && error?.notionCode === "validation_error")
    )
  );
}

function getPublicContentErrorStatus(error) {
  const status = Number(error?.status);

  if (status === 404 && error?.code === "public_page_out_of_range") {
    return 404;
  }

  if (
    (status === 500 && isPublicContentConfigError(error)) ||
    isUpstreamAuthOrPermissionError(error) ||
    isUpstreamObjectNotFoundError(error) ||
    isUpstreamDatabaseReferenceError(error)
  ) {
    return 500;
  }

  if (status === 429 || error?.notionCode === "rate_limited") {
    return 429;
  }

  if (status === 503 && error?.code === "single_flight_busy") {
    return 503;
  }

  if (status === 504 || error?.code === "notion_timeout_error") {
    return 504;
  }

  return 502;
}

function isMissingPublicPostError(error) {
  const status = Number(error?.status);
  if (error?.code === "notion_page_not_public") {
    return true;
  }

  return readNotionResourceType(error) === "page" && (
    status === 404 || (status === 400 && error?.notionCode === "validation_error")
  );
}

function getPublicPostErrorStatus(error) {
  if (readNotionResourceType(error) === "block" && (Number(error?.status) === 404
    || (Number(error?.status) === 400 && error?.notionCode === "validation_error"))) return 502;
  if (isMissingPublicPostError(error)) {
    return 404;
  }

  return getPublicContentErrorStatus(error);
}

module.exports = {
  applyPublicErrorHeaders,
  getPublicContentErrorStatus,
  getPublicPostErrorStatus,
  logServerError,
  rejectUnsupportedReadMethod,
  readPositiveInteger,
  readPublicPostId,
  readQueryString,
  serializePublicError,
};
