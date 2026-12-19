import { useEffect, useRef, useState } from 'react'
import { splitName, TAG_COLORS, type Author, type Folder, type Paper, type PaperMeta, type ReadingStatus, type TagColor } from '@flax/core'
import type { PaperPatch } from '@flax/core'
import type { Candidate } from '../../../shared/api'
import { Icon, Spinner } from './Icon'
import { useAiStatus } from '../lib/ai'
import { identifyWithAi } from '../lib/identify'
import { useL, useLocale } from '../lib/i18n'
import { api } from '../lib/library'
import { addedLabel, authorLine, matchHints, showMatchHint, sizeLabel, sourceLabels, statusLabels } from '../lib/format'
import { progress, STATUSES } from '../lib/status'
import { composing, filesAppName, isWeb, trashName } from '../lib/platform'
import { renameTag, tagColorLabels, tagColorMap } from '../lib/tags'

interface Props {
  paper: Paper
  folders: Folder[]
  allTags: { tag: string; count: number; color?: TagColor }[]
  busy: boolean
  downloading: boolean
  onClose: () => void
  onRead: () => void
  onRemove: (id: string) => void
  onStatus: (st: ReadingStatus) => void
}

/** 列表右边的详情栏：点一下论文就显示，改动随时保存 */
export function PaperDetail({ paper: p, folders, allTags, busy, downloading, onClose, onRead, onRemove, onStatus }: Props) {
  const L = useL()
  const { locale } = useLocale()
  const statusLabel = statusLabels(locale)
  const sources = sourceLabels(locale)
  const filesApp = filesAppName(locale)
  const trash = trashName(locale)
  const roleLabel = { main: L('主文件', 'Primary PDF'), preprint: L('另一个版本', 'Alternate Version'), supplement: L('补充材料', 'Supplement') } as const
  const update = (patch: PaperPatch) => void api.library.update(p.id, patch)
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const hasIds = Boolean(p.identifiers.arxiv || p.identifiers.doi || p.identifiers.isbn)
  const byline = [authorLine(p, 3, locale), p.year].filter(Boolean).join(' · ')
  // 信息平时只看不改：收着，点"编辑"才展开成表单。有编号但匹配失败时直接展开，方便修正编号或标题
  const [editing, setEditing] = useState(showMatchHint(p))
  const venueKey = L('发表', 'Venue')
  const facts = ([[venueKey, p.venue], ['DOI', p.identifiers.doi], ['arXiv', p.identifiers.arxiv], ['ISBN', p.identifiers.isbn]] as [string, string | undefined][]).filter((f): f is [string, string] => !!f[1])

  return (
    <aside className="inspector" aria-labelledby="insp-title">
      <div className="insp-top drag">
        <span className="lbl">{L('论文详情', 'Paper Details')}</span>
        <button type="button" className="icon-btn no-drag" aria-label={L('关闭详情', 'Close details')} title={L('关闭详情（Esc）', 'Close details (Esc)')} onClick={onClose}><Icon name="close" size={16} /></button>
      </div>
      <div className="insp-scroll">
        <div className="insp-head">
          <h2 id="insp-title" className="insp-title">{p.title}</h2>
          {byline && <span className="insp-by">{byline}</span>}
          {p.files.length > 0 ? (
            <button type="button" className="btn btn-p insp-read" onClick={onRead}><Icon name="reading" size={16} />{progress(p) ? L('继续读', 'Continue Reading') : L('开始读', 'Read')}</button>
          ) : downloading ? (
            <span className="hint insp-dl"><Spinner />{L('正在从 arXiv 下载 PDF…', 'Downloading PDF from arXiv…')}</span>
          ) : p.identifiers.arxiv ? (
            <button type="button" className="btn insp-read" onClick={() => void api.library.downloadPdf(p.id)}><Icon name="down" size={16} />{L('从 arXiv 下载 PDF', 'Download PDF from arXiv')}</button>
          ) : (
            <span className="hint">{L('还没有 PDF：把 PDF 拖到窗口里，会自动配给这篇论文。', 'No PDF attached yet. Drop a PDF into the window to attach it.')}</span>
          )}
          <div className="seg insp-status" role="group" aria-label={L('阅读状态', 'Reading Status')}>
            {STATUSES.map((st) => (
              <button key={st} type="button" aria-pressed={p.readingStatus === st} onClick={() => onStatus(st)}>{statusLabel[st]}</button>
            ))}
          </div>
          {p.readingStatus === 'reading' && <ProgressLine paper={p} />}
        </div>

        {(showMatchHint(p) || busy) && <MatchCard paper={p} busy={busy} onManual={() => { setEditing(true); requestAnimationFrame(() => titleRef.current?.focus()) }} />}

        <div className="card fields">
          <FolderPicker folders={folders} selected={p.folderIds} onChange={(folderIds) => update({ folderIds })} />
          <TagEditor tags={p.tags} all={allTags} onChange={(tags) => update({ tags })} />
        </div>

        {p.abstract && !editing && (
          <section className="tray" aria-labelledby="h-abs">
            <div className="tray-h"><h3 id="h-abs" className="lbl" style={{ margin: 0 }}>{L('摘要', 'Abstract')}</h3></div>
            <p className="card insp-abstract">{p.abstract}</p>
          </section>
        )}

        <section className="tray" aria-labelledby="h-info">
          <div className="tray-h tray-h-row">
            <div style={{ flex: 1 }}>
              <h3 id="h-info" className="lbl" style={{ margin: 0 }}>{L('信息', 'Metadata')}</h3>
              <span className="hint">{sources[p.metadataSource]}</span>
            </div>
            {hasIds && (
              <button type="button" className="btn btn-s" disabled={busy} onClick={() => void api.library.retryLookup(p.id)}>
                {busy ? <Spinner /> : <Icon name="refresh" size={14} />}{L('重新获取', 'Refresh')}
              </button>
            )}
            <button type="button" className="btn btn-s" aria-expanded={editing} onClick={() => setEditing((v) => !v)}>{editing ? L('收起', 'Done') : L('编辑', 'Edit')}</button>
          </div>
          {!editing ? (
            facts.length > 0 ? (
              <dl className="card insp-facts">
                {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className={k !== venueKey ? 'mono' : undefined}>{v}</dd></div>)}
              </dl>
            ) : null
          ) : (
          <div className="card fields">
            <Field label={L('标题', 'Title')} submitOnEnter value={p.title} multiline inputRef={titleRef} onCommit={(v) => v && update({ title: v })} />
            <Field label={L('作者', 'Authors')} value={p.authors.map(nameOf).join(', ')} placeholder={L('用逗号分隔，例如 Ada Lovelace, Alan Turing', 'Comma-separated, e.g. Ada Lovelace, Alan Turing')} onCommit={(v) => update({ authors: parseAuthors(v) })} />
            <div className="field-pair">
              <Field label={L('年份', 'Year')} value={p.year ? String(p.year) : ''} placeholder={L('例如 2024', 'e.g. 2024')} inputMode="numeric" onCommit={(v) => {
                const y = Number(v)
                update({ year: v && Number.isInteger(y) && y > 1000 && y < 3000 ? y : undefined })
              }} />
              <Field label={venueKey} value={p.venue ?? ''} placeholder={L('期刊或会议', 'Journal or conference')} onCommit={(v) => update({ venue: v || undefined })} />
            </div>
            <div className="field-pair">
              <Field label="DOI" value={p.identifiers.doi ?? ''} placeholder="10.1145/…" mono onCommit={(v) => update({ identifiers: withId(p, 'doi', v.toLowerCase()) })} />
              <Field label="arXiv" value={p.identifiers.arxiv ?? ''} placeholder="2401.01234" mono onCommit={(v) => update({ identifiers: withId(p, 'arxiv', v) })} />
              <Field label="ISBN" value={p.identifiers.isbn ?? ''} placeholder={L('书才有，13 位数字', '13 digits (books)')} mono onCommit={(v) => update({ identifiers: withId(p, 'isbn', v.replace(/[^0-9Xx]/g, '')) })} />
            </div>
            <Field label={L('摘要', 'Abstract')} value={p.abstract ?? ''} multiline rows={5} placeholder={L('没有摘要', 'No abstract')} onCommit={(v) => update({ abstract: v || undefined })} />
          </div>
          )}
        </section>

        {p.files.length > 0 && (
          <section className="tray" aria-labelledby="h-files">
            <div className="tray-h"><h3 id="h-files" className="lbl" style={{ margin: 0 }}>{L(`文件 · ${p.files.length} 个`, `Files · ${p.files.length}`)}</h3></div>
            <div className="card">
              {p.files.map((f, i) => (
                <div className="insp-file" key={f.hash}>
                  <span className="rt">
                    <b>{i === 0 ? L('主文件', 'Primary PDF') : roleLabel[f.role]}</b>
                    <small title={f.originalName}>{[f.originalName, f.pageCount && L(`${f.pageCount} 页`, `${f.pageCount} pages`), sizeLabel(f.size)].filter(Boolean).join(' · ')}</small>
                  </span>
                  {i === 0 && !isWeb && (
                    <div className="insp-file-actions">
                      <button type="button" className="btn btn-s" onClick={() => void api.library.openFile(p.id)}>{L('用其他程序打开', 'Open Externally')}</button>
                      <button type="button" className="btn btn-s" onClick={() => void api.library.showInFinder(p.id)}>{L(`在${filesApp}中显示`, `Show in ${filesApp}`)}</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        <div className="detail-foot">
          <button type="button" className="btn btn-s danger-text" onClick={() => onRemove(p.id)}><Icon name="trash" size={14} />{L(`移到${trash}`, `Move to ${trash}`)}</button>
        </div>
      </div>
    </aside>
  )
}

function MatchCard({ paper: p, busy, onManual }: { paper: Paper; busy: boolean; onManual: () => void }) {
  const L = useL()
  const { locale } = useLocale()
  const hints = matchHints(locale)
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [list, setList] = useState<Candidate[]>([])
  const aiReady = useAiStatus()?.ready ?? false
  /** 正在取前几页、等 AI 回答；出错时是原因 */
  const [ai, setAi] = useState<'idle' | 'busy' | { error: string }>('idle')
  useEffect(() => {
    setState('idle')
    setAi('idle')
  }, [p.id])
  const askAi = async () => {
    setAi('busy')
    const r = await identifyWithAi(p)
    setAi(r.ok ? 'idle' : { error: r.message })
  }

  const search = async () => {
    setState('loading')
    try {
      setList(await api.library.searchCandidates(p.id))
      setState('done')
    } catch {
      setState('error')
    }
  }
  const use = (c: Candidate) => {
    const { similarity: _s, ...meta } = c
    void api.library.applyCandidate(p.id, meta as PaperMeta)
  }

  if (busy || ai === 'busy') {
    return (
      <section className="tray match" aria-live="polite">
        <div className="tray-h tray-h-row"><Spinner size={14} /><span style={{ fontWeight: 500 }}>{L('正在识别标题和作者…', 'Identifying title and authors…')}</span></div>
      </section>
    )
  }
  return (
    <section className="tray match" aria-labelledby="h-match">
      <div className="tray-h">
        <div className="match-top">
          <h2 id="h-match" className="lbl" style={{ margin: 0 }}>{L('需要匹配', 'Needs Match')}</h2>
          <button type="button" className="icon-btn" aria-label={L('信息没问题，不再提示', 'Looks fine, dismiss')} title={L('信息没问题，不再提示', 'Dismiss match prompt')} onClick={() => void api.library.update(p.id, { title: p.title })}><Icon name="close" size={14} /></button>
        </div>
        <span style={{ fontWeight: 500 }}>{p.matchIssue ? hints[p.matchIssue] : L('信息可能不完整', 'Metadata may be incomplete')}{L('。', '. ')}{state === 'done' ? (list.length ? L('按标题搜到这些，选一个：', 'Found matches by title:') : L('按标题没有搜到相近的论文。', 'No matching papers found by title.')) : L('可以按标题搜索，或者手动填写。', 'Search by title or edit manually.')}</span>
      </div>
      {state === 'done' && list.length > 0 && (
        <div className="card">
          {list.map((c, i) => (
            <div className="row" key={i}>
              <span className="rt">
                <b>{c.title}</b>
                <small>{[c.source === 'arxiv' ? 'arXiv' : 'Crossref', c.year, authorLine(c, 2, locale), c.similarity > 0.9 ? L('标题相似度高', 'High similarity') : L('部分匹配', 'Partial match')].filter(Boolean).join(' · ')}</small>
              </span>
              <button type="button" className="btn btn-s" onClick={() => use(c)}>{L('用这个', 'Use This')}</button>
            </div>
          ))}
        </div>
      )}
      {state === 'error' && <p className="hint" style={{ margin: '0 8px' }}>{L('搜索失败：检查网络后再试。', 'Search failed. Check your network and try again.')}</p>}
      {typeof ai === 'object' && <p className="hint" style={{ margin: '0 8px' }}>{L(`AI 没能识别：${ai.error}`, `AI could not identify: ${ai.error}`)}</p>}
      <div className="match-actions">
        {state !== 'done' && (
          <button type="button" className="btn btn-s btn-p" disabled={state === 'loading'} onClick={() => void search()}>
            {state === 'loading' && <Spinner />}{L('按标题搜索', 'Search by Title')}
          </button>
        )}
        {aiReady && p.files.length > 0 && <button type="button" className="btn btn-s" title={L('把前几页的文字（扫描版是页面图片）发给你接入的 AI，会用掉一点 AI 额度', 'Send the first few pages (or page images for scans) to your AI provider')} onClick={() => void askAi()}>{L('用 AI 识别', 'Identify with AI')}</button>}
        <button type="button" className="btn btn-s" onClick={onManual}>{L('手动填写', 'Edit Manually')}</button>
      </div>
    </section>
  )
}

interface FieldProps {
  label: string
  value: string
  placeholder?: string
  multiline?: boolean
  submitOnEnter?: boolean
  rows?: number
  mono?: boolean
  inputMode?: 'numeric'
  inputRef?: React.RefObject<HTMLTextAreaElement | null>
  onCommit: (v: string) => void
}

/** 失去焦点或按回车时保存；按 Esc 放弃修改 */
function Field({ label, value, placeholder, multiline, submitOnEnter, rows = 2, mono, inputMode, inputRef, onCommit }: FieldProps) {
  const [v, setV] = useState(value)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!focused) setV(value)
  }, [value, focused])
  const commit = () => {
    setFocused(false)
    const t = v.trim()
    if (t !== value.trim()) onCommit(t)
  }
  const common = {
    value: v,
    placeholder,
    className: 'inp' + (mono ? ' mono' : ''),
    onFocus: () => setFocused(true),
    onBlur: commit,
    onChange: (e: { target: { value: string } }) => setV(e.target.value),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (composing(e)) return
      if (e.key === 'Escape') {
        setV(value)
        ;(e.target as HTMLElement).blur()
      }
      if (e.key === 'Enter' && (!multiline || submitOnEnter)) {
        e.preventDefault()
        ;(e.target as HTMLElement).blur()
      }
    }
  }
  return (
    <label className="field">
      <span className="field-l">{label}</span>
      {multiline ? <textarea ref={inputRef} rows={rows} {...common} /> : <input type="text" inputMode={inputMode} {...common} />}
    </label>
  )
}

function TagEditor({ tags, all, onChange }: { tags: string[]; all: { tag: string; count: number; color?: TagColor }[]; onChange: (t: string[]) => void }) {
  const L = useL()
  const { locale } = useLocale()
  const tagLabels = tagColorLabels(locale)
  const [v, setV] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  // 右键标签：选颜色（整个库里这个标签都变）、改名字
  const [menu, setMenu] = useState<{ tag: string; x: number; y: number } | null>(null)
  const colorOf = tagColorMap(all)
  useEffect(() => {
    if (!menu) return
    const down = (e: MouseEvent) => !(e.target as HTMLElement).closest('.tag-menu') && setMenu(null)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setMenu(null))
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key, true)
    }
  }, [menu])
  const setColor = (tag: string, c: TagColor | null) => {
    setMenu(null)
    void api.library.setTagColor(tag, c)
  }
  const add = () => {
    const t = v.trim().replace(/^#/, '')
    if (t && !tags.includes(t)) onChange([...tags, t])
    setV('')
  }
  const suggestions = all.filter((t) => !tags.includes(t.tag)).slice(0, 50)
  return (
    <div className="field">
      <label className="field-l" htmlFor="tag-input">{L('标签', 'Tags')}</label>
      <div className="chips">
        {tags.map((t) => editing === t ? (
          // 双击标签就地改：回车或点别处保存，Esc 放弃；改成空就是删掉，改成已有的就合并
          <input
            key={t}
            className="tag-input tag-edit"
            aria-label={L(`修改标签 ${t}`, `Edit tag ${t}`)}
            autoFocus
            defaultValue={t}
            size={Math.max(4, t.length + 2)}
            onFocus={(e) => e.target.select()}
            onBlur={(e) => {
              setEditing(null)
              const next = renameTag(tags, t, e.target.value)
              if (next !== tags) onChange(next)
            }}
            onKeyDown={(e) => {
              if (composing(e)) return
              if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
              if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = t; e.currentTarget.blur() }
            }}
          />
        ) : (
          <span
            key={t}
            className={'chip' + (colorOf.has(t) ? ` tc tc-${colorOf.get(t)}` : '')}
            title={L('双击修改，右键选颜色', 'Double-click to rename, right-click for color')}
            onDoubleClick={() => setEditing(t)}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenu({ tag: t, x: Math.min(e.clientX, window.innerWidth - 196), y: Math.min(e.clientY, window.innerHeight - 360) })
            }}
          >
            {t}
            <button type="button" className="chip-x" aria-label={L(`去掉标签 ${t}`, `Remove tag ${t}`)} onClick={() => onChange(tags.filter((x) => x !== t))}><Icon name="close" size={12} /></button>
          </span>
        ))}
        <input
          id="tag-input"
          className="tag-input"
          list="tag-suggestions"
          placeholder={L('+ 标签', '+ Tag')}
          value={v}
          onChange={(e) => {
            const parts = e.target.value.split(/[,，、]/)
            if (parts.length < 2) return setV(e.target.value)
            const fresh = parts.slice(0, -1).map((t) => t.trim().replace(/^#/, '')).filter((t) => t && !tags.includes(t))
            if (fresh.length) onChange([...tags, ...new Set(fresh)])
            setV(parts[parts.length - 1]!)
          }}
          onKeyDown={(e) => {
            if (composing(e)) return
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault()
              add()
            }
            if (e.key === 'Backspace' && !v && tags.length) onChange(tags.slice(0, -1))
          }}
          onBlur={add}
        />
        {menu && (
          <div className="menu row-menu tag-menu" role="menu" aria-label={L(`标签 ${menu.tag}`, `Tag ${menu.tag}`)} style={{ left: menu.x, top: menu.y, minWidth: 180 }}>
            <p className="menu-sub-h">{L('颜色（所有论文通用）', 'Color (across library)')}</p>
            {TAG_COLORS.map((c) => (
              <button key={c} type="button" role="menuitemradio" aria-checked={colorOf.get(menu.tag) === c} onClick={() => setColor(menu.tag, c)}>
                <span className={`swatch tc tc-${c}`} aria-hidden="true" />{tagLabels[c]}
              </button>
            ))}
            <button type="button" role="menuitemradio" aria-checked={!colorOf.has(menu.tag)} onClick={() => setColor(menu.tag, null)}>
              <span className="swatch none" aria-hidden="true" />{L('无颜色', 'No Color')}
            </button>
            <div className="menu-sep" role="separator" />
            <button type="button" role="menuitem" onClick={() => { setEditing(menu.tag); setMenu(null) }}>{L('修改名字', 'Rename')}</button>
          </div>
        )}
        <datalist id="tag-suggestions">
          {suggestions.map((t) => <option key={t.tag} value={t.tag}>{L(`${t.count} 篇`, `${t.count} papers`)}</option>)}
        </datalist>
      </div>
    </div>
  )
}

