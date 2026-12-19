import { describe, expect, it } from 'vitest'
import { sameVisualLine, wordBoundsInPieces, type TextPiece } from './wordAt'

const piece = (text: string, left: number, right: number, top = 60, bottom = 71): TextPiece => ({
  node: {} as Text,
  text,
  rect: { left, top, right, bottom }
})

describe('wordAt helpers', () => {
  it('joins ligature-split spans across the same visual line', () => {
    const pieces = [
      piece('When the', 176, 219),
      piece(' ', 219, 222),
      piece('ﬁ', 222, 228),
      piece('rm has reached', 228, 305)
    ]

    // 落在 "ﬁ" 里
    expect(wordBoundsInPieces(pieces, 2, 0)).toEqual([
      { startPiece: 2, startOffset: 0, endPiece: 3, endOffset: 2, word: 'ﬁrm' }
    ])

    // 落在 "rm has" 的 'r' 上
    expect(wordBoundsInPieces(pieces, 3, 1)).toEqual([
      { startPiece: 2, startOffset: 0, endPiece: 3, endOffset: 2, word: 'ﬁrm' }
    ])

    // 落在 "rm" 右边缘（紧挨空格的位置），候选里包含 "ﬁrm" 和 "has"
    const edge = wordBoundsInPieces(pieces, 3, 2)
    expect(edge.map((x) => x.word)).toEqual(['ﬁrm', 'has'])
  })

  it('inserts a virtual space between separate spans with a visible gap', () => {
    const pieces = [
      piece('the', 100, 120),
      piece('firm', 124, 148),
      piece('has', 152, 170)
    ]

    expect(wordBoundsInPieces(pieces, 1, 2)).toEqual([
      { startPiece: 1, startOffset: 0, endPiece: 1, endOffset: 4, word: 'firm' }
    ])
  })

  it('does not merge different lines or separate PDF columns', () => {
    const line1 = { left: 60, top: 100, right: 260, bottom: 112 }
    const line2 = { left: 60, top: 116, right: 260, bottom: 128 }
    const rightCol = { left: 320, top: 100, right: 520, bottom: 112 }
    const nextFrag = { left: 260, top: 100, right: 280, bottom: 112 }

    expect(sameVisualLine(line1, nextFrag)).toBe(true)
    expect(sameVisualLine(line1, line2)).toBe(false)
    expect(sameVisualLine(line1, rightCol)).toBe(false)
  })
})
