// 修正 PDF.js TextLayer 字体回退与整行 span 的横向累计偏移：
// 1. 结合 PDF 字体元数据与字体名识别衬线/等宽/常见系统字体，减少单字内度量差异；
// 2. 利用 getOperatorList 中的真实字形排版坐标，把多词 TextItem 拆成逐词 span，消除空格/字距拉伸导致的选区漂移。

export interface FontLike {
  name?: string
  isSerifFont?: boolean
  isMonospace?: boolean
  isType3Font?: boolean
  vertical?: boolean
  fontMatrix?: number[]
}

export interface GlyphOpItem {
  unicode?: string
  width: number
  isSpace?: boolean
}

export interface OperatorListLike {
  fnArray: number[] | ArrayLike<number>
  argsArray: unknown[]
}

export interface TextOps {
  save: number
  restore: number
  transform: number
  paintFormXObjectBegin: number
  paintFormXObjectEnd: number
  beginGroup: number
  endGroup: number
  beginText: number
  setCharSpacing: number
  setWordSpacing: number
  setHScale: number
  setLeading: number
  setTextRise: number
  setFont: number
  moveText: number
  setLeadingMoveText: number
  setTextMatrix: number
  nextLine: number
  showText: number
}

export interface PlacedGlyph {
  u: string
  x: number
  y: number
  w: number
}

export interface TextItemLike {
  str?: string
  dir?: string
  width?: number
  height?: number
  transform?: number[]
  fontName?: string
  hasEOL?: boolean
}

/** 名字像衬线体的字体（Times 的各种仿制、LaTeX 的 Computer Modern 等） */
const SERIF =
  /times|roman|nimbusrom|^cm(r|bx|ti|sl|csc|u|mi|sy|ex)\d|^lmroman|^sfrm|^sfbx|^sfti|minion|garamond|georgia|palatino|pagella|termes|stix|cambria|charter|utopia|bookman|century|newcentury|baskerville|caslon|didot|bodoni|cochin|tinos|caladea|libertine|libertinus|sabon|bembo|^fpl|^ppl|serif(?!.*sans)|song|ming|fangsong|kai|batang|mincho/i

const MONOSPACE = /courier|mono|consolas|menlo|monaco|inconsolata|^cmtt\d|^lmtt|^pcr/i

const KNOWN_FAMILIES: [RegExp, string][] = [
  [/georgia/i, 'Georgia, serif'],
  [/palatino|pagella/i, 'Palatino, "Palatino Linotype", serif'],
  [/timesnewroman|times[\s-]?roman|^times$/i, '"Times New Roman", Times, serif'],
  [/garamond/i, 'Garamond, serif'],
  [/cambria/i, 'Cambria, serif'],
  [/baskerville/i, 'Baskerville, serif'],
  [/arial/i, 'Arial, sans-serif'],
  [/helvetica/i, 'Helvetica, Arial, sans-serif'],
  [/verdana/i, 'Verdana, sans-serif'],
  [/courier/i, '"Courier New", Courier, monospace']
]

const INVISIBLE_OR_SPACE = /^[\s\u200B-\u200D\uFEFF]+$/
const DEFAULT_FONT_MATRIX = [0.001, 0, 0, 0.001, 0, 0]

/** 根据 PDF 字体属性和去前缀后的名称决定 TextLayer 使用的 CSS fontFamily */
export function resolveTextLayerFontFamily(currentFamily: string, font: FontLike | null | undefined): string {
  if (!font) return currentFamily
  const clean = String(font.name ?? '').replace(/^[A-Z]{6}\+/, '')
  for (const [re, css] of KNOWN_FAMILIES) {
    if (re.test(clean)) return css
  }
  if (currentFamily !== 'sans-serif') return currentFamily
  if (font.isMonospace || MONOSPACE.test(clean)) return 'monospace'
  if (font.isSerifFont || SERIF.test(clean)) return 'serif'
  return currentFamily
}

function mulMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0]! * m2[0]! + m1[2]! * m2[1]!,
    m1[1]! * m2[0]! + m1[3]! * m2[1]!,
    m1[0]! * m2[2]! + m1[2]! * m2[3]!,
    m1[1]! * m2[2]! + m1[3]! * m2[3]!,
    m1[0]! * m2[4]! + m1[2]! * m2[5]! + m1[4]!,
    m1[1]! * m2[4]! + m1[3]! * m2[5]! + m1[5]!
  ]
}

interface GraphicsState {
  ctm: number[]
  textMatrix: number[] | null
  font: FontLike | null
  fontMatrix: number[]
  fontSize: number
  fontDirection: number
  charSpacing: number
  wordSpacing: number
  textHScale: number
  leading: number
  textRise: number
  x: number
  y: number
  lineX: number
  lineY: number
}

function makeState(): GraphicsState {
  return {
    ctm: [1, 0, 0, 1, 0, 0],
    textMatrix: null,
    font: null,
    fontMatrix: DEFAULT_FONT_MATRIX,
    fontSize: 0,
    fontDirection: 1,
    charSpacing: 0,
    wordSpacing: 0,
    textHScale: 1,
    leading: 0,
    textRise: 0,
    x: 0,
    y: 0,
    lineX: 0,
    lineY: 0
  }
}

