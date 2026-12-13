// 服务端同步服务：沿用桌面端的加密存储与 SyncEngine，同时通过 BlobStore 兼容本地磁盘和 TOS。
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createLibrary,
  createNoteSyncStore,
  fromBase64,
  fromUtf8,
  open,
  readLibraryInfo,
  SyncEngine,
  SyncError,
  toBase64,
  unlockLibrary,
  webdav,
  WrongKeyError,
  type Backend,
  type HttpFetch,
  type Library,
  type SqlDb,
  type SyncHealthReport,
  type SyncStore
} from '@flax/core'
import type { SyncConnect, SyncStatus } from '../../desktop/src/shared/api'
import { deviceName } from '../../desktop/src/main/device'
import type { Crypt } from '../../desktop/src/main/localCrypt'
import type { NoteStore } from '../../desktop/src/main/notes'
import { nodeCodec } from '../../desktop/src/main/syncCodec'
import { folderBackend } from '../../desktop/src/main/syncFolder'
import { sha256, type BlobStore } from './blobStore'

export const JIANGUOYUN = 'https://dav.jianguoyun.com/dav/'

interface Saved {
  conn: { kind: 'webdav'; url: string; username: string; folder?: string } | { kind: 'folder'; path: string }
  encrypted: boolean
}
interface Secret {
  password?: string
  key?: string
}

export interface SyncDeps {
  dataDir: string
  db: SqlDb
  library: Library
  notes: NoteStore
  blobs: BlobStore
  crypt: Crypt
  fetch: HttpFetch
  onStatus: (s: SyncStatus) => void
  onReceived: () => void
  onLog?: (entry: { level: 'info' | 'warn' | 'error'; msg: string; data?: Record<string, unknown> }) => void
  pollMs?: number
}

const POLL_MS = 5 * 60_000
const POKE_MS = 4000
const MAX_BACKOFF_MS = 30 * 60_000

export class SyncService {
  private dir: string
  private engine: SyncEngine | null = null
  private stores: SyncStore[]
  private saved: Saved | null = null
  private status: SyncStatus
  private timer: ReturnType<typeof setTimeout> | null = null
  private pokeTimer: ReturnType<typeof setTimeout> | null = null
  private failures = 0
  private downloads = new Map<string, Promise<boolean>>()
  private fileRetry = new Map<string, { fails: number; at: number }>()
  private syncingFiles = false
  private appliedInRun = false

  constructor(private d: SyncDeps) {
    this.dir = join(d.dataDir, 'sync')
    const tx = <T>(fn: () => T): T => {
      d.db.exec('BEGIN')
      try {
        const r = fn()
        d.db.exec('COMMIT')
        return r
      } catch (e) {
        d.db.exec('ROLLBACK')
        throw e
      }
    }
    this.stores = [
      d.library.syncStore(),
      d.library.conversationSyncStore(),
      createNoteSyncStore(d.db, d.library.deviceId, d.notes.syncFiles((e) => console.error('trash note:', e)), tx, () => crypto.randomUUID())
    ]
    this.status = { config: null, encrypted: false, state: 'off', canEncrypt: d.crypt.available() }
    this.load()
  }

  get(): SyncStatus {
    return this.status
  }

  get enabled(): boolean {
    return !!this.engine
  }

