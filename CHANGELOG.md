# Changelog

All notable changes to this project are tracked here.

## 8.29.2 - 2026-12-26

- Remove the redundant oversized listing heading (`总览` / `收藏`) visually on desktop as well (retaining the semantic `<h1>` as screen-reader-only for SEO and SPA focus management, with global `h1[data-spa-managed-focus]:focus { outline: none; }`) and tighten desktop listing vertical rhythm (`padding-top: 96px`, search bottom margin `24px`, filters bottom margin `36px`).
- Upgrade cross-platform typography sharpness across desktop and mobile: centralize `--font-sans` with `"SF Pro Text"`, `"Segoe UI"`, `"PingFang SC"`, `"Hiragino Sans GB"`, `"Microsoft YaHei UI"`, and `"Noto Sans SC"`; snap small UI controls from fractional rem sizes (`13.6px`/`11.84px`/`12.48px`/`14.4px`) to crisp integer CSS pixels (`14px`/`12px`/`13px`/`15px`/`18px`); adjust desktop pill weights (`400` inactive / `500` active) so Windows avoids heavy `700 Bold` smearing at 12–14px; and remove `backdrop-filter` from small light-mode pills, nav buttons, and light cards so Windows ClearType subpixel antialiasing remains crisp.

## 8.29.1 - 2026-12-26

- Tighten and balance the vertical spacing between the three mobile homepage hero sections (`gap: clamp(14px, 2svh, 17px)`, `padding-bottom: max(6.5svh, env(safe-area-inset-bottom))`) anchored to the lower shortcut strip position, and size up the three mobile shortcut capsules slightly (`width: min(63vw, 228px); height: 39px; font-size: 0.84rem;`) while retaining `>= 44×44px` hit areas.
- Lighten the top route-loading progress bar (`.page-progress-bar`) in light mode across both desktop and mobile to a delicate `2.5px` pastel cyan-blue-violet-pink ribbon (`#56d7e8` → `#7fb3ff` → `#b796ff` → `#f495ca`) with a soft glow instead of inheriting dark text-contrast accent colors.

## 8.29.0 - 2026-12-26

- Refine the mobile homepage three-shortcut capsule bar (dark and light parity): shrink the visible pills to a sleeker `min(60vw, 214px)` strip (`36px` tall, `0.81rem`, full `100px` capsule radius) and shift them downward (`margin-top: clamp(16px, 3svh, 26px)`) for cleaner breathing room below the search bar while extending their invisible hit box via `::after` to retain `>= 44×44px` touch targets.
- Overhaul mobile-only tactile press feedback, navigating/loading visual cues, and page transition choreography (desktop completely unchanged):
  - Add a passive delegated touch press controller in `js/ui-effects.js` (`data-touch-pressed="true"`, 95ms minimum visibility on quick taps, auto-cancelled when scrolling > 10px) and resolve mobile CSS `:active` specificity conflicts and sticky `:hover` states across home shortcuts, search icon, theme toggle, filter tabs, blog cards, card bookmark buttons, pagination, bottom dock, article Back pill, and article bookmark button.
  - Add immediate in-flight navigation feedback (`data-mobile-navigating="true"` in `js/spa-router.js` / `js/post-page.js`), glide the mobile bottom-dock pill leftward to `首页` immediately on tap, dim `#blogGrid[aria-busy="true"]` during category/search updates, and render CSS-only pulse card placeholders on empty cold listing loads.
  - Choreograph forward mobile listing entry (search, filters, bottom dock rise, and cards) and forward article entry (`mobile-read` + top chrome fade-in) while keeping Back return instant (`[data-mobile-resume]`), upgrade the dock pill slide to a subtle spring curve, and smoothly recenter user-tapped category tabs in `js/blog-page.js`.

## 8.28.2 - 2026-12-26

- Fix a desktop and mobile logic bug where clicking any category filter pill inside Bookmarks (`#bookmarks`) jumped out to Overview's category listing instead of filtering inside Bookmarks.
- Separate listing view (`overview` vs `bookmarks`) from the active category filter in `js/blog-page.js` and extend `#bookmarks?...` hash routing in `js/site-utils.js` to support `category` (and `view=category` for literal `全部` categories) alongside `search` and `page`.
- Derive Bookmark filter tabs directly from bookmarked entries (preserving remote category order, labels, and icons while highlighting `全部` by default and keeping the active filter visible if its last entry is unbookmarked), with full SPA Back/Forward and real-Chrome desktop/mobile regression coverage.

## 8.28.1 - 2026-12-26

- Restore the full circular capsule shape (`border-radius: 100px`) on the three mobile homepage shortcut pills by tuning `.hero-cta-group` to `width: min(68vw, 254px); gap: 7px;` and removing the `18px` override, preserving both dark/light size parity and the `44×44px` touch-target hit area.

## 8.28.0 - 2026-12-26

- Unify mobile dark-mode and light-mode homepage dimensions so toggling themes produces zero layout shift: shared wordmark size, search bar width (`min(82vw, 328px)`), compact three-shortcut pill strip (`min(68vw, 248px)`, `18px` radius, keeping `>= 44px` touch targets), and framed circular theme switch.
- Upgrade the mobile light-mode `Share Everything` wordmark to match desktop light mode's brighter pastel spectrum and smooth 7-second continuous gradient scroll (pausing cleanly on `[data-mobile-resume]` and reduced motion).
- Improve mobile navigation smoothness and touch responsiveness: reveal compact blog cards synchronously on the first frame without the `index * 80ms` JS timer stagger, switch mobile arrival/article/dock transitions to GPU-composited `translate3d` with an iOS-style deceleration curve (`cubic-bezier(0.22, 1, 0.36, 1)`), animate forward home clicks cleanly while preserving instant Back restoration, add `touch-action: manipulation` across cards and filter/pagination controls, tighten tactile `:active` response to `110ms`, neutralize sticky touch hover shadows on mobile cards, and reduce fixed bottom-dock blur cost (`blur(10px)`).

## 8.27.0 - 2026-12-26

- Refine the mobile dark-mode homepage exclusively (`html:not([data-theme="light"]) body[data-page="index"]` and `assets/mobile-home-starry-bg.svg`): sync the portrait starry backdrop to desktop dark mode's cyan-teal upper-left and amethyst-violet lower-right aurora, add a brighter seamless scrolling wordmark with soft glow (pausing cleanly on resume and reduced motion), update the search input and shortcut buttons to sheer hairline dark glass with subtle per-button edge tints, and frame the top-right theme toggle in a matching translucent ring. Desktop, light-mode, mobile listing, and mobile article layouts are unchanged.

## 8.26.0 - 2026-12-25

- Upgrade category filter pills, blog card badges, and article category badges across both light and dark themes to minimalist vector line icons paired with distinct per-category dual-theme palettes (`data-category-tone`), removing bitmap filter emojis and the blanket light-mode color override while preserving mobile text-only tabs and the original card bookmark button.
- Switch the light-mode desktop homepage `Share Everything` wordmark back to the same pure CSS 6-second continuous scrolling gradient loop as dark mode (removing JavaScript pointer-tracking overrides in `js/ui-effects.js`) while retaining the brighter light-mode palette and translucent white-rimmed glass controls.

## 8.25.0 - 2026-12-25

- Brighten the light-mode `Share Everything` homepage wordmark and restore smooth cursor-driven horizontal color shifting on desktop fine-pointer devices (pausing automatically in dark mode, non-index routes, hidden tabs, mobile viewports, and reduced motion).
- Refine light-mode glass surfaces across the site: translucent white-rimmed frosted glass on the homepage search bar, shortcut buttons, and hover tooltips, and sheer hairline frosted glass without dark hover shadows across the listing navigation, search bar, filter pills, article cards, pagination, floating bookmark button, and article containers.
- Fix desktop blog grid cards stretching unequally when articles with multi-line excerpts sit beside cards without excerpts by keeping desktop blog cards compact and uniform in height (retaining excerpt text in the DOM for bookmark metadata).

## 8.24.0 - 2026-12-25

- Add a bounded, cancellable FIFO wait queue (`IMAGE_PROXY_MAX_QUEUED_REQUESTS`, default 16; 0 disables queueing) to `/api/image` so bursts above 8 concurrent image requests queue within the shared request deadline instead of immediately failing with 503.
- Separate configured category query names from display labels across the home featured shortcut, listing heading, page title, meta description, and OpenGraph metadata, including delayed remote `displayNames` updates and custom categories named `全部` or `收藏`.
- Handle same-listing history Back/Forward and in-page listing navigations within the SPA router transaction without re-fetching `/blog.html` or rebuilding `#spa-content`, preserving mobile scroll and filter-strip restoration, offline retry, and stale-request cancellation.
- Validate internationalized (IDN/Punycode) Vercel production domains through IDNA normalization, replace `URL.parse` in browser-shared content rendering for older Safari/Chrome compatibility, add configurable per-client rate limits to `/api/rss` and `/api/sitemap`, update README documentation, and archive the v8.5/v8.6 performance audit under `docs/`.

