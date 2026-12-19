// 设置：AI 服务、翻译、外观、同步、数据（资料文件夹、备份）、关于。
// AI 服务可以加好几家，每家填自己的 Key；用哪个模型在对话里选，这里不管。
import { useEffect, useState } from 'react'
import { LANGUAGE_PREFS } from '@flax/core'
import { AI_VENDORS, vendorDisplayName, vendorGroupLabel, vendorOf } from '../../../shared/aiVendors'
import type { AiService, AiStatus, Appearance, DiagnosticsSummary, LanguagePref, UpdateState } from '../../../shared/api'
import { host, serviceName, useAiStatus } from '../lib/ai'
import { setLanguagePref, useL, useLocale } from '../lib/i18n'
import { api } from '../lib/library'
import { filesAppName, isWeb, kbd, keychainName } from '../lib/platform'
import { Icon, Spinner } from './Icon'
import { ConnectorSettings } from './ConnectorSettings'
import { SyncSettings } from './SyncSettings'
import { TranslateSettings } from './TranslateSettings'

const GROUPS = ['国际', '国内', '其他'] as const
type Check = { state: 'checking' } | { state: 'ok'; count: number } | { state: 'error'; message: string } | { state: 'nokey' }

const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

export function SettingsView({ onShortcuts }: { onShortcuts: () => void }) {
  const l = useL()
  const { locale } = useLocale()
  const status = useAiStatus()
  const [editing, setEditing] = useState<string | null>(null) // 服务 id，或 'new'
  const [checks, setChecks] = useState<Record<string, Check>>({})

  const check = async (s: AiService, refresh = false) => {
    if (!s.hasKey && !vendorOf(s.vendor)?.keyOptional) return setChecks((c) => ({ ...c, [s.id]: { state: 'nokey' } }))
    setChecks((c) => ({ ...c, [s.id]: { state: 'checking' } }))
    const r = await api.ai.models(s.id, refresh)
    setChecks((c) => ({ ...c, [s.id]: r.ok ? { state: 'ok', count: r.models.length } : { state: 'error', message: r.message } }))
  }

  // 打开设置时检查每个服务连不连得上（列模型不花钱）
  const ids = status?.services.map((s) => `${s.id}:${s.hasKey}:${s.baseUrl}`).join(',')
  useEffect(() => {
    status?.services.forEach((s) => void check(s))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids])

  if (!status) return <div className="settings-page" />
  const adding = editing === 'new' || status.services.length === 0

  return (
    <div className="settings-page">
    <section className="tray settings" aria-labelledby="h-ai">
      <div className="tray-h">
        <h2 id="h-ai" className="lbl" style={{ margin: 0 }}>{l('AI 服务', 'AI Services')}</h2>
        <p className="hint" style={{ margin: 0 }}>{l('可以加好几家，用哪个模型在对话里选。', 'Add multiple providers and pick the model right inside any chat.')}</p>
      </div>

      <div className="card svc-list">
        {status.services.map((s) =>
          editing === s.id ? (
            <ServiceForm key={s.id} status={status} service={s} onDone={(id) => { setEditing(null); if (id) void check({ ...s, hasKey: true }, true) }} />
          ) : (
            <div key={s.id} className="svc-row">
              <div className="svc-main">
                <span className="svc-name">{serviceName(s)}</span>
                <span className="hint">{s.baseUrl ? host(s.baseUrl) : s.vendor === 'anthropic' ? 'api.anthropic.com' : host(vendorOf(s.vendor)?.baseUrl ?? '')}</span>
              </div>
              <CheckLabel check={checks[s.id]} onRetry={() => void check(s, true)} />
              <button type="button" className="link" onClick={() => setEditing(s.id)}>{l('编辑', 'Edit')}</button>
            </div>
          )
        )}
        {adding ? (
          <ServiceForm status={status} onDone={() => setEditing(null)} cancelable={status.services.length > 0} />
        ) : (
          <button type="button" className="svc-add" onClick={() => setEditing('new')}><Icon name="plus" size={16} />{l('添加服务', 'Add provider')}</button>
        )}
      </div>
      <p className="hint settings-note">
        {isWeb ? l('Key 只保存在服务端，并用服务端密钥加密。', 'Keys stay on your server and are encrypted with the server secret.') : l(`Key 只保存在这台电脑上，用${keychainName(locale)}加密。`, `Keys stay on this device and are encrypted with ${keychainName(locale)}.`)}
        {!status.canEncrypt && <span className="ai-error"> {l(`${keychainName(locale)}不可用，暂时不能保存 Key。`, `${keychainName(locale)} is unavailable, so keys cannot be saved right now.`)}</span>}
      </p>
    </section>
    <TranslateSettings status={status} />
    <AppearanceSection />
    <SyncSettings />
    {!isWeb && <ConnectorSettings />}
    {!isWeb && <DataSection />}
    <AboutSection onShortcuts={onShortcuts} />
    </div>
  )
}

