---
name: blog-publisher
description: Prepare Markdown articles and WebP images for this blog. Obtain separate, content-bound approval for an image upload or a public Notion article.
---

# Local blog publishing

Keep unpublished articles and their images together under `tmp/drafts/<slug>/`. The target Notion database publishes every page. Store credentials locally and keep them out of chat, manifests and Git.

## Prepare the draft

Use a stable `source_id`. Supply only the optional fields the article needs. Each local image must resolve inside the draft's directory, including symlink targets.

```markdown
---
title: 示例文章
source_id: example-article
category: 技术
tags: [笔记]
excerpt: 文章简介
date: 2026-12-02
read_time: 3 分钟
cover: ./cover.png
---

![图注](./diagram.png)
```

Headings, standalone images, callouts, tables, equations, code blocks and flat lists are supported. Flatten nested lists explicitly, close display equations and escape literal table separators as `\|`. Use real calendar dates. This CLI limits category and tag names to 100 UTF-16 code units. Place each article image on its own line. Use existing category and tag options when possible.

## Preview and confirm the scope

```powershell
node scripts/publisher/publish.mjs --file tmp/drafts/example/article.md --dry-run
```

Preview performs local image conversion and a read-only schema check when database credentials are present. Use `--offline` for a local draft review. Before public release, preview with the target database configured and inspect any unmatched metadata columns. The JSON result includes the manifest path, action-specific approval digests, asset keys and byte sizes. The default manifest is private to this workspace under `tmp/publisher-manifests/` and is selected by canonical draft path. Keep it separate from all inputs and receipts. If an older preview was made through an alias, preview again and renew approval. Use `--manifest <file>` consistently to choose a different private file.

Show the full article, metadata, target database, bucket, every public image URL and warnings. The manifest records the output hash for local WebP files and the hash in an existing managed R2 key. An external host can change the bytes at its URL, so its hash and object key are null. Use a local copy for an image whose bytes need approval. Explain the effects of the proposed action and wait for the user to approve that exact preview. Keep the approved digest from that conversation. If the content, map, destination, or batching policy changes, show a fresh preview and obtain fresh approval.

- **仅上传这些图片** authorizes public R2 uploads only. Use the displayed `uploadApproval` with `--upload-only`. Return the image URLs and stop.
- **上传图片并公开发布这篇文章** authorizes R2 uploads and creation of the reviewed Notion article. Use the displayed `publishApproval` with `--publish`. A request for image upload alone never authorizes this action.

```powershell
node scripts/publisher/publish.mjs --file tmp/drafts/example/article.md --upload-only --approve <uploadApproval>
node scripts/publisher/publish.mjs --file tmp/drafts/example/article.md --publish --approve <publishApproval>
```

Each command above represents a separate choice. Direct uploads use the Cloudflare REST Account API Token documented in `.env.example`. For an approved MCP upload, use only the displayed WebP objects, then pass `--image-map <json-file>` to the authorized command. The JSON maps original local references to their full R2 public URLs. The CLI recomputes WebP hashes and checks every mapping. A complete mapping needs `R2_PUBLIC_ORIGIN` but no bucket or direct-upload credentials; configure the bucket before previewing any direct upload. Managed R2 images always require an HTTP 200 response declaring WebP. External images must use a supported raster type, not SVG.

## Receipts and interrupted publication

The default permits one Notion create request. For an unusually long article, explain that readers can see partial content and obtain explicit approval for `--allow-batches` during both preview and publication. Keep `tmp/publisher-state.json` between runs. A rich-text column named `SourceId` or `Source ID` enables remote reconciliation. Serialize publishers across machines because Notion does not provide a unique constraint on this field.

Retry the same approved command after an interruption. It reuses the original page when a receipt, committed resource ID, or remote match establishes the outcome. A stale local lock can be reclaimed only when its owner is known to have exited. If a write is still ambiguous, inspect the original page and receipt before proceeding; never clear a pending append to force a retry. A rejected multi-batch append may leave an archived page. An intentionally separate article needs a new `source_id` and a fresh approval. Return the Notion URL or `/posts/<pageId>` only after the CLI reports the outcome.