## 8.23.0 - 2026-12-25

- Prevent delayed searches, pagination corrections and article recovery from rewriting the destination during Back or Forward navigation. Keep the existing layouts, transitions and mobile scroll restoration.
- Reuse server-rendered articles and JSON-LD without loading the full article renderer. Load it only for client recovery.
- Refresh stale bookmarks only on the current page, using cached summaries before individual article reads. Reuse cover calculations and select appropriate image sizes on landscape phones.
- Compute search text on demand, reuse category metadata and serve robots.txt without loading the article service.
- Simplify setup for Vercel template copies. Validate production settings before building, use the stable project domain when the copy can be identified and show the configured featured category before the first response.
- Check versioned asset references as well as the fingerprint. Protect visual baselines from output collisions and require pixel comparisons in release checks.

## 8.22.0 - 2026-12-25

- On phones, return to the original listing entry and restore the page and category strip offsets. Forward resumes the article at its previous reading position.
- Keep the article visible while a cold listing loads. Handle interrupted returns, retries and history changes between bookmarks and filtered results.
- Give new articles a 180ms, 4px entrance. Skip repeated home and card animations on return and respect reduced motion. Desktop transitions and the v8.21 layouts are unchanged.
- Add router and browser checks for the first restored frame, history traversal, rapid taps and narrow desktop windows. Retain all seven visual baselines.

## 8.21.0 - 2026-12-25

- Simplify the mobile homepage with a smaller wordmark and three matching text buttons. Remove the decorative emblem and search placeholders while keeping accessible search labels.
- Align listing search with the theme switch. Keep the mobile heading available for screen readers and SPA focus, and mark the active category with color and weight instead of an underline.
- Use 16:9 covers in the two-column mobile grid. Place the 44px bookmark beside the title and category, hide reading time and use a compact text-only dock.
- Extend layout checks and refresh only the reviewed mobile home and listing baselines. Keep desktop and article layouts unchanged.

## 8.20.0 - 2026-12-25

- Add a compact homepage emblem, search hints and labeled shortcuts in both themes without changing the desktop layout.
- Replace mobile category pills with text tabs and a gradient underline. Bring the active category into view without scrolling the page.
- Keep the two-column grid, move bookmarks to the cover, put titles first and show reading time when available. Reduce the dock width while retaining touch targets and safe-area spacing.
- Extend mobile interaction and desktop layout checks. Refresh only the reviewed mobile home and listing baselines.

## 8.19.0 - 2026-12-25

- Remove the light desktop Back link and tag backgrounds, retain compact pill styling and switch the Back text color immediately with the theme.
- Replace the dark featured badge's pink fill with a translucent ice-blue palette in site configuration and client defaults.
- Give the light homepage a brighter rainbow wordmark, higher-contrast particles and static colored specks on compact screens. Keep the dark homepage and particle budgets unchanged.
- Check that the light desktop Back link stays transparent when returning from the compact layout.

## 8.18.0 - 2026-12-25

- Add an optional light palette with rainbow headings. Restore the preference before first paint, sync tabs and keep switching available when storage is blocked.
- Keep the dark star field and two-column mobile layout. Fix WebKit card sizing, increase tap targets and slide the dock highlight between overview and bookmarks.
- Place the mobile bookmark beside Back instead of over article text. Wrap long pasted URLs, adapt Notion annotation colors and preserve keyboard focus indicators on controls.
- Keep the current route visible during mobile loading, respect reduced motion and test theme persistence, dock alignment and SSR contrast in both palettes.

## 8.17.0 - 2026-12-25

- Add CSV onboarding, Notion diagnostics, a web rebrand workflow and shared site configuration for fork deployments.
- Add an RSS feed with automatic discovery and a local Markdown publisher with separate upload/publication approvals, private receipts and optional `SourceId` reconciliation.
- Protect drafts and receipts across filesystem aliases, recover abandoned locks, preserve rollback errors and reject lossy Markdown and invalid metadata before writing.
- Restore article UI after temporary SSR failure. Normalize listing URLs, cancel superseded navigation and preloads, and bound bookmark refresh retries across view changes.
- Correct mobile listing layout, filter hit targets, bookmark keyboard focus, featured-label contrast and read-only task semantics.
- Limit list requests, unify public article 404 responses, avoid duplicate summary caches and handle SSR template failures and cover timeouts.
- Fix aliased CLI entry points, asset stamping and rebrand validation. Update locked dependencies and isolate workflow push credentials.

## 8.16.0 - 2026-12-02

- Preserve public articles during temporary Notion block failures. Keep signed media on the current deployment and canonical metadata on its configured origin.
- Migrate bookmarks to per-article storage. Restore failed history traversals, pending searches, keyboard focus and Unicode math rendering.
- Count HTML in critical-resource budgets, defer decorative list work, audit real SSR in the browser and align development assets with the build allowlist.
- Recover from quota-limited bookmark migrations and clock skew, preserve retry targets across history edits, and serve files correctly from aliased development workspaces.
- Upgrade the locked development dependency cross-spawn to 7.1.2.

## 8.15.0 - 2026-11-29

全量深度审查修复与全链路加固

- **服务端流安全、SSRF、缓存与安全头加固**：
  - `server/image-proxy.js` 与 `api/image.js` 在收到上游响应瞬间即挂载早期 `error`/`aborted`/`close` 状态监听并向流式管道透传请求 `signal`，杜绝窗口期内未捕获 `EventEmitter` 崩溃与断连挂起；封禁非标准端口、IPv6 本地 NAT64（`64:ff9b:1::/48`）、IPv4 兼容地址（`::/96`）与 6to4（`2002::/16`），并对非 IP 输入 fail-closed；`readNonNegativeEnvInteger` 拒绝空串回退默认值。
  - `server/image-source-policy.js` 为封面与正文图片签名引入端点域隔离（`cover` / `block`，向后兼容 `image`），`api/cover.js` 拒绝正文 `block` 签名重放至 Sharp 转码端点并将输入像素上限降至 `24,000,000`、对格式字典使用自有属性校验。
  - `api/post.js` 移除公开 CDN 缓存 SSR 响应中的每请求 CSP nonce 并通过 `stripContentSecurityPolicyMeta` 剥离静态 `<meta>` CSP，确保 HTTP CSP 响应头为唯一权威策略；将 `createRequestLifecycle` 提前至模板读取前；为 `api/post.js` 与 `api/post-data.js` 增设单实例客户端限流（默认 120 req/min）；`api/robots.js` 与 `api/sitemap.js` 拒绝任意冗余查询参数防止 CDN 缓存碎片化。
  - `server/post-service.js` 在全量摘要缓存命中时直接内存过滤，避免按分类重复缓存 24 份数据集，并修复未知分类缓存污染与冷/热回退分歧；`server/cache-store.js` 阻止 `createSingleFlight().get()` 暴露已取消任务并优先淘汰无错误冷却的空闲槽位；`server/block-service.js` 跳过 `child_page`/`child_database` 递归；`server/request-guard.js` 在非 Vercel 环境优先使用 `req.socket.remoteAddress` 防 `X-Forwarded-For` 伪造；`server/request-lifecycle.js` 识别预中止请求；`server/public-content.js` 将错误缓存头移入 `!res.headersSent` 保护；`server/notion-config.js` 拒绝空白与布尔值环境变量 coercion。
