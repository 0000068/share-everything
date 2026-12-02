import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const sha256 = (value) => createHash("sha256").update(value).digest("hex");

export async function writeAtomicJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(value, null, 2) + "\n", "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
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
      || (record.pageId && !/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(record.pageId))
      || (!record.pageId && record.status !== "creating")
      || ![undefined, "creating", "in-progress", "completed", "partial-failed", "archived"].includes(record.status)) {
      throw new Error("Invalid publisher receipt; restore the state file before publishing");
    }
    if (!Object.hasOwn(record, "databaseId")) {
      if (key !== record.sourceId || ![undefined, "partial-failed"].includes(record.status)) throw new Error("Invalid legacy publisher receipt");
      continue;
    }
    if (!record.status || !/^[a-f0-9]{32}$/.test(record.databaseId) || key !== JSON.stringify([record.databaseId, record.sourceId])) {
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
async function claim(file, ownerFile) {
  try {
    await fs.link(ownerFile, file);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return false;
  }
}

async function deadOwner(file) {
  try {
    const owner = JSON.parse(await fs.readFile(file, "utf8"));
    if (owner.host !== os.hostname() || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) return false;
    process.kill(owner.pid, 0);
  } catch (error) {
    return error.code === "ESRCH";
  }
  return false;
}

async function acquire(file, waitMs) {
  const deadline = Date.now() + waitMs;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const owner = file + "." + randomUUID() + ".tmp";
  await fs.writeFile(owner, JSON.stringify({ host: os.hostname(), pid: process.pid }), { flag: "wx", mode: 0o600 });
  try {
    for (;;) {
      if (await claim(file, owner)) return;
      // Only one reaper may inspect and remove an abandoned lock. Recheck after acquiring it.
      if (await deadOwner(file) && await claim(file + ".reap", owner)) {
        try {
          if (await deadOwner(file)) await fs.unlink(file);
        } finally {
          await fs.unlink(file + ".reap");
        }
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`Publisher lock is held: ${file}. Check its owner before retrying.`);
      await sleep(25);
    }
  } finally {
    await fs.rm(owner, { force: true });
  }
}

async function withLock(file, waitMs, action) {
  await acquire(file, waitMs);
  try {
    return await action();
  } finally {
    await fs.unlink(file);
  }
}

export function withPublicationLock(file, key, action) {
  return withLock(file + "." + sha256(key) + ".lock", 0, action);
}

export async function saveReceipt(file, key, receipt) {
  // Different articles may run concurrently. Merge under a short ledger-wide lock.
  await withLock(file + ".lock", 5000, async () => {
    const state = await readPublisherState(file);
    if (receipt === null) delete state.posts[key];
    else state.posts[key] = receipt;
    await writeAtomicJson(file, state);
  });
}