  private set(patch: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...patch }
    this.d.onStatus(this.status)
  }

  private readSecret(): Secret {
    try {
      const file = join(this.dir, 'secret.bin')
      if (existsSync(file)) return JSON.parse(this.d.crypt.decrypt(readFileSync(file))) as Secret
    } catch {
      /* 下面按空处理 */
    }
    return {}
  }

  private load(): void {
    try {
      this.saved = JSON.parse(readFileSync(join(this.dir, 'settings.json'), 'utf8')) as Saved
    } catch {
      this.saved = null
      return
    }
    const secret = this.readSecret()
    const lastSync = this.d.library.metaGet('sync.lastSync') ?? undefined
    this.status = { ...this.status, config: view(this.saved), encrypted: this.saved.encrypted, state: 'idle', ...(lastSync ? { lastSync } : {}) }
    if (this.saved.encrypted && !secret.key) {
      this.set({ state: 'error', error: '这台服务器上的同步密码丢了，请停用同步后重新开启。' })
      return
    }
    this.engine = this.makeEngine(this.backendFor(this.saved.conn, secret.password ?? ''), secret.key ? fromBase64(secret.key) : null)
  }

  private backendFor(conn: Saved['conn'], password: string): Backend {
    if (conn.kind === 'folder') return folderBackend(conn.path)
    return webdav({ url: conn.url, username: conn.username, password, folder: conn.folder ?? 'Flax', fetch: this.d.fetch, timeout: (ms) => AbortSignal.timeout(ms) })
  }

  private makeEngine(backend: Backend, key: Uint8Array | null): SyncEngine {
    const lib = this.d.library
    return new SyncEngine({
      backend,
      codec: nodeCodec,
      stores: this.stores,
      state: { get: (k) => lib.metaGet(k), set: (k, v) => lib.metaSet(k, v) },
      deviceId: lib.deviceId,
      deviceName: `${deviceName()} (Server)`,
      platform: 'web',
      key,
      ...(this.d.onLog ? { onLog: this.d.onLog } : {}),
      onApplied: () => {
        this.appliedInRun = true
        this.d.onReceived()
      }
    })
  }

  private resolvePassword(c: SyncConnect): string {
    if (c.kind !== 'webdav') return ''
    if (c.password) return c.password
    const saved = this.readSecret().password
    if (!saved) throw new Error('请输入 WebDAV 密码。')
    return saved
  }

  async probe(c: SyncConnect): Promise<{ exists: boolean; encrypted: boolean; sameLibrary?: boolean }> {
    try {
      const info = await readLibraryInfo(this.backendFor(conn(c), this.resolvePassword(c)))
      const sameLibrary = !!info && this.d.library.metaGet('sync.library') === info.id
      return { exists: !!info, encrypted: !!info?.enc, ...(sameLibrary ? { sameLibrary: true } : {}) }
    } catch (e) {
      throw new Error(message(e))
    }
  }

  async connect(c: SyncConnect, syncPassword?: string | null): Promise<void> {
    try {
      await this.connectInner(c, syncPassword)
    } catch (e) {
      throw new Error(message(e))
    }
  }

  private async connectInner(c: SyncConnect, syncPassword?: string | null): Promise<void> {
    const webdavPass = this.resolvePassword(c)
    const backend = this.backendFor(conn(c), webdavPass)
    let info = await readLibraryInfo(backend)
    let key: Uint8Array | null
    if (info) {
      if (info.enc && syncPassword === undefined) {
        const savedKey = this.d.library.metaGet('sync.library') === info.id ? this.readSecret().key : undefined
        if (!savedKey) throw new Error('请输入同步密码。')
        key = fromBase64(savedKey)
        const check = await open(nodeCodec, key, fromBase64(info.enc.check))
        if (fromUtf8(check) !== 'flax-sync-check') throw new WrongKeyError()
      } else {
        key = await unlockLibrary(info, nodeCodec, info.enc ? (syncPassword ?? null) : null)
      }
    } else {
      const made = await createLibrary(backend, nodeCodec, syncPassword ?? null)
      info = made.info
      key = made.key
    }
    if (this.d.library.metaGet('sync.library') !== info.id) {
      SyncEngine.forget({ get: (k) => this.d.library.metaGet(k), set: (k, v) => this.d.library.metaSet(k, v) }, this.stores)
      this.d.library.forgetSyncedFiles()
    }
    const saved: Saved = { conn: conn(c), encrypted: !!info.enc }
    mkdirSync(this.dir, { recursive: true })
    writeFileSync(join(this.dir, 'settings.json'), JSON.stringify(saved, null, 2) + '\n')
    const secret: Secret = { ...(c.kind === 'webdav' ? { password: webdavPass } : {}), ...(key ? { key: toBase64(key) } : {}) }
    writeFileSync(join(this.dir, 'secret.bin'), this.d.crypt.encrypt(JSON.stringify(secret)), { mode: 0o600 })
    this.saved = saved
    this.engine = this.makeEngine(backend, key)
    this.failures = 0
    this.set({ config: view(saved), encrypted: saved.encrypted, state: 'idle', error: undefined })
    void this.run()
  }

  disconnect(): void {
    this.stop()
    this.engine = null
    this.saved = null
    rmSync(this.dir, { recursive: true, force: true })
    this.d.library.metaSet('sync.lastSync', null)
    this.status = { config: null, encrypted: false, state: 'off', canEncrypt: this.d.crypt.available() }
    this.d.onStatus(this.status)
  }

  start(): void {
    if (this.engine) this.schedule(3000)
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    if (this.pokeTimer) clearTimeout(this.pokeTimer)
    this.timer = this.pokeTimer = null
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.run(), ms)
  }

  poke(): void {
    if (!this.engine || this.pokeTimer) return
    this.pokeTimer = setTimeout(() => {
      this.pokeTimer = null
      if (this.engine && this.status.state !== 'syncing' && !this.failures && this.engine.hasLocalChanges()) void this.run()
    }, POKE_MS)
  }

  async syncNow(): Promise<void> {
    this.failures = 0
    await this.run(true)
  }

  async inspect(): Promise<SyncHealthReport> {
    if (!this.engine) throw new Error('还没有开启同步。')
    try {
      return await this.engine.inspect()
    } catch (e) {
      throw new Error(message(e))
    }
  }

  async reconcile(): Promise<void> {
    const engine = this.engine
    if (!engine) throw new Error('还没有开启同步。')
    this.failures = 0
    this.set({ state: 'syncing' })
    this.appliedInRun = false
    try {
      const r = await engine.reconcile()
      if (engine !== this.engine) return
      if (r.received && !this.appliedInRun) this.d.onReceived()
      const at = new Date().toISOString()
      this.d.library.metaSet('sync.lastSync', at)
      this.set({ state: 'idle', lastSync: at, error: undefined })
      this.schedule(this.d.pollMs ?? POLL_MS)
      void this.syncFiles()
    } catch (e) {
      if (engine !== this.engine) return
      this.failures++
      this.set({ state: 'error', error: message(e) })
      throw new Error(message(e))
    }
  }

  private async run(throwErrors = false): Promise<void> {
    const engine = this.engine
    if (!engine) return
    this.set({ state: 'syncing' })
    this.appliedInRun = false
    try {
      const r = await engine.sync()
      if (engine !== this.engine) return
      if (r.received && !this.appliedInRun) this.d.onReceived()
      this.failures = 0
      const at = new Date().toISOString()
      this.d.library.metaSet('sync.lastSync', at)
      this.set({ state: 'idle', lastSync: at, error: undefined })
      this.schedule(this.d.pollMs ?? POLL_MS)
      void this.syncFiles()
    } catch (e) {
      if (engine !== this.engine) return
      this.failures++
      this.set({ state: 'error', error: message(e) })
      this.schedule(Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** (this.failures - 1)))
      if (throwErrors) throw new Error(message(e))
    }
  }

  private async syncFiles(): Promise<void> {
    const engine = this.engine
    if (!engine || this.syncingFiles) return
    this.syncingFiles = true
    try {
      const done = this.d.library.syncedFiles()
      const hashes = this.d.library.liveFileHashes()
      const due = (h: string) => (this.fileRetry.get(h)?.at ?? 0) <= Date.now()
      const up: string[] = []
      for (const h of hashes) {
        if (!done.has(h) && due(h) && (await this.d.blobs.has(h))) up.push(h)
      }
      let left = up.length
      if (left) this.set({ files: { left } })
      let problem: unknown = null
      for (const h of up) {
        if (engine !== this.engine) return
        try {
          const data = await this.d.blobs.read(h)
          if (data) {
            await engine.putFile(h, data)
            this.d.library.markFileSynced(h)
          }
          this.fileRetry.delete(h)
        } catch (e) {
          if (e instanceof SyncError && ['auth', 'space', 'rate_limited', 'network'].includes(e.code)) throw e
          const fails = (this.fileRetry.get(h)?.fails ?? 0) + 1
          this.fileRetry.set(h, { fails, at: Date.now() + Math.min(6 * 3600_000, 5 * 60_000 * 4 ** (fails - 1)) })
          console.error('sync file', h, e)
          problem = e
        }
        this.set({ files: { left: --left } })
      }
      if (problem && engine === this.engine) this.set({ state: 'error', error: `有 PDF 没传完，过一阵会再试（${message(problem)}）` })
    } catch (e) {
      console.error('sync files:', e)
      if (engine === this.engine) this.set({ state: 'error', error: message(e) })
    } finally {
      this.syncingFiles = false
      if (engine === this.engine) this.set({ files: undefined })
    }
  }

  async deleteRemoteFile(hash: string): Promise<void> {
    await this.engine?.deleteFile(hash).catch((e: unknown) => console.warn('delete remote file:', e))
  }

  /** 按需从远端拉取 PDF 写入 BlobStore（打开时自动触发，不提前占服务端磁盘/TOS） */
  download(hash: string): Promise<boolean> {
    const engine = this.engine
    if (!engine) return Promise.resolve(false)
    let p = this.downloads.get(hash)
    if (!p) {
      p = (async () => {
        const data = await engine.getFile(hash)
        if (!data) return false
        if (sha256(data) !== hash) throw new SyncError('format', '从云端下载的 PDF 不完整，下次同步时再试。')
        await this.d.blobs.put(data, hash)
        this.d.library.markFileSynced(hash)
        return true
      })().finally(() => this.downloads.delete(hash))
      this.downloads.set(hash, p)
    }
    return p
  }
}

function conn(c: SyncConnect): Saved['conn'] {
  if (c.kind === 'folder') return { kind: 'folder', path: c.path.trim() }
  const url = c.url.trim() || JIANGUOYUN
  return { kind: 'webdav', url, username: c.username.trim(), ...(c.folder?.trim() ? { folder: c.folder.trim() } : {}) }
}

function view(s: Saved): SyncStatus['config'] {
  if (s.conn.kind === 'folder') return { kind: 'folder', path: s.conn.path }
  return { kind: 'webdav', url: s.conn.url, username: s.conn.username, folder: s.conn.folder ?? 'Flax', hasPassword: true }
}

export function message(e: unknown): string {
  if (e instanceof WrongKeyError) return '同步密码不对。'
  if ((e as { name?: string }).name === 'TimeoutError' || (e as { name?: string }).name === 'AbortError') return '连接同步服务器超时了。'
  if (e instanceof SyncError) return e.message
  return e instanceof Error ? e.message : String(e)
}
