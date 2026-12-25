const sharp = require("sharp");

const {
  applyPublicErrorHeaders,
  rejectUnsupportedReadMethod,
  serializePublicError,
} = require("../server/public-content");
const {
  detectRasterImageMediaType,
  normalizeDeclaredImageMediaType,
} = require("../server/image-format");
const {
  IMAGE_PROXY_MAX_BYTES,
  IMAGE_PROXY_TIMEOUT_MS,
  createImageProxyError,
  fetchImageResponse,
  getImageProxyErrorStatus,
  normalizeSourceUrl,
  readBoundedImageBuffer,
} = require("../server/image-proxy");
const {
  IMAGE_PROXY_SIGNATURE_PARAMETER,
  authorizeImageSourceQuery,
} = require("../server/image-source-policy");
const {
  createConcurrencyGate,
  createFixedWindowRateLimiter,
  readClientKey,
  readPositiveIntegerEnv,
} = require("../server/request-guard");
const { createRequestLifecycle, waitForPromiseWithSignal } = require("../server/request-lifecycle");
const { hasCanonicalRequestSearch } = require("../server/canonical-query");

const COVER_IMAGE_WIDTHS = Object.freeze([320, 640, 960]);
const COVER_IMAGE_ASPECT_WIDTH = 16;
const COVER_IMAGE_ASPECT_HEIGHT = 9;
const COVER_IMAGE_MAX_INPUT_PIXELS = 24_000_000;
const COVER_IMAGE_QUALITY = 76;
const COVER_IMAGE_CACHE_CONTROL = "public, max-age=86400, s-maxage=2592000, stale-while-revalidate=604800";
const COVER_IMAGE_ALLOWED_QUERY_KEYS = new Set([
  "format",
  "src",
  IMAGE_PROXY_SIGNATURE_PARAMETER,
  "w",
]);
const COVER_IMAGE_RATE_LIMIT_PER_MINUTE = readPositiveIntegerEnv(
  "COVER_IMAGE_RATE_LIMIT_PER_MINUTE",
  90,
);
const COVER_IMAGE_MAX_CONCURRENT_REQUESTS = readPositiveIntegerEnv(
  "COVER_IMAGE_MAX_CONCURRENT_REQUESTS",
  3,
);
const COVER_IMAGE_MAX_QUEUED_REQUESTS = process.env.COVER_IMAGE_MAX_QUEUED_REQUESTS?.trim() === "0"
  ? 0
  : readPositiveIntegerEnv("COVER_IMAGE_MAX_QUEUED_REQUESTS", 16);
const COVER_IMAGE_FORMATS = Object.freeze({
  avif: {
    contentType: "image/avif",
    transform: (pipeline) => pipeline.avif({ quality: Math.min(COVER_IMAGE_QUALITY, 58), effort: 2 }),
  },
  webp: {
    contentType: "image/webp",
    transform: (pipeline) => pipeline.webp({ quality: COVER_IMAGE_QUALITY, effort: 2 }),
  },
  jpeg: {
    contentType: "image/jpeg",
    transform: (pipeline) => pipeline.jpeg({ quality: COVER_IMAGE_QUALITY, mozjpeg: true }),
  },
});
const coverImageRateLimiter = createFixedWindowRateLimiter({
  limit: COVER_IMAGE_RATE_LIMIT_PER_MINUTE,
});
const coverImageConcurrencyGate = createConcurrencyGate(COVER_IMAGE_MAX_CONCURRENT_REQUESTS, {
  maxQueued: COVER_IMAGE_MAX_QUEUED_REQUESTS,
});

function readCoverWidth(value) {
  if (value === undefined) return null;
  if (typeof value !== "string" || value !== value.trim() || !/^\d+$/.test(value)) {
    return null;
  }

  const width = Number(value);
  return COVER_IMAGE_WIDTHS.includes(width) && value === String(width) ? width : null;
}

