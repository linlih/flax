<p align="center"><img src="brand/png/flax-icon-128.png" width="96" alt="Flax"></p>
<h1 align="center">Flax</h1>
<p align="center"><a href="README.md">English</a> · <b>简体中文</b></p>

<p align="center"><b>开源、本地优先的论文阅读与知识工具，给大量读英文论文的中文读者用。</b><br>
文献库、PDF 精读批注、Markdown 笔记、翻译与 AI、多端同步，都在一个安静的桌面与移动应用里。<br>
论文和笔记只存在你自己的设备或服务器上。免费、开源。</p>

<p align="center"><a href="#下载"><b>下载</b></a> · <a href="#功能">功能</a> · <a href="#自己部署-web-服务端">Web 服务端</a> · <a href="#开发">开发</a> · <a href="#许可证">许可证</a></p>

![精读论文：引用预览、划词高亮、下划线转高亮与写批注](docs/media/zh/read.gif)

## 为什么用 Flax

- **论文和笔记是你的。** 元数据与批注存在本地 SQLite 里，笔记存成普通的 `.md` 文件，离线可用，从不修改原始 PDF。不需要账号，也没有必须信任的云。
- **读论文、记笔记、查词和问 AI 在一起。** 拖进 PDF 就能读，选中文字直接翻译或提问，摘录一句直接带回原页位置，不用在四五个应用之间来回切。
- **先安静，需要时再强大。** 默认是克制的「托盘 + 白卡」阅读界面；arXiv 网页版、双链笔记、术语表、全库引用问答，在你需要时才出场，平时不碍事。
- **多端互通。** 桌面端、手机端、浏览器插件和自建 Web 版共享同一套开放数据格式：批注按 PDF 坐标与上下文双保险定位，并支持 **arXiv HTML** 跨视图映射，手机上也能自适应排版阅读并与桌面 PDF 同步同一份批注。

## 快速一览

### 收进来就能读

把 PDF 拖进文献库、粘贴链接，或用浏览器插件一键保存。Flax 会自动识别标题、作者和年份，联网时补全 arXiv、DOI、ISBN 信息；在 GitHub、GitLab、Gitee、HuggingFace、Codeberg 上打开 `.pdf` 预览页也能直接识别保存。也可以从 Zotero 或 BibTeX 整批导入。

### 专注读论文（PDF 与 arXiv 网页版）

支持 PDF 原版和 **arXiv 网页版（HTML）** 切换，批注始终是同一份。用高亮或下划线标注（已标好的可以随时原地互转与改色），写评论；鼠标停在 `[23]` 或 `Figure 2` 上直接预览目标位置。按住空格临时变成抓手拖页面，`⌘` + 滚轮缩放，深色外观下正文自动反色。

### 边读边写 Markdown 笔记

笔记直接存成普通 `.md` 文件，用 Obsidian 或任何文本编辑器都能打开。`[[` 链接到另一篇笔记或论文，`/` 打开斜杠命令，把批注拖进或摘录到笔记里，点一下摘录就能跳回论文里的那一页。

![选中摘录到笔记、添加双链与点击跳回原文](docs/media/zh/notes.gif)

### 翻译与问 AI

选中文字右键「翻译」或「问 AI」，在抓手模式下双击一个词也能直接翻译。macOS 上默认用系统自带翻译，在本机离线完成；术语表让同一个专业词在全文里保持一致译法。AI 问答支持单篇深读与全库带引用检索（RAG），只把你选中的内容或检索到的相关段落发给你自己配好的模型。

![划词翻译与带原文引用角标的 AI 问答](docs/media/zh/ai.gif)

### 什么都找得到

按文件夹、标签或阅读状态组织文献库；`⌘K` 边输入边搜索论文标题、作者、批注、PDF 全文与笔记正文，命中片段直接高亮展示。

![按文件夹与全文检索快速定位论文和笔记](docs/media/zh/search.gif)

### 浅色与深色

随系统切换浅色与深色外观，阅读器在深色下自动反色纸张并保留高亮层次，适合长时间夜间阅读。

![深色模式下的阅读器与笔记分栏](docs/media/zh/reader-dark.png)

![深色模式下的文献库](docs/media/zh/library-dark.png)

### 装进口袋 & 在浏览器里用

PDF 固定版式（尤其是双栏论文）在手机小屏上很难自适应，反复放大缩小十分不便。因此在手机端（Android / iOS）上，带有 arXiv 编号的论文会**默认使用可重排的 arXiv HTML 网页版阅读**——支持自由调节正文字号（`A−` / `A+`）、公式与插图自适应、离线缓存网页资源，也可随时一键切回 PDF 原版。网页版里做的每条高亮和批注都会自动换算并映射回 PDF 坐标，通过端到端加密同步与桌面端共用同一份标注。想在任意电脑的浏览器里访问，也可以把 `@flax/server` 部署到自己的服务器上。

## 功能

**文献库**
- 拖入 PDF 自动识别元数据；联网补全 arXiv、DOI、ISBN；支持 Zotero、BibTeX 导入与 BibTeX、RIS 导出。
- 文件夹、彩色标签、阅读状态（未读 / 待读 / 在读 / 读过）与全文检索。

**阅读器与移动端**
- PDF 原版与**自适应重排的 arXiv HTML 网页版**阅读（手机端对 arXiv 论文默认开启网页版，支持字号调节 `A−` / `A+`、离线缓存与随时切回 PDF 原版）。
- 批注在 `PDF <-> arXiv HTML` 间跨视图自动映射共用；支持高亮、下划线（原地切换样式与颜色）、页边评论标记、引用悬停预览与图片放大查看。
- 缩略图、目录大纲、批注列表（按颜色与评论筛选）、`⌘F` 页内查找、阅读位置自动记忆、浅色 / 深色外观与专注全屏模式。

