import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadDotEnvFile, parseDotEnvSource } from "../lib/dotenv.mjs";
import { runNamedCleanupTasks } from "../lib/cleanup-tasks.mjs";
import { replaceVisualBaselines } from "../lib/visual-baseline-store.mjs";
import {
  computeExpectedAssetVersion,
  readAssetVersion,
  replaceAssetVersionTokens,
} from "../lib/asset-fingerprint.mjs";
import { assertAssetVersionsCurrent } from "../lib/asset-stamp.mjs";
import { stampAssetVersion } from "../stamp-asset-version.mjs";
import { buildStaticSite, isPublicAsset } from "../build-static.mjs";
import { buildMobileFallbacks } from "../build-mobile-fallbacks.mjs";
import { diffPng } from "../lib/pixel-diff.mjs";
import sharp from "sharp";

function toObject(entries) {
  return Object.fromEntries(entries.map(({ key, value }) => [key, value]));
}

async function checkStaleReferences(assert, { site, file, read }) {
  const version = readAssetVersion(site);
  for (const targets of [
    ["css/style.css"],
    ["js/nested/lazy.JS"],
    ["manifest.webmanifest"],
    ["assets/fixture.SVG", "index.html", "blog.html", "post.html"],
  ]) {
    const originals = targets.map(read);
    const stale = originals.map(source => source.replace(`?v=${version}`, "?v=20261218-v821-11111111aaaa"));
    targets.forEach((target, i) => {
      assert.notEqual(stale[i], originals[i], `${target} must contain a stamped asset URL`);
      fs.writeFileSync(file(target), stale[i]);
    });
    assert.equal(computeExpectedAssetVersion(site), version, "only normalized keys changed");
    const reportsAllFiles = error => error.message.includes("npm run assets:sync")
      && targets.every(target => error.message.includes(target));
    assert.throws(() => assertAssetVersionsCurrent(site), reportsAllFiles);
    assert.throws(() => buildStaticSite(site), reportsAllFiles);
    assert.equal(read("dist/index.html"), "stale", "a failed build must retain the previous dist");
    assert.deepEqual(targets.map(read), stale, "checks and builds must never repair the source");
    const { changedFiles } = await stampAssetVersion(site);
    assert.deepEqual(new Set(changedFiles), new Set(targets));
    assert.deepEqual(targets.map(read), originals);
  }
  assert.deepEqual((await stampAssetVersion(site)).changedFiles, [], "a second sync must not write any files");
}

