const fs = require("node:fs");
const path = require("node:path");

const SAFE_FALLBACK_SITE_ORIGIN = "https://example.com";
const DEFAULT_SITE_NAME = "Share Everything";

function readCsvEnv(names, defaults = []) {
  const keys = Array.isArray(names) ? names : [names];

  for (const key of keys) {
    const rawValue = process.env[key];
    if (typeof rawValue !== "string") {
      continue;
    }

    const values = rawValue
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);

    if (values.length > 0) {
      return values;
    }
  }

  return Array.isArray(defaults) ? defaults.slice() : [];
}

function normalizeName(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function normalizeNotionId(value) {
  return typeof value === "string" ? value.replace(/-/g, "").toLowerCase() : "";
}

function encodeNotionPathId(value) {
  const normalized = typeof value === "string" ? value.trim() : String(value ?? "");
  return encodeURIComponent(normalized);
}

function isBlankOrBoolean(value) {
  return value === undefined || value === null || typeof value === "boolean"
    || (typeof value === "string" && value.trim() === "");
}

function normalizePositiveNumber(value, fallback) {
  if (isBlankOrBoolean(value)) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeNonNegativeNumber(value, fallback) {
  if (isBlankOrBoolean(value)) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

let cachedSiteConfig;

function readSiteConfig() {
  const cacheable = process.env.NODE_ENV !== "development";
  if (cacheable && cachedSiteConfig) return cachedSiteConfig;
  try {
    const configPath = path.resolve(__dirname, "../site.config.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (cacheable) cachedSiteConfig = Object.freeze(config);
    return config;
  } catch {
    return {};
  }
}

function readConfiguredSiteOrigin(config = {}) {
  return typeof config.siteUrl === "string" ? config.siteUrl : "";
}

function normalizeSiteName(value, fallback = DEFAULT_SITE_NAME) {
  const candidate = typeof value === "string" && value.trim() ? value.trim() : fallback;
  return candidate || DEFAULT_SITE_NAME;
}

function getSiteName(config = readSiteConfig()) {
  return normalizeSiteName(config?.siteName);
}

function normalizeSiteOrigin(value, fallback = SAFE_FALLBACK_SITE_ORIGIN) {
  const candidate = typeof value === "string" && value.trim() ? value.trim() : fallback;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("SITE_URL must use http or https");
    }
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.href.replace(/\/+$/, "");
  } catch (error) {
    if (candidate !== fallback) {
      console.warn(`Invalid SITE_URL "${candidate}", falling back to ${fallback}.`);
    }
    return fallback.replace(/\/+$/, "");
  }
}

// `pendingResolvers` has no explicit cap because every caller bounds total
// enqueued work through an upstream budget — block-service caps recursive
// block fetches at `NOTION_BLOCK_TOTAL_LIMIT` (default 2000) per post, and
// no other call sites use this limiter. If a new caller is added, ensure it
// either operates inside a similar total-work budget or wrap this with a
// queue-depth check before enqueueing more tasks.
function createAsyncLimiter(limit) {
  const safeLimit = Math.max(1, Math.trunc(normalizePositiveNumber(limit, 1)));
  let activeCount = 0;
  const pendingWaiters = new Set();

  function createLimiterAbortError() {
    const error = new Error("Async limiter wait aborted");
    error.name = "AbortError";
    error.code = "async_limiter_aborted";
    return error;
  }

  function releaseSlot() {
    const next = pendingWaiters.values().next().value;
    if (next) {
      pendingWaiters.delete(next);
      // Hand the occupied slot directly to the next caller. Decrementing
      // first lets a new microtask claim it before that caller resumes.
      next.grant();
    } else {
      activeCount -= 1;
    }
  }

  return async function runWithLimit(task, { signal } = {}) {
    if (signal?.aborted) {
      throw signal.reason || createLimiterAbortError();
    }

    if (activeCount >= safeLimit) {
      await new Promise((resolve, reject) => {
        const onAbort = () => {
          pendingWaiters.delete(waiter);
          signal.removeEventListener?.("abort", onAbort);
          reject(signal.reason || createLimiterAbortError());
        };
        const waiter = {
          grant() {
            signal?.removeEventListener?.("abort", onAbort);
            resolve();
          },
        };
        pendingWaiters.add(waiter);
        signal?.addEventListener?.("abort", onAbort, { once: true });
      });
    } else {
      activeCount += 1;
    }

    try {
      if (signal?.aborted) {
        throw signal.reason || createLimiterAbortError();
      }
      return await task();
    } finally {
      releaseSlot();
    }
  };
}

module.exports = {
  DEFAULT_SITE_NAME,
  SAFE_FALLBACK_SITE_ORIGIN,
  createAsyncLimiter,
  encodeNotionPathId,
  getSiteName,
  normalizeName,
  normalizeNonNegativeNumber,
  normalizeNotionId,
  normalizePositiveNumber,
  normalizeSiteName,
  normalizeSiteOrigin,
  readConfiguredSiteOrigin,
  readCsvEnv,
  readSiteConfig,
};
