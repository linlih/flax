// 浏览器插件语言：跟随浏览器 UI 语言（简体中文或英文）
export type ExtLocale = 'zh' | 'en'

export function extLocale(): ExtLocale {
  const raw =
    (typeof browser !== 'undefined' ? browser.i18n?.getUILanguage?.() : undefined) ||
    (typeof navigator !== 'undefined' ? navigator.language : 'en')
  return raw.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function t(zh: string, en: string): string {
  return extLocale() === 'zh' ? zh : en
}
