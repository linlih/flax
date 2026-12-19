// 阅读器右栏的 AI 标签：就是一个对话框。不会自己去读论文；
// 在论文里选中一段、点"问 AI"（或右键），那段文字挂在输入框上，跟问题一起发出去。
import { useEffect, useRef, useState } from 'react'
import { LIBRARY_CHAT_ID, stripCitations } from '@flax/core'
import type { AiChatTurn, AiConversationList, AiStatus } from '../../../shared/api'
import { editedLabel } from '../lib/notes'
import { AiText } from '../components/AiText'
import { Icon, Spinner } from '../components/Icon'
import { ModelPicker } from '../components/ModelPicker'
import { EffortPicker } from '../components/EffortPicker'
import { stream, usableServices } from '../lib/ai'
import { useL, useLocale } from '../lib/i18n'
import { api } from '../lib/library'
import { composing, kbd } from '../lib/platform'

interface Props {
  paperId: string
  status: AiStatus | null
  /** 从论文里选中、拿来问的文字；n 变了就重新挂一次 */
  quote: { text: string; n: number } | null
  onCite: (page: number, quote: string, paperId?: string) => void
  onOpenSettings: () => void
  onToNote: (markdown: string) => void
  onHide: () => void
  /** 在全库独立视图里不显示“隐藏右侧栏”按钮 */
  hideClose?: boolean
}

