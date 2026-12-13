// Flax 服务端核心 HTTP 应用：鉴权、RPC、SSE 事件流、文件上传、Range 文件读取（本地/TOS）、PDF.js 与静态界面托管。
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, rmSync } from 'node:fs'
import { readFile, rm, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  auditLibraryFiles,
  DiagnosticLog,
  formatDiagnosticReport,
  IDENTIFY_IMAGES_MAX,
  IDENTIFY_TEXT_MAX,
  Library,
  LibraryTooNewError,
  TAG_COLORS,
  toBibTeX,
  toRIS,
  type AnnotationPatch,
  type NewAnnotation,
  type PageImage,
  type PaperMeta,
  type PaperPatch,
  type ReadingPosition,
  type TagColor
} from '@flax/core'
import type { ImportNotice, LibrarySnapshot, SyncConnect } from '../../desktop/src/shared/api'
import { createAiContextProvider } from '../../desktop/src/main/aiContext'
import { AutoBackupManager, createFileLogSink } from '../../desktop/src/main/reliability'
import { AiService, importConversationFiles } from '../../desktop/src/main/ai/service'
import { AiSettings } from '../../desktop/src/main/ai/settings'
import { deviceName } from '../../desktop/src/main/device'
import { Importer } from '../../desktop/src/main/importer'
import { createLocalCrypt } from '../../desktop/src/main/localCrypt'
import { createNet } from '../../desktop/src/main/net'
import { NoteStore } from '../../desktop/src/main/notes'
import { createAuth, createLoginRateLimiter } from './auth'
import { createBlobStore, sha256, type BlobStore } from './blobStore'
import { isLoopbackHost, type ServerConfig } from './config'
import { createSearch } from './search'
import { SyncService } from './sync'
import { createWebCopies } from './webCopy'

const require = createRequire(import.meta.url)

const MAX_JSON_BODY = 16 * 1024 * 1024
const MAX_UPLOAD_BODY = 200 * 1024 * 1024
const UPLOAD_TTL_MS = 5 * 60_000
const HASH_RE = /^[0-9a-f]{64}$/
const PDFJS_DIRS = new Set(['cmaps', 'standard_fonts', 'wasm', 'iccs'])

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream'
}

export interface FlaxServer {
  server: Server
  blobs: BlobStore
  library: Library
  listen(): Promise<{ host: string; port: number; url: string }>
  close(): Promise<void>
}

export interface CreateServerDeps {
  fetchImpl?: typeof fetch
  version?: string
  /** 测试时替换掉默认存储（例如注入内存 mock TOS） */
  blobStore?: BlobStore
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const c of req) {
    const buf = Buffer.isBuffer(c) ? c : Buffer.from(c)
    total += buf.length
    if (total > maxBytes) throw new HttpError(413, '请求体太大了')
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  res.end(text)
}

function str(v: unknown, name: string): string {
  if (typeof v !== 'string') throw new HttpError(400, `${name} must be a string`)
  return v
}

function resolveVersion(): string {
  try {
    const pkg = require('../package.json') as { version?: string }
    if (pkg.version) return pkg.version
  } catch {
    /* 打包后路径可能不同 */
  }
  return '0.1.30'
}

