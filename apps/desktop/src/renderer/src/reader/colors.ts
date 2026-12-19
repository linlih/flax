// 标注颜色，阅读器和工具栏共用（单独放一个文件，组件文件只导出组件，热更新才能生效）
import type { HighlightColor, Locale } from '@flax/core'

export const COLORS: { id: HighlightColor; label: string; labelEn: string }[] = [
  { id: 'yellow', label: '黄色', labelEn: 'Yellow' },
  { id: 'green', label: '绿色', labelEn: 'Green' },
  { id: 'blue', label: '蓝色', labelEn: 'Blue' },
  { id: 'pink', label: '粉色', labelEn: 'Pink' },
  { id: 'purple', label: '紫色', labelEn: 'Purple' }
]

export function colorLabel(c: { label: string; labelEn?: string }, locale: Locale): string {
  return locale === 'en' ? c.labelEn ?? c.label : c.label
}