export async function checkLinkedBuild(assert) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "share-linked-build-"));
  const site = path.join(temp, "site");
  const alias = path.join(temp, "linked site");
  const file = name => path.join(site, name);
  const read = name => fs.readFileSync(file(name), "utf8");
  const run = (script, ...args) => execFileSync(process.execPath, [path.join(alias, "scripts", script), ...args], {
    cwd: alias, env: { ...process.env, VERCEL: "", SITE_URL: "    " }, encoding: "utf8", stdio: "pipe", timeout: 20_000,
  });
  try {
    for (const name of [
      "index.html", "blog.html", "post.html", "manifest.webmanifest", "favicon.png", "og-image.jpg",
      "assets", "css", "js", "server", "api/rss.js", "scripts/lib", "scripts/build-static.mjs",
      "scripts/build-mobile-fallbacks.mjs", "scripts/rebrand-site.mjs", "scripts/inject-site-meta.mjs",
      "scripts/stamp-asset-version.mjs", "scripts/smoke-check/rss.mjs", "scripts/smoke-check/harness.mjs",
    ]) fs.cpSync(name, file(name), { recursive: true });
    fs.symlinkSync(path.resolve("node_modules"), file("node_modules"), "junction");
    fs.symlinkSync(site, alias, "junction");
    const title = "/assets/icon-192.png?v=20260101-v1";
    fs.writeFileSync(file("site.config.json"), JSON.stringify({
      siteName: "Old", siteUrl: "https://linked.example.invalid",
      categoryNavigation: { featured: { name: "Old", label: "A & B" }, order: ["Old"] },
    }));
    fs.writeFileSync(file("css/style.css"), [
      "@media (hover: none) and (pointer: coarse) { a { color: red; } }",
      '.home { background: url("/assets/mobile-home-starry-bg.svg?v=20260101-v1"); }',
      "",
    ].join("\n"));
    fs.mkdirSync(file("js/nested"), { recursive: true });
    fs.writeFileSync(file("js/nested/lazy.JS"), 'import "../theme.js?v=20260101-v1";\n');
    fs.writeFileSync(file("assets/fixture.SVG"), `<svg><image href="${title}"/></svg>`);
    const binary = Buffer.concat([Buffer.from([0xff, 0]), Buffer.from(`"${title}"`)]);
    fs.writeFileSync(file("assets/fixture.woff2"), binary);
    assert.throws(() => run("build-mobile-fallbacks.mjs", "--check"), /fallbacks are out of sync/);
    assert.match(run("smoke-check/rss.mjs"), /RSS smoke passed/);
    assert.throws(() => run("rebrand-site.mjs", "--name", "--dry-run"), /requires a value/);
    assert.equal(JSON.parse(read("site.config.json")).siteName, "Old");
    run("rebrand-site.mjs", "--name", title, "--featured", "收藏");
    const excluded = ["js/.hidden.js", "css/.private/style.css", "assets/unpublished.js"];
    fs.mkdirSync(file("css/.private"), { recursive: true });
    for (const target of excluded) {
      assert.equal(isPublicAsset(target), false);
      fs.writeFileSync(file(target), `"${title}"`);
    }
    assert.match(run("stamp-asset-version.mjs"), /already current/);
    fs.mkdirSync(file("dist"));
    fs.writeFileSync(file("dist/index.html"), "stale");
    assert.throws(() => execFileSync(process.execPath, [file("scripts/build-static.mjs")], {
      cwd: site, stdio: "pipe", timeout: 10_000,
      env: { VERCEL: "1", VERCEL_ENV: "production", NOTION_TOKEN: "synthetic-token", NOTION_DATABASE_ID: "bad-id" },
    }), error => /NOTION_DATABASE_ID/.test(error.stderr) && !/synthetic-token|bad-id/.test(error.stderr));
    assert.equal(read("dist/index.html"), "stale", "production preflight must precede output replacement");
    await checkStaleReferences(assert, { site, file, read });
    fs.appendFileSync(file("assets/fixture.woff2"), Buffer.from([1]));
    assert.throws(() => assertAssetVersionsCurrent(site), /Asset fingerprint is stale/);
    assert.throws(() => buildStaticSite(site), /Asset fingerprint is stale/);
    assert.equal(read("dist/index.html"), "stale");
    fs.writeFileSync(file("assets/fixture.woff2"), binary);
    assert.match(run("build-static.mjs"), /Built \d+ public files/);
    for (const target of excluded) {
      assert.equal(read(target), `"${title}"`);
      assert.equal(fs.existsSync(file(`dist/${target}`)), false);
    }
    assert.deepEqual(fs.readFileSync(file("dist/assets/fixture.woff2")), binary);
    run("inject-site-meta.mjs", "--deploy", "--check");
    const index = read("dist/index.html");
    assert.ok(index.includes('href="https://linked.example.invalid/"'));
    assert.ok(index.includes(`<title>${title}</title>`));
    assert.ok(index.includes(`href="/assets/icon-192.png?v=${readAssetVersion(site)}"`));
    assert.ok(index.includes('aria-label="A &amp; B"') && index.includes(">A &amp; B</span>"));
    assert.ok(index.includes(`category=${encodeURIComponent("收藏")}&amp;view=category`));
    assert.equal(JSON.parse(read("dist/manifest.webmanifest")).name, title);
    fs.symlinkSync(file("js"), file("assets/linked"), "junction");
    assert.throws(() => computeExpectedAssetVersion(site), /symlink/);
    await assert.rejects(stampAssetVersion(site), /symlink/);
    assert.throws(() => buildStaticSite(site), /symlink/);
    assert.equal(read("dist/index.html"), index);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function runToolingChecks({ assert }) {
  await checkLinkedBuild(assert);
  const cleanupCalls = [];
  await assert.rejects(
    runNamedCleanupTasks([
      {
        name: "browser",
        run: async () => {
          cleanupCalls.push("browser");
          throw new Error("profile lock");
        },
      },
      {
        name: "local server",
        run: async () => {
          cleanupCalls.push("local server");
        },
      },
    ], "visual cleanup"),
    (error) => (
      error instanceof AggregateError
      && error.errors.length === 1
      && error.message.includes("browser")
    ),
    "cleanup aggregation should report the failing resource",
  );
  assert.deepEqual(
    cleanupCalls.sort(),
    ["browser", "local server"],
    "a browser cleanup failure must not skip local-server shutdown",
  );

  const baselineFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-everything-baselines-"));
  try {
    const baselineNames = ["one", "two", "three"];
    const oldPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(10_000, 1),
    ]);
    const newPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(10_000, 2),
    ]);
    baselineNames.forEach((name) => fs.writeFileSync(path.join(baselineFixtureRoot, `${name}.png`), oldPng));
    let renameCount = 0;
    const faultyFileSystem = new Proxy(fs, {
      get(target, property) {
        if (property !== "renameSync") return target[property];
        return (...args) => {
          renameCount += 1;
          if (renameCount === 5) throw new Error("injected baseline install failure");
          return target.renameSync(...args);
        };
      },
    });
    assert.throws(
      () => replaceVisualBaselines(
        baselineFixtureRoot,
        baselineNames.map((name) => [name, newPng]),
        { fileSystem: faultyFileSystem },
      ),
      /injected baseline install failure/,
      "baseline replacement should surface an installation failure",
    );
    baselineNames.forEach((name) => {
      assert.deepEqual(
        fs.readFileSync(path.join(baselineFixtureRoot, `${name}.png`)),
        oldPng,
        "a failed baseline transaction should restore every previous image",
      );
    });
    assert.deepEqual(
      fs.readdirSync(baselineFixtureRoot).sort(),
      baselineNames.map((name) => `${name}.png`).sort(),
      "a failed baseline transaction should remove staging and backup directories",
    );
  } finally {
    fs.rmSync(baselineFixtureRoot, { recursive: true, force: true });
  }

  const parsed = toObject(parseDotEnvSource([
    "PLAIN=value",
    "HASH=part#of-value",
    "COMMENTED=value # trailing note",
    'DOUBLE="secret value" # trailing note',
    "SINGLE='literal # value' # trailing note",
    'ESCAPED="line\\ncolumn\\t\\"quoted\\"\\\\tail"',
    "export EXPORTED=from-file",
    "INVALID KEY=ignored",
  ].join("\n")));

  assert.deepEqual(parsed, {
    PLAIN: "value",
    HASH: "part#of-value",
    COMMENTED: "value",
    DOUBLE: "secret value",
    SINGLE: "literal # value",
    ESCAPED: 'line\ncolumn\t"quoted"\\tail',
    EXPORTED: "from-file",
  }, "shared dotenv parser should handle quotes, escapes, exports, and trailing comments");

  const windowsPath = toObject(parseDotEnvSource('PATH_VALUE="C:\\\\work\\\\file"'));
  assert.equal(windowsPath.PATH_VALUE, "C:\\work\\file", "dotenv double-quoted backslashes should decode once");
  const bareCommentAndDup = toObject(parseDotEnvSource("EMPTY=# only a comment\nDUP=first\nDUP=second"));
  assert.equal(bareCommentAndDup.EMPTY, "", "dotenv bare # comments immediately after = should resolve to empty string");
  assert.equal(bareCommentAndDup.DUP, "second", "dotenv duplicate keys should preserve the last definition");
  const dotenvFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "share-everything-dotenv-"));
  try {
    const dotenvFixturePath = path.join(dotenvFixtureDir, ".env");
    fs.writeFileSync(dotenvFixturePath, "SHELL_VAR=from-file\nDUP_VAR=first\nDUP_VAR=second\n");
    const targetEnv = { SHELL_VAR: "from-shell" };
    await loadDotEnvFile(dotenvFixturePath, { env: targetEnv });
    assert.equal(targetEnv.SHELL_VAR, "from-shell", "loadDotEnvFile must preserve shell-provided env variables");
    assert.equal(targetEnv.DUP_VAR, "second", "loadDotEnvFile should let later duplicate entries in .env win");
  } finally {
    fs.rmSync(dotenvFixtureDir, { recursive: true, force: true });
  }

  const zeroDimIhdr = Buffer.alloc(13);
  zeroDimIhdr[8] = 8;
  zeroDimIhdr[9] = 6;
  const zeroDimPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0, 0, 0, 13]),
    Buffer.from("IHDR", "ascii"),
    zeroDimIhdr,
    Buffer.alloc(4),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("IEND", "ascii"),
    Buffer.alloc(4),
  ]);
  assert.throws(
    () => diffPng(zeroDimPng, zeroDimPng),
    /PNG dimensions must be positive/,
    "pixel-diff must reject 0x0 PNG inputs instead of returning NaN diffRatio",
  );

  const metaFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-everything-meta-"));
  try {
    for (const file of ["index.html", "blog.html", "post.html", "manifest.webmanifest", "site.config.json"]) {
      fs.copyFileSync(file, path.join(metaFixtureRoot, file));
    }
    fs.mkdirSync(path.join(metaFixtureRoot, "js"));
    fs.copyFileSync("js/app.js", path.join(metaFixtureRoot, "js/app.js"));
    const strippedBlog = fs.readFileSync("blog.html", "utf8")
      .replace(/<meta name="mobile-web-app-capable"[^>]*>\s*/i, "")
      .replace(/<meta name="apple-mobile-web-app-capable"[^>]*>\s*/i, "");
    fs.writeFileSync(path.join(metaFixtureRoot, "blog.html"), strippedBlog);
    execFileSync(process.execPath, [path.resolve("scripts/inject-site-meta.mjs")], {
      cwd: metaFixtureRoot,
      stdio: "pipe",
      timeout: 10_000,
    });
    const repairedBlog = fs.readFileSync(path.join(metaFixtureRoot, "blog.html"), "utf8");
    const firstIdx = repairedBlog.indexOf('name="mobile-web-app-capable"');
    const secondIdx = repairedBlog.indexOf('name="apple-mobile-web-app-capable"');
    assert.ok(firstIdx > 0, "inject-site-meta should restore first missing chained standalone meta tag");
    assert.ok(secondIdx > firstIdx, "inject-site-meta should restore second missing chained standalone meta tag in order");
  } finally {
    fs.rmSync(metaFixtureRoot, { recursive: true, force: true });
  }
  assert.throws(
    () => parseDotEnvSource('VALID=value\nBROKEN="unterminated'),
    /Invalid \.env syntax on line 2: unterminated quoted value/,
    "dotenv parser should reject unterminated quoted values with an actionable line number",
  );
  assert.throws(
    () => parseDotEnvSource("VALID=value\nBROKEN='closed' trailing-junk"),
    /Invalid \.env syntax on line 2: unexpected content after the closing quote/,
    "dotenv parser should reject non-comment content after a closing quote with an actionable line number",
  );

  const oldAssetVersion = "20260716-v85-11111111aaaa";
  const currentAssetVersion = "20260717-v86-22222222bbbb";
  const recoveredAssetVersion = "20260717-v86-33333333cccc";
  assert.equal(
    replaceAssetVersionTokens(
      `import "./old.js?v=${oldAssetVersion}";\nconst ASSET_VERSION = "${currentAssetVersion}";`,
      recoveredAssetVersion,
    ),
    `import "./old.js?v=${recoveredAssetVersion}";\nconst ASSET_VERSION = "${recoveredAssetVersion}";`,
    "asset stamping should converge mixed old/new keys after a partially failed prior write",
  );

  const prose = `Release ${oldAssetVersion}: <p>${currentAssetVersion}</p> "/blog.html?v=${oldAssetVersion}"`
    + ` "//cdn.example.invalid/foo.js?v=${oldAssetVersion}" "https://cdn.example.invalid/foo.js?v=${oldAssetVersion}"`;
  assert.equal(replaceAssetVersionTokens(prose, recoveredAssetVersion), prose);

  const fingerprintFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-everything-fingerprint-"));
  try {
    fs.mkdirSync(path.join(fingerprintFixtureRoot, "js"));
    fs.mkdirSync(path.join(fingerprintFixtureRoot, "css"));
    fs.writeFileSync(
      path.join(fingerprintFixtureRoot, "js/app.js"),
      `const ASSET_VERSION = "${currentAssetVersion}";\n`,
    );
    fs.writeFileSync(
      path.join(fingerprintFixtureRoot, "css/style.css"),
      `.fixture { background: url("/asset.svg?v=${oldAssetVersion}"); }\n`,
    );
    fs.writeFileSync(
      path.join(fingerprintFixtureRoot, "manifest.webmanifest"),
      `{"start_url":"/?v=${currentAssetVersion}"}\n`,
    );
    const mixedKeyFingerprint = computeExpectedAssetVersion(
      fingerprintFixtureRoot,
      currentAssetVersion,
    );
    fs.writeFileSync(
      path.join(fingerprintFixtureRoot, "css/style.css"),
      `.fixture { background: url("/asset.svg?v=${currentAssetVersion}"); }\n`,
    );
    const unifiedKeyFingerprint = computeExpectedAssetVersion(
      fingerprintFixtureRoot,
      currentAssetVersion,
    );
    assert.equal(
      mixedKeyFingerprint,
      unifiedKeyFingerprint,
      "asset hashing should normalize every valid runtime key so partial writes do not perturb the next fingerprint",
    );
    fs.writeFileSync(path.join(fingerprintFixtureRoot, "manifest.webmanifest"), `{"start_url":"/?v=${oldAssetVersion}"}\n`);
    assert.notEqual(computeExpectedAssetVersion(fingerprintFixtureRoot), unifiedKeyFingerprint,
      "non-asset version-like text must still affect the content hash");
  } finally {
    fs.rmSync(fingerprintFixtureRoot, { recursive: true, force: true });
  }

  const mobileFallbackSource = [
    "html.is-mobile-device-viewport .hand-written { color: red; }",
    "@media (max-width: 768px) and (hover: none) and (pointer: coarse) {",
    "  .generated-source { color: blue; }",
    "}",
  ].join("\n");
  const firstMobileFallbackBuild = buildMobileFallbacks(mobileFallbackSource, "fixture.css");
  const secondMobileFallbackBuild = buildMobileFallbacks(firstMobileFallbackBuild, "fixture.css");
  assert.equal(secondMobileFallbackBuild, firstMobileFallbackBuild, "mobile fallback generation should be idempotent");
  assert.ok(
    firstMobileFallbackBuild.includes("html.is-mobile-device-viewport .hand-written"),
    "mobile fallback generation should preserve hand-written compatibility selectors outside its markers",
  );
  assert.equal(
    (firstMobileFallbackBuild.match(/MOBILE_FALLBACKS_START/g) || []).length,
    1,
    "mobile fallback generation should own one explicit marker range",
  );

  for (const [file, expectedSize] of [
    ["assets/icon-192.png", 192],
    ["assets/icon-512.png", 512],
    ["assets/icon-maskable-512.png", 512],
  ]) {
    const metadata = await sharp(file).metadata();
    assert.equal(metadata.format, "png", `${file} should be a real PNG`);
    assert.equal(metadata.width, expectedSize, `${file} should match its declared width`);
    assert.equal(metadata.height, expectedSize, `${file} should match its declared height`);
  }
}
