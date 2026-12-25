import fs from "node:fs/promises";
import path from "node:path";
import imageFormat from "../../server/image-format.js";
import imageProxy from "../../server/image-proxy.js";
import { prepareWebpImage } from "./image-prep.mjs";
import { rethrowAfter, sha256, withCleanup } from "./publisher-state.mjs";

const timeout = () => AbortSignal.timeout(15_000);
const keyPattern = /^\/images\/v1\/[a-f0-9]{64}\.webp$/;

export function imageOrigin(value) {
  if (!value) return "";
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash
    || imageProxy.isBlockedImageHost(url.hostname)) {
    throw new Error("R2_PUBLIC_ORIGIN must be a plain HTTPS origin");
  }
  return url.origin;
}

export async function preparePublicationImages(refs, directory, assetsDir, origin) {
  const root = await fs.realpath(directory);
  function requireInside(candidate, ref) {
    const relative = path.relative(root, candidate);
    if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) {
      throw new Error("Local image is outside the draft directory: " + ref);
    }
  }
  const images = [];
  for (const ref of refs) {
    if (/^https:\/\//i.test(ref)) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref) && !path.isAbsolute(ref)) throw new Error("Remote image URLs must use HTTPS");
    const candidate = path.resolve(root, ref);
    requireInside(candidate, ref);
    const file = await fs.realpath(candidate);
    requireInside(file, ref);
    images.push({ ref, ...await prepareWebpImage(file, { outputDir: assetsDir, publicOrigin: origin }) });
  }
  return images;
}

export function checkImageMap(map, images) {
  if (!map || typeof map !== "object" || Array.isArray(map)) throw new Error("Invalid image map");
  const expected = new Map(images.map(item => [item.ref, item.publicUrl]));
  for (const [ref, url] of Object.entries(map)) {
    if (!expected.has(ref) || !expected.get(ref).startsWith("https://") || url !== expected.get(ref)) {
      throw new Error("Image map differs from the prepared object for " + ref);
    }
  }
}

export function classifyImage(raw, origin) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || raw.length > 2000
    || imageProxy.isBlockedImageHost(url.hostname)) {
    throw new Error("Invalid public HTTPS image URL");
  }
  if (url.origin !== origin) return "external";
  if (!keyPattern.test(url.pathname) || raw !== origin + url.pathname) throw new Error("Invalid R2 public object URL");
  return "r2";
}

async function publicSource(url, signal) {
  const source = await imageProxy.normalizeSourceUrl(url, undefined, { signal });
  if (!source) throw new Error("External image requires a public HTTPS destination");
  return source;
}

async function externalHeaders(url, method, signal) {
  const source = await publicSource(url, signal);
  const response = await imageProxy.fetchImageResponse(source, { method, signal });
  try {
    return { status: response.status, headers: response.headers };
  } finally {
    response.discardBody();
  }
}

export async function verifyImage(url, kind, { fetchImpl = fetch, probe = externalHeaders, skipHttp = false } = {}) {
  if (kind === "external" && skipHttp) {
    await publicSource(url, timeout());
    return;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const signal = timeout();
    let response;
    if (kind === "r2") {
      response = await fetchImpl(url, { method: "HEAD", redirect: "error", signal });
    } else {
      response = await probe(url, "HEAD", signal);
      if (response.status === 405) response = await probe(url, "GET", signal);
    }
    const type = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (response.status === 200 && (kind === "r2" ? type === "image/webp" : imageFormat.normalizeDeclaredImageMediaType(type))) return;
    if (!attempt && (response.status === 404 || response.status >= 500)) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      continue;
    }
    throw new Error(`Image verification failed (${response.status}, ${type}) for ${url}`);
  }
}

export async function uploadImage(image, { accountId, bucketName, apiToken }, fetchImpl = fetch) {
  if (!accountId || !bucketName || !apiToken) throw new Error("Configure Cloudflare REST credentials or provide a verified --image-map");
  if (!/^[a-z0-9_-]+$/i.test(accountId) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucketName)
    || !keyPattern.test("/" + image.objectKey) || image.objectKey !== `images/v1/${image.sha256}.webp`) {
    throw new Error("Invalid R2 account, bucket or object path");
  }
  const bytes = await fs.readFile(image.localWebpPath);
  if (sha256(bytes) !== image.sha256) throw new Error("Prepared WebP has changed since preview");
  const objects = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucketName)}/objects`;
  const headers = { Authorization: "Bearer " + apiToken };
  // Query the bucket directly. A public HEAD before the first PUT can cache a CDN 404.
  const query = new URLSearchParams({ prefix: image.objectKey, per_page: "1" });
  const listing = await fetchImpl(objects + "?" + query, { headers, redirect: "error", signal: timeout() });
  if (!listing.ok) {
    return rethrowAfter(new Error("R2 object lookup failed with HTTP " + listing.status), () => listing.body?.cancel(), "cleanup");
  }
  const result = await listing.json();
  if (result.success !== true || !Array.isArray(result.result)) throw new Error("Invalid R2 object lookup result");
  const existing = result.result.find(item => item.key === image.objectKey);
  if (existing) {
    if (Number(existing.size) !== bytes.length) throw new Error("R2 object length differs for the content-addressed key");
    return;
  }
  const response = await fetchImpl(objects + "/" + image.objectKey, {
    method: "PUT", redirect: "error", signal: timeout(), body: bytes,
    headers: { ...headers, "Content-Type": image.contentType, "Cache-Control": image.cacheControl },
  });
  await withCleanup(() => {
    if (!response.ok) throw new Error("R2 upload failed with HTTP " + response.status);
  }, () => response.body?.cancel());
}
