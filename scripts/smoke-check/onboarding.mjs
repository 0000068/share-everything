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
} from "../rebrand-site.mjs";
import { checkSiteBrand } from "./site-brand.mjs";

export async function runOnboardingChecks({ assert }) {
  // 1. inspectDatabaseIdInput diagnostics
  const compactValid = inspectDatabaseIdInput("32485b780a2580eaa67ecf051676d693");
  assert.equal(compactValid.valid, true, "32-char hex Notion database ID should be valid");
  assert.equal(compactValid.normalizedId, "32485b780a2580eaa67ecf051676d693");

  const uuidValid = inspectDatabaseIdInput("32485b78-0a25-80ea-a67e-cf051676d693");
  assert.equal(uuidValid.valid, true, "dashed UUID Notion database ID should be valid");
  assert.equal(uuidValid.normalizedId, "32485b780a2580eaa67ecf051676d693");

  const appUrlInvalid = inspectDatabaseIdInput(
    "https://app.notion.com/p/32485b780a2580eaa67ecf051676d693?v=32485b780a2580baa3dc000cf1e2dab4&source=copy_link",
  );
  assert.equal(appUrlInvalid.valid, false, "full Notion URL should be flagged as invalid database ID");
  assert.equal(appUrlInvalid.looksLikeUrl, true, "full Notion URL should be recognized as URL");
  assert.equal(
    appUrlInvalid.extractedId,
    "32485b780a2580eaa67ecf051676d693",
    "URL diagnostic should extract exact 32-char ID before ?v=",
  );
  assert.ok(appUrlInvalid.hint.includes("32485b780a2580eaa67ecf051676d693"), "hint should guide user to the exact extracted ID");

  const shortInvalid = inspectDatabaseIdInput("not-a-valid-id");
  assert.equal(shortInvalid.valid, false, "malformed ID should be rejected");
  assert.equal(inspectDatabaseIdInput("").valid, false, "empty ID should be rejected");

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
    { token: "ntn_example", databaseId: "32485b780a2580eaa67ecf051676d693" },
  );
  assert.ok(hints404.some((line) => line.includes("Connections")), "404 diagnostic should remind user to connect Integration");
  assert.ok(hints404.some((line) => line.includes("Client ID")), "404 diagnostic should warn against pasting Client ID");

  const hints401 = diagnoseNotionError(
    { status: 401, notionCode: "unauthorized", message: "API token is invalid" },
    { token: "bad_prefix_value", databaseId: "32485b780a2580eaa67ecf051676d693" },
  );
  assert.ok(hints401.some((line) => line.includes("ntn_")), "token prefix hint should trigger for non-ntn/secret tokens");
  assert.ok(hints401.some((line) => line.includes("401")), "401 diagnostic should explain invalid token causes");

  const hints403 = diagnoseNotionError({ status: 403, notionCode: "restricted_resource" });
  assert.ok(hints403.some((line) => line.includes("Read content")), "403 diagnostic should point to Read content capability");

  // 4. rebrand-site pure helpers
  assert.equal(normalizeSiteOrigin("https://blog.example.com/posts/?a=1#top"), "https://blog.example.com");
  assert.throws(() => normalizeSiteOrigin("ftp://example.com"), /must use http:\/\/ or https:\/\//);
  assert.throws(() => normalizeSiteOrigin("https://user:pass@example.com"), /embedded credentials/);
  assert.throws(() => normalizeBrandLabel("Bad <script>", { fieldName: "siteName", maxLength: 80 }), /angle brackets/);

  const baseConfig = JSON.parse(fs.readFileSync("site.config.json", "utf8"));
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
    for (const file of ["index.html", "blog.html", "post.html", "manifest.webmanifest", "site.config.json"]) {
      fs.copyFileSync(file, path.join(rebrandFixtureRoot, file));
    }
    fs.mkdirSync(path.join(rebrandFixtureRoot, "js"));
    fs.copyFileSync("js/app.js", path.join(rebrandFixtureRoot, "js/app.js"));

    const cliOut = execFileSync(
      process.execPath,
      [
        path.resolve("scripts/rebrand-site.mjs"),
        "--name",
        "Alice Notes",
        "--url",
        "https://alice.example.com/custom-path/",
        "--featured",
        "推荐",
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
      siteName: "Alice Notes",
      indexHtml: rebrandedIndex,
      blogHtml: rebrandedBlog,
      postHtml: rebrandedPost,
      manifest: rebrandedManifest,
    });
    assert.ok(rebrandedIndex.includes('href="https://alice.example.com/"'), "rebranded index canonical should point to new origin");
    assert.ok(
      rebrandedIndex.includes(`/blog.html?category=${encodeURIComponent("推荐")}`),
      "rebranded home featured CTA should follow updated featured category",
    );
  } finally {
    fs.rmSync(rebrandFixtureRoot, { recursive: true, force: true });
  }

  // 6. GitHub Actions rebrand-site.yml security & contract checks
  const rebrandWorkflow = fs.readFileSync(".github/workflows/rebrand-site.yml", "utf8");
  assert.ok(!rebrandWorkflow.includes("\r\n"), "rebrand-site.yml should use LF line endings");
  assert.ok(
    rebrandWorkflow.includes("actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0 # v7.0.0"),
    "rebrand workflow should pin checkout action by full commit SHA",
  );
  assert.ok(
    rebrandWorkflow.includes("actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e # v6.4.0"),
    "rebrand workflow should pin setup-node action by full commit SHA",
  );
  assert.ok(rebrandWorkflow.includes("node scripts/rebrand-site.mjs"), "rebrand workflow should invoke rebrand-site CLI");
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
    "Name,Category,Tags,Excerpt,Date,ReadTime",
    "Notion starter CSV template should match the 6 recommended columns",
  );
  assert.ok(csvLines.length >= 3, "Notion starter CSV template should include at least 2 starter rows");
}
