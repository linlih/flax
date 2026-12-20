<p align="center"><img src="brand/png/flax-icon-128.png" width="96" alt="Flax"></p>
<h1 align="center">Flax</h1>
<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center"><b>An open-source, local-first paper reader and knowledge tool built for researchers and heavy PDF readers.</b><br>
Library management, PDF annotation, Markdown notes, translation & AI, and multi-device sync in one calm app.<br>
Your papers and notes stay on your own device or server. Free and open source.</p>

<p align="center"><a href="#download"><b>Download</b></a> · <a href="#features">Features</a> · <a href="#self-hosting-the-web-server">Web server</a> · <a href="#development">Development</a> · <a href="#license">License</a></p>

![Reading in Flax: citation hover preview, highlighting, converting underlines to highlights, and margin comments](docs/media/read.gif)

## Why Flax

- **Your papers and notes are yours.** Metadata and annotations live in a local SQLite database, notes are plain `.md` files, everything works offline, and the original PDF files are never modified. No account required, no cloud lock-in.
- **Read, annotate, translate and ask AI in one place.** Drop in a PDF and start reading, translate or query selected text inline, and clip quotes straight into your notes with a link back to the exact page.
- **Calm first, powerful when needed.** A quiet "tray + white card" interface keeps focus on the paper; arXiv HTML mode, linked notes, a glossary, and citation-backed library RAG stay out of the way until you call them.
- **Cross-device without lock-in.** Desktop, mobile, browser extension, and self-hosted Web share an open data format with dual-anchored annotations (PDF coordinates + text quote), plus cross-anchored **arXiv HTML** reading that reflows cleanly on phones.

## A quick tour

### Drop in and read

Drag PDFs into your library, paste a URL, or save in one click from the browser extension. Flax extracts titles, authors, and years automatically, and enriches arXiv, DOI, and ISBN metadata online—including `.pdf` preview pages on GitHub, GitLab, Gitee, HuggingFace, and Codeberg. Batch import from Zotero or BibTeX is built in.

### Focus on the paper (PDF & arXiv HTML)

Switch between the original PDF and **arXiv HTML mode** while keeping the exact same annotations. Highlight or underline passages (and switch between them or recolor in place), add comments, and hover over `[23]` or `Figure 2` to preview references inline. Hold `Space` to pan, `⌘` + scroll to zoom, and toggle dark paper mode for night reading.

### Take Markdown notes alongside

Notes are stored as regular `.md` files that open cleanly in Obsidian or any editor. Type `[[` to link another note or paper, `/` for slash commands, or clip/drag annotations into a note with a clickable jump-back link to the source page.

![Clipping quotes into a Markdown note, linking notes, and jumping back to the PDF](docs/media/notes.gif)

### Translate and ask AI

Select text and right-click **Translate** or **Ask AI**, or double-click any word in hand mode to translate it. On macOS, translation uses the built-in system translator offline by default, paired with a glossary so technical terms stay consistent across papers. Ask AI supports both single-paper reading and library-wide RAG with citations, sending only your selected or retrieved passages to your configured provider.

![Inline translation card and citation-backed AI answers](docs/media/ai.gif)

### Find anything

Filter by folders, tags, or reading status; press `⌘K` to search across paper titles, authors, annotations, PDF full text, and Markdown notes with highlighted snippets.

![Filtering folders and searching across PDFs and notes](docs/media/search.gif)

### Light and dark

Automatically follows system appearance, inverting paper contrast cleanly in dark mode for comfortable night reading.

![Reader and notes split view in dark mode](docs/media/reader-dark.png)

![Library in dark mode](docs/media/library-dark.png)

### In your pocket & on the Web

Fixed-layout PDFs (especially two-column papers) are awkward to read on small phone screens. On Android and iOS, Flax opens arXiv papers in **reflowable arXiv HTML** by default—with adjustable font size (`A−` / `A+`), inline math and figures, offline HTML caching, and one-tap switching back to the original PDF. Every highlight and comment in HTML maps back to PDF coordinates (`crossAnchor`) and syncs via end-to-end encryption, so desktop PDF annotations and mobile HTML annotations stay unified. To open your library from any browser, deploy `@flax/server` on your own server.

## Features

**Library**
- Automatic metadata extraction on PDF import; online enrichment via arXiv, DOI, and ISBN; Zotero / BibTeX import and BibTeX / RIS export.
- Folders, colored tags, reading statuses (inbox / to-read / reading / done), and full-text search.

**Reader & mobile reading**
- Original PDF rendering and **reflowable arXiv HTML** mode (default for arXiv papers on mobile, with adjustable font size, offline figure caching, and instant PDF/HTML switching).
- Shared cross-anchored annotations (`PDF <-> arXiv HTML`), highlights and underlines (switch styles and colors in place), margin comment badges, citation hover previews, and figure viewer.
- Thumbnails, outline, filterable annotation sidebar, in-paper search (`⌘F`), remembered reading position, light / dark themes, and distraction-free focus mode.

