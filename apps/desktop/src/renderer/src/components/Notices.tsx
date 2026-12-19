import { useEffect, useRef } from 'react'
import type { ImportNotice } from '../../../shared/api'
import { Icon } from './Icon'
import { useL } from '../lib/i18n'
import { api } from '../lib/library'

export interface Toast {
  key: number
  text: string
  action?: { label: string; run: () => void }
  /** 同一组的新提示顶掉旧的（比如连着改几次阅读状态，只留最后一条） */
  group?: string
  /** 不自动消失，等做完的人撤掉（比如下载中） */
  sticky?: boolean
}

type Keyed = ImportNotice & { key: number }

/** 底部的轻提示，几秒后自动消失；重复导入时弹出需要选择的对话框 */
export function Notices({ notices, toasts, dismiss, dismissToast, onShowPaper, aiReady, onIdentify, onOpenSettings }: {
  notices: Keyed[]
  toasts: Toast[]
  dismiss: (key: number) => void
  dismissToast: (key: number) => void
  onShowPaper: (id: string) => void
  /** 接入了 AI、选好了模型 */
  aiReady: boolean
  /** 用户同意让 AI 识别这几条 */
  onIdentify: (paperIds: string[]) => void
  onOpenSettings: () => void
}) {
  const unknown = notices.filter((n): n is Extract<Keyed, { kind: 'unidentified' }> => n.kind === 'unidentified')
  const ask = notices.find((n) => n.kind === 'same_paper') as Extract<Keyed, { kind: 'same_paper' }> | undefined
  const light = notices.filter((n) => n.kind !== 'same_paper' && n.kind !== 'unidentified')

  return (
    <>
      <div className="toasts" aria-live="polite">
        {light.map((n) => <NoticeToast key={n.key} n={n} onClose={() => dismiss(n.key)} onShowPaper={onShowPaper} />)}
        {toasts.map((t) => <ToastView key={t.key} toast={t} onClose={() => dismissToast(t.key)} />)}
      </div>
      {ask && <DuplicateSheet n={ask} onClose={() => dismiss(ask.key)} />}
      {!ask && unknown.length > 0 && (
        <IdentifySheet
          list={unknown}
          aiReady={aiReady}
          onClose={() => unknown.forEach((n) => dismiss(n.key))}
          onIdentify={() => onIdentify(unknown.map((n) => n.paperId))}
          onOpenSettings={onOpenSettings}
        />
      )}
    </>
  )
}

function NoticeToast({ n, onClose, onShowPaper }: { n: Keyed; onClose: () => void; onShowPaper: (id: string) => void }) {
  const L = useL()
  if (n.kind === 'same_file') {
    return <ToastView toast={{ key: n.key, text: L(`这篇已经在库里了：${n.title}`, `Already in library: ${n.title}`), action: { label: L('查看', 'View'), run: () => onShowPaper(n.paperId) } }} onClose={onClose} />
  }
  if (n.kind === 'not_pdf') return <ToastView toast={{ key: n.key, text: L(`${n.fileName} 不是有效的 PDF，没有导入`, `${n.fileName} is not a valid PDF`) }} onClose={onClose} />
  if (n.kind === 'attached') {
    return <ToastView toast={{ key: n.key, text: L(`PDF 已配给库里的论文：${n.title}`, `PDF attached to paper: ${n.title}`), action: { label: L('查看', 'View'), run: () => onShowPaper(n.paperId) } }} onClose={onClose} />
  }
  if (n.kind === 'download_failed') {
    return <ToastView toast={{ key: n.key, text: L(`没能从 arXiv 下载 PDF（${n.message}）：${n.title}`, `Failed to download PDF from arXiv (${n.message}): ${n.title}`), action: { label: L('重试', 'Retry'), run: () => void api.library.downloadPdf(n.paperId) } }} onClose={onClose} />
  }
  if (n.kind === 'bib_done') {
    if (!n.added && !n.existing) return <ToastView toast={{ key: n.key, text: L('这个文件里没有找到文献。请确认是从 Zotero 导出的 BibTeX（.bib）文件。', 'No papers found in this file. Make sure it is a BibTeX (.bib) export from Zotero.') }} onClose={onClose} />
    const parts = [
      L(`新加 ${n.added} 篇`, `${n.added} added`),
      n.existing ? L(`${n.existing} 篇库里已有`, `${n.existing} already in library`) : '',
      n.missingFiles ? L(`${n.missingFiles} 个 PDF 没找到`, `${n.missingFiles} PDFs missing`) : ''
    ].filter(Boolean)
    return <ToastView toast={{ key: n.key, text: L(`导入完成：${parts.join('，')}`, `Import finished: ${parts.join(', ')}`) }} onClose={onClose} />
  }
  if (n.kind === 'failed') return <ToastView toast={{ key: n.key, text: L(`${n.fileName} 导入失败：${n.message}`, `Failed to import ${n.fileName}: ${n.message}`) }} onClose={onClose} />
  return null
}

