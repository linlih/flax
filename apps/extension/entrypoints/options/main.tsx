// 选项：只有端口。Flax 设置里改了端口，这里也要改成一样的
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../style.css'
import { DEFAULT_PORT, flax, getPort } from '../../utils/flax'
import { t } from '../../utils/i18n'

function Options() {
  const [port, setPort] = useState('')
  const [msg, setMsg] = useState('')
  useEffect(() => void getPort().then((p) => setPort(String(p))), [])
  const apply = async () => {
    const n = Number(port)
    if (!Number.isInteger(n) || n < 1024 || n > 65535) return setMsg(t('端口要是 1024 到 65535 之间的整数', 'Port must be an integer between 1024 and 65535'))
    await browser.storage.local.set({ port: n })
    setMsg(t('已保存，正在连接…', 'Saved. Connecting…'))
    setMsg(await flax.ping().then((r) => t(`已连上 Flax ${r.version}`, `Connected to Flax ${r.version}`), () => t('已保存。现在连不上 Flax：确认它开着，端口和 Flax 设置里的一样。', 'Saved, but could not reach Flax. Make sure Flax is running and the port matches Settings › Browser Extension.')))
  }
  return (
    <main>
      <div className="card">
        <label>
          <b>{t('Flax 的端口', 'Flax Port')}</b>
          <span className="sub">{t(`一般不用改（默认 ${DEFAULT_PORT}）。要和 Flax 设置 › 浏览器插件里的一样。`, `Usually unchanged (default ${DEFAULT_PORT}). Must match Settings › Browser Extension in Flax.`)}</span>
          <span className="actions">
            <input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} onKeyDown={(e) => e.key === 'Enter' && void apply()} aria-label={t('端口', 'Port')} />
            <button type="button" className="primary" onClick={() => void apply()}>{t('保存', 'Save')}</button>
          </span>
        </label>
        {msg && <p className="status">{msg}</p>}
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Options />)