- **前端路由、引导、安全白名单与 LaTeX/MathML 修复**：
  - `js/notion-content-url.js`、`js/site-utils.js`、`js/blog-bootstrap.js` 与 `js/spa-router.js` 全面拦截同源 `blob:` URL 绕过；收紧 YouTube/Bilibili 嵌入白名单并支持 `player.vimeo.com/video/:id`；`sanitizeCoverBackground` 放行 CSS Color 4 `/` 透明度语法并拒绝注释标记；`normalizePageNumber` 对齐 `10,000` 上限。
  - `js/spa-router.js` 识别渲染态 SSR 404 文章页避免二次拉取与误弹网络错误提示，修复同页带 hash 的 `hardNavigateOnce` 刷新、hash-only `popstate` 中止在途导航、退出动画与 HTML 抓取并行（尊重 `prefers-reduced-motion`），并在 `<=768px` 跳过 `#spa-content` transform 防止移动端固定顶栏抖动。
  - `js/blog-page.js` 不再在 300ms 搜索防抖中改写输入框值（避免吞空格与打断 IME），并在筛选/分页/hash 切换时清理定时器；`js/bookmark.js` 对 404/400 永久失效书签停止 60s 无限轮询、正确响应 `localStorage.clear()` 的 `storage` 事件、复用摘要真实时间戳并导出 `NotionAPI.getPostSummarySnapshot`；`js/notion-api.js` 跳过已失败/取消的 bootstrap 且写入文章详情时不覆盖已有分类色卡。
  - `js/common.js`、`js/ui-effects.js`、`js/runtime-core.js` 与 `js/post-page.js` 修复粒子速度卡滞/后台定时器泄漏/同配置重随机、`post-header` 点击误触发波纹、`cleanupTemporaryFocus` 竞态与 `PageProgress.finish` rAF 泄漏。
  - `js/notion-content.js` 加固 LaTeX 解析器（空上下标不吞 `}`、嵌套 `[` `]` 可选参数、`cases` 左侧大括号、`array` 列格式与 `\\[6pt]` 清理、`\limits`/`\nolimits`、无花括号数学变体及多 `$...$` 片段安全识别）。
- **样式、排版、无障碍与关键资源预算**：
  - `post.html` 将 `#fabBookmark` 与 `#postStatus` 移出带动画 transform 的 `#pageWrapper`，恢复文章页悬浮收藏按钮视口固定；`css/style.css` 将 `@keyframes pageFadeIn` 终态改为 `transform: none` 并共享 `@keyframes fabBounce`。
  - 修复 `.page-title` / `.post-title` 下伸字母裁切与选中态可读性；移动端 `.hero-title` 改为流式 `clamp(1.95rem, 9.2vw, 2.44rem)`；移动端搜索输入框升至 `1rem` 防止 iOS 自动缩放；补全键盘 `:focus-visible` 焦点环与装饰性 SVG `aria-hidden="true"`；为 `.post-math-inline`/`.post-math-display` 启用标准 MathML `display`；扁平化 `js/bookmark.js`/`js/notion-api.js`/`js/spa-router.js` 冗余双重 IIFE，为 `blog.html` 回收约 5 KiB 预算余量。
- **工具链、开发服务器、CI 与文档**：
  - `scripts/local-server.mjs` 加固大小写不敏感路径隔离、静态目录返回 404、拒绝 NUL 字节与协议相对路径、静态路由限定 `GET`/`HEAD`；`scripts/build-static.mjs` 与 `scripts/lib/asset-fingerprint.mjs` 改为有序全量拷贝与真实递归扫描；`scripts/inject-site-meta.mjs` 修复连续缺失 meta 标签插入覆盖；`scripts/lib/dotenv.mjs`、`scripts/lib/pixel-diff.mjs`、`scripts/visual-regression.mjs`（RFC 6455 分片帧与断连清理）、`scripts/release-check.mjs`、`.gitattributes`、`eslint.config.mjs`、`.github/workflows/release-check.yml`、`README.md` 与 `SITE_ARCHITECTURE.md` 全量对齐。

## 8.14.2 - 2026-11-29

深度对抗审查安全与边界加固

- 隔离全链路 `Object.prototype` 字典查找：`js/notion-content.js` 全部块分发、块渲染、富文本颜色、资源标签与 LaTeX 符号/变体/定界映射统一通过自有属性校验，`js/notion-content-shared.js` 改用 `Object.create(null)` 存储分类色彩与渐变映射，`js/notion-content-utils.js` 与 `server/category-navigation.js` 属性查找统一校验自有属性，杜绝 `__proto__`/`toString`/`constructor` 触发异常或泄露 `[native code]`。
- 修复 `js/notion-content.js` 中 `parseLatexSequence` 的空白与定界符顺序缺陷：在检查 `stopCharacter` 前先跳过空白字符，避免 `\frac{ }{x}`、`\frac{a\! }{b}`、`\sqrt[ ]{x}` 将 `}` / `]` 误吞为运算符并破坏后续参数解析。
- 升级 `server/notion-config.js` 的 `createAsyncLimiter` 支持 `{ signal }` 可取消等待队列，并通过 `server/block-service.js` 将请求取消信号透传至块子节点并发限流器与嵌套工作循环，同时清理不可达死分支，避免客户端取消或超时后排队任务继续阻塞并占用上游配额。
- 收紧 `js/notion-content-utils.js`、`js/site-utils.js` 与 `server/category-navigation.js` 的 CSS 颜色/渐变括号与嵌套函数校验：强制单一外层括号平衡并仅放行白名单颜色函数与 `calc(...)`，拒绝 `rgb(0,0,0) env(x)`、`linear-gradient((red)`、`linear-gradient(...) linear-gradient(...)` 等畸形或注入值。
- 修复 `server/cache-store.js` 中 `createKeyedSingleFlight` 在已中止信号 `signal.reason === undefined` 时以 `undefined` reject 的问题，统一回退为标准 `AbortError`。

## 8.14.1 - 2026-11-20

深度审计细节修复与关键资源体积优化

- 修复 LaTeX 环境行列切分（`splitLatexRows` / `splitLatexCells`）与结束标记匹配：支持按 `{}` 与 `\begin{...}` / `\end{...}` 嵌套深度切分分块矩阵，正确保留转义 `\&`（渲染为 MathML 运算符 `<mo>&amp;</mo>`）、花括号内 `&` 以及紧邻 `\end{...}` 的末尾换行 `\\`。
- `NotionAPI` 新增 `hasCachedPosts(requestUrl)`，`js/blog-bootstrap.js` 在 SPA 返回 `/blog.html` 且命中 20 秒本地缓存时直接跳过冗余 `/api/posts-data` 网络请求。
- 加固 `js/blog-bootstrap.js` 封面预热生命周期：已有 `<head>` 预热链接正确计入 3 图上限避免优先级错位与溢出；SPA 导航在数据返回后、列表页接管前被取消或失败时自动移除未接管的 `<link rel="preload" data-blog-cover-preload="true">` 并清理过期 bootstrap 状态。
- 化简 `js/blog-page.js` `describeLoadFailure` 冗余条件；将封面流光骨架 `coverShimmer` 升级为 GPU 合成层 `transform: translateX` 并仅对已显露卡片激活，避免视口外懒加载卡片持续重绘；移除 `css/style.css` 被覆盖的冗余 `.blog-search input` 移动端样式并提取按钮共用 CSS 变量，为 `blog.html` 回收关键资源体积预算。

## 8.14.0 - 2026-11-19

首屏封面加载体验与冷转码优化

- 博客卡片封面加载态移除不透明深黑内联底色，改为通透玻璃态背景与低饱和流光骨架（遵守 `prefers-reduced-motion`），图片就绪后平滑淡入，失败时恢复分类渐变底色。
- 首行前 3 张封面均使用 `loading="eager"` 并行拉取（仅第 1 张 LCP 封面保留 `fetchpriority="high"`），`js/blog-bootstrap.js` 在列表 JSON 返回瞬间即预热前 3 张签名封面（省流量模式限制为 1 张），`js/blog-page.js` 复用已插入的预加载链接避免重复请求。
- `/api/cover` 默认并发槽位由 2 提升至 3（匹配桌面首行三图），WebP / AVIF 编码 `effort` 由 4 调整为 2，显著降低冷缓存转码延迟，同时保留 `sharp.strategy.attention` 智能构图与严格 256 KiB `blog.html` 关键资源体积红线。

## 8.13.0 - 2026-11-19

过载状态码契约、依赖清零与边界加固

- 服务端 `getPublicContentErrorStatus` 保留本地并发过载错误 `single_flight_busy` 的 HTTP `503` 状态码，同时继续将上游 Notion `503` 映射为 `502`；补充 `/api/posts-data`、`/api/post-data`、`/api/post`、`/api/sitemap` 的 HTTP 契约回归。
- 升级 `eslint` 至 `10.15.0`，清除 `minimatch` 传递依赖的 3 个中危 ReDoS 漏洞，`npm audit` 归零。
- 客户端列表页与早期 bootstrap 统一对齐服务端最大页码上限（`10000`），超界页码自动归一回第 1 页并清理 URL；缺少视频 ID 的 YouTube 链接降级为外链卡片；LaTeX 渲染器支持匹配同类嵌套环境并在命令与环境递归间透传深度上限。
- 本地开发服务器补充 `res.headersSent` 流式错误保护并拦截 `tmp`、`output`、`dist` 静态根目录；`.gitignore` 与 `eslint.config.mjs` 统一忽略 `tmp/` 和 `output/`。