function cloneState(s: GraphicsState): GraphicsState {
  return {
    ...s,
    ctm: s.ctm.slice(),
    textMatrix: s.textMatrix ? s.textMatrix.slice() : null,
    fontMatrix: s.fontMatrix.slice()
  }
}

/** 从 PDF.js operatorList 重放文本状态机，提取每个可见字形在 PDF 页面坐标系中的起点和宽 */
export function extractPlacedGlyphs(
  opList: OperatorListLike,
  getFont: (id: string) => FontLike | null,
  ops: TextOps
): PlacedGlyph[] {
  const glyphs: PlacedGlyph[] = []
  const stack: GraphicsState[] = []
  let s = makeState()
  const { fnArray, argsArray } = opList

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i]!
    const args = argsArray[i] as unknown[] | undefined
    switch (fn) {
      case ops.save:
        stack.push(cloneState(s))
        break
      case ops.restore:
        if (stack.length) s = stack.pop()!
        break
      case ops.transform:
        if (Array.isArray(args) && args.length >= 6) {
          s.ctm = mulMatrix(s.ctm, args as number[])
        }
        break
      case ops.paintFormXObjectBegin: {
        stack.push(cloneState(s))
        const matrix = args?.[0] as number[] | undefined
        if (matrix) s.ctm = mulMatrix(s.ctm, matrix)
        break
      }
      case ops.paintFormXObjectEnd:
        if (stack.length) s = stack.pop()!
        break
      case ops.beginGroup: {
        stack.push(cloneState(s))
        const group = args?.[0] as { matrix?: number[] } | undefined
        if (group?.matrix) s.ctm = mulMatrix(s.ctm, group.matrix)
        break
      }
      case ops.endGroup:
        if (stack.length) s = stack.pop()!
        break
      case ops.beginText:
        s.textMatrix = null
        s.x = s.lineX = 0
        s.y = s.lineY = 0
        break
      case ops.setCharSpacing:
        s.charSpacing = Number(args?.[0] ?? 0)
        break
      case ops.setWordSpacing:
        s.wordSpacing = Number(args?.[0] ?? 0)
        break
      case ops.setHScale:
        s.textHScale = Number(args?.[0] ?? 100) / 100
        break
      case ops.setLeading:
        s.leading = -Number(args?.[0] ?? 0)
        break
      case ops.setTextRise:
        s.textRise = Number(args?.[0] ?? 0)
        break
      case ops.setFont: {
        const fontId = String(args?.[0] ?? '')
        const fontObj = getFont(fontId)
        s.font = fontObj
        s.fontMatrix = fontObj?.fontMatrix || DEFAULT_FONT_MATRIX
        const rawSize = Number(args?.[1] ?? 0)
        if (rawSize < 0) {
          s.fontSize = -rawSize
          s.fontDirection = -1
        } else {
          s.fontSize = rawSize
          s.fontDirection = 1
        }
        break
      }
      case ops.moveText:
        s.x = s.lineX += Number(args?.[0] ?? 0)
        s.y = s.lineY += Number(args?.[1] ?? 0)
        break
      case ops.setLeadingMoveText: {
        const dx = Number(args?.[0] ?? 0)
        const dy = Number(args?.[1] ?? 0)
        s.leading = -dy
        s.x = s.lineX += dx
        s.y = s.lineY += dy
        break
      }
      case ops.setTextMatrix:
        s.textMatrix = ((args?.[0] as number[] | undefined) ?? [1, 0, 0, 1, 0, 0]).slice()
        s.x = s.lineX = 0
        s.y = s.lineY = 0
        break
      case ops.nextLine:
        s.x = s.lineX
        s.y = s.lineY += s.leading
        break
      case ops.showText: {
        if (!s.font || s.font.isType3Font || s.font.vertical || s.fontSize === 0) break
        const runGlyphs = args?.[0] as (GlyphOpItem | number)[] | undefined
        if (!Array.isArray(runGlyphs)) break
        const tm = s.textMatrix || [1, 0, 0, 1, 0, 0]
        const m = mulMatrix(s.ctm, tm)
        const textHScale = s.textHScale * s.fontDirection
        const widthAdvanceScale = s.fontSize * (s.fontMatrix[0] ?? 0.001)
        const scaleX = Math.hypot(m[0]!, m[1]!)
        let x = 0

        for (let j = 0; j < runGlyphs.length; j++) {
          const g = runGlyphs[j]!
          if (typeof g === 'number') {
            x += (-g * s.fontSize) / 1000
            continue
          }
          const spacing = (g.isSpace ? s.wordSpacing : 0) + s.charSpacing
          const gxLocal = s.x + x * textHScale
          const gyLocal = s.y + s.textRise
          const px = m[0]! * gxLocal + m[2]! * gyLocal + m[4]!
          const py = m[1]! * gxLocal + m[3]! * gyLocal + m[5]!
          const glyphAdv = g.width * widthAdvanceScale * textHScale * scaleX
          if (g.unicode && !INVISIBLE_OR_SPACE.test(g.unicode)) {
            glyphs.push({ u: g.unicode, x: px, y: py, w: Math.abs(glyphAdv) })
          }
          x += g.width * widthAdvanceScale + spacing * s.fontDirection
        }
        s.x += x * textHScale
        break
      }
    }
  }
  return glyphs
}

