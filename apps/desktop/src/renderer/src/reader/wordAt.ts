// 论文正文里的双击选词：兼容 PDF.js 按字形/连字拆开的多段 <span>（例如 "ﬁ" + "rm"）与跨段空格，
// 避免在 position: absolute 的 .textLayer 里被 span 边界截断或选偏。

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

export interface TextPiece {
  node: Text
  text: string
  rect: Box
}

export interface WordSpan {
  startPiece: number
  startOffset: number
  endPiece: number
  endOffset: number
  word: string
}

const BLOCK_SEL = 'p, h1, h2, h3, h4, h5, h6, li, figcaption, td, th, blockquote, pre, .ltx_p, .ltx_bibitem, .textLayer, .flax-html'

const heightOf = (b: Box) => Math.max(1, b.bottom - b.top)

/** 两个文本片断是否在同一个视觉行上（纵向重叠，且横向未跳到前一列或下一行） */
export function sameVisualLine(prev: Box, next: Box): boolean {
  const overlap = Math.min(prev.bottom, next.bottom) - Math.max(prev.top, next.top)
  const minH = Math.min(heightOf(prev), heightOf(next))
  if (overlap <= minH * 0.25) return false
  const maxH = Math.max(heightOf(prev), heightOf(next))
  // 从左到右在同一行：允许字距或词间空格，不允许跳行回退或跨栏大空白
  return next.left >= prev.left - 4 && next.left - prev.right <= maxH * 2
}

function pieceBox(node: Text): Box | null {
  const r = document.createRange()
  r.selectNodeContents(node)
  const b = r.getBoundingClientRect()
  if (b.width < 0.5 && b.height < 0.5) return null
  return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }
}

/** 从视觉同一行的多个文本片断中，找出光标位置所在的完整单词 */
export function wordBoundsInPieces(pieces: TextPiece[], hitIndex: number, hitOffset: number): WordSpan[] {
  if (hitIndex < 0 || hitIndex >= pieces.length) return []
  let full = ''
  const spans: { piece: number; from: number; to: number }[] = []
  let globalOffset = 0

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i]!
    if (i > 0) {
      const prev = pieces[i - 1]!
      const minH = Math.min(heightOf(prev.rect), heightOf(p.rect))
      // PDF.js 有时把两个相邻词放在两个 <span> 里而不放空格字符，用视觉间距补出分隔
      if (p.rect.left - prev.rect.right > minH * 0.16 && !/\s$/.test(prev.text) && !/^\s/.test(p.text)) {
        full += ' '
      }
    }
    const from = full.length
    full += p.text
    const to = full.length
    spans.push({ piece: i, from, to })
    if (i === hitIndex) globalOffset = from + Math.max(0, Math.min(p.text.length, hitOffset))
  }

  const seg = new Intl.Segmenter(undefined, { granularity: 'word' })
  const segments = [...seg.segment(full)]
  const toWordSpan = (s: Intl.SegmentData): WordSpan | null => {
    const startIdx = s.index
    const endIdx = s.index + s.segment.length
    const startEntry = spans.find((x) => startIdx >= x.from && startIdx < x.to)
    const endEntry = spans.find((x) => endIdx > x.from && endIdx <= x.to)
    if (!startEntry || !endEntry) return null
    return {
      startPiece: startEntry.piece,
      startOffset: startIdx - startEntry.from,
      endPiece: endEntry.piece,
      endOffset: endIdx - endEntry.from,
      word: s.segment
    }
  }

  // 直接命中词内部时只返回这一个词；落在边界/空格上时给出左右候选，后面按坐标距离选最近的一个
  const direct = segments.find((s) => s.isWordLike && globalOffset >= s.index && globalOffset < s.index + s.segment.length)
  if (direct) {
    const span = toWordSpan(direct)
    return span ? [span] : []
  }

  const out: WordSpan[] = []
  const seen = new Set<number>()
  for (const probe of [globalOffset - 1, globalOffset + 1]) {
    if (probe < 0 || probe >= full.length) continue
    const hit = segments.find((s) => s.isWordLike && probe >= s.index && probe < s.index + s.segment.length)
    if (!hit || seen.has(hit.index)) continue
    seen.add(hit.index)
    const span = toWordSpan(hit)
    if (span) out.push(span)
  }
  return out
}

function caretAtPoint(x: number, y: number): { node: Node; offset: number } | null {
  if (typeof document.caretPositionFromPoint === 'function') {
    const pos = document.caretPositionFromPoint(x, y)
    return pos ? { node: pos.offsetNode, offset: pos.offset } : null
  }
  const legacy = (document as unknown as { caretRangeFromPoint?: (cx: number, cy: number) => Range | null }).caretRangeFromPoint
  const r = legacy?.call(document, x, y)
  return r ? { node: r.startContainer, offset: r.startOffset } : null
}

