# v8.15.0 全量深度审查修复与全链路加固

Updated: 2026-11-29
Target: v8.15.0

- **服务端流安全、SSRF、签名域隔离与缓存加固**：
  - `server/image-proxy.js` 与 `api/image.js` 在上游响应到达瞬间挂载早期 `error`/`aborted`/`close` 状态观测器并透传请求取消信号至流式管道，消除未捕获 `EventEmitter` 异常与断连挂起；封禁非标准 HTTPS 端口、IPv6 本地 NAT64（`64:ff9b:1::/48`）、IPv4 兼容地址（`::/96`）与 6to4（`2002::/16`）并对非 IP 输入 fail-closed；`readNonNegativeEnvInteger` 拒绝空串回退默认值。
  - `server/image-source-policy.js` 引入 `cover` / `block` 签名端点域隔离（向后兼容 `image`），`api/cover.js` 拒绝正文 `block` 签名重放至 Sharp 端点、下调输入像素上限至 `24,000,000` 并校验格式表自有属性。
  - `api/post.js` 移除公开 CDN 缓存 SSR 响应中的每请求 nonce 并剥离模板 `<meta http-equiv="Content-Security-Policy">` 使 HTTP CSP 响应头成为唯一权威策略，将请求生命周期提前至模板读取前；为 `api/post.js` 与 `api/post-data.js` 增加单实例客户端限流（默认 120 req/min）；`api/robots.js` 与 `api/sitemap.js` 拒绝冗余查询参数防 CDN 缓存碎片化。
  - `server/post-service.js` 在全量摘要缓存命中时直接内存过滤并禁止未知分类污染缓存；`server/cache-store.js` 阻止 `createSingleFlight().get()` 返回已中止任务并优先淘汰无错误冷却槽位；`server/block-service.js` 跳过 `child_page`/`child_database` 递归；`server/request-guard.js` 非 Vercel 环境优先取 `req.socket.remoteAddress`；`server/request-lifecycle.js` 识别预中止请求；`server/public-content.js` 保护错误响应头；`server/notion-config.js` 拒绝空白与布尔值 coercion。
- **前端路由、安全白名单、交互状态与 LaTeX/MathML 修复**：
  - `js/notion-content-url.js`、`js/site-utils.js`、`js/blog-bootstrap.js` 与 `js/spa-router.js` 全面拦截同源 `blob:` URL 绕过；收紧 YouTube/Bilibili 嵌入白名单并支持 `player.vimeo.com/video/:id`；`sanitizeCoverBackground` 支持 CSS Color 4 `/` 语法；`normalizePageNumber` 统一对齐 `10,000` 上限。
  - `js/spa-router.js` 接受渲染态 SSR 404 文章文档、修复同页带 hash 的 `hardNavigateOnce`、hash-only `popstate` 中止在途导航、退出过渡与拉取并行并遵守 `prefers-reduced-motion`、`<=768px` 跳过 `#spa-content` transform。
  - `js/blog-page.js` 保留搜索输入框内容与 IME 体验并在路由/筛选切换时清理定时器；`js/bookmark.js` 对 404/400 书签停止无限轮询、支持 `localStorage.clear()` 跨标签同步并复用真实摘要时间戳；`js/notion-api.js` 导出 `getPostSummarySnapshot`、跳过失败 bootstrap 且详情写入不覆盖分类色卡；`js/common.js`、`js/ui-effects.js`、`js/runtime-core.js` 与 `js/post-page.js` 清理粒子/焦点/进度条/波纹边界问题；`js/notion-content.js` 全面加固 LaTeX 解析器。
- **排版、悬浮收藏定位、无障碍与预算回收**：
  - `post.html` 将 `#fabBookmark` 与 `#postStatus` 移出动画 transform 容器 `#pageWrapper`，恢复文章页悬浮收藏按钮视口固定；`css/style.css` 将 `@keyframes pageFadeIn` 终态改为 `transform: none` 并共享 `@keyframes fabBounce`。
  - `css/post-page.css` 移除 `.post-math-inline`/`.post-math-display` 对 `<math>` 元素的 `display` 覆盖（仅保留在 `.post-math-fallback` 上），确保 Chrome、Safari 与 Firefox 均采用原生 MathML 布局；`js/common.js` 避免 `data-page` 变更重置自适应粒子档位并同步检查 `drawPool` 长度；`api/post.js` 404 SSR 回退页标记 `data-ssr-empty="not-found"` 并隐藏 `#postBack`，`js/post-page.js` 命中后直接展示空态不再重复请求 `/api/post-data`。
  - 修复 `.page-title`/`.post-title` 下伸字母裁切与选中态可读性，移动端 `.hero-title` 升级为流式 `clamp(1.95rem, 9.2vw, 2.44rem)`，移动端搜索框升级为 `1rem` 防 iOS 缩放，补全键盘 `:focus-visible` 与装饰性 SVG `aria-hidden="true"`；扁平化 `js/bookmark.js`/`js/notion-api.js`/`js/spa-router.js` 冗余双重 IIFE，为 `blog.html` 回收 3.69 KiB 关键资源预算余量。
- **工具链、本地开发服务器、CI 与文档对齐**：
  - `scripts/local-server.mjs` 升级为对齐 `dist/` 的大小写不敏感静态白名单（私有路径 403、未知子路径与目录 404、NUL/协议相对路径 400、非 GET/HEAD 405）；修复 `scripts/build-static.mjs`、`scripts/lib/asset-fingerprint.mjs`、`scripts/inject-site-meta.mjs`、`scripts/lib/dotenv.mjs`、`scripts/lib/pixel-diff.mjs`、`scripts/visual-regression.mjs`（RFC 6455 分片帧与断连清理）、`scripts/release-check.mjs`（Windows `taskkill` 与 POSIX 进程组清理）、`.gitattributes`、`eslint.config.mjs`、`.github/workflows/release-check.yml`、`README.md` 与 `SITE_ARCHITECTURE.md`。

## 验证

- `npm audit` / `npm run audit:dependencies` 报告 0 个高危/已知漏洞。
- Node 24.14.0 的 `npm run verify:release` 并行全量通过：ESLint（0 warnings）、46 模块架构边界检查、256 KiB 关键资源性能契约（`blog.html` 252.31 KiB / 258,367 B，余量 3,777 B）、完整 smoke/安全/LaTeX/并发取消/本地服务器集成回归（新增 40+ 项回归用例，并通过提交前两路独立对抗复检收口全部 9 项边界细节）、白名单静态构建与 7 场景严格视觉回归（`VISUAL_STRICT=1`，已人工复核并批准 5 个预期样式修复基线：`mobile-home`、`desktop-blog-content`、`mobile-blog`、`desktop-post-content`、`mobile-post-content`）。
- 当前资源版本：`20261129-v815-74f4c9d8ff63`。
