// 脱敏诊断日志、文件完整性巡检与诊断报告格式化。纯 TypeScript，不依赖平台 API。
import type { Library } from './library'

export type LogLevel = 'info' | 'warn' | 'error'
export type LogScope = 'sync' | 'backup' | 'ai' | 'app' | 'server'

export interface DiagnosticEntry {
  at: string
  level: LogLevel
  scope: LogScope
  msg: string
  data?: Record<string, unknown>
}

export interface LogSink {
  append(line: string): void
  tail?(): string[]
}

/** 去掉 URL 凭据、Authorization 头、常见 API Key 与密码字段，防止诊断信息泄露密钥 */
export function redactSecrets(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^@\s]+)@/gi, '$1***:***@')
    .replace(/\b(Basic|Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
    .replace(/\b(sk-[A-Za-z0-9_-]{10,}|AIza[A-Za-z0-9_-]{16,})\b/g, '***')
    .replace(/("(?:password|secret|token|apiKey|secretAccessKey|accessKeyId|key)"\s*:\s*")[^"]*(")/gi, '$1***$2')
}

function redactValue(v: unknown): unknown {
  if (typeof v === 'string') return redactSecrets(v)
  if (Array.isArray(v)) return v.map(redactValue)
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) {
      if (/pass|secret|token|key|auth/i.test(k) && typeof val === 'string') out[k] = '***'
      else out[k] = redactValue(val)
    }
    return out
  }
  return v
}

export class DiagnosticLog {
  private entries: DiagnosticEntry[] = []

  constructor(private opts: { maxEntries?: number; sink?: LogSink; now?: () => string } = {}) {
    if (opts.sink?.tail) {
      for (const line of opts.sink.tail()) {
        try {
          const parsed = JSON.parse(line) as DiagnosticEntry
          if (parsed && typeof parsed.at === 'string' && typeof parsed.msg === 'string') this.entries.push(parsed)
        } catch {
          /* 跳过损坏行 */
        }
      }
      const cap = opts.maxEntries ?? 400
      if (this.entries.length > cap) this.entries = this.entries.slice(-cap)
    }
  }

  record(level: LogLevel, scope: LogScope, msg: string, data?: Record<string, unknown>): DiagnosticEntry {
    const entry: DiagnosticEntry = {
      at: this.opts.now?.() ?? new Date().toISOString(),
      level,
      scope,
      msg: redactSecrets(msg),
      ...(data ? { data: redactValue(data) as Record<string, unknown> } : {})
    }
    this.entries.push(entry)
    const cap = this.opts.maxEntries ?? 400
    if (this.entries.length > cap) this.entries.splice(0, this.entries.length - cap)
    try {
      this.opts.sink?.append(JSON.stringify(entry))
    } catch {
      /* 写日志失败不能阻断主流程 */
    }
    return entry
  }

  info(scope: LogScope, msg: string, data?: Record<string, unknown>): DiagnosticEntry {
    return this.record('info', scope, msg, data)
  }

  warn(scope: LogScope, msg: string, data?: Record<string, unknown>): DiagnosticEntry {
    return this.record('warn', scope, msg, data)
  }

  error(scope: LogScope, msg: string, data?: Record<string, unknown>): DiagnosticEntry {
    return this.record('error', scope, msg, data)
  }

  recent(limit = 80): DiagnosticEntry[] {
    return this.entries.slice(-Math.max(1, limit))
  }
}

export interface MissingFileItem {
  paperId: string
  title: string
  hash: string
  role: string
}

export interface FileAuditReport {
  checkedAt: string
  papers: number
  referencedFiles: number
  presentLocal: number
  missingLocal: MissingFileItem[]
}

/** 核对数据库引用的 PDF 是否都在本机磁盘/存储里（不触发云端下载） */
export function auditLibraryFiles(library: Pick<Library, 'listPapers'>, exists: (hash: string) => boolean, now: () => string = () => new Date().toISOString()): FileAuditReport {
  const papers = library.listPapers()
  const seen = new Set<string>()
  let presentLocal = 0
  const missingLocal: MissingFileItem[] = []
  for (const p of papers) {
    for (const f of p.files) {
      if (!seen.has(f.hash)) {
        seen.add(f.hash)
        if (exists(f.hash)) presentLocal++
        else missingLocal.push({ paperId: p.id, title: p.title, hash: f.hash, role: f.role })
      } else if (!exists(f.hash)) {
        missingLocal.push({ paperId: p.id, title: p.title, hash: f.hash, role: f.role })
      }
    }
  }
  return {
    checkedAt: now(),
    papers: papers.length,
    referencedFiles: seen.size,
    presentLocal,
    missingLocal
  }
}

export interface SyncDeviceHealth {
  id: string
  name: string
  platform: string
  lastSyncAt?: string
  cloudSeq: number
  cloudSnapSeq: number
  localCursor: number
  behindSegments: number
  hasGap: boolean
}

export interface SyncHealthReport {
  checkedAt: string
  status: 'ok' | 'warn' | 'error'
  libraryId: string | null
  encrypted: boolean
  writer: string
  localSeq: number
  localSnapSeq: number
  pendingOutbox: number
  devices: SyncDeviceHealth[]
  issues: string[]
}

export interface AutoBackupInfo {
  at: string
  count: number
  dir: string
}

export interface DiagnosticsSummary {
  fileAudit: FileAuditReport
  autoBackup: AutoBackupInfo | null
  recentLogs: DiagnosticEntry[]
}

export function formatDiagnosticReport(input: {
  generatedAt?: string
  version: string
  platform: string
  dataDir: string
  library: { papers: number; trash: number; folders: number; annotations: number; indexedFiles?: number }
  sync: {
    state: string
    encrypted: boolean
    lastSync?: string
    error?: string
    kind?: string
    endpoint?: string
  }
  health?: SyncHealthReport | null
  fileAudit: FileAuditReport
  autoBackup?: AutoBackupInfo | null
  logs: DiagnosticEntry[]
}): string {
  const lines: string[] = [
    '# Flax 诊断报告',
    '',
    `- 生成时间：${input.generatedAt ?? new Date().toISOString()}`,
    `- 版本：${input.version}`,
    `- 平台：${input.platform}`,
    `- 资料路径：${redactSecrets(input.dataDir)}`,
    '',
    '## 文献库与本地文件',
    `- 论文：${input.library.papers} 篇（废纸篓 ${input.library.trash} 篇，文件夹 ${input.library.folders} 个，批注 ${input.library.annotations} 条${input.library.indexedFiles !== undefined ? `，已建全文索引 ${input.library.indexedFiles} 个 PDF` : ''}）`,
    `- 本地 PDF 检查：共引用 ${input.fileAudit.referencedFiles} 个文件，本机已有 ${input.fileAudit.presentLocal} 个，未在本机 ${input.fileAudit.missingLocal.length} 项`
  ]
  if (input.autoBackup) {
    lines.push(`- 自动轻备份：最近于 ${input.autoBackup.at}（保留 ${input.autoBackup.count} 份，目录 ${redactSecrets(input.autoBackup.dir)}）`)
  } else {
    lines.push('- 自动轻备份：暂无')
  }
  if (input.fileAudit.missingLocal.length > 0) {
    lines.push('- 未在本机的 PDF（前 10 项）：')
    for (const m of input.fileAudit.missingLocal.slice(0, 10)) {
      lines.push(`  - ${m.title} [${m.role}] (${m.hash.slice(0, 12)})`)
    }
  }

  lines.push('', '## 同步状态')
  lines.push(`- 状态：${input.sync.state}${input.sync.encrypted ? '（已端到端加密）' : ''}`)
  if (input.sync.kind) lines.push(`- 后端：${input.sync.kind}${input.sync.endpoint ? ` · ${redactSecrets(input.sync.endpoint)}` : ''}`)
  if (input.sync.lastSync) lines.push(`- 上次成功同步：${input.sync.lastSync}`)
  if (input.sync.error) lines.push(`- 最近错误：${redactSecrets(input.sync.error)}`)

  if (input.health) {
    const h = input.health
    lines.push(`- 健康度：${h.status} · writer=${h.writer} · seq=${h.localSeq} · snapSeq=${h.localSnapSeq} · 待上传=${h.pendingOutbox}`)
    if (h.issues.length) {
      lines.push('- 发现的问题：')
      for (const issue of h.issues) lines.push(`  - ${redactSecrets(issue)}`)
    }
    if (h.devices.length) {
      lines.push('- 远端设备游标：')
      for (const d of h.devices) {
        lines.push(`  - ${d.name || d.id} (${d.platform}): localCursor=${d.localCursor}, cloudSeq=${d.cloudSeq}, snap=${d.cloudSnapSeq}, 落后=${d.behindSegments}${d.hasGap ? ' [有缺段]' : ''}`)
      }
    }
  }

  lines.push('', `## 最近日志（${input.logs.length} 条）`)
  for (const e of input.logs) {
    const extra = e.data ? ` ${JSON.stringify(e.data)}` : ''
    lines.push(`- [${e.at}] [${e.level}] [${e.scope}] ${e.msg}${extra}`)
  }
  return redactSecrets(lines.join('\n')) + '\n'
}
