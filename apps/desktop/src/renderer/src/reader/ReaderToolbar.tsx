// 页面底部居中的工具栏，照 Figma 编辑页面的做法：工具平铺，当前工具实心高亮，悬停显示名字和快捷键。
// 按住空格临时变抓手、松开回来，Esc 回到选择（这些逻辑在 Reader 里）。
import { useEffect, useRef, useState } from 'react'
import type { HighlightColor } from '@flax/core'
import { Icon } from '../components/Icon'
import { useL, useLocale } from '../lib/i18n'
import { colorLabel, COLORS } from './colors'

export type Tool = 'select' | 'hand' | 'highlight' | 'underline'

/** colorFor：选中了一条批注时，颜色按钮改的是它（比如"这条批注"）；没选中时改的是之后新标注的颜色 */
export function ReaderToolbar({ tool, color, colorFor, onTool, onColor }: { tool: Tool; color: HighlightColor; colorFor: string | null; onTool: (t: Tool) => void; onColor: (c: HighlightColor) => void }) {
  const l = useL()
  const { locale } = useLocale()
  const tools: { id: Tool; label: string; key: string; icon: 'textcursor' | 'hand' | 'highlight' | 'underline' }[] = [
    { id: 'select', label: l('选择文字', 'Select text'), key: 'V', icon: 'textcursor' },
    { id: 'hand', label: l('移动页面', 'Pan page'), key: 'H', icon: 'hand' },
    { id: 'highlight', label: l('高亮', 'Highlight'), key: 'M', icon: 'highlight' },
    { id: 'underline', label: l('下划线', 'Underline'), key: 'U', icon: 'underline' }
  ]
  const [colors, setColors] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!colors) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setColors(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setColors(false))
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', esc, true)
    }
  }, [colors])

  const foundColor = COLORS.find((c) => c.id === color)
  const name = foundColor ? colorLabel(foundColor, locale) : ''
  const label = colorFor ? l(`${colorFor}的颜色：${name}`, `Color for ${colorFor}: ${name}`) : l(`标注颜色：${name}`, `Annotation color: ${name}`)

  return (
    <div className="reader-toolbar" ref={root} role="toolbar" aria-label={l('工具', 'Tools')}>
      {tools.map((t, i) => (
        <span key={t.id} className="tb-slot">
          {i === 2 && <span className="tb-sep" />}
          <button type="button" className="tb-btn" aria-pressed={tool === t.id} aria-label={t.label} title={`${t.label}  ${t.key}`} onClick={() => onTool(t.id)}>
            <Icon name={t.icon} size={18} />
          </button>
        </span>
      ))}
      <button type="button" className="tb-btn tb-color-btn" aria-label={label} title={label} aria-haspopup="true" aria-expanded={colors} onClick={() => setColors(!colors)}>
        <span className={`tb-dot sw-${color}`} />
      </button>
      {colors && (
        <div className="tb-colors" role="group" aria-label={l('标注颜色', 'Annotation colors')}>
          {COLORS.map((c) => {
            const cl = colorLabel(c, locale)
            return <button key={c.id} type="button" className={`swatch sw-${c.id}`} aria-label={cl} title={cl} aria-pressed={color === c.id} onClick={() => { onColor(c.id); setColors(false) }} />
          })}
        </div>
      )}
    </div>
  )
}
