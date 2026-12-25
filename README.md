<p align="center">
  <img src="favicon.png" width="80" alt="Share Everything" />
</p>

<h1 align="center">Share Everything</h1>

<p align="center">
  <b>探索 · 记录 · 分享</b>
  <br />
  一个基于 Notion + Vercel 的零框架个人博客模板（beta）
</p>

<p align="center">
  <a href="https://www.0000068.xyz">🌐 在线演示</a> ·
  <a href="#效果预览">🖼️ 效果预览</a> ·
  <a href="#快速开始">🚀 3 分钟部署</a> ·
  <a href="#进阶自定义">🎨 进阶自定义</a> ·
  <a href="#本地开发与二次开发">🛠️ 本地开发</a> ·
  <a href="#架构与安全">📐 架构与安全</a>
</p>

<p align="center">
  <a href="package.json">查看当前版本</a>
  <img src="https://img.shields.io/badge/node-22.13--22.x%20%7C%2024.x-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node" />
  <img src="https://img.shields.io/badge/deploy-Vercel-000?style=flat-square&logo=vercel&logoColor=white" alt="Vercel" />
  <img src="https://img.shields.io/badge/CMS-Notion-000?style=flat-square&logo=notion&logoColor=white" alt="Notion" />
  <img src="https://img.shields.io/badge/framework-none-d500f9?style=flat-square" alt="No Framework" />
  <img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  <a href="https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2F0000068%2Fshare-everything&env=NOTION_TOKEN,NOTION_DATABASE_ID&envDescription=Notion%20Integration%20Token%20%E4%B8%8E%E5%85%AC%E5%BC%80%E5%8D%9A%E5%AE%A2%E6%95%B0%E6%8D%AE%E5%BA%93%20ID&envLink=https%3A%2F%2Fgithub.com%2F0000068%2Fshare-everything%23%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B&project-name=share-everything-blog&repository-name=share-everything-blog">
    <img src="https://vercel.com/button" alt="Deploy with Vercel" />
  </a>
</p>

---

## 效果预览

默认深色星空。点击页面上方的太阳或月亮图标，可以切换到浅色或深色模式。偏好保存在当前浏览器，并在同一站点的标签页之间同步。

| 首页与星空粒子 | 文章总览与分类筛选 | 文章阅读与富文本排版 |
| :---: | :---: | :---: |
| ![首页预览](scripts/visual-baselines/desktop-home.png) | ![总览预览](scripts/visual-baselines/desktop-blog-content.png) | ![文章页预览](scripts/visual-baselines/desktop-post-content.png) |

---

## 为什么做这个？

大多数博客系统要么依赖厚重的前端框架，要么需要自己维护 Markdown 仓库或数据库。**Share Everything** 只保留最直接的写作体验：

- ✏️ **Notion 即后台**：在 Notion 数据库里写完文章，立刻在博客上线，支持段落、标题、列表、代码块、引用、Callout、Toggle、Todo、表格、图片、书签、原生 MathML 公式以及 YouTube / Bilibili / Vimeo / CodePen / Figma / Loom 嵌入
- ⚡ **零前端框架**：没有 React / Vue / Next.js，纯 HTML + CSS + JS + 本地系统字体栈，首页与列表页为静态外壳，`/posts/:id` 文章页由服务端 SSR 渲染并配合轻量 SPA 预取
- 🖼️ **开箱即用的图片优化**：卡片封面走 `/api/cover` 自动生成 `320 / 640 / 960` 多档 WebP 缩略图，文章外链图片走 `/api/image` 签名代理与边缘缓存
- 📱 **移动端优先阅读**：宽屏自动调节粒子密度，`<=768px`、省流量或系统开启「减少动态效果」时自动关闭粒子动画
- 🔒 **公开部署安全基线**：内置 CSP、SSRF 多层防线、XSS 白名单过滤与 HMAC 图片源签名

> **项目定位**：面向个人博主的 **early open-source / beta** 模板，只需配置 Notion 数据库和两个 Vercel 环境变量即可上线。

---

## 快速开始

> **3 分钟部署自己的博客，无需在本地安装 Node.js**，按下面 3 步即可直接上线。

### 第 1 步：准备 Notion 文章数据库（1 分钟）

