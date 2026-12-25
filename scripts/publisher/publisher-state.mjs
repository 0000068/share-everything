import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

export const sha256 = (value) => createHash("sha256").update(value).digest("hex");

// Keep both failures visible, with the original operation as the cause.
export async function rethrowAfter(error, recover, phase = "recovery") {
  try {
    await recover();
  } catch (secondary) {
    const combined = new AggregateError([error, secondary], `${error.message}; ${phase} failed: ${secondary.message}`, { cause: error });
    throw combined;
  }
  throw error;
}

export async function withCleanup(action, cleanup) {
  let result;
  try {
    result = await action();
  } catch (error) {
    return rethrowAfter(error, cleanup, "cleanup");
  }
  await cleanup();
  return result;
}

async function replaceFile(temp, file) {
  // Windows readers and antivirus scans can briefly deny replacement. Never unlink the destination.
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.rename(temp, file);
    } catch (error) {
      if (process.platform !== "win32" || attempt >= 5 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      await sleep(20 * 2 ** attempt);
    }
  }
}

export async function writeAtomicJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    await withCleanup(async () => {
      await handle.writeFile(JSON.stringify(value, null, 2) + "\n", "utf8");
      await handle.sync();
    }, () => handle.close());
    await replaceFile(temp, file);
  } catch (error) {
    return rethrowAfter(error, () => fs.rm(temp, { force: true }), "cleanup");
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function readPublisherState(file) {
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { posts: {} };
    throw error;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (cause) {
    throw new Error("Invalid JSON in publisher state: " + file, { cause });
  }
  if (!isRecord(data) || !isRecord(data.posts)) throw new Error("Invalid publisher state: expected a posts object");
  for (const [key, record] of Object.entries(data.posts)) {
    if (!isRecord(record) || !record.sourceId || typeof record.sourceId !== "string"
      || (record.pageId && (typeof record.pageId !== "string" || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(record.pageId)))
      || (!record.pageId && record.status !== "creating")
      || ![undefined, "creating", "in-progress", "completed", "partial-failed", "archived"].includes(record.status)) {
      throw new Error("Invalid publisher receipt; restore the state file before publishing");
    }
    if (record.pageId) record.pageId = record.pageId.replaceAll("-", "").toLowerCase();
    if (!Object.hasOwn(record, "databaseId")) {
      if (key !== record.sourceId || ![undefined, "partial-failed"].includes(record.status)) throw new Error("Invalid legacy publisher receipt");
      continue;
    }
    if (!record.status || typeof record.databaseId !== "string" || !/^[a-f0-9]{32}$/.test(record.databaseId)
      || key !== JSON.stringify([record.databaseId, record.sourceId])) {
      throw new Error("Invalid publisher receipt identity");
    }
    if ((["creating", "in-progress"].includes(record.status) && !/^[a-f0-9]{64}$/.test(record.planHash))
      || (record.status === "in-progress" && (!Number.isSafeInteger(record.nextBatch) || record.nextBatch < 1))
      || (record.pendingAppend !== undefined && typeof record.pendingAppend !== "boolean")) {
      throw new Error("Invalid publisher receipt identity or progress");
    }
  }
  return data;
}

// All contenders publish a fully written owner record using an exclusive hard link.
async function claim(file, owner) {
  try {
    await fs.link(owner.file, file);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return false;
  }
}

async function release(file, owner) {
  if (await fs.readFile(file, "utf8") !== owner.record) throw new Error("Publisher lock ownership changed: " + file);
  await fs.unlink(file);
}

async function deadOwner(file) {
  try {
    const raw = await fs.readFile(file, "utf8");
    const owner = JSON.parse(raw);
    if (owner.host !== os.hostname() || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) return false;
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      // The owner could have released the lock and exited since the first read.
      return error.code === "ESRCH" && await fs.readFile(file, "utf8") === raw;
    }
  } catch {
    // A missing, unreadable or malformed record is not proof of a dead owner.
  }
  return false;
}

async function claimOrRecover(file, owner) {
  if (await claim(file, owner)) return true;
  if (!await deadOwner(file)) return false;
  // A reaper can itself crash. Apply the same exclusive protocol one level
  // deeper; never unlink based on a stale observation made outside the guard.
  const guard = file + ".reap";
  if (!await claimOrRecover(guard, owner)) return false;
  await withCleanup(async () => {
    if (await deadOwner(file)) await fs.unlink(file);
  }, () => release(guard, owner));
  return claim(file, owner);
}

async function withLock(file, waitMs, action) {
  const deadline = Date.now() + waitMs;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const token = randomUUID();
  const owner = { file: file + "." + token + ".tmp", record: JSON.stringify({ host: os.hostname(), pid: process.pid, token }) };
  await fs.writeFile(owner.file, owner.record, { flag: "wx", mode: 0o600 });
  let acquired = false;
  return withCleanup(async () => {
    await withCleanup(async () => {
      while (!await claimOrRecover(file, owner)) {
        if (Date.now() >= deadline) throw new Error(`Publisher lock is held: ${file}. Check its owner before retrying.`);
        await sleep(25);
      }
      acquired = true;
    }, () => fs.rm(owner.file, { force: true }));
    return action();
  }, () => acquired && release(file, owner));
}

export function withPublicationLock(file, key, action) {
  return withLock(file + "." + sha256(key) + ".lock", 0, action);
}

export async function saveReceipt(file, key, receipt, legacy) {
  // Different articles may run concurrently. Merge under a short ledger-wide lock.
  await withLock(file + ".lock", 5000, async () => {
    const state = await readPublisherState(file);
    if (legacy) {
      // Move, don't copy. Another publication may have updated the ledger during the Notion lookup.
      if (!isDeepStrictEqual(state.posts[legacy.sourceId], legacy) || (Object.hasOwn(state.posts, key)
        && !isDeepStrictEqual(state.posts[key], receipt))) throw new Error("Publisher receipt changed during migration; retry");
      delete state.posts[legacy.sourceId];
    }
    if (receipt === null) delete state.posts[key];
    else state.posts[key] = receipt;
    await writeAtomicJson(file, state);
  });
}
