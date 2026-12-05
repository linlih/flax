// S3 兼容对象存储后端（支持火山引擎 TOS、阿里云 OSS、Cloudflare R2、AWS S3、MinIO 等）。
// 基于标准 fetch + AWS SigV4 签名，不依赖平台原生 SDK，同时兼容同步 Backend 与范围读取 / 预签名直连。
import { SyncError, type Backend, type HttpFetch } from './backend'

export interface S3Crypto {
  sha256Hex(data: Uint8Array | string): Promise<string>
  hmacSha256(key: Uint8Array | string, data: string): Promise<Uint8Array>
}

export type S3Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: Uint8Array; signal?: unknown }
) => Promise<{
  status: number
  text(): Promise<string>
  arrayBuffer(): Promise<ArrayBuffer>
  headers?: { get(name: string): string | null }
}>

export interface S3Options {
  /** 服务地址，例如 https://tos-cn-beijing.volces.com 或 https://s3.us-east-1.amazonaws.com */
  endpoint: string
  bucket: string
  /** 区域，如 cn-beijing、us-east-1、auto */
  region: string
  accessKeyId: string
  secretAccessKey: string
  /** 对象键前缀（类似根目录文件夹），默认 Flax；传 '' 表示放在桶根目录 */
  prefix?: string
  /** true = 路径风格 https://endpoint/bucket/key；false（默认，TOS/OSS 推荐）= 虚拟主机风格 https://bucket.endpoint/key */
  forcePathStyle?: boolean
  fetch: S3Fetch | HttpFetch
  crypto: S3Crypto
  timeoutMs?: number
  timeout?: (ms: number) => unknown
  now?: () => Date
}

export interface S3RangeResult {
  status: number
  body: Uint8Array
  contentRange?: string
  contentLength?: number
  etag?: string
}

export interface S3HeadResult {
  size: number
  etag?: string
}

export interface S3Backend extends Backend {
  head(path: string): Promise<S3HeadResult | null>
  getRange(path: string, range?: string | null): Promise<S3RangeResult | null>
  presignGet(path: string, expiresSec?: number): Promise<string>
}

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/

export function encodeRfc3986(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function encodeKey(key: string): string {
  return key.split('/').filter(Boolean).map(encodeRfc3986).join('/')
}

function toHex(b: Uint8Array): string {
  let out = ''
  for (const x of b) out += x.toString(16).padStart(2, '0')
  return out
}

function amzTimestamps(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  return { amzDate: iso, dateStamp: iso.slice(0, 8) }
}

function unescapeXml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

/** 解析 S3 ListObjectsV2 返回的 XML */
export function parseListObjectsV2(
  xml: string,
  prefix: string
): { entries: string[]; nextToken?: string } {
  const seen = new Set<string>()
  const entries: string[] = []
  const add = (name: string) => {
    if (!name || seen.has(name)) return
    seen.add(name)
    entries.push(name)
  }

  for (const m of xml.matchAll(/<CommonPrefixes>\s*<Prefix>([^<]*)<\/Prefix>\s*<\/CommonPrefixes>/g)) {
    const raw = unescapeXml(m[1] ?? '')
    if (!raw.startsWith(prefix)) continue
    const rel = raw.slice(prefix.length).replace(/\/+$/, '')
    if (rel && !rel.includes('/')) add(`${rel}/`)
  }

  for (const m of xml.matchAll(/<Contents>[\s\S]*?<Key>([^<]*)<\/Key>[\s\S]*?<\/Contents>/g)) {
    const raw = unescapeXml(m[1] ?? '')
    if (!raw.startsWith(prefix)) continue
    const rel = raw.slice(prefix.length)
    if (!rel || rel.endsWith('/') || rel.includes('/')) continue
    add(rel)
  }

  const truncated = /<IsTruncated>true<\/IsTruncated>/i.test(xml)
  const token = truncated ? /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] : undefined
  return { entries, ...(token ? { nextToken: unescapeXml(token) } : {}) }
}

