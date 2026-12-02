import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runPublisher } from "../publisher/publish.mjs";
import { createNotionClient, planRequests } from "../publisher/notion-write.mjs";
import { classifyImage, uploadImage, verifyImage } from "../publisher/publication-images.mjs";
import { readPublisherState, saveReceipt, withPublicationLock } from "../publisher/publisher-state.mjs";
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
    if (method === "PATCH" && body.archived) { page.archived = true; return {}; }
    if (method === "GET") return { id, parent: { database_id: page.databaseId }, archived: page.archived };
    throw new Error("Unexpected fixture request " + endpoint);
  }
  return { pages, calls, columns, hooks, request };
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
  const priorCategory = process.env.NOTION_CATEGORY_PROPERTY_NAMES;
  process.env.NOTION_CATEGORY_PROPERTY_NAMES = "Topic";
  try {
    const plan = await preview();
    const entry = plan.manifest.images[0];
    assert.equal(entry.ref, "./diagram.png");
    assert.equal(entry.publicUrl, env.R2_PUBLIC_ORIGIN + "/" + entry.objectKey);
    assert.equal(entry.objectKey, "images/v1/" + entry.sha256 + ".webp");
    const object = plan.preparedImages[0];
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
    env.R2_BUCKET_NAME = "fixture";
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
    if (priorCategory === undefined) delete process.env.NOTION_CATEGORY_PROPERTY_NAMES;
    else process.env.NOTION_CATEGORY_PROPERTY_NAMES = priorCategory;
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
  await fs.writeFile(legacyPath, JSON.stringify({ posts: { concurrent: { pageId: prior.id, sourceId: "concurrent" } } }));
  assert.equal((await runPublisher([...basic, "--state", legacyPath, "--publish", "--approve", race.publishApproval], services)).mode, "skipped-already-published");
  const separate = path.join(fixtureDir, "merge.json");
  await Promise.all(["one", "two"].map(sourceId => saveReceipt(separate, sourceId, { sourceId, pageId: "c".repeat(32) })));
  assert.deepEqual(Object.keys((await readPublisherState(separate)).posts).sort(), ["one", "two"]);
  const lockModule = new URL("../publisher/publisher-state.mjs", import.meta.url).href;
  const crashScript = "import { withPublicationLock } from " + JSON.stringify(lockModule)
    + "; await withPublicationLock(process.argv[1], 'crash', () => process.exit(0));";
  execFileSync(process.execPath, ["--input-type=module", "-e", crashScript, separate], { timeout: 5000 });
  assert.equal(await withPublicationLock(separate, "crash", () => "recovered"), "recovered");

  await write("lost-response", "Simple article");
  const lost = await preview();
  api.hooks.afterCreate = () => { throw new Error("response lost"); };
  await assert.rejects(() => publish(lost), /response lost/);
  delete api.hooks.afterCreate;
  assert.equal((await publish(lost)).mode, "published");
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
  await publish(committed);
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
  await write("rollback", longBody);
  const rollback = await preview("--allow-batches");
  api.hooks.beforeAppend = () => { throw Object.assign(new Error("rejected append"), { status: 400 }); };
  await assert.rejects(() => publish(rollback, "--allow-batches"), /rejected append/);
  assert.equal(api.pages.at(-1).archived, true);
  await assert.rejects(() => publish(rollback, "--allow-batches"), /reconciliation/);
  delete api.hooks.beforeAppend;

  const count = uploads.length;
  await write("over-budget", picture + "\n\n" + Array(10).fill("文".repeat(18_000)).join("\n\n"));
  await assert.rejects(() => preview(), /500 KB/);
  await assert.rejects(() => publish(rollback), /500 KB/);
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
