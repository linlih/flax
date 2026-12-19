import { describe, expect, it } from 'vitest'
import { fitHighlightRects } from './overlay'

describe('fitHighlightRects', () => {
  it('leaves non-overlapping lines untouched', () => {
    const res = fitHighlightRects([
      { rect: [10, 100, 200, 112] },
      { rect: [10, 84, 200, 96] }
    ])
    expect(res).toEqual([
      [10, 100, 200, 112],
      [10, 84, 200, 96]
    ])
  })

  it('splits overlapping consecutive lines at their midpoint and mirrors outer edges', () => {
    const [upper, lower] = fitHighlightRects([
      { rect: [10, 100, 200, 114] },
      { rect: [10, 88, 200, 102] }
    ], 1.0)
    // 重叠区 [100, 102] 中线为 101，各留 1.0pt 缝隙，外侧镜像收紧 2pt 保持居中
    expect(upper).toEqual([10, 102, 200, 112])
    expect(lower).toEqual([10, 88 + 2, 200, 100])
    expect(upper![1] - lower![3]).toBe(2)
    expect(upper![3] - upper![1]).toBe(lower![3] - lower![1])
  })

  it('keeps same-line double highlights overlapping', () => {
    const res = fitHighlightRects([
      { rect: [10, 100, 120, 114] },
      { rect: [50, 100.5, 180, 113.5] }
    ])
    expect(res).toEqual([
      [10, 100, 120, 114],
      [50, 100.5, 180, 113.5]
    ])
  })

  it('does not trim rects in different columns that do not overlap horizontally', () => {
    const res = fitHighlightRects([
      { rect: [10, 100, 100, 114] },
      { rect: [140, 88, 240, 102] }
    ])
    expect(res).toEqual([
      [10, 100, 100, 114],
      [140, 88, 240, 102]
    ])
  })

  it('separates all seams across three consecutive overlapping lines with uniform heights', () => {
    const [l1, l2, l3] = fitHighlightRects([
      { rect: [10, 100, 200, 114] },
      { rect: [10, 88, 200, 102] },
      { rect: [10, 76, 200, 90] }
    ], 1.0)
    expect(l1).toEqual([10, 102, 200, 112])
    expect(l2).toEqual([10, 90, 200, 100])
    expect(l3).toEqual([10, 78, 200, 88])
  })
})
