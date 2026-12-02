const NOTION_TEXT_CHUNK_LIMIT = 1900;
const NOTION_MAX_RICH_TEXT_ITEMS = 100;
const NOTION_MAX_EQUATION_LENGTH = 1000;
const NOTION_MAX_URL_LENGTH = 2000;
const NOTION_MAX_TABLE_ROWS = 100;

const CALLOUT_ALERTS = Object.freeze({
  NOTE: { icon: "📝", color: "blue_background" },
  TIP: { icon: "💡", color: "green_background" },
  IMPORTANT: { icon: "📌", color: "purple_background" },
  WARNING: { icon: "⚠️", color: "yellow_background" },
  CAUTION: { icon: "🚨", color: "red_background" },
});

const CODE_LANGUAGE_ALIASES = Object.freeze({
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  sh: "bash",
  zsh: "bash",
  shell: "bash",
  ps1: "powershell",
  pwsh: "powershell",
  yml: "yaml",
  md: "markdown",
  txt: "plain text",
  text: "plain text",
  plaintext: "plain text",
  "": "plain text",
});

const SUPPORTED_NOTION_CODE_LANGUAGES = new Set([
  "abap", "arduino", "bash", "basic", "c", "clojure", "coffeescript", "c++", "c#", "css",
  "dart", "diff", "docker", "elixir", "elm", "erlang", "flow", "fortran", "f#", "gherkin",
  "glsl", "go", "graphql", "groovy", "haskell", "html", "java", "javascript", "json", "julia",
  "kotlin", "latex", "less", "lisp", "livescript", "lua", "makefile", "markdown", "markup",
  "matlab", "mermaid", "nix", "objective-c", "ocaml", "pascal", "perl", "php", "plain text",
  "powershell", "prolog", "protobuf", "python", "r", "reason", "ruby", "rust", "sass", "scala",
  "scheme", "scss", "shell", "sql", "swift", "toml", "typescript", "vb.net", "verilog", "vhdl",
  "visual basic", "webassembly", "xml", "yaml",
]);

const STANDALONE_IMAGE_RE = /^!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))\)\s*$/;
const INLINE_IMAGE_RE = /!\[[^\]]*\]\((?:<([^>]+)>|([^)\s]+))\)/g;

function matchOpeningFence(trimmedLine) {
  const match = /^(`{3,})([^\s`]*)(.*)$/.exec(trimmedLine);
  if (!match) return null;
  // CommonMark info strings on backtick fences cannot contain backticks.
  if (match[3].includes("`")) return null;
  return {
    ticks: match[1].length,
    lang: match[2],
  };
}

