// 在 PDF.js 的页面上叠一层高亮。用百分比定位，缩放时不用重画；
// PDF.js 重绘页面时会清掉这一层，所以每次 pagerendered 都补上。
// 有评论的高亮在页边放一个小标记（跟 Apple Books、Readwise 一样）：悬停看评论，点一下打开。
// 标记在文字层上面一层，只有标记本身能点，不挡选字。
import type { Annotation, PdfRect } from '@flax/core'
import { rectToPercent, type PageViewLike } from './geometry'

const LAYER = 'hl-layer'
const MARKS = 'hl-marks'
const NOTE_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 5.5h14v10H10l-4 3.5v-3.5H5z"/></svg>'

export interface DisplayRect {
  rect: PdfRect
}

/**
 * 解决相邻两行高亮在紧排或回退字体（如中文 PingFang/Songti）下因行框过高导致的纵向重叠：
 * - 不重叠的正常行保持原样（不裁切字母上下沿，适配各种 PDF）；
 * - 只有横向相交且确实属于相邻两行（纵向重叠 < 较小行高的一半）的高亮才会从中线分开，留出微小缝隙，
 *   避免同一高亮层里半透明色块叠加出深色接缝；
 * - 同一行上的双重高亮（纵向重叠 ≥ 一半）不做裁切；不改数据库里的原始坐标，也不影响下划线/批注虚线。
 */
export function fitHighlightRects(items: DisplayRect[], gapPt = 1.0): PdfRect[] {
  const out = items.map(({ rect }): PdfRect => [
    Math.min(rect[0], rect[2]),
    Math.min(rect[1], rect[3]),
    Math.max(rect[0], rect[2]),
    Math.max(rect[1], rect[3])
  ])
  const orig = out.map((r) => [...r] as PdfRect)
  for (let i = 0; i < out.length; i++) {
    const a = out[i]!
    for (let j = i + 1; j < out.length; j++) {
      const b = out[j]!
      // 横向不重叠就不可能互相遮挡
      if (a[2] <= b[0] || b[2] <= a[0]) continue
      const ha = a[3] - a[1]
      const hb = b[3] - b[1]
      const overlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
      if (overlap <= 0) continue
      // 同一行上的重叠高亮不动，只处理上下相邻两行
      if (overlap >= Math.min(ha, hb) * 0.5) continue
      // PDF 坐标 y 向上增大：centerA > centerB 说明 a 在上方、b 在下方
      const upper = a[1] + a[3] >= b[1] + b[3] ? a : b
      const lower = upper === a ? b : a
      const mid = (upper[1] + lower[3]) / 2
      const pad = Math.min(gapPt, (upper[3] - mid) * 0.25, (mid - lower[1]) * 0.25)
      if (upper[1] < mid + pad) upper[1] = mid + pad
      if (lower[3] > mid - pad) lower[3] = mid - pad
    }
  }
  // 如果某一行只有一侧被收紧（如多行高亮的首行底部、末行顶部），镜像收紧另一侧，保持整段行高视觉一致且居中；
  // 未发生重叠的正常行 trim 为 0，完全不受影响
  for (let i = 0; i < out.length; i++) {
    const r = out[i]!
    const o = orig[i]!
    const trimBottom = r[1] - o[1]
    const trimTop = o[3] - r[3]
    const maxTrim = (o[3] - o[1]) * 0.25
    if (trimBottom > 0 && trimTop === 0) r[3] -= Math.min(trimBottom, maxTrim)
    else if (trimTop > 0 && trimBottom === 0) r[1] += Math.min(trimTop, maxTrim)
  }
  return out
}

export function drawPage(view: PageViewLike, annotations: Annotation[], activeId: string | null): void {
  let layer = view.div.querySelector<HTMLDivElement>(`:scope > .${LAYER}`)
  if (!layer) {
    layer = document.createElement('div')
    layer.className = LAYER
    layer.setAttribute('aria-hidden', 'true')
    // 放在文字层下面：文字仍然能选中
    const text = view.div.querySelector(':scope > .textLayer')
    view.div.insertBefore(layer, text)
  }
  let marks = view.div.querySelector<HTMLDivElement>(`:scope > .${MARKS}`)
  if (!marks) {
    marks = document.createElement('div')
    marks.className = MARKS
    view.div.appendChild(marks)
  }
  const frag = document.createDocumentFragment()
  const markFrag = document.createDocumentFragment()
  const pageAnnos = annotations.filter((a) => a.page === view.id - 1)
  // 先收集本页所有高亮矩形并按实际情况化解相邻行重叠（包含不同批注之间）
  const hlItems: DisplayRect[] = []
  const hlMeta: { a: Annotation }[] = []
  for (const a of pageAnnos) {
    if (a.type !== 'highlight') continue
    for (const r of a.target.rects) {
      hlItems.push({ rect: [r[0] - 1, r[1], r[2] + 1, r[3]] })
      hlMeta.push({ a })
    }
  }
  const fitted = fitHighlightRects(hlItems)
  for (let i = 0; i < fitted.length; i++) {
    const a = hlMeta[i]!.a
    const p = rectToPercent(view, fitted[i]!)
    const el = document.createElement('div')
    el.className = `hl hl-${a.type} hl-c-${a.color}` + (a.id === activeId ? ' hl-active' : '')
    el.style.cssText = `left:${p.left}%;top:${p.top}%;width:${p.width}%;height:${p.height}%`
    frag.appendChild(el)
  }
  for (const a of pageAnnos) {
    if (a.type !== 'highlight') {
      for (const r of a.target.rects) {
        // 文字层的字宽和画出来的字形差一点，左右各放宽 1pt
        const p = rectToPercent(view, [r[0] - 1, r[1], r[2] + 1, r[3]])
        const el = document.createElement('div')
        el.className = `hl hl-${a.type} hl-c-${a.color}` + (a.id === activeId ? ' hl-active' : '')
        el.style.cssText = `left:${p.left}%;top:${p.top}%;width:${p.width}%;height:${p.height}%`
        frag.appendChild(el)
      }
    }
    const comment = a.comment?.trim()
    const first = a.target.rects[0]
    if (comment && first) {
      // 放在离高亮近的那一侧页边，和高亮第一行对齐
      const p = rectToPercent(view, first)
      const right = p.left + p.width / 2 > 50
      const m = document.createElement('div')
      m.className = `hl-mark ${a.type === 'note' ? 'hl-q' : `hl-c-${a.color}`}` + (right ? ' right' : ' left') + (a.id === activeId ? ' on' : '')
      m.dataset['anno'] = a.id
      m.dataset['comment'] = comment.length > 160 ? comment.slice(0, 160) + '…' : comment
      m.style.cssText = `top:${p.top + p.height / 2}%`
      m.innerHTML = NOTE_ICON
      markFrag.appendChild(m)
    }
  }
  layer.replaceChildren(frag)
  marks.replaceChildren(markFrag)
}