function AppearanceSection() {
  const l = useL()
  const [look, setLook] = useState<Appearance | null>(null)
  const [lang, setLang] = useState<LanguagePref>('system')
  useEffect(() => {
    if (!isWeb) void api.appearance().then(setLook)
    void api.language().then(setLang)
  }, [])
  const looks: [Appearance, string][] = [['system', l('跟随系统', 'System')], ['light', l('浅色', 'Light')], ['dark', l('深色', 'Dark')]]
  const langs: [LanguagePref, string][] = LANGUAGE_PREFS.map((p) => [p, p === 'system' ? l('跟随系统', 'System') : p === 'en' ? 'English' : '简体中文'])
  return (
    <section className="tray settings" aria-labelledby="h-look">
      <div className="tray-h"><h2 id="h-look" className="lbl" style={{ margin: 0 }}>{isWeb ? l('语言与外观', 'Language') : l('外观与语言', 'Appearance & Language')}</h2></div>
      <div className="card">
        {!isWeb && (
          <div className="settings-row">
            <span className="rt"><b>{l('主题', 'Theme')}</b><small>{l('深色时，阅读器里的 PDF 页面也换成深色', 'Also inverts PDF pages to dark mode in the reader')}</small></span>
            <div className="seg" role="group" aria-label={l('主题', 'Theme')}>
              {looks.map(([v, label]) => (
                <button key={v} type="button" aria-pressed={look === v} onClick={() => { setLook(v); void api.setAppearance(v) }}>{label}</button>
              ))}
            </div>
          </div>
        )}
        <div className="settings-row">
          <span className="rt"><b>{l('界面语言', 'Language')}</b><small>{l('切换界面和原生菜单语言', 'Switch interface and native menu language')}</small></span>
          <div className="seg" role="group" aria-label={l('界面语言', 'Language')}>
            {langs.map(([v, label]) => (
              <button key={v} type="button" aria-pressed={lang === v} onClick={() => { setLang(v); void setLanguagePref(v) }}>{label}</button>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function DataSection() {
  const l = useL()
  const { locale } = useLocale()
  const [dir, setDir] = useState('')
  const [restoreError, setRestoreError] = useState('')
  const [moveError, setMoveError] = useState('')
  const [diag, setDiag] = useState<DiagnosticsSummary | null>(null)
  const [snapBusy, setSnapBusy] = useState(false)
  const [snapError, setSnapError] = useState('')
  const [backup, setBackup] = useState<{ state: 'busy' } | { state: 'done'; path: string } | { state: 'error'; message: string } | null>(null)
  useEffect(() => {
    void api.info().then((i) => setDir(i.dataDir))
    void api.diagnostics.summary().then(setDiag).catch(() => {})
  }, [])
  const runAutoSnap = async () => {
    setSnapError('')
    setSnapBusy(true)
    try {
      const info = await api.diagnostics.runAutoBackup()
      setDiag((d) => (d ? { ...d, autoBackup: info } : d))
    } catch (e) {
      setSnapError(errText(e))
    } finally {
      setSnapBusy(false)
    }
  }
  const run = async () => {
    setBackup({ state: 'busy' })
    try {
      const path = await api.backup()
      setBackup(path ? { state: 'done', path } : null)
    } catch (e) {
      setBackup({ state: 'error', message: errText(e) })
    }
  }
  return (
    <section className="tray settings" aria-labelledby="h-data">
      <div className="tray-h">
        <h2 id="h-data" className="lbl" style={{ margin: 0 }}>{l('数据', 'Data')}</h2>
        <p className="hint" style={{ margin: 0 }}>{l('论文、批注、笔记都存在这台电脑上：PDF 原样保存，笔记是普通 Markdown 文件。', 'Papers, annotations, and notes live locally on this device: PDFs stay untouched and notes are plain Markdown files.')}</p>
      </div>
      <div className="card">
        <div className="settings-row">
          <span className="rt">
            <b>{l('资料文件夹', 'Library folder')}</b>
            <small className="path" title={dir}>{dir}</small>
            {moveError && <small className="ai-error">{moveError}</small>}
          </span>
          <button type="button" className="btn btn-s" onClick={() => void api.showData()}>{l(`在${filesAppName(locale)}中显示`, `Show in ${filesAppName(locale)}`)}</button>
          <button type="button" className="btn btn-s" onClick={() => { setMoveError(''); void api.moveData().catch((e: unknown) => setMoveError(errText(e))) }}>{l('更改…', 'Change…')}</button>
        </div>
        <div className="settings-row">
          <span className="rt">
            <b>{l('备份', 'Backup')}</b>
            <small>
              {backup?.state === 'done' ? <>{l('已备份到', 'Backed up to')} {backup.path}</> : backup?.state === 'error' ? <span className="ai-error">{backup.message}</span> : l('复制一份完整的资料库到你选的位置，比如移动硬盘。API Key 不会备份。', 'Copy your entire library to a chosen location such as an external drive. API keys are never backed up.')}
            </small>
          </span>
          <button type="button" className="btn btn-s" disabled={backup?.state === 'busy'} onClick={() => void run()}>{backup?.state === 'busy' ? <><Spinner />{l('正在备份', 'Backing up')}</> : l('备份…', 'Back Up…')}</button>
        </div>
        <div className="settings-row">
          <span className="rt">
            <b>{l('从备份恢复', 'Restore from backup')}</b>
            <small>{restoreError ? <span className="ai-error">{restoreError}</span> : l('用备份替换现在的资料库。现在的资料会先挪到旁边的文件夹，不会删除。', 'Replace the current library with a backup. Existing data is moved aside rather than deleted.')}</small>
          </span>
          <button type="button" className="btn btn-s" onClick={() => { setRestoreError(''); void api.restore().catch((e: unknown) => setRestoreError(errText(e))) }}>{l('恢复…', 'Restore…')}</button>
        </div>
        <div className="settings-row">
          <span className="rt">
            <b>{l('自动轻备份', 'Auto snapshots')}</b>
            <small>
              {snapError ? <span className="ai-error">{snapError}</span> : diag?.autoBackup ? l(`最近：${diag.autoBackup.at.replace('T', ' ').slice(0, 16)} · 保留 ${diag.autoBackup.count} 份（仅数据库与笔记，已校验）`, `Latest: ${diag.autoBackup.at.replace('T', ' ').slice(0, 16)} · ${diag.autoBackup.count} kept (DB & notes only, verified)`) : l('定期自动保存数据库与笔记快照（不含大体积 PDF），保留最近 5 份。', 'Automatically snapshot database and notes (excluding large PDFs), keeping the latest 5.')}
            </small>
          </span>
          <button type="button" className="btn btn-s" disabled={snapBusy} onClick={() => void runAutoSnap()}>{snapBusy ? <><Spinner />{l('正在快照', 'Snapshotting')}</> : l('立即快照', 'Snapshot Now')}</button>
        </div>
      </div>
    </section>
  )
}

function updateText(u: UpdateState, l: ReturnType<typeof useL>): string | null {
  if (u.kind === 'checking') return l('正在检查更新…', 'Checking for updates…')
  if (u.kind === 'latest') return l('已经是最新版本', 'You are up to date')
  if (u.kind === 'available') return l(`发现新版本 ${u.version}`, `Update available: ${u.version}`)
  if (u.kind === 'downloading') return l(`正在下载 ${u.version}${u.percent !== undefined ? `（${u.percent}%）` : ''}`, `Downloading ${u.version}${u.percent !== undefined ? ` (${u.percent}%)` : ''}`)
  if (u.kind === 'ready') return l(`${u.version} 已经下载好，正在重启…`, `${u.version} downloaded, restarting…`)
  if (u.kind === 'error') return l(`检查更新失败：${u.message}`, `Update check failed: ${u.message}`)
  if (u.kind === 'dev') return l('开发版不检查更新', 'Updates disabled in dev build')
  return null
}

function AboutSection({ onShortcuts }: { onShortcuts: () => void }) {
  const l = useL()
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<UpdateState>({ kind: 'idle' })
  const [diag, setDiag] = useState<DiagnosticsSummary | null>(null)
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagMsg, setDiagMsg] = useState('')
  useEffect(() => {
    void api.info().then((i) => setVersion(i.version))
    void api.update.state().then(setUpdate)
    void api.diagnostics.summary().then(setDiag).catch(() => {})
    return api.update.onState(setUpdate)
  }, [])
  const exportDiag = async () => {
    setDiagMsg('')
    setDiagBusy(true)
    try {
      const r = await api.diagnostics.exportReport()
      setDiagMsg(r.savedPath ? l(`已保存：${r.savedPath}`, `Saved: ${r.savedPath}`) : isWeb ? l('已下载诊断报告', 'Diagnostics report downloaded') : '')
    } catch (e) {
      setDiagMsg(l(`导出失败：${errText(e)}`, `Export failed: ${errText(e)}`))
    } finally {
      setDiagBusy(false)
    }
  }
  const auditText = diag
    ? l(`PDF 检查：${diag.fileAudit.presentLocal}/${diag.fileAudit.referencedFiles} 本机可用${diag.fileAudit.missingLocal.length ? `（${diag.fileAudit.missingLocal.length} 项未在本机）` : ''} · 日志 ${diag.recentLogs.length} 条`, `PDF audit: ${diag.fileAudit.presentLocal}/${diag.fileAudit.referencedFiles} local${diag.fileAudit.missingLocal.length ? ` (${diag.fileAudit.missingLocal.length} missing)` : ''} · ${diag.recentLogs.length} log entries`)
    : l('导出脱敏后的同步状态、文件核对与最近日志（不含密钥和正文）。', 'Export sanitized sync status, file audit, and recent logs (no keys or paper text).')
  return (
    <section className="tray settings" aria-labelledby="h-about">
      <div className="tray-h"><h2 id="h-about" className="lbl" style={{ margin: 0 }}>{l('关于', 'About')}</h2></div>
      <div className="card">
        <div className="settings-row">
          <span className="rt"><b>Flax {version}</b><small>{updateText(update, l) ?? l('开源软件，AGPL-3.0 许可', 'Open source, licensed under AGPL-3.0')}</small></span>
          {isWeb ? null : update.kind === 'available' ? (
            <button type="button" className="btn btn-s btn-p" onClick={() => void api.update.install()}>{l('立即更新', 'Install Update')}</button>
          ) : (
            <button type="button" className="btn btn-s" disabled={update.kind === 'checking' || update.kind === 'downloading'} onClick={() => void api.update.check()}>{l('检查更新', 'Check for Updates')}</button>
          )}
        </div>
        <div className="settings-row">
          <span className="rt"><b>{l('诊断报告与文件检查', 'Diagnostics & File Audit')}</b><small>{diagMsg || auditText}</small></span>
          <button type="button" className="btn btn-s" disabled={diagBusy} onClick={() => void exportDiag()}>{diagBusy ? <><Spinner />{l('生成中', 'Generating')}</> : l('导出诊断…', 'Export Diagnostics…')}</button>
        </div>
        <div className="settings-row">
          <span className="rt"><b>{l('键盘快捷键', 'Keyboard Shortcuts')}</b><small>{l(`${kbd('⌘/')} 随时打开`, `Press ${kbd('⌘/')} anytime`)}</small></span>
          <button type="button" className="btn btn-s" onClick={onShortcuts}>{l('查看', 'View')}</button>
        </div>
      </div>
    </section>
  )
}

function CheckLabel({ check, onRetry }: { check?: Check; onRetry: () => void }) {
  const l = useL()
  if (!check) return <span className="svc-state" />
  if (check.state === 'checking') return <span className="svc-state hint"><Spinner />{l('检查中', 'Checking')}</span>
  if (check.state === 'ok') return <span className="svc-state ok"><Icon name="done" size={14} />{l(`已连接 · ${check.count} 个模型`, `Connected · ${check.count} models`)}</span>
  if (check.state === 'nokey') return <span className="svc-state ai-error">{l('还没有填 Key', 'No API key')}</span>
  return (
    <span className="svc-state ai-error" title={check.message}>
      {l('连不上', 'Unreachable')}<button type="button" className="link" onClick={onRetry}>{l('重试', 'Retry')}</button>
    </span>
  )
}

/** 添加或编辑一个服务 */
function ServiceForm({ status, service, onDone, cancelable = true }: { status: AiStatus; service?: AiService; onDone: (savedId?: string) => void; cancelable?: boolean }) {
  const l = useL()
  const { locale } = useLocale()
  const taken = new Set(status.services.filter((s) => s.vendor !== 'custom').map((s) => s.vendor))
  const firstFree = AI_VENDORS.find((v) => !taken.has(v.id))?.id ?? 'custom'
  const [vendorId, setVendorId] = useState(service?.vendor ?? firstFree)
  const [name, setName] = useState(service?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(service?.baseUrl ?? '')
  const [key, setKey] = useState('')
  const [changeKey, setChangeKey] = useState(!service?.hasKey)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const vendor = vendorOf(vendorId)!

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const id = await api.ai.saveService({ id: service?.id, vendor: vendorId, name, baseUrl }, key.trim() ? key.trim() : undefined)
      onDone(id)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    if (!service) return
    await api.ai.removeService(service.id)
    onDone()
  }
  const canSave = !busy && (vendorId !== 'custom' || /^https?:\/\/.+/.test(baseUrl)) && (!!service || !!key.trim() || !!vendor.keyOptional)

  return (
    <form className="svc-form fields" onSubmit={(e) => { e.preventDefault(); if (canSave) void save() }}>
      {service ? (
        <div className="svc-form-h"><span className="svc-name">{serviceName(service)}</span></div>
      ) : (
        <label className="field">
          <span className="field-l">{l('服务', 'Provider')}</span>
          <select className="input" value={vendorId} onChange={(e) => { setVendorId(e.target.value); setBaseUrl(''); setName('') }}>
            {GROUPS.map((g) => (
              <optgroup key={g} label={vendorGroupLabel(g, locale)}>
                {AI_VENDORS.filter((v) => v.group === g).map((v) => (
                  <option key={v.id} value={v.id} disabled={taken.has(v.id)}>{vendorDisplayName(v, locale)}{taken.has(v.id) ? l('（已添加）', ' (added)') : ''}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      )}

      {vendorId === 'custom' && (
        <div className="field-pair">
          <label className="field">
            <span className="field-l">{l('服务地址', 'Base URL')}</span>
            <input className="input" type="url" placeholder={l('例如 http://localhost:8000/v1', 'e.g. http://localhost:8000/v1')} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value.trim())} spellCheck={false} />
          </label>
          <label className="field">
            <span className="field-l">{l('名字（可选）', 'Name (optional)')}</span>
            <input className="input" type="text" placeholder={l('例如 本机模型', 'e.g. Local LLM')} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        </div>
      )}
      {vendorId === 'custom' && <span className="hint svc-tip">{l('任何兼容 OpenAI 接口的服务，包括在这台电脑或局域网里运行的模型。', 'Any OpenAI-compatible API endpoint, including local or LAN models.')}</span>}

      <div className="field">
        <span className="field-l">API Key{vendor.keyOptional ? l('（没有可以不填）', ' (optional)') : ''}</span>
        {changeKey ? (
          <input className="input" type="password" autoComplete="off" placeholder={l(`${vendorDisplayName(vendor, locale)} 的 API Key`, `${vendorDisplayName(vendor, locale)} API Key`)} value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} disabled={!status.canEncrypt} autoFocus={!!service} />
        ) : (
          <div className="key-row">
            <span><Icon name="done" size={14} />{l('已加密保存', 'Encrypted & saved')}</span>
            <button type="button" className="link" onClick={() => setChangeKey(true)}>{l('更换', 'Replace')}</button>
          </div>
        )}
      </div>

      {vendorId !== 'custom' && (
        <details className="field adv" open={baseUrl ? true : undefined}>
          <summary className="field-l">{l('服务地址（走代理时才需要改）', 'Base URL (only needed for a proxy)')}</summary>
          <input className="input" type="url" placeholder={vendor.baseUrl || 'https://api.anthropic.com'} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value.trim())} spellCheck={false} />
        </details>
      )}

      <div className="field act-row">
        <button type="submit" className="btn btn-p" disabled={!canSave}>{busy ? <Spinner /> : null}{service ? l('保存', 'Save') : l('添加', 'Add')}</button>
        {cancelable && <button type="button" className="btn" onClick={() => onDone()}>{l('取消', 'Cancel')}</button>}
        {error && <span className="ai-error" role="status">{error}</span>}
        {service && <button type="button" className="link danger svc-remove" onClick={() => void remove()}>{l('删除这个服务', 'Remove provider')}</button>}
      </div>
    </form>
  )
}
