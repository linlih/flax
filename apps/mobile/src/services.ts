// 把 core 的 Library、Importer、AiService 和同步组装起来，对应桌面 main/index.ts 的 setup()。
// 整个应用只有一份；界面通过 useVersion() 订阅"有东西变了"，再从 services 里读。
import { useSyncExternalStore } from 'react'
import { AppState, Platform } from 'react-native'
import { File } from 'expo-file-system'
import { auditLibraryFiles, buildLibraryContext, buildPaperContext, DiagnosticLog, formatDiagnosticReport, Importer, Library, LibraryTooNewError, LIBRARY_CHAT_ID, type ImportNotice } from '@flax/core'
import { AiService, AiSettings } from '@flax/core/ai/runtime'
import { systemTranslate } from './systemTranslate'
import type { AiEvent, AiStatus } from '@flax/core'
import { openLibraryDb } from './platform/db'
import { deletePdf, hasPdf, putPdf } from './platform/files'
import { mtCrypto, sha256 } from './platform/hash'
import { fetchLike, net } from './platform/net'
import { NoteStore } from './platform/notes'
import { ensureDirs } from './platform/paths'
import { aiSettingsStorage, keychain } from './platform/secrets'
import { SyncService, type SyncStatus } from './sync'
import { readPdfFacts } from './pdfFacts'

// —— 订阅 ——

type Topic = 'library' | 'notes' | 'sync' | 'ai' | 'notice'
const versions: Record<Topic, number> = { library: 0, notes: 0, sync: 0, ai: 0, notice: 0 }
const listeners = new Set<() => void>()

