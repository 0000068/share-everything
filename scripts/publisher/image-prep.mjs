import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { loadDotEnvFile } from "../lib/dotenv.mjs";

const rootDir = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

export const DEFAULT_MAX_INPUT_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_INPUT_PIXELS = 48_000_000;
export const DEFAULT_MAX_WIDTH = 1920;
export const DEFAULT_WEBP_QUALITY = 84;
export const DEFAULT_WEBP_EFFORT = 4;
export const R2_KEY_PREFIX = "images/v1";

function normalizePublicOrigin(rawOrigin) {
  const value = String(rawOrigin || "").trim();
  if (!value) return "";
  const parsed = new URL(value);
  if (parsed.protocol !== "https:") {
    throw new Error(`R2_PUBLIC_ORIGIN must use https: (got ${parsed.protocol})`);
  }
  return parsed.origin;
}

export async function prepareWebpImage(inputPath, {
  outputDir = path.join(rootDir, "tmp", "publisher-assets"),
  publicOrigin = "",
  maxBytes = DEFAULT_MAX_INPUT_BYTES,
  maxPixels = DEFAULT_MAX_INPUT_PIXELS,
  maxWidth = DEFAULT_MAX_WIDTH,
  quality = DEFAULT_WEBP_QUALITY,
  effort = DEFAULT_WEBP_EFFORT,
} = {}) {
  const resolvedInput = path.resolve(inputPath);
  const stat = await fs.stat(resolvedInput);
  if (!stat.isFile()) {
    throw new Error(`Image input is not a file: ${resolvedInput}`);
  }
  if (stat.size <= 0 || stat.size > maxBytes) {
    throw new Error(`Image size ${stat.size} B is out of bounds (1..${maxBytes} B): ${resolvedInput}`);
  }

  const inputBuffer = await fs.readFile(resolvedInput);
  // sharp strips EXIF/IPTC/XMP/GPS metadata by default when withMetadata() is not called.
  const { data: outputBuffer, info } = await sharp(inputBuffer, {
    limitInputPixels: maxPixels,
    failOn: "error",
  })
    .rotate()
    .resize({
      width: maxWidth,
      withoutEnlargement: true,
    })
    .webp({
      quality,
      effort,
    })
    .toBuffer({ resolveWithObject: true });

  const sha256 = crypto.createHash("sha256").update(outputBuffer).digest("hex");
  const objectKey = `${R2_KEY_PREFIX}/${sha256}.webp`;
  const localWebpPath = path.join(outputDir, ...objectKey.split("/"));
  await fs.mkdir(path.dirname(localWebpPath), { recursive: true });
  await fs.writeFile(localWebpPath, outputBuffer);

  const normalizedOrigin = normalizePublicOrigin(publicOrigin);
  const publicUrl = normalizedOrigin ? `${normalizedOrigin}/${objectKey}` : `/${objectKey}`;

  return {
    sourcePath: resolvedInput,
    objectKey,
    publicUrl,
    localWebpPath,
    sha256,
    width: info.width,
    height: info.height,
    inputBytes: stat.size,
    outputBytes: outputBuffer.length,
    contentType: "image/webp",
    cacheControl: "public, max-age=31536000, immutable",
  };
}

export async function prepareImagesBatch(inputPaths, options = {}) {
  const results = [];
  for (const inputPath of inputPaths) {
    results.push(await prepareWebpImage(inputPath, options));
  }
  return results;
}

function isMainModule(importMetaUrl) {
  if (!process.argv[1]) return false;
  const invoked = path.resolve(process.argv[1]);
  const current = path.resolve(fileURLToPath(importMetaUrl));
  return process.platform === "win32"
    ? invoked.toLowerCase() === current.toLowerCase()
    : invoked === current;
}

if (isMainModule(import.meta.url)) {
  await loadDotEnvFile(path.join(rootDir, ".env.local"));
  await loadDotEnvFile(path.join(rootDir, ".env"));
  const inputs = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  if (inputs.length === 0) {
    console.error("Usage: node scripts/publisher/image-prep.mjs <image1> [image2 ...]");
    process.exit(1);
  }
  const results = await prepareImagesBatch(inputs, {
    publicOrigin: process.env.R2_PUBLIC_ORIGIN || "",
  });
  console.log(JSON.stringify(results, null, 2));
}