function readCoverFormat(value) {
  if (
    typeof value !== "string"
    || !value
    || value !== value.trim()
    || value !== value.toLowerCase()
  ) {
    return undefined;
  }
  return Object.hasOwn(COVER_IMAGE_FORMATS, value) ? value : undefined;
}

function selectCoverFormat(req) {
  const requestedFormat = readCoverFormat(req.query?.format);
  return requestedFormat ? { format: requestedFormat } : null;
}

function getCoverHeight(width) {
  return Math.round((width * COVER_IMAGE_ASPECT_HEIGHT) / COVER_IMAGE_ASPECT_WIDTH);
}

async function optimizeCoverImage(body, {
  width,
  format,
  timeoutSeconds = Math.ceil(IMAGE_PROXY_TIMEOUT_MS / 1_000),
}) {
  const outputFormat = Object.hasOwn(COVER_IMAGE_FORMATS, format)
    ? COVER_IMAGE_FORMATS[format]
    : null;
  if (!outputFormat) {
    throw createImageProxyError("Unsupported cover image format", 400);
  }
  const pipeline = sharp(body, {
    failOn: "truncated",
    limitInputPixels: COVER_IMAGE_MAX_INPUT_PIXELS,
  })
    .rotate()
    .resize({
      width,
      height: getCoverHeight(width),
      fit: "cover",
      position: sharp.strategy.attention,
    });
  if (timeoutSeconds > 0) {
    pipeline.timeout({ seconds: timeoutSeconds });
  }

  // destroy(error) emits a separate stream error and does not cancel an
  // already-running native toBuffer() job. Keep native completion observable;
  // the handler cancels its wait and retains capacity until this job settles.
  return outputFormat.transform(pipeline).toBuffer();
}

