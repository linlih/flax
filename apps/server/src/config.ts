// 服务端配置：从环境变量读取数据目录、监听地址、口令和文件存储方式（本地盘 / 火山引擎 TOS）。
import { homedir } from 'node:os'
import { resolve } from 'node:path'

export type StorageConfig =
  | { kind: 'local' }
  | {
      kind: 'tos'
      endpoint: string
      bucket: string
      region: string
      accessKeyId: string
      secretAccessKey: string
      /** 对象前缀（默认 blobs），避免与 SyncEngine 的 files/ 混在一起 */
      prefix: string
      forcePathStyle: boolean
      /** true = /files/:hash 签发短期预签名 URL（302 重定向到 TOS）；false = 服务端代转 Range */
      presign: boolean
    }

export interface ServerConfig {
  dataDir: string
  host: string
  port: number
  /** 访问口令；未设置时仅允许监听回环地址（除非 allowNoAuth 为 true） */
  password: string | null
  allowNoAuth: boolean
  /** 'auto'：HTTPS 或 X-Forwarded-Proto=https 时 Cookie 加 Secure */
  cookieSecure: 'auto' | 'always' | 'never'
  /** 静态前端目录（apps/web/dist） */
  webDist: string
  storage: StorageConfig
}

const truthy = (v: string | undefined): boolean => /^(1|true|yes|on)$/i.test((v ?? '').trim())

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase()
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]'
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const dataDir = resolve(env['FLAX_DATA_DIR']?.trim() || `${homedir()}/.flax-server`)
  const host = env['FLAX_HOST']?.trim() || '127.0.0.1'
  const portRaw = Number(env['FLAX_PORT'] ?? 3210)
  const port = Number.isInteger(portRaw) && portRaw >= 0 && portRaw <= 65535 ? portRaw : 3210
  const password = env['FLAX_PASSWORD']?.trim() || null
  const allowNoAuth = truthy(env['FLAX_ALLOW_NO_AUTH'])
  const sec = env['FLAX_COOKIE_SECURE']?.trim().toLowerCase()
  const cookieSecure: ServerConfig['cookieSecure'] = sec === 'always' || sec === 'true' ? 'always' : sec === 'never' || sec === 'false' ? 'never' : 'auto'
  const webDist = resolve(env['FLAX_WEB_DIST']?.trim() || resolve(import.meta.dirname, '../../web/dist'))

  const kind = (env['FLAX_STORAGE']?.trim().toLowerCase() || 'local') as 'local' | 'tos'
  let storage: StorageConfig
  if (kind === 'tos' || kind === ('s3' as string)) {
    const endpoint = env['FLAX_TOS_ENDPOINT']?.trim() || env['FLAX_S3_ENDPOINT']?.trim() || ''
    const bucket = env['FLAX_TOS_BUCKET']?.trim() || env['FLAX_S3_BUCKET']?.trim() || ''
    const region = env['FLAX_TOS_REGION']?.trim() || env['FLAX_S3_REGION']?.trim() || 'cn-beijing'
    const accessKeyId = env['FLAX_TOS_ACCESS_KEY']?.trim() || env['FLAX_S3_ACCESS_KEY']?.trim() || ''
    const secretAccessKey = env['FLAX_TOS_SECRET_KEY']?.trim() || env['FLAX_S3_SECRET_KEY']?.trim() || ''
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      throw new Error('已启用 TOS/S3 存储，但缺少 FLAX_TOS_ENDPOINT / FLAX_TOS_BUCKET / FLAX_TOS_ACCESS_KEY / FLAX_TOS_SECRET_KEY。')
    }
    storage = {
      kind: 'tos',
      endpoint,
      bucket,
      region,
      accessKeyId,
      secretAccessKey,
      prefix: (env['FLAX_TOS_PREFIX']?.trim() ?? 'blobs').replace(/^\/+|\/+$/g, ''),
      forcePathStyle: truthy(env['FLAX_TOS_PATH_STYLE']),
      presign: truthy(env['FLAX_TOS_PRESIGN'])
    }
  } else {
    storage = { kind: 'local' }
  }

  return { dataDir, host, port, password, allowNoAuth, cookieSecure, webDist, storage }
}