function isClosingFence(trimmedLine, openingTicks) {
  const match = /^(`{3,})\s*$/.exec(trimmedLine);
  return Boolean(match && match[1].length >= openingTicks);
}

function normalizeCodeLanguage(raw) {
  const key = String(raw || "").trim().toLowerCase();
  const aliased = Object.prototype.hasOwnProperty.call(CODE_LANGUAGE_ALIASES, key)
    ? CODE_LANGUAGE_ALIASES[key]
    : key;
  return SUPPORTED_NOTION_CODE_LANGUAGES.has(aliased) ? aliased : "plain text";
}

function unquoteScalar(value) {
  const trimmed = String(value || "").trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
    || (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseFrontmatter(source) {
  const text = String(source || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!match) {
    return { meta: {}, body: text.trim() };
  }

  const meta = {};
  const lines = match[1].split("\n");
  let activeArrayKey = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (activeArrayKey && /^-\s+/.test(trimmed)) {
      meta[activeArrayKey].push(unquoteScalar(trimmed.replace(/^-\s+/, "")));
      continue;
    }

    const kv = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) {
      activeArrayKey = null;
      continue;
    }

    const [, key, rawValue] = kv;
    const value = rawValue.trim();
    if (!value) {
      meta[key] = [];
      activeArrayKey = key;
      continue;
    }

    activeArrayKey = null;
    if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1).trim();
      meta[key] = inner
        ? inner.split(",").map((item) => unquoteScalar(item)).filter(Boolean)
        : [];
    } else {
      meta[key] = unquoteScalar(value);
    }
  }

  return {
    meta,
    body: text.slice(match[0].length).trim(),
  };
}

function resolveNotionLinkUrl(rawUrl, siteOrigin = "") {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    if (!siteOrigin) return null;
    try {
      candidate = new URL(trimmed, siteOrigin).toString();
    } catch {
      return null;
    }
  }

  if (candidate.length > NOTION_MAX_URL_LENGTH) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function createTextSegments(content, annotations = {}, linkUrl = null) {
  const text = String(content || "");
  if (!text) return [];
  const hasAnnotations = Object.values(annotations).some(Boolean);
  const segments = [];
  for (let offset = 0; offset < text.length; offset += NOTION_TEXT_CHUNK_LIMIT) {
    const chunk = text.slice(offset, offset + NOTION_TEXT_CHUNK_LIMIT);
    const segment = {
      type: "text",
      text: {
        content: chunk,
        ...(linkUrl ? { link: { url: linkUrl } } : {}),
      },
    };
    if (hasAnnotations) {
      segment.annotations = { ...annotations };
    }
    segments.push(segment);
  }
  return segments;
}

function assertRichTextLimit(tokens, contextLabel = "block") {
  if (tokens.length > NOTION_MAX_RICH_TEXT_ITEMS) {
    throw new Error(
      `Notion API allows at most ${NOTION_MAX_RICH_TEXT_ITEMS} rich_text objects per ${contextLabel} (got ${tokens.length}); split into smaller paragraphs.`,
    );
  }
  return tokens;
}

export function parseInlineRichText(source, { siteOrigin = "" } = {}) {
  const input = String(source || "");
  if (!input) return [];
  const tokens = [];
  let plain = "";
  let index = 0;

  const flushPlain = () => {
    if (!plain) return;
    tokens.push(...createTextSegments(plain));
    plain = "";
  };

  while (index < input.length) {
    if (input[index] === "\\" && index + 1 < input.length && /[*_`~$[\]\\]/.test(input[index + 1])) {
      plain += input[index + 1];
      index += 2;
      continue;
    }

    // Inline code: `...`
    if (input[index] === "`") {
      const end = input.indexOf("`", index + 1);
      if (end > index + 1) {
        flushPlain();
        tokens.push(...createTextSegments(input.slice(index + 1, end), { code: true }));
        index = end + 1;
        continue;
      }
    }

    // Inline math: $...$ (Pandoc/KaTeX rule: no leading/trailing space, no trailing digit like "$5 and $10")
    if (input[index] === "$" && input[index + 1] !== "$" && input[index + 1] !== " " && input[index + 1] !== "\t") {
      let end = index + 1;
      while (end < input.length) {
        if (input[end] === "\\" && end + 1 < input.length) {
          end += 2;
          continue;
        }
        if (input[end] === "$") break;
        end += 1;
      }
      const nextChar = input[end + 1] || "";
      if (
        end < input.length
        && end > index + 1
        && input[end] === "$"
        && input[end - 1] !== " "
        && input[end - 1] !== "\t"
        && !/\d/.test(nextChar)
      ) {
        const expr = input.slice(index + 1, end).trim();
        if (expr) {
          if (expr.length > NOTION_MAX_EQUATION_LENGTH) {
            throw new Error(`Inline equation exceeds Notion's ${NOTION_MAX_EQUATION_LENGTH}-character limit (${expr.length} chars).`);
          }
          flushPlain();
          tokens.push({ type: "equation", equation: { expression: expr } });
          index = end + 1;
          continue;
        }
      }
    }

    // Markdown link: [label](url)
    if (input[index] === "[") {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(input.slice(index));
      if (linkMatch) {
        const safeUrl = resolveNotionLinkUrl(linkMatch[2], siteOrigin);
        if (safeUrl) {
          flushPlain();
          tokens.push(...createTextSegments(linkMatch[1], {}, safeUrl));
          index += linkMatch[0].length;
          continue;
        }
      }
    }

    // Bold + Italic: ***...***
    if (input.startsWith("***", index)) {
      const end = input.indexOf("***", index + 3);
      if (end > index + 3) {
        flushPlain();
        tokens.push(...createTextSegments(input.slice(index + 3, end), { bold: true, italic: true }));
        index = end + 3;
        continue;
      }
    }

    // Bold: **...**
    if (input.startsWith("**", index)) {
      const end = input.indexOf("**", index + 2);
      if (end > index + 2) {
        flushPlain();
        tokens.push(...createTextSegments(input.slice(index + 2, end), { bold: true }));
        index = end + 2;
        continue;
      }
    }

    // Strikethrough: ~~...~~
    if (input.startsWith("~~", index)) {
      const end = input.indexOf("~~", index + 2);
      if (end > index + 2) {
        flushPlain();
        tokens.push(...createTextSegments(input.slice(index + 2, end), { strikethrough: true }));
        index = end + 2;
        continue;
      }
    }

    // Italic: *...*
    if (input[index] === "*" && input[index + 1] !== "*") {
      const end = input.indexOf("*", index + 1);
      if (end > index + 1 && input[end - 1] !== " ") {
        flushPlain();
        tokens.push(...createTextSegments(input.slice(index + 1, end), { italic: true }));
        index = end + 1;
        continue;
      }
    }

    plain += input[index];
    index += 1;
  }

  flushPlain();
  return assertRichTextLimit(tokens);
}

function splitTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparatorLine(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function isBlockBoundary(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (matchOpeningFence(trimmed)) return true;
  if (/^\$\$/.test(trimmed)) return true;
  if (STANDALONE_IMAGE_RE.test(trimmed)) return true;
  if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^[-*+]\s+/.test(trimmed)) return true;
  if (/^\d+\.\s+/.test(trimmed)) return true;
  return false;
}

export function extractLocalImageRefs(meta, body) {
  const refs = new Set();
  const addIfLocal = (raw) => {
    const value = String(raw || "").trim();
    if (!value || /^https?:\/\//i.test(value)) return;
    refs.add(value);
  };
  if (meta?.cover) addIfLocal(meta.cover);
  const lines = String(body || "").replace(/\r\n/g, "\n").split("\n");
  let activeFenceTicks = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (activeFenceTicks > 0) {
      if (isClosingFence(trimmed, activeFenceTicks)) {
        activeFenceTicks = 0;
      }
      continue;
    }
    const fence = matchOpeningFence(trimmed);
    if (fence) {
      activeFenceTicks = fence.ticks;
      continue;
    }
    const standalone = STANDALONE_IMAGE_RE.exec(trimmed);
    if (standalone) {
      addIfLocal(standalone[2] || standalone[3]);
    }
  }
  return [...refs];
}

export function findInlineImages(body) {
  const findings = [];
  const lines = String(body || "").replace(/\r\n/g, "\n").split("\n");
  let activeFenceTicks = 0;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const trimmed = lines[idx].trim();
    if (activeFenceTicks > 0) {
      if (isClosingFence(trimmed, activeFenceTicks)) {
        activeFenceTicks = 0;
      }
      continue;
    }
    const fence = matchOpeningFence(trimmed);
    if (fence) {
      activeFenceTicks = fence.ticks;
      continue;
    }
    if (STANDALONE_IMAGE_RE.test(trimmed)) continue;
    for (const match of trimmed.matchAll(INLINE_IMAGE_RE)) {
      findings.push({
        line: idx + 1,
        target: (match[1] || match[2] || "").trim(),
      });
    }
  }
  return findings;
}

