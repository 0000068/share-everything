# v8.14.2 深度对抗审查安全与边界加固

Updated: 2026-11-29
Target: v8.14.2

- 隔离全链路 `Object.prototype` 字典查找：`js/notion-content.js` 全部块分发、块渲染、富文本颜色、资源标签与 LaTeX 符号/变体/定界映射统一通过自有属性校验，`js/notion-content-shared.js` 使用 `Object.create(null)` 构建分类色卡与封面渐变字典，`js/notion-content-utils.js` 与 `server/category-navigation.js` 属性查找统一校验自有属性，杜绝 `__proto__`/`toString`/`constructor`/`valueOf` 引发运行时异常或泄露 `[native code]`。
- 修复 `js/notion-content.js` `parseLatexSequence` 空白与定界符顺序缺陷：在检查 `stopCharacter` 前跳过空白字符，正确渲染 `\frac{ }{x}`、`\frac{a\! }{b}` 与 `\sqrt[ ]{x}`，不再误吞 `}` / `]` 破坏后续参数。
- 升级 `server/notion-config.js` 的 `createAsyncLimiter` 支持 `{ signal }` 可取消等待队列，并通过 `server/block-service.js` 将 `requestOptions.signal` 透传至块子节点并发限流器与嵌套工作循环、移除不可达死分支，确保客户端断开或超时后排队任务立即释放，不阻塞也不消耗上游 Notion 配额。
- 收紧 `js/notion-content-utils.js`、`js/site-utils.js` 与 `server/category-navigation.js` 的 CSS 颜色与渐变校验：强制单一外层平衡括号，仅放行白名单颜色函数与 `calc(...)`，拒绝 `rgb(0,0,0) env(x)`、`color-mix(in srgb, env(x), red)`、`linear-gradient((red)` 与重复函数拼接。
- 修复 `server/cache-store.js` 中 `createKeyedSingleFlight` 在 `signal.aborted === true` 且 `signal.reason === undefined` 时以 `undefined` reject 的缺陷，统一回退为标准 `AbortError`。

## 验证

- `npm audit` / `npm run audit:dependencies` 均报告 0 个已知漏洞。
- Node 24.14.0 的 `npm run verify:release` 通过：ESLint（0 warnings）、46 模块架构边界检查、256 KiB 关键资源性能契约（`blog.html` 255.67 KiB / 261,810 B，余量 334 B）、完整 smoke/数学/并发取消/集成回归、31 文件白名单静态构建与 7 场景严格视觉回归（`VISUAL_STRICT=1`，基线零漂移、未放宽）。
- 当前资源版本：`20261129-v814-7b18f92e55cf`。
