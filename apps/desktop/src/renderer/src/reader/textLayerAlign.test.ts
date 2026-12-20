import { describe, expect, it } from 'vitest'
import {
  extractPlacedGlyphs,
  resolveTextLayerFontFamily,
  splitTextItemsByGlyphs,
  type FontLike,
  type TextItemLike,
  type TextOps
} from './textLayerAlign'

const OPS: TextOps = {
  save: 10,
  restore: 11,
  transform: 12,
  beginText: 31,
  setCharSpacing: 33,
  setWordSpacing: 34,
  setHScale: 35,
  setLeading: 36,
  setFont: 37,
  setTextRise: 39,
  moveText: 40,
  setLeadingMoveText: 41,
  setTextMatrix: 42,
  nextLine: 43,
  showText: 44,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  beginGroup: 76,
  endGroup: 77
}

describe('textLayerAlign', () => {
  it('resolves serif, monospace, and known CSS font families cleanly', () => {
    expect(resolveTextLayerFontFamily('sans-serif', { name: 'ABCDEF+Tinos-Regular', isSerifFont: true })).toBe('serif')
    expect(resolveTextLayerFontFamily('sans-serif', { name: 'ABCDEF+CMR10' })).toBe('serif')
    expect(resolveTextLayerFontFamily('sans-serif', { name: 'ABCDEF+Inconsolata', isMonospace: true })).toBe('monospace')
    expect(resolveTextLayerFontFamily('serif', { name: 'BAAAAA+Palatino-Roman', isSerifFont: true })).toBe(
      'Palatino, "Palatino Linotype", serif'
    )
    expect(resolveTextLayerFontFamily('sans-serif', { name: 'DAAAAA+ArialMT' })).toBe('Arial, sans-serif')
    expect(resolveTextLayerFontFamily('sans-serif', { name: 'AAAAAA+CustomSans' })).toBe('sans-serif')
  })

  it('extracts placed glyph coordinates across kerning, transforms, and save/restore', () => {
    const font: FontLike = { fontMatrix: [0.001, 0, 0, 0.001, 0, 0] }
    const glyphs = extractPlacedGlyphs(
      {
        fnArray: [
          OPS.save,
          OPS.transform,
          OPS.beginText,
          OPS.setFont,
          OPS.setTextMatrix,
          OPS.showText,
          OPS.restore
        ],
        argsArray: [
          [],
          [1, 0, 0, 1, 50, 700],
          [],
          ['f1', 10],
          [[1, 0, 0, 1, 0, 0]],
          [
            [
              { unicode: 'I', width: 300 },
              { unicode: 'n', width: 500 },
              -400, // 4pt space via TJ kerning
              { unicode: 'f', width: 300 },
              { unicode: 'i', width: 250 },
              { unicode: 'r', width: 400 },
              { unicode: 'm', width: 800 }
            ]
          ],
          []
        ]
      },
      () => font,
      OPS
    )

    expect(glyphs.map((g) => g.u).join('')).toBe('Infirm')
    // 'I' at 50, 'n' at 53, TJ -400 adds +4 -> 'f' starts at 50 + 3 + 5 + 4 = 62
    expect(glyphs[0]!.x).toBeCloseTo(50, 4)
    expect(glyphs[1]!.x).toBeCloseTo(53, 4)
    expect(glyphs[2]!.x).toBeCloseTo(62, 4)
    expect(glyphs[2]!.w).toBeCloseTo(3, 4)
    expect(glyphs[5]!.x).toBeCloseTo(62 + 3 + 2.5 + 4, 4)
    expect(glyphs[5]!.w).toBeCloseTo(8, 4)
  })

  it('splits multi-word TextItem into exact per-word positions while keeping concatenated text and hasEOL', () => {
    const font: FontLike = { fontMatrix: [0.001, 0, 0, 0.001, 0, 0] }
    // Simulate justified line where "In the past few " has tight spaces and "months," has true x
    const opList = {
      fnArray: [OPS.beginText, OPS.setFont, OPS.setTextMatrix, OPS.showText],
      argsArray: [
        [],
        ['f1', 10],
        [[1, 0, 0, 1, 50, 700]],
        [
          [
            { unicode: 'I', width: 300 },
            { unicode: 'n', width: 500 },
            { unicode: ' ', width: 200 },
            { unicode: 't', width: 350 },
            { unicode: 'h', width: 550 },
            { unicode: 'e', width: 450 },
            -600, // wide justified gap 6pt
            { unicode: 'm', width: 850 },
            { unicode: 'o', width: 500 },
            { unicode: 'n', width: 550 },
            { unicode: 't', width: 350 },
            { unicode: 'h', width: 550 },
            { unicode: 's', width: 400 },
            { unicode: ',', width: 250 }
          ]
        ]
      ]
    }
    const glyphs = extractPlacedGlyphs(opList, () => font, OPS)
    const totalWidth = (300 + 500 + 200 + 350 + 550 + 450 + 600 + 850 + 500 + 550 + 350 + 550 + 400 + 250) * 0.01

    const item: TextItemLike = {
      str: 'In the months,',
      dir: 'ltr',
      width: totalWidth,
      height: 10,
      transform: [10, 0, 0, 10, 50, 700],
      fontName: 'f1',
      hasEOL: true
    }

    const { items } = splitTextItemsByGlyphs([item], glyphs)
    expect(items.map((x) => x.str)).toEqual(['In', ' ', 'the', ' ', 'months,'])
    expect(items.map((x) => x.str).join('')).toBe(item.str)
    expect(items.map((x) => x.hasEOL)).toEqual([false, false, false, false, true])

    // Check exact x of "months,"
    const monthsItem = items[4]!
    const expectedMonthsX = 50 + (300 + 500 + 200 + 350 + 550 + 450 + 600) * 0.01
    const expectedMonthsW = (850 + 500 + 550 + 350 + 550 + 400 + 250) * 0.01
    expect(monthsItem.transform![4]).toBeCloseTo(expectedMonthsX, 4)
    expect(monthsItem.width).toBeCloseTo(expectedMonthsW, 4)
  })

  it('passes through marked content, single-word items, and unmatched items safely', () => {
    const marked = { type: 'beginMarkedContent' } as unknown as TextItemLike
    const single: TextItemLike = { str: 'months', dir: 'ltr', width: 35, transform: [10, 0, 0, 10, 50, 700], hasEOL: true }
    const unmatched: TextItemLike = { str: 'unmatched words', dir: 'ltr', width: 80, transform: [10, 0, 0, 10, 50, 700] }

    const { items } = splitTextItemsByGlyphs([marked, single, unmatched], [])
    expect(items).toEqual([marked, single, unmatched])
  })
})
