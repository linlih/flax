// 侧栏的批注列表：按页分组，一条一行（不再每条一张卡片）。评论用自己的样式，一眼看出哪条写了东西。
// 在列表里点一条：跳过去，并在这一行里展开，直接改评论、换颜色、摘到笔记、复制、删除（跟 Zotero 一样），
// 不再弹页面上的浮动卡片。在页面上点高亮时，列表滚到那一条并标出来。批注多了才显示按颜色、有没有评论筛选。
// 右键一条：添加/编辑评论、摘到笔记、复制原文、删除，和页面上右键高亮一样。
import { useEffect, useMemo, useRef, useState } from 'react'
import { quoteBlock, type Annotation, type HighlightColor } from '@flax/core'
import { Icon } from '../components/Icon'
import { useL, useLocale } from '../lib/i18n'
import { colorLabel, COLORS } from './colors'
import { kbd, mod } from '../lib/platform'

/** 超过这么多条才显示筛选 */
const FILTER_MIN = 8

export function AnnoList({ annos, activeId, expandedId, missing, onSelect, onCollapse, onComment, onColor, onType, onRemove, onToNote, onCopy }: {
  annos: Annotation[]
  /** 网页版里找不到位置的那几条（点了在 PDF 里看） */
  missing?: Set<string>
  /** 选中的那条（列表里点的，或页面上点的） */
  activeId: string | null
  /** 在列表里点的那条：展开编辑 */
  expandedId: string | null
  onSelect: (a: Annotation) => void
  onCollapse: () => void
  onComment: (a: Annotation, text: string) => void
  onColor: (a: Annotation, color: HighlightColor) => void
  onType: (a: Annotation, type: 'highlight' | 'underline') => void
  onRemove: (a: Annotation) => void
  onToNote: (a: Annotation) => void
  onCopy: (a: Annotation) => void
}) {
  const l = useL()
  const { locale } = useLocale()
  const [colors, setColors] = useState<HighlightColor[]>([])
  const [withComment, setWithComment] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  /** 右键菜单 */
  const [menu, setMenu] = useState<{ a: Annotation; x: number; y: number } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const away = (e: PointerEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(null)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setMenu(null))
    const close = () => setMenu(null)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc, true)
    window.addEventListener('blur', close)
    root.current?.addEventListener('scroll', close)
    const list = root.current
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc, true)
      window.removeEventListener('blur', close)
      list?.removeEventListener('scroll', close)
    }
  }, [menu])
  const pick = (fn: (a: Annotation) => void) => () => {
    if (!menu) return
    setMenu(null)
    fn(menu.a)
  }

  // 只写评论的（note）没有颜色，不算进颜色筛选
  const used = useMemo(() => COLORS.filter((c) => annos.some((a) => a.type !== 'note' && a.color === c.id)), [annos])
  const commented = annos.filter((a) => a.comment?.trim()).length
  const filtering = colors.length > 0 || withComment
  const shown = annos.filter((a) => (!colors.length || (a.type !== 'note' && colors.includes(a.color))) && (!withComment || !!a.comment?.trim()))
  const toggleColor = (c: HighlightColor) => setColors((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]))

  // 选中的那条滚进视野（页面上点高亮时也一样）
  useEffect(() => {
    if (!activeId) return
    root.current?.querySelector(`[data-anno="${activeId}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  return (
    <div ref={root} className="anno-list" role="tabpanel">
      {annos.length > FILTER_MIN && (
        <div className="anno-filter" role="toolbar" aria-label={l('筛选批注', 'Filter annotations')}>
          {used.length > 1 && used.map((c) => {
            const cl = colorLabel(c, locale)
            return <button key={c.id} type="button" className={`anno-filter-sw sw-${c.id}`} aria-pressed={colors.includes(c.id)} aria-label={l(`只看${cl}`, `Filter ${cl}`)} title={l(`只看${cl}`, `Only ${cl}`)} onClick={() => toggleColor(c.id)} />
          })}
          {commented > 0 && (
            <button type="button" className="chip toggle" aria-pressed={withComment} onClick={() => setWithComment((v) => !v)}>
              <Icon name="comment" size={13} />{l(`有评论 · ${commented}`, `Notes · ${commented}`)}
            </button>
          )}
          {filtering && <button type="button" className="link anno-filter-clear" onClick={() => { setColors([]); setWithComment(false) }}>{l('全部', 'All')}</button>}
        </div>
      )}
      {annos.length === 0 && <p className="hint anno-empty">{l('用底部工具栏的高亮或下划线，选中文字就标上。', 'Choose Highlight or Underline in the bottom bar and select text to mark it.')}</p>}
      {annos.length > 0 && shown.length === 0 && <p className="hint anno-empty">{l('没有符合的批注。', 'No matching annotations.')}</p>}
      {shown.map((a, i) => (
        <div key={a.id} className="anno-entry">
          {(i === 0 || shown[i - 1]!.page !== a.page) && <div className="anno-page">{l(`第 ${a.page + 1} 页`, `Page ${a.page + 1}`)}</div>}
          <AnnoRow
            a={a}
            on={activeId === a.id}
            missing={!!missing?.has(a.id)}
            menuOn={menu?.a.id === a.id}
            open={expandedId === a.id}
            onSelect={() => onSelect(a)}
            onCollapse={onCollapse}
            onComment={(t) => onComment(a, t)}
            onColor={(c) => onColor(a, c)}
            onType={(t) => onType(a, t)}
            onRemove={() => onRemove(a)}
            onToNote={() => onToNote(a)}
            onCopy={() => onCopy(a)}
            onMenu={(x, y) => setMenu({ a, x, y })}
          />
        </div>
      ))}
      {menu && (
        <div ref={menuRef} className="menu row-menu anno-menu" role="menu" style={{ left: Math.min(menu.x, window.innerWidth - 168), top: Math.min(menu.y, window.innerHeight - 170) }} onMouseDown={(e) => e.preventDefault()}>
          <button type="button" role="menuitem" onClick={pick(onSelect)}>{menu.a.comment?.trim() ? l('编辑评论', 'Edit Note') : l('添加评论', 'Add Note')}</button>
          {menu.a.type !== 'highlight' && <button type="button" role="menuitem" onClick={pick((a) => onType(a, 'highlight'))}>{l('改成高亮', 'Switch to Highlight')}</button>}
          {menu.a.type !== 'underline' && <button type="button" role="menuitem" onClick={pick((a) => onType(a, 'underline'))}>{l('改成下划线', 'Switch to Underline')}</button>}
          <button type="button" role="menuitem" onClick={pick(onToNote)}>{l('摘到笔记', 'Excerpt to Note')}</button>
          <button type="button" role="menuitem" onClick={pick(onCopy)}>{l('复制原文', 'Copy Quote')}</button>
          <div className="menu-sep" />
          <button type="button" role="menuitem" className="danger" onClick={pick(onRemove)}>{l('删除', 'Delete')}</button>
        </div>
      )}
    </div>
  )
}

function AnnoRow({ a, on, missing, menuOn, open, onSelect, onCollapse, onComment, onColor, onType, onRemove, onToNote, onCopy, onMenu }: {
  a: Annotation
  on: boolean
  missing: boolean
  /** 右键菜单开着的那条 */
  menuOn: boolean
  open: boolean
  onSelect: () => void
  onCollapse: () => void
  onComment: (text: string) => void
  onColor: (c: HighlightColor) => void
  onType: (type: 'highlight' | 'underline') => void
  onRemove: () => void
  onToNote: () => void
  onCopy: () => void
  onMenu: (x: number, y: number) => void
}) {
  const l = useL()
  const { locale } = useLocale()
  const [text, setText] = useState(a.comment ?? '')
  useEffect(() => setText(a.comment ?? ''), [a.comment])
  const save = () => {
    if (text.trim() !== (a.comment ?? '').trim()) onComment(text.trim())
  }
  const comment = a.comment?.trim()

  return (
    <div
      data-anno={a.id}
      className={'anno-item' + (on ? ' on' : '') + (open ? ' open' : '') + (menuOn ? ' menu-on' : '')}
      draggable={!open}
      onContextMenu={(e) => { e.preventDefault(); onMenu(e.clientX, e.clientY) }}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', quoteBlock(a.target.quote.exact, a.page + 1, a.id, a.comment, locale) + '\n')
        e.dataTransfer.effectAllowed = 'copy'
      }}
    >
      <span className={a.type === 'note' ? 'anno-bar note' : `anno-bar sw-${a.color}`} aria-hidden="true" />
      <div className="anno-body">
        <button type="button" className="anno-main" onClick={onSelect} aria-expanded={open}>
          <span className={'anno-quote' + (a.type === 'underline' ? ' ul' : '')}>{a.target.quote.exact}</span>
          {comment && !open && <span className="anno-comment"><Icon name="comment" size={13} />{comment}</span>}
          {missing && <span className="anno-missing" title={l('网页版里找不到这段，点一下在 PDF 里看', 'Not found in HTML view — click to view in PDF')}>{l('网页版里没有 · 在 PDF 里看', 'Not in HTML · View in PDF')}</span>}
        </button>
        {open && (
          <div className="anno-edit">
            <label className="anno-card-note">
              <span className="sr">{l('评论', 'Note')}</span>
              <textarea
                rows={1}
                placeholder={kbd(l('写点什么…（⌘↩ 保存）', 'Add a note… (⌘↩ to save)'))}
                value={text}
                autoFocus
                onChange={(e) => setText(e.target.value)}
                onBlur={save}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && mod(e)) { e.preventDefault(); save(); onCollapse() }
                  if (e.key === 'Escape') { e.stopPropagation(); save(); onCollapse() }
                }}
              />
            </label>
            <div className="anno-edit-row">
              <div className="seg-s" role="radiogroup" aria-label={l('标注样式', 'Annotation style')}>
                <button type="button" role="radio" aria-checked={a.type === 'highlight'} aria-label={l('高亮', 'Highlight')} title={l('改成高亮', 'Switch to Highlight')} onClick={() => onType('highlight')}><Icon name="highlight" size={14} /></button>
                <button type="button" role="radio" aria-checked={a.type === 'underline'} aria-label={l('下划线', 'Underline')} title={l('改成下划线', 'Switch to Underline')} onClick={() => onType('underline')}><Icon name="underline" size={14} /></button>
              </div>
              {COLORS.map((c) => {
                const cl = colorLabel(c, locale)
                return <button key={c.id} type="button" className={`swatch swatch-s sw-${c.id}`} aria-label={cl} title={cl} aria-pressed={a.type !== 'note' && a.color === c.id} onClick={() => onColor(c.id)} />
              })}
              <span className="grow" />
              <button type="button" className="link" onClick={onToNote}>{l('摘到笔记', 'Excerpt to Note')}</button>
              <button type="button" className="icon-btn tool" aria-label={l('复制原文', 'Copy quote')} title={l('复制原文', 'Copy quote')} onClick={onCopy}><Icon name="copy" size={15} /></button>
              <button type="button" className="icon-btn tool" aria-label={l('删除批注', 'Delete annotation')} title={l('删除批注', 'Delete annotation')} onClick={onRemove}><Icon name="trash" size={15} /></button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
