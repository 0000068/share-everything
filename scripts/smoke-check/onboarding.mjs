import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  diagnoseNotionDatabaseSchema,
  diagnoseNotionError,
  inspectDatabaseIdInput,
} from "../notion-live-check.mjs";
import {
  buildRebrandedConfig,
  normalizeBrandLabel,
  normalizeSiteOrigin,
  parseArgs as parseRebrandArgs,
} from "../rebrand-site.mjs";
import { assertProductionConfig } from "../build-static.mjs";
import { checkSiteBrand } from "./site-brand.mjs";
import categoryNavigation from "../../server/category-navigation.js";

const SYNTHETIC_DB_ID = "a1b2c3d4e5f67890a1b2c3d4e5f67890";
const SYNTHETIC_DB_UUID = "a1b2c3d4-e5f6-7890-a1b2-c3d4e5f67890";
const SYNTHETIC_VIEW_ID = "11112222333344445555666677778888";

export async function runOnboardingChecks({ assert }) {
  const ignoreFixture = fs.mkdtempSync(path.join(os.tmpdir(), "blog-git-ignore-"));
  try {
    fs.copyFileSync(".gitignore", path.join(ignoreFixture, ".gitignore"));
    const git = (args) => execFileSync("git", args, { cwd: ignoreFixture, encoding: "utf8", windowsHide: true });
    git(["init", "--quiet"]);
    const privateNames = [".env", ".env.local", ".env.production", ".env.preview", ".env.development"];
    const ignored = git(["check-ignore", "--no-index", "--", ...privateNames, ".env.example"]);
    assert.deepEqual(ignored.trim().split(/\r?\n/), privateNames, "private environment files are ignored, the example is shareable");
  } finally {
    fs.rmSync(ignoreFixture, { recursive: true, force: true });
  }
  const categories = categoryNavigation.createCategoryNavigation({ featured: { name: "AI" } }).buildPublicCategories({
    database: { properties: { Category: { type: "select", select: { options: [{ name: "AI" }, { name: "Notes" }] } } } },
    schema: { category: { name: "Category", type: "select" } }, posts: [{ category: "AI" }],
  });
  assert.deepEqual(categories.map(item => item.name), ["全部", "AI", "Notes"]);
  // 1. inspectDatabaseIdInput diagnostics (strictly synthetic IDs)
  const compactValid = inspectDatabaseIdInput(SYNTHETIC_DB_ID);
  assert.equal(compactValid.valid, true, "32-char hex Notion database ID should be valid");
  assert.equal(compactValid.normalizedId, SYNTHETIC_DB_ID);

  const uuidValid = inspectDatabaseIdInput(SYNTHETIC_DB_UUID);
  assert.equal(uuidValid.valid, true, "dashed UUID Notion database ID should be valid");
  assert.equal(uuidValid.normalizedId, SYNTHETIC_DB_ID);

  const appUrl = inspectDatabaseIdInput(
    `https://app.notion.com/p/${SYNTHETIC_DB_ID}?v=${SYNTHETIC_VIEW_ID}&source=copy_link`,
  );
  assert.equal(appUrl.valid, true, "full Notion Copy link should resolve to its database");
  assert.equal(appUrl.looksLikeUrl, true, "full Notion URL should be recognized as URL");
  assert.equal(
    appUrl.extractedId,
    SYNTHETIC_DB_ID,
    "URL diagnostic should extract exact 32-char ID before ?v=",
  );
  assert.equal(appUrl.normalizedId, SYNTHETIC_DB_ID);
  assert.equal(inspectDatabaseIdInput("https://other.example/" + SYNTHETIC_DB_ID).valid, false);

  const shortInvalid = inspectDatabaseIdInput("not-a-valid-id");
  assert.equal(shortInvalid.valid, false, "malformed ID should be rejected");
  assert.equal(inspectDatabaseIdInput("").valid, false, "empty ID should be rejected");

  const production = { VERCEL: "1", VERCEL_ENV: "production" };
  for (const env of [{}, { CI: "true" }, { VERCEL_ENV: "production" }, { VERCEL: "1", VERCEL_ENV: "preview" }]) {
    assert.doesNotThrow(() => assertProductionConfig(env));
  }
  for (const id of [SYNTHETIC_DB_ID, SYNTHETIC_DB_UUID, `https://www.notion.so/blog-${SYNTHETIC_DB_ID}?v=${SYNTHETIC_VIEW_ID}`]) {
    assert.doesNotThrow(() => assertProductionConfig({ ...production, NOTION_TOKEN: "fixture", NOTION_DATABASE_ID: id }));
  }
  assert.throws(() => assertProductionConfig(production), /NOTION_TOKEN.*NOTION_DATABASE_ID/);
  assert.throws(() => assertProductionConfig({ ...production, NOTION_TOKEN: "   ", NOTION_DATABASE_ID: SYNTHETIC_DB_ID }), /NOTION_TOKEN/);
  assert.throws(() => assertProductionConfig({
    ...production, NOTION_TOKEN: "private-token", NOTION_DATABASE_ID: "private-id", SITE_URL: "https://user:private-password@example.com",
  }), (error) => {
    assert.match(error.message, /NOTION_DATABASE_ID.*SITE_URL/);
    assert.doesNotMatch(error.message, /private-/);
    return true;
  });

  // 2. diagnoseNotionDatabaseSchema (matched, missing optional, and wrong-type columns)
  const mockDb = {
    title: [{ plain_text: "Demo Blog DB" }],
    properties: {
      Name: { type: "title" },
      Category: {
        type: "multi_select", // wrong type on purpose (should be select)
        multi_select: { options: [{ name: "技术" }] },
      },
      Tags: { type: "multi_select" },
      Date: { type: "date" },
    },
  };
  const mockResolved = {
    title: { name: "Name", type: "title" },
    category: null,
    tags: { name: "Tags", type: "multi_select" },
    excerpt: null,
    date: { name: "Date", type: "date" },
    readTime: null,
  };
  const schemaReport = diagnoseNotionDatabaseSchema(mockDb, mockResolved, {
    title: ["Name", "Title"],
    category: ["Category", "分类"],
    tags: ["Tags", "标签"],
    excerpt: ["Excerpt", "摘要"],
    date: ["Date", "发布日期"],
    readTime: ["ReadTime", "阅读时间"],
  });
  assert.equal(schemaReport.databaseTitle, "Demo Blog DB");
  assert.equal(schemaReport.matched.title.name, "Name");
  assert.equal(schemaReport.matched.tags.name, "Tags");
  assert.equal(schemaReport.typeMismatches.length, 1, "should detect Category property type mismatch");
  assert.equal(schemaReport.typeMismatches[0].columnName, "Category");
  assert.equal(schemaReport.typeMismatches[0].actualType, "multi_select");
  assert.deepEqual(
    schemaReport.missingOptional.map((item) => item.field).sort(),
    ["excerpt", "readTime"],
    "should report genuinely missing optional fields without duplicating mismatched fields",
  );

  // 3. diagnoseNotionError actionable hints
  const hints404 = diagnoseNotionError(
    { status: 404, notionCode: "object_not_found", message: "Could not find database" },
    { token: "ntn_example", databaseId: SYNTHETIC_DB_ID },
  );
  assert.ok(hints404.some((line) => line.includes("Connections")), "404 diagnostic should remind user to connect Integration");
  assert.ok(hints404.some((line) => line.includes("Client ID")), "404 diagnostic should warn against pasting Client ID");

  const hints401 = diagnoseNotionError(
    { status: 401, notionCode: "unauthorized", message: "API token is invalid" },
    { token: "bad_prefix_value", databaseId: SYNTHETIC_DB_ID },
  );
  assert.ok(hints401.some((line) => line.includes("ntn_")), "token prefix hint should trigger for non-ntn/secret tokens");
  assert.ok(hints401.some((line) => line.includes("401")), "401 diagnostic should explain invalid token causes");

  assert.ok(diagnoseNotionError({ notionCode: "multiple_data_sources_for_database" }).some(line => line.includes("单数据源")));
  const hints403 = diagnoseNotionError({ status: 403, notionCode: "restricted_resource" });
  assert.ok(hints403.some((line) => line.includes("Read content")), "403 diagnostic should point to Read content capability");

  // 4. rebrand-site pure helpers & guardrails
  assert.equal(normalizeSiteOrigin("https://blog.example.com/posts/?a=1#top"), "https://blog.example.com");
  assert.throws(() => normalizeSiteOrigin("ftp://example.com"), /must use http:\/\/ or https:\/\//);
  assert.throws(() => normalizeSiteOrigin("https://user:pass@example.com"), /embedded credentials/);
  assert.throws(() => normalizeBrandLabel("Bad <script>", { fieldName: "siteName", maxLength: 80 }), /angle brackets/);

  const baseConfig = {
    siteName: "Demo", siteUrl: "https://source.example.invalid",
    categoryNavigation: { featured: { name: "精选", label: "精选" }, order: ["精选"] },
  };
  for (const name of ["全部", "收藏"]) assert.doesNotThrow(() => buildRebrandedConfig(baseConfig, { featuredCategory: name }));

  const longTitleResult = buildRebrandedConfig(baseConfig, {
    siteName: "Alice's Very Long Engineering Blog",
  });
  assert.deepEqual(longTitleResult.warnings, []);

  for (const option of ["--name", "--url", "--featured", "--config"]) {
    for (const rest of [[], ["--dry-run"], ["   "]]) {
      assert.throws(() => parseRebrandArgs([option, ...rest], { SITE_NAME: "Ambient" }), /requires a value/);
    }
  }
  assert.throws(() => parseRebrandArgs(["--name", "Demo", "--dryrun"]), /Unknown argument/);
  assert.throws(() => parseRebrandArgs(["--name", "Demo", "--name", "Other"]), /Duplicate argument/);

  // parseArgs must not leak ambient SITE_URL when explicit CLI brand flag is provided without --from-env
  const explicitNameOnly = parseRebrandArgs(["--name", "Only Name"], { SITE_URL: "https://ambient.example.com" });
  assert.equal(explicitNameOnly.name, "Only Name");
  assert.equal(explicitNameOnly.url, "", "explicit CLI --name must not pull ambient SITE_URL from shell env");

  const fromEnvArgs = parseRebrandArgs(["--from-env"], {
    SITE_NAME: "Env Blog",
    SITE_URL: "https://env.example.com",
    FEATURED_CATEGORY: "推荐",
  });
  assert.equal(fromEnvArgs.name, "Env Blog");
  assert.equal(fromEnvArgs.url, "https://env.example.com");
  assert.equal(fromEnvArgs.featured, "推荐");

  const rebrandResult = buildRebrandedConfig(baseConfig, {
    siteName: "Alice Notes",
    siteUrl: "https://alice.example.com/",
    featuredCategory: "推荐",
  });
  assert.equal(rebrandResult.changed, true);
  assert.equal(rebrandResult.nextConfig.siteName, "Alice Notes");
  assert.equal(rebrandResult.nextConfig.siteUrl, "https://alice.example.com");
  assert.equal(rebrandResult.nextConfig.categoryNavigation.featured.name, "推荐");
  assert.equal(rebrandResult.nextConfig.categoryNavigation.featured.label, "推荐");
  assert.equal(rebrandResult.nextConfig.categoryNavigation.order[0], "推荐");

  const idempotentResult = buildRebrandedConfig(rebrandResult.nextConfig, {
    siteName: "Alice Notes",
    siteUrl: "https://alice.example.com",
    featuredCategory: "推荐",
  });
  assert.equal(idempotentResult.changed, false, "reapplying identical branding must be idempotent");

  // 5. End-to-end CLI rebrand + inject-site-meta in isolated temp workspace
  const rebrandFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-everything-rebrand-"));
  try {
    for (const file of ["index.html", "blog.html", "post.html", "manifest.webmanifest"]) {
      fs.copyFileSync(file, path.join(rebrandFixtureRoot, file));
    }
    fs.writeFileSync(path.join(rebrandFixtureRoot, "site.config.json"), JSON.stringify(baseConfig));
    fs.mkdirSync(path.join(rebrandFixtureRoot, "js"));
    fs.copyFileSync("js/app.js", path.join(rebrandFixtureRoot, "js/app.js"));

    // Guard: external --config without --no-sync must fail closed instead of mutating repo root
    assert.throws(
      () => execFileSync(
        process.execPath,
        [
          path.resolve("scripts/rebrand-site.mjs"),
          "--name",
          "Alice Notes",
          "--config",
          path.join(rebrandFixtureRoot, "site.config.json"),
        ],
        { stdio: "pipe", timeout: 10_000 },
      ),
      "external --config without --no-sync must fail closed",
    );

    const cliOut = execFileSync(
      process.execPath,
      [
        path.resolve("scripts/rebrand-site.mjs"),
        "--name",
        "Alice Notes",
        "--url",
        "https://alice.example.com/custom-path/",
        "--featured",
        "Q&A",
        "--no-sync",
        "--config",
        path.join(rebrandFixtureRoot, "site.config.json"),
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    const applied = JSON.parse(cliOut);
    assert.equal(applied.mode, "applied");
    assert.equal(applied.next.siteUrl, "https://alice.example.com");

    execFileSync(process.execPath, [path.resolve("scripts/inject-site-meta.mjs")], {
      cwd: rebrandFixtureRoot,
      stdio: "pipe",
      timeout: 10_000,
    });

    const rebrandedIndex = fs.readFileSync(path.join(rebrandFixtureRoot, "index.html"), "utf8");
    const rebrandedBlog = fs.readFileSync(path.join(rebrandFixtureRoot, "blog.html"), "utf8");
    const rebrandedPost = fs.readFileSync(path.join(rebrandFixtureRoot, "post.html"), "utf8");
    const rebrandedManifest = JSON.parse(fs.readFileSync(path.join(rebrandFixtureRoot, "manifest.webmanifest"), "utf8"));

    checkSiteBrand({
      config: JSON.parse(fs.readFileSync(path.join(rebrandFixtureRoot, "site.config.json"), "utf8")),
      siteName: "Alice Notes",
      indexHtml: rebrandedIndex,
      blogHtml: rebrandedBlog,
      postHtml: rebrandedPost,
      manifest: rebrandedManifest,
    });
    assert.ok(rebrandedIndex.includes('href="https://alice.example.com/"'), "rebranded index canonical should point to new origin");
    assert.ok(
      rebrandedIndex.includes(`/blog.html?category=${encodeURIComponent("Q&A")}`)
      && rebrandedIndex.includes('aria-label="Q&amp;A"'),
      "rebranded home featured CTA should properly escape HTML-special featured category names",
    );
  } finally {
    fs.rmSync(rebrandFixtureRoot, { recursive: true, force: true });
  }

  // 6. GitHub Actions rebrand-site.yml security & contract checks
  const rebrandWorkflow = fs.readFileSync(".github/workflows/rebrand-site.yml", "utf8");
  assert.doesNotMatch(rebrandWorkflow, /commit_to_branch|HEAD:\$TARGET_BRANCH|delivery_mode/);
  assert.match(rebrandWorkflow, /gh pr create/);
  assert.match(rebrandWorkflow, /GITHUB_REF_TYPE" != branch[\s\S]+git check-ref-format --branch[\s\S]+exit 1[\s\S]+actions\/checkout/);
  assert.match(rebrandWorkflow, /credential\.https:\/\/github\.com\.helper=!gh auth git-credential/);
  assert.doesNotMatch(rebrandWorkflow, /extraheader|base64|\$GH_TOKEN/i, "push must not expose credentials in command arguments");
  assert.match(rebrandWorkflow, /gh pr create failed[\s\S]+Open PR manually/);
  assert.ok(!rebrandWorkflow.includes("\r\n"), "rebrand-site.yml should use LF line endings");
  assert.ok(
    rebrandWorkflow.includes("actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0 # v7.0.0"),
    "rebrand workflow should pin checkout action by full commit SHA",
  );
  assert.ok(
    rebrandWorkflow.includes("persist-credentials: false"),
    "rebrand workflow should not leave checkout credentials persisted across npm ci",
  );
  assert.ok(
    rebrandWorkflow.includes("actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e # v6.4.0"),
    "rebrand workflow should pin setup-node action by full commit SHA",
  );
  assert.ok(rebrandWorkflow.includes("node scripts/rebrand-site.mjs --from-env"), "rebrand workflow should invoke rebrand-site CLI with --from-env");
  assert.ok(rebrandWorkflow.includes("npm run check"), "rebrand workflow should verify npm run check before committing");
  assert.ok(rebrandWorkflow.includes("npm run build"), "rebrand workflow should verify npm run build before committing");
  // Prevent GitHub Actions script injection: inputs.* must only appear in env mappings, never inside run shell lines
  const workflowLines = rebrandWorkflow.split("\n");
  let inRunBlock = false;
  let runIndent = 0;
  for (const line of workflowLines) {
    const trimmed = line.trim();
    const indent = line.length - line.trimStart().length;
    if (/^run:\s*\|?/.test(trimmed)) {
      assert.ok(!trimmed.includes("${{ inputs."), "workflow run line must not interpolate inputs.* directly");
      inRunBlock = trimmed.endsWith("|");
      runIndent = indent;
      continue;
    }
    if (inRunBlock) {
      if (trimmed && indent <= runIndent) {
        inRunBlock = false;
      } else if (trimmed) {
        assert.ok(!trimmed.includes("${{ inputs."), "workflow run block must not interpolate inputs.* directly (use env:)");
      }
    }
  }

  // 7. Notion CSV starter template contract
  const csvSource = fs.readFileSync("docs/notion-blog-template.csv", "utf8");
  assert.ok(!csvSource.includes("\r\n"), "docs/notion-blog-template.csv should use LF line endings");
  const csvLines = csvSource.trim().split("\n");
  assert.equal(
    csvLines[0],
    "Name,Category,Tags,Excerpt,Date,ReadTime,SourceId",
    "Notion starter CSV template should include the optional publisher identity column",
  );
  for (const row of csvLines.slice(1)) {
    // Ignore commas in quoted multi-select values, but count empty trailing fields.
    assert.equal(row.replace(/"(?:[^"]|"")*"/g, "").split(",").length, csvLines[0].split(",").length);
  }
  assert.ok(csvLines.length >= 3, "Notion starter CSV template should include at least 2 starter rows");
}
