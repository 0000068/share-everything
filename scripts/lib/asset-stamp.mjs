import fs from "node:fs";
import path from "node:path";
import { findElements, parseHtml } from "./html-rewriter.mjs";
import {
  assetFileKind,
  computeExpectedAssetVersion,
  listPublicFiles,
  readAssetVersion,
  replaceAssetVersionTokens,
} from "./asset-fingerprint.mjs";

export function stampAssetSource(source, version, file) {
  const kind = assetFileKind(file);
  if (kind === "binary") return source;
  if (kind === "text") return replaceAssetVersionTokens(source, version, file);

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
    const stamped = replaceAssetVersionTokens(attr, version, file);
    if (stamped !== attr) source = source.slice(0, startOffset) + stamped + source.slice(endOffset);
  }
  return source;
}

// A normalized fingerprint deliberately ignores old but well-formed keys. Simulate the
// exact write pass too, including the private SSR template, without touching any file.
export function planAssetStamp(rootDir) {
  const publicFiles = listPublicFiles(rootDir);
  const currentVersion = readAssetVersion(rootDir);
  const expectedVersion = computeExpectedAssetVersion(rootDir, currentVersion, publicFiles);
  const changes = [];
  for (const file of [...publicFiles, "post.html"]) {
    const absolute = path.join(rootDir, file);
    if (!fs.lstatSync(absolute).isFile()) throw new Error(`Expected a regular asset or template (no symlinks): ${file}`);
    if (assetFileKind(file) === "binary") continue;
    const source = fs.readFileSync(absolute, "utf8");
    const nextSource = stampAssetSource(source, expectedVersion, file);
    if (nextSource !== source) changes.push({ file, nextSource });
  }
  return { publicFiles, currentVersion, expectedVersion, changes };
}

export function assertAssetVersionsCurrent(rootDir) {
  const { publicFiles, currentVersion, expectedVersion, changes } = planAssetStamp(rootDir);
  if (currentVersion !== expectedVersion || changes.length) {
    const reason = currentVersion !== expectedVersion ? "Asset fingerprint is stale" : "Asset version references are stale";
    const files = changes.map(change => change.file).join(", ");
    throw new Error(`${reason}; run npm run assets:sync before building. Files: ${files}`);
  }
  return publicFiles;
}
