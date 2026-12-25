import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { runPublisher } from "../publisher/publish.mjs";
import { createNotionClient, planRequests } from "../publisher/notion-write.mjs";
import { classifyImage, uploadImage, verifyImage } from "../publisher/publication-images.mjs";
import { readPublisherState, saveReceipt, sha256, withPublicationLock, writeAtomicJson } from "../publisher/publisher-state.mjs";
import { parseInlineRichText } from "../publisher/markdown-to-notion.mjs";

function notionFixture() {
  const pages = [];
  const calls = [];
  const columns = { Name: { type: "title" }, SourceId: { type: "rich_text" }, Topic: { type: "select" } };
  const hooks = {};
  async function request(endpoint, method = "GET", body) {
    calls.push({ endpoint, method, body });
    if (endpoint.endsWith("/query")) {
      const source = body.filter.rich_text.equals;
      return { results: pages.filter(p => p.source === source && !p.archived && endpoint.includes(p.databaseId)), has_more: false };
    }
    if (endpoint.startsWith("/databases/")) return { properties: columns };
    if (method === "POST" && endpoint === "/pages") {
      await hooks.beforeCreate?.();
      const id = (pages.length + 1).toString(16).padStart(32, "0");
      const page = { id, source: body.properties.SourceId?.rich_text[0].text.content, databaseId: body.parent.database_id, blocks: [...body.children] };
      pages.push(page);
      await hooks.afterCreate?.(id);
      return { id, url: "https://notion.example.test/" + id };
    }
    const id = endpoint.split("/")[2];
    const page = pages.find(p => p.id === id);
    if (!page) throw new Error("Unexpected fixture request " + endpoint);
    if (endpoint.includes("/children") && method === "PATCH") {
      await hooks.beforeAppend?.();
      page.blocks.push(...body.children);
      await hooks.afterAppend?.();
      return { results: [] };
    }
    if (endpoint.includes("/children?") && method === "GET") {
      const start = Number(new URLSearchParams(endpoint.split("?")[1]).get("start_cursor") || 0);
      const end = start + 100;
      return { results: page.blocks.slice(start, end), has_more: end < page.blocks.length, next_cursor: String(end) };
    }
    if (method === "PATCH" && body.archived) {
      await hooks.beforeArchive?.();
      page.archived = true;
      return {};
    }
    if (method === "GET") return { id, url: "https://notion.example.test/" + id, parent: { database_id: page.databaseId }, archived: page.archived };
    throw new Error("Unexpected fixture request " + endpoint);
  }
  return { pages, calls, columns, hooks, request };
}

async function checkDestinations(assert, fixtureDir, draft, preview) {
  const alias = path.join(fixtureDir, "alias");
  const kind = process.platform === "win32" ? "junction" : "dir";
  await fs.symlink(path.dirname(draft), alias, kind);
  const content = await fs.readFile(draft);
  const hardLink = path.join(fixtureDir, "hard-link.md");
  await fs.link(draft, hardLink);
  const aliases = [path.join(alias, path.basename(draft))];
  if (process.platform === "win32") aliases.push(path.join(alias, "ARTICLE.MD"));
  for (const file of [draft, ...aliases, hardLink, path.join(alias, "diagram.png")]) {
    await assert.rejects(() => preview("--manifest", file), /separate/);
  }
  assert.deepEqual(await fs.readFile(draft), content);
  const other = path.join(alias, "other.json");
  await fs.writeFile(other, "{}");
  await assert.rejects(() => preview("--manifest", other), /non-manifest/);
  await assert.rejects(() => preview("--image-map", other, "--manifest", path.join(path.dirname(draft), "other.json")), /separate/);
  assert.equal(await fs.readFile(other, "utf8"), "{}");
  await assert.rejects(() => preview("--manifest", path.join(alias, "new", "ledger"),
    "--state", path.join(path.dirname(draft), "new", "ledger")), /separate/);
  // Check default selection without writing into the workspace's private manifest directory.
  const expected = sha256(await fs.realpath(draft)) + ".json";
  for (const file of [draft, ...aliases]) {
    await assert.rejects(() => runPublisher(["--file", file, "--upload-only"], { env: {} }),
      err => err.code === "ENOENT" && path.basename(err.path) === expected);
  }
  const cli = path.join(fixtureDir, "publisher-cli");
  await fs.symlink(fileURLToPath(new URL("../publisher/", import.meta.url)), cli, kind);
  assert.throws(() => execFileSync(process.execPath, [path.join(cli, "image-prep.mjs")],
    { stdio: "pipe", timeout: 5000 }), error => error.status === 1 && /Usage:.*image-prep/.test(error.stderr));
  assert.throws(() => execFileSync(process.execPath, [path.join(cli, "publish.mjs"), "--offline"],
    { stdio: "pipe", timeout: 5000 }), error => error.status === 1 && /provide --file/.test(error.stderr));
}

