// 网页版的 window.api：和桌面 preload 暴露的是同一个接口（apps/desktop/src/shared/api.ts），界面代码不用改。
// 所有数据读写、AI、翻译、同步均通过 @flax/server 的 HTTP RPC（/api/rpc）与 SSE（/api/events）完成，
// PDF 阅读通过 /files/<哈希> 走 HTTP Range 分片流式加载，不在浏览器本地缓存整套数据库或密钥。
import { LANGUAGE_PREFS, resolveLocale, type LanguagePref, type Locale } from '@flax/core'
import type { AiApi, LibraryApi, NotesApi, PaperApi, SearchApi, SyncApi } from '../../desktop/src/shared/api'

export class CallError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

const listeners = new Map<string, Set<(p: unknown) => void>>()
const unauthorizedHandlers = new Set<() => void>()
let eventSource: EventSource | null = null

export function onUnauthorized(cb: () => void): () => void {
  unauthorizedHandlers.add(cb)
  return () => void unauthorizedHandlers.delete(cb)
}

function notifyUnauthorized(): void {
  for (const cb of unauthorizedHandlers) cb()
}

export function connectEvents(): void {
  if (typeof EventSource === 'undefined' || eventSource) return
  const es = new EventSource('/api/events', { withCredentials: true })
  es.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data) as { event?: string; payload?: unknown }
      if (!m.event) return
      for (const l of listeners.get(m.event) ?? []) l(m.payload)
    } catch {
      /* 忽略格式异常的事件 */
    }
  }
  eventSource = es
}

export function disconnectEvents(): void {
  eventSource?.close()
  eventSource = null
}

export async function call<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
  const res = await fetch('/api/rpc', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, args })
  })
  if (res.status === 401) {
    notifyUnauthorized()
    throw new CallError('登录已失效，请重新输入访问口令。', 401)
  }
  const data = (await res.json().catch(() => null)) as { ok?: boolean; value?: T; error?: string } | null
  if (!res.ok || !data?.ok) {
    throw new CallError(data?.error ?? `请求失败（${res.status}）`, res.status)
  }
  return data.value as T
}

function listen<T>(event: string) {
  return (cb: (p: T) => void) => {
    let set = listeners.get(event)
    if (!set) listeners.set(event, (set = new Set()))
    const fn = cb as (p: unknown) => void
    set.add(fn)
    return () => void set.delete(fn)
  }
}

// —— 文件上传与下载 ——
const pickedFiles = new Map<string, File>()
let fileNo = 0

function pathForFile(f: File): string {
  const p = `web-file-${++fileNo}/${f.name}`
  pickedFiles.set(p, f)
  return p
}