## 8.12.0 - 2026-10-15

请求合并精简与资源上限

- 删除重复的 pending-request 实现和无调用者的服务包装函数，服务端生产代码净减少 109 行。
- 文章与分类查询共用有界请求合并机制；同一文章的并发读者共享上游工作，单实例最多处理 20 个不同文章的冷加载。
- 文章失败使用现有 Notion 冷却配置；一个读者离开不会取消其他读者，最后一个读者离开后新请求独立启动，成功结果继续复用原缓存。
- 增加实际文章服务回归，验证规范化 ID 合并、读者取消、全部取消后替换、容量溢出与回收、成功缓存和失败冷却。

## 8.11.0 - 2026-10-15

并发调度与首屏封面可靠性

- 修复异步限流器在微任务交接期间重复分配许可的竞争；排队任务直接接收已占用许可，保持严格并发上限和先到先服务。
- 封面默认保留 2 个活动请求，新增最多 16 个等待请求的可取消队列；排队计入总超时，溢出继续返回带重试提示的 503。
- 客户端断开和超时只取消等待；实际 Sharp 转换结束前继续占用处理槽，保留原有原生任务安全边界。
- 新增竞争、队列取消/超时/溢出、9 张封面突发加载，以及真实 WebP/AVIF 生命周期回归。

## 8.10.0 - 2026-10-15

文章元数据完整性与收藏精简

- SSR 初始化摘要保留 `updatedAt`、分类展示名称和颜色，客户端接管页面及点击收藏后仍保留完整元数据。
- 收藏记录只在 `normalizeBookmark` 中整理字段，删除创建记录时的重复字段清单；元数据代次 9 自动补全旧记录遗漏的分类信息。
- 跨模块回归使用真实 SSR 输出初始化页面，验证修改日期、分类信息、原始正文和收藏持久化，同时禁止重复获取文章 JSON；覆盖旧收藏迁移和快速重新收藏。

## 8.9.0 - 2026-10-15

依赖安全与发布门禁

- 升级 Sharp 0.35.5、postcss-selector-parser 7.1.6，以及 brace-expansion / source-map-js 的修复版本；保留现有 Node 与 npm 版本要求。
- 本地发布门禁同时执行代码检查、正式构建、依赖审计和严格视觉回归，避免本地通过后才被 CI 的依赖检查阻断。
- CI 的两种 Node 版本均验证实际静态构建；依赖审计与本地使用同一脚本。

## 8.8.0 - 2026-09-12

- 修复原生图片转换取消、启动恢复、导航取消、收藏完整性、分类并发、公式与锚点定位等审计问题。
- 静态构建改用公开文件白名单，补充真实浏览器、原生 Sharp 和发布行为回归。详细记录可在 v8.8 提交的 `RELEASE_CHANGESET.md` 中查看。

## 8.7.0 - 2026-09-09

Restore live article navigation and repair the defects found in the full source audit.

- Fixed canonical article redirects looping on Vercel's rewrite-injected `id` query. Redirects now require browser revalidation; malformed path/query variants still canonicalize before content loading.
- Added a direct SSR recovery path for article transport/404 failures while preserving the canonical public address. Aligned SPA HTML's timeout with the existing 35-second JSON budget and retained bootstrap error diagnostics instead of reporting every service failure as a network problem.
- Fixed list-entry URL helpers dropping bookmark cover signatures. Partial session summaries no longer replace full saved metadata; bookmark generation 7 refreshes affected older records.
- Fixed duplicate table rows, stale category/bookmark SEO after SPA navigation, and pagination canonical URLs. Preserved 128-character category identifiers and configured homepage featured links.
- Rejected archived/trashed Notion pages at the public-policy boundary while retaining database-wide publication of active pages.
- Upgraded Sharp to 0.35.4 and PostCSS to 8.5.28, updated vulnerable transitive dependencies, and moved runtime HTML parser `parse5` into production dependencies.
- Added cross-module regression checks covering these behaviors, rewrite-shaped SSR requests, a successful 16-second article response, and service diagnostics. Refreshed generated assets with the `20260909-v87` content fingerprint.

## 8.6.0 - 2026-07-18

Cold-load performance, cancellation, accessibility, caching, and executable release-contract hardening.

- Removed external Google Fonts, their preconnect/CSP hosts, and `font-loader.js`; the site now uses a local system font stack and respects `prefers-reduced-motion` for particles and decorative transitions.
- Added dependency-free `blog-bootstrap.js` so listing JSON starts before the lightweight list client. The blog route now loads only content Shared/Utils/URL helpers, `notion-api.js`, `bookmark.js`, and `blog-page.js`; `notion-article-renderer.js` and the full `notion-content.js` renderer remain exclusive to article routes. Page-specific modulepreloads are guarded by explicit generator markers.
- Split SPA network and preparation deadlines, passed `{ url, signal }` into page loaders, and made warmup compare parsed origins while skipping the active page. Network failures transactionally retain the old DOM/URL/SEO and expose a retry; missing/mismatched runtime versions, invalid documents, and loader/init preparation failures use one deduplicated real navigation to avoid cross-deployment asset mixing. Same-version target modulepreloads are adopted before the page loader runs.
- Added end-to-end cancellation and cumulative operation budgets for browser requests, Notion pagination/block traversal, and image proxy work. Successful public article HTML/JSON uses `s-maxage=300, stale-while-revalidate=600`; failures remain non-cacheable.
- Raised the browser list/detail and early blog-bootstrap budget to 35 seconds, five seconds beyond the complete server Notion operation budget, so valid cold pagination/recursive-block work can finish and warm shared caches instead of being repeatedly cancelled at the former 15-second per-request threshold. Server configuration and explicit operation overrides are clamped to 30 seconds so configuration cannot invert that deadline order.
- Static JS/CSS/assets now use one-year immutable caching with a deterministic content-derived `ASSET_VERSION` fingerprint that the smoke gate recomputes.
- Image and cover APIs now validate the raw query string against one generated parameter order and encoding. `/api/image` accepts only `src → sig`; `/api/cover` requires explicit `format → src → sig → w`, with no `Accept` negotiation or `Vary: Accept`, and width is always explicit. Reordered or equivalently encoded signed URLs are rejected before origin work, preventing CDN-key fragmentation from bypassing cache reuse and Sharp/origin limits.
- Canonicalized every valid Notion post id to one compact lowercase 32-character representation across public route redirects, server URL builders, browser pending/cache keys, bookmark ids, and `/api/post-data` request URLs. Valid uppercase/hyphenated HTML routes permanently redirect to `/posts/<canonical-id>`; duplicate, extra, reordered, or noncanonical data-query aliases fail before upstream work.
- Made bookmark cover signatures self-healing across key rotation: volatile cover metadata expires independently after 30 minutes, current summaries overlay immediately, failed/partial refreshes retry with bounded 5–60 second exponential backoff, `online` triggers an immediate retry, and cross-tab metadata-only storage changes dispatch an update without allowing older responses to overwrite newer refreshes.
- Replaced the fixed desktop/mobile particle split with an adaptive runtime. Widths `<=768px`, `saveData`, and `prefers-reduced-motion` disable the canvas; wider capable displays start at 350 particles, low-capability hardware starts at 120/30fps, and sustained measured frame cost can step between 350, 220, and 120 with bounded recovery.
- Hardened server cache causality: subscriber-aware single-flight cancellation stops origin work only after the final consumer leaves, and late success/failure from abandoned loaders cannot overwrite fresher cache or cooldown state. Category-filtered base page sets are reused across different local search terms, while unknown categories return empty without hitting the Notion query endpoint.
- Routed dynamic sitemap generation through the shared request lifecycle so operation deadlines and client disconnects cancel Notion work; disconnected clients produce no late response, failures remain non-cacheable, and lifecycle listeners/timers are always disposed.
- Added explicit generated-section markers, `import(versioned(...))` architecture edges, dotenv behavior tests, real local-server HTTP checks, deterministic mobile/desktop blog and full-article visual fixtures, and PWA icon metadata validation. Visual capture now polls bounded semantic page readiness, waits for card reveals plus finite CSS animations/transitions, and fails strict runs if motion cannot settle instead of sleeping for a fixed delay; it then verifies live desktop motion, seeds visual-only randomness before page scripts, normalizes infinite CSS animations to one screenshot phase, and closes Chrome through CDP before retrying transient Windows profile locks. All seven scenario names are shared by capture/approval/generation; three-sample generation rejects a maximum pairwise pixel difference above 0.25%; and baseline replacement stages every PNG before a transactional backup/install/rollback so a partial failure cannot leave a mixed set.
- Made the local API request adapter preserve the raw request URL, disconnect listeners, and `aborted` state, so canonical query rejection and lifecycle cancellation behave the same under `npm run dev` as they do after deployment. Because every public API is read-only, unsupported request bodies are drained as streams and never aggregated into memory before the handler's method guard.
- Added 192px, 512px, and maskable PWA icons; raised low-contrast text and interactive target sizes; preserved article-image dimensions only when Notion supplies both intrinsic values, while omitting unknown values instead of inventing a layout-distorting aspect ratio.
- Declared and CI-pinned `npm@11.9.0`; pinned PostCSS 8.5.19, ESLint 10.7.0, and `globals` 17.7.0; normalized fingerprinted web manifests to LF across platforms; and documented clean reproducible installation through `npm ci` / `npm.cmd ci`.
- Narrowed the declared Node runtime to `^22.13.0 || ^24.0.0`, matching the supported Node 22.13–22.x and 24.x lines exercised at their CI boundaries. Strict local visual checks fail when any scenario lacks a baseline, and all seven scenario names are shared by capture, approval, and generation tooling.
- Hardened the Linux Chrome contract after the first synchronized v8.6 run exposed two runner-specific assumptions: browser readiness now has a bounded 30-second cold-start window, and the real-browser 320px desktop contract verifies desktop device metrics, UA shape, and geometry without pretending a headless runner has a physical fine pointer or that desktop hardware cannot have touch points. Deterministic SiteUtils smoke retains exact fine-pointer plus legacy `ontouchstart` classification coverage, while real mobile scenarios retain the coarse-pointer compatibility branch.