async function checkAtomicState(assert, fixtureDir) {
  const target = path.join(fixtureDir, "atomic.json");
  await writeAtomicJson(target, { original: true });
  const { rename, rm } = fs;
  let attempts = 0;
  try {
    fs.rename = async (src, dest) => {
      if (dest === target && ++attempts < 3) throw Object.assign(new Error("busy target"), { code: "EBUSY" });
      return rename(src, dest);
    };
    if (process.platform === "win32") {
      await writeAtomicJson(target, { retried: true });
      assert.equal(attempts, 3);
    }
    const before = await fs.readFile(target);
    fs.rename = async (src, dest) => {
      if (dest === target) throw new Error("replace failed");
      return rename(src, dest);
    };
    fs.rm = async (file, ...args) => {
      if (typeof file === "string" && file.startsWith(target + ".")) throw new Error("remove failed");
      return rm(file, ...args);
    };
    await assert.rejects(() => writeAtomicJson(target, {}), err => err instanceof AggregateError
      && err.cause.message === "replace failed" && err.errors[1].message === "remove failed");
    assert.deepEqual(await fs.readFile(target), before);
  } finally {
    Object.assign(fs, { rename, rm });
  }
}

async function checkLockRecovery(assert, fixtureDir) {
  const separate = path.join(fixtureDir, "merge.json");
  await Promise.all(["one", "two"].map(sourceId => saveReceipt(separate, sourceId, { sourceId, pageId: "c".repeat(32) })));
  assert.deepEqual(Object.keys((await readPublisherState(separate)).posts).sort(), ["one", "two"]);
  const lockModule = new URL("../publisher/publisher-state.mjs", import.meta.url).href;
  const crashScript = "import { withPublicationLock } from " + JSON.stringify(lockModule)
    + "; await withPublicationLock(process.argv[1], 'crash', () => process.exit(0));";
  execFileSync(process.execPath, ["--input-type=module", "-e", crashScript, separate], { timeout: 5000 });
  const lock = separate + "." + sha256("crash") + ".lock";
  const stale = await fs.readFile(lock);
  assert.equal(await withPublicationLock(separate, "crash", () => "recovered"), "recovered");
  await fs.writeFile(lock, stale);
  const live = JSON.stringify({ host: os.hostname(), pid: process.pid });
  await fs.writeFile(lock + ".reap", live);
  await assert.rejects(() => withPublicationLock(separate, "crash", () => assert.fail()), /lock is held/);
  assert.equal(await fs.readFile(lock + ".reap", "utf8"), live);
  await fs.writeFile(lock + ".reap", stale);
  let active = false;
  const contenders = await Promise.allSettled(Array.from({ length: 8 }, () => withPublicationLock(separate, "crash", async () => {
    assert.equal(active, false);
    active = true;
    await assert.rejects(() => withPublicationLock(separate, "crash", () => assert.fail()), /lock is held/);
    assert.equal(JSON.parse(await fs.readFile(lock, "utf8")).pid, process.pid);
    active = false;
  })));
  assert(contenders.some(result => result.status === "fulfilled"));
  for (const result of contenders) if (result.status === "rejected") assert.match(result.reason.message, /lock is held/);
  assert.equal(await withPublicationLock(separate, "crash", () => "reusable"), "reusable");
  await assert.rejects(() => withPublicationLock(separate, "crash", async () => {
    await fs.unlink(lock);
    await fs.writeFile(lock, live, { flag: "wx" });
  }), /ownership changed/);
  assert.equal(await fs.readFile(lock, "utf8"), live);
}

