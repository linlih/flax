import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Folder, Paper, ReadingStatus, TagColor } from '@flax/core'
import { tagColorMap } from '../lib/tags'
import { findAll, formatCitation, normalizeQuery, searchable, shortVenue, type CiteStyle, type PaperHits, type TextHit, type TextSearchResult } from '@flax/core'
import type { NoteSummary } from '../../../shared/api'
import { onIndexed } from '../lib/textIndexer'
import { Icon, Spinner } from './Icon'
import { PAPER_DRAG_TYPE } from './Sidebar'
import { addedLabel, authorLine, matchHints, showMatchHint, statusLabels } from '../lib/format'
import { useL, useLocale } from '../lib/i18n'
import { isNew, isStale, progress, sortReading, STATUS_ICON, STATUSES } from '../lib/status'
import { api } from '../lib/library'
import { filterPapers } from '../lib/filterPapers'
import { filesAppName, isWeb, mod, trashName } from '../lib/platform'

interface Props {
  label: string
  papers: Paper[]
  tags: { tag: string; count: number; color?: TagColor }[]
  importing: Set<string>
  downloading: Set<string>
  /** 选中的论文，右边详情栏显示它 */
  selected: string | null
  onSelect: (id: string | null) => void
  /** 打开阅读（没有 PDF 时只选中） */
  onRead: (id: string) => void
  onRemove: (id: string) => void
  onStatus: (id: string, st: ReadingStatus) => void
  /** 在读视图：最近打开的在前，显示读到哪；久没碰的分到最后 */
  reading?: boolean
  /** 显示按阅读状态筛选（全部论文和文件夹里） */
  statusFilter?: boolean
  onToast: (text: string) => void
  /** 多选后"加到文件夹"用 */
  folders: Folder[]
  /** 变一次就把光标放进筛选框（侧栏的快速搜索、⌘K） */
  focusFilter?: number
  /** 全文搜索里点了一处（正文的某页或一条批注） */
  onOpenHit?: (paperId: string, hit: TextHit, query: string) => void
  /** 给了就在结果最后列出命中的笔记（全部论文里） */
  notes?: NoteSummary[]
  onOpenNote?: (id: string) => void
}

/** 把文字里出现的搜索词标出来 */
function Marked({ text, q }: { text: string; q: string }) {
  const at = q ? findAll(text, q) : []
  if (!at.length) return <>{text}</>
  const out: ReactNode[] = []
  let i = 0
  for (const a of at) {
    if (a > i) out.push(text.slice(i, a))
    out.push(<mark key={a} className="q">{text.slice(a, a + q.length)}</mark>)
    i = a + q.length
  }
  if (i < text.length) out.push(text.slice(i))
  return <>{out}</>
}