export function bump(...topics: Topic[]): void {
  for (const t of topics) versions[t]++
  for (const l of listeners) l()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** 某一类数据的版本号：变了就重新渲染 */
export function useVersion(topic: Topic): number {
  return useSyncExternalStore(subscribe, () => versions[topic])
}

// —— 提示（导入的结果等），界面上用一条 Snackbar 显示 ——

export interface NoticeAction {
  label: string
  run: () => void
}
type Notice = { id: number; text: string; paperId?: string; action?: NoticeAction }
let lastNotice: Notice | null = null
let noticeId = 0

/** 底部提示。第二个参数：论文 id（点"打开"去详情），或者 { action }（比如"撤销"） */
export function showNotice(text: string, opt?: string | { paperId?: string; action?: NoticeAction }): void {
  const o = typeof opt === 'string' ? { paperId: opt } : (opt ?? {})
  lastNotice = { id: ++noticeId, text, ...(o.paperId ? { paperId: o.paperId } : {}), ...(o.action ? { action: o.action } : {}) }
  bump('notice')
}

export function currentNotice(): Notice | null {
  return lastNotice
}

function noticeText(n: ImportNotice): { text: string; paperId?: string; action?: NoticeAction } | null {
  switch (n.kind) {
    case 'same_file':
      return { text: `库里已经有了：${n.title}`, paperId: n.paperId }
    case 'same_paper':
      // 和桌面一样：同一篇的另一个 PDF（预印本、期刊版）可以作为新版本挂上去，不点就不导入
      return { text: `库里已经有这篇论文：${n.existing.title}`, action: { label: '加为新版本', run: () => app().importer.resolveDuplicate(n.token, 'add_version') } }
    case 'not_pdf':
      return { text: `${n.fileName} 不是 PDF` }
    case 'failed':
      return { text: `${n.fileName} 导入失败：${n.message}` }
    case 'attached':
      return { text: `PDF 配给了：${n.title}`, paperId: n.paperId }
    case 'download_failed':
      return { text: `${n.title} 的 PDF 没下载下来：${n.message}`, paperId: n.paperId }
    default:
      return null
  }
}

// —— 组装 ——

function deviceName(): string {
  // Android：Platform.constants 里有厂商和型号，例如 Google Pixel 5
  const c = Platform.constants as { Brand?: string; Model?: string; Manufacturer?: string }
  const brand = c.Brand ? c.Brand[0]!.toUpperCase() + c.Brand.slice(1) : ''
  const name = [brand, c.Model].filter(Boolean).join(' ')
  return name || (Platform.OS === 'android' ? 'Android 手机' : Platform.OS === 'ios' ? (Platform.isPad ? 'iPad' : 'iPhone') : '手机')
}

function setup() {
  ensureDirs()
  const db = openLibraryDb()
  const library = new Library(db)
  const notes = new NoteStore()
  const diagLog = new DiagnosticLog()

  let syncRef: SyncService | null = null
  const changed = () => {
    bump('library')
    syncRef?.poke()
  }

  const importer = new Importer({
    library,
    store: { put: (data, hash) => putPdf(data, hash) },
    fetchText: net.fetchText,
    fetchBytes: net.fetchBytes,
    onChanged: changed,
    onNotice: (n) => {
      const t = noticeText(n)
      if (t) showNotice(t.text, { ...(t.paperId ? { paperId: t.paperId } : {}), ...(t.action ? { action: t.action } : {}) })
    },
    read: async (uri) => new File(uri).bytes(),
    hash: sha256,
    // 标题、作者从 PDF 里读：看不见的 WebView 里的 pdf.js（src/pdfFacts.tsx）
    pdfFacts: readPdfFacts
  })

  const aiListeners = new Set<(e: AiEvent) => void>()
  const aiSettings = new AiSettings(aiSettingsStorage, keychain)
  const allNotes = () =>
    notes
      .list()
      .map((n) => {
        const full = notes.read(n.id)
        return full ? { title: n.title, ...(n.paperId ? { paperId: n.paperId } : {}), body: full.body } : null
      })
      .filter((x): x is NonNullable<typeof x> => !!x)

  const ai = new AiService({
    settings: aiSettings,
    conversations: library.conversations(),
    contextFor: (paperId, question, quote) => {
      if (paperId === LIBRARY_CHAT_ID) {
        const papers = library.listPapers()
        if (!papers.length) return null
        const r = buildLibraryContext({ papers, annotations: library.listAllAnnotations(1000), notes: allNotes(), question, ...(quote ? { quote } : {}) })
        return r.context ? { system: r.system, context: r.context } : null
      }
      const paper = library.getPaper(paperId)
      if (!paper) return null
      const r = buildPaperContext({ paper, pages: [], annotations: library.listAnnotations(paperId), notes: allNotes().filter((n) => n.paperId === paperId), question, ...(quote ? { quote } : {}) })
      return r.context ? { system: r.system, context: r.context } : null
    },
    emit: (e) => {
      for (const l of aiListeners) l(e)
      if (e.type !== 'delta') syncRef?.poke()
    },
    onStatus: (_s: AiStatus) => bump('ai'),
    fetch: fetchLike,
    mtCrypto,
    // 手机自带的翻译（iOS 的 Translation 框架、Android 的 ML Kit），免费、不用 Key
    ...(systemTranslate ? { apple: systemTranslate } : {})
  })
  void ai.checkApple()

  // 永久删除后没人用的 PDF：本机那份删掉，云端那份也删掉
  const cleanFiles = async () => {
    for (const hash of library.takeOrphanFiles()) {
      try {
        deletePdf(hash)
      } catch (e) {
        console.warn('delete pdf:', e)
      }
      await syncRef?.deleteRemoteFile(hash)
    }
  }

  const device = deviceName()
  const sync = new SyncService({
    db,
    library,
    notes,
    deviceName: device,
    onStatus: (_s: SyncStatus) => bump('sync'),
    onLog: (e) => diagLog.record(e.level, 'sync', e.msg, e.data),
    onReceived: () => {
      // 别的设备永久删除了论文：这台上那些 PDF 也清掉
      void cleanFiles()
      notes.scan()
      bump('library', 'notes')
    }
  })
  syncRef = sync
  sync.start()
  AppState.addEventListener('change', (s) => {
    if (s === 'active') sync.focused()
  })

  return {
    db,
    library,
    notes,
    importer,
    ai,
    aiSettings,
    sync,
    /** 设备名，显示用："在 Google Pixel 5 上读到第 12 页" */
    deviceName: device,
    /** 改了库里的东西以后调：刷新界面，几秒后同步 */
    changed,
    /** 永久删除以后调：删掉没人用的 PDF */
    cleanFiles,
    notesChanged: () => {
      bump('notes')
      sync.poke()
    },
    exportDiagnostics: async () => {
      const fileAudit = auditLibraryFiles(library, (h) => hasPdf(h))
      const st = sync.get()
      const health = st.config ? await sync.inspect().catch(() => null) : null
      const counts = Object.values(library.annotationCounts()).reduce((a, b) => a + b, 0)
      return formatDiagnosticReport({
        version: 'mobile',
        platform: Platform.OS,
        dataDir: 'app-sandbox',
        library: {
          papers: library.listPapers().length,
          trash: library.listTrash().length,
          folders: library.listFolders().length,
          annotations: counts
        },
        sync: {
          state: st.state,
          encrypted: st.encrypted,
          ...(st.lastSync ? { lastSync: st.lastSync } : {}),
          ...(st.error ? { error: st.error } : {}),
          ...(st.config ? { kind: 'webdav', endpoint: st.config.url } : {})
        },
        health,
        fileAudit,
        logs: diagLog.recent(120)
      })
    },
    onAi: (l: (e: AiEvent) => void) => {
      aiListeners.add(l)
      return () => aiListeners.delete(l)
    }
  }
}

export type Services = ReturnType<typeof setup>

let services: Services | null = null

export function app(): Services {
  return (services ??= setup())
}

/**
 * 启动时先打开一次：资料库是更新版本的 Flax 建的（装回了旧版本）就返回提示，界面只显示它，
 * 不往下走（硬开会写坏）。别的错照常抛出
 */
export function openProblem(): string | null {
  try {
    app()
    return null
  } catch (e) {
    if (e instanceof LibraryTooNewError) return e.message
    throw e
  }
}