- **方式 A（推荐，10 秒导入模板）**：下载仓库内置模板 [docs/notion-blog-template.csv](docs/notion-blog-template.csv) → 在 Notion 左侧边栏点击 **Import → CSV** 导入即可直接生成完整数据库与 2 篇示例文章；导入后只需确认 `Category` 列类型为 **Select**、`Tags` 为 **Multi-select**、`Date` 为 **Date**。
- **方式 B（手动新建）**：在 Notion 中新建一个**专门存放公开博客文章**的数据库（Table / Database）。最小可用结构只需要保留默认的 **`Name`（Title）** 列就能直接运行；推荐按需补充下面这些列（内容列支持中英文别名）：

| 用途 | 自动识别的列名（任选其一） | 属性类型 | 是否必须 | 说明 |
| --- | --- | --- | :---: | --- |
| 标题 | `Name` / `Title` / `标题` | Title | **必须** | 文章标题 |
| 分类 | `Category` / `分类` | Select | 可选 | 卡片标签与顶部筛选栏（自动从选项生成，设成 `精选` 可进入精选分类） |
| 标签 | `Tags` / `Tag` / `标签` | Multi-select | 可选 | 文章标签，可按标题、摘要和标签搜索 |
| 摘要 | `Excerpt` / `Summary` / `Description` / `摘要` | Rich text | 可选 | 摘要、SEO 描述与搜索 |
| 日期 | `Date` / `Published At` / `Publish Date` / `发布日期` / `发布时间` | Date | 可选 | 发布日期与列表排序 |
| 阅读时间 | `ReadTime` / `Read Time` / `Reading Time` / `阅读时间` / `阅读时长` | Rich text | 可选 | 例如 `5min` / `10 分钟` |
| 发布来源 | `SourceId` / `Source ID` | Rich text | 可选 | 本地发布器用它核对远端文章，普通手写文章可留空；它不是唯一性约束 |
| 封面 | 页面顶部 **Add cover** | Page cover | 可选 | 直接用 Notion 页面自带封面，无需建列 |

> **⚠️ 公开策略提醒**：该数据库中的**所有页面都会直接对外公开**，站点不会读取 `Status` / `Published` 字段做过滤。草稿请单独放在另一个 Notion 数据库中，定稿后再移入本数据库。

### 第 2 步：获取 `NOTION_TOKEN` 与 `NOTION_DATABASE_ID`（1 分钟）

