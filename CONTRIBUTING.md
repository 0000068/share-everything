# Contributing

Thanks for taking a look at Share Everything.

This project is best treated as an early open-source Notion + Vercel personal blog template. Please keep changes small, documented, and aligned with the no-framework vanilla JS direction.

## Local Checks

Use Node.js 22.13.0–22.x or Node.js 24.x; this matches the versions covered by CI and the repository's `engines` contract.

Install the exact dependency tree first:

```bash
npm ci
```

The repository and CI pin `npm@11.9.0` through `packageManager`; if `npm --version` differs, run `npm install --global npm@11.9.0` before the clean install. On Windows PowerShell, use `npm.cmd ci`.

For everyday development, run `npm run check` (`npm.cmd run check` in PowerShell). It covers ESLint, module boundaries and cycles, generated file consistency, the asset fingerprint and versioned references, performance budgets, and smoke tests including RSS. After editing frontend assets or branding, run `npm run assets:sync` before checking.

For a release, use `npm.cmd run verify:release` on Windows **instead of repeating `check`**. It runs `check`, the static build, the dependency audit (requires npm registry access), and strict browser checks in parallel. All seven pixel baselines are required. The release command forces `VISUAL_STRICT=1` and `VISUAL_SKIP_DIFF=0`. Do not point the output directory at the baselines or refresh them just to clear a failure.

CI checks and builds on Node 22.13.0 and Node 24, audits on Node 24, and tests structure and interactions in Linux Chrome without comparing Windows font pixels.

`notion:live-check` is optional and requires real `NOTION_TOKEN` and `NOTION_DATABASE_ID` values.

## Pull Requests

- Explain the user-visible behavior change.
- Include screenshots for visual changes when useful.
- Keep server concerns in the focused modules under `server/`.
- Keep frontend dependencies explicit through `js/app.js`.
- Keep remote-image network policy in `server/image-proxy.js`, source authorization in `server/image-source-policy.js`, and byte-format detection in `server/image-format.js`; API handlers should compose these modules rather than import another handler.
- Add behavior-focused tests for boundary changes. Image endpoints must preserve signed-source authorization, real raster validation, JSON error MIME, SSRF protection, and bounded origin work.
- Do not add production-domain literals outside the documented fallback files.

## Project Scope

Good fits:

- Notion database compatibility fixes.
- Vanilla JS runtime improvements.
- Security, caching, routing, and rendering hardening.
- Documentation for self-hosting and configuration.

Poor fits:

- Framework rewrites.
- Assumptions that every fork is production-ready without configuration.
- Features that require private Notion content to be exposed.
