// 网页版入口：先装好 window.api（界面代码加载时就要读 window.api.platform），确认服务端鉴权后加载桌面 UI。
import { StrictMode, useState, type FormEvent } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import '@flax/ui/tokens.css'
import './web.css'
import { api, connectEvents, disconnectEvents, onUnauthorized } from './api'

window.api = api
document.documentElement.classList.add('os-web')

function LoginGate({ onOk }: { onOk: () => void }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!password || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? '口令不对')
        return
      }
      onOk()
    } catch {
      setError('连不上 Flax 服务端，请检查网络或服务是否运行。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="web-login-wrap">
      <div className="web-login-tray">
        <div className="web-login-head">
          <img src="/icon.png" alt="Flax" width={28} height={28} className="web-login-icon" />
          <div>
            <h1 className="web-login-title">Flax</h1>
            <p className="web-login-sub">输入访问口令以打开你的文献库</p>
          </div>
        </div>
        <form className="web-login-card" onSubmit={(e) => void submit(e)}>
          <label className="web-login-label">
            <span>访问口令</span>
            <input
              className="web-login-input"
              type="password"
              autoFocus
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入服务端设置的口令"
            />
          </label>
          {error && (
            <p className="web-login-err" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="web-login-btn" disabled={!password || busy}>
            {busy ? '正在验证…' : '进入文献库'}
          </button>
        </form>
      </div>
    </main>
  )
}

function renderMessage(root: Root, text: string): void {
  root.render(
    <div className="web-problem">
      <p>{text}</p>
    </div>
  )
}

async function mountApp(root: Root): Promise<void> {
  connectEvents()
  const { App } = await import('./app')
  root.render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

function renderLogin(root: Root): void {
  disconnectEvents()
  root.render(
    <StrictMode>
      <LoginGate onOk={() => void mountApp(root)} />
    </StrictMode>
  )
}

async function start(): Promise<void> {
  const root = createRoot(document.getElementById('root')!)
  onUnauthorized(() => renderLogin(root))
  try {
    const res = await fetch('/api/auth', { credentials: 'same-origin' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const auth = (await res.json()) as { required: boolean; authenticated: boolean }
    if (auth.required && !auth.authenticated) {
      renderLogin(root)
      return
    }
    await mountApp(root)
  } catch (e) {
    renderMessage(root, `连不上 Flax 服务端：${e instanceof Error ? e.message : String(e)}`)
  }
}

void start()
