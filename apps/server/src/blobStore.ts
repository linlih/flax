// 统一文件存储（PDF 与 arXiv 网页版）：支持服务器本地文件系统（files/ab/<hash>.pdf）与火山引擎 TOS（S3 兼容）。
import { createHash, createHmac } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'
import { s3Backend, type S3Backend, type S3Crypto, type S3Fetch } from '@flax/core'
import type { StorageConfig } from './config'

const HASH_RE = /^[0-9a-f]{64}$/

export const nodeS3Crypto: S3Crypto = {
  sha256Hex: async (data) => createHash('sha256').update(data).digest('hex'),
  hmacSha256: async (key, data) => new Uint8Array(createHmac('sha256', key).update(data).digest())
}

export function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

export type BlobServeResult =
  | { kind: 'redirect'; location: string }
  | { kind: 'buffer'; status: number; headers: Record<string, string>; body: Uint8Array }
  | { kind: 'stream'; status: number; headers: Record<string, string>; stream: Readable }

export interface BlobStore {
  readonly kind: 'local' | 'tos'
  has(hash: string): Promise<boolean>
  read(hash: string): Promise<Uint8Array | null>
  put(data: Uint8Array, hash?: string): Promise<string>
  remove(hash: string): Promise<void>
  serve(hash: string, range: string | null): Promise<BlobServeResult | null>
}

function assertHash(hash: string): void {
  if (!HASH_RE.test(hash)) throw new Error('bad hash')
}

function sniffType(head: Uint8Array): string {
  return head.length >= 2 && head[0] === 0x25 && head[1] === 0x50 ? 'application/pdf' : 'text/html; charset=utf-8'
}

function parseRange(range: string | null, size: number): { start: number; end: number } | 'invalid' | null {
  if (!range) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= size) return 'invalid'
  return { start, end }
}

/** 服务器本地文件系统存储：与桌面版、手机版保持相同的 files/ab/<hash>.pdf 目录布局 */
export function localBlobStore(root: string): BlobStore {
  const pathFor = (hash: string) => {
    assertHash(hash)
    return join(root, 'files', hash.slice(0, 2), `${hash}.pdf`)
  }

  return {
    kind: 'local',
    async has(hash) {
      try {
        await stat(pathFor(hash))
        return true
      } catch {
        return false
      }
    },
    async read(hash) {
      try {
        return new Uint8Array(await readFile(pathFor(hash)))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
    },
    async put(data, hash = sha256(data)) {
      const dest = pathFor(hash)
      try {
        await stat(dest)
        return hash
      } catch {
        /* 继续写入 */
      }
      await mkdir(dirname(dest), { recursive: true })
      const tmp = `${dest}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      await writeFile(tmp, data)
      await rename(tmp, dest)
      return hash
    },
    async remove(hash) {
      await rm(pathFor(hash), { force: true })
    },
    async serve(hash, range) {
      const path = pathFor(hash)
      let size: number
      try {
        size = (await stat(path)).size
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
      const fh = await open(path, 'r')
      try {
        const head = Buffer.alloc(Math.min(5, size))
        if (head.length) await fh.read(head, 0, head.length, 0)
        const contentType = sniffType(head)
        const baseHeaders: Record<string, string> = {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=3600'
        }
        const parsed = parseRange(range, size)
        if (parsed === 'invalid') {
          const headers: Record<string, string> = { 'Content-Range': `bytes */${size}` }
          return { kind: 'buffer', status: 416, headers, body: new Uint8Array(0) }
        }
        if (parsed) {
          const len = parsed.end - parsed.start + 1
          const buf = Buffer.alloc(len)
          await fh.read(buf, 0, len, parsed.start)
          return {
            kind: 'buffer',
            status: 206,
            headers: {
              ...baseHeaders,
              'Content-Range': `bytes ${parsed.start}-${parsed.end}/${size}`,
              'Content-Length': String(len)
            },
            body: new Uint8Array(buf)
          }
        }
      } finally {
        await fh.close()
      }
      return {
        kind: 'stream',
        status: 200,
        headers: {
          'Content-Type': await readHeadType(path, size),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=3600',
          'Content-Length': String(size)
        },
        stream: createReadStream(path)
      }
    }
  }
}

async function readHeadType(path: string, size: number): Promise<string> {
  if (size === 0) return 'application/pdf'
  const fh = await open(path, 'r')
  try {
    const head = Buffer.alloc(Math.min(5, size))
    await fh.read(head, 0, head.length, 0)
    return sniffType(head)
  } finally {
    await fh.close()
  }
}

/** TOS / S3 对象存储：对象键为 <prefix>/<前两位>/<hash>.pdf */
export function tosBlobStore(s3: S3Backend, opts: { presign?: boolean } = {}): BlobStore {
  const keyFor = (hash: string) => {
    assertHash(hash)
    return `${hash.slice(0, 2)}/${hash}.pdf`
  }

  return {
    kind: 'tos',
    async has(hash) {
      return (await s3.head(keyFor(hash))) !== null
    },
    async read(hash) {
      return s3.get(keyFor(hash))
    },
    async put(data, hash = sha256(data)) {
      const key = keyFor(hash)
      if (await s3.head(key)) return hash
      await s3.put(key, data)
      return hash
    },
    async remove(hash) {
      await s3.del(keyFor(hash))
    },
    async serve(hash, range) {
      const key = keyFor(hash)
      if (opts.presign) {
        const meta = await s3.head(key)
        if (!meta) return null
        return { kind: 'redirect', location: await s3.presignGet(key, 300) }
      }
      const res = await s3.getRange(key, range)
      if (!res) return null
      if (res.status === 416) {
        return {
          kind: 'buffer',
          status: 416,
          headers: res.contentRange ? { 'Content-Range': res.contentRange } : {},
          body: new Uint8Array(0)
        }
      }
      // Range 读的是文件中间块时前几个字节不是 %PDF，默认当 PDF；全量或从 0 开始时可直接嗅探
      const isFromStart = !range || /^bytes=0-/.test(range.trim())
      const contentType = isFromStart ? sniffType(res.body) : 'application/pdf'
      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=3600',
        'Content-Length': String(res.body.length)
      }
      if (res.contentRange) headers['Content-Range'] = res.contentRange
      return { kind: 'buffer', status: res.status, headers, body: res.body }
    }
  }
}

export function createBlobStore(
  dataDir: string,
  storage: StorageConfig,
  fetchImpl: typeof fetch = fetch
): BlobStore {
  if (storage.kind === 'local') return localBlobStore(dataDir)
  const s3Fetch: S3Fetch = async (url, init) => {
    const r = await fetchImpl(url, {
      method: init.method,
      headers: init.headers,
      ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}),
      ...(init.signal ? { signal: init.signal as AbortSignal } : {})
    })
    return { status: r.status, text: () => r.text(), arrayBuffer: () => r.arrayBuffer(), headers: r.headers }
  }
  const s3 = s3Backend({
    endpoint: storage.endpoint,
    bucket: storage.bucket,
    region: storage.region,
    accessKeyId: storage.accessKeyId,
    secretAccessKey: storage.secretAccessKey,
    prefix: storage.prefix,
    forcePathStyle: storage.forcePathStyle,
    fetch: s3Fetch,
    crypto: nodeS3Crypto,
    timeout: (ms) => AbortSignal.timeout(ms)
  })
  return tosBlobStore(s3, { presign: storage.presign })
}
