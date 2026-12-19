// 设置 › 同步：选同步的地方（坚果云、别的 WebDAV、本地文件夹），查看和修改已保存的连接配置，设同步密码，看同步状态。
// 两步：先填连接信息并检查那里是不是已经有 Flax 的同步库；有就输入当时的同步密码加入（修改原库配置时沿用已保存密钥），没有就新建并设同步密码。
import { useEffect, useState } from 'react'
import { plainHttp, PLAIN_HTTP_HINT } from '@flax/core'
import type { Locale, SyncConnect, SyncHealthReport, SyncStatus } from '../../../shared/api'
import { useL, useLocale } from '../lib/i18n'
import { api } from '../lib/library'
import { isWeb, keychainName } from '../lib/platform'
import { Icon, Spinner } from './Icon'

const JIANGUOYUN = 'https://dav.jianguoyun.com/dav/'
type Kind = 'jianguoyun' | 'webdav' | 'folder'
type SyncConfig = NonNullable<SyncStatus['config']>

const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

function ago(iso: string, locale: Locale, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (s < 60) return locale === 'en' ? 'just now' : '刚刚'
  if (s < 3600) return locale === 'en' ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 60)} 分钟前`
  const d = new Date(iso)
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
  const sameDay = new Date(now).toDateString() === d.toDateString()
  if (locale === 'en') {
    return sameDay ? `Today ${time}` : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${time}`
  }
  return sameDay ? `今天 ${time}` : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${time}`
}

function kindLabel(c: SyncConfig, l: ReturnType<typeof useL>): string {
  if (c.kind === 'folder') return l('本地文件夹', 'Local Folder')
  return c.url.startsWith(JIANGUOYUN) ? l('坚果云（WebDAV）', 'Nutstore (WebDAV)') : 'WebDAV'
}

function initialKind(c?: SyncConfig): Kind {
  if (!c) return 'jianguoyun'
  if (c.kind === 'folder') return 'folder'
  return c.url.startsWith(JIANGUOYUN) ? 'jianguoyun' : 'webdav'
}

export function SyncSettings() {
  const l = useL()
  const { locale } = useLocale()
  const [st, setSt] = useState<SyncStatus | null>(null)
  const [setting, setSetting] = useState(false)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [health, setHealth] = useState<SyncHealthReport | null>(null)
  const [error, setError] = useState('')
  const [, setNow] = useState(0)
  useEffect(() => {
    void api.sync.status().then(setSt)
    const off = api.sync.onStatus(setSt)
    // "N 分钟前"跟着走
    const t = setInterval(() => setNow((n) => n + 1), 30_000)
    return () => {
      off()
      clearInterval(t)
    }
  }, [])
  if (!st) return null

  const now = async () => {
    setError('')
    setBusy(true)
    try {
      await api.sync.syncNow()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const inspect = async () => {
    setError('')
    setChecking(true)
    try {
      setHealth(await api.sync.inspect())
    } catch (e) {
      setError(errText(e))
    } finally {
      setChecking(false)
    }
  }

  const reconcile = async () => {
    setError('')
    setBusy(true)
    try {
      await api.sync.reconcile()
      setHealth(await api.sync.inspect().catch(() => null))
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const line = (): React.ReactNode => {
    if (st.state === 'syncing') return <><Spinner />{l('正在同步…', 'Syncing…')}</>
    if (st.state === 'error') return <span className="ai-error">{st.error ?? l('同步出错了', 'Sync error')}</span>
    const parts = [st.lastSync ? l(`上次同步：${ago(st.lastSync, locale)}`, `Last synced: ${ago(st.lastSync, locale)}`) : l('还没同步过', 'Not synced yet')]
    if (st.files?.left) parts.push(l(`还有 ${st.files.left} 个 PDF 在传`, `${st.files.left} PDF(s) transferring`))
    return parts.join(' · ')
  }

  return (
    <section className="tray settings" aria-labelledby="h-sync">
      <div className="tray-h">
        <h2 id="h-sync" className="lbl" style={{ margin: 0 }}>{l('同步', 'Sync')}</h2>
        <p className="hint" style={{ margin: 0 }}>{l('在几台电脑之间同步论文、批注、笔记和 PDF。数据存在你自己的坚果云或文件夹里。', 'Sync papers, annotations, notes, and PDFs across devices using your own WebDAV server or shared folder.')}</p>
      </div>
      <div className="card">
        {st.config ? (
          editing ? (
            <SyncForm
              key={`${st.config.kind}:${st.config.kind === 'webdav' ? `${st.config.url}:${st.config.username}:${st.config.folder}` : st.config.path}`}
              canEncrypt={st.canEncrypt}
              initial={st.config}
              onDone={() => setEditing(false)}
            />
          ) : (
            <>
              <div className="settings-row">
                <span className="rt">
                  <b>{kindLabel(st.config, l)}</b>
                  <small role="status">{error ? <span className="ai-error">{error}</span> : line()}</small>
                </span>
                <button type="button" className="btn btn-s" disabled={busy || st.state === 'syncing'} onClick={() => void now()}>{l('立即同步', 'Sync Now')}</button>
                <button type="button" className="btn btn-s" disabled={checking || busy} onClick={() => void inspect()}>{checking ? <Spinner /> : l('检查状态', 'Check Health')}</button>
                <button type="button" className="btn btn-s" disabled={busy || st.state === 'syncing'} onClick={() => void reconcile()} title={l('清掉本地远端游标后重新比对并拉取缺失记录（不删任何本地数据）', 'Reset local remote cursors, re-compare, and pull missing records without deleting local data')}>{l('重新校验', 'Reconcile')}</button>
                <button type="button" className="btn btn-s" onClick={() => { setError(''); setEditing(true) }}>{l('修改…', 'Edit…')}</button>
                <button type="button" className="btn btn-s" onClick={() => { setError(''); setEditing(false); setHealth(null); void api.sync.disconnect() }}>{l('停用', 'Disconnect')}</button>
              </div>
              {health && (
                <div className="settings-row sync-health">
                  <div className="sync-health-head">
                    <b>{health.status === 'ok' ? l('同步健康', 'Sync Healthy') : health.status === 'warn' ? l('存在待处理项', 'Pending Items') : l('发现同步异常', 'Sync Issue Detected')}</b>
                    <span className="hint">seq={health.localSeq} · snap={health.localSnapSeq} · {l(`待传=${health.pendingOutbox}`, `outbox=${health.pendingOutbox}`)}</span>
                  </div>
                  {health.issues.length > 0 && (
                    <ul className="sync-health-issues">
                      {health.issues.map((item, i) => <li key={i}>{item}</li>)}
                    </ul>
                  )}
                  {health.devices.length > 0 && (
                    <div className="sync-health-devs">
                      {health.devices.map((d) => (
                        <div key={d.id} className="sync-health-dev">
                          <span>{d.name} ({d.platform})</span>
                          <span className="hint">{l(`游标 ${d.localCursor} / 云端 ${d.cloudSeq}${d.cloudSnapSeq ? ` (快照 ${d.cloudSnapSeq})` : ''}${d.hasGap ? ' · 有缺段' : ''}`, `cursor ${d.localCursor} / cloud ${d.cloudSeq}${d.cloudSnapSeq ? ` (snap ${d.cloudSnapSeq})` : ''}${d.hasGap ? ' · gap detected' : ''}`)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="settings-row sync-details">
                <dl className="sync-kv">
                  {st.config.kind === 'folder' ? (
                    <div className="sync-kv-row">
                      <dt>{l('文件夹路径', 'Folder Path')}</dt>
                      <dd className="path" title={st.config.path}>{st.config.path}</dd>
                    </div>
                  ) : (
                    <>
                      <div className="sync-kv-row">
                        <dt>{l('服务器地址', 'Server URL')}</dt>
                        <dd className="path" title={st.config.url}>{st.config.url}</dd>
                      </div>
                      <div className="sync-kv-row">
                        <dt>{st.config.url.startsWith(JIANGUOYUN) ? l('坚果云账号', 'Nutstore Account') : l('用户名', 'Username')}</dt>
                        <dd className="path" title={st.config.username}>{st.config.username}</dd>
                      </div>
                      <div className="sync-kv-row">
                        <dt>{l('同步文件夹', 'Sync Folder')}</dt>
                        <dd className="path" title={st.config.folder}>{st.config.folder}</dd>
                      </div>
                      <div className="sync-kv-row">
                        <dt>{st.config.url.startsWith(JIANGUOYUN) ? l('应用密码', 'App Password') : l('密码', 'Password')}</dt>
                        <dd>{st.config.hasPassword !== false ? <span className="sync-saved"><Icon name="done" size={14} />{l('已加密保存', 'Encrypted & saved')}</span> : <span className="hint">{l('未保存', 'Not saved')}</span>}</dd>
                      </div>
                    </>
                  )}
                </dl>
              </div>
              <div className="settings-row">
                <span className="rt">
                  <b>{st.encrypted ? l('已加密', 'Encrypted') : l('没有加密', 'Unencrypted')}</b>
                  <small>{st.encrypted ? l('云端只有加密后的数据，服务商看不到内容；同步密钥已加密保存。在其他设备上开启同步时，输入同一个同步密码。', 'Cloud data is end-to-end encrypted; the host cannot read it. Enter the same sync passphrase on other devices.') : l('云端的数据没有加密。要加密的话，点“修改…”换一个空文件夹重新开启。', 'Cloud data is not encrypted. To enable encryption, click Edit and choose an empty folder.')}</small>
                </span>
              </div>
            </>
          )
        ) : setting ? (
          <SyncForm canEncrypt={st.canEncrypt} onDone={() => setSetting(false)} />
        ) : (
          <div className="settings-row">
            <span className="rt"><b>{l('没有开启', 'Not enabled')}</b><small>{l('可以用坚果云（WebDAV），或者 Dropbox、OneDrive 之类同步盘里的一个文件夹。', 'Use WebDAV (such as Nutstore/Nextcloud) or a folder inside Dropbox, OneDrive, or iCloud Drive.')}</small></span>
            <button type="button" className="btn btn-s btn-p" onClick={() => setSetting(true)}>{l('开启同步…', 'Set Up Sync…')}</button>
          </div>
        )}
      </div>
    </section>
  )
}

function SyncForm({ canEncrypt, initial, onDone }: { canEncrypt: boolean; initial?: SyncConfig; onDone: () => void }) {
  const l = useL()
  const { locale } = useLocale()
  const kc = keychainName(locale)
  const kinds: [Kind, string][] = [['jianguoyun', l('坚果云', 'Nutstore')], ['webdav', l('其他 WebDAV', 'WebDAV')], ['folder', l('本地文件夹', 'Local Folder')]]
  const isEdit = !!initial
  const [kind, setKind] = useState<Kind>(() => initialKind(initial))
  const [url, setUrl] = useState(() => (initial?.kind === 'webdav' && !initial.url.startsWith(JIANGUOYUN) ? initial.url : ''))
  const [username, setUsername] = useState(() => (initial?.kind === 'webdav' ? initial.username : ''))
  const [password, setPassword] = useState('')
  const [changePassword, setChangePassword] = useState(() => !(initial?.kind === 'webdav' && initial.hasPassword !== false))
  const [path, setPath] = useState(() => (initial?.kind === 'folder' ? initial.path : ''))
  /** 服务器上放同步库的文件夹，几台设备要填同一个 */
  const [folder, setFolder] = useState(() => (initial?.kind === 'webdav' ? initial.folder : 'Flax'))
  // 第二步：那里有没有同步库
  const [found, setFound] = useState<{ exists: boolean; encrypted: boolean; sameLibrary?: boolean } | null>(null)
  const [reenterSyncPw, setReenterSyncPw] = useState(false)
  const [encrypt, setEncrypt] = useState(true)
  const [pw1, setPw1] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const conn = (): SyncConnect => {
    if (kind === 'folder') return { kind: 'folder', path }
    return {
      kind: 'webdav',
      url: kind === 'jianguoyun' ? JIANGUOYUN : url.trim(),
      username: username.trim(),
      ...(changePassword || !isEdit ? { password } : {}),
      folder: cleanFolder(folder)
    }
  }
  const hasPass = kind === 'folder' || (!changePassword && isEdit) || !!password
  const step1Ok = kind === 'folder' ? !!path : !!username.trim() && hasPass && !!cleanFolder(folder) && (kind === 'jianguoyun' || /^https?:\/\/.+/.test(url.trim()))

  const step = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const check = () =>
    step(async () => {
      const res = await api.sync.probe(conn())
      setReenterSyncPw(false)
      setFound(res)
    })
  const join = () =>
    step(async () => {
      const keepExisting = found?.encrypted && found.sameLibrary && !reenterSyncPw
      await api.sync.connect(conn(), keepExisting ? undefined : found?.encrypted ? pw1 : null)
      onDone()
    })
  const create = () =>
    step(async () => {
      await api.sync.connect(conn(), encrypt ? pw1 : null)
      onDone()
    })

  if (found) {
    const back = <button type="button" className="btn" disabled={busy} onClick={() => { setFound(null); setPw1(''); setPw2(''); setReenterSyncPw(false); setError('') }}>{l('返回', 'Back')}</button>
    if (found.exists) {
      const keepExisting = found.encrypted && found.sameLibrary && !reenterSyncPw
      const needPw = found.encrypted && !keepExisting
      return (
        <form className="svc-form fields" onSubmit={(e) => { e.preventDefault(); if (!busy && (!needPw || pw1)) void join() }}>
          <span className="hint svc-tip">
            {keepExisting
              ? l('这里还是当前连接的加密同步库，可以直接保存新连接配置并沿用已保存的同步密钥。', 'This matches your currently connected encrypted sync library. You can save the updated connection details using your saved sync key.')
              : found.encrypted
                ? l('这里已经有一个 Flax 同步库。输入当时设置的同步密码，这台电脑的资料会和它合并。', 'An encrypted Flax sync library already exists here. Enter its sync passphrase to merge with this device.')
                : l('这里已经有一个没有加密的 Flax 同步库，开启后这台电脑的资料会和它合并。', 'An unencrypted Flax sync library already exists here. Connecting will merge it with this device.')}
          </span>
          {keepExisting && (
            <div className="field">
              <div className="key-row">
                <span><Icon name="done" size={14} />{l('沿用已保存的同步密钥', 'Keep saved sync key')}</span>
                <button type="button" className="link" onClick={() => setReenterSyncPw(true)}>{l('重新输入同步密码', 'Re-enter passphrase')}</button>
              </div>
            </div>
          )}
          {needPw && (
            <label className="field">
              <span className="field-l">{l('同步密码', 'Sync Passphrase')}</span>
              <input className="input" type="password" autoComplete="off" value={pw1} onChange={(e) => setPw1(e.target.value)} autoFocus />
            </label>
          )}
          <div className="field act-row">
            <button type="submit" className="btn btn-p" disabled={busy || (needPw && !pw1)}>
              {busy ? <Spinner /> : null}
              {busy && needPw ? l('正在验证', 'Verifying') : isEdit ? l('保存配置', 'Save Config') : l('开启同步', 'Enable Sync')}
            </button>
            {back}
            {error && <span className="ai-error" role="status">{error}</span>}
          </div>
        </form>
      )
    }
    const mismatch = encrypt && !!pw2 && pw1 !== pw2
    const ok = !encrypt || (pw1.length >= 8 && pw1 === pw2)
    return (
      <form className="svc-form fields" onSubmit={(e) => { e.preventDefault(); if (!busy && ok) void create() }}>
        <label className="field-check">
          <input type="checkbox" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} />
          <span>{l('加密云端的数据（推荐）', 'Encrypt cloud data (recommended)')}</span>
        </label>
        {encrypt ? (
          <>
            <span className="hint svc-tip">{l('设一个同步密码，云端的数据用它加密，服务商也看不到内容。在其他设备上开启同步时要输入同一个密码。', 'Set a sync passphrase to encrypt cloud data end-to-end. Enter the same passphrase on your other devices.')}<b>{l('忘了密码就打不开云端的数据', 'If you lose it, cloud data cannot be recovered')}</b>{l('，只能从还有资料的电脑重新上传。', ' — you would have to re-upload from an existing device.')}</span>
            <div className="field-pair">
              <label className="field">
                <span className="field-l">{l('同步密码（至少 8 位）', 'Sync passphrase (min 8 chars)')}</span>
                <input className="input" type="password" autoComplete="new-password" value={pw1} onChange={(e) => setPw1(e.target.value)} autoFocus />
              </label>
              <label className="field">
                <span className="field-l">{l('再输一次', 'Confirm passphrase')}</span>
                <input className="input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} aria-invalid={mismatch} />
              </label>
            </div>
            {mismatch && <span className="ai-error svc-tip">{l('两次输入的不一样。', 'Passphrases do not match.')}</span>}
          </>
        ) : (
          <span className="hint svc-tip">{l('不加密时，能登录这个账号的人都能看到你的论文和笔记。', 'Without encryption, anyone with access to this account can read your papers and notes.')}</span>
        )}
        <div className="field act-row">
          <button type="submit" className="btn btn-p" disabled={busy || !ok}>{busy ? <Spinner /> : null}{isEdit ? l('保存并开启', 'Save & Enable') : l('开启同步', 'Enable Sync')}</button>
          {back}
          {error && <span className="ai-error" role="status">{error}</span>}
        </div>
      </form>
    )
  }

  return (
    <form className="svc-form fields" onSubmit={(e) => { e.preventDefault(); if (step1Ok && !busy) void check() }}>
      <div className="field">
        <span className="field-l">{l('同步到', 'Sync target')}</span>
        <div className="seg" role="group" aria-label={l('同步到', 'Sync target')}>
          {kinds.filter(([k]) => !isWeb || k !== 'folder').map(([k, label]) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setError('') }}>{label}</button>
          ))}
        </div>
      </div>
      {kind === 'folder' ? (
        <div className="field">
          <span className="field-l">{l('文件夹', 'Folder')}</span>
          <div className="key-row">
            <span className="path" title={path}>{path || l('还没选', 'Not selected')}</span>
            <button type="button" className="btn btn-s" onClick={() => void api.sync.pickFolder().then((p) => p && setPath(p))}>{l('选择…', 'Choose…')}</button>
          </div>
          <span className="hint">{l('选 Dropbox、OneDrive 或 iCloud 云盘里的一个文件夹，几台电脑选同一个。Flax 会在里面建一个 Flax 文件夹。', 'Pick a folder inside Dropbox, OneDrive, or iCloud Drive and select the same folder on your other devices. Flax will create a Flax subfolder inside it.')}</span>
        </div>
      ) : (
        <>
          {kind === 'webdav' && (
            <label className="field">
              <span className="field-l">{l('服务器地址', 'Server URL')}</span>
              <input className="input" type="url" placeholder={l('例如 https://nas.local:5006/', 'e.g. https://nas.local:5006/')} value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} />
              {plainHttp(url) && <span className="hint">{l(PLAIN_HTTP_HINT, 'HTTP is unencrypted; use HTTPS whenever possible.')}</span>}
            </label>
          )}
          <div className="field-pair">
            <label className="field">
              <span className="field-l">{kind === 'jianguoyun' ? l('坚果云账号（邮箱或手机号）', 'Nutstore account (email or phone)') : l('用户名', 'Username')}</span>
              <input className="input" type="text" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} spellCheck={false} />
            </label>
            <div className="field">
              <span className="field-l">{kind === 'jianguoyun' ? l('应用密码', 'App Password') : l('密码', 'Password')}</span>
              {changePassword ? (
                <input className="input" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} disabled={!canEncrypt} />
              ) : (
                <div className="key-row">
                  <span><Icon name="done" size={14} />{l('已加密保存', 'Encrypted & saved')}</span>
                  <button type="button" className="link" onClick={() => setChangePassword(true)}>{l('更换', 'Replace')}</button>
                </div>
              )}
            </div>
          </div>
          {kind === 'jianguoyun' && <span className="hint svc-tip">{l('应用密码不是登录密码：在坚果云网页版的“账户信息 › 安全选项 › 第三方应用管理”里添加一个应用，就会生成。', 'App password is not your login password: create one in Nutstore Web › Account Info › Security › Third-party Apps.')}</span>}
          <span className="hint svc-tip">{isWeb ? l('密码只保存在服务端，并用服务端密钥加密。', 'Password is stored on your server and encrypted with the server secret.') : l(`密码只保存在这台电脑上，用${kc}加密。`, `Password stays on this device and is encrypted with ${kc}.`)}{!canEncrypt && <span className="ai-error"> {l(`${kc}不可用，暂时不能开启同步。`, `${kc} is unavailable, so sync cannot be enabled right now.`)}</span>}</span>
          <label className="field">
            <span className="field-l">{kind === 'jianguoyun' ? l('坚果云里的文件夹', 'Nutstore folder') : l('服务器上的文件夹', 'Remote folder')}</span>
            <input className="input" type="text" placeholder="Flax" value={folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false} />
            <span className="hint">{l(`几台设备要填同一个。没有的话会自动建；可以写好几层，例如 ${kind === 'jianguoyun' ? '我的坚果云/Flax' : 'Documents/Flax'}。`, `Use the same path on all devices (created automatically if missing), e.g. ${kind === 'jianguoyun' ? '我的坚果云/Flax' : 'Documents/Flax'}.`)}</span>
          </label>
        </>
      )}
      <div className="field act-row">
        <button type="submit" className="btn btn-p" disabled={!step1Ok || busy}>{busy ? <><Spinner />{l('正在连接', 'Connecting')}</> : l('下一步', 'Next')}</button>
        <button type="button" className="btn" disabled={busy} onClick={onDone}>{l('取消', 'Cancel')}</button>
        {error && <span className="ai-error" role="status">{error}</span>}
      </div>
    </form>
  )
}

/** 文件夹名去掉多余的斜杠和空格；"." ".." 这种不认 */
function cleanFolder(s: string): string {
  const parts = s.split(/[\/\\]/).map((x) => x.trim()).filter(Boolean)
  return parts.some((x) => x === '.' || x === '..') ? '' : parts.join('/')
}