## 8.5.0 - 2026-07-10

Image boundary, response correctness, architecture, and executable quality-gate hardening release.

- Split image transport and policy concerns out of the API handlers into `server/image-proxy.js`, `server/image-source-policy.js`, `server/image-format.js`, and `server/request-guard.js`; `/api/image` and `/api/cover` are now transport adapters rather than sharing handler internals.
- Remote image proxy URLs now carry server-issued HMAC signatures. Public post summaries and mapped image blocks receive signatures server-side, unsigned legacy payloads safely fall back to direct HTTPS images, duplicate/extra query fields are rejected, and proxy requests fail closed when no signing key is configured or an explicit secret is shorter than 32 UTF-8 bytes.
- Added bounded per-client origin rate limits and per-instance concurrency gates for raw image fetches and Sharp cover transforms. The timeout now includes initial DNS resolution; non-public special-use IP ranges, each redirect target, bytes, decoded pixels, and validated DNS pinning remain enforced.
- Replaced MIME-header trust with real raster signatures for PNG, JPEG, GIF, WebP, AVIF/HEIF, BMP, TIFF, and ICO. Arbitrary or SVG/XML bytes claiming an image MIME now receive a non-cacheable 415 response.
- Fixed image failure responses so JSON errors always use `application/json; charset=utf-8` and cannot retain stale image `Content-Type`, `Content-Length`, or `Vary` headers. Cover success headers are written only after validation and Sharp conversion succeeds.
- Cover `Accept` negotiation now respects relative quality values, returns 406 when every supported format is refused, and omits `Vary: Accept` for an explicit `format` request.
- HEAD requests now fetch and validate the real GET representation; cover HEAD also runs the bounded transform, so it cannot report cacheable success for bytes that GET would reject.
- Added ESLint 10 with browser/CommonJS/ESM-aware globals, made lint part of `npm run check`, removed dead code found by the new gate, and marked the deployment package private to prevent accidental npm publication.
- Added `scripts/architecture-check.mjs` to reject circular production dependencies and enforce browser/server/API boundaries. The Notion compatibility surface no longer carries test-only dead imports.
- GitHub Actions now runs a strict cross-platform Chrome layout contract in addition to the Node 22/24 fast gate; platform-sensitive pixel diffs remain part of the local strict release check. Workflow permissions are read-only, checkout credentials are not persisted, and reviewed checkout v7.0.0/setup-node v6.4.0 releases are pinned by full commit SHA.
- Upgraded `sharp` to 0.35.3, `postcss` to 8.5.16, and `postcss-selector-parser` to 7.1.4; added ESLint 10.6.0 and `globals` 17.7.0. Full dependency audit remains clear.
- Static CSS/JS entry URLs and `js/app.js` module imports use the `20260710-v85` cache key; package and release documentation are synchronized to 8.5.0.

## 8.4.0 - 2026-06-27

Cover-loading performance release plus the v8.3 audit cache-key follow-up.

- Added `/api/cover`, a Sharp-backed thumbnail route for remote card covers. It accepts approved widths `320`, `640`, and `960`, crops to the card aspect with attention strategy, negotiates AVIF/WebP/JPEG from `Accept`, honors `q=0` exclusions, and emits long edge-cache headers.
- Blog cards now resolve remote covers through `/api/cover`, render responsive `srcset` / `sizes`, and preload the leading covers with `imagesrcset` / `imagesizes` so mobile and desktop clients request smaller generated thumbnails instead of full upstream originals.
- `/api/image` now streams known-size raster responses after a small SVG/XML body-signature sniff, so article images can start reaching the browser without buffering the whole file first while keeping SSRF, MIME, redirect, and size guards intact.
- `js/notion-content-url.js`, `js/notion-content.js`, and `js/site-utils.js` expose shared cover URL and `srcset` helpers so browser rendering, SSR-facing modules, and smoke checks use one contract.
- The local dev server now routes `/api/cover`, and the smoke harness supports streaming writes plus native `node_modules` requires for the Sharp-backed route.
- Smoke coverage now asserts `/api/cover` WebP generation, JPEG fallback when WebP is explicitly refused, width validation, cache headers, method guards, frontend `srcset` contracts, the Sharp production dependency, and `/api/image` streaming behavior.
- Mobile home starfield CSS URLs still use the current `20260608-v84` cache key in both the real mobile media block and the `html.is-mobile-device-viewport` compatibility fallback.
- Static CSS/JS entry URLs and `js/app.js` module imports use the `20260608-v84` cache key.
- `package.json`, `package-lock.json`, README badge, `FIX_TODO.md`, and `SITE_ARCHITECTURE.md` are synced to 8.4.0.

## 8.3.0 - 2026-06-07

Public route and listing-state hardening pass from a full line-by-line audit. No visual layout changes.

- `api/post-data.js` and `api/post.js` now validate public post ids through `server/public-content.js` before calling the Notion layer. Only canonical Notion UUIDs and compact 32-character page ids are accepted; path-like ids such as `unsafe/post?debug=1` return a non-cacheable 404 without upstream work.
- Public pagination parsing is now strict across `server/public-content.js`, `server/post-service.js`, `server/notion-server.js`, `js/blog-page.js`, and `js/site-utils.js`: partially numeric values like `2abc` fall back to page 1, while canonicalizable values like `02` remain accepted as page 2.
- Blog listing state now caps category/search query input to match the public API, removes default query noise (`category=全部`, `search=`, `page=1`), and canonicalizes bookmark routes with empty query params back to `/blog.html#bookmarks`.
- `js/site-utils.js` only treats `#bookmarks` and `#bookmarks?...` as bookmark routes, so hashes that merely share the prefix (for example `#bookmarks-old`) no longer collapse into the local bookmark view.
- `js/bookmark.js` replaces raw control-character separators in bookmark snapshot keys with named escaped constants, making the source auditable while keeping the stored comparison format unchanged.
- Smoke coverage now locks the new API id guard, strict positive-integer parsing, bookmark hash prefix handling, default listing query cleanup, and empty-query bookmark route cleanup.
- Static CSS/JS entry URLs use the `20260607-v83` cache key.
- `package.json`, `package-lock.json`, README badge, `FIX_TODO.md`, and `SITE_ARCHITECTURE.md` synced to 8.3.0.

## 8.2.0 - 2026-05-29

Security and correctness hardening pass surfaced by a full code audit. No runtime rendering or visual changes.

