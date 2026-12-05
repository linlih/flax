# AGENTS.md

本文件为在 **Flax** 仓库（`@flax/*`，AGPL-3.0 开源、本地优先的跨平台论文阅读与知识工具）中工作的 AI 编码助手提供项目约定、架构边界与验证流程。

## 1. 仓库结构（npm workspaces）

```text
packages/
  core/          # @flax/core：纯 TypeScript 核心（数据模型、仓储、检索、同步、AI 运行时、arXiv HTML 锚点映射）
  ui/            # @flax/ui：共享设计 Token（tokens.css、highlights.css、icons.ts）
apps/
  desktop/       # @flax/desktop：Electron + React 桌面端（主进程 node:sqlite、macOS Swift 翻译、本地插件服务）
  web/           # @flax/web：Web 版（复用 desktop 渲染层 UI，通过 HTTP RPC/SSE 与服务端通信）
  server/        # @flax/server：Node 服务端（node:sqlite + 本地盘 / 火山引擎 TOS 文件存储 + 口令鉴权 + 静态托管）
  mobile/        # @flax/mobile：Expo / React Native 移动端（iOS / Android，WebView 跑 reader-web + 原生模块）
  extension/     # @flax/extension：WXT 浏览器插件（Chrome / Edge / Firefox），通过本地 HTTP 连接桌面端
docs/            # 设计与规划文档（目录见 docs/README.md）；产品定位与视觉规范见 PRODUCT.md、DESIGN.md
```

## 2. 常用命令

要求 Node.js >= 22。

```bash
npm run dev                         # 启动桌面端开发模式（先编译 macOS Swift 原生翻译辅助程序）
npm test                            # 运行 Vitest 单元测试（packages/*/src/**/*.test.ts、apps/*/src/**/*.test.ts）
npm run typecheck                   # 检查 core、core tests、desktop、mobile、extension、web、server 类型
npm run build -w @flax/web          # 构建 Web 版前端资源
npm run build -w @flax/server       # 构建服务端产物
npm run build:reader -w @flax/mobile # 修改 apps/mobile/reader-web 后重新打包移动阅读器静态资源
npm run build -w @flax/extension    # 构建浏览器插件
```

CI（`.github/workflows/ci.yml`）在 `macos-latest`（Node 22）上执行 `npm ci`、`npm run typecheck`、`npm test`。提交代码修改后请至少运行 `npm run typecheck` 和 `npm test`。

## 3. 核心架构约束与跨端边界

1. **`packages/core` 保持平台无关**
   - 严禁在 `packages/core` 中引入 Electron、Node 专属 API、DOM 或 React Native 依赖；数据库（`SqlDb`）、网络、文件存储、加解密与密钥存储均通过接口注入。
   - **AI 模块拆分**：[packages/core/src/ai/index.ts](packages/core/src/ai/index.ts) 只导出类型、服务商列表、费用与思考深度等纯逻辑；含模型 SDK 与网络请求的运行时放在 `@flax/core/ai/runtime`（[packages/core/src/ai/runtime.ts](packages/core/src/ai/runtime.ts)），防止前端/渲染进程把 `@anthropic-ai/sdk` 等打包进去。

2. **桌面端进程隔离与 `window.api` 契约**
   - 渲染进程只能通过 `window.api`（[apps/desktop/src/preload/index.ts](apps/desktop/src/preload/index.ts) 暴露，类型定义在 [apps/desktop/src/shared/api.ts](apps/desktop/src/shared/api.ts)）与主进程通信，严禁直接暴露 `ipcRenderer`。
   - **Web 版共用桌面 UI + 服务端承载数据**：`apps/web/src/app.tsx` 直接渲染 `apps/desktop/src/renderer/src/App.tsx`，通过 [apps/web/src/api.ts](apps/web/src/api.ts) 将 `window.api` 转发到 `@flax/server`（[apps/server/src/app.ts](apps/server/src/app.ts)），文件读取支持本地盘与 TOS（S3 兼容）Range 流式加载。改动 `PaperApi` 接口或桌面渲染层依赖的宿主能力时，务必同步检查 `apps/web` 与 `apps/server`。