function ToastView({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const L = useL()
  // 父组件每次渲染都会给新的 onClose，用 ref 拿最新的，避免计时器被反复重置
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (toast.sticky) return
    const t = setTimeout(() => close.current(), toast.action ? 8000 : 5000)
    return () => clearTimeout(t)
  }, [toast.key, Boolean(toast.action), toast.sticky])
  return (
    <div className="toast" role="status">
      <span className="toast-t">{toast.text}</span>
      {toast.action && <button type="button" className="toast-a" onClick={() => { toast.action!.run(); onClose() }}>{toast.action.label}</button>}
      <button type="button" className="toast-x" aria-label={L('关闭提示', 'Dismiss')} onClick={onClose}><Icon name="close" size={14} /></button>
    </div>
  )
}

function DuplicateSheet({ n, onClose }: { n: Extract<Keyed, { kind: 'same_paper' }>; onClose: () => void }) {
  const L = useL()
  const choose = (action: 'add_version' | 'skip') => {
    void api.library.resolveDuplicate(n.token, action)
    onClose()
  }
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && choose('skip')
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })
  const e = n.existing
  return (
    <div className="scrim">
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="dup-h">
        <div className="tray-h">
          <span className="lbl">{L('重复导入', 'Duplicate Paper')}</span>
          <h2 id="dup-h" className="sheet-h">{L('这篇已经在库里了', 'This paper is already in your library')}</h2>
        </div>
        <div className="card">
          <div className="row"><span className="rt"><small>{L('库里的', 'Existing')}</small><b>{e.title}</b><small>{[e.venue, e.year, L(`${e.files} 个文件`, `${e.files} ${e.files === 1 ? 'file' : 'files'}`)].filter(Boolean).join(' · ')}</small></span></div>
          <div className="row"><span className="rt"><small>{L('新拖入的', 'Incoming')}</small><b>{n.fileName}</b><small>{L('内容和库里的文件不同', 'File contents differ from the existing copy')}</small></span></div>
        </div>
        <p className="hint" style={{ margin: '0 8px' }}>{L('建议作为同一篇论文的另一个文件保存，批注互不影响。', 'Recommended: save as another file version on the same paper without affecting existing annotations.')}</p>
        <div className="sheet-actions">
          <button type="button" className="btn" onClick={() => choose('skip')}>{L('不导入', 'Skip')}</button>
          <button type="button" className="btn btn-p" autoFocus onClick={() => choose('add_version')}>{L('加为另一个版本', 'Add as Another Version')}</button>
        </div>
      </div>
    </div>
  )
}

/** 导入的 PDF 不像论文、又没查到详情：问要不要让 AI 看前几页。一次导入好几个时合成一个框 */
function IdentifySheet({ list, aiReady, onClose, onIdentify, onOpenSettings }: {
  list: Extract<Keyed, { kind: 'unidentified' }>[]
  aiReady: boolean
  onClose: () => void
  onIdentify: () => void
  onOpenSettings: () => void
}) {
  const L = useL()
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })
  const go = (f: () => void) => () => { onClose(); f() }
  const shown = list.slice(0, 4)
  return (
    <div className="scrim">
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="idf-h">
        <div className="tray-h">
          <span className="lbl">{L('导入', 'Import')}</span>
          <h2 id="idf-h" className="sheet-h">{list.length > 1 ? L(`有 ${list.length} 个 PDF 没有识别出详情`, `${list.length} PDFs could not be identified`) : L('这个 PDF 没有识别出详情', 'Could not identify this PDF')}</h2>
        </div>
        <div className="card">
          {shown.map((n) => <div className="row" key={n.key}><span className="rt"><b>{n.fileName}</b></span></div>)}
          {list.length > shown.length && <div className="row"><span className="rt"><small>{L(`还有 ${list.length - shown.length} 个`, `${list.length - shown.length} more`)}</small></span></div>}
        </div>
        <p className="hint" style={{ margin: '0 8px' }}>
          {L(`${list.length > 1 ? '它们' : '它'}不像论文（可能是书或扫描件），没有查到书名和作者。`, `${list.length > 1 ? 'These files' : 'This file'} could not be matched to a title or authors (possibly a book or scan). `)}
          {aiReady
            ? L('可以让 AI 来识别：会把前几页的文字发给你接入的 AI，扫描版发的是页面图片，会用掉一点 AI 额度。', 'You can ask AI to identify them by sending the first few pages (or page images for scanned PDFs) to your AI provider.')
            : L('接入 AI 以后可以让它看前几页来识别；现在还没有接入。也可以之后在详情里手动填写。', 'Configure an AI provider to identify from the first pages, or fill in the details manually later.')}
        </p>
        <div className="sheet-actions">
          <button type="button" className="btn" onClick={onClose}>{aiReady ? L('不用', 'No Thanks') : L('以后再说', 'Later')}</button>
          {aiReady
            ? <button type="button" className="btn btn-p" autoFocus onClick={go(onIdentify)}>{L('用 AI 识别', 'Identify with AI')}</button>
            : <button type="button" className="btn btn-p" autoFocus onClick={go(onOpenSettings)}>{L('去设置里接入 AI', 'Configure AI in Settings')}</button>}
        </div>
      </div>
    </div>
  )
}
