import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeExpectedAssetVersion, readAssetVersion } from "./lib/asset-fingerprint.mjs";

export const publicRootFiles = ["index.html", "blog.html", "manifest.webmanifest", "favicon.png", "og-image.jpg"];
export const publicDirectories = new Map([
  ["js", new Set([".js"])],
  ["css", new Set([".css"])],
  ["assets", new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".svg", ".woff2"])],
]);

export function isPublicAsset(relative) {
  const [directory] = relative.split(/[\\/]/);
  return publicDirectories.get(directory)?.has(path.extname(relative).toLowerCase()) === true;
}

function collectFiles(root, directory) {
  const fullDir = path.join(root, directory);
  if (fs.lstatSync(fullDir).isSymbolicLink()) {
    throw new Error(`Public asset directory must not be a symlink: ${directory}`);
  }
  return fs.readdirSync(fullDir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) throw new Error(`Public assets must not be symlinks: ${directory}/${entry.name}`);
    if (entry.name.startsWith(".")) return [];
    const relative = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectFiles(root, relative);
    return entry.isFile() && isPublicAsset(relative) ? [relative] : [];
  });
}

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
  if (readAssetVersion(root) !== computeExpectedAssetVersion(root)) {
    throw new Error("Asset fingerprint is stale; run npm run assets:sync before building");
  }
  const files = [
    ...publicRootFiles,
    ...[...publicDirectories.keys()].flatMap((directory) => collectFiles(root, directory)),
  ];
  for (const file of files) {
    if (!fs.lstatSync(path.join(root, file)).isFile()) throw new Error(`Invalid public file: ${file}`);
  }
  fs.rmSync(destination, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  for (const file of files) {
    const target = path.join(destination, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
  }
  return { destination, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = buildStaticSite(fileURLToPath(new URL("../", import.meta.url)));
  console.log(`Built ${result.files.length} public files in ${result.destination}`);
}
