import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const publicRootFiles = ["index.html", "blog.html", "manifest.webmanifest", "favicon.png", "og-image.jpg"];
export const publicDirectories = new Map([
  ["js", new Set([".js"])],
  ["css", new Set([".css"])],
  ["assets", new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".svg", ".woff2"])],
]);
const ASSET_EXTENSIONS = new Set([...publicDirectories.values()].flatMap(extensions => [...extensions]));
const TEXT_ASSET_EXTENSIONS = new Set([".css", ".js", ".svg", ".webmanifest"]);

export function assetFileKind(file) {
  const extension = path.extname(file).toLowerCase();
  if (extension === ".html") return "html";
  return TEXT_ASSET_EXTENSIONS.has(extension) ? "text" : "binary";
}

export function isPublicAsset(relative) {
  const segments = relative.split(/[\\/]/);
  return segments.every(segment => segment && !segment.startsWith("."))
    && publicDirectories.get(segments[0])?.has(path.extname(relative).toLowerCase()) === true;
}

function assetStat(rootDir, file, allowMissing = false) {
  const stat = fs.lstatSync(path.join(rootDir, file), { throwIfNoEntry: !allowMissing });
  if (stat?.isSymbolicLink()) throw new Error(`Public assets must not be symlinks: ${file}`);
  return stat;
}

function collectFiles(rootDir, directory, allowMissing) {
  if (!assetStat(rootDir, directory, allowMissing)) return [];
  return fs.readdirSync(path.join(rootDir, directory), { withFileTypes: true }).flatMap(entry => {
    const relative = `${directory}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`Public assets must not be symlinks: ${relative}`);
    if (entry.name.startsWith(".")) return [];
    if (entry.isDirectory()) return collectFiles(rootDir, relative, allowMissing);
    return entry.isFile() && isPublicAsset(relative) ? [relative] : [];
  });
}

export function listPublicFiles(rootDir, { allowMissing = false } = {}) {
  const roots = publicRootFiles.filter(file => {
    const stat = assetStat(rootDir, file, allowMissing);
    if (!stat) return false;
    if (!stat.isFile()) throw new Error(`Invalid public file: ${file}`);
    return true;
  });
  return [...roots, ...[...publicDirectories.keys()].flatMap(dir => collectFiles(rootDir, dir, allowMissing))];
}

const VERSION_PATTERN = /^(\d{8}-v\d+)(?:-[a-f0-9]{8,12})?$/;
// Only the runtime declaration and cache keys on asset URLs are generator-owned.
// In particular, release notes, brand labels and manifest names are fingerprint inputs.
const ASSET_DECLARATION = /^([ \t]*const\s+ASSET_VERSION\s*=\s*")([^"]+)(?=";)/gm;
const ASSET_QUERY = /((?:^|["'`(])(?:https?:\/\/[^/\s"'`]+\/og-image\.jpg|(?!\/\/)[\w./-]+(\.\w+))\?v=)([\w.-]+)(?=$|["'`)&#])/g;

export function replaceAssetVersionTokens(source, replacement, file = "") {
  const replace = (match, prefix, version) => VERSION_PATTERN.test(version) ? prefix + replacement : match;
  const replaceQuery = (match, prefix, extension, version) => (
    extension && !ASSET_EXTENSIONS.has(extension.toLowerCase()) ? match : replace(match, prefix, version)
  );
  const text = String(source);
  if (file.endsWith(".webmanifest")) {
    return text.replace(/"src"\s*:\s*"[^"]*"/g, field => field.replace(ASSET_QUERY, replaceQuery));
  }
  const result = !file || path.basename(file) === "app.js" ? text.replace(ASSET_DECLARATION, replace) : text;
  return result.replace(ASSET_QUERY, replaceQuery);
}

export function readAssetVersion(rootDir) {
  if (!assetStat(rootDir, "js").isDirectory() || !assetStat(rootDir, "js/app.js").isFile()) {
    throw new Error("Invalid public file: js/app.js");
  }
  const appSource = fs.readFileSync(path.join(rootDir, "js/app.js"), "utf8");
  const version = appSource.matchAll(ASSET_DECLARATION).next().value?.[2];
  if (!version || !VERSION_PATTERN.test(version)) {
    throw new Error("js/app.js ASSET_VERSION must use YYYYMMDD-vNN with an optional 8..12 lowercase-hex fingerprint");
  }
  return version;
}

// Fingerprint-only callers can hash a partial fixture. Builds and stamping pass their complete, validated file list.
export function listFingerprintInputs(rootDir, files = listPublicFiles(rootDir, { allowMissing: true })) {
  return files.filter(file => assetFileKind(file) !== "html")
    .map(file => path.join(rootDir, file))
    .sort((left, right) => left.localeCompare(right, "en"));
}

function normalizeAssetBytes(file, bytes) {
  if (assetFileKind(file) !== "text") return bytes;
  return Buffer.from(replaceAssetVersionTokens(bytes.toString("utf8"), "<ASSET_VERSION>", file), "utf8");
}

export function computeExpectedAssetVersion(rootDir, assetVersion = readAssetVersion(rootDir), files) {
  const match = VERSION_PATTERN.exec(assetVersion);
  if (!match) throw new Error(`Invalid ASSET_VERSION: ${assetVersion}`);
  const hash = createHash("sha256");

  for (const file of listFingerprintInputs(rootDir, files)) {
    const projectPath = path.relative(rootDir, file).replace(/\\/g, "/");
    const normalizedBytes = normalizeAssetBytes(file, fs.readFileSync(file));
    hash.update(`${projectPath}\0${normalizedBytes.length}\0`, "utf8");
    hash.update(normalizedBytes);
    hash.update("\0", "utf8");
  }

  return `${match[1]}-${hash.digest("hex").slice(0, 12)}`;
}
