// 发现新版本时问用户：显示版本号和发布说明，"稍后"或"立即更新"。
// 点了立即更新就在这里显示下载进度，下好后应用自己重启安装；下载时可以先把这个框收起来。
import { useEffect } from 'react'
import type { UpdateState } from '../../../shared/api'
import { useL } from '../lib/i18n'
import { api } from '../lib/library'

export function UpdateSheet({ state, version, onClose }: { state: UpdateState; version: string; onClose: () => void }) {
  const L = useL()
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && state.kind !== 'ready' && (e.stopPropagation(), onClose())
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose, state.kind])

  // 发布说明第一行是 "Flax 0.1.4" 这样的标题，上面已经写了版本号
  const notes = state.kind === 'available' ? (state.notes ?? '').replace(/^Flax \S+\n?/, '').trim() : ''
  return (
    <div className="scrim">
      <div className="sheet update-sheet" role="dialog" aria-modal="true" aria-labelledby="upd-h">
        <div className="tray-h">
          <span className="lbl">{L('软件更新', 'Software Update')}</span>
          <h2 id="upd-h" className="sheet-h">
            {state.kind === 'error' ? L('更新没有完成', 'Update could not finish') : L(`Flax ${'version' in state ? state.version : ''} 可以更新了`, `Flax ${'version' in state ? state.version : ''} is ready`)}
          </h2>
        </div>
        {state.kind === 'available' && (
          <>
            <p className="hint" style={{ margin: '0 8px' }}>{L(`你现在用的是 ${version}。`, `You are currently using ${version}.`)}</p>
            {notes && <div className="card update-notes">{notes}</div>}
            <div className="sheet-actions">
              <button type="button" className="btn" onClick={onClose}>{L('稍后', 'Later')}</button>
              <button type="button" className="btn btn-p" autoFocus onClick={() => void api.update.install()}>{L('立即更新', 'Update Now')}</button>
            </div>
          </>
        )}
        {state.kind === 'downloading' && (
          <>
            <div className="update-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.percent ?? 0} aria-label={L('下载进度', 'Download progress')}>
              <i style={{ width: `${state.percent ?? 0}%` }} />
            </div>
            <p className="hint" style={{ margin: '0 8px' }}>{L(`正在下载${state.percent !== undefined ? `（${state.percent}%）` : '…'}，下载好后 Flax 会自动重启并完成更新。`, `Downloading${state.percent !== undefined ? ` (${state.percent}%)` : '…'}. Flax will restart to finish installing.`)}</p>
            <div className="sheet-actions">
              <button type="button" className="btn" onClick={onClose}>{L('在后台下载', 'Download in Background')}</button>
            </div>
          </>
        )}
        {state.kind === 'ready' && <p className="hint" style={{ margin: '0 8px 8px' }}>{L('下载好了，正在重启…', 'Downloaded, restarting…')}</p>}
        {state.kind === 'error' && (
          <>
            <p className="hint" style={{ margin: '0 8px' }}>{state.message}</p>
            <div className="sheet-actions">
              <button type="button" className="btn btn-p" autoFocus onClick={onClose}>{L('好', 'OK')}</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
