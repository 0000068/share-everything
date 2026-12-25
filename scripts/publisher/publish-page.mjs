import { lookupSource, pageIdOf, compactId } from "./notion-write.mjs";
import { readPublisherState, rethrowAfter, saveReceipt, withPublicationLock } from "./publisher-state.mjs";

async function listChildren(request, id, limit) {
  const blocks = [];
  const cursors = new Set();
  let cursor;
  for (;;) {
    const query = new URLSearchParams({ page_size: "100" });
    if (cursor) query.set("start_cursor", cursor);
    const page = await request(`/blocks/${id}/children?${query}`);
    if (!Array.isArray(page.results)) throw new Error("Invalid Notion block list");
    blocks.push(...page.results);
    if (!page.has_more || blocks.length > limit) return blocks;
    cursor = page.next_cursor;
    if (!cursor || cursors.has(cursor)) throw new Error("Invalid Notion pagination");
    cursors.add(cursor);
  }
}

function matchesSent(expected, actual) {
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.length === actual.length
    && expected.every((item, i) => matchesSent(item, actual[i]));
  if (expected && typeof expected === "object") return actual && typeof actual === "object"
    && Object.keys(expected).every(key => matchesSent(expected[key], actual[key]));
  return actual === expected;
}

async function confirmPagePrefix(request, record, batches, batchCount) {
  const expected = batches.slice(0, batchCount).flatMap(batch => batch.children);
  const actual = await listChildren(request, record.pageId, expected.length);
  if (actual.length === expected.length) {
    for (const [i, block] of expected.entries()) {
      if (block.table && actual[i]?.type === "table") {
        actual[i].table.children = await listChildren(request, pageIdOf(actual[i].id), block.table.children.length);
      }
      if (!matchesSent(block, actual[i])) throw new Error("Published blocks differ from the approved batch; reconcile the original page");
    }
    return;
  }
  throw new Error(`Unconfirmed append on page ${record.pageId}; reconcile that page before retrying`);
}

function definiteRejection(error) {
  return [400, 401, 403, 404, 413, 422, 429].includes(error.status);
}

export async function publishPage({ statePath, manifest, planHash, batches, summary, property, request, uploadAssets }) {
  const { databaseId, sourceId } = manifest;
  const key = JSON.stringify([databaseId, sourceId]);
  return withPublicationLock(statePath, key, async () => {
    const state = await readPublisherState(statePath);
    let record = state.posts[key];
    if (record && !record.databaseId) throw new Error("Publisher key conflicts with a legacy receipt; reconcile before publishing");
    const remote = await lookupSource(request, databaseId, property, sourceId);
    const remoteId = remote && pageIdOf(remote.id);
    const legacy = Object.hasOwn(state.posts, sourceId) && !state.posts[sourceId].databaseId ? state.posts[sourceId] : null;
    if (!record && legacy) {
      const page = await request("/pages/" + legacy.pageId);
      if (!page.parent?.database_id || (page.id && pageIdOf(page.id) !== legacy.pageId)) throw new Error("Cannot establish the database for the legacy receipt");
      if (compactId(page.parent.database_id) === databaseId) {
        if (legacy.status === "partial-failed" || page.archived || page.in_trash) throw new Error("Reconcile the legacy partial or archived page first");
        record = { ...legacy, databaseId, status: "completed", notionUrl: page.url || legacy.notionUrl || "" };
      }
    }
    if (remoteId && record?.pageId && remoteId !== record.pageId) throw new Error("SourceId lookup conflicts with local page ID");
    // Also finish migrations from older versions that left both copies behind.
    if (record?.status === "completed" && legacy && !legacy.status && legacy.pageId === record.pageId) {
      await saveReceipt(statePath, key, record, legacy);
    }
    if (record?.status === "completed") return { mode: "skipped-already-published", existingRecord: record };
    if (!record && remoteId) return { mode: "skipped-existing-remote", sourceId, pageId: remoteId };
    if (record && record.planHash !== planHash) throw new Error("Pending receipt belongs to a different approved publication");
    if (record?.status === "archived" || record?.status === "partial-failed") throw new Error("Partial page requires reconciliation: " + record.pageId);
    if (record?.status === "in-progress" && (record.nextBatch > batches.length
      || (record.pendingAppend && record.nextBatch >= batches.length))) throw new Error("Invalid progress in publisher receipt");
    const save = async (updates) => {
      record = { ...record, ...updates };
      await saveReceipt(statePath, key, record);
    };
    if (record?.status === "creating") {
      if (!remoteId) throw new Error("Uncertain page creation; reconcile SourceId in Notion before retrying. No second create was sent.");
      await save({ status: "in-progress", pageId: remoteId, notionUrl: remote.url || "", nextBatch: 1 });
    }
    if (record) {
      const page = await request("/pages/" + record.pageId);
      if ((page.id && pageIdOf(page.id) !== record.pageId) || compactId(page.parent?.database_id) !== databaseId || page.archived || page.in_trash) {
        throw new Error("Pending page was moved or archived; reconcile the original page");
      }
      record.notionUrl = page.url || remote?.url || record.notionUrl || "";
      if (batches.length > 1 && !record.pendingAppend) await confirmPagePrefix(request, record, batches, record.nextBatch);
    } else {
      await uploadAssets();
      await save({ ...summary, status: "creating", databaseId, sourceId, planHash, contentSha256: manifest.contentSha256 });
      let page;
      try {
        page = await request("/pages", "POST", batches[0]);
      } catch (error) {
        return rethrowAfter(error, async () => {
          if (error.committedId) {
            await save({ status: "in-progress", pageId: pageIdOf(error.committedId), nextBatch: 1 });
          } else if (definiteRejection(error)) {
            await saveReceipt(statePath, key, null);
          }
        });
      }
      await save({ status: "in-progress", pageId: pageIdOf(page.id), notionUrl: page.url || "", nextBatch: 1 });
    }
    if (record.pendingAppend) {
      await confirmPagePrefix(request, record, batches, record.nextBatch + 1);
      await save({ pendingAppend: false, nextBatch: record.nextBatch + 1 });
    }
    for (let i = record.nextBatch; i < batches.length; i++) {
      await save({ pendingAppend: true, nextBatch: i });
      try {
        await request("/blocks/" + record.pageId + "/children", "PATCH", batches[i]);
      } catch (error) {
        if (!definiteRejection(error)) throw error;
        return rethrowAfter(error, async () => {
          if (error.status === 429) return save({ pendingAppend: false });
          // Record intent in one write so an interruption cannot authorize a second append.
          await save({ status: "partial-failed", pendingAppend: false });
          await request("/pages/" + record.pageId, "PATCH", { archived: true });
          await save({ status: "archived" });
        });
      }
      await save({ pendingAppend: false, nextBatch: i + 1 });
    }
    await save({ status: "completed", publishedAt: new Date().toISOString(), blockCount: batches.reduce((n, b) => n + b.children.length, 0) });
    return { mode: "published", receipt: record };
  });
}
