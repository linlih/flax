// 界面语言辅助：平台无关的语言偏好类型与解析逻辑。
export type LanguagePref = 'system' | 'en' | 'zh'
export type Locale = 'en' | 'zh'

export const LANGUAGE_PREFS: readonly LanguagePref[] = ['system', 'en', 'zh']

/**
 * 把语言设置（跟随系统 / 指定语言）解析为实际使用的界面语言（'en' | 'zh'）。
 * 跟随系统时：若系统首选语言为中文则用 'zh'，否则统一用 'en'。
 */
export function resolveLocale(pref: unknown, locales?: readonly string[]): Locale {
  if (pref === 'en' || pref === 'zh') return pref
  const list =
    locales ??
    (typeof navigator !== 'undefined'
      ? navigator.languages?.length
        ? navigator.languages
        : [navigator.language]
      : [])
  for (const raw of list) {
    if (!raw) continue
    const base = raw.toLowerCase().split(/[-_]/)[0]
    if (base === 'zh') return 'zh'
    if (base) return 'en'
  }
  return 'en'
}

export function tr<T>(locale: Locale, zh: T, en: T): T {
  return locale === 'zh' ? zh : en
}
