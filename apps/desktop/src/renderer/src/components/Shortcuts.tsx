// 帮助 › 键盘快捷键（⌘/）：一张表列出所有快捷键，Esc 或点外面关掉。
import { useEffect } from 'react'
import { useL, useLocale } from '../lib/i18n'
import { FOCUS_KEY, kbd, trashName } from '../lib/platform'

export function Shortcuts({ onClose }: { onClose: () => void }) {
  const l = useL()
  const { locale } = useLocale()
  const groups: { title: string; keys: [string, string][] }[] = [
    {
      title: l('文献库', 'Library'),
      keys: [
        ['⌘O', l('选择 PDF 添加', 'Add PDF files')],
        ['⇧⌘O', l('添加论文（粘贴 DOI 或 arXiv 链接）', 'Add paper by DOI or arXiv link')],
        ['⌘V', l('在空白处粘贴链接也能添加', 'Paste a link anywhere empty to add')],
        ['⌘K', l('在论文里找', 'Search library')],
        ['↑ ↓', l('选上一篇 / 下一篇', 'Select previous / next paper')],
        [l('⌘点 / ⇧点 / ⌘A', '⌘Click / ⇧Click / ⌘A'), l('多选：一起标状态、加标签、放进文件夹', 'Multi-select: batch status, tags, or folder')],
        ['↩', l('开始读', 'Open in reader')],
        ['1 2 3 4', l('标为未读 / 待读 / 在读 / 读过', 'Set status: Unread / To Read / Reading / Done')],
        ['⌘⌫', l(`移到${trashName(locale)}`, `Move to ${trashName(locale)}`)],
        ['⌘N', l('新建笔记', 'New note')],
        ['⌘,', l('设置', 'Settings')]
      ]
    },
    {
      title: l('阅读', 'Reader'),
      keys: [
        ['V', l('选择文字', 'Select text')],
        ['H', l('移动页面', 'Pan / Hand tool')],
        [l('按住空格', 'Hold Space'), l('临时移动页面', 'Temporarily pan page')],
        ['M', l('高亮', 'Highlight')],
        ['U', l('下划线', 'Underline')],
        ['⌘F', l('在论文里查找', 'Find in paper')],
        ['⌘+ / ⌘− / ⌘0', l('放大 / 缩小 / 还原', 'Zoom in / out / reset')],
        [l('⌘滚轮 / 捏合', '⌘Scroll / Pinch'), l('缩放', 'Zoom')],
        [FOCUS_KEY, l('专注模式', 'Focus mode')],
        ['⌥⌘S', l('显示或隐藏左边栏（页面、目录、批注）', 'Toggle left sidebar (Pages, Outline, Annotations)')],
        ['⌥⌘N', l('显示或隐藏笔记', 'Toggle notes pane')],
        ['⌥⌘A', l('显示或隐藏 AI（可以和笔记并排）', 'Toggle AI pane (can sit side by side with notes)')],
        ['⌘[', l('回到文献库', 'Back to library')],
        ['Esc', l('回到选择工具', 'Return to Select tool')],
        [l('双击一个词', 'Double-click word'), l('翻译（设置里选好翻译服务后）', 'Translate (when translator is configured)')],
        [l('双击图片', 'Double-click figure'), l('放大看（网页版）', 'Inspect figure (arXiv HTML view)')],
        [l('右键', 'Right-click'), l('批注、摘到笔记、问 AI、翻译、复制', 'Annotate, excerpt to note, ask AI, translate, copy')]
      ]
    },
    {
      title: l('笔记', 'Notes'),
      keys: [
        ['[[', l('链接到另一篇笔记', 'Link to another note')],
        ['/', l('插入标题、列表、待办、引用', 'Insert heading, list, task, or quote')],
        ['⌘B / ⌘I / ⌘E', l('加粗 / 斜体 / 代码', 'Bold / Italic / Code')],
        ['⌘K', l('插入链接', 'Insert link')],
        ['⌘L', l('待办', 'Toggle task')],
        [l('⌘点击', '⌘Click'), l('打开链接', 'Open link')],
        [l('点击摘录', 'Click excerpt'), l('跳回论文里的原文', 'Jump back to cited passage in PDF')]
      ]
    }
  ]
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), onClose())
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose])

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet keys-sheet" role="dialog" aria-modal="true" aria-labelledby="keys-h">
        <div className="tray-h tray-h-row">
          <h2 id="keys-h" className="sheet-h" style={{ flex: 1 }}>{l('键盘快捷键', 'Keyboard Shortcuts')}</h2>
          <button type="button" className="btn btn-s" onClick={onClose} autoFocus>{l('完成', 'Done')}</button>
        </div>
        <div className="keys-grid">
          {groups.map((g) => (
            <section key={g.title} className="card keys-card" aria-label={g.title}>
              <h3 className="lbl">{g.title}</h3>
              <dl>
                {g.keys.map(([k, what]) => (
                  <div key={k} className="keys-row"><dt>{what}</dt><dd><kbd>{kbd(k)}</kbd></dd></div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
