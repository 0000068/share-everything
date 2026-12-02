import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDotEnvFile } from "./lib/dotenv.mjs";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const EXPECTED_SCHEMA_FIELDS = Object.freeze([
  { field: "title", expectedTypes: ["title"], required: true, suggestedName: "Name", suggestedType: "Title" },
  { field: "category", expectedTypes: ["select"], required: false, suggestedName: "Category", suggestedType: "Select" },
  { field: "tags", expectedTypes: ["multi_select"], required: false, suggestedName: "Tags", suggestedType: "Multi-select" },
  { field: "excerpt", expectedTypes: ["rich_text"], required: false, suggestedName: "Excerpt", suggestedType: "Rich text" },
  { field: "date", expectedTypes: ["date"], required: false, suggestedName: "Date", suggestedType: "Date" },
  { field: "readTime", expectedTypes: ["rich_text"], required: false, suggestedName: "ReadTime", suggestedType: "Rich text" },
]);

function isMainModule(importMetaUrl) {
  if (!process.argv[1]) return false;
  const invoked = path.resolve(process.argv[1]);
  const current = path.resolve(fileURLToPath(importMetaUrl));
  return process.platform === "win32"
    ? invoked.toLowerCase() === current.toLowerCase()
    : invoked === current;
}

export function inspectDatabaseIdInput(rawValue) {
  const raw = String(rawValue || "").trim();
  if (!raw) {
    return {
      valid: false,
      normalizedId: "",
      looksLikeUrl: false,
      extractedId: "",
      hint: "NOTION_DATABASE_ID 为空。请在 Notion 数据库页面点击 Copy link，提取 `?v=` 前面的 32 位字母数字 ID。",
    };
  }

  const looksLikeUrl = /^https?:\/\//i.test(raw) || raw.includes("notion.so/") || raw.includes("notion.com/");
  if (looksLikeUrl) {
    const withoutQuery = raw.split(/[?#]/, 1)[0];
    const urlIdMatch = /([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/)?$/i.exec(withoutQuery);
    const extractedId = urlIdMatch ? urlIdMatch[1].replace(/-/g, "").toLowerCase() : "";
    return {
      valid: false,
      normalizedId: "",
      looksLikeUrl: true,
      extractedId,
      hint: extractedId
        ? `检测到你把完整的 Notion 链接填进了 NOTION_DATABASE_ID。请只保留 32 位数据库 ID：${extractedId}`
        : "检测到你填入了 Notion 网页链接，但未能提取 32 位数据库 ID。请只复制 `?v=` 前面那段 32 位十六进制字符串。",
    };
  }

  const compact = raw.replace(/-/g, "").toLowerCase();
  const validFormat = /^[0-9a-f]{32}$/.test(compact)
    && (raw.length === 32 || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw));
  if (!validFormat) {
    return {
      valid: false,
      normalizedId: "",
      looksLikeUrl: false,
      extractedId: "",
      hint: `NOTION_DATABASE_ID 格式无效（当前长度 ${raw.length}）。它应为 32 位十六进制字符（允许带连字符 UUID 格式）。`,
    };
  }

  return {
    valid: true,
    normalizedId: compact,
    looksLikeUrl: false,
    extractedId: compact,
    hint: "",
  };
}

export function diagnoseNotionDatabaseSchema(database, contentSchema, candidateLists = {}) {
  const properties = database?.properties && typeof database.properties === "object"
    ? database.properties
    : {};
  const propEntries = Object.entries(properties);

  const matched = {};
  const missingOptional = [];
  const missingRequired = [];
  const typeMismatches = [];

  for (const spec of EXPECTED_SCHEMA_FIELDS) {
    const resolved = contentSchema?.[spec.field] || null;
    if (resolved?.name) {
      const prop = properties[resolved.name];
      const entry = {
        name: resolved.name,
        type: resolved.type || prop?.type || "unknown",
      };
      if (spec.field === "category" && Array.isArray(prop?.select?.options)) {
        entry.options = prop.select.options.map((option) => option?.name).filter(Boolean);
      }
      matched[spec.field] = entry;
      continue;
    }

    const candidates = Array.isArray(candidateLists[spec.field]) ? candidateLists[spec.field] : [];
    const nameMatchedWrongType = propEntries.find(([name, prop]) => (
      candidates.some((candidate) => candidate.toLowerCase() === name.toLowerCase())
      && !spec.expectedTypes.includes(prop?.type)
    ));

    if (nameMatchedWrongType) {
      const [colName, colProp] = nameMatchedWrongType;
      typeMismatches.push({
        field: spec.field,
        columnName: colName,
        actualType: colProp?.type || "unknown",
        expectedType: spec.expectedTypes.join(" / "),
        hint: `列 "${colName}" 的属性类型为 ${colProp?.type || "unknown"}，站点期望 ${spec.suggestedType}（${spec.expectedTypes.join("/")}）。请在 Notion 修改该列类型。`,
      });
    } else if (spec.required) {
      missingRequired.push({
        field: spec.field,
        suggestedName: spec.suggestedName,
        suggestedType: spec.suggestedType,
      });
    } else {
      missingOptional.push({
        field: spec.field,
        suggestedName: spec.suggestedName,
        suggestedType: spec.suggestedType,
      });
    }
  }

  const databaseTitle = Array.isArray(database?.title)
    ? database.title.map((part) => part?.plain_text || "").join("").trim()
    : "";

  return {
    databaseTitle,
    propertyCount: propEntries.length,
    matched,
    missingRequired,
    missingOptional,
    typeMismatches,
  };
}

export function diagnoseNotionError(error, { token = "", databaseId = "" } = {}) {
  const hints = [];
  const status = Number(error?.status || 0);
  const notionCode = String(error?.notionCode || "").toLowerCase();
  const code = String(error?.code || "").toLowerCase();
  const message = String(error?.message || "");
  const trimmedToken = String(token || "").trim();

  if (trimmedToken && !/^(ntn_|secret_)/.test(trimmedToken)) {
    hints.push("NOTION_TOKEN 通常以 `ntn_` 或 `secret_` 开头，请确认复制的是 Integration Secret 而非 OAuth Client ID。");
  }

  const idCheck = inspectDatabaseIdInput(databaseId);
  if (databaseId && !idCheck.valid && idCheck.hint) {
    hints.push(idCheck.hint);
  }

  if (status === 401 || notionCode === "unauthorized") {
    hints.push("Notion 返回 401 Unauthorized：请检查 NOTION_TOKEN 是否完整、无多余空格/换行，或是否在 Notion 后台重新生成过令牌。");
  } else if (status === 404 || notionCode === "object_not_found") {
    hints.push("Notion 返回 404 object_not_found，最常见原因有 3 个：");
    hints.push("1. 尚未给数据库授权 Integration：打开该数据库页面 → 右上角 `···` → `Connections（连接）` → 勾选你的 Integration。");
    hints.push("2. 填错了 ID：请确认 NOTION_DATABASE_ID 来自数据库页面的 `Copy link`（`?v=` 前面的 32 位），而不是开发者页面的 Client ID 或普通子页面 ID。");
    hints.push("3. 数据库已被移入回收站或归档。");
  } else if (status === 403 || notionCode === "restricted_resource") {
    hints.push("Notion 返回 403 restricted_resource：请在 Notion Integration 设置中勾选 `Read content` 权限并保存。");
  } else if (status === 429 || notionCode === "rate_limited") {
    hints.push("Notion 返回 429 速率限制：请稍候几秒再重试。");
  } else if (
    code.includes("timeout")
    || code === "aborted"
    || /timeout|etimedout|fetch failed|econnreset/i.test(message)
  ) {
    hints.push("请求 Notion API 超时或网络不可达：请检查本地网络/代理设置，或适当调大 `NOTION_REQUEST_TIMEOUT_MS`。");
  }

  return hints;
}

function summarizeError(error) {
  return {
    name: error?.name || "Error",
    message: error?.message || "Unknown error",
    status: error?.status,
    code: error?.code,
    notionCode: error?.notionCode,
    resourceType: error?.resourceType,
  };
}

function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function runLiveCheck() {
  await loadDotEnvFile(path.join(rootDir, ".env.local"));
  await loadDotEnvFile(path.join(rootDir, ".env"));

  const strict = process.env.NOTION_LIVE_STRICT === "1";

  const failOrSkip = (message) => {
    if (strict) {
      console.error(message);
      process.exitCode = 1;
      return;
    }
    console.log(`${message} Skipping because NOTION_LIVE_STRICT is not set.`);
  };

  if (!process.env.NOTION_TOKEN || !process.env.NOTION_DATABASE_ID) {
    failOrSkip("Notion live check requires NOTION_TOKEN and NOTION_DATABASE_ID (in shell env, .env.local, or .env).");
    return;
  }

  const idCheck = inspectDatabaseIdInput(process.env.NOTION_DATABASE_ID);
  if (!idCheck.valid) {
    console.error("Notion live check failed before API request:");
    console.error(JSON.stringify({
      error: { message: "Invalid NOTION_DATABASE_ID format" },
      hints: [idCheck.hint],
    }, null, 2));
    process.exitCode = 1;
    return;
  }

  try {
    const {
      fetchPublicPost,
      queryPublicPosts,
    } = require("../server/notion-server");
    const { getDatabaseMetadata } = require("../server/post-service");
    const {
      CONTENT_PROPERTY_ENV_NAMES,
      getContentPropertyCandidates,
    } = require("../server/notion-schema");

    const metadata = await getDatabaseMetadata();
    const candidateLists = {};
    Object.keys(CONTENT_PROPERTY_ENV_NAMES).forEach((field) => {
      candidateLists[field] = getContentPropertyCandidates(field);
    });
    const schema = diagnoseNotionDatabaseSchema(metadata?.database, metadata?.contentSchema, candidateLists);

    const listPayload = await queryPublicPosts({ page: 1 });
    assertCondition(Array.isArray(listPayload?.results), "Expected /api/posts-data list results to be an array");
    assertCondition(Array.isArray(listPayload?.categories), "Expected /api/posts-data categories to be an array");
    assertCondition(Number.isInteger(listPayload?.currentPage), "Expected currentPage to be an integer");
    assertCondition(Number.isInteger(listPayload?.totalPages), "Expected totalPages to be an integer");

    const categorizedPost = listPayload.results.find((post) => post?.category);
    if (categorizedPost) {
      assertCondition(categorizedPost.categoryLabel, "Expected categorized post to include categoryLabel");
      assertCondition(categorizedPost.categoryColor, "Expected categorized post to include categoryColor");
      assertCondition(categorizedPost.coverGradient, "Expected categorized post to include coverGradient");
    }

    const firstPost = listPayload.results[0];
    const fetchedPostDetail = Boolean(firstPost?.id && process.env.NOTION_LIVE_FETCH_POST !== "0");
    if (fetchedPostDetail) {
      const detailPayload = await fetchPublicPost(firstPost.id);
      assertCondition(detailPayload?.id, "Expected first post detail to include an id");
      assertCondition(detailPayload?.title, "Expected first post detail to include a title");
      assertCondition(Array.isArray(detailPayload?.content), "Expected first post detail content to be an array");
    }

    const warnings = [];
    if (schema.missingRequired.length > 0) {
      warnings.push(
        `缺少必须列：${schema.missingRequired.map((item) => `${item.suggestedName} (${item.suggestedType})`).join(", ")}`,
      );
    }
    if (schema.typeMismatches.length > 0) {
      warnings.push(...schema.typeMismatches.map((item) => item.hint));
    }
    if (listPayload.results.length === 0) {
      warnings.push("当前数据库里还没有文章页面，可先新建 1 篇测试文章或在 Notion 中导入 docs/notion-blog-template.csv。");
    }

    console.log(JSON.stringify({
      ok: true,
      databaseTitle: schema.databaseTitle,
      posts: listPayload.results.length,
      categories: listPayload.categories.length,
      fetchedPostDetail,
      schema: {
        matched: schema.matched,
        missingRequired: schema.missingRequired.map((item) => `${item.suggestedName} (${item.suggestedType})`),
        missingOptional: schema.missingOptional.map((item) => `${item.suggestedName} (${item.suggestedType})`),
        typeMismatches: schema.typeMismatches,
      },
      warnings,
    }, null, 2));
  } catch (error) {
    console.error("Notion live check failed:");
    console.error(JSON.stringify({
      error: summarizeError(error),
      hints: diagnoseNotionError(error, {
        token: process.env.NOTION_TOKEN,
        databaseId: process.env.NOTION_DATABASE_ID,
      }),
    }, null, 2));
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  await runLiveCheck();
}
