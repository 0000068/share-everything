import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { prepareWebpImage } from "../publisher/image-prep.mjs";
import {
  estimateReadTime,
  collectImageRefs,
  findInlineImages,
  markdownToNotionBlocks,
  parseFrontmatter,
  parseInlineRichText,
} from "../publisher/markdown-to-notion.mjs";
import { buildNotionProperties, parseRetryAfterMs } from "../publisher/notion-write.mjs";
import { runPublicationWorkflowChecks } from "./publication-workflow.mjs";

function checkMarkdownBoundaries(assert) {
  const titledImages = [
    "Before",
    '![Caption](./img.png "optional title")',
    "![](<./photo one.png> 'Title as caption')",
    "![Remote](https://example.test/img.png (Title))",
  ].join("\n");
  const blocks = markdownToNotionBlocks(titledImages, { requireHttpsImages: false });
  assert.equal(blocks[0].type, "paragraph");
  assert.deepEqual(collectImageRefs("", blocks), ["./img.png", "./photo one.png", "https://example.test/img.png"]);
  assert.equal(blocks[1].image.caption[0].text.content, "Caption");
  assert.equal(blocks[2].image.caption[0].text.content, "Title as caption");
  assert.deepEqual(findInlineImages(titledImages), []);

  const fenced = ["~~~~ js", "```", "~~~", 'text ![ignored](./x.png "example")', "![ignored](./y.png)", "~~~~~", "After"].join("\n");
  const [code, paragraph] = markdownToNotionBlocks(fenced);
  assert.equal(code.code.language, "javascript");
  assert.match(code.code.rich_text[0].text.content, /ignored/);
  assert.equal(paragraph.paragraph.rich_text[0].text.content, "After");
  assert.deepEqual(findInlineImages(fenced + '\ntext ![inline](./real.png "title")'), [{ line: 8, target: "./real.png" }]);
  assert.equal(estimateReadTime(`~~~\n${"word ".repeat(500)}\n~~~`), "1 分钟");

  for (const nested of ["- outer\n  - inner", "1. outer\n\n   - [ ] inner", "- [x] outer\n\t1. inner"]) {
    assert.throws(() => markdownToNotionBlocks(nested), /Nested lists/, "must never silently flatten nested items");
  }
  const siblings = parseFrontmatter("---\ntitle: Flat\n---\n\n  - one\n  - two");
  assert.equal(markdownToNotionBlocks(siblings.body).length, 2);

  const table = markdownToNotionBlocks([
    "| A\\|B | C |", "| --- | --- |", "| ab\\|cd | last |", "| `x|y` | `x\\|y` |",
    "``a`|b`` | final\\|", "a\\\\| b",
  ].join("\n"))[0].table;
  assert.deepEqual(table.children.map(row => row.table_row.cells.map(cell => cell[0].text.content)), [
    ["A|B", "C"], ["ab|cd", "last"], ["x|y", "x|y"], ["a`|b", "final|"], ["a\\", "b"],
  ]);
  assert.equal(table.children[2].table_row.cells[0][0].annotations.code, true);
  assert.throws(() => markdownToNotionBlocks("a|b\n---|---\n1|2|3"), /more cells than the header/);

  for (const malformed of ["$$a=b\n\nnext paragraph", "$$\nx", "$$$$", "$$a$$ trailing\n\nnext", "$$\nx\n$$ trailing", "$$x$$ and $$y$$"]) {
    assert.throws(() => markdownToNotionBlocks(malformed), /display equation/, "malformed equations must not capture prose");
  }
  const math = markdownToNotionBlocks("$$x$$\n$$a\n+b$$\nAfter");
  assert.equal(math[0].equation.expression, "x");
  assert.equal(math[1].equation.expression, "a\n+b");
  assert.equal(math[2].paragraph.rich_text[0].text.content, "After");
  assert.equal(markdownToNotionBlocks("$$x=\\$$$")[0].equation.expression, "x=\\$");
  assert.equal(parseInlineRichText("Before $$x$$ after")[0].text.content, "Before $$x$$ after");
}