export async function runPublicationWorkflowChecks({ assert, fixtureDir, pngBuffer }) {
  const draftDir = path.join(fixtureDir, "drafts");
  await fs.mkdir(draftDir);
  const draft = path.join(draftDir, "article.md");
  const state = path.join(fixtureDir, "receipts.json");
  const manifest = path.join(fixtureDir, "plan.json");
  const imgMap = path.join(fixtureDir, "map.json");
  await fs.writeFile(path.join(draftDir, "diagram.png"), pngBuffer);
  const basic = ["--file", draft, "--state", state, "--manifest", manifest, "--assets-dir", path.join(fixtureDir, "prepared")];
  const env = { SITE_URL: "https://site.example.test", NOTION_DATABASE_ID: "a".repeat(32),
    NOTION_PUBLISHER_TOKEN: "fixture-only", R2_PUBLIC_ORIGIN: "https://media.example.test", R2_BUCKET_NAME: "fixture" };
  const api = notionFixture();
  const uploads = [], probes = [];
  const services = { env, request: api.request, upload: async item => { uploads.push(item); }, verify: async (...args) => { probes.push(args); } };
  const write = (source, body, meta = "") => fs.writeFile(draft, "---\ntitle: Fixture\nsource_id: " + source + "\n" + meta + "---\n\n" + body);
  const run = (...args) => runPublisher([...basic, ...args], services);
  const preview = (...args) => run("--dry-run", ...args);
  const publish = (plan, ...args) => run("--publish", "--approve", plan.publishApproval, ...args);
  const picture = "![Diagram](./diagram.png)";
  await write("first", picture, "category: Notes\ntags: [One]\n");
  await checkDestinations(assert, fixtureDir, draft, preview);
  const blankSite = await runPublisher([...basic, "--dry-run", "--offline"], { env: { SITE_URL: "   " } });
  assert.equal(blankSite.mode, "dry-run", "blank SITE_URL must use the configured site origin");
  await checkAtomicState(assert, fixtureDir);
  env.NOTION_CATEGORY_PROPERTY_NAMES = "Topic";
  try {
    const plan = await preview();
    const entry = plan.manifest.images[0];
    assert.equal(entry.ref, "./diagram.png");
    assert.equal(entry.publicUrl, env.R2_PUBLIC_ORIGIN + "/" + entry.objectKey);
    assert.equal(entry.objectKey, "images/v1/" + entry.sha256 + ".webp");
    const object = plan.preparedImages[0];
    const conflictingAssets = path.join(fixtureDir, "conflicting-assets");
    const occupied = path.join(conflictingAssets, entry.objectKey);
    await fs.mkdir(path.dirname(occupied), { recursive: true });
    await fs.link(draft, occupied);
    const originalDraft = await fs.readFile(draft);
    await assert.rejects(() => preview("--assets-dir", conflictingAssets), /Refusing to overwrite/);
    assert.deepEqual(await fs.readFile(draft), originalDraft);
    const credentials = { apiToken: "fixture", accountId: "fixture", bucketName: "fixture" };
    const methods = [];
    const registry = async (url, opts) => {
      methods.push(opts.method || "GET");
      if (opts.method === "PUT") {
        assert.equal(opts.headers["Content-Type"], "image/webp");
        return Response.json({ success: true });
      }
      assert.equal(new URL(url).searchParams.get("prefix"), entry.objectKey);
      return Response.json({ success: true, result: methods.includes("PUT") ? [{ key: entry.objectKey, size: String(object.outputBytes) }] : [] });
    };
    await uploadImage(object, credentials, registry);
    await uploadImage(object, credentials, registry);
    assert.deepEqual(methods, ["GET", "PUT", "GET"]);
    for (const invalid of [{ accountId: ".." }, { bucketName: ".." }, { bucketName: "foo/bar" }]) {
      await assert.rejects(() => uploadImage(object, { ...credentials, ...invalid }, registry), /Invalid R2/);
    }
    await assert.rejects(() => uploadImage({ ...object, objectKey: "../file" }, credentials, registry), /Invalid R2/);
    assert.equal(methods.length, 3);
    await assert.rejects(() => uploadImage(object, credentials, async () => Response.json({
      success: true, result: [{ key: entry.objectKey, size: 0 }],
    })), /length differs/);
    assert.equal(plan.manifest.databaseId, env.NOTION_DATABASE_ID);
    assert.equal(plan.manifest.bucket, "fixture");
    assert.match(plan.warnings.join(" "), /tags/);
    assert.doesNotMatch(plan.warnings.join(" "), /category/);
    assert.equal(uploads.length + api.pages.length, 0);
    await assert.rejects(() => run("--publish"), /approval/);
    await assert.rejects(() => run("--publish", "--approve", plan.uploadApproval), /approval/);
    await run("--upload-only", "--approve", plan.uploadApproval);
    assert.equal(api.pages.length, 0);
    assert.equal(uploads.length, 1);
    await fs.writeFile(imgMap, JSON.stringify({ "./diagram.png": env.R2_PUBLIC_ORIGIN + "/old.webp" }));
    await assert.rejects(() => publish(plan, "--image-map", imgMap), /map differs/);
    await fs.writeFile(imgMap, JSON.stringify({ "./diagram.png": "https://other.example.test/" + entry.objectKey }));
    await assert.rejects(() => publish(plan, "--image-map", imgMap), /map differs/);
    const imagePath = path.join(draftDir, "diagram.png");
    const before = await fs.readFile(imagePath);
    const { default: sharp } = await import("sharp");
    await fs.writeFile(imagePath, await sharp(before).negate().png().toBuffer());
    await assert.rejects(() => publish(plan), /approved manifest/);
    await fs.writeFile(imagePath, before);
    await fs.appendFile(draft, "\nChanged.");
    await assert.rejects(() => publish(plan), /approved manifest/);
    await write("first", picture, "category: Notes\ntags: [One]\n");
    await fs.writeFile(imgMap, JSON.stringify({ "./diagram.png": entry.publicUrl }));
    env.R2_BUCKET_NAME = "other-bucket";
    await assert.rejects(() => publish(plan), /approved manifest/);
    delete env.R2_BUCKET_NAME;
    const mapped = await preview();
    await assert.rejects(() => run("--upload-only", "--approve", mapped.uploadApproval), /R2_BUCKET_NAME/);
    const result = await run("--upload-only", "--approve", mapped.uploadApproval, "--image-map", imgMap);
    assert.equal(result.mode, "uploaded");
    assert.deepEqual(probes.at(-1), [entry.publicUrl, "r2"]);
    env.R2_BUCKET_NAME = "fixture";
    await preview();
    assert.equal((await publish(plan, "--image-map", imgMap)).mode, "published");
    assert.equal(uploads.length, 1);
    assert.deepEqual(probes.at(-1), [entry.publicUrl, "r2"]);
    const created = api.calls.find(c => c.endpoint === "/pages").body;
    assert.equal(created.properties.Topic.select.name, "Notes");
    assert.equal((await publish(plan)).mode, "skipped-already-published");
    assert.equal((await runPublisher([...basic, "--state", path.join(fixtureDir, "new-device.json"), "--publish", "--approve", plan.publishApproval], services)).mode, "skipped-existing-remote");
    assert.equal(api.pages.length, 1);
    api.pages.push({ ...api.pages[0], id: "d".repeat(32) });
    await assert.rejects(() => publish(plan), /Multiple Notion pages/);
    api.pages.pop();
    delete api.columns.Topic;
    await assert.rejects(() => publish(plan), /approved manifest/);
    api.columns.Topic = { type: "select" };
    env.NOTION_DATABASE_ID = "b".repeat(32);
    await assert.rejects(() => publish(plan), /approved manifest/);
    const other = await preview();
    await publish(other);
    assert.equal(api.pages.length, 2);
    env.NOTION_DATABASE_ID = "a".repeat(32);
  } finally {
    delete env.NOTION_CATEGORY_PROPERTY_NAMES;
  }

  await write("concurrent", "Text");
  const race = await preview();
  let entered, release;
  const inside = new Promise(resolve => { entered = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  api.hooks.beforeCreate = async () => { entered(); await barrier; };
  const first = publish(race);
  await inside;
  try { await assert.rejects(() => publish(race), /lock is held/); }
  finally { release(); }
  await first;
  delete api.hooks.beforeCreate;
  assert.equal(api.pages.filter(p => p.source === "concurrent").length, 1);
  const copyOfState = await fs.readFile(state);
  for (const invalid of ["{", "null", '{"posts":[]}', '{"posts":{"broken":{}}}']) {
    await fs.writeFile(state, invalid);
    await assert.rejects(() => publish(race));
    assert.equal(await fs.readFile(state, "utf8"), invalid);
  }
  await assert.rejects(() => readPublisherState(draftDir));
  await fs.writeFile(state, copyOfState);
  const legacyPath = path.join(fixtureDir, "legacy.json");
  const prior = api.pages.find(p => p.source === "concurrent");
  const migrate = () => publish(race, "--state", legacyPath);
  prior.id = "ab".repeat(16);
  const legacy = { pageId: "ABABABAB-ABAB-ABAB-ABAB-ABABABABABAB", sourceId: "concurrent" };
  const scopedKey = JSON.stringify([env.NOTION_DATABASE_ID, "concurrent"]);
  await fs.writeFile(legacyPath, JSON.stringify({ posts: { concurrent: legacy } }));
  assert.equal((await migrate()).mode, "skipped-already-published");
  const migrated = JSON.parse(await fs.readFile(legacyPath, "utf8"));
  assert.deepEqual(Object.keys(migrated.posts), [scopedKey]);
  assert.equal(migrated.posts[scopedKey].pageId, prior.id);
  migrated.posts.concurrent = legacy;
  migrated.posts[scopedKey].pageId = legacy.pageId;
  await fs.writeFile(legacyPath, JSON.stringify(migrated));
  assert.equal((await migrate()).existingRecord.pageId, prior.id);
  assert.deepEqual(Object.keys((await readPublisherState(legacyPath)).posts), [scopedKey]);
  const conflict = JSON.stringify({ posts: { concurrent: { ...legacy, pageId: api.pages[0].id } } });
  await fs.writeFile(legacyPath, conflict);
  await assert.rejects(migrate, /conflicts/);
  assert.equal(await fs.readFile(legacyPath, "utf8"), conflict);
  await checkLockRecovery(assert, fixtureDir);

  await write("lost-response", "Simple article");
  const lost = await preview();
  api.hooks.afterCreate = () => { throw new Error("response lost"); };
  await assert.rejects(() => publish(lost), /response lost/);
  delete api.hooks.afterCreate;
  const recovered = await publish(lost);
  assert.equal(recovered.mode, "published");
  assert.equal(recovered.receipt.notionUrl, "https://notion.example.test/" + recovered.receipt.pageId);
  assert.equal(api.pages.filter(p => p.source === "lost-response").length, 1);
  delete api.columns.SourceId;
  await write("committed-id", "Simple article");
  const committed = await preview();
  api.hooks.afterCreate = committedId => { throw Object.assign(new Error("saved"), { committedId, status: 503 }); };
  await assert.rejects(() => publish(committed), /saved/);
  delete api.hooks.afterCreate;
  const beforeResume = api.pages.length;
  api.pages.at(-1).databaseId = "b".repeat(32);
  await assert.rejects(() => publish(committed), /moved or archived/);
  api.pages.at(-1).databaseId = env.NOTION_DATABASE_ID;
  assert.equal((await publish(committed)).receipt.notionUrl, "https://notion.example.test/" + api.pages.at(-1).id);
  assert.equal(api.pages.length, beforeResume);
  await write("uncertain", "Simple article");
  const uncertain = await preview();
  api.hooks.afterCreate = () => { throw new Error("timeout"); };
  await assert.rejects(() => publish(uncertain), /timeout/);
  delete api.hooks.afterCreate;
  await assert.rejects(() => publish(uncertain), /Uncertain page creation/);
  assert.equal(api.pages.length, beforeResume + 1);
  api.columns.SourceId = { type: "rich_text" };
  api.columns["Source ID"] = { type: "rich_text" };
  await assert.rejects(() => preview(), /one rich-text SourceId/);
  delete api.columns["Source ID"];
  api.columns.SourceId.type = "number";
  await assert.rejects(() => preview(), /one rich-text SourceId/);
  api.columns.SourceId.type = "rich_text";

  const longBody = Array.from({ length: 101 }, (_, i) => "Paragraph " + i).join("\n\n");
  await write("batched", longBody);
  await assert.rejects(() => preview(), /100 blocks/);
  const batched = await preview("--allow-batches");
  assert.equal(batched.atomicSingleRequest, false);
  await assert.rejects(() => publish(batched), /100 blocks/);
  api.hooks.afterAppend = () => { throw Object.assign(new Error("append outcome lost"), { status: 503 }); };
  await assert.rejects(() => publish(batched, "--allow-batches"), /append outcome lost/);
  delete api.hooks.afterAppend;
  const resumed = await publish(batched, "--allow-batches");
  assert.equal(resumed.receipt.status, "completed");
  assert.equal(api.pages.find(p => p.source === "batched").blocks.length, 101);
  assert.equal(api.calls.filter(c => c.endpoint.endsWith("/children") && c.method === "PATCH").length, 1);
  await write("ambiguous-append", longBody);
  const ambiguous = await preview("--allow-batches");
  api.hooks.beforeAppend = () => { throw new Error("append timeout"); };
  await assert.rejects(() => publish(ambiguous, "--allow-batches"), /append timeout/);
  delete api.hooks.beforeAppend;
  await assert.rejects(() => publish(ambiguous, "--allow-batches"), /Unconfirmed append/);
  assert.equal(api.pages.at(-1).blocks.length, 100);
  assert.equal(api.calls.filter(c => c.endpoint.endsWith("/children") && c.method === "PATCH").length, 2);
  await write("rollback", longBody);
  const rollback = await preview("--allow-batches");
  api.hooks.beforeAppend = () => { throw Object.assign(new Error("rejected append"), { status: 400 }); };
  await assert.rejects(() => publish(rollback, "--allow-batches"), /rejected append/);
  assert.equal(api.pages.at(-1).archived, true);
  await assert.rejects(() => publish(rollback, "--allow-batches"), /reconciliation/);
  await write("rollback-failed", longBody);
  const failed = await preview("--allow-batches");
  api.hooks.beforeArchive = () => { throw new Error("archive failed"); };
  await assert.rejects(() => publish(failed, "--allow-batches"), error => error instanceof AggregateError
    && error.cause.message === "rejected append" && /rejected append.*archive failed/.test(error.message));
  await assert.rejects(() => publish(failed, "--allow-batches"), /reconciliation/);
  delete api.hooks.beforeArchive;
  delete api.hooks.beforeAppend;

  const count = uploads.length;
  await write("over-budget", picture + "\n\n" + Array(10).fill("文".repeat(18_000)).join("\n\n"));
  await assert.rejects(() => preview(), /500 KB/);
  await assert.rejects(() => publish(failed), /500 KB/);
  const split = await preview("--allow-batches");
  assert.equal(split.atomicSingleRequest, false);
  assert.equal(uploads.length, count);
  assert.throws(() => planRequests({ properties: { title: "文".repeat(170_000) } }, [], false), /500 KB/);
  const unicode = "a".repeat(1899) + "😀" + "b";
  const parts = parseInlineRichText(unicode).map(x => x.text.content);
  assert(parts.every(s => s.isWellFormed() && s.length <= 1900));
  assert.equal(parts.join(""), unicode);

  await write("examples", "$$\n![Example](./missing.png)\n$$\n\nInline `![Example](./missing.png)`.");
  const examples = await preview();
  assert.deepEqual(examples.preparedImages, []);
  assert.deepEqual(examples.warnings, []);
  await write("outside", "![Outside](../sample.png)");
  await fs.writeFile(path.join(fixtureDir, "sample.png"), pngBuffer);
  await assert.rejects(() => preview(), /outside/);
  await fs.mkdir(path.join(fixtureDir, "outside"));
  await fs.writeFile(path.join(fixtureDir, "outside", "sample.png"), pngBuffer);
  await fs.symlink(path.join(fixtureDir, "outside"), path.join(draftDir, "link"), process.platform === "win32" ? "junction" : "dir");
  await write("outside-link", "![Link](./link/sample.png)");
  await assert.rejects(() => preview(), /outside/);

  const r2 = env.R2_PUBLIC_ORIGIN + "/images/v1/" + "a".repeat(64) + ".webp";
  const external = "https://external.example.test/photo.jpg";
  await write("hosted", "![Managed](" + r2 + ")\n\n![External](" + external + ")");
  const hosted = await preview("--skip-image-verify");
  assert.deepEqual(hosted.manifest.images.map(i => [i.kind, i.sha256, i.objectKey, i.publicUrl]), [
    ["r2", "a".repeat(64), "images/v1/" + "a".repeat(64) + ".webp", r2], ["external", null, null, external],
  ]);
  const lastProbe = probes.length;
  await publish(hosted, "--skip-image-verify");
  assert.deepEqual(probes.slice(lastProbe), [[r2, "r2"], [external, "external", { skipHttp: true }]]);
  for (const url of [r2 + "?v=1", r2.replace("v1", "v2"), r2 + "#fragment"]) assert.throws(() => classifyImage(url, env.R2_PUBLIC_ORIGIN));
  for (const [status, type] of [[201, "image/webp"], [200, "image/png"], [302, "image/webp"]]) {
    await assert.rejects(() => verifyImage(r2, "r2", { fetchImpl: async (url, opts) => {
      assert.equal(url, r2);
      assert.equal(opts.redirect, "error");
      return new Response(null, { status, headers: { "content-type": type } });
    } }), /verification failed/);
  }
  const methods = [];
  await verifyImage("https://external.example.test/photo", "external", { probe: async (url, method, signal) => {
    methods.push(method);
    assert(signal instanceof AbortSignal);
    return new Response(null, { status: method === "HEAD" ? 405 : 200, headers: { "content-type": "image/jpeg" } });
  } });
  assert.deepEqual(methods, ["HEAD", "GET"]);
  for (const type of ["image/svg+xml", "image/not-a-raster"]) {
    await assert.rejects(() => verifyImage(external, "external", {
      probe: async () => new Response(null, { headers: { "content-type": type } }),
    }), /verification failed/);
  }
  await verifyImage(external, "external", {
    probe: async () => new Response(null, { headers: { "content-type": "Image/X-Png; charset=utf-8" } }),
  });
  await assert.rejects(() => verifyImage("https://localhost/image", "external"), /public HTTPS destination/);
  await assert.rejects(() => verifyImage("https://localhost/image", "external", { skipHttp: true }), /public HTTPS destination/);

  const waits = [];
  let tries = 0;
  const notify = createNotionClient("fixture", {
    fetchImpl: async () => { tries++; return new Response(null, { status: 429, headers: { "retry-after": "60" } }); },
    wait: async ms => waits.push(ms), waitBudgetMs: 65_000,
  });
  await assert.rejects(() => notify("/pages"), /retry after 60 seconds/);
  assert.deepEqual(waits, [60_000]);
  assert.equal(tries, 2);
  const committedClient = createNotionClient("fixture", { fetchImpl: async () => Response.json({
    code: "service_unavailable", additional_data: { committed_resource_id: "d".repeat(32) },
  }, { status: 503 }) });
  await assert.rejects(() => committedClient("/pages", "POST", {}), err => err.status === 503 && err.committedId === "d".repeat(32));
}
