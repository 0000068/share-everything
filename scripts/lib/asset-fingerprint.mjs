import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const VERSION_PATTERN = /^(\d{8}-v\d+)(?:-[a-f0-9]{8,12})?$/;
const TEXT_ASSET_EXTENSIONS = new Set([".css", ".js", ".svg", ".webmanifest"]);

const PUBLIC_FINGERPRINT_DIRECTORIES = new Map([
  ["js", new Set([".js"])],
  ["css", new Set([".css"])],
  ["assets", new Set([".png", ".jpg", ".jpeg", ".webp", ".avif", ".svg", ".woff2"])],
]);

// Only the runtime declaration and cache keys on asset URLs are generator-owned.
// In particular, release notes, brand labels and manifest names are fingerprint inputs.
const ASSET_DECLARATION = /^([ \t]*const\s+ASSET_VERSION\s*=\s*")([^"]+)(?=";)/gm;
const ASSET_QUERY = /((?:^|["'`(])(?:https?:\/\/[^/\s"'`]+\/og-image\.jpg|(?!\/\/)[\w./-]+\.(?:css|js|png|jpe?g|webp|avif|svg|woff2))\?v=)([\w.-]+)(?=$|["'`)&#])/g;

export function replaceAssetVersionTokens(source, replacement, file = "") {
  const replace = (match, prefix, version) => VERSION_PATTERN.test(version) ? prefix + replacement : match;
  const text = String(source);
  if (file.endsWith(".webmanifest")) {
    return text.replace(/"src"\s*:\s*"[^"]*"/g, field => field.replace(ASSET_QUERY, replace));
  }
  const result = !file || path.basename(file) === "app.js" ? text.replace(ASSET_DECLARATION, replace) : text;
  return result.replace(ASSET_QUERY, replace);
}

function listFiles(directory, extensions) {
  if (!fs.existsSync(directory)) return [];
  if (fs.lstatSync(directory).isSymbolicLink()) {
    throw new Error(`Fingerprinted asset directory must not be a symlink: ${directory}`);
  }
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) {
      throw new Error(`Fingerprinted asset must not be a symlink: ${path.join(directory, entry.name)}`);
    }
    if (entry.name.startsWith(".")) return [];
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listFiles(absolutePath, extensions);
    return entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())
      ? [absolutePath]
      : [];
  });
}

export function readAssetVersion(rootDir) {
  const appSource = fs.readFileSync(path.join(rootDir, "js/app.js"), "utf8");
  const match = appSource.match(/const\s+ASSET_VERSION\s*=\s*"([^"]+)";/);
  if (!match || !VERSION_PATTERN.test(match[1])) {
    throw new Error("js/app.js ASSET_VERSION must use YYYYMMDD-vNN with an optional 8..12 lowercase-hex fingerprint");
  }
  return match[1];
}

export function listFingerprintInputs(rootDir) {
  return [
    ...[...PUBLIC_FINGERPRINT_DIRECTORIES].flatMap(([dir, extensions]) => listFiles(path.join(rootDir, dir), extensions)),
    ...["manifest.webmanifest", "favicon.png", "og-image.jpg"].map(file => path.join(rootDir, file)),
  ]
    .filter((file) => fs.existsSync(file) && fs.statSync(file).isFile())
    .map(file => {
      if (fs.lstatSync(file).isSymbolicLink()) throw new Error("Fingerprinted asset must not be a symlink: " + file);
      return file;
    })
    .sort((left, right) => left.localeCompare(right, "en"));
}

function normalizeAssetBytes(file, bytes) {
  if (!TEXT_ASSET_EXTENSIONS.has(path.extname(file).toLowerCase())) return bytes;
  return Buffer.from(replaceAssetVersionTokens(bytes.toString("utf8"), "<ASSET_VERSION>", file), "utf8");
}

export function computeExpectedAssetVersion(rootDir, assetVersion = readAssetVersion(rootDir)) {
  const match = VERSION_PATTERN.exec(assetVersion);
  if (!match) throw new Error(`Invalid ASSET_VERSION: ${assetVersion}`);
  const hash = createHash("sha256");

  for (const file of listFingerprintInputs(rootDir)) {
    const projectPath = path.relative(rootDir, file).replace(/\\/g, "/");
    const normalizedBytes = normalizeAssetBytes(file, fs.readFileSync(file));
    hash.update(`${projectPath}\0${normalizedBytes.length}\0`, "utf8");
    hash.update(normalizedBytes);
    hash.update("\0", "utf8");
  }

  return `${match[1]}-${hash.digest("hex").slice(0, 12)}`;
}
