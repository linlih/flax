import { useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { Folder } from '@flax/core'
import { Icon, type IconName } from './Icon'
import { useL, useLocale } from '../lib/i18n'
import type { View } from '../lib/library'
import { composing, isMac, isWeb, kbd, trashName } from '../lib/platform'
import { api } from '../lib/library'

export const PAPER_DRAG_TYPE = 'application/x-flax-paper-ids'

interface Props {
  view: View
  counts: Partial<Record<View, number>>
  folders: Folder[]
  onSelect: (v: View) => void
  onCreateFolder: (name: string) => void
  onRenameFolder: (id: string, name: string) => void
  onRemoveFolder: (id: string) => void
  onDropToFolder: (folderId: string, paperIds: string[]) => void
  onSearch: () => void
  /** 同步出了问题，或者还有 PDF 在传：在底部说一声，点了去设置。一切正常时不显示 */
  syncNote?: { text: string; error: boolean } | null
}

const SIDE_MIN = 200
const SIDE_MAX = 400
const SIDE_KEY = 'sidebar.w'

function savedWidth(): number {
  try {
    const n = Number(localStorage.getItem(SIDE_KEY))
    return n >= SIDE_MIN && n <= SIDE_MAX ? n : 264
  } catch {
    return 264
  }
}

export function Sidebar(p: Props) {
  const L = useL()
  const { locale } = useLocale()
  const libraryItems: { id: View; label: string; icon: IconName }[] = [
    { id: 'reading', label: L('在读', 'Reading'), icon: 'reading' },
    { id: 'toread', label: L('待读', 'To Read'), icon: 'toread' },
    { id: 'all', label: L('全部论文', 'All Papers'), icon: 'all' }
  ]
  const knowledgeItems: { id: View; label: string; icon: IconName }[] = [
    { id: 'ai', label: L('问全库', 'Ask Library'), icon: 'sparkle' },
    { id: 'terms', label: L('术语', 'Glossary'), icon: 'terms' },
    { id: 'notes', label: L('笔记', 'Notes'), icon: 'notes' }
  ]
  const [width, setWidth] = useState(savedWidth)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [dropOn, setDropOn] = useState<string | null>(null)

  const item = (n: { id: View; label: string; icon: IconName }) => (
    <button key={n.id} type="button" className="side" aria-current={p.view === n.id ? 'page' : undefined} onClick={() => p.onSelect(n.id)}>
      <Icon name={n.icon} />
      <span className="side-l">{n.label}</span>
      {p.counts[n.id] !== undefined && <span className="count num">{p.counts[n.id]}</span>}
    </button>
  )

  const onDrop = (e: DragEvent, folderId: string) => {
    e.preventDefault()
    setDropOn(null)
    const ids = e.dataTransfer.getData(PAPER_DRAG_TYPE)
    if (ids) p.onDropToFolder(folderId, ids.split(','))
  }

  /** 拖右边缘改宽度，松手时记下来 */
  const startResize = (e: ReactPointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = width
    let w = startW
    const move = (ev: PointerEvent) => {
      w = Math.min(SIDE_MAX, Math.max(SIDE_MIN, startW + ev.clientX - startX))
      setWidth(w)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      try {
        localStorage.setItem(SIDE_KEY, String(Math.round(w)))
      } catch {
        // 存不下就只在这次有效
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <nav className="app-sidebar drag" aria-label={L('侧边栏', 'Sidebar')} style={{ '--side-w': `${width}px` } as CSSProperties}>
      <div className="panel-resize right no-drag" role="separator" aria-orientation="vertical" aria-label={L('拖动调整侧边栏宽度', 'Drag to resize sidebar')} onPointerDown={startResize} />
      {!isMac && !isWeb && (
        <button
          type="button"
          className="icon-btn tool app-menu no-drag"
          aria-label={L('菜单', 'Menu')}
          title={L('菜单', 'Menu')}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            void api.popupMenu(r.left, r.bottom + 4)
          }}
        >
          <Icon name="menu" size={18} />
        </button>
      )}
      <button type="button" className="search no-drag" aria-label={kbd(L('快速搜索（⌘K）', 'Quick Search (⌘K)'))} title={L('在论文里找：标题、作者、标签', 'Search papers: title, author, tags')} onClick={p.onSearch}>
        <Icon name="search" size={16} />
        <span>{L('快速搜索', 'Quick Search')}</span>
        <span className="kbd">{kbd('⌘K')}</span>
      </button>
      <div className="side-scroll no-drag">
        <div className="side-list">{libraryItems.map(item)}</div>
        <div className="side-list">
          <div className="grp">{L('知识', 'Knowledge')}</div>
          {knowledgeItems.map(item)}
        </div>
        <div className="side-list">
          <div className="grp">
            <span>{L('文件夹', 'Folders')}</span>
            <button type="button" className="icon-btn" aria-label={L('新建文件夹', 'New folder')} onClick={() => setAdding(true)}><Icon name="plus" size={14} /></button>
          </div>
          {p.folders.map((f) => {
            const id: View = `folder:${f.id}`
            if (editing === f.id) {
              return <FolderInput key={f.id} initial={f.name} label={L('文件夹名称', 'Folder name')} placeholder={L('文件夹名称', 'Folder name')} onDone={(name) => { setEditing(null); if (name && name !== f.name) p.onRenameFolder(f.id, name) }} />
            }
            return (
              <div key={f.id} className="side-wrap">
                <button
                  type="button"
                  className={'side' + (dropOn === f.id ? ' drop-on' : '')}
                  aria-current={p.view === id ? 'page' : undefined}
                  onClick={() => p.onSelect(id)}
                  onDoubleClick={() => setEditing(f.id)}
                  onContextMenu={(e) => { e.preventDefault(); setMenu(f.id) }}
                  onDragOver={(e) => { if (e.dataTransfer.types.includes(PAPER_DRAG_TYPE)) { e.preventDefault(); setDropOn(f.id) } }}
                  onDragLeave={() => setDropOn(null)}
                  onDrop={(e) => onDrop(e, f.id)}
                >
                  <Icon name="folder" />
                  <span className="side-l" title={f.name}>{f.name}</span>
                  <span className="count num">{p.counts[id] ?? 0}</span>
                </button>
                <button type="button" className="icon-btn side-more" aria-label={L(`${f.name}的更多操作`, `More actions for ${f.name}`)} onClick={() => setMenu(menu === f.id ? null : f.id)}><Icon name="more" size={14} /></button>
                {menu === f.id && (
                  <div className="menu" role="menu" onMouseLeave={() => setMenu(null)}>
                    <button type="button" role="menuitem" onClick={() => { setMenu(null); setEditing(f.id) }}>{L('重命名', 'Rename')}</button>
                    <button type="button" role="menuitem" className="danger" onClick={() => { setMenu(null); p.onRemoveFolder(f.id) }}>{L('删除文件夹', 'Delete Folder')}</button>
                    <p className="menu-hint">{L('论文不会被删除', 'Papers will not be deleted')}</p>
                  </div>
                )}
              </div>
            )
          })}
          {adding && <FolderInput initial="" label={L('新文件夹名称', 'New folder name')} placeholder={L('文件夹名称', 'Folder name')} onDone={(name) => { setAdding(false); if (name) p.onCreateFolder(name) }} />}
          {!adding && p.folders.length === 0 && <p className="side-empty">{L('把论文拖到文件夹里分组。一篇可以在多个文件夹里。', 'Drag papers here to group them. A paper can belong to multiple folders.')}</p>}
        </div>
      </div>
      <div className="no-drag">
        {p.syncNote && (
          <button type="button" className={'side side-sync' + (p.syncNote.error ? ' err' : '')} title={L('打开同步设置', 'Open Sync Settings')} onClick={() => p.onSelect('settings')}>
            <Icon name={p.syncNote.error ? 'warn' : 'sync'} />
            <span className="side-l">{p.syncNote.text}</span>
          </button>
        )}
        {/* 废纸篓里有东西（或者正开着）才显示 */}
        {((p.counts.trash ?? 0) > 0 || p.view === 'trash') && (
          <button type="button" className="side" aria-current={p.view === 'trash' ? 'page' : undefined} onClick={() => p.onSelect('trash')}>
            <Icon name="trash" />
            <span className="side-l">{trashName(locale)}</span>
            <span className="count num">{p.counts.trash ?? 0}</span>
          </button>
        )}
        <button type="button" className="side" aria-current={p.view === 'settings' ? 'page' : undefined} onClick={() => p.onSelect('settings')}>
          <Icon name="settings" />
          <span>{L('设置', 'Settings')}</span>
        </button>
      </div>
    </nav>
  )
}

function FolderInput({ initial, label, placeholder, onDone }: { initial: string; label: string; placeholder: string; onDone: (name: string) => void }) {
  const [v, setV] = useState(initial)
  // Enter 和失去焦点都会结束编辑，只处理第一次
  const done = useRef(false)
  const finish = (name: string) => {
    if (done.current) return
    done.current = true
    onDone(name)
  }
  const key = (e: KeyboardEvent) => {
    if (composing(e)) return
    if (e.key === 'Enter') finish(v.trim())
    if (e.key === 'Escape') finish('')
  }
  return (
    <label className="side side-input">
      <Icon name="folder" />
      <span className="sr">{label}</span>
      <input autoFocus value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onKeyDown={key} onBlur={() => finish(v.trim())} />
    </label>
  )
}