async function uploadFile(f: File): Promise<string> {
  const res = await fetch(`/api/upload?name=${encodeURIComponent(f.name)}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': f.type || 'application/pdf' },
    body: f
  })
  if (res.status === 401) {
    notifyUnauthorized()
    throw new CallError('登录已失效，请重新输入访问口令。', 401)
  }
  const data = (await res.json().catch(() => null)) as { ok?: boolean; token?: string; error?: string } | null
  if (!res.ok || !data?.ok || !data.token) {
    throw new CallError(data?.error ?? `上传失败（${res.status}）`, res.status)
  }
  return data.token
}

function pick(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.onchange = () => resolve([...(input.files ?? [])])
    input.addEventListener('cancel', () => resolve([]))
    input.click()
  })
}

function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const c = (prefix: string, names: string[]) => Object.fromEntries(names.map((n) => [n, (...args: unknown[]) => call(`${prefix}.${n}`, ...args)]))

async function importPaths(paths: string[]): Promise<void> {
  const tokens: string[] = []
  for (const p of paths) {
    const f = pickedFiles.get(p)
    pickedFiles.delete(p)
    if (!f) throw new CallError('文件已经不在了，请重新选择。')
    tokens.push(await uploadFile(f))
  }
  if (tokens.length) await call<void>('library.importPaths', tokens)
}

const library = {
  ...c('library', [
    'snapshot',
    'addFromText',
    'update',
    'remove',
    'restore',
    'retryLookup',
    'identifyWithAi',
    'downloadPdf',
    'searchCandidates',
    'applyCandidate',
    'resolveDuplicate',
    'markOpened',
    'savePosition',
    'positionElsewhere',
    'annotations',
    'annotation',
    'addAnnotation',
    'updateAnnotation',
    'removeAnnotation',
    'restoreAnnotation',
    'fileMissing',
    'webCopy',
    'createFolder',
    'renameFolder',
    'removeFolder',
    'renameTag',
    'setTagColor',
    'addTerm',
    'updateTerm',
    'removeTerm',
    'restoreTerm'
  ]),
  importPaths,
  pickAndImport: async () => {
    const picked = await pick('application/pdf,.pdf', true)
    if (picked.length) await importPaths(picked.map(pathForFile))
  },
  importBibTeX: async () => {
    const [f] = await pick('.bib,.bibtex,.txt', false)
    if (f) await call('library.importBibTeX', await f.text())
  },
  exportCitations: async (ids: string[], format: 'bibtex' | 'ris') => {
    const r = await call<{ name: string; text: string } | null>('library.citations', ids, format)
    if (!r) return false
    download(r.name, r.text, format === 'ris' ? 'application/x-research-info-systems' : 'application/x-bibtex')
    return true
  },
  purge: async (ids: string[]) => {
    const snap = await call<{ trash: { id: string; title: string }[] }>('library.snapshot')
    const want = ids.length ? snap.trash.filter((p) => ids.includes(p.id)) : snap.trash
    if (!want.length) return false
    const q = want.length === 1 ? `永久删除"${want[0]!.title}"？` : `永久删除这 ${want.length} 篇论文？`
    if (!window.confirm(`${q}\n\n论文的信息和批注在所有设备上都会删除，不能恢复。服务端保存的 PDF 也会删掉。写过的笔记不受影响。`)) return false
    return call('library.purge', want.map((p) => p.id))
  },
  relink: async (id: string) => {
    const [f] = await pick('application/pdf,.pdf', false)
    if (!f) return 'cancel'
    const token = await uploadFile(f)
    return call('library.relink', id, token)
  },
  openFile: async () => {},
  showInFinder: async () => {},
  onChanged: listen<void>('library:changed'),
  onNotice: listen('library:notice')
} as unknown as LibraryApi

const notes = {
  ...c('notes', ['list', 'read', 'create', 'save', 'rename', 'remove']),
  showInFinder: async () => {},
  onChanged: listen<void>('notes:changed')
} as unknown as NotesApi

const ai = {
  ...c('ai', [
    'status',
    'saveService',
    'removeService',
    'models',
    'select',
    'setEffort',
    'conversation',
    'conversations',
    'newConversation',
    'openConversation',
    'renameConversation',
    'deleteConversation',
    'ask',
    'translate',
    'setTranslateEngine',
    'saveTranslateAccount',
    'testTranslate',
    'checkAppleTranslate',
    'cancel'
  ]),
  openTranslateLanguages: async () => {},
  onEvent: listen('ai:event'),
  onStatus: listen('ai:status')
} as unknown as AiApi

const search = c('search', ['pending', 'put', 'query']) as unknown as SearchApi

const sync = {
  ...c('sync', ['status', 'probe', 'connect', 'disconnect', 'syncNow', 'inspect', 'reconcile']),
  pickFolder: async () => null,
  onStatus: listen('sync:status')
} as unknown as SyncApi

const diagnostics: PaperApi['diagnostics'] = {
  summary: () => call('diagnostics.summary'),
  exportReport: async () => {
    const r = await call<{ savedPath: string | null; text: string }>('diagnostics.export')
    download(`flax-diagnostics-${new Date().toISOString().slice(0, 10)}.md`, r.text, 'text/markdown; charset=utf-8')
    return r
  },
  runAutoBackup: () => call('diagnostics.backup')
}

const off = () => () => {}
const LANG_KEY = 'flax.language'
const langListeners = new Set<(state: { pref: LanguagePref; locale: Locale }) => void>()
const readLangPref = (): LanguagePref => {
  try {
    const v = localStorage.getItem(LANG_KEY)
    return LANGUAGE_PREFS.includes(v as LanguagePref) ? (v as LanguagePref) : 'system'
  } catch {
    return 'system'
  }
}

export const api: PaperApi = {
  platform: 'web',
  pathForFile,
  appearance: async () => 'system',
  setAppearance: async () => {},
  language: async () => readLangPref(),
  locale: async () => resolveLocale(readLangPref()),
  setLanguage: async (value) => {
    try { localStorage.setItem(LANG_KEY, value) } catch { /* ignore */ }
    const next = { pref: value, locale: resolveLocale(value) }
    for (const cb of langListeners) cb(next)
  },
  onLanguage: (cb) => {
    langListeners.add(cb)
    return () => void langListeners.delete(cb)
  },
  info: () => call('app.info'),
  showData: async () => {},
  popupMenu: async () => {},
  backup: async () => null,
  moveData: async () => false,
  restore: async () => false,
  diagnostics,
  library,
  notes,
  search,
  ai,
  sync,
  update: { state: async () => ({ kind: 'idle' }), check: async () => ({ kind: 'idle' }), install: async () => {}, onState: off },
  onMenu: off,
  connector: { status: async () => ({ settings: { enabled: false, port: 0 }, state: { kind: 'off' } }), set: async () => ({ enabled: false, port: 0 }), onState: off },
  onShowPaper: off
}