export function s3Backend(o: S3Options): S3Backend {
  const parsed = new URL(o.endpoint.trim())
  const basePrefix = (o.prefix ?? 'Flax').replace(/^\/+|\/+$/g, '')
  const endpointPath = parsed.pathname.replace(/^\/+|\/+$/g, '')
  const isIpOrLocal = IPV4_RE.test(parsed.hostname) || parsed.hostname === 'localhost' || parsed.hostname.startsWith('[')
  const pathStyle = Boolean(o.forcePathStyle || isIpOrLocal)
  const host = pathStyle ? parsed.host : `${o.bucket}.${parsed.host}`
  const origin = `${parsed.protocol}//${host}`
  const baseTimeout = o.timeoutMs ?? 60_000
  const forBytes = (n: number) => baseTimeout + Math.ceil(n / 50)
  const FILE_GET_MS = 20 * 60_000
  const now = o.now ?? (() => new Date())

  const fullKey = (rel: string): string => {
    const clean = rel.replace(/^\/+/, '')
    if (!basePrefix) return clean
    return clean ? `${basePrefix}/${clean}` : `${basePrefix}/`
  }

  const canonicalUri = (key: string, trailingSlash = false): string => {
    const segs: string[] = []
    if (endpointPath) segs.push(...endpointPath.split('/').filter(Boolean).map(encodeRfc3986))
    if (pathStyle) segs.push(encodeRfc3986(o.bucket))
    if (key) segs.push(...key.split('/').filter(Boolean).map(encodeRfc3986))
    let p = `/${segs.join('/')}`
    if (trailingSlash && !p.endsWith('/')) p += '/'
    return p
  }

  const signingKey = async (dateStamp: string): Promise<Uint8Array> => {
    const kDate = await o.crypto.hmacSha256(`AWS4${o.secretAccessKey}`, dateStamp)
    const kRegion = await o.crypto.hmacSha256(kDate, o.region)
    const kService = await o.crypto.hmacSha256(kRegion, 's3')
    return o.crypto.hmacSha256(kService, 'aws4_request')
  }

  const canonicalQuery = (params: [string, string][]): string =>
    params
      .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
      .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
      .map(([k, v]) => `${k}=${v}`)
      .join('&')

  const signHeaders = async (
    method: string,
    uri: string,
    query: [string, string][],
    extraHeaders: Record<string, string>,
    body?: Uint8Array
  ): Promise<{ url: string; headers: Record<string, string> }> => {
    const { amzDate, dateStamp } = amzTimestamps(now())
    const payloadHash = body ? await o.crypto.sha256Hex(body) : EMPTY_SHA256
    const lower: Record<string, string> = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate
    }
    for (const [k, v] of Object.entries(extraHeaders)) lower[k.toLowerCase()] = v.trim()
    const keys = Object.keys(lower).sort()
    const canonicalHeaders = keys.map((k) => `${k}:${lower[k]!}\n`).join('')
    const signedHeaders = keys.join(';')
    const qs = canonicalQuery(query)
    const canonicalRequest = `${method}\n${uri}\n${qs}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`
    const scope = `${dateStamp}/${o.region}/s3/aws4_request`
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${await o.crypto.sha256Hex(canonicalRequest)}`
    const signature = toHex(await o.crypto.hmacSha256(await signingKey(dateStamp), stringToSign))
    const headers: Record<string, string> = {
      ...extraHeaders,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    }
    return { url: `${origin}${uri}${qs ? `?${qs}` : ''}`, headers }
  }

  const req = async (
    method: string,
    uri: string,
    opts: { query?: [string, string][]; headers?: Record<string, string>; body?: Uint8Array; timeoutMs?: number } = {}
  ) => {
    const signed = await signHeaders(method, uri, opts.query ?? [], opts.headers ?? {}, opts.body)
    let r: Awaited<ReturnType<S3Fetch>>
    try {
      r = await (o.fetch as S3Fetch)(signed.url, {
        method,
        headers: signed.headers,
        ...(opts.body ? { body: opts.body } : {}),
        ...(o.timeout ? { signal: o.timeout(opts.timeoutMs ?? baseTimeout) } : {})
      })
    } catch (e) {
      if ((e as { name?: string } | null)?.name === 'TimeoutError') throw new SyncError('timeout', '对象存储请求超时，请稍后再试。')
      throw new SyncError('network', `连不上对象存储服务（${e instanceof Error ? e.message : String(e)}）`)
    }
    if (r.status === 401 || r.status === 403) throw new SyncError('auth', '对象存储鉴权失败，请检查 AccessKey、SecretKey、Region 或桶权限。')
    if (r.status === 429 || r.status === 503) throw new SyncError('rate_limited', '对象存储请求过于频繁，请稍后再试。')
    if (r.status === 507) throw new SyncError('space', '对象存储空间不足。')
    return r
  }

  const fail = (r: { status: number }, what: string): never => {
    throw new SyncError('server', `对象存储出错（${what}：${r.status}）`)
  }

  const listUri = canonicalUri('', true)

  return {
    async list(dir) {
      const clean = dir.replace(/^\/+|\/+$/g, '')
      const prefix = fullKey(clean ? `${clean}/` : '')
      const out: string[] = []
      let token: string | undefined
      do {
        const query: [string, string][] = [
          ['list-type', '2'],
          ['delimiter', '/'],
          ['prefix', prefix]
        ]
        if (token) query.push(['continuation-token', token])
        const r = await req('GET', listUri, { query })
        if (r.status === 404) return null
        if (r.status !== 200) fail(r, '列目录')
        const page = parseListObjectsV2(await r.text(), prefix)
        for (const e of page.entries) if (!out.includes(e)) out.push(e)
        token = page.nextToken
      } while (token)
      return out
    },

    async get(path) {
      const key = fullKey(path)
      if (!key || key.endsWith('/')) return null
      const r = await req('GET', canonicalUri(key), path.startsWith('files/') ? { timeoutMs: Math.max(baseTimeout, FILE_GET_MS) } : {})
      if (r.status === 404) return null
      if (r.status !== 200) fail(r, '下载')
      return new Uint8Array(await r.arrayBuffer())
    },

    async put(path, data) {
      const key = fullKey(path)
      const r = await req('PUT', canonicalUri(key), {
        body: data,
        headers: { 'Content-Type': 'application/octet-stream' },
        timeoutMs: forBytes(data.length)
      })
      if (r.status < 200 || r.status >= 300) fail(r, '上传')
    },

    async del(path) {
      const key = fullKey(path)
      const r = await req('DELETE', canonicalUri(key))
      if (r.status !== 404 && (r.status < 200 || r.status >= 300)) fail(r, '删除')
    },

    async head(path) {
      const key = fullKey(path)
      if (!key || key.endsWith('/')) return null
      const r = await req('HEAD', canonicalUri(key))
      if (r.status === 404) return null
      if (r.status !== 200) fail(r, '检查对象')
      const len = Number(r.headers?.get('content-length') ?? 0)
      const etag = r.headers?.get('etag') ?? undefined
      return { size: Number.isFinite(len) ? len : 0, ...(etag ? { etag } : {}) }
    },

    async getRange(path, range) {
      const key = fullKey(path)
      if (!key || key.endsWith('/')) return null
      const headers: Record<string, string> = range ? { Range: range } : {}
      const r = await req('GET', canonicalUri(key), { headers, timeoutMs: Math.max(baseTimeout, FILE_GET_MS) })
      if (r.status === 404) return null
      if (r.status !== 200 && r.status !== 206 && r.status !== 416) fail(r, '读取片段')
      const body = r.status === 416 ? new Uint8Array(0) : new Uint8Array(await r.arrayBuffer())
      const contentRange = r.headers?.get('content-range') ?? undefined
      const cl = r.headers?.get('content-length')
      const contentLength = cl !== null && cl !== undefined ? Number(cl) : undefined
      const etag = r.headers?.get('etag') ?? undefined
      return {
        status: r.status,
        body,
        ...(contentRange ? { contentRange } : {}),
        ...(contentLength !== undefined && Number.isFinite(contentLength) ? { contentLength } : {}),
        ...(etag ? { etag } : {})
      }
    },

    async presignGet(path, expiresSec = 300) {
      const key = fullKey(path)
      const uri = canonicalUri(key)
      const { amzDate, dateStamp } = amzTimestamps(now())
      const scope = `${dateStamp}/${o.region}/s3/aws4_request`
      const query: [string, string][] = [
        ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
        ['X-Amz-Credential', `${o.accessKeyId}/${scope}`],
        ['X-Amz-Date', amzDate],
        ['X-Amz-Expires', String(Math.max(1, Math.min(604800, Math.floor(expiresSec))))],
        ['X-Amz-SignedHeaders', 'host']
      ]
      const qs = canonicalQuery(query)
      const canonicalRequest = `GET\n${uri}\n${qs}\nhost:${host}\n\nhost\nUNSIGNED-PAYLOAD`
      const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${await o.crypto.sha256Hex(canonicalRequest)}`
      const signature = toHex(await o.crypto.hmacSha256(await signingKey(dateStamp), stringToSign))
      return `${origin}${uri}?${qs}&X-Amz-Signature=${signature}`
    }
  }
}

export { encodeKey }
