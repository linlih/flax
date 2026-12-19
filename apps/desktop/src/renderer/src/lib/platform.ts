import type { Locale } from '@flax/core'

// 平台差异：macOS 用 ⌘，Windows / Linux 用 Ctrl。快捷键的写法统一按 macOS 的符号写（⌘⌥⇧⌃↩），
// 显示时用 kbd() 换成当前平台的样子；判断按键时用 mod() 代替 e.metaKey。
const platform = typeof window !== 'undefined' ? window.api?.platform : undefined

/** 网页版（apps/web）：在浏览器里跑，没有资料文件夹、自动更新这些；快捷键按用户的系统 */
export const isWeb = platform === 'web'
const webMac = isWeb && typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
export const isMac = platform === undefined || platform === 'darwin' || webMac
export const isWindows = platform === 'win32'

/** 系统里的叫法：访达 / 资源管理器，废纸篓 / 回收站 */
export const FILES_APP = isMac ? '访达' : '资源管理器'
export const TRASH = isMac ? '废纸篓' : '回收站'
// macOS 不用钥匙串（每次更新都要输密码），用存在本机的密钥加密，见 main/localCrypt.ts
export const KEYCHAIN = isMac ? '本机密钥' : '系统的加密存储'

export const filesAppName = (locale: Locale): string => (locale === 'zh' ? FILES_APP : isMac ? 'Finder' : 'File Explorer')
export const trashName = (locale: Locale): string => (locale === 'zh' ? TRASH : isMac ? 'Trash' : 'Recycle Bin')
export const keychainName = (locale: Locale): string => (locale === 'zh' ? KEYCHAIN : isMac ? 'local key encryption' : 'OS credential storage')

/** 阅读器读文件的地址：桌面走 flax:// 协议（main/protocol.ts），网页版走 Service Worker（apps/web/public/sw.js） */
export const FILE_BASE = isWeb ? '/files/' : 'flax://file/'
/** PDF.js 的字体、CMap、wasm 解码器 */
export const PDFJS_ASSETS = isWeb ? '/pdfjs' : 'flax://pdfjs'

/** 专注模式：macOS 跟系统全屏一样用 ⌃⌘F，其他平台用 Ctrl+Shift+F */
export const FOCUS_KEY = isMac ? '⌃⌘F' : '⇧⌘F'

/** 主修饰键：macOS 的 ⌘，其他平台的 Ctrl */
export function mod(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMac ? e.metaKey : e.ctrlKey
}

const MODS: Record<string, string> = { '⌃': 'Ctrl', '⌘': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' }
const KEYS: Record<string, string> = { '↩': 'Enter', '⌫': 'Backspace', '⎋': 'Esc' }
const ORDER = ['Ctrl', 'Alt', 'Shift']

/** 把一段文字里的 macOS 快捷键（如 "⌥⌘S"、"⌘↩"）换成当前平台的写法（"Ctrl+Alt+S"、"Ctrl+Enter"） */
export function kbd(text: string, mac = isMac): string {
  if (mac) return text
  return text.replace(/([⌃⌘⌥⇧]+)([^\s\u3000-\u9fff\uff00-\uffef])?/g, (_m, ms: string, key: string | undefined, at: number, all: string) => {
    const mods = [...new Set([...ms].map((c) => MODS[c]!))]
    mods.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))
    if (key) return [...mods, KEYS[key] ?? key.toUpperCase()].join('+')
    // "⌘点击"、"⇧空格"：修饰键直接接着一个词
    const next = all[at + ms.length]
    return mods.join('+') + (next && !/\s/.test(next) ? '+' : '')
  }).replace(/[↩⌫⎋]/g, (c) => KEYS[c]!)
}

/** 输入法正在组字（中文拼音选词、按回车上屏英文等）时按下的键：这时的回车 / Esc 是给输入法的，不能当成"确定"/"取消" */
export function composing(e: { keyCode: number; nativeEvent?: { isComposing?: boolean }; isComposing?: boolean }): boolean {
  return Boolean(e.nativeEvent?.isComposing ?? e.isComposing) || e.keyCode === 229
}
