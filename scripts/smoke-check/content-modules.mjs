export function runContentModuleChecks(context) {
  const {
    assert,
    expectIncludes,
    expectNotIncludes,
    notionArticleRendererHelpers,
    notionArticleRendererJs,
    notionContentHelpers,
    notionContentJs,
    notionContentSharedHelpers,
    notionContentSharedJs,
    notionContentUrlHelpers,
    notionContentUrlJs,
    notionContentUtilsHelpers,
    notionContentUtilsJs,
  } = context;


  expectIncludes(notionContentSharedJs, "root.NotionContentShared", "notion-content-shared.js should publish a browser global");
  expectIncludes(notionContentUtilsJs, "root.NotionContentUtils", "notion-content-utils.js should publish a browser utility global");
  expectIncludes(notionContentUrlJs, "root.NotionContentUrl", "notion-content-url.js should publish a browser URL helper global");
  expectIncludes(notionArticleRendererJs, "root.NotionArticleRenderer", "notion-article-renderer.js should publish a browser article renderer global");
  expectIncludes(notionContentJs, "root.NotionContent", "shared notion content module should publish a browser global");
  expectIncludes(notionContentJs, "module.exports = exported;", "shared notion content module should support CommonJS consumers");
  expectIncludes(notionContentJs, 'require("./notion-content-shared")', "shared notion content module should import extracted shared constants in CommonJS");
  expectIncludes(notionContentJs, 'require("./notion-content-utils")', "shared notion content module should import extracted pure utilities in CommonJS");
  expectIncludes(notionContentJs, 'require("./notion-content-url")', "shared notion content module should import extracted URL helpers in CommonJS");
  expectIncludes(notionContentJs, 'require("./notion-article-renderer")', "shared notion content module should import extracted article renderer in CommonJS");
  expectIncludes(notionContentJs, "root?.NotionContentShared", "shared notion content module should read extracted constants from the browser global");
  expectIncludes(notionContentJs, "root?.NotionContentUtils", "shared notion content module should read extracted pure utilities from the browser global");
  expectIncludes(notionContentJs, "root?.NotionContentUrl", "shared notion content module should read extracted URL helpers from the browser global");
  expectIncludes(notionContentJs, "root?.NotionArticleRenderer", "shared notion content module should read the article renderer from the browser global");
  expectIncludes(notionContentJs, "notion-content.js dependencies missing or wrong type", "shared notion content module should fail loudly when the browser load order is wrong");
  expectIncludes(notionContentJs, "missingDependencies.join", "shared notion content module should name the missing browser load-order dependency");

  expectIncludes(notionContentUtilsJs, "function resolveNotionContentSchema", "notion-content-utils.js should own Notion schema resolution");
  expectIncludes(notionContentUtilsJs, "function getPageProperty", "notion-content-utils.js should own schema-based page property lookup");
  expectIncludes(notionContentUtilsJs, "function buildPostSearchText", "notion-content-utils.js should own post search text normalization");
  expectIncludes(notionContentUrlJs, "function sanitizeUrl", "notion-content-url.js should own URL sanitization");
  expectIncludes(notionContentUrlJs, "function resolveShareImageUrl", "notion-content-url.js should own share image URL stability checks");
  expectIncludes(notionContentUrlJs, 'const SAFE_IMAGE_PROTOCOLS = new Set(["https:"])', "notion-content-url.js should align external image URL policy with production CSP");
  expectIncludes(notionArticleRendererJs, "function createPostArticleRenderer", "notion-article-renderer.js should expose the article renderer factory");
  expectIncludes(notionArticleRendererJs, "function renderPostArticle", "notion-article-renderer.js should own article shell rendering");
  expectNotIncludes(notionContentJs, "function findPropertyEntry", "shared notion content renderer should not keep schema lookup internals inline");
  expectNotIncludes(notionContentJs, "function buildPostSearchText", "shared notion content renderer should not keep post search normalization inline");
  expectNotIncludes(notionContentJs, "function sanitizeUrl", "shared notion content renderer should not keep URL sanitization inline");
  expectNotIncludes(notionContentJs, "function resolveShareImageUrl", "shared notion content renderer should not keep share image URL checks inline");
  expectNotIncludes(notionContentJs, "function renderPostArticle", "shared notion content renderer should not keep article shell rendering inline");

  expectIncludes(notionContentJs, "function mapNotionPage", "shared notion content module should own notion page mapping");
  expectIncludes(notionContentJs, "function renderBlocks", "shared notion content module should own block rendering");
  expectIncludes(notionContentJs, "function createBlockRenderers", "shared notion content module should register block renderers by type");
  expectIncludes(notionContentJs, "const blockRenderers = createBlockRenderers()", "shared notion content module should keep renderer dispatch in a registry");
  expectNotIncludes(notionContentJs, "switch (block.type)", "shared notion content renderer should avoid a central block-type switch");
  expectIncludes(notionContentJs, "function renderMathExpression", "shared notion content module should render Notion equations without exposing LaTeX as code");
  expectIncludes(notionContentJs, "application/x-tex", "shared notion content module should keep the original TeX only as MathML annotation");
  expectIncludes(notionContentJs, "resolveDisplayImageUrl", "shared notion content module should expose a display-safe image resolver");
  expectIncludes(notionContentJs, "REMOTE_BLOG_CATEGORIES", "shared notion content module should centralize remote blog category definitions");
  expectIncludes(notionContentJs, "BOOKMARK_ONLY_CATEGORIES", "shared notion content module should centralize bookmark-only category definitions");
  expectIncludes(notionContentJs, "table: () => ({", "shared notion content module should preserve Notion table blocks");
  expectIncludes(notionContentJs, "buildResourceBlock(", "shared notion content module should preserve file-like Notion blocks");
  expectIncludes(notionContentJs, "buildUnsupportedBlock(", "shared notion content module should surface unsupported blocks instead of dropping them");
  expectIncludes(notionContentJs, "table_of_contents: () => ({ type })", "shared notion content module should preserve table of contents blocks for semantic rendering");
  expectIncludes(notionContentJs, "function renderTableOfContentsBlock", "shared notion content module should build semantic table of contents navigation");
  expectIncludes(notionContentJs, "function renderBookmarkBlock", "shared notion content module should render bookmark blocks as semantic cards");
  expectIncludes(notionContentJs, "function renderEmbedBlock", "shared notion content module should render embed resources through a dedicated renderer");
  expectIncludes(notionContentJs, "shouldOpenLinkInNewTab", "shared notion content module should distinguish internal rich-text links from external links");

  assert.equal(
    notionContentSharedHelpers.ALL_CATEGORY,
    "\u5168\u90e8",
    "notion-content-shared.js should expose the canonical all-posts category label",
  );
  assert.equal(
    notionContentSharedHelpers.BOOKMARK_CATEGORY,
    "\u6536\u85cf",
    "notion-content-shared.js should expose the canonical bookmark category label",
  );
  assert.ok(
    notionContentSharedHelpers.getRemoteBlogCategories().some(
      (category) => category.name && category.name !== notionContentSharedHelpers.ALL_CATEGORY,
    ),
    "notion-content-shared.js should publish the remote category list for client pages",
  );
  assert.equal(
    notionContentHelpers.ALL_CATEGORY,
    notionContentSharedHelpers.ALL_CATEGORY,
    "notion-content.js should re-export the shared all-posts category label",
  );
  assert.equal(
    notionContentHelpers.BOOKMARK_CATEGORY,
    notionContentSharedHelpers.BOOKMARK_CATEGORY,
    "notion-content.js should re-export the shared bookmark category label",
  );
  assert.equal(
    notionContentUtilsHelpers.buildPostSearchText({
      title: "  Hello  ",
      excerpt: "World",
      tags: ["Tag One", "", "Tag Two"],
    }),
    "hello world tag one tag two",
    "notion-content-utils.js should provide the canonical post search text normalizer",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("rgb(0 0 0 / 50%)", "fallback"),
    "rgb(0 0 0 / 50%)",
    "notion-content-utils.js should accept CSS Color Level 4 rgb syntax",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("oklch(62% 0.18 250)", "fallback"),
    "oklch(62% 0.18 250)",
    "notion-content-utils.js should accept oklch colors",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("color-mix(in srgb, #112233 40%, white)", "fallback"),
    "color-mix(in srgb, #112233 40%, white)",
    "notion-content-utils.js should accept conservative color-mix syntax",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("rgb(var(--unsafe))", "fallback"),
    "fallback",
    "notion-content-utils.js should reject CSS variables in inline color values",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("oklch(62% 0.18 250);background:url(x)", "fallback"),
    "fallback",
    "notion-content-utils.js should reject inline style breakouts",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("rgb(0,0,0) env(x)", "fallback"),
    "fallback",
    "notion-content-utils.js should reject trailing CSS functions outside the outer color call",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("color-mix(in srgb, env(x), red)", "fallback"),
    "fallback",
    "notion-content-utils.js should reject non-allowlisted nested CSS functions",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("rgb((0,0,0)", "fallback"),
    "fallback",
    "notion-content-utils.js should reject unbalanced nested parentheses in CSS colors",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("color-mix(in srgb, rgb(0 0 0) 50%, oklch(70% 0.1 200))", "fallback"),
    "color-mix(in srgb, rgb(0 0 0) 50%, oklch(70% 0.1 200))",
    "notion-content-utils.js should accept allowlisted nested color functions",
  );
  assert.equal(
    notionContentUtilsHelpers.sanitizeCssColorValue("rgb(calc(10 + 20) 0 0)", "fallback"),
    "rgb(calc(10 + 20) 0 0)",
    "notion-content-utils.js should accept calc() nested inside CSS color functions",
  );
  assert.equal(
    notionContentSharedHelpers.getCategoryColor("constructor"),
    notionContentSharedHelpers.DEFAULT_CATEGORY_COLOR,
    "notion-content-shared.js should ignore Object.prototype keys in getCategoryColor",
  );
  assert.equal(
    notionContentSharedHelpers.gradientForCategory("toString"),
    notionContentSharedHelpers.DEFAULT_COVER_GRADIENT,
    "notion-content-shared.js should ignore Object.prototype keys in gradientForCategory",
  );
  assert.equal(
    notionContentUtilsHelpers.getPageProperty({ properties: {} }, { name: "toString" }),
    null,
    "notion-content-utils.js should ignore inherited Object.prototype properties in getPageProperty",
  );
  assert.equal(
    notionContentUtilsHelpers.getPageProperty({ properties: { Custom: null } }, { name: "Custom" }, ["Fallback"]),
    null,
    "notion-content-utils.js should tolerate null own page properties without throwing",
  );
  const extractedSchema = notionContentUtilsHelpers.resolveNotionContentSchema({
    properties: {
      Name: { id: "title-id", name: "Name", type: "title" },
      "\u5206\u7c7b": { id: "category-id", name: "\u5206\u7c7b", type: "select" },
    },
  });
  assert.equal(extractedSchema.title.name, "Name", "notion-content-utils.js should resolve title schema entries");
  assert.equal(extractedSchema.category.name, "\u5206\u7c7b", "notion-content-utils.js should resolve localized category schema entries");
  assert.equal(
    notionContentUrlHelpers.resolveDisplayImageUrl("http://cdn.example.com/cover.png", "https://example.com"),
    null,
    "notion-content-url.js should reject external http images that production CSP would block",
  );
  assert.equal(
    notionContentUrlHelpers.resolveDisplayImageUrl(
      "https://user:password@cdn.example.com/cover.png",
      "https://example.com",
    ),
    null,
    "notion-content-url.js should reject credential-bearing image URLs",
  );
  assert.equal(
    notionContentUrlHelpers.resolveProxiedDisplayImageUrl("/cover.png", "http://localhost:3000"),
    "http://localhost:3000/cover.png",
    "notion-content-url.js should still allow same-origin local image URLs",
  );
  assert.equal(
    notionContentUrlHelpers.resolveCoverImageUrl("/cover.png", "http://localhost:3000"),
    "http://localhost:3000/cover.png",
    "notion-content-url.js should keep same-origin cover images direct",
  );
  assert.equal(notionContentUrlHelpers.resolveProxiedDisplayImageUrl("/cover.png"), "/cover.png");
  assert.equal(notionContentUrlHelpers.resolveCoverImageUrl("/cover.png"), "/cover.png");
  assert.equal(notionContentUrlHelpers.sanitizeUrl("#section", new Set(["https:"])), "#section");
  const imageProxySignature = "a".repeat(43);
  assert.equal(
    notionContentUrlHelpers.resolveCoverImageUrl(
      "https://assets.example.com/legacy-cover.png",
      "https://example.com",
    ),
    "https://assets.example.com/legacy-cover.png",
    "notion-content-url.js should keep unsigned legacy cover sources working through a direct HTTPS fallback",
  );
  const math = notionContentHelpers.renderMathExpression;
  assert.ok(math("𝔽").includes("<mi>𝔽</mi>"));
  for (const symbol of ["%", "_", "$", "#"]) {
    const rendered = math("50\\" + symbol);
    assert.ok(rendered.includes("<mo>" + symbol + "</mo>"), "standard TeX literal should render as a MathML operator");
    assert.doesNotMatch(rendered, /post-math-fallback/);
  }
  assert.ok(math("\\binom{n}{k}").includes('<mfrac linethickness="0"><mrow><mi>n</mi></mrow><mrow><mi>k</mi></mrow></mfrac>'));
  assert.ok(math("\\unknown{n}{k}").includes("post-math-fallback"));
  const coverPath = notionContentUrlHelpers.resolveCoverImageUrl(
    "https://assets.example.com/cover.png?token=1#ignored-fragment",
    "https://example.com",
    { signature: imageProxySignature, width: 320 },
  );
  assert.match(coverPath, /^\/api\/cover\?/);
  const coverThumbnailUrl = new URL(coverPath, "https://example.com");
  assert.equal(coverThumbnailUrl.pathname, "/api/cover", "notion-content-url.js should route remote card covers through the cover endpoint");
  assert.equal(
    coverThumbnailUrl.searchParams.get("format"),
    "webp",
    "notion-content-url.js should use one explicit cover format so CDN keys do not vary by browser Accept headers",
  );
  assert.equal(coverThumbnailUrl.searchParams.get("w"), "320", "notion-content-url.js should preserve the requested cover width");
  assert.equal(
    coverThumbnailUrl.searchParams.get("src"),
    "https://assets.example.com/cover.png?token=1",
    "notion-content-url.js should preserve the canonical upstream cover URL without a request-irrelevant fragment",
  );
  assert.equal(
    coverThumbnailUrl.searchParams.get("sig"),
    imageProxySignature,
    "notion-content-url.js should attach the server-issued image source signature",
  );
  const coverThumbnailSrcSet = notionContentUrlHelpers.buildCoverImageSrcSet(
    "https://assets.example.com/cover.png",
    "https://example.com",
    { signature: imageProxySignature },
  );
  for (const entry of coverThumbnailSrcSet.split(", ")) assert.match(entry, /^\/api\/cover\?/);
  assert.equal(
    coverThumbnailSrcSet.split(", ").length,
    3,
    "notion-content-url.js should build one responsive cover candidate per approved thumbnail width",
  );
  assert.ok(
    coverThumbnailSrcSet.includes("/api/cover?") && coverThumbnailSrcSet.includes("320w") && coverThumbnailSrcSet.includes("960w"),
    "notion-content-url.js should include cover endpoint URLs and width descriptors in srcsets",
  );
  assert.equal(
    coverThumbnailSrcSet.match(/format=webp/g)?.length,
    3,
    "notion-content-url.js should keep every responsive cover candidate on the same explicit format",
  );
  assert.equal(
    notionContentUrlHelpers.resolveEmbeddableUrl("https://vimeo.com/123456789/abcdef123", "https://example.com"),
    "https://player.vimeo.com/video/123456789?h=abcdef123",
    "notion-content-url.js should preserve Vimeo unlisted hash tokens on embed URLs",
  );
  for (const incompleteYoutubeUrl of [
    "https://youtu.be/",
    "https://www.youtube.com/watch",
    "https://www.youtube.com/watch?v=%20%20",
  ]) {
    assert.equal(
      notionContentUrlHelpers.resolveEmbeddableUrl(incompleteYoutubeUrl, "https://example.com"),
      null,
      `notion-content-url.js should decline embedding incomplete YouTube URL: ${incompleteYoutubeUrl}`,
    );
  }
  const incompleteYoutubeEmbedHtml = notionContentHelpers.renderBlocks([{
    type: "resource",
    resourceType: "embed",
    url: "https://youtu.be/",
  }], { baseOrigin: "https://example.com" });
  expectIncludes(
    incompleteYoutubeEmbedHtml,
    "post-embed-link-only",
    "notion-content.js should degrade incomplete YouTube embed links to link cards",
  );
  expectNotIncludes(
    incompleteYoutubeEmbedHtml,
    "<iframe",
    "notion-content.js should not render an unframeable iframe for incomplete YouTube URLs",
  );
  const malformedParagraphBlock = notionContentHelpers.mapNotionBlock({ type: "paragraph", paragraph: {} });
  assert.equal(malformedParagraphBlock.type, "paragraph", "notion-content.js should preserve malformed paragraph block type");
  assert.equal(malformedParagraphBlock.text, "", "notion-content.js should tolerate malformed paragraph blocks without throwing");
  const malformedImageBlock = notionContentHelpers.mapNotionBlock({ type: "image", image: {} });
  assert.equal(malformedImageBlock.type, "image", "notion-content.js should preserve malformed media block type");
  assert.equal(malformedImageBlock.url, "", "notion-content.js should fall back missing media URLs to an empty string");
  assert.equal(malformedImageBlock.captionHtml, "", "notion-content.js should tolerate malformed media captions without throwing");
  const sizedImageBlock = notionContentHelpers.mapNotionBlock({
    type: "image",
    image: {
      external: { url: "https://assets.example.com/sized.png" },
      width: 800,
      height: 600,
    },
  });
  assert.equal(sizedImageBlock.width, 800, "notion-content.js should preserve valid image width metadata");
  assert.equal(sizedImageBlock.height, 600, "notion-content.js should preserve valid image height metadata");
  const sizedImageHtml = notionContentHelpers.renderBlocks([sizedImageBlock], {
    baseOrigin: "https://example.com",
  });
  expectIncludes(
    sizedImageHtml,
    'width="800" height="600"',
    "notion-content.js should emit intrinsic dimensions only when both source dimensions are known",
  );
  const pastedUrl = "https://example.com/" + "ab".repeat(40) + "?a=1&b=2";
  const paragraph = notionContentHelpers.mapNotionBlock({
    type: "paragraph", paragraph: { rich_text: [{ plain_text: `地址：${pastedUrl}，<示例>` }] },
  });
  assert.equal(paragraph.text, `地址：<span class="post-url">${pastedUrl.replace("&", "&amp;")}</span>，&lt;示例&gt;`,
    "long pasted URLs should wrap separately without adding a link or losing escaping");
  const missingBlock = notionContentHelpers.mapNotionBlock(null);
  assert.equal(missingBlock.type, "unsupported", "notion-content.js should degrade missing blocks to unsupported placeholders");
  assert.equal(missingBlock.blockType, "unsupported", "notion-content.js should label missing blocks as unsupported");
  assert.equal(
    notionContentHelpers.richTextToHtml("not-an-array"),
    "",
    "notion-content.js should ignore malformed rich-text fields",
  );
  for (const protoKey of ["__proto__", "toString", "constructor", "valueOf"]) {
    const mappedProtoBlock = notionContentHelpers.mapNotionBlock({ type: protoKey });
    assert.equal(
      mappedProtoBlock.type,
      "unsupported",
      `notion-content.js should degrade prototype block type ${protoKey} to unsupported`,
    );
    assert.equal(
      mappedProtoBlock.blockType,
      protoKey,
      `notion-content.js should preserve blockType label for ${protoKey}`,
    );
    assert.equal(
      notionContentHelpers.renderBlocks([{ type: protoKey }]),
      "",
      `notion-content.js should not invoke Object.prototype methods while rendering ${protoKey}`,
    );
  }
  assert.equal(
    notionContentHelpers.richTextToHtml([{ plain_text: "hi", annotations: { color: "toString" } }]),
    "hi",
    "notion-content.js should ignore Object.prototype keys in rich-text annotation colors",
  );
  const protoResourceHtml = notionContentHelpers.renderBlocks([{
    type: "resource",
    resourceType: "toString",
    url: "https://example.com",
  }], { baseOrigin: "https://example.com" });
  expectNotIncludes(
    protoResourceHtml,
    "native code",
    "notion-content.js should not leak Object.prototype functions in resource labels",
  );
  expectIncludes(
    protoResourceHtml,
    ">toString</p>",
    "notion-content.js should fall back to formatted resource type label for prototype keys",
  );
  for (const protoMath of ["\\toString", "\\constructor{x}", "\\begin{toString}1\\end{toString}"]) {
    const protoMathHtml = notionContentHelpers.renderMathExpression(protoMath);
    expectNotIncludes(
      protoMathHtml,
      "native code",
      `notion-content.js must not leak Object.prototype properties for math ${protoMath}`,
    );
    expectNotIncludes(
      protoMathHtml,
      "<mo></mo>",
      `notion-content.js must not emit empty delimiters for prototype math environment ${protoMath}`,
    );
  }
  const deepLatex = `${"{".repeat(40)}x${"}".repeat(40)}`;
  const deepLatexHtml = notionContentHelpers.renderMathExpression(deepLatex);
  expectIncludes(deepLatexHtml, "post-math-fallback", "notion-content.js should degrade overly deep LaTeX instead of recursing indefinitely");
  expectIncludes(deepLatexHtml, deepLatex, "notion-content.js should preserve the original LaTeX when it degrades rendering");
  const deepUnbracedCommandLatex = `${"\\left".repeat(40)}(`;
  const deepUnbracedCommandHtml = notionContentHelpers.renderMathExpression(deepUnbracedCommandLatex);
  expectIncludes(
    deepUnbracedCommandHtml,
    "post-math-fallback",
    "notion-content.js should enforce nesting depth on recursive unbraced LaTeX commands",
  );
  let deepEnvironmentLatex = "x";
  for (let level = 0; level < 36; level += 1) {
    const envName = level % 2 === 0 ? "matrix" : "pmatrix";
    deepEnvironmentLatex = `\\begin{${envName}}${deepEnvironmentLatex}\\end{${envName}}`;
  }
  const deepEnvironmentHtml = notionContentHelpers.renderMathExpression(deepEnvironmentLatex);
  expectIncludes(
    deepEnvironmentHtml,
    "post-math-fallback",
    "notion-content.js should carry nesting depth across nested LaTeX environments",
  );
  const nestedBlockMatrixHtml = notionContentHelpers.renderMathExpression(
    "\\begin{pmatrix}\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}&0\\\\0&1\\end{pmatrix}",
    { display: true },
  );
  assert.equal(
    (nestedBlockMatrixHtml.match(/<mtable>/g) || []).length,
    2,
    "notion-content.js should preserve inner rows and cells inside nested LaTeX matrices",
  );
  assert.equal(
    nestedBlockMatrixHtml.includes("<mi>pmatrix</mi>") || nestedBlockMatrixHtml.includes("<mi>end</mi>"),
    false,
    "notion-content.js must not leak raw environment tokens when splitting nested matrix rows or cells",
  );
  const mixedNestedMatrixHtml = notionContentHelpers.renderMathExpression(
    "\\begin{pmatrix}\\begin{bmatrix}a&b\\\\c&d\\end{bmatrix}&0\\\\0&1\\end{pmatrix}",
    { display: true },
  );
  assert.equal(
    (mixedNestedMatrixHtml.match(/<mtable>/g) || []).length,
    2,
    "notion-content.js should support nesting distinct matrix environment types",
  );
  expectIncludes(
    mixedNestedMatrixHtml,
    "<mo>[</mo><mtable>",
    "notion-content.js should render inner bmatrix delimiters inside outer pmatrix",
  );
  const escapedAmpMatrixHtml = notionContentHelpers.renderMathExpression(
    "\\begin{pmatrix}a\\&b&c\\end{pmatrix}",
    { display: true },
  );
  assert.equal(
    (escapedAmpMatrixHtml.match(/<mtd>/g) || []).length,
    2,
    "notion-content.js should not split matrix cells on escaped \\&",
  );
  expectIncludes(
    escapedAmpMatrixHtml,
    "<mi>a</mi><mo>&amp;</mo><mi>b</mi>",
    "notion-content.js should render escaped \\& as a MathML operator inside matrix cells",
  );
  const bracedAmpMatrixHtml = notionContentHelpers.renderMathExpression(
    "\\begin{pmatrix}\\text{A & B}&c\\end{pmatrix}",
    { display: true },
  );
  assert.equal(
    (bracedAmpMatrixHtml.match(/<mtd>/g) || []).length,
    2,
    "notion-content.js should not split matrix cells on & inside braced groups",
  );
  expectIncludes(
    bracedAmpMatrixHtml,
    "<mtext>A &amp; B</mtext>",
    "notion-content.js should preserve & inside \\text{...} within matrix cells",
  );
  const trailingBreakMatrixHtml = notionContentHelpers.renderMathExpression(
    "\\begin{pmatrix}a\\\\\\end{pmatrix}",
    { display: true },
  );
  assert.equal(
    (trailingBreakMatrixHtml.match(/<mtr>/g) || []).length,
    1,
    "notion-content.js should match \\end{...} immediately following a row break \\\\",
  );
  const blankFracHtml = notionContentHelpers.renderMathExpression("\\frac{ }{x}");
  expectIncludes(
    blankFracHtml,
    "<mfrac><mrow></mrow><mrow><mi>x</mi></mrow></mfrac>",
    "notion-content.js should stop at closing brace after whitespace in empty fraction groups",
  );
  const negSpaceFracHtml = notionContentHelpers.renderMathExpression("\\frac{a\\! }{b}");
  expectIncludes(
    negSpaceFracHtml,
    "<mfrac><mrow><mi>a</mi></mrow><mrow><mi>b</mi></mrow></mfrac>",
    "notion-content.js should stop at closing brace after zero-width spacing command and trailing space",
  );
  expectNotIncludes(
    negSpaceFracHtml,
    "<mo>}</mo>",
    "notion-content.js must not swallow closing brace as an operator token",
  );
  const blankRootIndexHtml = notionContentHelpers.renderMathExpression("\\sqrt[ ]{x}");
  expectIncludes(
    blankRootIndexHtml,
    "<mroot><mrow><mi>x</mi></mrow><mrow></mrow></mroot>",
    "notion-content.js should stop at closing bracket after whitespace in optional root index",
  );
  expectNotIncludes(
    blankRootIndexHtml,
    "<mo>]</mo>",
    "notion-content.js must not swallow closing bracket as an operator token",
  );
  assert.equal(
    notionContentUrlHelpers.resolveDisplayImageUrl("blob:https://example.com/1234", "https://example.com"),
    null,
    "notion-content-url.js must reject blob: URLs even when same-origin",
  );
  for (const invalidEmbed of [
    "https://www.player.bilibili.com/player.html?bvid=BV1xx",
    "https://player.bilibili.com:8443/player.html?bvid=BV1xx",
    "https://player.bilibili.com/other?bvid=BV1xx",
    "https://www.youtube.com/watch?v=..",
  ]) {
    assert.equal(
      notionContentUrlHelpers.resolveEmbeddableUrl(invalidEmbed, "https://example.com"),
      null,
      `notion-content-url.js must reject malformed or unsafe embed URL: ${invalidEmbed}`,
    );
  }
  assert.equal(
    notionContentUrlHelpers.resolveEmbeddableUrl("https://player.vimeo.com/video/123456789?h=abcdef123", "https://example.com"),
    "https://player.vimeo.com/video/123456789?h=abcdef123",
    "notion-content-url.js should accept direct player.vimeo.com embed URLs",
  );
  const trailingSuperscriptFrac = notionContentHelpers.renderMathExpression("\\frac{x^}{y}");
  expectNotIncludes(trailingSuperscriptFrac, "<mo>}</mo>", "empty superscript before } must not swallow closing brace");
  expectIncludes(trailingSuperscriptFrac, "<mfrac>", "empty superscript inside \\frac must still render fraction");
  const nestedBracketRoot = notionContentHelpers.renderMathExpression("\\sqrt[a[b]]{x}");
  expectIncludes(nestedBracketRoot, "<mroot>", "nested brackets inside \\sqrt optional index must parse cleanly");
  expectIncludes(nestedBracketRoot, "<mi>b</mi>", "nested bracket token inside \\sqrt optional index must be preserved");
  const limitsSumHtml = notionContentHelpers.renderMathExpression("\\sum\\limits_{i=1}^n i");
  expectNotIncludes(limitsSumHtml, "<mi>limits</mi>", "\\limits modifier must not leak as an identifier");
  const arrayMathHtml = notionContentHelpers.renderMathExpression("\\begin{array}{cc}a&b\\\\[6pt]c&d\\end{array}", { display: true });
  expectIncludes(arrayMathHtml, "<mtable>", "array environment should render as a MathML table");
  expectNotIncludes(arrayMathHtml, "<mi>cc</mi>", "array column specifiers should not render as table content");
  expectNotIncludes(arrayMathHtml, "<mn>6</mn>", "row-break spacing hints like \\\\[6pt] should be stripped from rendered MathML");
  const casesMathHtml = notionContentHelpers.renderMathExpression("\\begin{cases}1&x>0\\\\0&x\\le 0\\end{cases}", { display: true });
  expectIncludes(casesMathHtml, "<mo>{</mo><mtable>", "cases environment should emit a left brace delimiter");
  const casesBracketRowHtml = notionContentHelpers.renderMathExpression("\\begin{cases}0&x<0\\\\\n[0, 1]&x=0\\end{cases}", { display: true });
  expectIncludes(casesBracketRowHtml, "<mo>[</mo><mn>0</mn><mo>,</mo><mn>1</mn><mo>]</mo>", "row-start bracket intervals like [0, 1] after \\\\ must not be mistaken for TeX row spacing");
  const repeatedScriptHtml = notionContentHelpers.renderMathExpression("x_1_2^3");
  expectIncludes(repeatedScriptHtml, "<msubsup><mi>x</mi><mrow><mn>1</mn><mn>2</mn></mrow><mn>3</mn></msubsup>", "repeated subscripts/superscripts must wrap in <mrow> to keep valid MathML child counts");
  const mathVariantHtml = notionContentHelpers.renderMathExpression("\\mathbb R + \\mathcal{F}");
  expectIncludes(mathVariantHtml, 'mathvariant="double-struck"><mi>R</mi>', "unbraced \\mathbb argument should receive mathvariant");
  expectIncludes(mathVariantHtml, 'mathvariant="script">F</mi>', "braced \\mathcal argument should receive mathvariant");
  const multiInlineDollarHtml = notionContentHelpers.renderMathExpression("$a$ + $b$");
  expectIncludes(multiInlineDollarHtml, "<mi>a</mi>", "multiple $...$ spans should not strip outer delimiters erroneously");
  expectIncludes(multiInlineDollarHtml, "<mi>b</mi>", "second $...$ span should remain intact");

  const articleHtml = notionArticleRendererHelpers.createPostArticleRenderer({
    DEFAULT_CATEGORY_COLOR: notionContentSharedHelpers.DEFAULT_CATEGORY_COLOR,
    escapeHtml: notionContentUtilsHelpers.escapeHtml,
    getCategoryColor: notionContentSharedHelpers.getCategoryColor,
    renderBlocks: () => "<p>Body</p>",
    sanitizeCssColorValue: notionContentUtilsHelpers.sanitizeCssColorValue,
  }).renderPostArticle({
    title: "Article",
    category: "\u7cbe\u9009",
    tags: ["Tag"],
  });
  expectIncludes(articleHtml, "post-header", "notion-article-renderer.js should render the article header shell");
  expectIncludes(articleHtml, "#Tag", "notion-article-renderer.js should render post tags in the article shell");

  const originalUrlParse = URL.parse;
  try {
    URL.parse = undefined;
    const sameOriginBlockHtml = notionContentHelpers.renderBlocks([
      { type: "image", url: "https://blog.example.com/assets/pic.webp", caption: "Local", imageProxySignature: "a".repeat(43) },
      { type: "image", url: "https://cdn.example.net/pic.webp", caption: "Remote", imageProxySignature: "b".repeat(43) },
    ], { baseOrigin: "https://preview.example.com", siteOrigin: "https://blog.example.com" });
    expectIncludes(sameOriginBlockHtml, 'src="https://blog.example.com/assets/pic.webp"', "same-site image must bypass proxy even without URL.parse");
    expectIncludes(sameOriginBlockHtml, 'src="/api/image?src=https%3A%2F%2Fcdn.example.net%2Fpic.webp&amp;sig=', "remote image must still use signed proxy without URL.parse");
  } finally {
    URL.parse = originalUrlParse;
  }
}
