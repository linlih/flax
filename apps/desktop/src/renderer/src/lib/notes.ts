// 渲染进程这边的笔记列表：拿列表、订阅变化（包括在别的编辑器里改了文件）。
import { useCallback, useEffect, useState } from 'react'
import type { Locale, NoteSummary } from '../../../shared/api'
import { getLocale } from './i18n'
import { api } from './library'

export function useNotes() {
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [loaded, setLoaded] = useState(false)
  const refresh = useCallback(async () => {
    setNotes(await api.notes.list())
    setLoaded(true)
  }, [])
  useEffect(() => {
    void refresh()
    return api.notes.onChanged(() => void refresh())
  }, [refresh])
  return { notes, loaded, refresh }
}

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** 笔记更新时间的简短说法 */
export function editedLabel(iso: string, locale: Locale = getLocale()): string {
  const d = new Date(iso)
  const now = new Date()
  const mins = Math.round((now.getTime() - d.getTime()) / 60000)
  if (mins < 1) return locale === 'zh' ? '刚刚' : 'Just now'
  if (mins < 60) return locale === 'zh' ? `${mins} 分钟前` : `${mins}m ago`
  if (d.toDateString() === now.toDateString()) return locale === 'zh' ? `今天 ${d.toTimeString().slice(0, 5)}` : `Today ${d.toTimeString().slice(0, 5)}`
  const y = new Date(now)
  y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return locale === 'zh' ? '昨天' : 'Yesterday'
  if (d.getFullYear() === now.getFullYear()) {
    return locale === 'zh' ? `${d.getMonth() + 1}月${d.getDate()}日` : `${MONTHS_EN[d.getMonth()]} ${d.getDate()}`
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
