import { describe, expect, it } from 'vitest'
import { resolveLocale, tr } from './i18n'
import { statusLabels, tagColorLabels } from './display'

describe('i18n', () => {
  it('honors explicit language overrides', () => {
    expect(resolveLocale('en', ['zh-CN'])).toBe('en')
    expect(resolveLocale('zh', ['en-US'])).toBe('zh')
  })

  it('resolves system locale from preferred language list', () => {
    expect(resolveLocale('system', ['zh-Hans-CN', 'en-US'])).toBe('zh')
    expect(resolveLocale('system', ['en-US', 'zh-CN'])).toBe('en')
    expect(resolveLocale('system', ['ja-JP'])).toBe('en')
    expect(resolveLocale('system', [])).toBe('en')
  })

  it('selects localized copy and display maps', () => {
    expect(tr('zh', '中文', 'English')).toBe('中文')
    expect(tr('en', '中文', 'English')).toBe('English')
    expect(statusLabels('en').reading).toBe('Reading')
    expect(statusLabels('zh').reading).toBe('在读')
    expect(tagColorLabels('en').blue).toBe('Blue')
    expect(tagColorLabels('zh').blue).toBe('蓝色')
  })
})
