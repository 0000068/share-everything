import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import sharp from "sharp";
import { createApiResponseRecorder, loadCommonJsModule } from "./harness.mjs";

const require = createRequire(import.meta.url);
const { createAsyncLimiter } = require("../../server/notion-config.js");
const { createConcurrencyGate } = require("../../server/request-guard.js");
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function checkLimiterHandoff() {
  for (const limit of [1, 4]) {
    const run = createAsyncLimiter(limit);
    let active = 0;
    let peak = 0;
    let release;
    const barrier = new Promise((resolve) => { release = resolve; });
    const started = [];
    const hold = async (id) => {
      active += 1;
      peak = Math.max(peak, active);
      started.push(id);
      await barrier;
      active -= 1;
      return id;
    };
    const first = run(async () => {});
    const occupied = Array.from({ length: limit - 1 }, (_, index) => run(() => hold(index)));
    const queued = run(() => hold("queued"));
    // This arrives after the first task completes but before the queued task's
    // continuation runs. The queued task must already own the released slot.
    const newcomer = Promise.resolve().then(() => run(() => hold("newcomer")));
    await tick();
    release();
    await Promise.all([first, ...occupied, queued, newcomer]);
    assert.equal(peak, limit, "handoff must reserve the permit before waking a queued caller");
    assert.ok(started.indexOf("queued") < started.indexOf("newcomer"), "new arrivals must not bypass the queue");
    await assert.rejects(run(() => { throw new Error("task failed"); }), /task failed/);
    assert.equal(await run(() => 42), 42, "task errors must release their permit");
  }
}

async function checkBoundedGate() {
  const gate = createConcurrencyGate(1, { maxQueued: 2 });
  const first = gate.tryAcquire();
  const abandoned = new AbortController();
  const waiting = gate.acquire({ signal: abandoned.signal });
  const survivor = gate.acquire();
  assert.equal(gate.activeCount, 1);
  assert.equal(gate.queuedCount, 2);
  assert.equal(await gate.acquire(), null, "queue overflow must fail without growing the queue");
  const reason = new Error("reader left");
  abandoned.abort(reason);
  await assert.rejects(waiting, (error) => error === reason);
  assert.equal(gate.queuedCount, 1, "cancelled work must be removed from the queue immediately");
  await assert.rejects(gate.acquire({ signal: abandoned.signal }), (error) => error === reason);
  assert.equal(gate.queuedCount, 1, "already-aborted requests must not consume queue capacity");
  first();
  first();
  assert.equal(gate.tryAcquire(), null, "handoff must reserve capacity and release must be idempotent");
  const releaseSurvivor = await survivor;
  assert.equal(gate.queuedCount, 0);
  releaseSurvivor();
  releaseSurvivor();
  assert.equal(gate.activeCount, 0);
  const immediate = createConcurrencyGate(1);
  immediate.tryAcquire();
  assert.equal(await immediate.acquire(), null, "the default gate must retain its no-queue policy");
}

async function checkCoverBurst() {
  const imageProxy = require("../../server/image-proxy.js");
  const body = await sharp({ create: { width: 32, height: 18, channels: 3, background: "#123456" } }).png().toBuffer();
  let release;
  let ready;
  let active = 0;
  let peak = 0;
  let loads = 0;
  const barrier = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { ready = resolve; });
  const handler = loadCommonJsModule("api/cover.js", [], {
    __moduleMocks: {
      "../server/image-proxy": {
        ...imageProxy,
        IMAGE_PROXY_TIMEOUT_MS: 5_000,
        normalizeSourceUrl: async (source) => new URL(source),
        fetchImageResponse: async () => {
          active += 1;
          loads += 1;
          peak = Math.max(peak, active);
          if (loads === 3) ready();
          await barrier;
          active -= 1;
          return new Response(body, { headers: { "content-type": "image/png" } });
        },
        readBoundedImageBuffer: async () => body,
      },
      "../server/image-source-policy": {
        IMAGE_PROXY_SIGNATURE_PARAMETER: "sig",
        authorizeImageSourceQuery: (query) => ({ ok: true, source: query.src }),
      },
      "../server/request-guard": {
        ...require("../../server/request-guard.js"),
        readPositiveIntegerEnv: (_, fallback) => fallback,
      },
    },
  });
  const requests = Array.from({ length: 9 }, (_, index) => {
    const query = { format: "webp", src: `https://assets.example.com/${index}.png`, sig: "fixture", w: "320" };
    const req = Object.assign(new EventEmitter(), { method: "GET", query, url: `/api/cover?${new URLSearchParams(query)}` });
    const res = Object.assign(new EventEmitter(), createApiResponseRecorder());
    return { req, res, pending: handler(req, res) };
  });
  await started;
  await tick();
  assert.equal(loads, 3, "queued covers must not allocate upstream work before admission");
  release();
  await Promise.all(requests.map(({ pending }) => pending));
  assert.equal(peak, 3, "handling a whole page must retain the three-request resource limit");
  assert.equal(loads, 9);
  for (const { req, res } of requests) {
    assert.equal(res.statusCode, 200, "all nine first-page covers must succeed under the default limits");
    assert.equal((await sharp(res.textBody).metadata()).format, "webp");
    assert.equal(req.listenerCount("aborted"), 0);
    assert.equal(res.listenerCount("close"), 0);
  }
}