/** 一处命中：左边是在哪（第几页、哪条批注），右边一行摘录 */
function HitLine({ hit, onOpen }: { hit: TextHit; onOpen: () => void }) {
  const L = useL()
  return (
    <button
      type="button"
      className="hit"
      title={hit.kind === 'anno' ? L(`跳到第 ${hit.page} 页的这条批注`, `Jump to annotation on page ${hit.page}`) : L(`打开第 ${hit.page} 页并查找`, `Open page ${hit.page} and find`)}
      onClick={(e) => { e.stopPropagation(); onOpen() }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <span className="hit-where num">
        {hit.kind === 'anno' ? <><i className={`hit-sw sw-${hit.color}`} aria-hidden="true" />{L('批注', 'Note')}</> : L(`第 ${hit.page} 页`, `p.${hit.page}`)}
      </span>
      <span className="hit-text">{hit.before}<mark className="q">{hit.match}</mark>{hit.after}</span>
    </button>
  )
}

/** 每篇最多显示几处 */
const HITS_SHOWN = 2

type SortKey = 'added' | 'title' | 'venue'
type Sort = { key: SortKey; desc: boolean }

/** 行高（和 .td 一致）。论文多的时候只画看得见的那些行 */
const ROW = 60
const VIRTUAL_FROM = 200
const OVERSCAN = 20

const STYLES: [CiteStyle, string][] = [['apa', 'APA'], ['gbt7714', 'GB/T 7714'], ['bibtex', 'BibTeX']]

/** 论文表格：点一下选中、右边看详情，双击或回车开始读；可以筛选、拖到文件夹 */
/** 两次点击算双击的间隔；单击要等这么久才打开详情 */
const DOUBLE_CLICK_MS = 250

export function LibraryTable({ label, papers, tags, importing, downloading, selected: sel, onSelect: setSel, onRead, onRemove, onStatus, reading = false, statusFilter = false, onToast, folders, focusFilter = 0, onOpenHit, notes, onOpenNote }: Props) {
  const L = useL()
  const { locale } = useLocale()
  const statusLabel = statusLabels(locale)
  const hints = matchHints(locale)
  const trash = trashName(locale)
  const filesApp = filesAppName(locale)
  const [q, setQ] = useState('')
  // 全文搜索：筛选框里的字也到正文、批注、笔记里找。停一下再搜；后台读完新的 PDF 再搜一次
  const query = normalizeQuery(q)
  const [found, setFound] = useState<TextSearchResult | null>(null)
  const [indexed, setIndexed] = useState(0)
  useEffect(() => onIndexed(() => setIndexed((n) => n + 1)), [])
  useEffect(() => {
    if (!searchable(query)) return setFound(null)
    let alive = true
    const t = setTimeout(() => void api.search.query(query).then((r) => alive && setFound(r), () => {}), 180)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [query, indexed])
  const live = found && found.query === query ? found : null
  const hitsOf = useMemo(() => new Map<string, PaperHits>((live?.papers ?? []).map((h) => [h.paperId, h])), [live])
  const noteHits = useMemo(() => (live && notes ? live.notes.flatMap((h) => { const n = notes.find((x) => x.id === h.id); return n ? [{ ...h, note: n }] : [] }) : []), [live, notes])
  const [status, setStatus] = useState<ReadingStatus | ''>('')
  /** 右键菜单：哪一篇、在哪里弹出 */
  const [menu, setMenu] = useState<{ p: Paper; x: number; y: number } | null>(null)

  useEffect(() => {
    if (!menu) return
    const away = (e: PointerEvent) => !(e.target as HTMLElement).closest?.('.row-menu') && setMenu(null)
    const esc = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setMenu(null))
    const close = () => setMenu(null)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  const copyCite = (p: Paper, style: CiteStyle, name: string) => {
    setMenu(null)
    navigator.clipboard.writeText(formatCitation(p, style)).then(() => onToast(L(`已复制 ${name} 引用`, `Copied ${name} citation`)), () => onToast(L('没能复制，请再试一次', 'Failed to copy; please try again')))
  }
  const exportOne = (p: Paper, format: 'bibtex' | 'ris') => {
    setMenu(null)
    void api.library.exportCitations([p.id], format).then((ok) => ok && onToast(L('已导出', 'Exported')))
  }
  const [tag, setTag] = useState('')

  // 单击先只把行标亮，等一下确认不是双击再打开详情；双击直接去读，中间不闪一下详情栏
  const [lit, setLit] = useState<string | null>(null)
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 这次聚焦是鼠标按下带来的（键盘聚焦才立刻选中） */
  const byPointer = useRef(false)
  const cancelClick = () => {
    if (clickTimer.current) clearTimeout(clickTimer.current)
    clickTimer.current = null
  }
  useEffect(() => setLit(null), [sel])
  useEffect(() => cancelClick, [])
  const clickRow = (id: string, count: number) => {
    if (count > 1 || id === sel) return
    setLit(id)
    cancelClick()
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null
      setSel(id)
    }, DOUBLE_CLICK_MS)
  }
  const shownSel = lit ?? sel
  /** 去读这篇：回来时这一行还标亮着，知道刚才读到哪 */
  const read = (id: string) => {
    cancelClick()
    setLit(id)
    onRead(id)
  }

  // 点表头排序：默认最新加入的在前。在读视图有自己的顺序（最近打开的在前），不能改
  const [sort, setSort] = useState<Sort>({ key: 'added', desc: true })
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key === 'added' }))
  const rows = useMemo(() => {
    const byMeta = filterPapers(papers, q, tag)
    const metaIds = new Set(byMeta.map((p) => p.id))
    const byText = hitsOf.size ? filterPapers(papers, '', tag).filter((p) => hitsOf.has(p.id) && !metaIds.has(p.id)) : []
    const r = [...byMeta, ...byText].filter((p) => !status || p.readingStatus === status)
    if (reading) return sortReading(r)
    const dir = sort.desc ? -1 : 1
    const text = (a: string, b: string) => a.localeCompare(b, locale === 'zh' ? 'zh-Hans-CN' : 'en', { numeric: true, sensitivity: 'base' })
    return [...r].sort((a, b) => {
      if (sort.key === 'title') return dir * text(a.title, b.title)
      // 没有来源的不管正序倒序都排在后面
      if (sort.key === 'venue') return !a.venue || !b.venue ? Number(!a.venue) - Number(!b.venue) : dir * text(a.venue, b.venue)
      return dir * a.addedAt.localeCompare(b.addedAt)
    })
  }, [papers, q, tag, status, reading, sort, hitsOf])

  // 多选：⌘ 点加减一篇，⇧ 点选一段，⌘A 全选。选了以后表格上面出现一条批量操作
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const anchor = useRef<string | null>(null)
  const pickedRows = useMemo(() => rows.filter((p) => picked.has(p.id)), [rows, picked])
  const clearPicked = () => setPicked(new Set())
  const pickClick = (id: string, e: { shiftKey: boolean }) => {
    cancelClick()
    if (e.shiftKey && (anchor.current ?? sel)) {
      const a = rows.findIndex((r) => r.id === (anchor.current ?? sel))
      const b = rows.findIndex((r) => r.id === id)
      if (a >= 0 && b >= 0) return setPicked(new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.id)))
    }
    anchor.current = id
    setPicked((s) => {
      const n = new Set(s)
      // 第一次 ⌘ 点：原来选中（开着详情）的那篇也算进来
      if (n.size === 0 && sel && sel !== id) n.add(sel)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }
  const bulk = (patch: (p: Paper) => Parameters<typeof api.library.update>[1] | null, done: string) => {
    let n = 0
    for (const p of pickedRows) {
      const change = patch(p)
      if (change) {
        void api.library.update(p.id, change)
        n++
      }
    }
    onToast(n ? L(`${done} ${n} 篇`, `${done} (${n})`) : L('这几篇已经是这样了', 'No changes needed for selected papers'))
  }
  const bulkRemove = () => {
    for (const p of pickedRows) void api.library.remove(p.id)
    onToast(L(`已把 ${pickedRows.length} 篇移到${trash}，可以在侧栏的${trash}里放回`, `Moved ${pickedRows.length} papers to ${trash}. You can restore them from the sidebar.`))
    clearPicked()
  }
  const [bulkTag, setBulkTag] = useState('')
  const filterInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focusFilter) filterInput.current?.focus()
  }, [focusFilter])
  /** 在读视图里第一篇"最近没碰"的，前面加一个分隔 */
  const firstStale = reading ? rows.find((p) => isStale(p))?.id : undefined
  const group = useRef<HTMLDivElement>(null)
  const colorOf = useMemo(() => tagColorMap(tags), [tags])
  // 行里放几个标签看列表有多宽：窄的时候少放几个、每个完整显示，其余收进"+N"
  const table = useRef<HTMLDivElement>(null)
  const [tagSlots, setTagSlots] = useState(3)
  useLayoutEffect(() => {
    const el = table.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => {
      const w = e!.contentRect.width
      setTagSlots(w >= 960 ? 3 : w >= 760 ? 2 : 1)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // 有全文命中时行高不一样，不按固定行高只画一部分
  const virtual = !reading && !hitsOf.size && rows.length > VIRTUAL_FROM
  const [win, setWin] = useState({ start: 0, end: 60 })

  // 只画滚动区域里看得见的行，上下各多画一些；1 万篇也不卡
  useLayoutEffect(() => {
    if (!virtual) return
    const g = group.current
    const sc = g?.closest('.main') as HTMLElement | null
    if (!g || !sc) return
    const update = () => {
      const top = g.getBoundingClientRect().top - sc.getBoundingClientRect().top
      const first = Math.floor(-top / ROW)
      const start = Math.max(0, first - OVERSCAN)
      const end = Math.min(rows.length, Math.max(0, first) + Math.ceil(sc.clientHeight / ROW) + OVERSCAN)
      setWin((w) => (w.start === start && w.end === end ? w : { start, end }))
    }
    update()
    sc.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      sc.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [virtual, rows.length])
  const shown = virtual ? rows.slice(win.start, win.end) : rows

  /** 键盘选到还没画出来的行：先滚过去，画出来后再聚焦 */
  const reveal = (i: number, id: string) => {
    const g = group.current
    const sc = g?.closest('.main') as HTMLElement | null
    if (virtual && g && sc) {
      const rowTop = g.getBoundingClientRect().top - sc.getBoundingClientRect().top + i * ROW
      if (rowTop < 0) sc.scrollTop += rowTop
      else if (rowTop + ROW > sc.clientHeight) sc.scrollTop += rowTop + ROW - sc.clientHeight
    }
    requestAnimationFrame(() => document.getElementById(`row-${id}`)?.focus({ preventScroll: virtual }))
  }

  const onKey = (e: KeyboardEvent) => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) return
    // 以有焦点的那一行为准（刚点过的行，选中状态可能还没更新）
    const focusedId = (e.target as HTMLElement).id?.startsWith('row-') ? (e.target as HTMLElement).id.slice(4) : sel
    const i = rows.findIndex((r) => r.id === focusedId)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (next) {
        setSel(next.id)
        reveal(rows.indexOf(next), next.id)
      }
    }
    if (mod(e) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      return setPicked(new Set(rows.map((r) => r.id)))
    }
    if (e.key === 'Escape' && picked.size) {
      e.stopPropagation()
      return clearPicked()
    }
    if (e.key === 'Enter' && focusedId) read(focusedId)
    if (e.key === 'Escape' && sel) setSel(null)
    if ((e.key === 'Backspace' || e.key === 'Delete') && mod(e)) {
      if (pickedRows.length > 1) return bulkRemove()
      if (sel) onRemove(sel)
    }
    // 1–4：把选中的这篇标成 未读 / 待读 / 在读 / 读过（和右键菜单里的顺序一样）
    const st = STATUSES[Number(e.key) - 1]
    if (st && focusedId && !mod(e) && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      onStatus(focusedId, st)
    }
  }

  return (
    <section className="tray" aria-labelledby="h-list" onKeyDown={onKey}>
      <div className="tray-h tray-h-row">
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <h2 id="h-list" className={label ? 'lbl' : 'sr'} style={{ margin: 0 }}>{label || L('论文', 'Papers')}</h2>
          <span className="big num">
            {rows.length === papers.length ? L(`${papers.length} 篇`, `${papers.length} ${papers.length === 1 ? 'paper' : 'papers'}`) : L(`${rows.length} / ${papers.length} 篇`, `${rows.length} / ${papers.length}`)}
            {live && (() => {
              const n = rows.reduce((sum, p) => sum + (hitsOf.get(p.id)?.total ?? 0), 0)
              const parts = [n ? L(`正文和批注里 ${n} 处`, `${n} ${n === 1 ? 'match' : 'matches'} in text & annotations`) : '', live.pending ? L(`还有 ${live.pending} 篇在读取文字`, `${live.pending} still indexing`) : '']
              return parts.some(Boolean) ? <small className="hits-sum">{parts.filter(Boolean).join(L('，', ', '))}</small> : null
            })()}
          </span>
        </div>
        {statusFilter && (
          <label className="select">
            <span className="sr">{L('按阅读状态筛选', 'Filter by status')}</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as ReadingStatus | '')}>
              <option value="">{L('全部状态', 'All Statuses')}</option>
              {STATUSES.map((st) => <option key={st} value={st}>{statusLabel[st]}</option>)}
            </select>
            <Icon name="down" size={14} />
          </label>
        )}
        {tags.length > 0 && (
          <label className="select">
            <span className="sr">{L('按标签筛选', 'Filter by tag')}</span>
            <select value={tag} onChange={(e) => setTag(e.target.value)}>
              <option value="">{L('全部标签', 'All Tags')}</option>
              {tags.map((t) => <option key={t.tag} value={t.tag}>{L(`${t.tag}（${t.count}）`, `${t.tag} (${t.count})`)}</option>)}
            </select>
            <Icon name="down" size={14} />
          </label>
        )}
        <label className="filter">
          <Icon name="search" size={16} />
          <span className="sr">{L('筛选论文', 'Filter papers')}</span>
          <input ref={filterInput} type="text" placeholder={L('筛选标题、作者、标签', 'Filter title, author, tags')} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQ('')} />
        </label>
      </div>
      {pickedRows.length > 0 && (
        <div className="bulk" role="toolbar" aria-label={L('对选中的论文', 'Selected papers')}>
          <b className="num">{L(`已选 ${pickedRows.length} 篇`, `${pickedRows.length} selected`)}</b>
          <label className="select">
            <span className="sr">{L('把选中的标为', 'Set status')}</span>
            <select value="" onChange={(e) => { const st = e.target.value as ReadingStatus; if (st) bulk((p) => (p.readingStatus === st ? null : { readingStatus: st }), L(`已标为${statusLabel[st]}`, `Marked as ${statusLabel[st]}`)) }}>
              <option value="">{L('标为…', 'Mark as…')}</option>
              {STATUSES.map((st) => <option key={st} value={st}>{statusLabel[st]}</option>)}
            </select>
            <Icon name="down" size={14} />
          </label>
          {folders.length > 0 && (
            <label className="select">
              <span className="sr">{L('把选中的加到文件夹', 'Add to folder')}</span>
              <select value="" onChange={(e) => { const f = folders.find((x) => x.id === e.target.value); if (f) bulk((p) => (p.folderIds.includes(f.id) ? null : { folderIds: [...p.folderIds, f.id] }), L(`已加到"${f.name}"`, `Added to "${f.name}"`)) }}>
                <option value="">{L('加到文件夹…', 'Add to folder…')}</option>
                {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              <Icon name="down" size={14} />
            </label>
          )}
          <label className="filter bulk-tag">
            <span className="sr">{L('给选中的加标签', 'Add tag')}</span>
            <input
              type="text"
              placeholder={L('加标签，回车', 'Add tag, Enter')}
              value={bulkTag}
              list="bulk-tags"
              onChange={(e) => setBulkTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.key !== 'Enter') return
                const t = bulkTag.trim()
                if (!t) return
                bulk((p) => (p.tags.includes(t) ? null : { tags: [...p.tags, t] }), L(`已加上标签"${t}"`, `Tagged "${t}"`))
                setBulkTag('')
              }}
            />
            <datalist id="bulk-tags">{tags.map((t) => <option key={t.tag} value={t.tag} />)}</datalist>
          </label>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn btn-s danger-text" onClick={bulkRemove}><Icon name="trash" size={14} />{L(`移到${trash}`, `Move to ${trash}`)}</button>
          <button type="button" className="btn btn-s" onClick={clearPicked}>{L('取消选择', 'Clear Selection')}</button>
        </div>
      )}
      <div className="card" style={{ overflow: 'hidden' }}>
        <div role="table" ref={table} aria-label={L('论文列表', 'Papers')} aria-rowcount={rows.length} aria-multiselectable="true">
          <div role="row" className="tr th">
            {reading ? (
              <>
                <span role="columnheader">{L('论文', 'Paper')}</span>
                <span role="columnheader">{L('来源', 'Venue')}</span>
                <span role="columnheader" className="r">{L('上次打开', 'Opened')}</span>
              </>
            ) : (
              ([['title', L('论文', 'Paper'), ''], ['venue', L('来源', 'Venue'), ''], ['added', L('加入时间', 'Added'), 'r']] as [SortKey, string, string][]).map(([key, name, cls]) => (
                <span key={key} role="columnheader" className={cls || undefined} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
                  <button type="button" className="th-sort" title={L(`按${name}排序`, `Sort by ${name}`)} onClick={() => sortBy(key)}>
                    {name}
                    {sort.key === key && <span className={'th-arrow' + (sort.desc ? '' : ' up')} aria-hidden="true"><Icon name="down" size={12} /></span>}
                  </button>
                </span>
              ))
            )}
          </div>
          <div role="rowgroup" ref={group}>
            {virtual && win.start > 0 && <div aria-hidden="true" style={{ height: win.start * ROW }} />}
            {shown.map((p, k) => {
              const busy = importing.has(p.id)
              const pr = reading ? progress(p) : null
              const sub = pr
                ? L(`读到第 ${pr.page} / ${pr.total} 页`, `Page ${pr.page} of ${pr.total}`)
                : busy
                  ? L('正在识别标题和作者…', 'Identifying title and authors…')
                  : downloading.has(p.id)
                    ? [authorLine(p, 3, locale), p.year, L('正在下载 PDF…', 'Downloading PDF…')].filter(Boolean).join(' · ')
                    : showMatchHint(p) && p.matchIssue
                      ? hints[p.matchIssue]
                      : [authorLine(p, 3, locale), p.year].filter(Boolean).join(' · ')
              return (
                <Fragment key={p.id}>
                {p.id === firstStale && <div className="tr-sep" role="presentation">{L('最近没碰 · 超过 30 天没打开', 'Inactive · Not opened in over 30 days')}</div>}
                <div
                  id={`row-${p.id}`}
                  role="row"
                  aria-rowindex={(virtual ? win.start : 0) + k + 2}
                  tabIndex={0}
                  className={'tr td' + (shownSel === p.id || picked.has(p.id) ? ' sel' : '') + (reading && isStale(p) ? ' stale' : '') + (hitsOf.has(p.id) ? ' has-hits' : '')}
                  aria-selected={picked.size ? picked.has(p.id) : shownSel === p.id}
                  onPointerDown={() => (byPointer.current = true)}
                  onClick={(e) => {
                    if (mod(e) || e.shiftKey) return pickClick(p.id, e)
                    if (picked.size) clearPicked()
                    anchor.current = p.id
                    clickRow(p.id, e.detail)
                  }}
                  onDoubleClick={(e) => !mod(e) && !e.shiftKey && read(p.id)}
                  onFocus={() => {
                    if (byPointer.current) byPointer.current = false
                    else setSel(p.id)
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    cancelClick()
                    setSel(p.id)
                    setMenu({ p, x: Math.min(e.clientX, window.innerWidth - 216), y: Math.max(8, Math.min(e.clientY, window.innerHeight - 470)) })
                  }}
                  draggable
                  onDragStart={(e) => {
                    // 拖的是选中的几篇里的一篇：一起拖
                    e.dataTransfer.setData(PAPER_DRAG_TYPE, picked.has(p.id) ? pickedRows.map((x) => x.id).join(',') : p.id)
                    e.dataTransfer.effectAllowed = 'link'
                  }}
                >
                  <div role="cell" className="cell-paper">
                    <span className={`thumb st-${p.readingStatus}` + (p.files.length ? '' : ' nofile')} title={statusLabel[p.readingStatus]}>
                      {busy || downloading.has(p.id) ? <Spinner /> : <Icon name={p.readingStatus === 'inbox' ? 'file' : STATUS_ICON[p.readingStatus]} size={14} />}
                      {isNew(p) && !busy && <span className="new-dot" />}
                      <span className="sr">{statusLabel[p.readingStatus]}</span>
                    </span>
                    <span className="rt">
                      <b className={'row-title' + (p.readingStatus === 'done' ? ' read' : '')} title={p.title}>{live ? <Marked text={p.title} q={query} /> : p.title}</b>
                      {sub && <small>{sub}</small>}
                      {(() => {
                        const h = hitsOf.get(p.id)
                        if (!h || !onOpenHit) return null
                        const shown = h.hits.slice(0, HITS_SHOWN)
                        const more = h.total - shown.length
                        const first = h.hits.find((x) => x.kind === 'page') ?? h.hits[0]!
                        return (
                          <span className="hits">
                            {shown.map((hit, i) => <HitLine key={i} hit={hit} onOpen={() => onOpenHit(p.id, hit, query)} />)}
                            {more > 0 && <button type="button" className="hits-more" onClick={(e) => { e.stopPropagation(); onOpenHit(p.id, first, query) }} onDoubleClick={(e) => e.stopPropagation()}>{L(`还有 ${more} 处`, `${more} more`)}</button>}
                          </span>
                        )
                      })()}
                      {pr && <span className="row-progress" aria-hidden="true"><i style={{ width: `${Math.round((pr.page / pr.total) * 100)}%` }} /></span>}
                    </span>
                    {p.tags.length > 0 && (
                      <span className="row-tags" title={p.tags.join(', ')}>
                        {p.tags.slice(0, tagSlots).map((t) => <span key={t} className={'row-tag' + (colorOf.has(t) ? ` tc tc-${colorOf.get(t)}` : '')}>{t}</span>)}
                        {p.tags.length > tagSlots && <span className="row-tag more">+{p.tags.length - tagSlots}</span>}
                      </span>
                    )}
                  </div>
                  <div role="cell" className="cell-muted" title={p.venue}>{p.venue ? shortVenue(p.venue) : '—'}</div>
                  <div role="cell" className="r cell-muted num">{addedLabel(reading ? p.lastOpenedAt ?? p.addedAt : p.addedAt, new Date(), locale)}</div>
                </div>
                </Fragment>
              )
            })}
            {virtual && win.end < rows.length && <div aria-hidden="true" style={{ height: (rows.length - win.end) * ROW }} />}
            {noteHits.length > 0 && onOpenNote && (
              <>
                <div className="tr-sep" role="presentation">{L('笔记', 'Notes')}</div>
                {noteHits.map((h) => (
                  <div key={h.id} role="row" className="tr td note-hit" tabIndex={0} onClick={() => onOpenNote(h.id)} onKeyDown={(e) => e.key === 'Enter' && onOpenNote(h.id)}>
                    <div role="cell" className="cell-paper">
                      <span className="thumb note"><Icon name="notes" size={14} /></span>
                      <span className="rt">
                        <b className="row-title"><Marked text={h.note.title} q={query} /></b>
                        {h.match ? <small>{h.before}<mark className="q">{h.match}</mark>{h.after}</small> : <small>{h.note.excerpt}</small>}
                      </span>
                    </div>
                    <div role="cell" className="cell-muted">{L('笔记', 'Note')}</div>
                    <div role="cell" className="r cell-muted num">{addedLabel(h.note.updatedAt, new Date(), locale)}</div>
                  </div>
                ))}
              </>
            )}
            {rows.length === 0 && noteHits.length === 0 && (
              <div className="table-empty">
                {papers.length === 0 ? L('这里还没有论文。', 'No papers here yet.') : L('没有符合筛选条件的论文。', 'No papers match your filters.')}
                {(q || tag) && <button type="button" className="link" onClick={() => { setQ(''); setTag('') }}>{L('清除筛选', 'Clear filters')}</button>}
              </div>
            )}
          </div>
        </div>
      </div>
      {menu && (
        <div className="menu row-menu" role="menu" aria-label={menu.p.title} style={{ left: menu.x, top: menu.y }} onContextMenu={(e) => e.preventDefault()}>
          {menu.p.files.length > 0 && <button type="button" role="menuitem" onClick={() => { setMenu(null); read(menu.p.id) }}>{progress(menu.p) ? L('继续读', 'Continue Reading') : L('开始读', 'Read')}</button>}
          {menu.p.files.length > 0 && !isWeb && <button type="button" role="menuitem" onClick={() => { setMenu(null); void api.library.showInFinder(menu.p.id) }}>{L(`在${filesApp}中显示 PDF`, `Show PDF in ${filesApp}`)}</button>}
          {menu.p.files.length > 0 && <div className="menu-sep" role="separator" />}
          <p className="menu-sub-h">{L('阅读状态', 'Reading Status')}</p>
          {STATUSES.map((st) => (
            <button key={st} type="button" role="menuitemradio" aria-checked={menu.p.readingStatus === st} onClick={() => { setMenu(null); onStatus(menu.p.id, st) }}>{statusLabel[st]}<kbd>{STATUSES.indexOf(st) + 1}</kbd></button>
          ))}
          <div className="menu-sep" role="separator" />
          <p className="menu-sub-h">{L('复制引用', 'Copy Citation')}</p>
          {STYLES.map(([s, name]) => <button key={s} type="button" role="menuitem" onClick={() => copyCite(menu.p, s, name)}>{name}</button>)}
          <div className="menu-sep" role="separator" />
          <button type="button" role="menuitem" onClick={() => exportOne(menu.p, 'bibtex')}>{L('导出 BibTeX…', 'Export BibTeX…')}</button>
          <button type="button" role="menuitem" onClick={() => exportOne(menu.p, 'ris')}>{L('导出 RIS…', 'Export RIS…')}</button>
          <div className="menu-sep" role="separator" />
          <button type="button" role="menuitem" className="danger" onClick={() => { setMenu(null); onRemove(menu.p.id) }}>{L(`移到${trash}`, `Move to ${trash}`)}</button>
        </div>
      )}
    </section>
  )
}
