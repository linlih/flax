// 机器翻译服务：各家官方 API，用户自己申请 Key（大多每月有免费额度）。设置页和主进程共用这份清单。
import type { Locale } from '../i18n'
import type { MtEngine } from './types'

export interface MtEngineInfo {
  id: MtEngine
  name: string
  nameEn?: string
  /** 除了密钥还要填的那一项（APP ID、SecretId…）；没有就不填 */
  idLabel?: string
  idLabelEn?: string
  secretLabel: string
  secretLabelEn?: string
  /** 微软要填资源所在的区域 */
  regionLabel?: string
  regionLabelEn?: string
  /** 免费额度，写在设置里帮用户选；以各家官网为准 */
  free: string
  freeEn?: string
  /** 去哪里申请 */
  url: string
}

export const MT_ENGINES: MtEngineInfo[] = [
  { id: 'tencent', name: '腾讯翻译君', nameEn: 'Tencent Machine Translation', idLabel: 'SecretId', secretLabel: 'SecretKey', free: '每月 500 万字符免费', freeEn: '5M free characters/month', url: 'https://console.cloud.tencent.com/tmt' },
  { id: 'baidu', name: '百度翻译', nameEn: 'Baidu Translate', idLabel: 'APP ID', secretLabel: '密钥', secretLabelEn: 'Secret Key', free: '个人认证后每月 100 万字符免费', freeEn: '1M free chars/month (verified)', url: 'https://fanyi-api.baidu.com/' },
  { id: 'youdao', name: '有道智云', nameEn: 'Youdao AI Translate', idLabel: '应用 ID', idLabelEn: 'App ID', secretLabel: '应用密钥', secretLabelEn: 'App Secret', free: '新用户有体验额度，之后按量付费', freeEn: 'Trial credits for new users, then pay-as-you-go', url: 'https://ai.youdao.com/' },
  { id: 'deepl', name: 'DeepL', secretLabel: 'API Key', free: '免费版每月 50 万字符', freeEn: 'Free tier: 500K characters/month', url: 'https://www.deepl.com/pro-api' },
  { id: 'microsoft', name: '微软翻译', nameEn: 'Microsoft Translator', secretLabel: 'Key', regionLabel: '区域', regionLabelEn: 'Region', free: '免费层每月 200 万字符', freeEn: 'Free tier: 2M characters/month', url: 'https://portal.azure.com/#create/Microsoft.CognitiveServicesTextTranslation' }
]

export const mtEngineOf = (id: string): MtEngineInfo | undefined => MT_ENGINES.find((e) => e.id === id)

export function localizeMtEngine(info: MtEngineInfo, locale: Locale = 'zh'): MtEngineInfo {
  if (locale === 'zh') return info
  return {
    ...info,
    name: info.nameEn ?? info.name,
    idLabel: info.idLabelEn ?? info.idLabel,
    secretLabel: info.secretLabelEn ?? info.secretLabel,
    regionLabel: info.regionLabelEn ?? info.regionLabel,
    free: info.freeEn ?? info.free
  }
}