1. **创建 Integration 拿到 `NOTION_TOKEN`**：
   - 打开 [Notion Integrations](https://www.notion.so/profile/integrations) → 点击 **New integration** → 类型选 **Internal** → 权限勾选 **`Read content`** → 保存并复制以 `ntn_` 或 `secret_` 开头的密钥作为 **`NOTION_TOKEN`**。
2. **绑定数据库（最容易漏的一步！）**：
   - 回到你的博客数据库页面 → 点击右上角 **`···`** → **`Connections`（连接）** → 搜索并勾选刚才创建的 Integration。
   - *如果不做这一步，部署后接口会因无权访问数据库而返回错误（公网接口统一隐藏内部细节并返回 `500`；在本地开发时临时开启 `EXPOSE_PUBLIC_ERROR_DETAILS=true` 可查看上游原始错误摘要）。*
3. **提取 `NOTION_DATABASE_ID`**：
   - 在数据库页面点击右上角 **`Share` → `Copy link`**（或直接看浏览器地址栏），链接格式如下：
     ```text
     https://www.notion.so/你的工作区/a1b2c3d4e5f67890a1b2c3d4e5f67890?v=xxxxxxxx
                                      └────────── 这 32 位就是 DATABASE_ID ──────────┘
     ```
   - 将完整的 Notion **Copy link** 粘贴到 `NOTION_DATABASE_ID` 即可，也可填写 32 位十六进制数据库 ID 或带连字符的 UUID。读端、发布命令与诊断会忽略 `?v=` 视图参数。

### 第 3 步：一键部署到 Vercel（1 分钟）

点击页面顶部的 **Deploy with Vercel** 按钮（或手动 Fork 本仓库后在 [Vercel](https://vercel.com) 导入），在环境变量页面填入刚刚拿到的 **2 个必填项**：

| 环境变量 | 说明 |
| --- | --- |
| `NOTION_TOKEN` | 第 2 步复制的 Integration Token |
| `NOTION_DATABASE_ID` | 数据库的完整 Notion 链接或数据库 ID |

点击 **Deploy** 即可部署。正文和封面代理使用本站相对地址。公开发布前请用下一步设置自己的主域，使 canonical、分享卡片和 sitemap 指向你的站点。

> **改回自己的品牌与域名（3 种方式任选其一）**：
> - **方式 A（零本地环境，推荐）**：在 Fork 的 **Actions → Rebrand Site → Run workflow** 填写名称与域名。工作流验证并推送独立分支，随后创建 PR。若仓库关闭了 Actions 建 PR 权限，可用日志中的链接手动建 PR。检查通过后合并并部署。
> - **方式 B（仅改线上域名）**：在 Vercel 环境变量中增加 `SITE_URL=https://your-domain.example`，重新部署后首页、列表、文章 SSR、分享卡片、`robots.txt` 与 `sitemap.xml` 都使用该域名；
> - **方式 C（本地命令行）**：运行 `npm run site:rebrand -- --name "My Blog" --url "https://your-domain.example"`（或手动修改 [site.config.json](site.config.json) 后执行 `npm run assets:sync`），提交推送即可同步更新所有静态页（`index.html` / `blog.html`）、`manifest.webmanifest`、文章 SSR 与 sitemap。

---

## 进阶自定义

以下配置全部可选；不改也能直接使用。

### 1. 分类导航与配色

`site.config.json` 的 `subtitle` 用于首页分享描述，`shortName` 用于 PWA 短名称。`titles.home`、`titles.blog`、`titles.post`、`titles.article` 支持 `{siteName}` 与 `{title}`。`theme_color` 和 `background_color` 接受六位十六进制颜色。`pageSize`（1–100，默认 9）同时作用于列表和本地收藏。通过改名命令更换站名时会重新生成短名称，也可在配置中指定 `shortName` 后运行 `npm run assets:sync`。

首屏预算把 HTML 与其本地关键样式、脚本分别按 Gzip level 6 压缩。首页、列表、文章的上限依次为 44、82、94 KiB，最多 14、21、23 次请求（含 HTML）。Smoke 同时报告未压缩 JavaScript 字节数。

订阅地址为 `/rss.xml`。阅读器可以从首页、列表和文章页面自动发现订阅。订阅提供最近 30 篇公开文章的标题、摘要与永久链接。

顶部筛选栏会自动读取 Notion 数据库的 `Category`（Select）选项，无需改代码：`全部` 与 `精选` 固定存在，其余分类自动同步。真实分类可以命名为「全部」或「收藏」，筛选器会为同名分类生成 `view=category` 链接。既有分类地址和 `#bookmarks` 收藏地址继续可用。如果想微调分类排序、显示名、Emoji 或卡片渐变配色，编辑 [site.config.json](site.config.json) 中的 `categoryNavigation` 即可：

<details>
<summary>展开查看 <code>site.config.json</code> 分类定制示例</summary>

```json
{
  "siteUrl": "https://your-domain.example",
  "siteName": "My Blog",
  "categoryNavigation": {
    "featured": {
      "name": "精选",
      "emoji": "🌟",
      "label": "精选"
    },
    "order": ["精选", "AI", "读书"],
    "displayNames": {
      "AI": "AI Lab"
    },
    "emojis": {
      "AI": "🤖",
      "读书": "📚"
    },
    "colors": {
      "AI": {
        "bg": "rgba(41, 121, 255, 0.1)",
        "text": "#2979ff",
        "border": "rgba(41, 121, 255, 0.2)",
        "gradient": "linear-gradient(135deg, #0d1b4b, #1a3a6b)"
      }
    }
  }
}
```

</details>

### 2. 自定义 Notion 列名与高级环境变量

如果不想按默认列名建表，或者想微调缓存 TTL、超时预算、图片代理限流与独立 HMAC 签名密钥，可在 Vercel 或本地 `.env` 中覆盖。**以下 20+ 项均有开箱即用的安全默认值，新手无需改动：**

<details>
<summary>展开查看全部可选环境变量与图片代理签名轮换说明</summary>

#### 全部环境变量参考

| 变量名 | 必填 | 默认值 | 说明 |
| --- | :---: | --- | --- |
| `NOTION_TOKEN` | ✅ | — | Notion Integration Token |
| `NOTION_DATABASE_ID` | ✅ | — | Notion 公开博客数据库 ID |
| `SITE_URL` | ❌ | `site.config.json` | 站点根 URL；环境变量优先 |
| `IMAGE_PROXY_SIGNING_SECRET` | 推荐 | 由 `NOTION_TOKEN` 派生 | 图片代理 HMAC 独立密钥（至少 32 UTF-8 字节；轮换 Notion Token 时不使旧书签封面失效） |
| `IMAGE_PROXY_SIGNING_SECRET_PREVIOUS` | ❌ | — | 密钥轮换过渡期保留的上一把密钥（至少 32 字节；旧缓存失效后删除） |
| `NOTION_TITLE_PROPERTY_NAMES` | ❌ | `Name,Title,标题` | 自定义标题列候选名（英文逗号分隔） |
| `NOTION_CATEGORY_PROPERTY_NAMES` | ❌ | `Category,分类` | 自定义分类列候选名 |
| `NOTION_TAGS_PROPERTY_NAMES` | ❌ | `Tags,Tag,标签` | 自定义标签列候选名 |
| `NOTION_EXCERPT_PROPERTY_NAMES` | ❌ | `Excerpt,Summary,Description,摘要` | 自定义摘要列候选名 |
| `NOTION_DATE_PROPERTY_NAMES` | ❌ | `Date,Published At,Publish Date,发布日期,发布时间` | 自定义日期列候选名 |
| `NOTION_READ_TIME_PROPERTY_NAMES` | ❌ | `ReadTime,Read Time,Reading Time,阅读时间,阅读时长` | 自定义阅读时长列候选名 |
| `DATABASE_METADATA_TTL_MS` | ❌ | `300000` | 数据库元数据缓存时间 (ms) |
| `PUBLIC_PAGE_SUMMARY_CACHE_TTL_MS` | ❌ | `120000` | 文章列表摘要缓存时间 (ms) |
| `PUBLIC_POST_CACHE_TTL_MS` | ❌ | `60000` | 单篇文章详情缓存时间 (ms) |
| `NOTION_SINGLE_FLIGHT_ERROR_COOLDOWN_MS` | ❌ | `2000` | 并发请求合并后的失败冷却时间 (ms) |
| `NOTION_REQUEST_TIMEOUT_MS` | ❌ | `12000` | 单次 Notion API 请求超时 (ms) |
| `NOTION_OPERATION_TIMEOUT_MS` | ❌ | `30000` | 跨分页/递归总超时预算（上限 `30000`，低于浏览器 `35000ms` 预算） |
| `NOTION_BLOCK_CHILD_CONCURRENCY` | ❌ | `4` | 块子元素并发拉取数 |
| `NOTION_BLOCK_TOTAL_LIMIT` | ❌ | `2000` | 单篇文章最大递归块数 |
| `IMAGE_PROXY_TIMEOUT_MS` | ❌ | `10000` | 图片代理完整上游超时，含 DNS (ms) |
| `IMAGE_PROXY_MAX_BYTES` | ❌ | `8388608` | 图片代理单图体积上限（8 MiB） |
| `IMAGE_PROXY_MAX_REDIRECTS` | ❌ | `4` | 图片代理最大重定向跳数 |
| `IMAGE_PROXY_RATE_LIMIT_PER_MINUTE` | ❌ | `180` | 单实例单客户端每分钟未缓存原图代理限流 |
| `IMAGE_PROXY_RATE_LIMIT_MAX_CLIENTS` | ❌ | `2048` | 限流表最大客户端追踪数 |
| `IMAGE_PROXY_MAX_CONCURRENT_REQUESTS` | ❌ | `8` | 单实例原图代理最大并发 |
| `COVER_IMAGE_RATE_LIMIT_PER_MINUTE` | ❌ | `90` | 单实例单客户端每分钟未缓存封面转码限流 |
| `COVER_IMAGE_MAX_CONCURRENT_REQUESTS` | ❌ | `3` | 单实例 Sharp 封面转码最大并发 |
| `COVER_IMAGE_MAX_QUEUED_REQUESTS` | ❌ | `16` | 单实例封面可取消等待队列上限，`0` 禁止排队 |
| `POSTS_DATA_RATE_LIMIT_PER_MINUTE` | ❌ | `120` | 单实例单客户端每分钟列表 JSON API 限流 |
| `POST_HTML_RATE_LIMIT_PER_MINUTE` | ❌ | `120` | 单实例单客户端每分钟文章 SSR HTML 请求限流 |
| `POST_DATA_RATE_LIMIT_PER_MINUTE` | ❌ | `120` | 单实例单客户端每分钟文章详情 JSON API 限流 |
| `EXPOSE_PUBLIC_ERROR_DETAILS` | ❌ | `false` | 非生产且未部署至 Vercel 时可开启；公开响应会包含上游错误原文，调试结束后关闭 |

#### `.env` 常用调优片段示例

```env
# 必填
NOTION_TOKEN=ntn_xxxxxxxxxxxxxxxxxxxx
NOTION_DATABASE_ID=你的32位数据库ID

# 可选（示例为默认值）
SITE_URL=https://your-domain.example
IMAGE_PROXY_TIMEOUT_MS=10000
IMAGE_PROXY_MAX_BYTES=8388608
IMAGE_PROXY_MAX_REDIRECTS=4
```

#### 图片代理密钥轮换机制

远程图片代理仅接受服务端为公开 Notion 内容签发的 HMAC URL（未签名旧书签安全回退为浏览器直连 HTTPS，绝不开放匿名代理）。生产环境推荐设置独立随机的 `IMAGE_PROXY_SIGNING_SECRET`（至少 32 UTF-8 字节；显式配置过短会 fail-closed）。轮换时先将旧密钥移入 `IMAGE_PROXY_SIGNING_SECRET_PREVIOUS`，写入新密钥，待 30 分钟本地书签封面缓存窗口与 CDN 缓存自然过期后再移除旧密钥即可。

</details>

---

## 本地开发与二次开发

> 仅在你需要**修改样式/代码、定制品牌并同步静态指纹，或参与贡献**时需要以下本地步骤。

### 1. 环境准备与安装

- [Node.js](https://nodejs.org/) 22.13.0–22.x，或 24.x（仓库通过 `packageManager` 锁定 `npm@11.9.0`，如本地版本不一致可先执行 `npm install --global npm@11.9.0`）

```bash
git clone https://github.com/0000068/share-everything.git
cd share-everything
```

安装锁定依赖（macOS / Linux）：

```bash
npm ci
cp .env.example .env
```

Windows PowerShell：

```powershell
npm.cmd ci
Copy-Item .env.example .env
```

开发服务器与 Notion 自检都按 shell 环境、`.env.local`、`.env` 的优先级读取配置。将 `NOTION_TOKEN` 和 `NOTION_DATABASE_ID` 放入其中一个本地文件后，可先自检再启动服务。

```bash
npm run notion:live-check   # 检查 Notion 连通性、列名/类型匹配并输出精准排障建议
npm run dev                 # Windows PowerShell 使用: npm.cmd run dev
```

浏览器访问 `http://127.0.0.1:4173`（按 `Ctrl+C` 停止服务）。如需本地一键替换品牌名与域名，也可运行：

```bash
npm run site:rebrand -- --name "My Blog" --url "https://your-domain.example"
```

> **可选的本地发布工具**使用 `sharp` 生成 WebP，并将最终图片哈希、目标数据库和请求摘要写入预览清单。`--upload-only` 和 `--publish` 各自需要对应的确认摘要。默认每篇稿件一次建页，详细用法见 [发布规程](.agents/skills/blog-publisher/SKILL.md) 与 [.env.example](.env.example)。

### 2. 资源同步与质量门禁

修改前端 JS、CSS、`assets/`、`favicon.png`、`og-image.jpg`、`site.config.json` 或 manifest 后，发布前请先同步生成文件与确定性 12 位资源指纹（顺序固定为 `mobile:fallbacks → meta:inject → assets:stamp`），再运行只读校验：

```powershell
npm.cmd run assets:sync
npm.cmd run check
```

- `npm test` 与 `npm.cmd run check` 等价，依次执行 ESLint（0 warnings）、50 模块架构边界/循环依赖检查、生成 CSS 与静态元数据一致性检查、关键资源性能预算契约以及完整无浏览器 smoke suite。
- 单独复核真实浏览器视觉回归：

```powershell
npm.cmd run visual:check
```

- 正式发布前运行完整严格门禁：

```powershell
npm.cmd run verify:release
```

该命令会并行运行完整快速门禁和 `VISUAL_STRICT=1` 像素级视觉回归（含 `build` 白名单静态输出与高危依赖审计；严格模式下缺失任一场景 baseline 即失败）。GitHub Actions 在 Node 22.13.0 边界与 Node 24 上运行快速门禁和高危依赖公告审计，并在 Linux Chrome 中执行 `VISUAL_STRICT=1 + VISUAL_SKIP_DIFF=1` 的跨平台结构契约检查。

> 静态产物由 `vercel.json` 通过 `npm run build` 按白名单输出至 `dist/`（仅含公开 HTML / manifest / 图标 / JS / CSS / assets，不发布 `server/`、`scripts/` 与私有 `post.html` 模板；`api/post.js` 显式携带 `post.html` 用于 SSR）。回滚请优先恢复已验证的 Vercel deployment 或使用回退提交，避免强制覆盖 `main`。更多开发规范见 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 架构与安全

```text
Notion Database
  → Notion API (v2022-06-28)
    → Vercel Serverless Functions (hkg1)
      → /api/posts-data   文章列表 JSON
      → /api/post-data    单篇文章 JSON
      → /api/post         canonical 文章 SSR HTML
      → /api/cover        封面多档 WebP 缩略图（Sharp + 有界并发队列）
      → /api/image        HMAC 签名安全图片代理（SSRF 多层防护）
      → /api/robots       动态 robots.txt
      → /api/sitemap      动态 sitemap.xml
      → /api/rss          公开文章订阅 /rss.xml
        → Browser
          → 静态 HTML 外壳 + 轻量 SPA 路由 + localStorage 本地书签
```

| 层级 | 技术选型 | 职责 |
| --- | --- | --- |
| 前端 | 原生 HTML5 + CSS3 + Vanilla JS（零框架） | 静态入口、SPA 预取导航、本地书签、MathML 公式渲染 |
| 服务端 | Vercel Serverless Functions + Sharp | 公开数据 API、文章 SSR、封面转码、签名图片代理、SEO 端点 |
| CMS | Notion API v2022-06-28 | 唯一内容与分类元数据来源 |
| 测试 | ESLint + 架构门禁 + Smoke / 并发回归 + 真实浏览器回归 | 边界隔离、首屏 Gzip 字节与请求数、视觉与无障碍回归 |

<details>
<summary>展开查看完整目录结构</summary>

```text
.
├── index.html                   首页 / 搜索入口
├── blog.html                    博客列表 / 书签列表
├── post.html                    文章模板（仅 SSR 注入，不作为静态文件发布）
├── site.config.json             站点名称、URL fallback 与分类展示配置
├── api/                         Vercel Serverless 入口（posts-data / post-data / post / notion 兼容代理 / cover / image / robots / sitemap / rss）
├── server/                      服务端核心模块（Notion 客户端、Schema、缓存合并、SSR、共享 XML 转义与缓存策略、CSP、SSRF 与 HMAC 签名代理）
├── js/
│   ├── boot-guard.js            独立启动守卫与故障恢复
│   ├── app.js                   ES Module 入口与按需加载调度
│   ├── runtime-core.js          页面生命周期、进度条与无障碍焦点管理
│   ├── spa-router.js            轻量 SPA 路由、预取与过渡
│   ├── index-page.js            首页搜索跳转、热区预取与提示气泡
│   ├── blog-bootstrap.js        列表关键请求与首屏封面预热
│   ├── blog-page.js             列表页、分类筛选与搜索逻辑
│   ├── post-page.js             文章页逻辑与锚点定位
│   ├── bookmark.js              localStorage 本地收藏管理
│   ├── notion-api.js            客户端数据请求与内存缓存
│   ├── notion-content-shared.js 分类常量与共享令牌
│   ├── notion-content-utils.js  Schema、转义与 CSS 白名单工具
│   ├── notion-content-url.js    URL 安全校验、代理与分享图策略
│   ├── notion-article-renderer.js 文章头部与外壳渲染
│   ├── notion-content.js        同构块与 MathML 公式渲染器
│   ├── site-utils.js            客户端路由、Hash 与设备判断工具
│   ├── seo-meta.js              SPA 动态 SEO 元信息
│   ├── common.js                自适应 Canvas 2D 粒子背景
│   └── ui-effects.js            光标光效
├── css/                         全局样式（style.css）、列表样式（blog-page.css）、文章样式（post-page.css）
├── assets/                      静态视觉资源与移动端 fallback 背景
├── scripts/                     本地开发服务器、资源指纹同步、静态白名单构建、架构/Smoke/视觉回归门禁
│   └── publisher/               本地 Markdown 预览、图片处理与经确认的发布；不参与站点运行
└── vercel.json                  路由重写、Immutable 缓存与安全响应头
```

</details>

完整的安全模型、缓存合并、并发调度与演进细节请参阅 [SITE_ARCHITECTURE.md](SITE_ARCHITECTURE.md) 与 [CHANGELOG.md](CHANGELOG.md)。

---

## 开源协议

[MIT](LICENSE) © Share Everything

<p align="center">
  <sub>用 ❤️ 和 Notion 构建</sub>
</p>
