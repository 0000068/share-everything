---
name: blog-publisher
description: Write, polish, compress images to WebP, upload to Cloudflare R2, and publish formatted blog articles to this site's Notion database with mandatory preview confirmation before publishing.
---

# Blog Writing & Publishing Workflow

Use this skill whenever the user sends images, rough notes, outlines, or drafts and asks to write, polish, format, upload images, or publish an article to their blog.

## Non-Negotiable Safety Rules

1. **Always preview BEFORE any upload or publish**:
   - First draft/polish the complete article locally in `tmp/drafts/<slug>.md` with Frontmatter (`title`, `source_id`, `category`, `tags`, `excerpt`, `date`, `read_time`, `cover`).
   - Run `node scripts/publisher/publish.mjs --file tmp/drafts/<slug>.md --dry-run` to compress images locally via `sharp` (auto-rotating EXIF, stripping GPS/device metadata, computing SHA-256) and verify block parsing.
   - Present the **full article preview, metadata summary, and list of images to be made public on R2** to the user in chat.
   - **NEVER** upload images to R2 or write to Notion until the user explicitly confirms (`确认发布` / `发吧` / `确认上传`).
2. **Cloudflare transparency rule**:
   - Before executing any Cloudflare R2 upload, clearly list the target bucket (`R2_BUCKET_NAME` from `.env.local`), exact `images/v1/<sha256>.webp` object keys, and sizes, and proceed only after user confirmation.
3. **Never touch production secrets or commit drafts**:
   - All drafts live under `tmp/drafts/` and state under `tmp/publisher-state.json` (both gitignored).
   - Never print `NOTION_PUBLISHER_TOKEN` or any API token in chat or terminal logs.

## Standard Workflow

### Step 1: Draft & Polish
Write the article to `tmp/drafts/<slug>.md` using this Frontmatter format:

```markdown
---
title: 文章标题
source_id: stable-slug-2026-12
category: 技术
tags: [标签1, 标签2]
excerpt: 一两句精准摘要（用于列表卡片与 SEO 描述）
date: 2026-12-02
read_time: 6 分钟
cover: ./path-to-cover.jpg
---
```

Supported Notion-native Markdown features (all matched 1:1 with `js/notion-content.js`):
- Headings (`#`, `##`, `###`), paragraphs, inline bold/italic/strikethrough/code/links/inline `$math$`
- Fenced code blocks with language tags (` ```js `, ` ```bash `, etc.)
- Display math (`$$ ... $$`)
- GitHub Callouts (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`)
- Blockquotes (`> ...`), bullet/numbered/todo lists, Markdown tables, dividers (`---`)
- Standalone images (`![图片说明](./local-image.png)`)

Verify `category` matches one of the target Notion database's existing Select options whenever possible.

### Step 2: Local Image Prep & Dry-Run Verification
Run:
```powershell
node scripts/publisher/publish.mjs --file tmp/drafts/<slug>.md --dry-run
```
Inspect the JSON output: confirm `preparedImages` sizes/dimensions, `blockCount`, `atomicSingleRequest`, and zero errors.

### Step 3: Present Preview & Wait for Explicit Confirmation
Show the user:
1. Metadata table (标题、分类、标签、摘要、日期、阅读时长、封面、正文块数)
2. List of images to upload (target bucket + `images/v1/<sha256>.webp` + compressed WebP size)
3. Full polished article body for review

Wait for the user's explicit go-ahead.

### Step 4: Upload to R2 & Publish to Notion
After explicit user approval, choose the upload path:
- **Path A (Cloudflare MCP — default in Antigravity)**:
  1. Upload each prepared WebP from `tmp/publisher-assets/images/v1/<sha256>.webp` to Cloudflare R2 (`PUT /accounts/{account_id}/r2/buckets/{bucket}/objects/{key}` with `Content-Type: image/webp` and `Cache-Control: public, max-age=31536000, immutable`).
  2. Write the uploaded URL map (`{ "<localRef>": "<R2_PUBLIC_ORIGIN>/images/v1/<sha256>.webp" }`, where `<R2_PUBLIC_ORIGIN>` already includes `https://`) to `tmp/publisher-assets/image-map.json`.
  3. Run:
     ```powershell
     node scripts/publisher/publish.mjs --file tmp/drafts/<slug>.md --image-map tmp/publisher-assets/image-map.json --publish
     ```
- **Path B (Direct Cloudflare API token in `.env.local`)**:
  - When `CLOUDFLARE_R2_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `R2_BUCKET_NAME` are configured in `.env.local`, omit `--image-map` and run `node scripts/publisher/publish.mjs --file tmp/drafts/<slug>.md --publish` directly.

In both paths, `publish.mjs` verifies every image returns HTTP `200` `image/*` (falling back to ranged `GET` on `405`; pass `--skip-image-verify` only if an external host blocks automated checks), creates the Notion page atomically with up to 100 initial blocks + cover + properties (rolling back via archive if appending extra batches fails), and records the idempotency receipt in `tmp/publisher-state.json`. Return the live article URL (`/posts/<pageId>`) and Notion URL to the user.