**Notes**
- Live-preview CodeMirror Markdown editor backed by plain `.md` files.
- Backlinks (`[[...]]`), slash commands (`/`), tables, code blocks, math, and quote jump-back links.

**Translation & AI**
- Native offline translation on macOS, or configure Anthropic, OpenAI-compatible APIs, local Ollama, Tencent, Baidu, Youdao, DeepL, or Microsoft Translator.
- Shared terminology glossary applied across translations.
- Per-paper chat and citation-backed library RAG.

**Your data & sync**
- Never mutates original PDFs; annotations store both page coordinates (`rects`) and context quotes (`quote`) keyed by `fileHash`.
- WebDAV sync (e.g. Nutstore): per-device append-only logs + snapshots, 3-way line merge for Markdown notes, and end-to-end encryption enabled by default.
- Automatic backups and diagnostics; API keys and secrets are stored exclusively in OS secure storage (macOS Keychain, Windows DPAPI, Expo SecureStore).

**Browser extension**
- One-click save for Chrome, Edge, and Firefox (downloads PDFs using your active browser session).

## Download

Get the latest release from [Releases](https://github.com/linlih/flax/releases/latest) (desktop and mobile share the same version number):

| Platform | File |
|---|---|
| macOS (Apple Silicon & Intel) | `Flax-<version>-universal.dmg` |
| Windows (64-bit) | `Flax-<version>-setup.exe` |
| Android | `Flax-<version>-android.apk` |
| iOS | `Flax-<version>-ios.ipa` (unsigned; install with AltStore / Sideloadly) |
| Browser extension | `Flax-<version>-chrome-extension.zip` / `firefox-extension.zip` |

Desktop apps check for updates automatically. Releases are self-signed (not Apple-notarized or Microsoft-signed): on macOS, allow the first launch in **System Settings → Privacy & Security → Open Anyway**; on Windows, click **More info → Run anyway** on SmartScreen. Windows has no built-in system translator, so configure an AI or translation provider in Settings.

## Self-hosting the Web server

To host your library on a Linux server (**Node.js >= 22**), with PDFs stored either on the **local filesystem** or **Volcengine TOS (S3-compatible object storage)**, run the included `systemd` setup script:

```bash
sudo bash apps/server/scripts/install.sh
```

Supports upgrades (`--upgrade`), Docker Compose, and Caddy / Nginx reverse-proxy templates. See [apps/server/README.md](apps/server/README.md) for details.

## Development

Built with Electron, React, TypeScript (npm workspaces), and Expo (React Native).

### Repository layout

```text
packages/
  core/          @flax/core: platform-agnostic domain model, SQLite store, search, sync, AI runtime, arXiv anchor mapping
  ui/            @flax/ui: shared design tokens (tokens.css, highlights.css, icons.ts)
apps/
  desktop/       @flax/desktop: Electron + React desktop app (node:sqlite, macOS native translation, extension bridge)
  web/           @flax/web: Web frontend reusing desktop UI over HTTP RPC/SSE
  server/        @flax/server: Node server (node:sqlite + local disk / TOS + passphrase auth)
  mobile/        @flax/mobile: Expo / React Native app (WebView reader + native modules)
  extension/     @flax/extension: WXT browser extension (Chrome / Edge / Firefox)
docs/            Product specs, architecture, and design decisions
```

Design and architecture docs: [`docs/README.md`](docs/README.md), [`DESIGN.md`](DESIGN.md), and [`PRODUCT.md`](PRODUCT.md).

### Running & testing

Requires **Node.js >= 22**.

```bash
npm install
npm run dev                            # Start desktop app in dev mode
npm test                               # Run unit tests (Vitest)
npm run typecheck                      # Typecheck all workspaces

npm run build -w @flax/web             # Build Web frontend
npm run build -w @flax/server          # Build server
npm run build:reader -w @flax/mobile   # Rebuild mobile reader bundle
npm run build -w @flax/extension       # Build browser extension
```

### Builds & releases (GitHub Actions)

- **CI**: runs `npm run typecheck` and `npm test` on branch pushes.
- **Local installers**: `npm run dist` (macOS, output in `apps/desktop/dist`) and `npm run dist:win -w @flax/desktop` (Windows).
- **Releasing**: `npm run release -- 0.1.39 -m "Release notes" --push` bumps versions across desktop, mobile, extension, and server, commits, tags, and pushes to trigger multi-platform builds and publish to Releases.

## License

Flax is free software licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). You may use, study, change, and share it; if you distribute a modified version or run it as a service for others, you must make its source available under the same license.

Copyright © 2026 linlih.
