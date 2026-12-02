import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDotEnvFile } from "../lib/dotenv.mjs";
import { prepareWebpImage } from "./image-prep.mjs";
import {
  estimateReadTime,
  extractLocalImageRefs,
  findInlineImages,
  markdownToNotionBlocks,
  parseFrontmatter,
} from "./markdown-to-notion.mjs";

const rootDir = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const DEFAULT_STATE_PATH = path.join(rootDir, "tmp", "publisher-state.json");
const NOTION_VERSION = "2022-06-28";
const MAX_BLOCKS_PER_REQUEST = 100;
const MAX_RETRY_ATTEMPTS = 4;
const HTTP_TIMEOUT_MS = 15_000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function parseArgs(argv) {
  const args = {
    file: "",
    imageMap: "",
    assetsDir: path.join(rootDir, "tmp", "publisher-assets"),
    publish: false,
    forceNew: false,
    verifyImages: true,
    statePath: DEFAULT_STATE_PATH,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--file" && argv[i + 1]) {
      args.file = argv[++i];
    } else if (token === "--image-map" && argv[i + 1]) {
      args.imageMap = argv[++i];
    } else if (token === "--assets-dir" && argv[i + 1]) {
      args.assetsDir = path.resolve(argv[++i]);
    } else if (token === "--state" && argv[i + 1]) {
      args.statePath = argv[++i];
    } else if (token === "--publish") {
      args.publish = true;
    } else if (token === "--dry-run") {
      args.publish = false;
    } else if (token === "--force-new") {
      args.forceNew = true;
    } else if (token === "--skip-image-verify") {
      args.verifyImages = false;
    }
  }
  return args;
}

function compactNotionId(rawId) {
  return String(rawId || "").replace(/-/g, "").toLowerCase();
}

function deriveSourceId(meta, markdownFilePath) {
  if (typeof meta.source_id === "string" && meta.source_id.trim()) {
    return meta.source_id.trim();
  }
  const base = path.basename(markdownFilePath, path.extname(markdownFilePath));
  return `${base}-${crypto.createHash("sha256").update(meta.title || base).digest("hex").slice(0, 8)}`;
}

async function readSiteOrigin() {
  if (process.env.SITE_URL) {
    try {
      const parsed = new URL(process.env.SITE_URL.trim());
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.origin;
    } catch {
      // fall through to site.config.json
    }
  }
  try {
    const cfg = JSON.parse(await fs.readFile(path.join(rootDir, "site.config.json"), "utf8"));
    const parsed = new URL(String(cfg.siteUrl || "").trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.origin;
  } catch {
    // ignore missing config
  }
  return "";
}

async function readPublisherState(statePath) {
  try {
    const raw = await fs.readFile(statePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : { posts: {} };
  } catch {
    return { posts: {} };
  }
}

async function writePublisherState(statePath, state) {
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function encodeObjectKeyPath(objectKey) {
  return String(objectKey || "")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  const raw = String(headerValue || "").trim();
  if (!raw) return 2000;
  const numeric = Number(raw);
  if (Number.isFinite(numeric)) {
    return Math.min(10_000, Math.max(1000, Math.round(numeric * 1000)));
  }
  const targetMs = Date.parse(raw);
  if (Number.isFinite(targetMs)) {
    return Math.min(10_000, Math.max(1000, targetMs - nowMs));
  }
  return 2000;
}

async function uploadToR2ViaApi(prepared, { accountId, bucketName, apiToken }) {
  const bytes = await fs.readFile(prepared.localWebpPath);
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucketName)}/objects/${encodeObjectKeyPath(prepared.objectKey)}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": prepared.contentType,
      "Cache-Control": prepared.cacheControl,
    },
    body: bytes,
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`R2 upload failed (${res.status}) for ${prepared.objectKey}: ${detail.slice(0, 200)}`);
  }
  return prepared.publicUrl;
}

async function verifyPublicImageUrl(url) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let res;
    try {
      res = await fetch(url, {
        method: "HEAD",
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      if (res.status === 405) {
        res = await fetch(url, {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });
        await res.body?.cancel?.().catch(() => {});
      }
    } catch (networkError) {
      lastError = networkError;
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      throw lastError;
    }

    if (res.ok) {
      const contentType = String(res.headers.get("content-type") || "").toLowerCase();
      if (!contentType.includes("image/")) {
        throw new Error(`Uploaded image returned non-image Content-Type (${contentType}) for ${url}`);
      }
      return;
    }

    lastError = new Error(`Uploaded image verification failed (${res.status}) for ${url}`);
    if (attempt < 2 && (res.status === 404 || res.status >= 500)) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      continue;
    }
    throw lastError;
  }
  throw lastError;
}

