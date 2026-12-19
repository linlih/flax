// 界面语言：跟随系统 / English / 简体中文。
// 选择存在数据目录的 prefs.json 里，未设置时根据系统语言自动决定（中文系统用 zh，其余用 en）。
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { LANGUAGE_PREFS, resolveLocale, type LanguagePref, type Locale } from '@flax/core'

function systemLocales(): string[] {
  try {
    const langs = app.getPreferredSystemLanguages?.()
    if (langs?.length) return langs
  } catch {
    /* ignore */
  }
  try {
    return [app.getLocale()]
  } catch {
    return []
  }
}

export function createLanguage(dataDir: string, onChange: (state: { pref: LanguagePref; locale: Locale }) => void) {
  const file = join(dataDir, 'prefs.json')
  const readPrefs = (): Record<string, unknown> => {
    try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> } catch { return {} }
  }
  const saved = readPrefs()['language']
  let pref: LanguagePref = LANGUAGE_PREFS.includes(saved as LanguagePref) ? (saved as LanguagePref) : 'system'

  const locale = (): Locale => resolveLocale(pref, systemLocales())

  return {
    get: (): LanguagePref => pref,
    locale,
    set(value: unknown) {
      if (!LANGUAGE_PREFS.includes(value as LanguagePref)) throw new Error('bad language')
      pref = value as LanguagePref
      try { writeFileSync(file, JSON.stringify({ ...readPrefs(), language: value }, null, 2)) } catch { /* 存不下就只对这次生效 */ }
      onChange({ pref, locale: locale() })
    }
  }
}
