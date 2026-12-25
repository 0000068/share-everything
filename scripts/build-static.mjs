import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./lib/is-main.mjs";
import { assertAssetVersionsCurrent } from "./lib/asset-stamp.mjs";
import { normalizeSiteOrigin } from "../server/notion-config.js";
import { parseDatabaseId } from "../server/notion-id.js";

export { isPublicAsset, publicDirectories, publicRootFiles } from "./lib/asset-fingerprint.mjs";

export function buildStaticSite(rootDir) {
  const root = fs.realpathSync(rootDir);
  const destination = path.resolve(root, "dist");
  // Verify the exact absolute deletion target and refuse a linked output dir (including dangling symlinks).
  let destLstat = null;
  try {
    destLstat = fs.lstatSync(destination);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (
    path.dirname(destination) !== root
    || path.basename(destination) !== "dist"
    || destLstat?.isSymbolicLink()
    || (destLstat && fs.realpathSync(destination) !== destination)
  ) {
    throw new Error("Static output must be the project's own dist directory");
  }
  const files = assertAssetVersionsCurrent(root);
  fs.rmSync(destination, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  for (const file of files) {
    const target = path.join(destination, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
  }
  return { destination, files };
}

// Local builds, CI and previews need no secrets. Do this before touching dist;
// connectivity and read permissions are separate, opt-in live checks.
export function assertProductionConfig(env) {
  if (env.VERCEL !== "1" || env.VERCEL_ENV !== "production") return;
  const issues = [];
  if (!env.NOTION_TOKEN?.trim()) issues.push("NOTION_TOKEN: set the read integration token");
  if (!parseDatabaseId(env.NOTION_DATABASE_ID)) issues.push("NOTION_DATABASE_ID: paste the database ID or full Notion database link");
  if (env.SITE_URL?.trim()) {
    try { normalizeSiteOrigin(env.SITE_URL, "SITE_URL"); }
    catch (error) { issues.push(error.message); }
  }
  if (issues.length) throw new Error(`Invalid Vercel production configuration: ${issues.join("; ")}`);
}

if (isMain(import.meta)) {
  assertProductionConfig(process.env);
  const result = buildStaticSite(fileURLToPath(new URL("../", import.meta.url)));
  console.log(`Built ${result.files.length} public files in ${result.destination}`);
}