function applyCoverSuccessHeaders(res, outputFormat, { contentLength } = {}) {
  res.setHeader("Cache-Control", COVER_IMAGE_CACHE_CONTROL);
  res.setHeader("Content-Type", outputFormat.contentType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (Number.isSafeInteger(contentLength) && contentLength >= 0) {
    res.setHeader("Content-Length", String(contentLength));
  }
}

function sendCoverError(res, status, error, fallbackError, retryAfterSeconds = 0) {
  if (retryAfterSeconds > 0) {
    res.setHeader("Retry-After", String(retryAfterSeconds));
  }
  applyPublicErrorHeaders(res, error);
  return res.status(status).json(serializePublicError(error, fallbackError));
}

async function loadSourceImage(source, { signal }) {
  const response = await fetchImageResponse(source, { signal, method: "GET" });
  if (!response.ok) {
    response.discardBody?.();
    throw createImageProxyError(`Image request failed: ${response.status}`, response.status);
  }

  if (!normalizeDeclaredImageMediaType(response.headers.get("content-type"))) {
    response.discardBody?.();
    throw createImageProxyError("Upstream response is not a supported raster image", 415);
  }
  return response;
}

async function handler(req, res) {
  if (rejectUnsupportedReadMethod(req, res)) return undefined;

  const width = readCoverWidth(req.query?.w);
  const selectedFormat = selectCoverFormat(req);
  if (!width || !selectedFormat) {
    return sendCoverError(res, 400, null, "Invalid cover image request");
  }
  const authorization = authorizeImageSourceQuery(req.query, COVER_IMAGE_ALLOWED_QUERY_KEYS, {
    scopes: ["cover", "image"],
  });
  if (!authorization.ok) {
    return sendCoverError(res, authorization.status, null, authorization.error);
  }
  const canonicalEntries = [
    ["format", selectedFormat.format],
    ["src", authorization.source],
    [IMAGE_PROXY_SIGNATURE_PARAMETER, req.query[IMAGE_PROXY_SIGNATURE_PARAMETER]],
    ["w", String(width)],
  ];
  if (!hasCanonicalRequestSearch(req, canonicalEntries)) {
    return sendCoverError(res, 400, null, "Invalid cover image request URL");
  }

  const rateLimit = coverImageRateLimiter.consume(readClientKey(req));
  if (!rateLimit.allowed) {
    return sendCoverError(
      res,
      429,
      null,
      "Too many cover image requests",
      rateLimit.retryAfterSeconds,
    );
  }

  const outputFormat = COVER_IMAGE_FORMATS[selectedFormat.format];
  const lifecycle = createRequestLifecycle(req, res, {
    timeoutMs: IMAGE_PROXY_TIMEOUT_MS,
    timeoutMessage: "Cover image request timed out",
  });
  let releaseConcurrency = null;
  let conversionTask = null;

  try {
    releaseConcurrency = await coverImageConcurrencyGate.acquire({ signal: lifecycle.signal });
    if (!releaseConcurrency) {
      return sendCoverError(res, 503, null, "Cover image service busy", 1);
    }
    if (lifecycle.signal.aborted) throw lifecycle.signal.reason;
    const source = await normalizeSourceUrl(authorization.source, undefined, {
      signal: lifecycle.signal,
    });
    if (!source) {
      return sendCoverError(res, 400, null, "Invalid cover image source");
    }

    const response = await loadSourceImage(source, {
      signal: lifecycle.signal,
    });
    const body = await readBoundedImageBuffer(response);
    if (body.byteLength > IMAGE_PROXY_MAX_BYTES) {
      throw createImageProxyError("Image is too large", 413);
    }
    if (!detectRasterImageMediaType(body)) {
      throw createImageProxyError("Upstream response body is not a supported raster image", 415);
    }

    let optimizedBody;
    try {
      if (lifecycle.signal.aborted) {
        throw lifecycle.signal.reason;
      }
      conversionTask = optimizeCoverImage(body, {
        width,
        format: selectedFormat.format,
        timeoutSeconds: Math.max(
          1,
          Math.ceil((lifecycle.deadlineAt - Date.now()) / 1_000),
        ),
      });
      optimizedBody = await waitForPromiseWithSignal(conversionTask, lifecycle.signal);
      if (lifecycle.signal.aborted) {
        throw lifecycle.signal.reason;
      }
    } catch (error) {
      if (lifecycle.signal.aborted) throw lifecycle.signal.reason;
      if (error?.name === "AbortError") throw error;
      // Sharp's native progress callback can time out before the JS timer fires.
      if (error?.name === "TimeoutError" || error?.code === "ETIMEDOUT"
        || /^timeout: \d+% complete\s*$/m.test(error?.message)) {
        throw createImageProxyError("Image optimization timed out", 504, error);
      }
      throw createImageProxyError("Image could not be optimized", 415, error);
    }

    // HEAD reports the actual GET length. Magic bytes or metadata alone would
    // incorrectly accept truncated inputs that fail during decoding.
    applyCoverSuccessHeaders(res, outputFormat, {
      contentLength: optimizedBody.byteLength,
    });
    if (req.method === "HEAD") {
      return res.status(200).end();
    }
    return res.status(200).send(optimizedBody);
  } catch (error) {
    if (lifecycle.abortKind === "client") {
      return undefined;
    }
    const status = getImageProxyErrorStatus(error);
    return sendCoverError(
      res,
      status,
      error,
      status === 413 ? "Image too large" : "Cover image unavailable",
    );
  } finally {
    lifecycle.dispose();
    // A timeout response can end immediately, but native work still owns its
    // slot until completion (or Sharp's processing timeout). Releasing early
    // would let repeated disconnects bypass the concurrency limit.
    if (conversionTask) await conversionTask.catch(() => {});
    releaseConcurrency?.();
  }
}

handler.__test = Object.freeze({
  COVER_IMAGE_MAX_CONCURRENT_REQUESTS,
  COVER_IMAGE_MAX_QUEUED_REQUESTS,
  COVER_IMAGE_RATE_LIMIT_PER_MINUTE,
  applyCoverSuccessHeaders,
  optimizeCoverImage,
  readCoverFormat,
  readCoverWidth,
  selectCoverFormat,
});

module.exports = handler;
