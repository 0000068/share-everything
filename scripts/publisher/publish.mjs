import notionId from "../../server/notion-id.js";
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { loadDotEnvFile } from "../lib/dotenv.mjs";
import { isMain } from "../lib/is-main.mjs";
import { collectImageRefs, estimateReadTime, findInlineImages, markdownToNotionBlocks, parseFrontmatter } from "./markdown-to-notion.mjs";
import { checkImageMap, classifyImage, imageOrigin, preparePublicationImages, uploadImage, verifyImage } from "./publication-images.mjs";
import { buildNotionProperties, createNotionClient, planRequests, propertySchema } from "./notion-write.mjs";
import { publishPage } from "./publish-page.mjs";
import { readPublisherState, sha256, writeAtomicJson } from "./publisher-state.mjs";
export { buildNotionProperties, parseRetryAfterMs } from "./notion-write.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const previewProperties = {
  Name: { type: "title" }, Category: { type: "select" }, Tags: { type: "multi_select" },
  Date: { type: "date" }, ReadTime: { type: "rich_text" }, Excerpt: { type: "rich_text" }, SourceId: { type: "rich_text" },
};

function parseArgs(argv) {
  const args = { action: "dry-run", assetsDir: path.join(root, "tmp", "publisher-assets"), state: path.join(root, "tmp", "publisher-state.json") };
  const values = new Map(Object.entries({ "--file": "file", "--image-map": "map", "--assets-dir": "assetsDir", "--state": "state", "--manifest": "manifest", "--approve": "approve" }));
  const modes = new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (["--dry-run", "--upload-only", "--publish"].includes(arg)) {
      modes.add(arg);
      args.action = arg.slice(2);
    } else if (values.has(arg) && argv[i + 1] && !argv[i + 1].startsWith("--")) {
      args[values.get(arg)] = argv[++i];
    } else if (arg === "--allow-batches") args.allowBatches = true;
    else if (arg === "--skip-image-verify") args.skipExternal = true;
    else if (arg === "--offline") args.offline = true;
    else if (arg === "--force-new") throw new Error("Use a new source_id and preview it to publish a separate article");
    else throw new Error("Unknown or incomplete publisher option: " + arg);
  }
  if (!args.file || modes.size > 1 || (args.offline && args.action !== "dry-run")) throw new Error("Choose one action and provide --file <draft.md>");
  return args;
}

// Resolve even a not-yet-created receipt or manifest beneath a symlink/junction.
async function resolveOutput(file) {
  try {
    return await fs.realpath(file);
  } catch (error) {
    const parent = path.dirname(file);
    if (error.code !== "ENOENT" || parent === file) throw error;
    const stat = await fs.lstat(file).catch(err => {
      if (err.code !== "ENOENT") throw err;
    });
    if (stat?.isSymbolicLink()) throw new Error("Refusing to replace a broken link: " + file, { cause: error });
    return path.join(await resolveOutput(parent), path.basename(file));
  }
}