**笔记**
- 基于 CodeMirror 的实时预览 Markdown 编辑器，笔记存为独立 `.md` 文件。
- 双向链接 `[[...]]`、斜杠命令 `/`、表格、代码块、数学公式、摘录回跳原文。

**翻译与 AI**
- macOS 原生离线翻译，或配置 Anthropic、OpenAI 兼容接口、本机 Ollama，以及腾讯、百度、有道、DeepL、微软翻译。
- 术语表管理，翻译时自动对齐专业术语。
- 单篇对话与全库带引用的 AI 问答（RAG）。

**你的数据与同步**
- 从不修改原始 PDF；批注同时保存页面坐标（`rects`）与上下文（`quote`），绑定文件哈希 `fileHash`。
- WebDAV 同步（如坚果云）：每设备独立追加日志 + 快照，笔记正文按行三方合并，默认支持端到端加密。
- 自动备份与诊断信息；所有 API Key 与密钥只存系统安全存储（macOS 钥匙串、Windows DPAPI、Expo SecureStore），不进数据库和同步目录。

**浏览器插件**
- Chrome、Edge、Firefox 一键保存网页论文与 PDF（带浏览器登录状态下载）。

## 下载

在 [Releases](https://github.com/linlih/flax/releases/latest) 下载最新版本（桌面端与手机端共用同一版本号）：

| 平台 | 文件 |
|---|---|
| macOS（Apple 芯片与 Intel） | `Flax-<版本>-universal.dmg` |
| Windows（64 位） | `Flax-<版本>-setup.exe` |
| 安卓 | `Flax-<版本>-android.apk` |
| iOS | `Flax-<版本>-ios.ipa`（未签名，需用 AltStore / Sideloadly 等自签安装） |
| 浏览器插件 | `Flax-<版本>-chrome-extension.zip` / `firefox-extension.zip` |

桌面端会自动检查更新。安装包暂未经过苹果公证或微软签名：macOS 首次打开若被拦截，到「系统设置 › 隐私与安全性」里点「仍要打开」即可，后续自动更新不再提示；Windows 首次运行若弹出 SmartScreen，点「更多信息 › 仍要运行」。Windows 上没有系统翻译，需要翻译时请在设置里配置 AI 或翻译服务。

## 自己部署 Web 服务端

如果你想把完整文献库部署在自己的 Linux 服务器上（要求 **Node.js >= 22**），数据常驻服务器，PDF 支持存放在**服务器本地文件系统**或**火山引擎 TOS（S3 兼容对象存储）**，可以用仓库自带的 `systemd` 一键安装脚本：

```bash
sudo bash apps/server/scripts/install.sh
```

支持升级（`--upgrade`）、Docker Compose、以及 Caddy / Nginx 反向代理模板，完整说明见 [apps/server/README.md](apps/server/README.md)。

## 开发

基于 Electron、React、TypeScript（npm workspaces）与 Expo（React Native）。

### 目录

```text
packages/
  core/          @flax/core：领域模型、SQLite 仓储、检索、同步引擎、AI 运行时、arXiv 锚点映射（平台无关）
  ui/            @flax/ui：共享设计 Token（tokens.css、highlights.css、icons.ts）
apps/
  desktop/       @flax/desktop：Electron + React 桌面端（node:sqlite、macOS 原生翻译、插件本地服务）
  web/           @flax/web：Web 版前端（复用桌面端 UI，经 HTTP RPC/SSE 连接服务端）
  server/        @flax/server：Node 服务端（node:sqlite + 本地盘 / TOS + 口令鉴权）
  mobile/        @flax/mobile：Expo / React Native 移动端（WebView 阅读器 + 原生模块）
  extension/     @flax/extension：WXT 浏览器插件（Chrome / Edge / Firefox）
docs/            产品方案、架构与设计文档
```

设计与决策文档见 [`docs/README.md`](docs/README.md)、[`DESIGN.md`](DESIGN.md) 与 [`PRODUCT.md`](PRODUCT.md)。

### 运行与测试

要求 **Node.js >= 22**。

```bash
npm install
npm run dev                            # 启动桌面端开发模式
npm test                               # 运行单元测试（Vitest）
npm run typecheck                      # 全仓库类型检查

npm run build -w @flax/web             # 构建 Web 版前端
npm run build -w @flax/server          # 构建服务端
npm run build:reader -w @flax/mobile   # 重新打包移动端阅读器资源
npm run build -w @flax/extension       # 构建浏览器插件
```

### 构建与发布（GitHub Actions）

- **CI**：每次推送到分支跑 `npm run typecheck` 和 `npm test`。
- **本地打包**：`npm run dist` 打 macOS 安装包（输出在 `apps/desktop/dist`），`npm run dist:win -w @flax/desktop` 打 Windows 安装包。
- **发布新版本**：`npm run release -- 0.1.39 -m "更新说明" --push`。脚本会同步更新桌面、手机、插件与服务端的版本号并提交、打标签推送，标签说明就是 Release 发布说明，GitHub Actions 会自动构建多平台产物并发布到 Releases。

## 许可证

Flax 是自由软件，以 [GNU Affero 通用公共许可证第 3 版](LICENSE)（AGPL-3.0）发布。你可以使用、研究、修改和分享它；如果分发修改后的版本，或把它作为服务提供给他人使用，需要以同样的许可证公开源代码。

版权所有 © 2026 linlih。