function rectDistance(x: number, y: number, rects: DOMRectList | DOMRect[]): number {
  let best = Infinity
  for (const r of rects) {
    if (r.width < 0.5 && r.height < 0.5) continue
    const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0
    const d = Math.hypot(dx, dy)
    if (d < best) best = d
  }
  return best
}

function resolveHitTextNode(pos: { node: Node; offset: number }, scope: HTMLElement, x: number, y: number): { node: Text; offset: number } | null {
  if (pos.node.nodeType === Node.TEXT_NODE) return { node: pos.node as Text, offset: pos.offset }
  const el = pos.node as Element
  const child = el.childNodes[pos.offset]
  if (child?.nodeType === Node.TEXT_NODE) return { node: child as Text, offset: 0 }
  // caretPositionFromPoint 落在空白/元素边界时，在该行找离点击点最近的文本节点
  const walk = document.createTreeWalker(el.closest(BLOCK_SEL) ?? scope, NodeFilter.SHOW_TEXT)
  let best: { node: Text; offset: number; dist: number } | null = null
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const t = n as Text
    if (!t.data) continue
    const box = pieceBox(t)
    if (!box) continue
    const dist = rectDistance(x, y, [new DOMRect(box.left, box.top, box.right - box.left, box.bottom - box.top)])
    if (dist <= 8 && (!best || dist < best.dist)) {
      best = { node: t, offset: x <= box.left ? 0 : x >= box.right ? t.data.length : Math.floor(t.data.length / 2), dist }
    }
  }
  return best ? { node: best.node, offset: best.offset } : null
}

function collectLinePieces(scope: HTMLElement, hitNode: Text): { pieces: TextPiece[]; hitIndex: number } | null {
  const hitBox = pieceBox(hitNode)
  if (!hitBox) return null

  const before: TextPiece[] = []
  const wPrev = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  wPrev.currentNode = hitNode
  let leftMost = hitBox
  for (let n = wPrev.previousNode(); n; n = wPrev.previousNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if ((n as Element).tagName === 'BR') break
      continue
    }
    const t = n as Text
    if (!t.data) continue
    const b = pieceBox(t)
    if (!b) continue
    if (!sameVisualLine(b, leftMost)) break
    before.unshift({ node: t, text: t.data, rect: b })
    leftMost = b
  }

  const after: TextPiece[] = []
  const wNext = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  wNext.currentNode = hitNode
  let rightMost = hitBox
  for (let n = wNext.nextNode(); n; n = wNext.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if ((n as Element).tagName === 'BR') break
      continue
    }
    const t = n as Text
    if (!t.data) continue
    const b = pieceBox(t)
    if (!b) continue
    if (!sameVisualLine(rightMost, b)) break
    after.push({ node: t, text: t.data, rect: b })
    rightMost = b
  }

  const pieces = [...before, { node: hitNode, text: hitNode.data, rect: hitBox }, ...after]
  return { pieces, hitIndex: before.length }
}

/** 选中 (x, y) 处的完整单词（跨 PDF.js 相邻 span，不受边缘半字偏移和 span 边界干扰） */
export function selectWordAt(x: number, y: number, root: HTMLElement | null): boolean {
  if (!root) return false
  // 抓手模式下 .textLayer 平时不接收指针事件，临时打开做命中测试
  root.classList.add('hit-text')
  const pos = caretAtPoint(x, y)
  root.classList.remove('hit-text')
  if (!pos || !root.contains(pos.node)) return false

  const baseEl = pos.node.nodeType === Node.TEXT_NODE ? pos.node.parentElement : (pos.node as Element)
  const container = baseEl?.closest('.textLayer, .flax-html') as HTMLElement | null
  if (!container || !root.contains(container)) return false
  const scope = container.classList.contains('flax-html')
    ? ((baseEl?.closest(BLOCK_SEL) as HTMLElement | null) ?? container)
    : container

  const hit = resolveHitTextNode(pos, scope, x, y)
  if (!hit) return false

  const line = collectLinePieces(scope, hit.node)
  if (!line) return false

  const candidates = wordBoundsInPieces(line.pieces, line.hitIndex, hit.offset)
  if (!candidates.length) return false

  let best: { range: Range; dist: number } | null = null
  for (const c of candidates) {
    const start = line.pieces[c.startPiece]!
    const end = line.pieces[c.endPiece]!
    const r = document.createRange()
    r.setStart(start.node, c.startOffset)
    r.setEnd(end.node, c.endOffset)
    const dist = rectDistance(x, y, r.getClientRects())
    if (dist <= 8 && (!best || dist < best.dist)) best = { range: r, dist }
  }
  if (!best) return false

  const sel = window.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(best.range)
  return true
}