async function fileIdentity(file) {
  try {
    const { dev, ino } = await fs.stat(file, { bigint: true });
    if (ino) return `${dev}:${ino}`; // Includes hard links and alternate path spellings.
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return process.platform === "win32" ? file.toLowerCase() : file;
}

async function checkManifestDestination(file) {
  let previous;
  try {
    previous = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (previous?.version !== 1 || !Array.isArray(previous.images) || typeof previous.sourceId !== "string"
    || !/^[a-f0-9]{64}$/.test(previous.contentSha256) || !/^[a-f0-9]{64}$/.test(previous.payloadSha256)
    || Object.hasOwn(previous, "posts")) throw new Error("Refusing to overwrite a non-manifest file: " + file);
}

function approval(manifest, action) {
  return sha256(action + "\n" + JSON.stringify(manifest));
}

async function siteOrigin(env) {
  const configured = env.SITE_URL?.trim() || JSON.parse(await fs.readFile(path.join(root, "site.config.json"), "utf8")).siteUrl;
  return new URL(configured).origin;
}

function normalizeMetadata(meta) {
  for (const key of ["title", "source_id", "category", "excerpt", "date", "read_time", "cover"]) {
    if (meta[key] === undefined || (Array.isArray(meta[key]) && !meta[key].length)) meta[key] = "";
    if (typeof meta[key] !== "string") throw new Error("Expected a text value for " + key);
    meta[key] = meta[key].trim();
  }
  if (!meta.title) throw new Error("Frontmatter must include a non-empty title");
  if (meta.tags !== undefined && !Array.isArray(meta.tags)) throw new Error("Frontmatter tags must be a list");
}

export async function runPublisher(argv, { env = process.env, request, upload = uploadImage, verify = verifyImage } = {}) {
  const args = parseArgs(argv);
  const preview = args.action === "dry-run";
  const draft = await fs.realpath(args.file);
  const file = await resolveOutput(path.resolve(args.manifest || path.join(root, "tmp", "publisher-manifests", sha256(draft) + ".json")));
  args.state = await resolveOutput(path.resolve(args.state));
  const [manifestId, stateId] = await Promise.all([fileIdentity(file), fileIdentity(args.state)]);
  const checkInput = async input => {
    const id = await fileIdentity(input);
    if (id === manifestId) throw new Error("Manifest path must be separate from inputs and receipts");
    if (id === stateId) throw new Error("Receipt path must be separate from inputs");
  };
  if (manifestId === stateId) throw new Error("Manifest path must be separate from inputs and receipts");
  await checkInput(draft);
  if (args.map) await checkInput(await fs.realpath(args.map));
  const saved = preview ? null : JSON.parse(await fs.readFile(file, "utf8"));
  if (!preview && (!saved || args.approve !== approval(saved, args.action))) throw new Error("Supply the approval digest for this manifest and action");
  const bytes = await fs.readFile(draft);
  const markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const { meta, body } = parseFrontmatter(markdown);
  normalizeMetadata(meta);
  const basename = path.basename(draft, path.extname(draft));
  const sourceId = meta.source_id || basename + "-" + sha256(meta.title).slice(0, 8);
  meta.source_id = sourceId;
  const date = meta.date || saved?.date || new Date().toISOString().slice(0, 10);
  const warnings = [];
  const inline = findInlineImages(body);
  if (inline.length) {
    const message = "Inline image markup must be on its own line: " + inline.map(x => x.line).join(", ");
    if (!preview) throw new Error(message);
    warnings.push(message);
  }
  const blocks = markdownToNotionBlocks(body, { requireHttpsImages: false, siteOrigin: await siteOrigin(env) });
  if (blocks.length > 100 && !args.allowBatches) throw new Error("More than 100 blocks; shorten the article or explicitly preview with --allow-batches");
  const refs = collectImageRefs(meta.cover, blocks);
  const origin = imageOrigin(env.R2_PUBLIC_ORIGIN);
  const images = await preparePublicationImages(refs, path.dirname(draft), args.assetsDir, origin);
  for (const image of images) {
    await checkInput(image.sourcePath);
    await checkInput(image.localWebpPath);
  }
  const prepared = new Map(images.map(item => [item.ref, item]));
  const mapped = args.map ? JSON.parse(await fs.readFile(args.map, "utf8")) : {};
  checkImageMap(mapped, images);
  const resolve = ref => prepared.get(ref)?.publicUrl || ref;
  for (const block of blocks) {
    if (block.type === "image") block.image.external.url = resolve(block.image.external.url);
  }
  const cover = resolve(meta.cover);
  const remoteImages = refs.filter(ref => !prepared.has(ref));
  const inventory = refs.map(ref => {
    const local = prepared.get(ref);
    if (local) return { ref, kind: "local", sha256: local.sha256, objectKey: local.objectKey, publicUrl: local.publicUrl };
    const kind = classifyImage(ref, origin);
    const objectKey = kind === "r2" ? new URL(ref).pathname.slice(1) : null;
    const hash = objectKey ? path.posix.basename(objectKey, ".webp") : null;
    return { ref, kind, sha256: hash, objectKey, publicUrl: ref };
  });
  if (images.length && !origin) {
    if (!preview) throw new Error("R2_PUBLIC_ORIGIN is required to upload or publish local images");
    warnings.push("Local images have preview-only URLs until R2_PUBLIC_ORIGIN is configured.");
  }
  const databaseId = notionId.parseDatabaseId(env.NOTION_DATABASE_ID);
  const bucket = env.R2_BUCKET_NAME || "";
  const reader = args.action === "publish" ? env.NOTION_PUBLISHER_TOKEN : env.NOTION_TOKEN || env.NOTION_PUBLISHER_TOKEN;
  const schemaChecked = Boolean(databaseId && reader && !args.offline);
  if (args.action === "publish" && (!databaseId || !env.NOTION_PUBLISHER_TOKEN)) throw new Error("Publish requires NOTION_DATABASE_ID and NOTION_PUBLISHER_TOKEN");
  const notion = request || createNotionClient(reader);
  let columns = previewProperties;
  if (schemaChecked) {
    const database = await notion("/databases/" + databaseId);
    columns = database.properties;
    if (!columns || typeof columns !== "object") throw new Error("Notion database has no readable schema");
  } else warnings.push("Offline preview: target metadata columns are unverified. Preview with Notion read access before publishing.");
  const properties = buildNotionProperties(meta, body, columns, warnings, date, env);
  const batches = planRequests({
    parent: { database_id: databaseId }, properties,
    ...(cover ? { cover: { type: "external", external: { url: cover } } } : {}),
  }, blocks, args.allowBatches);
  const manifest = {
    version: 1, databaseId, sourceId, date, bucket, accountId: env.CLOUDFLARE_ACCOUNT_ID || "", origin,
    contentSha256: sha256(bytes), payloadSha256: sha256(JSON.stringify(batches)), schemaChecked,
    allowBatches: Boolean(args.allowBatches), skipExternalProbe: Boolean(args.skipExternal),
    images: inventory,
  };
  if (preview) {
    const { posts } = await readPublisherState(args.state);
    const legacy = Object.hasOwn(posts, sourceId) && !posts[sourceId].databaseId ? posts[sourceId] : null;
    const existingRecord = posts[JSON.stringify([databaseId, sourceId])] || legacy;
    const blockCounts = {};
    for (const block of blocks) blockCounts[block.type] = (blockCounts[block.type] || 0) + 1;
    await checkManifestDestination(file);
    await writeAtomicJson(file, manifest);
    return {
      mode: "dry-run", sourceId, title: meta.title, category: meta.category, tags: meta.tags || [], excerpt: meta.excerpt,
      date, readTime: meta.read_time || estimateReadTime(body), coverUrl: cover || null, preparedImages: images,
      blockCount: blocks.length, blockCounts, existingRecord,
      atomicSingleRequest: batches.length === 1, warnings, manifestPath: file, manifest,
      uploadApproval: approval(manifest, "upload-only"), publishApproval: approval(manifest, "publish"),
    };
  }
  if (!isDeepStrictEqual(manifest, saved)) throw new Error("Publication differs from the approved manifest; preview and approve again");
  const mappedKeys = new Set(Object.keys(mapped).map(ref => prepared.get(ref).objectKey));
  if (!bucket && images.some(image => !mappedKeys.has(image.objectKey))) throw new Error("R2_BUCKET_NAME is required for direct uploads");
  const uploadAssets = async () => {
    const seen = new Set();
    for (const image of images) {
      if (seen.has(image.objectKey)) continue;
      seen.add(image.objectKey);
      if (!mappedKeys.has(image.objectKey)) {
        await upload(image, { accountId: manifest.accountId, bucketName: bucket, apiToken: env.CLOUDFLARE_R2_API_TOKEN });
      }
      await verify(image.publicUrl, classifyImage(image.publicUrl, origin));
    }
    if (args.action === "publish") {
      for (const url of remoteImages) {
        const kind = classifyImage(url, origin);
        if (kind === "external" && args.skipExternal) await verify(url, kind, { skipHttp: true });
        else await verify(url, kind);
      }
    }
  };
  if (args.action === "upload-only") {
    await uploadAssets();
    return { mode: "uploaded", images: inventory.filter(item => item.kind === "local"), imageMap: Object.fromEntries(images.map(item => [item.ref, item.publicUrl])) };
  }
  return publishPage({
    statePath: args.state, manifest, planHash: args.approve, batches,
    summary: { title: meta.title, category: meta.category, coverUrl: cover || null, imageCount: images.length },
    property: propertySchema(columns, env).source_id, request: notion, uploadAssets,
  });
}

if (isMain(import.meta)) {
  const argv = process.argv.slice(2);
  if (!argv.includes("--offline")) {
    await loadDotEnvFile(path.join(root, ".env.local"));
    await loadDotEnvFile(path.join(root, ".env"));
  }
  console.log(JSON.stringify(await runPublisher(argv), null, 2));
}