/** 文件夹：只列这篇所在的，"加到文件夹"打开一个能搜索的列表（文件夹多了也不乱） */
function FolderPicker({ folders, selected, onChange }: { folders: Folder[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const L = useL()
  const [open, setOpen] = useState<{ x: number; y: number } | null>(null)
  const [q, setQ] = useState('')
  const btn = useRef<HTMLButtonElement>(null)
  const mine = folders.filter((f) => selected.includes(f.id))
  const close = () => {
    setOpen(null)
    setQ('')
    btn.current?.focus()
  }
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => !(e.target as HTMLElement).closest('.folder-pick, .folder-add') && (setOpen(null), setQ(''))
    window.addEventListener('mousedown', down)
    return () => window.removeEventListener('mousedown', down)
  }, [open])
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])
  const name = q.trim()
  const lower = name.toLowerCase()
  const shown = folders.filter((f) => f.name.toLowerCase().includes(lower))
  // 大小写不同也算已经有了（RAG 和 rag），不再提议新建
  const exact = folders.find((f) => f.name.toLowerCase() === lower)
  const canCreate = name !== '' && !exact
  const create = async () => {
    const f = await api.library.createFolder(name)
    onChange([...selected, f.id])
    setQ('')
  }
  const toggleOpen = () => {
    if (open) return close()
    const r = btn.current!.getBoundingClientRect()
    setOpen({ x: Math.min(r.left, window.innerWidth - 236), y: Math.min(r.bottom + 4, window.innerHeight - 320) })
  }
  return (
    <div className="field">
      <span className="field-l" id="l-folders">{L('文件夹', 'Folders')}</span>
      <div className="chips" role="group" aria-labelledby="l-folders">
        {mine.map((f) => (
          <span key={f.id} className="chip" title={f.name}>
            <Icon name="folder" size={14} />
            <span className="chip-t">{f.name}</span>
            <button type="button" className="chip-x" aria-label={L(`从文件夹 ${f.name} 里拿出来`, `Remove from folder ${f.name}`)} onClick={() => toggle(f.id)}><Icon name="close" size={12} /></button>
          </span>
        ))}
        <button ref={btn} type="button" className="folder-add" aria-haspopup="dialog" aria-expanded={!!open} onClick={toggleOpen}>
          <Icon name="plus" size={14} />{L('加到文件夹', 'Add to folder')}
        </button>
      </div>
      {open && (
        <div className="menu row-menu folder-pick" role="dialog" aria-label={L('加到文件夹', 'Add to folder')} style={{ left: open.x, top: open.y }}>
          <input
            className="folder-q"
            autoFocus
            value={q}
            placeholder={folders.length ? L('找文件夹，或输入新名字', 'Find folder or type new name') : L('新文件夹的名字', 'New folder name')}
            aria-label={folders.length ? L('找文件夹', 'Find folder') : L('新文件夹的名字', 'New folder name')}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (composing(e)) return
              if (e.key === 'Escape') { e.stopPropagation(); close() }
              if (e.key === 'Enter') {
                e.preventDefault()
                if (exact) toggle(exact.id)
                else if (shown.length === 1 && name) toggle(shown[0]!.id)
                else if (canCreate) void create()
              }
            }}
          />
          <div className="folder-list">
            {shown.map((f) => (
              <button key={f.id} type="button" role="menuitemcheckbox" aria-checked={selected.includes(f.id)} title={f.name} onClick={() => toggle(f.id)}>
                <span className="menu-clip">{f.name}</span>
              </button>
            ))}
          </div>
          {canCreate && (
            <button type="button" className="folder-new" onClick={() => void create()}>
              <Icon name="plus" size={14} /><span className="menu-clip">{L(`新建文件夹"${name}"`, `New folder "${name}"`)}</span>
            </button>
          )}
          {!folders.length && !name && <p className="menu-hint">{L('还没有文件夹。输入名字新建一个，这篇会放进去。', 'No folders yet. Type a name to create one and add this paper.')}</p>}
        </div>
      )}
    </div>
  )
}

function nameOf(a: Author): string {
  return [a.given, a.family].filter(Boolean).join(' ')
}

function parseAuthors(s: string): Author[] {
  return s.split(/\s*[,，;；]\s*|\s+and\s+/).map((x) => x.trim()).filter(Boolean).map(splitName)
}

function withId(p: Paper, key: 'doi' | 'arxiv' | 'isbn', v: string) {
  const ids = { ...p.identifiers }
  if (v) ids[key] = v
  else delete ids[key]
  return ids
}

/** 在读的论文：读到第几页、上次什么时候打开 */
function ProgressLine({ paper: p }: { paper: Paper }) {
  const L = useL()
  const { locale } = useLocale()
  const pr = progress(p)
  const parts = [pr && L(`读到第 ${pr.page} / ${pr.total} 页`, `Page ${pr.page} of ${pr.total}`), p.lastOpenedAt && L(`${addedLabel(p.lastOpenedAt, new Date(), locale)}打开过`, `Opened ${addedLabel(p.lastOpenedAt, new Date(), locale)}`)].filter(Boolean)
  return parts.length ? <span className="hint">{parts.join(' · ')}</span> : null
}
