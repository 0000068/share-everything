import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./lib/is-main.mjs";

const rootDir = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const DEFAULT_CONFIG_PATH = path.join(rootDir, "site.config.json");
const MAX_SITE_NAME_LENGTH = 80;
const MAX_FEATURED_NAME_LENGTH = 32;

function isSamePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function normalizeSiteOrigin(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw new Error("siteUrl must be a non-empty http:// or https:// URL");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid siteUrl: expected an http:// or https:// URL");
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
    if (nextConfig.siteName !== previous.siteName) delete nextConfig.shortName;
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
    nextConfig.categoryNavigation = nextConfig.categoryNavigation || {};
    const prevFeaturedName = nextConfig.categoryNavigation.featured?.name || "";
    const prevLabel = nextConfig.categoryNavigation.featured?.label;
    const customLabel = typeof prevLabel === "string" && prevLabel.trim() && prevLabel.trim() !== prevFeaturedName;
    nextConfig.categoryNavigation.featured = {
      ...(nextConfig.categoryNavigation.featured || {}),
      name: normalizedFeatured,
      label: customLabel ? prevLabel : normalizedFeatured,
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
  const seen = new Set();
  let hasExplicitBrandFlag = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (seen.has(token)) throw new Error(`Duplicate argument: ${token}`);
    seen.add(token);
    if (["--name", "--url", "--featured", "--config"].includes(token)) {
      const value = argv[++i];
      if (!value?.trim() || value.trimStart().startsWith("-")) {
        throw new Error(`${token} requires a value`);
      }
      if (token === "--config") {
        args.configPath = path.resolve(value);
      } else {
        args[token.slice(2)] = value;
        hasExplicitBrandFlag = true;
      }
    } else if (token === "--from-env") {
      args.fromEnv = true;
    } else if (token === "--dry-run") {
      args.dryRun = true;
    } else if (token === "--no-sync") {
      args.sync = false;
    } else {
      throw new Error(`Unknown argument: ${token}`);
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

if (isMain(import.meta)) {
  await runCli();
}
