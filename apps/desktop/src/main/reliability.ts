// 桌面端与服务端共用的可靠性模块：滚动脱敏日志文件 + 自动轻量备份（仅含数据库与笔记，热备校验后轮转）。
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { AutoBackupInfo, DiagnosticLog, LogSink } from '@flax/core'

const LOG_FILE = 'flax.log'
const LOG_BACKUP = 'flax.log.1'
const MAX_LOG_BYTES = 512 * 1024

/** 按体积轮转的 JSONL 日志槽，保存最近两段共 ~1MB 脱敏日志 */
export function createFileLogSink(dir: string, maxBytes = MAX_LOG_BYTES): LogSink {
  const file = join(dir, LOG_FILE)
  const prev = join(dir, LOG_BACKUP)

  const readLines = (p: string): string[] => {
    try {
      return readFileSync(p, 'utf8').split('\n').filter(Boolean)
    } catch {
      return []
    }
  }

  return {
    append(line: string) {
      mkdirSync(dir, { recursive: true })
      try {
        if (existsSync(file) && statSync(file).size >= maxBytes) {
          rmSync(prev, { force: true })
          renameSync(file, prev)
        }
      } catch {
        /* 轮转失败不阻断写入 */
      }
      appendFileSync(file, line + '\n', 'utf8')
    },
    tail() {
      return [...readLines(prev), ...readLines(file)].slice(-400)
    }
  }
}

export interface AutoBackupOptions {
  db: DatabaseSync
  dataDir: string
  backupRoot: string
  keep?: number
  minIntervalMs?: number
  log?: DiagnosticLog
  now?: () => number
}

const SNAP_DIR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?$/

function snapDirName(ms: number): string {
  const iso = new Date(ms).toISOString()
  return iso.replace(/[:.]/g, '-').slice(0, 23)
}

function parseSnapDirTime(name: string): number {
  if (!SNAP_DIR_RE.test(name)) return 0
  const normalized = name.replace(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?$/, (_, d, h, m, s, ms) => `${d}T${h}:${m}:${s}.${ms ?? '000'}Z`)
  const t = Date.parse(normalized)
  return Number.isFinite(t) ? t : 0
}

export class AutoBackupManager {
  private running: Promise<AutoBackupInfo> | null = null

  constructor(private o: AutoBackupOptions) {}

  private listDirs(): { name: string; path: string; atMs: number }[] {
    if (!existsSync(this.o.backupRoot)) return []
    return readdirSync(this.o.backupRoot)
      .filter((name) => SNAP_DIR_RE.test(name) && existsSync(join(this.o.backupRoot, name, 'library.sqlite')))
      .map((name) => ({ name, path: join(this.o.backupRoot, name), atMs: parseSnapDirTime(name) }))
      .sort((a, b) => b.atMs - a.atMs || b.name.localeCompare(a.name))
  }

  latest(): AutoBackupInfo | null {
    const dirs = this.listDirs()
    const first = dirs[0]
    if (!first) return null
    return {
      at: new Date(first.atMs || statSync(first.path).mtimeMs).toISOString(),
      count: dirs.length,
      dir: this.o.backupRoot
    }
  }

  async maybeRun(): Promise<AutoBackupInfo | null> {
    const latest = this.latest()
    const nowMs = this.o.now?.() ?? Date.now()
    const minInterval = this.o.minIntervalMs ?? 24 * 3600_000
    if (latest && nowMs - Date.parse(latest.at) < minInterval) return latest
    return this.runNow()
  }

  runNow(): Promise<AutoBackupInfo> {
    if (!this.running) this.running = this.runInner().finally(() => (this.running = null))
    return this.running
  }

  private async runInner(): Promise<AutoBackupInfo> {
    const nowMs = this.o.now?.() ?? Date.now()
    mkdirSync(this.o.backupRoot, { recursive: true })
    let name = snapDirName(nowMs)
    let target = join(this.o.backupRoot, name)
    if (existsSync(target)) {
      name = `${name}-${Math.floor(Math.random() * 900 + 100)}`
      target = join(this.o.backupRoot, name)
    }
    const staging = `${target}.tmp`
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })
    try {
      const dbOut = join(staging, 'library.sqlite')
      const escaped = dbOut.replace(/'/g, "''")
      this.o.db.exec(`VACUUM INTO '${escaped}'`)
      // 验证热备出的 SQLite 完整性，防止把损坏库写进轮转槽
      const verify = new DatabaseSync(dbOut, { readOnly: true })
      try {
        const chk = verify.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
        if (chk?.quick_check !== 'ok') throw new Error(`quick_check failed: ${chk?.quick_check ?? 'unknown'}`)
      } finally {
        verify.close()
      }

      const notesSrc = join(this.o.dataDir, 'notes')
      if (existsSync(notesSrc)) {
        await cp(notesSrc, join(staging, 'notes'), { recursive: true })
      }
      renameSync(staging, target)
    } catch (e) {
      rmSync(staging, { recursive: true, force: true })
      this.o.log?.error('backup', 'auto backup failed', { error: e instanceof Error ? e.message : String(e) })
      throw e
    }

    const keep = this.o.keep ?? 5
    const dirs = this.listDirs()
    for (const stale of dirs.slice(keep)) {
      rmSync(stale.path, { recursive: true, force: true })
    }
    const info: AutoBackupInfo = {
      at: new Date(nowMs).toISOString(),
      count: Math.min(dirs.length, keep),
      dir: this.o.backupRoot
    }
    this.o.log?.info('backup', 'auto backup saved', { count: info.count })
    return info
  }
}
