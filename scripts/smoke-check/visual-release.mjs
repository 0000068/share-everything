import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMain } from "../lib/is-main.mjs";
import { VISUAL_SCENARIO_NAMES } from "../lib/visual-scenarios.mjs";
import { prepareVisualOutput } from "../visual-regression.mjs";

function checkReleaseEnvironment(temp, outputDir) {
  // Every npm dispatch goes to the recorder, never to a real check, audit or browser.
  const recorder = path.join(temp, "fake npm.cjs");
  fs.writeFileSync(recorder, `
    if (process.argv.slice(2).join(" ") === "run visual:check") {
      const { VISUAL_STRICT, VISUAL_SKIP_DIFF, VISUAL_OUTPUT_DIR } = process.env;
      require("node:fs").writeFileSync("visual-env.json", JSON.stringify({
        VISUAL_STRICT, VISUAL_SKIP_DIFF, VISUAL_OUTPUT_DIR,
      }), { flag: "wx" });
    }
  `);
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, "../release-check.mjs")], {
    cwd: temp, stdio: "pipe", timeout: 15_000,
    env: { npm_execpath: recorder, VISUAL_STRICT: "0", VISUAL_SKIP_DIFF: "1", VISUAL_OUTPUT_DIR: outputDir },
  });
  const child = JSON.parse(fs.readFileSync(path.join(temp, "visual-env.json"), "utf8"));
  assert.deepEqual(child, { VISUAL_STRICT: "1", VISUAL_SKIP_DIFF: "0", VISUAL_OUTPUT_DIR: outputDir });
  return child;
}

export async function runVisualReleaseChecks() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "share-visual-release-"));
  try {
    const outputDir = path.join(temp, "visual-baselines captures");
    const release = checkReleaseEnvironment(temp, outputDir);
    const baselineDir = path.join(temp, "visual-baselines");
    const alias = path.join(temp, "linked baselines");
    fs.mkdirSync(baselineDir);
    fs.symlinkSync(baselineDir, alias, "junction");
    const images = VISUAL_SCENARIO_NAMES.map(name => `${name}.png`);
    for (const image of images) fs.writeFileSync(path.join(baselineDir, image), image);
    const prepare = (env, tempDir = temp) => prepareVisualOutput({ baselineDir, env, tempDir });
    const unsafe = [baselineDir, alias, path.join(alias, "missing", "child"), temp];
    if (process.platform === "win32") unsafe.push(baselineDir.toUpperCase());
    for (const dir of unsafe) {
      await assert.rejects(prepare({ ...release, VISUAL_OUTPUT_DIR: dir }), /VISUAL_OUTPUT_DIR/);
    }
    const defaults = { ...release, VISUAL_OUTPUT_DIR: "" };
    await assert.rejects(prepare(defaults, alias), /VISUAL_OUTPUT_DIR/);
    assert.deepEqual(fs.readdirSync(baselineDir).sort(), [...images].sort());
    for (const image of images) assert.equal(fs.readFileSync(path.join(baselineDir, image), "utf8"), image);

    const runs = await Promise.all([prepare(defaults), prepare(defaults)]);
    assert.notEqual(runs[0], runs[1]);
    for (const dir of runs) {
      assert.equal(path.dirname(dir), fs.realpathSync.native(temp));
      assert.deepEqual(fs.readdirSync(dir), []);
    }

    assert.equal(await prepare(release), fs.realpathSync.native(outputDir));
    const report = path.join(outputDir, "report.json");
    const linked = path.join(outputDir, images.at(-1));
    fs.writeFileSync(report, "previous");
    fs.linkSync(path.join(baselineDir, images[0]), linked);
    await assert.rejects(prepare(release), /Unsafe visual output file/);
    assert.equal(fs.readFileSync(report, "utf8"), "previous");
    fs.unlinkSync(linked);
    fs.unlinkSync(path.join(baselineDir, images.at(-1)));
    await assert.rejects(prepare(release), /Missing visual baseline/);
    assert.equal(fs.readFileSync(report, "utf8"), "previous");

    // Linux browser contracts and manual approval/generation intentionally skip pixels.
    const capture = { ...release, VISUAL_SKIP_DIFF: "1" };
    await assert.rejects(prepare({ ...capture, VISUAL_OUTPUT_DIR: alias }), /VISUAL_OUTPUT_DIR/);
    assert.equal(await prepare(capture), fs.realpathSync.native(outputDir));
    assert.deepEqual(fs.readdirSync(outputDir), []);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (isMain(import.meta)) {
  await runVisualReleaseChecks();
  console.log("Visual release smoke passed.");
}