3. **移动端与 Polyfills**
   - `apps/mobile/app/_layout.tsx` 必须在最顶部最先导入 `../src/platform/polyfills`（为 `@flax/core` 补齐全局 `crypto`、`TextDecoder` 等）。
   - 移动端阅读器（[apps/mobile/app/read/[id].tsx](apps/mobile/app/read/[id].tsx)）通过 WebView 加载 `apps/mobile/reader-web`；改动 `reader-web` 后需注意重新构建资源（`npm run build:reader -w @flax/mobile`）。

4. **浏览器插件本地连接服务**
   - 桌面端连接服务（[apps/desktop/src/main/connector.ts](apps/desktop/src/main/connector.ts)）监听 `127.0.0.1:27183`，通过校验 `Host`、`X-Flax-Connector` 自定义请求头（阻止网页跳过 CORS 预检）及插件 `Origin` 防止恶意网页调用。不要放宽这些安全校验。

## 4. 数据模型、存储与同步不变量

- **不修改原始 PDF**：批注、笔记、元数据独立存储；需要带批注 PDF 时仅导出副本。
- **批注双保险定位**：文本批注（`highlight` / `underline` / `note`）同时保存 PDF 页面坐标 `rects`（pt，左下角原点）和上下文引用 `quote`（`exact` / `prefix` / `suffix`），且绑定到具体 `fileHash`（`apps/desktop`、`apps/mobile` 的 arXiv 网页版批注也通过 `crossAnchor` 映射回 PDF 坐标）。
- **数据库 Schema 版本保护**：`packages/core/src/library.ts` 维护 `SCHEMA_VERSION`；遇到更高版本的数据库应抛出 `LibraryTooNewError`，不要强行降级或忽略字段。改动表结构须同步考虑迁移与同步兼容性。
- **同步与设备身份**：
  - 同步引擎（[packages/core/src/sync/engine.ts](packages/core/src/sync/engine.ts)）基于 HLC + 每设备独立追加日志（`log/<设备>/<序号>.flx`）+ 快照（`snap/`），笔记 `.md` 正文使用按行三方合并（`diff3.ts`），支持端到端加密。
  - 从备份恢复或复制数据库时必须走 `resetDeviceIdentity` 清理 `deviceId` 与同步游标，避免多设备使用同一 `deviceId` 互相覆盖。
- **隐私与密钥安全**：API Key 与翻译服务密钥只存系统安全存储（Electron `safeStorage`、macOS 钥匙串、Windows DPAPI、Expo `SecureStore`），不得写入 `library.sqlite`、备份或同步目录。

## 5. UI、样式与视觉规范

- 遵循 [DESIGN.md](DESIGN.md) 的「托盘 + 白卡」视觉语言与深/浅色层次规则；所有颜色、圆角、阴影必须引用 [packages/ui/tokens.css](packages/ui/tokens.css) 和 [packages/ui/highlights.css](packages/ui/highlights.css) 中的 CSS 变量，不要写死色值。
- **PDF.js 全局类名与批注样式约束**（由 [apps/desktop/src/renderer/src/styles.test.ts](apps/desktop/src/renderer/src/styles.test.ts) 强制测试）：
  - `apps/desktop/src/renderer/src/styles.css` 的顶层选择器类名不得与 `pdfjs-dist/web/pdf_viewer.css` 冲突（有意覆盖的 PDF.js 内部类名除外）。
  - `packages/ui/highlights.css` 中带 `position: absolute` 的 `::before` / `::after` 伪元素必须限定在 `.hl.hl-...` 下，避免影响 arXiv 网页版 `<mark class="fx-hl ...">` 的排版。

## 6. 代码与文档风格

- **TypeScript 严格模式**：继承 [tsconfig.base.json](tsconfig.base.json)，启用了 `strict`、`noUncheckedIndexedAccess` 与 `isolatedModules`；注意索引访问结果可能为 `undefined`。
- **语言与注释**：项目内的用户文案、设计文档和代码注释均使用自然简洁的**简体中文**；写代码时延续中文注释风格（简明说明“为什么”而非重复“做什么”），并保留与改动无关的既有注释。
- **重大架构或产品决策变更**：如果涉及跨端数据模型、同步格式或核心交互原则调整，同步更新 `docs/` 下对应文档与 `docs/README.md` 决策记录。