function checkMetadataBoundaries(assert, columns) {
  const build = meta => buildNotionProperties({ title: "T", ...meta }, "", columns);
  for (const date of ["2026-02-31", "2100-02-29", "2025-04-31T12:00Z", "2024-01-01T24:00Z", "2026-01-01T09:60Z", "2026-12-31T12:34+24:00"]) {
    assert.throws(() => build({ date }), /Invalid frontmatter 'date'/, date);
  }
  for (const date of ["2000-02-29", "2024-02-29T23:59:59.123Z", "2024-03-01T00:10+08:00"]) {
    assert.equal(build({ date }).Date.date.start, date, "validate the local calendar day, not its UTC equivalent");
  }
  const limit = "文".repeat(100);
  assert.equal(build({ category: limit, tags: [limit] }).Tags.multi_select[0].name, limit);
  assert.throws(() => build({ category: limit + "x" }), /option names/);
  assert.throws(() => build({ tags: ["ok", limit + "x"] }), /option names/);
  assert.throws(() => build({ tags: [" "] }), /option names/);

  const overrides = { NOTION_CATEGORY_PROPERTY_NAMES: "Missing, Topic", NOTION_TAGS_PROPERTY_NAME: "Labels" };
  const custom = buildNotionProperties({ title: "T", category: "C", tags: ["A"] }, "", {
    ...columns, Topic: { type: "select" }, Labels: { type: "multi_select" },
  }, [], undefined, overrides);
  assert.equal(custom.Topic.select.name, "C");
  assert.deepEqual(custom.Labels.multi_select, [{ name: "A" }]);
  assert.equal(build({ category: "Default" }).Category.select.name, "Default", "per-run overrides must not leak");
}