- `scripts/smoke-check.mjs` production-domain guard now scans the git-tracked file set (`git ls-files`) instead of walking the whole working tree, keeping the filesystem walk as a fallback when git is unavailable and widening its skip list to every gitignored top-level directory. Local `npm run check` was failing because gitignored local state — `.claude/settings.local.json`, and any local `.env` whose `SITE_URL` points at the production domain — tripped the "production domain hardcoding" assertion; the scan now matches a clean CI checkout and only flags version-controlled source.
- `vercel.json` moves `X-Content-Type-Options: nosniff` from the `/api/(.*)` rule into the catch-all `/(.*)` headers block and removes the now-redundant `/api` rule, so HTML, static assets, and JSON all receive MIME-sniffing protection from a single source. `/api/image` still sets it in code. `SITE_ARCHITECTURE.md` header notes synced.
- `js/notion-api.js` raises the browser-side `REQUEST_TIMEOUT` from 8000ms to 15000ms so it stays above the server-side Notion request budget (`NOTION_REQUEST_TIMEOUT_MS`, default 12000ms); a slow-but-successful upstream response is no longer aborted client-side and surfaced as a spurious failure.
- `server/post-service.js` `queryDatabasePages` guards `data.results` with `Array.isArray` (matching `server/block-service.js`) so a malformed upstream query payload cannot throw mid-pagination.
- Static CSS/JS/SVG entry URLs use the `20260529-v82` cache key.
- `package.json` version, README badge, `FIX_TODO.md` heading, and `SITE_ARCHITECTURE.md` `> Version` synced to 8.2.0.

## 8.1.0 - 2026-05-28

Project-infrastructure release. Source-of-truth GitHub repo migrated from `aihkibq-ux/Share-everything` to `0000068/share-everything`. Runtime, API, and rendering code are byte-identical to v7.9.

- Repo migration. Previous account was suspended by GitHub; the move re-anchored the Vercel project's Git source via the dashboard's reconnect flow. `NOTION_TOKEN`, `NOTION_DATABASE_ID`, the custom domain (apex + `www` subdomain), and the `share-everything-sigma.vercel.app` alias persisted across the switch. Local `git remote` and `user.email` updated to the new account's GitHub noreply address. Vercel Node.js Version setting realigned 24.x → 22.x to remove the `package.json`/project-settings override warning.
- `.github/workflows/release-check.yml` now runs `npm ci` before the smoke gate, with `actions/setup-node@v4` caching `npm`. Previously the workflow had no install step; `import postcss from "postcss"` failed `ERR_MODULE_NOT_FOUND` on every runner, including v7.9's (a latent failure no one had noticed under the prior account).
- `.github/workflows/release-check.yml` runs `npm run check` instead of `npm run verify:release`. `scripts/visual-baselines/*.png` were captured on Windows; Linux runner font rasterisation produces a ~4.5% pixel diff that exceeds the 0.005 threshold regardless of content. `npm run verify:release` (smoke + visual:check) remains the local contract; `scripts/release-check.mjs` is unchanged. Tracked as `FIX_TODO.md` B-3.
- `scripts/visual-regression.mjs` `fs.rmSync` calls now pass `maxRetries: 10, retryDelay: 200` so transient ENOTEMPTY during Chrome user-data-dir teardown no longer fails cleanup. Discovered while testing CI fixes; affects every non-Windows host running visual:check.
- `package.json` `"engines": { "node": ">=22" }` stays per the contract enforced by `scripts/smoke-check.mjs`. Earlier exploration locked it to `"22.x"` to silence a Vercel build warning; the contract assertion required reverting.
- Pre-v8.0 deployments in Vercel still reference the suspended `aihkibq-ux/Share-everything` repo, so Instant Rollback / Redeploy on those entries fails. Tracked as `FIX_TODO.md` B-4. Day-to-day workflow unaffected.
- Static CSS/JS/SVG entry URLs use the `20260528-v81` cache key.
- `package.json` version, README badge, `FIX_TODO.md` heading, and `SITE_ARCHITECTURE.md` `> Version` synced to 8.1.0; smoke check version invariants now stable.

## 7.9.0 - 2026-05-21

- Restored blog card cover proxying through `/api/image?src=...` by switching `js/site-utils.js` to lazy `window.NotionContent` lookup; the previous IIFE-time capture only ever saw `NotionContentShared`, which has no URL helpers, so the proxy branch was unreachable in production.
- Fixed a bookmark hydration race: `js/bookmark.js` now collects hydrated entries into a `Map<id, entry>`, re-reads localStorage before save, and merges by id so a concurrent `toggle()` during the network await window is no longer overwritten by the pre-hydration snapshot.
- `js/bookmark.js` cross-tab `storage` event compares the new bookmark snapshot key against the previous one and skips the `bookmarks:updated` dispatch when the set hasn't changed.
- `js/notion-api.js` merged the parallel `postSummaryMemoryCache` + `postSummaryTimestampCache` maps into a single `Map<id, {summary, timestamp}>` and now `return await response.json()` so the timeout signal covers JSON parse.
- `api/post.js` `applyPatches` now throws on overlapping ranges instead of silently corrupting the SSR template; pure same-offset insertions still coexist.
- Centralized the OpenGraph share image path: `js/notion-content-shared.js` exports `DEFAULT_SHARE_IMAGE_PATH = "/og-image.jpg?v=4"` and `api/post.js`, `server/render-service.js`, `js/spa-router.js`, `js/seo-meta.js`, `js/post-page.js`, `js/notion-content.js`, `scripts/inject-site-meta.mjs`, and `scripts/smoke-check.mjs` all read from the constant.
- `js/spa-router.js` SPA navigation excludes the global stylesheet by exact `URL.pathname === "/css/style.css"` match instead of the fragile `[href*="style.css"]` substring filter.
- `scripts/local-server.mjs` adds `node_modules` to the static-serve denylist so the dev server no longer exposes dependency files.
- `css/style.css` split the touch-media `.hero-search input` + `.blog-search input` shared block to eliminate immediately-overridden declarations; `npm.cmd run mobile:fallbacks` regenerated the mirror inside `html.is-mobile-device-viewport`.
- `js/notion-content.js` `mapNotionPage` filters Notion multi_select tag names through `normalizePostTags` so nullish or empty entries are dropped before rendering.
- Static assets now use the v7.9 cache key.

## 7.8.0 - 2026-05-18

- Mobile overview card aspect rebalanced to mild landscape (`1 / 0.94`) so the cover image gets clear horizontal dominance without the card feeling tall.
- Card cover/body split shifted to `0.66fr / 0.34fr` (cover ~66%) so the cover image looks like a proper poster instead of a squashed strip.
- Card grid max-width shrunk `500px → 460px` and gap `10px → 11px` so the 2-column grid feels less overwhelming.
- Card body padding tightened (7×8 → 6×8, row-gap 4 → 2, column-gap 6 → 5, bookmark column 26px → 24px) so the category chip + title row reads as a single compact line.
- Dock kept exactly at v7.7 styling (user feedback: previous dock was good).
- Static assets now use the v7.8 cache key.

## 7.7.0 - 2026-05-18

- Mobile overview card aspect-ratio dialed back from v7.6's `1 / 1.12` (too tall) to `1 / 1.04` — only ~4% taller than wide, balanced without leaning aggressive portrait.
- Mobile overview bottom dock is now taller and rounder: container padding 4px → 6px, button min-height 34px → 42px, button padding 7×12 → 10×14, icon 14px → 15px, font-size 0.74rem → 0.78rem. Container picks up a soft outer drop shadow for visual lift.
- Narrow-mobile (≤540px) dock proportionally bumped too: button min-height 30px → 38px.
- Strictly mobile-scoped change: only `body[data-page="blog"]` rules and mobile `.blog-card` aspect-ratio modified; desktop CSS untouched.
- Static assets now use the v7.7 cache key for fresh deployed loads.

## 7.6.0 - 2026-05-18

- Refined v7.5 based on real-device feedback: mobile overview cards switched from near-square (`1 / 0.86`) to a proper portrait aspect (`1 / 1.12`) so the cover image gets vertical room while the body stays compact.
- Mobile overview bottom dock reintroduces a slim unified container (segmented-control feel) instead of three free-floating pills: subtle white gradient backplate (`rgba(255,255,255,0.05→0.02)`), thin cyan-tinted border (`rgba(137,224,255,0.14)`), 4px padding, pill border-radius.
- Individual nav buttons inside the dock are now transparent by default with a soft white-tint active state — the unified container provides visual cohesion while individual buttons stay quiet.
- Strictly mobile-scoped change: only `body[data-page="blog"]` rules and mobile `.blog-card` aspect-ratio were modified; desktop CSS is unchanged.
- Static assets now use the v7.6 cache key for fresh deployed loads.

## 7.5.0 - 2026-05-18

