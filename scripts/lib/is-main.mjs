import fs from "node:fs";
import path from "node:path";

export function isMain(meta) {
  if (typeof meta.main === "boolean") return meta.main;
  // Node 22.13 resolves module URLs but may leave argv[1] under a symlink or junction.
  const entry = process.argv[1];
  if (!entry || !fs.existsSync(entry)) return false;
  return path.relative(fs.realpathSync.native(entry), fs.realpathSync.native(meta.filename)) === "";
}