export async function runPublisherChecks({ assert }) {
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "share-everything-publisher-"));
  try {
    // 1. Image prep: WebP conversion, resize clamp, EXIF/GPS stripping, deterministic SHA-256 key
    const samplePngPath = path.join(fixtureDir, "sample photo.png");
    const pngBuffer = await sharp({
      create: {
        width: 2400,
        height: 1200,
        channels: 3,
        background: { r: 24, g: 132, b: 224 },
      },
    })
      .withExif({
        IFD0: {
          Make: "TestCamera",
          Software: "SensitiveDeviceInfo",
        },
      })
      .png()
      .toBuffer();
    fs.writeFileSync(samplePngPath, pngBuffer);

    const assetsOutDir = path.join(fixtureDir, "assets-out");
    const prepared = await prepareWebpImage(samplePngPath, {
      outputDir: assetsOutDir,
      publicOrigin: "https://cdn.example.test/",
    });
    const outBytes = fs.readFileSync(prepared.localWebpPath);
    const expectedSha = crypto.createHash("sha256").update(outBytes).digest("hex");
    const outMeta = await sharp(outBytes).metadata();

    assert.equal(outMeta.format, "webp", "prepareWebpImage should output WebP bytes");
    assert.equal(outMeta.width, 1920, "prepareWebpImage should clamp oversized images to 1920px wide");
    assert.equal(outMeta.height, 960, "prepareWebpImage should preserve aspect ratio");
    assert.equal(outMeta.exif, undefined, "prepareWebpImage should strip EXIF/GPS metadata");
    assert.equal(prepared.sha256, expectedSha, "prepareWebpImage sha256 should match final WebP output bytes");
    assert.equal(prepared.objectKey, `images/v1/${expectedSha}.webp`, "prepareWebpImage should use versioned SHA-256 key");
    assert.equal(
      prepared.publicUrl,
      `https://cdn.example.test/images/v1/${expectedSha}.webp`,
      "prepareWebpImage should normalize publicOrigin without double slashes",
    );
    assert.equal(prepared.cacheControl, "public, max-age=31536000, immutable", "prepareWebpImage should set immutable cache header");

    await assert.rejects(
      prepareWebpImage(samplePngPath, {
        outputDir: assetsOutDir,
        publicOrigin: "http://insecure.example.test",
      }),
      /must use https:/,
      "prepareWebpImage should reject non-HTTPS public origins",
    );

    // 2. Frontmatter parser (BOM, CRLF, inline arrays, YAML lists, quoted strings)
    const parsedFm = parseFrontmatter([
      "\uFEFF---",
      'title: "Hello: Blog"',
      "category: 技术",
      "tags: [Notion, 'Cloudflare R2']",
      "list_items:",
      "  - item-one",
      "  - item-two",
      "date: 2026-12-02",
      "---",
      "",
      "Body line.",
    ].join("\r\n"));
    assert.equal(parsedFm.meta.title, "Hello: Blog", "parseFrontmatter should unquote quoted values");
    assert.equal(parsedFm.meta.category, "技术", "parseFrontmatter should parse scalar values");
    assert.deepEqual(parsedFm.meta.tags, ["Notion", "Cloudflare R2"], "parseFrontmatter should parse inline arrays");
    assert.deepEqual(parsedFm.meta.list_items, ["item-one", "item-two"], "parseFrontmatter should parse multiline arrays");
    assert.equal(parsedFm.body, "Body line.", "parseFrontmatter should trim body after closing fence");

    // 3. Inline rich-text parser (math, currency safety, escapes, links, formatting, chunking)
    const rich = parseInlineRichText(
      "Price \\$100, math $E = mc^2$, `code()`, **bold**, *em*, ***bi***, ~~del~~, [ok](https://example.com), [rel](/posts/123) and [bad](javascript:alert(1))",
      { siteOrigin: "https://blog.example.test" },
    );
    assert.ok(
      rich.some((t) => t.type === "text" && t.text.content.includes("$100")),
      "parseInlineRichText should unescape literal dollars without triggering math",
    );
    assert.ok(
      rich.some((t) => t.type === "equation" && t.equation.expression === "E = mc^2"),
      "parseInlineRichText should parse inline $math$ equations",
    );
    assert.ok(
      rich.some((t) => t.type === "text" && t.annotations?.code && t.text.content === "code()"),
      "parseInlineRichText should parse inline code",
    );
    assert.ok(
      rich.some((t) => t.type === "text" && t.annotations?.bold && !t.annotations?.italic && t.text.content === "bold"),
      "parseInlineRichText should parse bold spans",
    );
    assert.ok(
      rich.some((t) => t.type === "text" && t.annotations?.italic && !t.annotations?.bold && t.text.content === "em"),
      "parseInlineRichText should parse italic spans",
    );
    assert.ok(
      rich.some((t) => t.type === "text" && t.annotations?.bold && t.annotations?.italic && t.text.content === "bi"),
      "parseInlineRichText should parse bold-italic spans",
    );
    assert.ok(
      rich.some((t) => t.type === "text" && t.annotations?.strikethrough && t.text.content === "del"),
      "parseInlineRichText should parse strikethrough spans",
    );
    assert.ok(
      rich.some((t) => t.type === "text" && t.text.link?.url === "https://example.com/" && t.text.content === "ok"),
      "parseInlineRichText should allow https links",
    );
    assert.ok(
      rich.some((t) => t.type === "text" && t.text.link?.url === "https://blog.example.test/posts/123" && t.text.content === "rel"),
      "parseInlineRichText should resolve root-relative links to absolute siteOrigin URLs for Notion API",
    );
    assert.ok(
      !rich.some((t) => t.text?.link?.url?.startsWith("javascript:")),
      "parseInlineRichText must reject javascript: links",
    );

    // Without siteOrigin, root-relative links must not emit invalid relative Notion URLs
    const noOriginRel = parseInlineRichText("See [internal](/posts/123)");
    assert.ok(!noOriginRel.some((t) => t.text?.link?.url), "root-relative links without siteOrigin must stay plain text");

    // Currency spans must not trigger inline math
    const currencyRich = parseInlineRichText("Costs $5 and $10 total.");
    assert.ok(!currencyRich.some((t) => t.type === "equation"), "currency values like '$5 and $10' must not parse as equations");

    const longRich = parseInlineRichText("a".repeat(4200));
    assert.equal(longRich.length, 3, "parseInlineRichText should chunk strings over Notion's 2000-char limit");
    assert.ok(longRich.every((t) => t.text.content.length <= 1900), "every Notion rich_text chunk must stay within limit");

    // 4. Local image extraction, inline-image detection, fenced info-strings & nested fences
    checkMarkdownBoundaries(assert);
    const sampleBody = [
      "# Main Heading",
      "#### Clamped H4",
      "",
      "Paragraph with $a^2 + b^2 = c^2$.",
      "",
      "> [!TIP]",
      "> Helpful callout body.",
      "",
      "> Regular quote.",
      "",
      '```js title="demo.js"',
      "const ignored = '![not-a-real-image](./ignored.png)';",
      "```",
      "",
      "````md",
      "```ts",
      "const nested = 1;",
      "```",
      "````",
      "",
      "$$",
      "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
      "$$",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| **1** | `two` |",
      "",
      "- [x] Done task",
      "- [ ] Open task",
      "- Bullet item",
      "1. Numbered item",
      "",
      "---",
      "",
      "![Sample Caption](<./sample photo.png>)",
      "![Remote](https://external.example.test/already-hosted.webp)",
    ].join("\n");

    const extracted = collectImageRefs("./sample photo.png", markdownToNotionBlocks(sampleBody, { requireHttpsImages: false }));
    assert.deepEqual(
      extracted,
      ["./sample photo.png", "https://external.example.test/already-hosted.webp"],
      "extractLocalImageRefs should deduplicate local refs, handle angle-bracket paths, and ignore code blocks & remote URLs",
    );

    const inlineCheckBody = "Here is ![inline](./inline.png) embedded in text.";
    assert.deepEqual(collectImageRefs("", markdownToNotionBlocks(inlineCheckBody)), [], "inline images inside paragraphs must not be silently queued for R2 upload");
    assert.equal(findInlineImages(inlineCheckBody).length, 1, "findInlineImages should flag inline images embedded in paragraphs");

    assert.throws(
      () => markdownToNotionBlocks(sampleBody),
      /must resolve to an https:\/\//,
      "markdownToNotionBlocks should refuse unresolved local image paths by default",
    );

    // Notion API payload caps
    assert.throws(
      () => markdownToNotionBlocks(`$$${"x".repeat(1001)}$$`),
      /1000-character limit/,
      "equations exceeding 1000 chars must fail fast before calling Notion",
    );
    const oversizedTable = ["| A |", "| --- |", ...Array.from({ length: 100 }, (_, idx) => `| ${idx} |`)].join("\n");
    assert.throws(
      () => markdownToNotionBlocks(oversizedTable),
      /100-row per-block limit/,
      "tables exceeding 100 rows must fail fast before calling Notion",
    );

    const blocks = markdownToNotionBlocks(sampleBody, {
      resolveImageUrl: (raw) => (raw === "./sample photo.png" ? prepared.publicUrl : raw),
    });
    const types = blocks.map((b) => b.type);
    assert.deepEqual(types, [
      "heading_1",
      "heading_3",
      "paragraph",
      "callout",
      "quote",
      "code",
      "code",
      "equation",
      "table",
      "to_do",
      "to_do",
      "bulleted_list_item",
      "numbered_list_item",
      "divider",
      "image",
      "image",
    ], "markdownToNotionBlocks should map every supported Markdown construct (including info-string & 4-backtick fences)");
    assert.equal(blocks[3].callout.icon.emoji, "💡", "TIP callout should map to 💡 emoji");
    assert.equal(blocks[5].code.language, "javascript", "js code fence with info-string metadata should normalize to javascript");
    assert.equal(blocks[6].code.language, "markdown", "4-backtick markdown fence should preserve inner 3-backtick block without swallowing trailing prose");
    assert.equal(blocks[8].table.table_width, 2, "table block should preserve column count");
    assert.equal(blocks[8].table.children.length, 2, "table block should preserve header and body rows");
    assert.equal(blocks[9].to_do.checked, true, "checked todo should set checked=true");
    assert.equal(blocks[10].to_do.checked, false, "unchecked todo should set checked=false");
    assert.equal(blocks[14].image.external.url, prepared.publicUrl, "local image block should resolve to HTTPS R2 URL");
    assert.equal(blocks[14].image.caption[0].text.content, "Sample Caption", "image caption should carry through");

    // 5. Dynamic Notion property builder, validation & Retry-After parser
    const mockDbProps = {
      Name: { type: "title" },
      Category: { type: "select" },
      Tags: { type: "multi_select" },
      Excerpt: { type: "rich_text" },
      Date: { type: "date" },
      ReadTime: { type: "rich_text" },
    };
    checkMetadataBoundaries(assert, mockDbProps);
    const notionProps = buildNotionProperties(
      {
        title: "测试文章",
        category: "技术",
        tags: ["R2", "Notion"],
        excerpt: "这是一篇测试摘要。",
        date: "2026-12-02",
      },
      sampleBody,
      mockDbProps,
    );
    assert.equal(notionProps.Name.title[0].text.content, "测试文章");
    assert.equal(notionProps.Category.select.name, "技术");
    assert.deepEqual(notionProps.Tags.multi_select, [{ name: "R2" }, { name: "Notion" }]);
    assert.equal(notionProps.Date.date.start, "2026-12-02");
    assert.equal(notionProps.ReadTime.rich_text[0].text.content, estimateReadTime(sampleBody));

    assert.throws(
      () => buildNotionProperties({ title: "T", category: "A, B" }, "", mockDbProps),
      /cannot contain commas/,
      "select option with comma must be rejected before calling Notion",
    );
    assert.throws(
      () => buildNotionProperties({ title: "T", tags: ["ok", "bad,tag"] }, "", mockDbProps),
      /cannot contain commas/,
      "multi_select option with comma must be rejected before calling Notion",
    );
    assert.throws(
      () => buildNotionProperties({ title: "T", date: "2026-12-02 # comment" }, "", mockDbProps),
      /Invalid frontmatter 'date'/,
      "non-ISO date string must be rejected before calling Notion",
    );

    const fixedNow = Date.UTC(2026, 11, 2, 8, 0, 0);
    assert.equal(parseRetryAfterMs("3", fixedNow), 3000, "numeric Retry-After seconds should convert to ms");
    assert.equal(
      parseRetryAfterMs("Wed, 02 Dec 2026 08:00:05 GMT", fixedNow),
      5000,
      "HTTP-date Retry-After should parse to bounded ms without NaN",
    );
    assert.equal(parseRetryAfterMs("invalid-header", fixedNow), 2000, "invalid Retry-After should fall back cleanly to 2000ms");

    // 6. End-to-end CLI --dry-run (no external network, isolated temp dirs)
    const mdPath = path.join(fixtureDir, "post.md");
    const statePath = path.join(fixtureDir, "state.json");
    const cliAssetsDir = path.join(fixtureDir, "cli-assets");
    fs.writeFileSync(mdPath, [
      "---",
      "title: End-to-End Dry Run",
      "source_id: dry-run-smoke-test",
      "category: 技术",
      "tags: [Test]",
      "excerpt: Smoke check dry-run article",
      "date: 2026-12-02",
      "cover: ./sample photo.png",
      "---",
      "",
      sampleBody,
    ].join("\n"), "utf8");

    const cliOutput = execFileSync(
      process.execPath,
      [
        path.resolve("scripts/publisher/publish.mjs"),
        "--file",
        mdPath,
        "--dry-run",
        "--offline",
        "--state",
        statePath,
        "--manifest",
        path.join(fixtureDir, "preview.json"),
        "--assets-dir",
        cliAssetsDir,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          NOTION_DATABASE_ID: "a".repeat(32),
          R2_BUCKET_NAME: "fixture",
          CLOUDFLARE_ACCOUNT_ID: "fixture",
          SITE_URL: "https://blog.example.test",
          R2_PUBLIC_ORIGIN: "https://cdn.example.test",
        },
        timeout: 15_000,
      },
    );
    const summary = JSON.parse(cliOutput);
    assert.equal(summary.mode, "dry-run", "CLI dry-run should output dry-run mode");
    assert.equal(summary.sourceId, "dry-run-smoke-test", "CLI dry-run should preserve source_id");
    assert.equal(summary.preparedImages.length, 1, "CLI dry-run should prepare deduplicated local images once");
    assert.equal(summary.coverUrl, prepared.publicUrl, "CLI dry-run should resolve cover to deterministic R2 URL");
    assert.equal(summary.blockCount, 16, "CLI dry-run should count all converted Notion blocks");
    assert.equal(summary.atomicSingleRequest, true, "CLI dry-run should report single-request atomicity for <=100 blocks");
    assert.ok(fs.existsSync(summary.preparedImages[0].localWebpPath), "CLI dry-run should materialize compressed WebP into --assets-dir");
    assert.ok(!fs.existsSync(statePath), "CLI dry-run must not mutate publisher state file");
    await runPublicationWorkflowChecks({ assert, fixtureDir, pngBuffer });
  } finally {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
}