- Redesigned the mobile overview bottom dock to match the lightweight `返回列表` pill style: removed the heavy outer tray, gradient backplate, and stacked drop shadows; each nav button is now an independent soft-white pill with a thin cyan border and a single inset highlight.
- Slightly flattened the mobile overview card aspect ratio (`1 / 1` → `1 / 0.86`) so the 2-column card grid takes 14% less vertical space and feels more balanced against the page header.
- Strictly mobile-scoped change: only `body[data-page="blog"]` rules inside the mobile media query and the `.is-mobile-device-viewport` fallback were modified, plus mobile blog card aspect-ratio; desktop CSS is unchanged.
- Refreshed mobile and desktop visual baselines (desktop baseline drift is title-gradient animation timing noise — no desktop CSS changed).
- Static assets now use the v7.5 cache key for fresh deployed loads.

## 7.4.0 - 2026-05-16

- Retuned the mobile home center glow toward a softer cyan halo that wraps the title area instead of dominating it.
- Both the mobile starry SVG glow gradients and the CSS hero halo now use lower opacity teal-tinted stops, and the halo is lifted upward so the title sits at its visual center.
- Strictly mobile-scoped change: the only modified CSS rules are the two mobile `.hero-section::after` blocks; desktop hero rendering is unchanged.
- Refreshed only the mobile home visual baseline; the desktop baseline is intentionally preserved from v7.3.
- Static assets now use the v7.4 cache key for fresh deployed loads.

## 7.3.0 - 2026-05-16

- Reworked the mobile home starfield with denser fine stars and a stronger center glow.
- Tightened the mobile overview search, category filters, card details, and bottom dock for a lighter mobile UI.
- Updated mobile layout smoke contracts for the compact visual scale.
- Static assets now use the v7.3 cache key for fresh deployed loads.

## 7.2.0 - 2026-05-16

- Mobile fallback CSS generator now skips `@keyframes` step selectors so future keyframe blocks inside touch media queries do not produce invalid CSS.
- Image proxy now sniffs response body magic bytes for SVG/XML signatures and rejects with 415 even when the upstream `Content-Type` claims a raster image, adding defense in depth on top of the existing MIME allow-list.
- Renamed `BOOKMARK_METADATA_VERSION` to `BOOKMARK_METADATA_HYDRATION_GENERATION` with an explanatory comment — the value is a "force re-hydrate on read" trigger, not a schema version (no migration logic exists).
- Static assets now use the v7.2 cache key for fresh deployed loads.

## 7.1.0 - 2026-05-16

- SSR article rendering now parses `post.html` once per render path and accumulates DOM source-range patches through a shared template editor.
- Head metadata, skeleton visibility, article content, initial JSON, and JSON-LD insertion now apply in one patch pass on the success path.
- The existing helper tests still exercise string-input wrappers while smoke checks lock the parse-once success path.
- Static assets now use the v7.1 cache key for fresh deployed loads.

## 7.0.0 - 2026-05-16

- Added a PostCSS-based mobile fallback generator for `html.is-mobile-device-viewport` compatibility CSS.
- `npm.cmd run check` now verifies generated mobile fallback CSS before static metadata and smoke checks.
- Removed the stale hand-written fallback parity burden from the smoke suite and let generated CSS plus visual regression guard the mobile contract.
- Static assets now use the v7.0 cache key for fresh deployed loads.

## 6.10.0 - 2026-05-16

- 修复 SSR 路径上一处中文字符串编码损坏（fallback empty state link 默认值）。
- 恢复 SSR 响应 CSP header 的 per-request nonce，为未来 inline executable script 保留可选 opt-in 路径。
- 抽出 normalizeColorName helper，纠正 site-utils 与 block-service 几处注释的精度问题。
- 真正删除 bookmark CSS.escape fallback 的死代码（替代 v6.9 的扩写 fallback）。
- 清理 html-rewriter 9 个未使用的 export，统一到共享 escapeHtmlAttribute。
- 新增 SSR 成功路径 CSP nonce 自动化断言，弥补 v6.5 覆盖缺口。

## 6.9.0 - 2026-05-16

- JSON-LD and initial JSON data-block scripts no longer carry decorative CSP nonces.
- Runtime structured-data syncing now treats JSON-LD as inert data blocks instead of nonce-bearing executable scripts.
- Bookmark selector escaping now has a spec-compatible fallback for older browsers without `CSS.escape`.
- The local API dev server now forwards parsed request bodies to handlers.
- Static assets now use the v6.9 cache key for fresh deployed loads.

## 6.8.0 - 2026-05-16

- Shared CSS color sanitization now accepts conservative CSS Color Level 4 functions.
- `rgb(0 0 0 / 50%)`, `oklch(...)`, and safe `color-mix(...)` values now work across client and server rendering.
- Inline color values still reject style breakouts, `url(...)`, CSS variables, comments, and unbalanced functions.
- Static assets now use the v6.8 cache key for fresh deployed loads.

## 6.7.0 - 2026-05-16

- SSR article template mutation now uses parse5-backed DOM source ranges instead of regex template rewrites.
- Post content, fallback empty-state, head metadata, initial JSON, and structured data insertion share node-based replacement helpers.
- Smoke checks inject parse5 into the CommonJS VM harness so the SSR helpers are exercised without experimental Node flags.
- Static assets now use the v6.7 cache key for fresh deployed loads.

## 6.6.0 - 2026-05-16

- Static metadata injection now uses DOM-based parsing instead of regex rewrites.
- HTML output stays stable while metadata, icons, and preload hints remain synced.
- The metadata tool keeps manifest generation in the same release check path.
- Static assets now use the v6.6 cache key for fresh deployed loads.

## 6.5.0 - 2026-05-16

- SSR article pages now carry nonce-aware CSP only through response headers.
- Static CSP meta remains stable for fallback pages without nonce churn.
- Security policy comments now document why frame ancestors must stay in headers.
- Static assets now use the v6.5 cache key for fresh deployed loads.

## 6.4.0 - 2026-05-16

- Visual checks now compare screenshots against committed golden baselines.
- Reviewers can approve intentional visual changes with a dedicated command.
- Mobile halo coverage now lives in real screenshot diffing instead of CSS text checks.
- Static assets now use the v6.4 cache key for fresh deployed loads.

## 6.3.0 - 2026-05-16

- Metadata escaping now behaves consistently across server rendering and tooling.
- Notion content load-order errors now name the exact missing dependency.
- The shared release checks cover the new HTML escape helper modules.
- Static assets now use the v6.3 cache key for fresh deployed loads.

## 6.2.0 - 2026-05-16

- Server and browser category gradients now handle `calc()` plus signs consistently.
- Project docs now reflect the current check pipeline and smoke-test size.
- Release metadata checks now catch stale FIX_TODO and architecture versions.
- Static assets now use the v6.2 cache key for fresh deployed loads.

## 6.1.0 - 2026-05-15

- Refined the mobile home halo from the v6.0 vertical light column into the requested horizontal glow around the title/search area: CSS `.hero-section::after` now uses a 920px by 500px `ellipse at center` falloff, and the static SVG `centerGlow` uses a user-space horizontal transform instead of a viewport-stretched percentage radial.
- Softened the halo edge while preserving the reference-like blue spread: opacity stops now taper through `0.08` / `0.045` / `0.014` to `transparent 100%`, preventing both the previous vertical beam and a visible oval boundary.
- Updated `scripts/smoke-check/mobile-layout.mjs` so CI protects the horizontal-ellipse contract and fails if the mobile home glow regresses back into a cropped vertical circle.
- Bumped the static CSS/JS/SVG cache key to `20260515-halo-v61` so deployed mobile browsers fetch the corrected halo immediately.

## 6.0.0 - 2026-05-15

- Refined the mobile home scene to match the reference more closely: the CSS hero glow now uses an offscreen 1100px falloff at `57%` with lower opacity stops (`0.08` / `0.04` / `0.018`), and the SVG starfield center glow is dimmed and moved lower so the visible circular spotlight from v5.10 no longer appears.
- Added installable standalone web-app metadata (`manifest.webmanifest`, `display: standalone`, mobile/iOS app-capable meta tags, local MIME handling, and Vercel manifest revalidation) so installed mobile launches can present the intended no-address-bar composition. Normal Chrome browser chrome remains outside page control.
- Hardened release verification across the Node 22/24 GitHub Actions matrix by forcing visual regression CDP traffic through the repo's deterministic WebSocket client.
- Fixed review findings in runtime metadata/cache code: JSON-LD sync now uses the active page CSP nonce, post summary session-cache timestamps are validated before use, and site metadata injection uses literal-safe replacement callbacks.
- Bumped the static CSS/JS/SVG cache key to `20260515-v60` and synchronized `package.json`, README badge, `SITE_ARCHITECTURE.md`, `CHANGELOG.md`, and standalone manifest coverage with the `v6.0` release commit convention.

## 5.10.0 - 2026-05-15