async function checkLimiterAbort() {
  const run = createAsyncLimiter(1);
  let releaseFirst;
  const barrier = new Promise((resolve) => { releaseFirst = resolve; });
  let secondStarted = false;
  const first = run(async () => {
    await barrier;
    return "first";
  });
  const abortController = new AbortController();
  const reason = new Error("caller timed out");
  const queued = run(() => {
    secondStarted = true;
    return "second";
  }, { signal: abortController.signal });
  const queuedDefaultReason = new EventEmitter();
  const fakeSignal = {
    aborted: false,
    reason: undefined,
    addEventListener(event, handler) { queuedDefaultReason.once(event, handler); },
    removeEventListener(event, handler) { queuedDefaultReason.off(event, handler); },
  };
  const queuedFallback = run(() => "never", { signal: fakeSignal });
  const survivor = run(() => "survived");

  await assert.rejects(
    run(() => "never", { signal: { aborted: true, reason: undefined } }),
    (error) => error instanceof Error && error.name === "AbortError",
    "already-aborted signal with undefined reason must reject with AbortError",
  );

  abortController.abort(reason);
  await assert.rejects(
    queued,
    (error) => error === reason,
    "queued limiter waiter must reject immediately when aborted before active work finishes",
  );
  fakeSignal.aborted = true;
  queuedDefaultReason.emit("abort");
  await assert.rejects(
    queuedFallback,
    (error) => error instanceof Error && error.name === "AbortError",
    "queued limiter waiter aborted with undefined reason must reject with AbortError",
  );
  assert.equal(secondStarted, false, "aborted queued task must never execute");

  releaseFirst();
  assert.equal(await first, "first");
  assert.equal(await survivor, "survived", "surviving queued tasks must still run after aborted waiters are removed");
  assert.equal(await run(() => "after"), "after", "aborted waiters must not leak concurrency slots");
}

async function checkBlockServiceAbortPropagation() {
  let releaseFirst;
  const firstBarrier = new Promise((resolve) => { releaseFirst = resolve; });
  let firstStarted;
  const firstStartedPromise = new Promise((resolve) => { firstStarted = resolve; });
  const requestedPaths = [];
  const blockService = loadCommonJsModule("server/block-service.js", [], {
    process: { ...process, env: { ...process.env, NOTION_BLOCK_CHILD_CONCURRENCY: "1" } },
    __moduleMocks: {
      "./notion-client": {
        ...require("../../server/notion-client.js"),
        requestNotionJson: async (requestPath) => {
          requestedPaths.push(requestPath);
          if (requestedPaths.length === 1) {
            firstStarted();
            await firstBarrier;
          }
          return { results: [], has_more: false, next_cursor: null };
        },
      },
    },
  });
  const firstFetch = blockService.fetchAllBlockChildren("block-1");
  await firstStartedPromise;
  const abortController = new AbortController();
  const reason = new Error("block fetch aborted while queued");
  const secondFetch = blockService.fetchAllBlockChildren("block-2", 0, undefined, {
    signal: abortController.signal,
  });
  await tick();
  abortController.abort(reason);
  await assert.rejects(
    secondFetch,
    (error) => error === reason,
    "fetchAllBlockChildren must forward requestOptions.signal to the shared concurrency limiter",
  );
  releaseFirst();
  await firstFetch;
  assert.equal(requestedPaths.length, 1, "aborted queued block fetch must not reach Notion API");
}

async function checkBlockServiceSkipsChildContainers() {
  const requestedPaths = [];
  const blockService = loadCommonJsModule("server/block-service.js", [], {
    __moduleMocks: {
      "./notion-client": {
        ...require("../../server/notion-client.js"),
        requestNotionJson: async (requestPath) => {
          requestedPaths.push(requestPath);
          if (requestedPaths.length === 1) {
            return {
              results: [
                { id: "child-page-1", type: "child_page", has_children: true, child_page: { title: "Subpage" } },
                { id: "child-db-1", type: "child_database", has_children: true, child_database: { title: "Subdb" } },
                { id: "toggle-1", type: "toggle", has_children: true, toggle: { rich_text: [] } },
              ],
              has_more: false,
              next_cursor: null,
            };
          }
          return { results: [], has_more: false, next_cursor: null };
        },
      },
    },
  });
  const blocks = await blockService.fetchAllBlockChildren("root-page");
  assert.equal(blocks.length, 3);
  assert.equal(
    requestedPaths.some((p) => p.includes("child-page-1") || p.includes("child-db-1")),
    false,
    "fetchAllBlockChildren must not recurse into child_page or child_database containers",
  );
  assert.equal(
    requestedPaths.some((p) => p.includes("toggle-1")),
    true,
    "fetchAllBlockChildren should still recurse into normal content blocks like toggle",
  );

  const budgetBlockService = loadCommonJsModule("server/block-service.js", [], {
    process: { ...process, env: { ...process.env, NOTION_BLOCK_TOTAL_LIMIT: "2" } },
    __moduleMocks: {
      "./notion-client": {
        ...require("../../server/notion-client.js"),
        requestNotionJson: async () => ({
          results: [
            { id: "para-1", type: "paragraph", has_children: false, paragraph: { rich_text: [] } },
            { id: "child-db-boundary", type: "child_database", has_children: true, child_database: { title: "Subdb" } },
          ],
          has_more: false,
          next_cursor: null,
        }),
      },
    },
  });
  const boundaryBlocks = await budgetBlockService.fetchAllBlockChildren("root-boundary");
  assert.equal(
    boundaryBlocks.length,
    2,
    "child_database at block budget boundary must not trigger a false notion_content_incomplete error",
  );
}

export async function runConcurrencyChecks() {
  await checkLimiterHandoff();
  await checkLimiterAbort();
  await checkBlockServiceAbortPropagation();
  await checkBlockServiceSkipsChildContainers();
  await checkBoundedGate();
  await checkCoverBurst();
}