export function AiPanel({ paperId, status, quote, onCite, onOpenSettings, onToNote, onHide, hideClose }: Props) {
  const l = useL()
  const paperStarters = [
    l('用几句话总结这篇论文解决什么问题、怎么做的', 'Summarize the problem this paper addresses and its approach in a few sentences'),
    l('有哪些核心实验结论和局限性？', 'What are the main experimental findings and limitations?'),
    l('梳理我在论文里的批注和笔记重点', 'Organize key points from my annotations and notes on this paper')
  ]
  const libraryStarters = [
    l('总结我最近读过或批注的论文重点', 'Summarize key insights from papers I recently read or annotated'),
    l('对比库里相关论文在方法或实验上的差异', 'Compare methods or experimental differences across related papers in my library'),
    l('我的笔记和批注里围绕什么核心问题展开？', 'What core questions emerge across my notes and annotations?')
  ]
  const [turns, setTurns] = useState<AiChatTurn[]>([])
  const [convs, setConvs] = useState<AiConversationList>({ current: null, list: [] })
  const refreshConvs = () => void api.ai.conversations(paperId).then(setConvs)
  const [live, setLive] = useState<{ id: string | null; text: string } | null>(null)
  const [input, setInput] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let alive = true
    void api.ai.conversation(paperId).then((t) => alive && setTurns(t))
    void api.ai.conversations(paperId).then((c) => alive && setConvs(c))
    return () => {
      alive = false
    }
  }, [paperId])

  // 选中一段问 AI：把那段挂在输入框上
  useEffect(() => {
    if (!quote) return
    setPending(quote.text)
    requestAnimationFrame(() => box.current?.focus())
  }, [quote])

  // 新内容出来时滚到底
  useEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns.length, live?.text])

  const usable = !!status && usableServices(status).length > 0
  // 没设 AI 服务的设备（比如只用来看的那台）：同步过来的对话照样能看，直接打开最近的一个
  const first = convs.list[0]?.id
  useEffect(() => {
    if (usable || convs.current !== null || !first) return
    void api.ai.openConversation(paperId, first).then((t) => {
      setTurns(t)
      refreshConvs()
    })
  }, [usable, convs.current, first, paperId])

  if (!usable && convs.list.length === 0) {
    return (
      <div className="ai-panel ai-empty">
        <div className="panel-head ai-empty-head">
          <h2 className="panel-title">AI</h2>
          {!hideClose && <HideButton onHide={onHide} />}
        </div>
        <Icon name="sparkle" size={22} />
        <p>{l('连接 AI 服务后就能在这里提问。', 'Connect an AI provider to ask questions here.')}</p>
        <button type="button" className="btn btn-p" onClick={onOpenSettings}>{status?.services.length ? l('去设置填 Key', 'Enter API Key in Settings') : l('添加 AI 服务', 'Add AI Provider')}</button>
      </div>
    )
  }
  const ready = usable && !!status?.ready
  const busy = live !== null

  const send = async (text = input, withQuote = pending ?? undefined) => {
    const q = text.trim()
    if (!q || busy) return
    setTurns((t) => [...t, { role: 'user', text: q, quote: withQuote, at: new Date().toISOString() }])
    setInput('')
    setPending(null)
    if (box.current) box.current.style.height = 'auto'
    setLive({ id: null, text: '' })
    const failed = (message: string) => {
      setLive(null)
      setTurns((t) => [...t, { role: 'assistant', text: '', error: message, at: new Date().toISOString() }])
    }
    try {
      const id = await stream(() => api.ai.ask(paperId, q, withQuote), {
        onDelta: (_, all) => setLive((l) => (l ? { ...l, text: all } : l)),
        onDone: (e) => {
          setLive(null)
          setTurns((t) => [...t, { role: 'assistant', text: e.text, at: new Date().toISOString() }])
          refreshConvs()
        },
        onError: (e) => failed(e.code === 'cancelled' ? l('已停止', 'Stopped') : e.message)
      })
      setLive((l) => (l ? { ...l, id } : l))
      // 新对话第一次提问时主进程才建它，标题这时就有了
      refreshConvs()
    } catch (e) {
      failed(e instanceof Error ? e.message : String(e))
    }
  }

  const newChat = async () => {
    await api.ai.newConversation(paperId)
    setTurns([])
    setPending(null)
    refreshConvs()
    requestAnimationFrame(() => box.current?.focus())
  }
  const openChat = async (id: string) => {
    setTurns(await api.ai.openConversation(paperId, id))
    refreshConvs()
  }
  const deleteChat = async (id: string) => {
    await api.ai.deleteConversation(paperId, id)
    if (id === convs.current) setTurns([])
    refreshConvs()
  }
  const renameChat = async (id: string, title: string) => {
    await api.ai.renameConversation(paperId, id, title)
    refreshConvs()
  }

  const lastUser = [...turns].reverse().find((t) => t.role === 'user')

  return (
    <div className="ai-panel">
      <div className="panel-head ai-head">
        <ChatHistory convs={convs} busy={busy} onOpen={(id) => void openChat(id)} onDelete={(id) => void deleteChat(id)} onRename={(id, t) => void renameChat(id, t)} />
        {usable && <button type="button" className="icon-btn tool" aria-label={l('新对话', 'New Chat')} title={l('新对话（之前的在左边的历史里）', 'New chat (previous chats are in history)')} disabled={busy || (convs.current === null && turns.length === 0)} onClick={() => void newChat()}><Icon name="plus" size={16} /></button>}
        {!hideClose && <HideButton onHide={onHide} />}
      </div>
      <div className="ai-scroll" ref={list}>
        {turns.length === 0 && !live && (
          <div className="ai-starters">
            <p className="hint">{paperId === LIBRARY_CHAT_ID ? l('基于全库已建立索引的论文全文、批注与笔记作答，引用编号可直接跳到对应论文页。', 'Searches full text, annotations, and notes across your indexed library. Click citations to jump straight to pages.') : l('提问时会自动检索当前论文的全文页、批注与笔记，引用编号可直接跳到对应页。', 'Searches full text, annotations, and notes in this paper. Click citations to jump to the referenced page.')}</p>
            {ready && (paperId === LIBRARY_CHAT_ID ? libraryStarters : paperStarters).map((prompt) => (
              <button key={prompt} type="button" className="ai-starter" onClick={() => void send(prompt)}>{prompt}</button>
            ))}
          </div>
        )}
        {turns.map((t, i) =>
          t.role === 'user' ? (
            <div key={i} className="ai-q">
              {t.quote && <blockquote>{t.quote}</blockquote>}
              <p>{t.text}</p>
            </div>
          ) : (
            <div key={i} className="ai-a">
              {t.error ? (
                <p className="ai-error">
                  {t.error}
                  {usable && i === turns.length - 1 && lastUser && <button type="button" className="link" onClick={() => void send(lastUser.text, lastUser.quote)}>{l('重试', 'Retry')}</button>}
                </p>
              ) : (
                <>
                  <AiText text={t.text} onCite={onCite} />
                  <div className="ai-a-foot">
                    <button type="button" className="icon-btn tool" aria-label={l('复制回答', 'Copy response')} title={l('复制', 'Copy')} onClick={() => void navigator.clipboard.writeText(stripCitations(t.text))}><Icon name="copy" size={14} /></button>
                    <button type="button" className="link ai-to-note" onClick={() => onToNote(stripCitations(t.text))}>{l('摘到笔记', 'Excerpt to Note')}</button>
                  </div>
                </>
              )}
            </div>
          )
        )}
        {live && (
          <div className="ai-a" aria-live="polite">
            {live.text ? <AiText text={live.text} streaming onCite={onCite} /> : <p className="hint ai-busy"><Spinner /></p>}
          </div>
        )}
      </div>

      {!usable || !status ? (
        <div className="ai-input ai-offline">
          <p>{l('连接 AI 服务后就能继续提问。', 'Connect an AI provider to continue asking questions.')}</p>
          <button type="button" className="btn btn-s" onClick={onOpenSettings}>{status?.services.length ? l('去设置填 Key', 'Enter API Key in Settings') : l('添加 AI 服务', 'Add AI Provider')}</button>
        </div>
      ) : (
        <div className="ai-input">
          {pending && (
            <div className="ai-pending">
              <span>{pending}</span>
              <button type="button" className="icon-btn tool" aria-label={l('不带这段文字', 'Remove quote')} onClick={() => setPending(null)}><Icon name="close" size={14} /></button>
            </div>
          )}
          <div className="ai-box">
            <textarea
              ref={box}
              rows={1}
              value={input}
              placeholder={pending ? l('关于这段，想问什么？', 'Ask about this passage…') : l('提问…', 'Ask a question…')}
              aria-label={l('提问', 'Ask a question')}
              onChange={(e) => {
                setInput(e.target.value)
                e.target.style.height = 'auto'
                e.target.style.height = `${Math.min(160, e.target.scrollHeight)}px`
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            <div className="ai-box-row">
              <ModelPicker status={status} onManage={onOpenSettings} />
              <EffortPicker status={status} />
              <span className="grow" />
              {busy ? (
                <button type="button" className="icon-btn ai-send" aria-label={l('停止', 'Stop')} title={l('停止', 'Stop')} onClick={() => live?.id && void api.ai.cancel(live.id)}><Icon name="stop" size={16} /></button>
              ) : (
                <button type="button" className="icon-btn ai-send" aria-label={l('发送', 'Send')} title={kbd(l('发送（↩）', 'Send (↩)'))} disabled={!input.trim() || !ready} onClick={() => void send()}><Icon name="send" size={16} /></button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function HideButton({ onHide }: { onHide: () => void }) {
  const l = useL()
  return <button type="button" className="icon-btn tool" aria-label={l('隐藏 AI', 'Hide AI')} title={kbd(l('隐藏 AI（⌥⌘A）', 'Hide AI (⌥⌘A)'))} onClick={onHide}><Icon name="close" size={16} /></button>
}

/** 面板顶上：当前对话的标题，点开是这篇论文的全部对话。双击标题可以改名 */
function ChatHistory({ convs, busy, onOpen, onDelete, onRename }: {
  convs: AiConversationList
  busy: boolean
  onOpen: (id: string) => void
  onDelete: (id: string) => void
  onRename: (id: string, title: string) => void
}) {
  const l = useL()
  const { locale } = useLocale()
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const current = convs.list.find((c) => c.id === convs.current)

  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', esc, true)
    }
  }, [open])
  useEffect(() => setConfirm(null), [open])

  if (editing && current && editing === current.id) {
    return (
      <input
        className="input ai-title-edit"
        aria-label={l('对话标题', 'Conversation title')}
        defaultValue={current.title}
        autoFocus
        onFocus={(e) => e.target.select()}
        onBlur={(e) => { onRename(current.id, e.target.value); setEditing(null) }}
        onKeyDown={(e) => {
          if (composing(e)) return
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') { e.stopPropagation(); setEditing(null) }
        }}
      />
    )
  }

  return (
    <div className="mp ai-hist" ref={root}>
      <button
        type="button"
        className="ai-hist-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={convs.list.length === 0}
        title={current ? l(`${current.title}（双击改名）`, `${current.title} (double-click to rename)`) : l('这篇论文的 AI 对话', 'AI conversations')}
        onClick={() => setOpen((o) => !o)}
        onDoubleClick={() => { if (current && !busy) { setOpen(false); setEditing(current.id) } }}
      >
        <span className="ai-hist-title">{current?.title ?? (convs.list.length ? l('新对话', 'New Chat') : 'AI')}</span>
        {convs.list.length > 0 && <Icon name="down" size={12} />}
      </button>
      {open && (
        <div className="mp-menu down ai-hist-menu" role="listbox" aria-label={l('这篇论文的 AI 对话', 'AI conversations')}>
          <div className="mp-scroll">
            {convs.list.map((c) => (
              <div key={c.id} className="ai-hist-row">
                <button
                  type="button"
                  role="option"
                  aria-selected={c.id === convs.current}
                  className="mp-item ai-hist-item"
                  disabled={busy && c.id !== convs.current}
                  onClick={() => { setOpen(false); if (c.id !== convs.current) onOpen(c.id) }}
                >
                  <span className="ai-hist-name">{c.title}</span>
                  <span className="ai-hist-meta">{l(`${c.questions} 个问题`, `${c.questions} Q&A`)} · {editedLabel(c.updatedAt, locale)}</span>
                </button>
                {confirm === c.id ? (
                  <button type="button" className="link danger ai-hist-del" onClick={() => { setConfirm(null); onDelete(c.id) }}>{l('删除', 'Delete')}</button>
                ) : (
                  <button type="button" className="icon-btn tool ai-hist-trash" aria-label={l(`删除对话：${c.title}`, `Delete conversation: ${c.title}`)} title={l('删除这个对话', 'Delete conversation')} disabled={busy && c.id === convs.current} onClick={() => setConfirm(c.id)}><Icon name="trash" size={14} /></button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