export function createFlaxServer(config: ServerConfig, deps: CreateServerDeps = {}): FlaxServer {
  if (!config.password && !config.allowNoAuth && !isLoopbackHost(config.host)) {
    throw new Error(`为了安全，监听非本机地址（${config.host}）必须设置 FLAX_PASSWORD；若前端已有反代鉴权，可设 FLAX_ALLOW_NO_AUTH=1。`)
  }

  mkdirSync(config.dataDir, { recursive: true })
  const fetchImpl = deps.fetchImpl ?? fetch
  const version = deps.version ?? resolveVersion()
  const diagLog = new DiagnosticLog({ sink: createFileLogSink(join(config.dataDir, 'logs')) })
  const loginLimiter = createLoginRateLimiter()
  const auth = createAuth({
    password: config.password,
    secretFile: join(config.dataDir, 'server.secret'),
    cookieSecure: config.cookieSecure
  })

  // —— 数据库与核心仓储 ——
  const db = new DatabaseSync(join(config.dataDir, 'library.sqlite'))
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  let library: Library
  try {
    library = new Library(db)
  } catch (e) {
    db.close()
    if (e instanceof LibraryTooNewError) throw e
    throw e
  }

  const searchFile = join(config.dataDir, 'search.sqlite')
  const searchDb = (() => {
    try {
      return new DatabaseSync(searchFile)
    } catch {
      rmSync(searchFile, { force: true })
      return new DatabaseSync(searchFile)
    }
  })()
  searchDb.exec('PRAGMA journal_mode = WAL;')

  const blobs = deps.blobStore ?? createBlobStore(config.dataDir, config.storage, fetchImpl)

  // —— SSE 事件广播 ——
  const sseClients = new Set<ServerResponse>()
  const send = (event: string, payload?: unknown) => {
    const line = `data: ${JSON.stringify({ event, ...(payload !== undefined ? { payload } : {}) })}\n\n`
    for (const c of sseClients) {
      try {
        c.write(line)
      } catch {
        sseClients.delete(c)
      }
    }
  }
  const heartbeat = setInterval(() => {
    for (const c of sseClients) {
      try {
        c.write(': ping\n\n')
      } catch {
        sseClients.delete(c)
      }
    }
  }, 25_000)
  heartbeat.unref()

  // —— 暂存网页上传的 PDF（token -> bytes）——
  const uploads = new Map<string, { data: Uint8Array; at: number }>()
  const sweepUploads = setInterval(() => {
    const cutoff = Date.now() - UPLOAD_TTL_MS
    for (const [k, v] of uploads) if (v.at < cutoff) uploads.delete(k)
  }, 60_000)
  sweepUploads.unref()

  // —— 笔记：直接复用桌面 NoteStore（删除时挪到服务器 dataDir/.trash/）——
  const notes = new NoteStore(join(config.dataDir, 'notes'), {
    trash: async (p) => {
      await rm(p, { force: true })
    }
  })
  const notesChanged = () => {
    send('notes:changed')
    sync.poke()
  }
  notes.watch(() => send('notes:changed'))

  const crypt = createLocalCrypt(join(config.dataDir, 'local.key'), {
    decrypt: () => {
      throw new Error('不支持旧版桌面钥匙串密文')
    }
  })

  const net = createNet(fetchImpl)
  let sync!: SyncService
  const changed = () => {
    send('library:changed')
    sync.poke()
  }

  const importer = new Importer({
    library,
    store: { put: (data, hash) => blobs.put(data, hash) },
    ...net,
    onChanged: changed,
    onNotice: (n: ImportNotice) => send('library:notice', n),
    read: async (path) => {
      const up = uploads.get(path)
      if (!up) throw new Error('上传的文件已过期或不存在，请重新选择。')
      uploads.delete(path)
      return up.data
    },
    hash: async (data) => sha256(data),
    pdfFacts: async (data, fileName) => {
      const { readPdfFacts } = await import('../../desktop/src/main/pdf')
      return readPdfFacts(data, fileName)
    }
  })

  const cleanFiles = async () => {
    for (const hash of library.takeOrphanFiles()) {
      await blobs.remove(hash).catch((e: unknown) => console.error('remove blob:', e))
      await sync.deleteRemoteFile(hash)
    }
  }

  sync = new SyncService({
    dataDir: config.dataDir,
    db,
    library,
    notes,
    blobs,
    crypt,
    fetch: async (url, init) => {
      const r = await fetchImpl(url, {
        method: init.method,
        headers: init.headers,
        ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}),
        ...(init.signal ? { signal: init.signal as AbortSignal } : {})
      })
      return { status: r.status, text: () => r.text(), arrayBuffer: () => r.arrayBuffer() }
    },
    onStatus: (st) => send('sync:status', st),
    onLog: (e) => diagLog.record(e.level, 'sync', e.msg, e.data),
    onReceived: () => {
      void cleanFiles()
      notes.scan()
      changed()
      send('notes:changed')
    }
  })
  sync.start()

  const search = createSearch({ db: searchDb, library, blobs, notes })
  search.prune()
  const autoBackup = new AutoBackupManager({
    db,
    dataDir: config.dataDir,
    backupRoot: join(config.dataDir, 'auto-backups'),
    log: diagLog
  })
  const autoBackupTimer = setTimeout(() => void autoBackup.maybeRun().catch(() => {}), 15_000)
  autoBackupTimer.unref()

  const webCopy = createWebCopies({
    cacheRoot: join(config.dataDir, 'arxiv-html'),
    blobs,
    library,
    fetchSynced: (h) => sync.download(h),
    fetchImpl
  })

  // —— AI 与翻译 ——
  const aiDir = join(config.dataDir, 'ai')
  const conversations = library.conversations()
  importConversationFiles(aiDir, conversations)
  const ai = new AiService({
    conversations,
    settings: new AiSettings(aiDir, crypt),
    contextFor: createAiContextProvider({ library, searchDb: search, notes }),
    emit: (e) => {
      send('ai:event', e)
      if (e.type !== 'delta') sync.poke()
    },
    onStatus: (st) => send('ai:status', st),
    fetch: fetchImpl as never
  })
  void ai.checkApple()

  const mainHash = (id: string): string | null => {
    const p = library.getPaper(id)
    return (p?.files.find((x) => x.role === 'main') ?? p?.files[0])?.hash ?? null
  }

  const sharedPos = new Map<string, number>()
  const conn = (v: unknown): SyncConnect => {
    const o = (v ?? {}) as Record<string, unknown>
    if (o['kind'] === 'folder') return { kind: 'folder', path: str(o['path'], 'path') }
    if (o['kind'] !== 'webdav') throw new HttpError(400, 'bad sync kind')
    return {
      kind: 'webdav',
      url: str(o['url'] ?? '', 'url'),
      username: str(o['username'], 'username'),
      ...(typeof o['password'] === 'string' && o['password'] ? { password: o['password'] } : {}),
      ...(typeof o['folder'] === 'string' ? { folder: o['folder'] } : {})
    }
  }

  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    'app.info': () => ({
      version,
      dataDir: config.storage.kind === 'tos' ? `服务端（TOS · ${config.storage.bucket}）` : `服务端（${config.dataDir}）`
    }),

    'library.snapshot': (): LibrarySnapshot => ({
      papers: library.listPapers(),
      trash: library.listTrash(),
      folders: library.listFolders(),
      tags: library.listTags(),
      annotationCounts: library.annotationCounts(),
      terms: library.listTerms(),
      importing: importer.importingIds(),
      downloading: importer.downloadingIds()
    }),
    'library.importPaths': (paths) => {
      if (!Array.isArray(paths)) throw new HttpError(400, 'paths must be an array')
      return importer.importPaths(paths.map((p) => str(p, 'path')))
    },
    'library.importBibTeX': async (text) => {
      const result = await importer.importBibTeX(str(text, 'text'))
      send('library:notice', { kind: 'bib_done', ...result } satisfies ImportNotice)
    },
    'library.citations': (ids, format) => {
      const want = Array.isArray(ids) && ids.length ? new Set(ids.map((x) => str(x, 'id'))) : null
      const papers = library.listPapers().filter((p) => !want || want.has(p.id))
      if (!papers.length) return null
      const ris = format === 'ris'
      return {
        name: `${papers.length === 1 ? papers[0]!.title.slice(0, 60).replace(/[/\\:*?"<>|]/g, ' ') : 'Flax 文献'}.${ris ? 'ris' : 'bib'}`,
        text: ris ? toRIS(papers) : toBibTeX(papers)
      }
    },
    'library.addFromText': (text) => importer.addFromText(str(text, 'text')),
    'library.update': (id, patch) => {
      library.updatePaper(str(id, 'id'), patch as PaperPatch)
      changed()
    },
    'library.remove': (id) => {
      library.removePaper(str(id, 'id'))
      changed()
    },
    'library.restore': (id) => {
      library.restorePaper(str(id, 'id'))
      changed()
    },
    'library.purge': async (ids) => {
      if (!Array.isArray(ids)) return false
      const trash = library.listTrash()
      const want = ids.length ? trash.filter((p) => ids.includes(p.id)) : trash
      if (!want.length) return false
      for (const p of want) library.purgePaper(p.id)
      changed()
      await cleanFiles()
      return true
    },
    'library.retryLookup': (id) => importer.retry(str(id, 'id')),
    'library.downloadPdf': (id) => importer.startDownload(str(id, 'id')),
    'library.searchCandidates': (id) => importer.candidates(str(id, 'id')),
    'library.applyCandidate': (id, m) => importer.applyCandidate(str(id, 'id'), m as PaperMeta),
    'library.resolveDuplicate': (token, action) => importer.resolveDuplicate(str(token, 'token'), action === 'add_version' ? 'add_version' : 'skip'),
    'library.fileMissing': async (id) => {
      const hash = mainHash(str(id, 'id'))
      if (!hash) return true
      if (await blobs.has(hash)) return false
      return !(await sync.download(hash).catch(() => false))
    },
    'library.relink': (id, path) => importer.relink(str(id, 'id'), str(path, 'path')),
    'library.markOpened': (id) => {
      const p = library.getPaper(str(id, 'id'))
      if (!p) return
      library.updatePaper(p.id, { lastOpenedAt: new Date().toISOString() })
      changed()
    },
    'library.savePosition': (id, pos, final) => {
      const p = pos as ReadingPosition
      if (!p || typeof p.page !== 'number' || typeof p.fileHash !== 'string') throw new HttpError(400, 'bad position')
      const pid = str(id, 'id')
      if (!library.getPaper(pid)) return
      const share = final === true || Date.now() - (sharedPos.get(pid) ?? 0) > 120_000
      if (share) sharedPos.set(pid, Date.now())
      library.savePosition(pid, p, share ? `${deviceName()} (Web)` : undefined)
      if (final === true) changed()
      else sync.poke()
    },
    'library.positionElsewhere': (id) => library.positionElsewhere(str(id, 'id')),
    'library.annotations': (id) => library.listAnnotations(str(id, 'id')),
    'library.annotation': (id) => library.getAnnotation(str(id, 'id')),
    'library.addAnnotation': (a) => {
      const n = a as NewAnnotation
      if (!n || !library.getPaper(str(n.paperId, 'paperId'))) throw new HttpError(404, 'paper not found')
      const r = library.addAnnotation(n)
      changed()
      return r
    },
    'library.updateAnnotation': (id, patch) => {
      const r = library.updateAnnotation(str(id, 'id'), patch as AnnotationPatch)
      sync.poke()
      return r
    },
    'library.removeAnnotation': (id) => {
      library.removeAnnotation(str(id, 'id'))
      changed()
    },
    'library.restoreAnnotation': (id) => {
      library.restoreAnnotation(str(id, 'id'))
      changed()
    },
    'library.webCopy': async (paperId, id, version) => {
      const r = await webCopy(str(paperId, 'paperId'), str(id, 'id'), version === null || version === undefined ? null : str(version, 'version'))
      if (r.ok) sync.poke()
      return r
    },
    'library.identifyWithAi': async (id, input) => {
      const paperId = str(id, 'id')
      const raw = (input ?? {}) as { text?: unknown; images?: unknown }
      const images = (Array.isArray(raw.images) ? raw.images : [])
        .filter((im): im is PageImage => !!im && typeof im === 'object' && (im.mime === 'image/jpeg' || im.mime === 'image/png') && typeof im.base64 === 'string' && im.base64.length < 4_000_000)
        .slice(0, IDENTIFY_IMAGES_MAX)
      const r = await ai.identify({ ...(typeof raw.text === 'string' ? { text: raw.text.slice(0, IDENTIFY_TEXT_MAX) } : {}), images })
      if (!r.ok) return r
      await importer.applyIdentified(paperId, r.meta)
      return { ok: true }
    },
    'library.createFolder': (name) => {
      const f = library.createFolder(str(name, 'name'))
      changed()
      return f
    },
    'library.renameFolder': (id, name) => {
      library.renameFolder(str(id, 'id'), str(name, 'name'))
      changed()
    },
    'library.removeFolder': (id) => {
      library.removeFolder(str(id, 'id'))
      changed()
    },
    'library.renameTag': (from, to) => {
      library.renameTag(str(from, 'from'), str(to, 'to'))
      changed()
    },
    'library.setTagColor': (tag, color) => {
      if (color !== null && !TAG_COLORS.includes(color as TagColor)) throw new HttpError(400, 'bad color')
      library.setTagColor(str(tag, 'tag'), color as TagColor | null)
      changed()
    },
    'library.addTerm': (t) => {
      const o = (t ?? {}) as Record<string, unknown>
      const term = library.addTerm({
        term: str(o['term'], 'term'),
        translation: str(o['translation'], 'translation'),
        note: typeof o['note'] === 'string' ? o['note'] : undefined,
        paperId: typeof o['paperId'] === 'string' ? o['paperId'] : undefined
      })
      changed()
      return term
    },
    'library.updateTerm': (id, patch) => {
      const o = (patch ?? {}) as Record<string, unknown>
      const pick = (k: string) => (typeof o[k] === 'string' ? { [k]: o[k] as string } : {})
      const term = library.updateTerm(str(id, 'id'), { ...pick('term'), ...pick('translation'), ...pick('note') })
      changed()
      return term
    },
    'library.removeTerm': (id) => {
      library.removeTerm(str(id, 'id'))
      changed()
    },
    'library.restoreTerm': (id) => {
      library.restoreTerm(str(id, 'id'))
      changed()
    },

    'notes.list': () => notes.list(),
    'notes.read': (id) => notes.read(str(id, 'id')),
    'notes.create': (opts) => {
      const o = (opts ?? {}) as { title?: unknown; paperId?: unknown; body?: unknown }
      const paperId = typeof o.paperId === 'string' ? o.paperId : undefined
      const title = typeof o.title === 'string' ? o.title : paperId ? library.getPaper(paperId)?.title : undefined
      const note = notes.create({ title, paperId, body: typeof o.body === 'string' ? o.body : '' })
      notesChanged()
      return note
    },
    'notes.save': (id, body) => {
      const note = notes.save(str(id, 'id'), typeof body === 'string' ? body : '')
      notesChanged()
      return note
    },
    'notes.rename': (id, title) => {
      const note = notes.rename(str(id, 'id'), str(title, 'title'))
      notesChanged()
      return note
    },
    'notes.remove': async (id) => {
      await notes.remove(str(id, 'id'))
      notesChanged()
    },

    'search.pending': () => search.pending(),
    'search.put': (hash, pages) => search.put(str(hash, 'hash'), pages),
    'search.query': (q) => search.query(str(q, 'query')),

    'sync.status': () => sync.get(),
    'sync.probe': (c) => sync.probe(conn(c)),
    'sync.connect': (c, pw) => sync.connect(conn(c), pw === null ? null : pw === undefined ? undefined : str(pw, 'password')),
    'sync.disconnect': () => sync.disconnect(),
    'sync.syncNow': () => sync.syncNow(),
    'sync.inspect': () => sync.inspect(),
    'sync.reconcile': () => sync.reconcile(),

    'diagnostics.summary': async () => {
      const hashes = library.liveFileHashes()
      const present = new Set<string>()
      for (const h of hashes) if (await blobs.has(h)) present.add(h)
      return {
        fileAudit: auditLibraryFiles(library, (h) => present.has(h)),
        autoBackup: autoBackup.latest(),
        recentLogs: diagLog.recent(80)
      }
    },
    'diagnostics.backup': () => autoBackup.runNow(),
    'diagnostics.export': async () => {
      const hashes = library.liveFileHashes()
      const present = new Set<string>()
      for (const h of hashes) if (await blobs.has(h)) present.add(h)
      const fileAudit = auditLibraryFiles(library, (h) => present.has(h))
      const syncSt = sync.get()
      const health = syncSt.config ? await sync.inspect().catch(() => null) : null
      const counts = Object.values(library.annotationCounts()).reduce((a, b) => a + b, 0)
      const text = formatDiagnosticReport({
        version,
        platform: `server (${process.platform}/${process.arch})`,
        dataDir: config.storage.kind === 'tos' ? `TOS:${config.storage.bucket}` : config.dataDir,
        library: {
          papers: library.listPapers().length,
          trash: library.listTrash().length,
          folders: library.listFolders().length,
          annotations: counts,
          indexedFiles: search.indexedCount()
        },
        sync: {
          state: syncSt.state,
          encrypted: syncSt.encrypted,
          ...(syncSt.lastSync ? { lastSync: syncSt.lastSync } : {}),
          ...(syncSt.error ? { error: syncSt.error } : {}),
          ...(syncSt.config ? { kind: syncSt.config.kind, endpoint: syncSt.config.kind === 'webdav' ? syncSt.config.url : syncSt.config.path } : {})
        },
        health,
        fileAudit,
        autoBackup: autoBackup.latest(),
        logs: diagLog.recent(200)
      })
      return { savedPath: null, text }
    },

    'ai.status': () => ai.status(),
    'ai.saveService': (service, key) => ai.saveService(service as never, key === null ? null : typeof key === 'string' ? key : undefined),
    'ai.removeService': (id) => ai.removeService(str(id, 'id')),
    'ai.models': (id, refresh) => ai.models(str(id, 'id'), refresh === true),
    'ai.select': (sel) => ai.select(sel as never),
    'ai.setEffort': (e) => ai.setEffort(e as never),
    'ai.conversation': (paperId, id) => ai.conversation(str(paperId, 'paperId'), typeof id === 'string' ? id : undefined),
    'ai.conversations': (paperId) => ai.conversations(str(paperId, 'paperId')),
    'ai.newConversation': (paperId) => ai.newConversation(str(paperId, 'paperId')),
    'ai.openConversation': (paperId, id) => ai.openConversation(str(paperId, 'paperId'), str(id, 'id')),
    'ai.renameConversation': (paperId, id, title) => ai.renameConversation(str(paperId, 'paperId'), str(id, 'id'), str(title, 'title')),
    'ai.deleteConversation': (paperId, id) => ai.deleteConversation(str(paperId, 'paperId'), str(id, 'id')),
    'ai.ask': (paperId, question, quote) => ai.ask(str(paperId, 'paperId'), str(question, 'question'), typeof quote === 'string' ? quote : undefined),
    'ai.translate': (text) => {
      const t = str(text, 'text')
      return ai.translate(t, library.termsIn(t).map(({ term, translation }) => ({ term, translation })))
    },
    'ai.setTranslateEngine': (e) => ai.setTranslateEngine(e as never),
    'ai.saveTranslateAccount': (a, secret) => ai.saveTranslateAccount(a as never, secret === null ? null : typeof secret === 'string' ? secret : undefined),
    'ai.testTranslate': (e) => ai.testTranslate(e as never),
    'ai.checkAppleTranslate': () => ai.checkApple(),
    'ai.cancel': (requestId) => ai.cancel(str(requestId, 'requestId'))
  }

  let pdfjsRoot: string | null = null
  const getPdfjsRoot = (): string => {
    if (!pdfjsRoot) pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'))
    return pdfjsRoot
  }

  async function serveStaticFile(res: ServerResponse, filePath: string, cacheControl: string): Promise<boolean> {
    let st
    try {
      st = await stat(filePath)
      if (!st.isFile()) return false
    } catch {
      return false
    }
    const ext = extname(filePath).toLowerCase()
    res.writeHead(200, {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Content-Length': String(st.size),
      'Cache-Control': cacheControl
    })
    createReadStream(filePath).pipe(res)
    return true
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = decodeURIComponent(url.pathname)

    if (req.method === 'GET' && pathname === '/healthz') {
      return json(res, 200, { ok: true, storage: blobs.kind })
    }

    if (req.method === 'GET' && pathname === '/api/auth') {
      return json(res, 200, { required: auth.required, authenticated: auth.isAuthenticated(req) })
    }

    if (req.method === 'POST' && pathname === '/api/login') {
      const ip = (typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'].split(',')[0]?.trim() : '') || req.socket.remoteAddress || 'unknown'
      const gate = loginLimiter.check(ip)
      if (!gate.ok) {
        diagLog.warn('server', 'login.rate_limited', { ip })
        return json(res, 429, { ok: false, error: `尝试次数过多，请 ${Math.ceil(gate.retryAfterSec / 60)} 分钟后再试` }, { 'Retry-After': String(gate.retryAfterSec) })
      }
      const body = JSON.parse((await readBody(req, 8192)).toString('utf8') || '{}') as { password?: unknown }
      if (typeof body.password !== 'string' || !auth.verifyPassword(body.password)) {
        loginLimiter.fail(ip)
        diagLog.warn('server', 'login.failed', { ip })
        return json(res, 401, { ok: false, error: '口令不对' })
      }
      loginLimiter.reset(ip)
      const cookie = auth.issueCookie(req)
      return json(res, 200, { ok: true }, cookie ? { 'Set-Cookie': cookie } : {})
    }

    if (req.method === 'POST' && pathname === '/api/logout') {
      const cookie = auth.clearCookie(req)
      return json(res, 200, { ok: true }, cookie ? { 'Set-Cookie': cookie } : {})
    }

    // 鉴权保护所有数据接口与文件下载
    if (pathname.startsWith('/api/') || pathname.startsWith('/files/')) {
      if (!auth.isAuthenticated(req)) return json(res, 401, { error: '请先输入访问口令' })
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      })
      res.write('retry: 3000\n\n')
      sseClients.add(res)
      req.on('close', () => sseClients.delete(res))
      return
    }

    if (req.method === 'POST' && pathname === '/api/rpc') {
      const raw = await readBody(req, MAX_JSON_BODY)
      let reqBody: { method?: unknown; args?: unknown }
      try {
        reqBody = JSON.parse(raw.toString('utf8')) as { method?: unknown; args?: unknown }
      } catch {
        return json(res, 400, { ok: false, error: 'JSON 格式错误' })
      }
      const method = typeof reqBody.method === 'string' ? reqBody.method : ''
      const fn = handlers[method]
      if (!fn) return json(res, 404, { ok: false, error: `未知方法：${method}` })
      const args = Array.isArray(reqBody.args) ? reqBody.args : []
      try {
        const value = await fn(...args)
        return json(res, 200, { ok: true, value: value === undefined ? null : value })
      } catch (e) {
        if (e instanceof HttpError) return json(res, e.status, { ok: false, error: e.message })
        const msg = e instanceof Error ? e.message : String(e)
        return json(res, 500, { ok: false, error: msg })
      }
    }

    if (req.method === 'POST' && pathname === '/api/upload') {
      const rawName = url.searchParams.get('name') ?? 'paper.pdf'
      const safeName = rawName.replace(/[/\\]/g, '_').slice(0, 200) || 'paper.pdf'
      const data = await readBody(req, MAX_UPLOAD_BODY)
      const token = `upload-${createHash('sha256').update(data).update(String(Date.now())).update(String(Math.random())).digest('hex').slice(0, 16)}/${safeName}`
      uploads.set(token, { data: new Uint8Array(data), at: Date.now() })
      return json(res, 200, { ok: true, token })
    }

    if (req.method === 'GET' && pathname.startsWith('/files/')) {
      const hash = pathname.slice('/files/'.length)
      if (!HASH_RE.test(hash)) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      const known = (() => {
        try {
          return !!library.findDuplicate({ hash })
        } catch {
          return false
        }
      })()
      if (!known) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      const range = typeof req.headers.range === 'string' ? req.headers.range : null
      let served = await blobs.serve(hash, range)
      if (!served && (await sync.download(hash).catch(() => false))) {
        served = await blobs.serve(hash, range)
      }
      if (!served) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      if (served.kind === 'redirect') {
        res.writeHead(302, { Location: served.location, 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      if (served.kind === 'buffer') {
        res.writeHead(served.status, served.headers)
        res.end(served.body)
        return
      }
      res.writeHead(served.status, served.headers)
      served.stream.pipe(res)
      return
    }

    if (req.method === 'GET' && pathname.startsWith('/pdfjs/')) {
      const parts = pathname.slice('/pdfjs/'.length).split('/').filter(Boolean)
      if (parts.length === 2 && PDFJS_DIRS.has(parts[0]!)) {
        const root = getPdfjsRoot()
        const target = normalize(join(root, parts[0]!, parts[1]!))
        if (target.startsWith(join(root, parts[0]!) + sep)) {
          if (await serveStaticFile(res, target, 'public, max-age=86400')) return
        }
      }
      res.writeHead(404)
      res.end('not found')
      return
    }

    // 托管前端静态文件（SPA）
    if (req.method === 'GET' && existsSync(config.webDist)) {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
      const target = normalize(join(config.webDist, rel))
      if (target === config.webDist || target.startsWith(config.webDist + sep)) {
        const cache = rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
        if (await serveStaticFile(res, target, cache)) return
      }
      const fallback = join(config.webDist, 'index.html')
      if (!pathname.includes('.') && (await serveStaticFile(res, fallback, 'no-cache'))) return
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('not found')
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((e) => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      if (e instanceof HttpError) return json(res, e.status, { ok: false, error: e.message })
      console.error('server error:', e)
      json(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) })
    })
  })

  return {
    server,
    blobs,
    library,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(config.port, config.host, () => {
          server.off('error', reject)
          const addr = server.address()
          const actualPort = typeof addr === 'object' && addr ? addr.port : config.port
          const displayHost = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host
          resolve({ host: config.host, port: actualPort, url: `http://${displayHost}:${actualPort}` })
        })
      })
    },
    async close() {
      clearInterval(heartbeat)
      clearInterval(sweepUploads)
      clearTimeout(autoBackupTimer)
      for (const c of sseClients) c.end()
      sseClients.clear()
      sync.stop()
      notes.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
        db.close()
      } catch {
        /* already closed */
      }
      try {
        searchDb.close()
      } catch {
        /* already closed */
      }
    }
  }
}
