import { setTimeout as sleep } from "node:timers/promises";
import notionSchema from "../../server/notion-schema.js";
import { createTextSegments, estimateReadTime } from "./markdown-to-notion.mjs";

const MAX_BYTES = 500_000;
const MAX_OPTION_NAME_LENGTH = 100; // Local publisher policy, distinct from the multi-select item count.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
export const compactId = (id) => String(id || "").replaceAll("-", "").toLowerCase();

export function pageIdOf(id) {
  const compact = compactId(id);
  if (!/^[a-f0-9]{32}$/.test(compact)) throw new Error("Invalid Notion page/database ID");
  return compact;
}

export function parseRetryAfterMs(value, now = Date.now()) {
  const raw = String(value || "").trim();
  if (!raw) return 2000;
  const ms = /^\d+(?:\.\d+)?$/.test(raw) ? Math.ceil(Number(raw) * 1000) : Date.parse(raw) - now;
  return Number.isNaN(ms) ? 2000 : Math.max(0, ms);
}

export function createNotionClient(token, { fetchImpl = fetch, wait = sleep, waitBudgetMs = 60_000 } = {}) {
  let remaining = waitBudgetMs;
  return async (endpoint, method = "GET", body) => {
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    for (let attempt = 1; ; attempt++) {
      const res = await fetchImpl("https://api.notion.com/v1" + endpoint, {
        method, body: serialized, redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { Authorization: "Bearer " + token, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
      });
      if (res.status === 429) {
        await res.body?.cancel();
        const delay = parseRetryAfterMs(res.headers.get("retry-after"));
        if (attempt >= 4 || delay > remaining) {
          throw Object.assign(new Error(`Notion rate limited; retry after ${Math.ceil(delay / 1000)} seconds`), { status: 429 });
        }
        remaining -= delay;
        await wait(delay);
        continue;
      }
      if (res.ok) return res.json();
      const payload = await res.json().catch(() => ({}));
      throw Object.assign(new Error(`Notion ${method} ${endpoint} returned ${res.status}: ${payload.message || payload.code || "unknown"}`), {
        status: res.status, committedId: payload.additional_data?.committed_resource_id,
      });
    }
  };
}

export function propertySchema(properties, env = process.env) {
  const normalized = Object.fromEntries(Object.entries(properties).map(([name, prop]) => [name, { ...prop, name: prop.name || name }]));
  const schema = notionSchema.buildContentSchema({ properties: normalized }, env);
  const fields = Object.values(normalized);
  schema.title ||= fields.find(prop => prop.type === "title");
  const sourceFields = fields.filter(prop => /^source\s?id$/i.test(prop.name));
  if (sourceFields.length > 1 || (sourceFields.length && sourceFields[0].type !== "rich_text")) {
    throw new Error("Configure one rich-text SourceId column for unambiguous publication lookups");
  }
  schema.source_id = sourceFields[0];
  return schema;
}

function isValidDate(value) {
  if (typeof value !== "string" || !ISO_DATE.test(value) || !Number.isFinite(Date.parse(value))) return false;
  // Date.parse normalizes impossible days. Check the local calendar date before applying any offset.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().slice(0, 10) === day;
}

function validateOptionName(name) {
  if (typeof name !== "string" || !name.trim() || name.length > MAX_OPTION_NAME_LENGTH) {
    throw new Error(`Category and tag option names must be nonempty and at most ${MAX_OPTION_NAME_LENGTH} characters`);
  }
  if (name.includes(",")) throw new Error("Notion options cannot contain commas");
}

export function buildNotionProperties(meta, body, databaseProperties, warnings = [], defaultDate = new Date().toISOString().slice(0, 10), env = process.env) {
  const schema = propertySchema(databaseProperties, env);
  if (!schema.title) throw new Error("Target Notion database has no title property");
  if (meta.category) validateOptionName(meta.category);
  meta.tags?.forEach(validateOptionName);
  const date = meta.date || defaultDate;
  if (!isValidDate(date)) throw new Error("Invalid frontmatter 'date' (expected ISO-8601)");
  const text = (content) => [{ type: "text", text: { content } }];
  const props = Object.create(null);
  const put = (field, value, payload, explicit = value) => {
    if (!value) return;
    if (schema[field]) props[schema[field].name] = payload;
    else if (explicit) warnings.push(`No matching Notion column for ${field}; this property will be omitted.`);
  };
  const title = String(meta.title || "").trim();
  if (!title || title.length > 2000 || (meta.source_id || "").length > 2000 || (meta.read_time || "").length > 2000
    || (meta.tags || []).length > 100) throw new Error("Invalid Notion title or property length");
  put("title", title, { title: text(title) });
  put("category", meta.category, { select: { name: meta.category } });
  put("tags", meta.tags?.length, { multi_select: meta.tags?.map(name => ({ name })) });
  const excerpt = createTextSegments(meta.excerpt);
  if (excerpt.length > 100) throw new Error("Notion excerpt exceeds 100 rich-text entries");
  put("excerpt", meta.excerpt, { rich_text: excerpt });
  put("date", true, { date: { start: date } }, meta.date || false);
  put("readTime", true, { rich_text: text(meta.read_time || estimateReadTime(body)) }, meta.read_time || false);
  put("source_id", meta.source_id, { rich_text: text(meta.source_id) });
  return props;
}

// Check exact JSON bytes, including the parent, properties, cover and nested table rows.
export function planRequests(base, blocks, allowBatches) {
  const batches = [];
  let children = [], count = 0, bytes = 0;
  const reset = () => { children = []; count = 0; bytes = Buffer.byteLength(JSON.stringify({ ...(batches.length ? {} : base), children })); };
  reset();
  for (const block of blocks) {
    const size = Buffer.byteLength(JSON.stringify(block));
    const nested = 1 + (block.table?.children?.length || 0);
    if (children.length === 100 || count + nested > 1000 || bytes + size + Number(children.length > 0) > MAX_BYTES) {
      if (!allowBatches || !children.length) throw new Error("Notion request exceeds 100 children, 1000 blocks or 500 KB; shorten the article or preview with --allow-batches");
      batches.push({ ...(batches.length ? {} : base), children });
      reset();
    }
    bytes += size + Number(children.length > 0);
    if (bytes > MAX_BYTES) throw new Error("A Notion block exceeds the 500 KB request limit");
    children.push(block);
    count += nested;
  }
  if (bytes > MAX_BYTES) throw new Error("Notion request exceeds 500 KB");
  batches.push({ ...(batches.length ? {} : base), children });
  return batches;
}

export async function lookupSource(request, databaseId, property, sourceId) {
  if (!property) return null;
  const result = await request("/databases/" + databaseId + "/query", "POST", {
    filter: { property: property.name, rich_text: { equals: sourceId } }, page_size: 2,
  });
  if (!Array.isArray(result.results)) throw new Error("Invalid SourceId lookup response");
  if (result.has_more || result.results.length > 1) throw new Error("Multiple Notion pages match SourceId; reconcile before publishing");
  return result.results[0] || null;
}
