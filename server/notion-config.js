const fs = require("node:fs");
const path = require("node:path");
const { domainToASCII, domainToUnicode } = require("node:url");

const SAFE_FALLBACK_SITE_ORIGIN = "https://example.com";
const DEFAULT_SITE_NAME = "Share Everything";

function readCsvEnv(names, defaults = [], env = process.env) {
  const keys = Array.isArray(names) ? names : [names];

  for (const key of keys) {
    const rawValue = env[key];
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

function normalizeSiteName(value, fallback = DEFAULT_SITE_NAME) {
  const candidate = typeof value === "string" && value.trim() ? value.trim() : fallback;
  return candidate || DEFAULT_SITE_NAME;
}

function getSiteName(config = readSiteConfig()) {
  return normalizeSiteName(config?.siteName);
}

function normalizeProductionHost(rawHost) {
  const host = typeof rawHost === "string" ? rawHost.trim() : "";
  // Vercel supplies a bare host, not a URL, port, path, userinfo or wildcard.
  if (!host || /[\s/:?#\\@[\]*%]/.test(host) || host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    return "";
  }
  const ascii = domainToASCII(host);
  if (!ascii || ascii.length > 253) return "";
  const labels = ascii.split(".");
  if (labels.length < 2) return "";
  const labelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!labels.every((label) => label.length <= 63 && labelPattern.test(label))) return "";
  const tld = labels[labels.length - 1];
  const isAsciiTld = /^[a-z]{2,63}$/.test(tld);
  const isIdnaTld = /^xn--[a-z0-9-]{1,59}$/.test(tld) && domainToUnicode(tld) !== tld;
  return isAsciiTld || isIdnaTld ? ascii : "";
}

// Only an unmodified template URL in a different, identifiable Git project
// may inherit Vercel's stable production domain. Request headers and preview
// deployment aliases are never canonical origins.
function getTemplateProjectHost(config, env, warn) {
  const source = config.templateSource;
  if (env.VERCEL !== "1" || typeof source?.repository !== "string" || !source.repository
    || !source.siteUrl || source.siteUrl !== config.siteUrl) return "";
  const owner = env.VERCEL_GIT_REPO_OWNER?.trim();
  const slug = env.VERCEL_GIT_REPO_SLUG?.trim();
  if (`${owner}/${slug}`.toLowerCase() === source.repository.toLowerCase()) return "";
  const host = normalizeProductionHost(env.VERCEL_PROJECT_PRODUCTION_URL);
  if (owner && slug && host) {
    return host;
  }
  if (warn) console.warn("Cannot verify the Vercel Git project and production domain. Set SITE_URL if this is a template copy.");
  return "";
}

function normalizeSiteOrigin(rawUrl, field = "siteUrl") {
  const value = typeof rawUrl === "string" ? rawUrl.trim() : "";
  const url = URL.parse(value);
  if (!url || !/^https?:\/\/[^/?#]/i.test(value) || /[\s\\]/.test(value)) {
    throw new Error(`${field} must use http:// or https:// with a valid host`);
  }
  if (url.username || url.password) throw new Error(`${field} must not include embedded credentials`);
  return url.origin;
}

function resolveSiteOrigin(config = readSiteConfig(), env = process.env, { strict = false } = {}) {
  try {
    if (env.SITE_URL?.trim()) return normalizeSiteOrigin(env.SITE_URL, "SITE_URL");
    const host = getTemplateProjectHost(config, env, strict);
    if (host) return `https://${host}`;
  } catch (error) {
    if (strict) throw error;
    // A bad env value must not prevent loading the handlers or be echoed to logs.
    console.warn("Invalid site origin; check site.config.json and SITE_URL.");
  }
  try {
    return normalizeSiteOrigin(config.siteUrl);
  } catch (error) {
    if (strict) throw error;
    return SAFE_FALLBACK_SITE_ORIGIN;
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
  resolveSiteOrigin,
  readCsvEnv,
  readSiteConfig,
};
