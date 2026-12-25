import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planAssetStamp } from "./lib/asset-stamp.mjs";
import { isMain } from "./lib/is-main.mjs";

const transientWriteErrorCodes = new Set(["EACCES", "EBUSY", "EPERM", "UNKNOWN"]);

async function writeTextWithRetry(file, source, { attempts = 10, retryDelayMs = 100 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await writeFile(file, source);
      return;
    } catch (error) {
      if (!transientWriteErrorCodes.has(error?.code) || attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
}

export async function stampAssetVersion(rootDir) {
  const { expectedVersion, changes } = planAssetStamp(rootDir);
  for (const { file, nextSource } of changes) {
    await writeTextWithRetry(path.join(rootDir, file), nextSource);
  }
  return { expectedVersion, changedFiles: changes.map(change => change.file) };
}

if (isMain(import.meta)) {
  const rootDir = fileURLToPath(new URL("../", import.meta.url));
  const { expectedVersion, changedFiles } = await stampAssetVersion(rootDir);
  if (changedFiles.length === 0) {
    console.log(`Asset fingerprint already current: ${expectedVersion}`);
  } else {
    console.log(`Stamped ${expectedVersion}: ${changedFiles.join(", ")}`);
  }
}
