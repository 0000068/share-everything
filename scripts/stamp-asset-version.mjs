import fs from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findElements, parseHtml } from "./lib/html-rewriter.mjs";
import {
  computeExpectedAssetVersion,
  readAssetVersion,
  replaceAssetVersionTokens,
} from "./lib/asset-fingerprint.mjs";

const rootDir = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const currentVersion = readAssetVersion(rootDir);
const expectedVersion = computeExpectedAssetVersion(rootDir, currentVersion);
const transientWriteErrorCodes = new Set(["EACCES", "EBUSY", "EPERM", "UNKNOWN"]);

async function writeTextWithRetry(file, source, { attempts = 10, retryDelayMs = 100 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await writeFile(file, source);
      return;
    } catch (error) {
      if (!transientWriteErrorCodes.has(error?.code) || attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
}

function listTextFiles(directory, extension) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listTextFiles(absolutePath, extension);
    return entry.isFile() && entry.name.endsWith(extension) ? [absolutePath] : [];
  });
}

function stampHtml(source) {
  // Visit only actual URL attributes; even a URL-shaped title or tooltip is user content.
  const elements = findElements(parseHtml(source), (node, get) => (
    ["script", "img", "link"].includes(node.tagName) || (node.tagName === "meta" && get(node, "property") === "og:image")
  ));
  const attributes = elements.map(node => {
    const name = node.tagName === "meta" ? "content" : node.tagName === "link" ? "href" : "src";
    return node.sourceCodeLocation?.attrs?.[name];
  }).filter(Boolean).sort((a, b) => b.startOffset - a.startOffset);
  for (const { startOffset, endOffset } of attributes) {
    const attr = source.slice(startOffset, endOffset);
    const stamped = replaceAssetVersionTokens(attr, expectedVersion);
    if (stamped !== attr) source = source.slice(0, startOffset) + stamped + source.slice(endOffset);
  }
  return source;
}

const targetFiles = [
  path.join(rootDir, "index.html"),
  path.join(rootDir, "blog.html"),
  path.join(rootDir, "post.html"),
  path.join(rootDir, "manifest.webmanifest"),
  ...listTextFiles(path.join(rootDir, "js"), ".js"),
  ...listTextFiles(path.join(rootDir, "css"), ".css"),
  ...listTextFiles(path.join(rootDir, "assets"), ".svg"),
];

const changedFiles = [];
for (const file of targetFiles) {
  const source = fs.readFileSync(file, "utf8");
  const nextSource = file.endsWith(".html") ? stampHtml(source) : replaceAssetVersionTokens(source, expectedVersion, file);
  if (nextSource === source) continue;
  await writeTextWithRetry(file, nextSource);
  changedFiles.push(path.relative(rootDir, file).replace(/\\/g, "/"));
}

if (changedFiles.length === 0) {
  console.log(`Asset fingerprint already current: ${currentVersion}`);
} else {
  console.log(`Stamped ${expectedVersion}: ${changedFiles.join(", ")}`);
}