async function requestNotion(endpoint, { method = "GET", token, body } = {}) {
  for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt += 1) {
    const res = await fetch(`https://api.notion.com/v1${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_VERSION,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });

    if (res.status === 429 && attempt < MAX_RETRY_ATTEMPTS) {
      const delayMs = parseRetryAfterMs(res.headers.get("retry-after"));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      continue;
    }

    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(`Notion API ${method} ${endpoint} failed (${res.status}): ${payload.code || ""} ${payload.message || ""}`.trim());
      error.status = res.status;
      error.notionCode = payload.code || "";
      throw error;
    }
    return payload;
  }
  throw new Error(`Notion API ${method} ${endpoint} exceeded retry limit`);
}

function findPropertyByTypeAndName(properties, candidates, expectedType) {
  for (const candidate of candidates) {
    if (Object.prototype.hasOwnProperty.call(properties, candidate) && properties[candidate]?.type === expectedType) {
      return candidate;
    }
  }
  for (const [name, prop] of Object.entries(properties)) {
    if (prop?.type === expectedType && candidates.some((c) => c.toLowerCase() === name.toLowerCase())) {
      return name;
    }
  }
  if (expectedType === "title") {
    const fallbackTitle = Object.entries(properties).find(([, prop]) => prop?.type === "title");
    return fallbackTitle ? fallbackTitle[0] : null;
  }
  return null;
}

export function buildNotionProperties(meta, body, databaseProperties) {
  const props = {};
  const titleKey = findPropertyByTypeAndName(databaseProperties, ["Name", "Title", "标题"], "title");
  if (!titleKey) throw new Error("Target Notion database has no title property");
  props[titleKey] = {
    title: [{ type: "text", text: { content: String(meta.title || "").trim() } }],
  };

  const categoryKey = findPropertyByTypeAndName(databaseProperties, ["Category", "分类"], "select");
  if (categoryKey && typeof meta.category === "string" && meta.category.trim()) {
    const categoryName = meta.category.trim();
    if (categoryName.includes(",")) {
      throw new Error(`Notion select option 'category' cannot contain commas: ${categoryName}`);
    }
    props[categoryKey] = { select: { name: categoryName } };
  }

  const tagsKey = findPropertyByTypeAndName(databaseProperties, ["Tags", "Tag", "标签"], "multi_select");
  const tags = Array.isArray(meta.tags)
    ? meta.tags.map((t) => String(t).trim()).filter(Boolean)
    : [];
  if (tagsKey && tags.length > 0) {
    const invalidTag = tags.find((t) => t.includes(","));
    if (invalidTag) {
      throw new Error(`Notion multi_select option 'tags' cannot contain commas: ${invalidTag}`);
    }
    props[tagsKey] = { multi_select: tags.map((name) => ({ name })) };
  }

  const excerptKey = findPropertyByTypeAndName(databaseProperties, ["Excerpt", "Summary", "Description", "摘要"], "rich_text");
  if (excerptKey && typeof meta.excerpt === "string" && meta.excerpt.trim()) {
    props[excerptKey] = {
      rich_text: [{ type: "text", text: { content: meta.excerpt.trim().slice(0, 1900) } }],
    };
  }

  const dateKey = findPropertyByTypeAndName(databaseProperties, ["Date", "Published At", "Publish Date", "发布日期", "发布时间"], "date");
  let dateValue = new Date().toISOString().slice(0, 10);
  if (typeof meta.date === "string" && meta.date.trim()) {
    const trimmedDate = meta.date.trim();
    if (!ISO_DATE_RE.test(trimmedDate)) {
      throw new Error(`Invalid frontmatter 'date' (expected YYYY-MM-DD or ISO-8601): ${trimmedDate}`);
    }
    dateValue = trimmedDate;
  }
  if (dateKey) {
    props[dateKey] = { date: { start: dateValue } };
  }

  const readTimeKey = findPropertyByTypeAndName(databaseProperties, ["ReadTime", "Read Time", "Reading Time", "阅读时间", "阅读时长"], "rich_text");
  const readTime = typeof meta.read_time === "string" && meta.read_time.trim()
    ? meta.read_time.trim()
    : estimateReadTime(body);
  if (readTimeKey) {
    props[readTimeKey] = {
      rich_text: [{ type: "text", text: { content: readTime } }],
    };
  }

  const sourceIdKey = findPropertyByTypeAndName(databaseProperties, ["SourceId", "Source ID"], "rich_text");
  if (sourceIdKey && typeof meta.source_id === "string" && meta.source_id.trim()) {
    props[sourceIdKey] = {
      rich_text: [{ type: "text", text: { content: meta.source_id.trim() } }],
    };
  }

  return props;
}

async function runCli() {
  await loadDotEnvFile(path.join(rootDir, ".env.local"));
  await loadDotEnvFile(path.join(rootDir, ".env"));

  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    console.error("Usage: node scripts/publisher/publish.mjs --file <post.md> [--dry-run | --publish] [--image-map map.json]");
    process.exit(1);
  }

  const markdownPath = path.resolve(args.file);
  const markdownDir = path.dirname(markdownPath);
  const rawMarkdown = await fs.readFile(markdownPath, "utf8");
  const { meta, body } = parseFrontmatter(rawMarkdown);
  if (!meta.title || !String(meta.title).trim()) {
    throw new Error("Frontmatter must include a non-empty `title`");
  }

  // Validate frontmatter constraints early in both dry-run and publish modes
  if (typeof meta.category === "string" && meta.category.includes(",")) {
    throw new Error(`Notion select option 'category' cannot contain commas: ${meta.category}`);
  }
  if (Array.isArray(meta.tags) && meta.tags.some((t) => String(t).includes(","))) {
    throw new Error("Notion multi_select 'tags' options cannot contain commas.");
  }
  if (typeof meta.date === "string" && meta.date.trim() && !ISO_DATE_RE.test(meta.date.trim())) {
    throw new Error(`Invalid frontmatter 'date' (expected YYYY-MM-DD or ISO-8601): ${meta.date}`);
  }

  const sourceId = deriveSourceId(meta, markdownPath);
  meta.source_id = sourceId;
  const contentSha256 = crypto.createHash("sha256").update(rawMarkdown).digest("hex");
  const siteOrigin = await readSiteOrigin();

  const inlineImages = findInlineImages(body);
  const warnings = [];
  if (inlineImages.length > 0) {
    warnings.push(
      `Found ${inlineImages.length} inline image(s) inside text paragraphs (line ${inlineImages.map((x) => x.line).join(", ")}). Notion only supports standalone image blocks; put ![caption](path) on its own line.`,
    );
  }

  const publicOrigin = process.env.R2_PUBLIC_ORIGIN || "";
  const preMappedImages = args.imageMap
    ? JSON.parse(await fs.readFile(path.resolve(args.imageMap), "utf8"))
    : {};

  const localRefs = extractLocalImageRefs(meta, body);
  const preparedImages = [];
  const resolvedUrlByRef = new Map();

  for (const ref of localRefs) {
    if (typeof preMappedImages[ref] === "string" && /^https:\/\//i.test(preMappedImages[ref])) {
      resolvedUrlByRef.set(ref, preMappedImages[ref]);
      continue;
    }
    const candidatePath = path.isAbsolute(ref) ? ref : path.resolve(markdownDir, ref);
    const prepared = await prepareWebpImage(candidatePath, {
      outputDir: args.assetsDir,
      publicOrigin,
    });
    preparedImages.push({ ref, ...prepared });
    resolvedUrlByRef.set(ref, prepared.publicUrl);
  }

  const resolveImageUrl = (raw) => {
    const trimmed = String(raw || "").trim();
    if (/^https:\/\//i.test(trimmed)) return trimmed;
    return resolvedUrlByRef.get(trimmed) || trimmed;
  };

  const resolvedCover = meta.cover ? resolveImageUrl(meta.cover) : "";
  if (preparedImages.length > 0 && !publicOrigin) {
    warnings.push("R2_PUBLIC_ORIGIN is not set; local image URLs are preview placeholders until R2_PUBLIC_ORIGIN or --image-map is provided.");
  }
  const blocks = markdownToNotionBlocks(body, {
    resolveImageUrl,
    requireHttpsImages: args.publish || Boolean(publicOrigin),
    siteOrigin,
  });
  const blockCounts = blocks.reduce((acc, block) => {
    acc[block.type] = (acc[block.type] || 0) + 1;
    return acc;
  }, {});

  const state = await readPublisherState(args.statePath);
  const existingRecord = state.posts?.[sourceId] || null;

  if (!args.publish) {
    console.log(JSON.stringify({
      mode: "dry-run",
      sourceId,
      title: meta.title,
      category: meta.category || "",
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      excerpt: meta.excerpt || "",
      date: meta.date || new Date().toISOString().slice(0, 10),
      readTime: meta.read_time || estimateReadTime(body),
      coverUrl: resolvedCover || null,
      existingRecord,
      warnings,
      preparedImages: preparedImages.map(({ ref, objectKey, publicUrl, localWebpPath, width, height, inputBytes, outputBytes }) => ({
        ref,
        objectKey,
        publicUrl,
        localWebpPath,
        width,
        height,
        inputBytes,
        outputBytes,
      })),
      blockCount: blocks.length,
      blockCounts,
      atomicSingleRequest: blocks.length <= MAX_BLOCKS_PER_REQUEST,
    }, null, 2));
    return;
  }

  if (inlineImages.length > 0) {
    throw new Error(warnings[0]);
  }

  if (existingRecord && !args.forceNew) {
    console.log(JSON.stringify({
      mode: "skipped-already-published",
      sourceId,
      existingRecord,
      hint: "This source_id was already published. Pass --force-new only if you intentionally want a separate page.",
    }, null, 2));
    return;
  }

  if (resolvedCover && !/^https:\/\//i.test(resolvedCover)) {
    throw new Error(`Cover image URL must resolve to an https:// URL before publishing: ${meta.cover}`);
  }

  const token = process.env.NOTION_PUBLISHER_TOKEN || "";
  const databaseId = process.env.NOTION_DATABASE_ID || "";
  if (!token || !databaseId) {
    throw new Error("NOTION_PUBLISHER_TOKEN and NOTION_DATABASE_ID must be configured in .env.local");
  }

  // Upload any prepared local images via Cloudflare REST API if token is provided
  if (preparedImages.length > 0) {
    const cfToken = process.env.CLOUDFLARE_R2_API_TOKEN || "";
    const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID || "";
    const r2Bucket = process.env.R2_BUCKET_NAME || "";
    if (!cfToken || !cfAccountId || !r2Bucket) {
      throw new Error(
        "Unuploaded local images remain. Either provide --image-map <uploaded-map.json> (uploaded via Cloudflare MCP) "
        + "or configure CLOUDFLARE_R2_API_TOKEN + CLOUDFLARE_ACCOUNT_ID + R2_BUCKET_NAME in .env.local.",
      );
    }
    const uploadedKeys = new Set();
    for (const item of preparedImages) {
      if (uploadedKeys.has(item.objectKey)) continue;
      await uploadToR2ViaApi(item, {
        accountId: cfAccountId,
        bucketName: r2Bucket,
        apiToken: cfToken,
      });
      uploadedKeys.add(item.objectKey);
    }
  }

  if (args.verifyImages) {
    const urlsToVerify = new Set();
    if (resolvedCover && /^https:\/\//i.test(resolvedCover)) urlsToVerify.add(resolvedCover);
    for (const block of blocks) {
      if (block.type === "image" && block.image?.external?.url) {
        urlsToVerify.add(block.image.external.url);
      }
    }
    for (const url of urlsToVerify) {
      await verifyPublicImageUrl(url);
    }
  }

  const database = await requestNotion(`/databases/${encodeURIComponent(databaseId)}`, { token });
  const properties = buildNotionProperties(meta, body, database.properties || {});
  const initialBlocks = blocks.slice(0, MAX_BLOCKS_PER_REQUEST);
  const remainingBlocks = blocks.slice(MAX_BLOCKS_PER_REQUEST);

  const createdPage = await requestNotion("/pages", {
    method: "POST",
    token,
    body: {
      parent: { database_id: databaseId },
      ...(resolvedCover ? { cover: { type: "external", external: { url: resolvedCover } } } : {}),
      properties,
      children: initialBlocks,
    },
  });

  const pageId = compactNotionId(createdPage.id);
  try {
    for (let offset = 0; offset < remainingBlocks.length; offset += MAX_BLOCKS_PER_REQUEST) {
      await requestNotion(`/blocks/${encodeURIComponent(pageId)}/children`, {
        method: "PATCH",
        token,
        body: {
          children: remainingBlocks.slice(offset, offset + MAX_BLOCKS_PER_REQUEST),
        },
      });
    }
  } catch (error) {
    let rollbackNote = "attempted archive rollback failed";
    try {
      await requestNotion(`/pages/${encodeURIComponent(pageId)}`, {
        method: "PATCH",
        token,
        body: { archived: true },
      });
      rollbackNote = "partial page was archived automatically";
    } catch {
      // Keep original append error and record partial page state below
      state.posts = state.posts || {};
      state.posts[sourceId] = {
        status: "partial-failed",
        sourceId,
        pageId,
        notionUrl: createdPage.url || "",
        failedAt: new Date().toISOString(),
      };
      await writePublisherState(args.statePath, state).catch(() => {});
    }
    throw new Error(
      `Created Notion page ${pageId} (${createdPage.url || "no url"}) but failed while appending remaining blocks (${rollbackNote}): ${error.message}`,
      { cause: error },
    );
  }

  const receipt = {
    sourceId,
    pageId,
    notionUrl: createdPage.url || "",
    title: meta.title,
    category: meta.category || "",
    coverUrl: resolvedCover || null,
    imageCount: localRefs.length,
    blockCount: blocks.length,
    contentSha256,
    publishedAt: new Date().toISOString(),
  };
  state.posts = state.posts || {};
  state.posts[sourceId] = receipt;
  await writePublisherState(args.statePath, state);

  console.log(JSON.stringify({ mode: "published", receipt }, null, 2));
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
  await runCli();
}