- Dissolved the visible circular disc edge in the mobile home hero glow that v5.9 left behind: CSS `.hero-section::after` width/height 480px → 900px (wider than every supported phone viewport, so the disc boundary falls offscreen), gradient reorganized into 4 smooth stops `rgba(73, 145, 255, 0.2) → 0.11 → 0.05 → transparent 100%` (the prior `transparent 70%` hard cutoff is what created the visible disc).
- Applied the new spotlight identically in BOTH the `@media (max-width: 768px) and (hover: none) and (pointer: coarse)` block AND the `html.is-mobile-device-viewport` fallback block. Earlier fallback drift is now covered by a smoke-check parity contract.
- `scripts/smoke-check/mobile-layout.mjs` now requires byte-exact `background` equality between the two mobile hero blocks and rejects any `transparent` stop below 100%, with a failure message that explicitly names the regression pattern.
- Bumped the static CSS/JS/SVG cache key to `20260515-v510` so deployed clients fetch the wider glow without serving v5.9's narrow disc through the `stale-while-revalidate` window.
- Synchronized `package.json`, README badge, `SITE_ARCHITECTURE.md` (new §2 v5.10 Highlights + v5.9 demoted to §2.1), `CHANGELOG.md`, and the asset cache suffix with the `v5.10` release commit convention.

## 5.9.0 - 2026-05-15

- Completed the mobile home centered glow restoration: SVG `centerGlow` opacities `0.32/0.20` → `0.55/0.32` with the inner stop recolored toward `#3e7bcf`, radius 54% → 60%, focal point cy 59% → 56%; CSS `.hero-section::after` size 360px → 480px, opacities `0.10/0.045` → `0.24/0.11`, top 56% → 54%, now applied in both the `@media (max-width: 768px) and (hover: none) and (pointer: coarse)` block and the `html.is-mobile-device-viewport` fallback block.
- Bumped the static CSS/JS/SVG cache key to `20260515-v59` so deployed clients fetch the synchronized glow without serving stale mobile halo assets through the `stale-while-revalidate` window.
- Removed dead browser-API paths: `navigator.mozConnection` / `webkitConnection`, `nav.msMaxTouchPoints`, the `shouldDisableMobileParticles` wrapper, `particleProfile.disabled` (always equal to `isMobile`), `window.initBlogCardReveal` legacy alias, and the `ParticleCtor` synonym.
- Collapsed wrapper-only functions to `const` aliases: `js/site-utils.js` `resolveDisplayImageUrl` → `sanitizeImageUrl`, `js/notion-content-url.js` `resolveProxiedDisplayImageUrl` → `buildImageProxyUrl`.
- Rewrote `js/blog-page.js` `resolveSafeCoverImage` from a broken-indent triple ternary to a 2-tier explicit-if chain.
- Reorganized `js/ui-effects.js` to expose `window.UIEffects.initBlogCardReveal` in line with the other namespaced runtime modules.
- SSR template contract hardened: `post.html` carries a `data-empty-link` anchor on the empty-state link; `api/post.js` empty-state replacement is attribute-order tolerant; smoke check asserts the postContent placeholder, postEmpty container, and data-empty-link anchor must exist.
- Extended LaTeX coverage to `\mathbb`, `\mathcal`, `\mathfrak`, `\mathbf`, `\mathsf`, `\mathtt`, `\overline`, `\underline`, `\boxed`.
- Fixed service-layer consistency: `server/category-navigation.js` `normalizeCategoryGradient` now accepts `radial-gradient` (matching the client side) and rejects `;` / `url()`; `server/post-service.js` `queryPublicPosts` paginates before decorating; `buildPublicCategories` splits sort and presentation phases instead of building the presentation twice.
- Hardened cache eviction: `js/spa-router.js` `pageCache` adds `MAX_PAGE_CACHE_BYTES=2MB` total + `MAX_PER_ENTRY_CACHE_BYTES=1MB` per-entry size caps with `dropCacheEntry` / `evictOldestCacheEntry` accounting helpers.
- New `scripts/lib/dotenv.mjs` shared parser replaces the duplicated `.env` loaders in `scripts/local-server.mjs` and `scripts/notion-live-check.mjs`.
- `scripts/smoke-check/mobile-layout.mjs` enforces `.hero-section::after` parity (width/height/top/background) between the two mobile blocks and locks the v5.9 brightened opacity.
- Notion icon SVGs (calendar, clock) extracted as `CALENDAR_ICON_SVG` / `CLOCK_ICON_SVG` constants on the shared content module and re-used by both blog cards and article meta rendering.
- Documentation refreshed: `SITE_ARCHITECTURE.md` cache table splits `/api/posts-data` (s-maxage=60), `/api/post-data` (no-store), `/api/sitemap` (s-maxage=300), `/api/robots` (s-maxage=3600) into separate rows and explains the vercel.json header-stacking behavior; `FIX_TODO.md` rewritten to reflect "all 39+4 items landed" with 4 architectural backlog items carried forward.
- Synchronized `package.json`, README badge, `SITE_ARCHITECTURE.md`, `CHANGELOG.md`, and the asset cache suffix with the `v5.9` release commit convention.

## 5.7.0 - 2026-05-15

- Rebuilt the mobile home background as a static starfield SVG so it visually restores the richer particle-era look without running the mobile canvas animation.
- Switched the mobile home title to a static cyan-blue-purple gradient with only a one-time entrance animation, avoiding continuous repaint work.
- Compressed `favicon.png` from the 1024px source to the approved 256px browser icon, reducing the mobile critical-path asset from 1.42 MB to 29 KB.
- Added `/assets` cache headers and updated visual/smoke coverage to guard the static mobile starfield, compact favicon, and low-cost mobile title rendering.

## 5.6.0 - 2026-05-15

- Fixed the page-module lazy-loading race by loading the shared Notion rendering chain in dependency order before the blog and post page modules.
- Bumped the static CSS/JS cache key to `20260515-v56` so deployed clients fetch the repaired runtime instead of cached v5.5 assets.
- Synchronized package, README, changelog, and architecture release metadata with the v5.6 release.
- Hardened the smoke check so release version, README badge, architecture version, and asset-version suffix are derived from `package.json` and `js/app.js`.
- Avoided starting page runtime initialization after an initial page module load failure, preserving a clear failure state instead of booting a partially registered page.

## 5.5.0 - 2026-05-14

- Replaced the long HTML script chain with page-specific dynamic imports exposed through `window.PageLoaders`.
- Moved SPA route transitions to load page modules through the shared app entry instead of scanning fetched HTML for script tags.
- Added smoke coverage for the page-loader contract and the single static runtime script per HTML entrypoint.

## 4.7.0 - 2026-05-14

- Hardened the SSR post template pipeline by clearing the cached `templatePromise` on failure and replacing head metadata through explicit `SSR_HEAD_META_*` anchors, with the legacy per-tag regex retained as a fallback.
- Fixed the SPA route HTML cache so successful reads no longer reset `cachedAt`, restoring the intended 5-minute TTL while preserving LRU ordering.
- Allowed `HEAD` requests through `rejectUnsupportedReadMethod` and advertised it in the `Allow` header to align with RFC 9110.
- Replaced `no-store` on `sitemap.xml`, `robots.txt`, and the public posts list with tuned `s-maxage` + `stale-while-revalidate` directives so the edge can absorb crawler traffic without serving stale dynamic pages.
- Replaced the in-place `Symbol`-based search-text cache on post objects with an internal `WeakMap`, removing the input-mutation side effect.
- Consolidated three redundant fix-tracking docs into `FIX_TODO.md` (single source of truth) covering the 7-task plan from the latest cross-review.

## 4.6.0 - 2026-05-14

- Completed the Batch 1-8 repair set and consolidated the remaining fix status into `FIX_TODO.md`.
- Removed client-side `_searchText` generation from public fallback and bookmark paths while keeping server-only search text internal.
- Added server cache/resource safeguards, including bounded block rendering, throttled storage cleanup, serverless-safe cache sweeping, and single-flight failure cooldowns.
- Strengthened release verification with parallel smoke/strict visual checks and Node 18/20/22 GitHub Actions coverage.

## 4.5.0 - 2026-05-13

- Split the Notion server layer into focused client, schema, policy, post, block, cache, and render modules.
- Added a single ES module frontend entry (`js/app.js`) so page templates no longer depend on long HTML script order.
- Added baseline open-source maintenance docs and GitHub issue templates.
- Corrected the browser favicon path to use the approved PNG artwork directly.
- Kept the project positioning explicit: this is a lightweight Notion + Vercel personal blog template in beta.