export function markdownToNotionBlocks(markdownBody, {
  resolveImageUrl = (raw) => raw,
  requireHttpsImages = true,
  siteOrigin = "",
} = {}) {
  const lines = String(markdownBody || "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  const inlineOptions = { siteOrigin };
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (supports >=3 backticks & info-string metadata like ```js title="a.js")
    const fence = matchOpeningFence(trimmed);
    if (fence) {
      const language = normalizeCodeLanguage(fence.lang);
      const codeLines = [];
      i += 1;
      while (i < lines.length && !isClosingFence(lines[i].trim(), fence.ticks)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeSegments = assertRichTextLimit(
        createTextSegments(codeLines.join("\n") || " "),
        "code block",
      );
      blocks.push({
        object: "block",
        type: "code",
        code: {
          language,
          rich_text: codeSegments,
        },
      });
      continue;
    }

    // Display equation block: $$ ... $$
    if (trimmed.startsWith("$$")) {
      const singleLineMatch = /^\$\$(.+?)\$\$\s*$/.exec(trimmed);
      let expression;
      if (singleLineMatch) {
        expression = singleLineMatch[1].trim();
        i += 1;
      } else {
        const eqLines = [];
        const rest = trimmed.slice(2).trim();
        if (rest) eqLines.push(rest);
        i += 1;
        while (i < lines.length && !lines[i].trim().endsWith("$$")) {
          eqLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) {
          const closing = lines[i].trim().slice(0, -2).trim();
          if (closing) eqLines.push(closing);
          i += 1;
        }
        expression = eqLines.join("\n").trim();
      }
      if (expression) {
        if (expression.length > NOTION_MAX_EQUATION_LENGTH) {
          throw new Error(`Display equation exceeds Notion's ${NOTION_MAX_EQUATION_LENGTH}-character limit (${expression.length} chars).`);
        }
        blocks.push({
          object: "block",
          type: "equation",
          equation: { expression },
        });
      }
      continue;
    }

    // Divider
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      blocks.push({ object: "block", type: "divider", divider: {} });
      i += 1;
      continue;
    }

    // Headings (Notion supports heading_1..heading_3; clamp deeper Markdown headings)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length);
      const type = `heading_${level}`;
      blocks.push({
        object: "block",
        type,
        [type]: {
          rich_text: parseInlineRichText(headingMatch[2].trim(), inlineOptions),
        },
      });
      i += 1;
      continue;
    }

    // Standalone image: ![caption](url) or ![caption](<path with spaces>)
    const imageMatch = STANDALONE_IMAGE_RE.exec(trimmed);
    if (imageMatch) {
      const caption = imageMatch[1].trim();
      const rawTarget = (imageMatch[2] || imageMatch[3] || "").trim();
      const resolvedUrl = resolveImageUrl(rawTarget);
      if (!resolvedUrl || (requireHttpsImages && !/^https:\/\//i.test(resolvedUrl))) {
        throw new Error(`Image URL must resolve to an https:// URL before publishing: ${rawTarget}`);
      }
      if (resolvedUrl.length > NOTION_MAX_URL_LENGTH) {
        throw new Error(`Image URL exceeds Notion's ${NOTION_MAX_URL_LENGTH}-character limit: ${rawTarget}`);
      }
      blocks.push({
        object: "block",
        type: "image",
        image: {
          type: "external",
          external: { url: resolvedUrl },
          ...(caption ? { caption: parseInlineRichText(caption, inlineOptions) } : {}),
        },
      });
      i += 1;
      continue;
    }

    // Blockquote / GitHub Callout (> [!TIP] ...)
    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(quoteLines[0] || "");
      if (alertMatch) {
        const alertKey = alertMatch[1].toUpperCase();
        const alertStyle = CALLOUT_ALERTS[alertKey] || CALLOUT_ALERTS.NOTE;
        const calloutLines = [alertMatch[2], ...quoteLines.slice(1)].map((l) => l.trim()).filter(Boolean);
        blocks.push({
          object: "block",
          type: "callout",
          callout: {
            icon: { type: "emoji", emoji: alertStyle.icon },
            color: alertStyle.color,
            rich_text: parseInlineRichText(calloutLines.join("\n") || alertKey, inlineOptions),
          },
        });
      } else {
        blocks.push({
          object: "block",
          type: "quote",
          quote: {
            rich_text: parseInlineRichText(quoteLines.join("\n"), inlineOptions),
          },
        });
      }
      continue;
    }

    // Markdown table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headerCells = splitTableRow(trimmed);
      const tableWidth = headerCells.length;
      const rows = [headerCells];
      i += 2;
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim()) {
        const cells = splitTableRow(lines[i]);
        while (cells.length < tableWidth) cells.push("");
        rows.push(cells.slice(0, tableWidth));
        i += 1;
      }
      if (rows.length > NOTION_MAX_TABLE_ROWS) {
        throw new Error(
          `Markdown table has ${rows.length} rows, exceeding Notion's ${NOTION_MAX_TABLE_ROWS}-row per-block limit; split into smaller tables.`,
        );
      }
      blocks.push({
        object: "block",
        type: "table",
        table: {
          table_width: tableWidth,
          has_column_header: true,
          has_row_header: false,
          children: rows.map((cells) => ({
            object: "block",
            type: "table_row",
            table_row: {
              cells: cells.map((cell) => parseInlineRichText(cell, inlineOptions)),
            },
          })),
        },
      });
      continue;
    }

    // Todo list item
    const todoMatch = /^[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed);
    if (todoMatch) {
      blocks.push({
        object: "block",
        type: "to_do",
        to_do: {
          checked: todoMatch[1].toLowerCase() === "x",
          rich_text: parseInlineRichText(todoMatch[2].trim(), inlineOptions),
        },
      });
      i += 1;
      continue;
    }

    // Bulleted list item
    const bulletMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      blocks.push({
        object: "block",
        type: "bulleted_list_item",
        bulleted_list_item: {
          rich_text: parseInlineRichText(bulletMatch[1].trim(), inlineOptions),
        },
      });
      i += 1;
      continue;
    }

    // Numbered list item
    const numberedMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (numberedMatch) {
      blocks.push({
        object: "block",
        type: "numbered_list_item",
        numbered_list_item: {
          rich_text: parseInlineRichText(numberedMatch[1].trim(), inlineOptions),
        },
      });
      i += 1;
      continue;
    }

    // Paragraph (merge consecutive non-boundary lines)
    const paragraphLines = [trimmed];
    i += 1;
    while (i < lines.length && !isBlockBoundary(lines[i])) {
      if (lines[i].trim().includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
        break;
      }
      paragraphLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push({
      object: "block",
      type: "paragraph",
      paragraph: {
        rich_text: parseInlineRichText(paragraphLines.join(" "), inlineOptions),
      },
    });
  }

  return blocks;
}

export function estimateReadTime(markdownBody) {
  const plain = String(markdownBody || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/[#>*`~\-$]/g, " ");
  const cjkChars = (plain.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinWords = (plain.replace(/[\u4e00-\u9fff]/g, " ").match(/[A-Za-z0-9]+/g) || []).length;
  const minutes = Math.max(1, Math.round(cjkChars / 350 + latinWords / 200));
  return `${minutes} 分钟`;
}
