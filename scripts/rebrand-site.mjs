import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const DEFAULT_CONFIG_PATH = path.join(rootDir, "site.config.json");
const MAX_SITE_NAME_LENGTH = 80;
const MAX_FEATURED_NAME_LENGTH = 32;
const RECOMMENDED_MOBILE_TITLE_UNITS = 18;
const RESERVED_CATEGORY_NAMES = new Set(["全部", "收藏"]);

function isMainModule(importMetaUrl) {
  if (!process.argv[1]) return false;
  const invoked = path.resolve(process.argv[1]);
  const current = path.resolve(fileURLToPath(importMetaUrl));
  return process.platform === "win32"
    ? invoked.toLowerCase() === current.toLowerCase()
    : invoked === current;
}

function isSamePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function estimateTitleDisplayUnits(label) {
  let units = 0;
  for (const ch of String(label || "")) {
    units += /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 1.8 : 1;
  }
  return units;
}

export function normalizeSiteOrigin(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw new Error("siteUrl must be a non-empty http:// or https:// URL");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (error) {
    throw new Error(`Invalid siteUrl: ${trimmed}`, { cause: error });
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`siteUrl must use http:// or https:// (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("siteUrl must not include embedded credentials");
  }
  return parsed.origin;
}

export function normalizeBrandLabel(rawValue, { fieldName, maxLength }) {
  const cleaned = String(rawValue || "").trim();
  if (!cleaned) {
    throw new Error(`${fieldName} must be non-empty`);
  }
  if (cleaned.length > maxLength) {
    throw new Error(`${fieldName} must be at most ${maxLength} characters`);
  }
  if (/[\p{Cc}<>]/u.test(cleaned)) {
    throw new Error(`${fieldName} must not contain control characters or angle brackets`);
  }
  return cleaned;
}

export function buildRebrandedConfig(currentConfig, {
  siteName = "",
  siteUrl = "",
  featuredCategory = "",
} = {}) {
  const nextConfig = structuredClone(currentConfig || {});
  const previous = {
    siteName: nextConfig.siteName || "",
    siteUrl: nextConfig.siteUrl || "",
    featuredCategory: nextConfig.categoryNavigation?.featured?.name || "",
  };
  const warnings = [];

  if (String(siteName).trim()) {
    nextConfig.siteName = normalizeBrandLabel(siteName, {
      fieldName: "siteName",
      maxLength: MAX_SITE_NAME_LENGTH,
    });
    if (estimateTitleDisplayUnits(nextConfig.siteName) > RECOMMENDED_MOBILE_TITLE_UNITS) {
      warnings.push(
        `siteName "${nextConfig.siteName}" may overflow the single-line 390px mobile hero title; prefer <=18 Latin or <=10 CJK characters (or adjust .hero-title CSS).`,
      );
    }
  }
  if (String(siteUrl).trim()) {
    nextConfig.siteUrl = normalizeSiteOrigin(siteUrl);
  }

  const trimmedFeatured = String(featuredCategory || "").trim();
  if (trimmedFeatured) {
    const normalizedFeatured = normalizeBrandLabel(trimmedFeatured, {
      fieldName: "featuredCategory",
      maxLength: MAX_FEATURED_NAME_LENGTH,
    });
    if (RESERVED_CATEGORY_NAMES.has(normalizedFeatured)) {
      throw new Error(`featuredCategory cannot use reserved navigation name: ${normalizedFeatured}`);
    }
    nextConfig.categoryNavigation = nextConfig.categoryNavigation || {};
    const prevFeaturedName = nextConfig.categoryNavigation.featured?.name || "";
    nextConfig.categoryNavigation.featured = {
      ...(nextConfig.categoryNavigation.featured || {}),
      name: normalizedFeatured,
      label: normalizedFeatured,
    };

    const existingOrder = Array.isArray(nextConfig.categoryNavigation.order)
      ? nextConfig.categoryNavigation.order
      : [];
    const replacedOrder = existingOrder.map((item) => (
      item === prevFeaturedName ? normalizedFeatured : item
    ));
    if (!replacedOrder.includes(normalizedFeatured)) {
      replacedOrder.unshift(normalizedFeatured);
    }
    nextConfig.categoryNavigation.order = [...new Set(replacedOrder)];
  }

  const next = {
    siteName: nextConfig.siteName || "",
    siteUrl: nextConfig.siteUrl || "",
    featuredCategory: nextConfig.categoryNavigation?.featured?.name || "",
  };
  const changed = JSON.stringify(currentConfig) !== JSON.stringify(nextConfig);
  return { nextConfig, changed, previous, next, warnings };
}

export function parseArgs(argv, env = process.env) {
  const args = {
    name: "",
    url: "",
    featured: "",
    configPath: DEFAULT_CONFIG_PATH,
    dryRun: false,
    sync: true,
    fromEnv: false,
  };
  let hasExplicitBrandFlag = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--name" && argv[i + 1] !== undefined) {
      args.name = argv[++i];
      hasExplicitBrandFlag = true;
    } else if (token === "--url" && argv[i + 1] !== undefined) {
      args.url = argv[++i];
      hasExplicitBrandFlag = true;
    } else if (token === "--featured" && argv[i + 1] !== undefined) {
      args.featured = argv[++i];
      hasExplicitBrandFlag = true;
    } else if (token === "--config" && argv[i + 1] !== undefined) {
      args.configPath = path.resolve(argv[++i]);
    } else if (token === "--from-env") {
      args.fromEnv = true;
    } else if (token === "--dry-run") {
      args.dryRun = true;
    } else if (token === "--no-sync") {
      args.sync = false;
    }
  }

  if (args.fromEnv || !hasExplicitBrandFlag) {
    if (!args.name && env.SITE_NAME) args.name = String(env.SITE_NAME).trim();
    if (!args.url && env.SITE_URL) args.url = String(env.SITE_URL).trim();
    if (!args.featured && env.FEATURED_CATEGORY) args.featured = String(env.FEATURED_CATEGORY).trim();
  }

  return args;
}

function runAssetSync() {
  const scripts = [
    path.join(rootDir, "scripts", "build-mobile-fallbacks.mjs"),
    path.join(rootDir, "scripts", "inject-site-meta.mjs"),
    path.join(rootDir, "scripts", "stamp-asset-version.mjs"),
  ];
  for (const scriptPath of scripts) {
    execFileSync(process.execPath, [scriptPath], {
      cwd: rootDir,
      stdio: "inherit",
    });
  }
}

async function runCli() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.name && !args.url && !args.featured) {
    console.error(
      "Usage: node scripts/rebrand-site.mjs --name \"My Blog\" --url \"https://blog.example.com\" [--featured \"精选\"] [--dry-run] [--no-sync]",
    );
    process.exit(1);
  }

  if (!args.dryRun && args.sync && !isSamePath(args.configPath, DEFAULT_CONFIG_PATH)) {
    throw new Error("Pass --no-sync when using --config outside the repository root so repo assets are not mutated.");
  }

  const raw = await fs.readFile(args.configPath, "utf8");
  const currentConfig = JSON.parse(raw);
  const { nextConfig, changed, previous, next, warnings } = buildRebrandedConfig(currentConfig, {
    siteName: args.name,
    siteUrl: args.url,
    featuredCategory: args.featured,
  });

  if (args.dryRun) {
    console.log(JSON.stringify({
      mode: "dry-run",
      configPath: args.configPath,
      changed,
      previous,
      next,
      warnings,
    }, null, 2));
    return;
  }

  if (changed) {
    await fs.writeFile(args.configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, "utf8");
  }

  let synced = false;
  if (args.sync) {
    runAssetSync();
    synced = true;
  }

  console.log(JSON.stringify({
    mode: "applied",
    configPath: args.configPath,
    changed,
    synced,
    previous,
    next,
    warnings,
  }, null, 2));
}

if (isMainModule(import.meta.url)) {
  await runCli();
}
