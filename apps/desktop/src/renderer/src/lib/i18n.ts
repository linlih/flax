// 渲染进程语言状态：桌面端与网页版共用，支持跟随系统 / English / 简体中文，切换后实时刷新全界面。
import { useSyncExternalStore } from 'react'
import { resolveLocale, tr, type LanguagePref, type Locale } from '@flax/core'
import type { PaperApi } from '../../../shared/api'

type LangApi = Partial<Pick<PaperApi, 'language' | 'locale' | 'setLanguage' | 'onLanguage'>>
const hostApi = (): LangApi | undefined =>
  typeof window !== 'undefined' ? (window as unknown as { api?: LangApi }).api : undefined

type Snapshot = { pref: LanguagePref; locale: Locale }

let current: Snapshot = {
  pref: 'system',
  locale: resolveLocale('system')
}

const listeners = new Set<() => void>()

function apply(next: Snapshot): void {
  if (next.pref === current.pref && next.locale === current.locale) return
  current = next
  if (typeof document !== 'undefined') document.documentElement.lang = next.locale === 'zh' ? 'zh-CN' : 'en'
  for (const fn of listeners) fn()
}

if (typeof document !== 'undefined') {
  document.documentElement.lang = current.locale === 'zh' ? 'zh-CN' : 'en'
}

let inited = false
function init(): void {
  const a = hostApi()
  if (inited || !a) return
  inited = true
  void Promise.all([a.language?.(), a.locale?.()])
    .then(([pref, locale]) => {
      if (pref || locale) {
        apply({
          pref: pref ?? current.pref,
          locale: locale ?? resolveLocale(pref ?? current.pref)
        })
      }
    })
    .catch(() => {})
  a.onLanguage?.((st) => apply(st))
}

const subscribe = (cb: () => void) => {
  init()
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

const getSnapshot = (): Snapshot => {
  init()
  return current
}

export function getLocale(): Locale {
  init()
  return current.locale
}

export async function setLanguagePref(pref: LanguagePref): Promise<void> {
  apply({ pref, locale: resolveLocale(pref) })
  await hostApi()?.setLanguage?.(pref)
}

export function useLocale(): Snapshot & { setLanguage: (pref: LanguagePref) => Promise<void> } {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return { ...snap, setLanguage: setLanguagePref }
}

/** React 组件里用，切换语言后会随 hook 自动重渲染 */
export function useL(): (zh: string, en: string) => string {
  const { locale } = useLocale()
  return (zh: string, en: string) => tr(locale, zh, en)
}

/** 非组件回调 / 工具函数里读当前语言 */
export function L<T>(zh: T, en: T): T {
  return tr(getLocale(), zh, en)
}