function matchItemGlyphs(
  nonSpace: string,
  leadingSpaces: number,
  glyphs: PlacedGlyph[],
  startIdx: number,
  ux: number,
  uy: number,
  sStart: number,
  sEnd: number,
  nBase: number,
  tolY: number,
  tolX: number
): { picked: PlacedGlyph[]; nextCursor: number } | null {
  const firstMaxS = sStart + leadingSpaces * tolX + tolX * 2
  for (let i = startIdx; i < glyphs.length; i++) {
    const g = glyphs[i]!
    if (Math.abs(-g.x * uy + g.y * ux - nBase) > tolY) continue
    const gs = g.x * ux + g.y * uy
    if (gs < sStart - tolX || gs > firstMaxS || gs > sEnd + tolY) continue

    let pos = 0
    let gi = i
    const picked: PlacedGlyph[] = []
    while (pos < nonSpace.length && gi < glyphs.length) {
      const cg = glyphs[gi]!
      if (Math.abs(-cg.x * uy + cg.y * ux - nBase) > tolY) {
        gi++
        continue
      }
      const cgs = cg.x * ux + cg.y * uy
      if (cgs > sEnd + tolY) break
      if (nonSpace.startsWith(cg.u, pos)) {
        picked.push(cg)
        pos += cg.u.length
        gi++
      } else {
        break
      }
    }
    if (pos === nonSpace.length) return { picked, nextCursor: gi }
  }
  return null
}

/** 按真实字形坐标把包含空格的多词 TextItem 拆成逐词/空格条目 */
export function splitTextItemsByGlyphs<T extends TextItemLike>(
  items: T[],
  glyphs: PlacedGlyph[],
  cursorHint = 0
): { items: T[]; nextCursor: number } {
  const out: T[] = []
  let cursor = cursorHint

  for (const item of items) {
    if (
      !item.str ||
      item.dir !== 'ltr' ||
      !item.transform ||
      !item.width ||
      item.width <= 0 ||
      !/\s/.test(item.str) ||
      item.str.trim().length <= 1
    ) {
      out.push(item)
      continue
    }
    const tokens = item.str.match(/\S+|\s+/g)
    if (!tokens || tokens.length <= 1) {
      out.push(item)
      continue
    }

    const tr = item.transform
    const len = Math.hypot(tr[0]!, tr[1]!) || 1
    const ux = tr[0]! / len
    const uy = tr[1]! / len
    const fontH = Math.hypot(tr[2]!, tr[3]!) || 1
    const sStart = tr[4]! * ux + tr[5]! * uy
    const nBase = -tr[4]! * uy + tr[5]! * ux
    const sEnd = sStart + item.width
    const tolY = Math.max(2, fontH * 0.6)
    const tolX = Math.max(4, fontH * 0.9)
    const leadingSpaces = item.str.match(/^\s+/)?.[0].length ?? 0
    const nonSpace = item.str.replace(/[\s\u200B-\u200D\uFEFF]+/g, '')
    if (!nonSpace) {
      out.push(item)
      continue
    }

    const matched =
      matchItemGlyphs(nonSpace, leadingSpaces, glyphs, cursor, ux, uy, sStart, sEnd, nBase, tolY, tolX) ||
      (cursor > 0 ? matchItemGlyphs(nonSpace, leadingSpaces, glyphs, 0, ux, uy, sStart, sEnd, nBase, tolY, tolX) : null)

    if (!matched) {
      out.push(item)
      continue
    }

    const { picked, nextCursor } = matched
    cursor = nextCursor
    let pIdx = 0
    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t]!
      let wStart: number
      let wEnd: number
      if (/^\s+$/.test(tok)) {
        const prev = pIdx > 0 ? picked[pIdx - 1]! : null
        const next = pIdx < picked.length ? picked[pIdx]! : null
        wStart = prev ? prev.x * ux + prev.y * uy + prev.w : sStart
        wEnd = next ? next.x * ux + next.y * uy : sEnd
      } else {
        let charsLen = 0
        const startP = pIdx
        while (charsLen < tok.length && pIdx < picked.length) {
          charsLen += picked[pIdx]!.u.length
          pIdx++
        }
        const firstG = picked[startP]!
        const lastG = picked[pIdx - 1]!
        wStart = firstG.x * ux + firstG.y * uy
        wEnd = lastG.x * ux + lastG.y * uy + lastG.w
      }
      const delta = wStart - sStart
      out.push({
        ...item,
        str: tok,
        width: Math.max(0.5, wEnd - wStart),
        transform: [tr[0]!, tr[1]!, tr[2]!, tr[3]!, tr[4]! + ux * delta, tr[5]! + uy * delta],
        hasEOL: t === tokens.length - 1 ? item.hasEOL : false
      })
    }
  }

  return { items: out, nextCursor: cursor }
}
