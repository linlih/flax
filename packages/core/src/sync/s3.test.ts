import { createHash, createHmac } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { Library } from '../library'
import { createLibrary, SyncEngine } from './engine'
import { createNoteSyncStore, type NoteDoc, type NoteFiles } from './noteStore'
import { nodeCodec } from './node.testutil'
import { parseListObjectsV2, s3Backend, type S3Crypto, type S3Fetch } from './s3'

const nodeS3Crypto: S3Crypto = {
  sha256Hex: async (data) => createHash('sha256').update(data).digest('hex'),
  hmacSha256: async (key, data) => new Uint8Array(createHmac('sha256', key).update(data).digest())
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 内存模拟 S3 / TOS HTTP 服务（支持 ListObjectsV2 分页、GET Range、HEAD、PUT、DELETE） */
function mockS3(opts: { bucket: string; pathStyle?: boolean }): {
  fetch: S3Fetch
  objects: Map<string, Uint8Array>
  requests: { method: string; url: string; headers: Record<string, string> }[]
} {
  const objects = new Map<string, Uint8Array>()
  const requests: { method: string; url: string; headers: Record<string, string> }[] = []

  const keyFromUrl = (u: URL): string => {
    const p = decodeURIComponent(u.pathname).replace(/^\/+/, '')
    if (opts.pathStyle) {
      const prefix = `${opts.bucket}/`
      if (p === opts.bucket) return ''
      return p.startsWith(prefix) ? p.slice(prefix.length) : p
    }
    return p
  }

  const fetch: S3Fetch = async (rawUrl, init) => {
    requests.push({ method: init.method, url: rawUrl, headers: { ...init.headers } })
    const u = new URL(rawUrl)
    const key = keyFromUrl(u)

    if (init.method === 'GET' && u.searchParams.get('list-type') === '2') {
      const prefix = u.searchParams.get('prefix') ?? ''
      const delimiter = u.searchParams.get('delimiter') ?? ''
      const token = u.searchParams.get('continuation-token')
      const dirs = new Set<string>()
      const files: string[] = []
      for (const k of [...objects.keys()].sort()) {
        if (!k.startsWith(prefix)) continue
        const rest = k.slice(prefix.length)
        const slash = delimiter ? rest.indexOf(delimiter) : -1
        if (slash >= 0) dirs.add(prefix + rest.slice(0, slash + 1))
        else if (rest) files.push(k)
      }
      const allDirs = [...dirs].sort()
      // 测试分页：每次最多返回 2 个文件
      const start = token ? Number(token) : 0
      const pageFiles = files.slice(start, start + 2)
      const hasMore = start + 2 < files.length
      const dirXml = start === 0 ? allDirs.map((d) => `<CommonPrefixes><Prefix>${escapeXml(d)}</Prefix></CommonPrefixes>`).join('') : ''
      const fileXml = pageFiles.map((k) => `<Contents><Key>${escapeXml(k)}</Key></Contents>`).join('')
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<ListBucketResult>` +
        `<IsTruncated>${hasMore ? 'true' : 'false'}</IsTruncated>` +
        (hasMore ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : '') +
        dirXml +
        fileXml +
        `</ListBucketResult>`
      return { status: 200, text: async () => xml, arrayBuffer: async () => new ArrayBuffer(0) }
    }

    if (init.method === 'PUT') {
      objects.set(key, init.body ? new Uint8Array(init.body) : new Uint8Array(0))
      return { status: 200, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    }

    if (init.method === 'DELETE') {
      objects.delete(key)
      return { status: 204, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    }

    if (init.method === 'HEAD') {
      const data = objects.get(key)
      if (!data) return { status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      const map = new Map([
        ['content-length', String(data.length)],
        ['etag', '"mock-etag"']
      ])
      return { status: 200, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0), headers: { get: (n) => map.get(n.toLowerCase()) ?? null } }
    }

    if (init.method === 'GET') {
      const data = objects.get(key)
      if (!data) return { status: 404, text: async () => 'NoSuchKey', arrayBuffer: async () => new ArrayBuffer(0) }
      const range = init.headers['Range'] ?? init.headers['range']
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range)
        if (m) {
          const s = m[1] ? Number(m[1]) : Math.max(0, data.length - Number(m[2]))
          const e = m[1] && m[2] ? Math.min(data.length - 1, Number(m[2])) : data.length - 1
          if (s > e || s >= data.length) {
            const map = new Map([['content-range', `bytes */${data.length}`]])
            return { status: 416, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0), headers: { get: (n) => map.get(n.toLowerCase()) ?? null } }
          }
          const slice = data.slice(s, e + 1)
          const map = new Map([
            ['content-range', `bytes ${s}-${e}/${data.length}`],
            ['content-length', String(slice.length)],
            ['etag', '"mock-etag"']
          ])
          return {
            status: 206,
            text: async () => new TextDecoder().decode(slice),
            arrayBuffer: async () => new Uint8Array(slice).buffer,
            headers: { get: (n) => map.get(n.toLowerCase()) ?? null }
          }
        }
      }
      const map = new Map([['content-length', String(data.length)]])
      return {
        status: 200,
        text: async () => new TextDecoder().decode(data),
        arrayBuffer: async () => new Uint8Array(data).buffer,
        headers: { get: (n) => map.get(n.toLowerCase()) ?? null }
      }
    }

    return { status: 405, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
  }

  return { fetch, objects, requests }
}

describe('s3Backend (TOS / S3 compatible)', () => {
  it('parses ListObjectsV2 XML including CommonPrefixes, Contents, and pagination token', () => {
    const xml = `
      <ListBucketResult>
        <IsTruncated>true</IsTruncated>
        <NextContinuationToken>tok&amp;1</NextContinuationToken>
        <CommonPrefixes><Prefix>Flax/log/dev-1/</Prefix></CommonPrefixes>
        <Contents><Key>Flax/log/a.flx</Key></Contents>
        <Contents><Key>Flax/log/</Key></Contents>
      </ListBucketResult>
    `
    expect(parseListObjectsV2(xml, 'Flax/log/')).toEqual({
      entries: ['dev-1/', 'a.flx'],
      nextToken: 'tok&1'
    })
  })

  it('signs TOS virtual-hosted requests and generates SigV4 presigned URLs', async () => {
    const srv = mockS3({ bucket: 'my-papers' })
    const s3 = s3Backend({
      endpoint: 'https://tos-cn-beijing.volces.com',
      bucket: 'my-papers',
      region: 'cn-beijing',
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'SECRETKEYEXAMPLE',
      prefix: 'Flax',
      fetch: srv.fetch,
      crypto: nodeS3Crypto,
      now: () => new Date('2026-12-05T12:00:00.000Z')
    })

    await s3.put('files/ab/test.pdf', new TextEncoder().encode('0123456789'))
    expect(srv.requests[0]!.url).toBe('https://my-papers.tos-cn-beijing.volces.com/Flax/files/ab/test.pdf')
    expect(srv.requests[0]!.headers['Authorization']).toContain('Credential=AKIDEXAMPLE/20261205/cn-beijing/s3/aws4_request')
    expect(srv.requests[0]!.headers['x-amz-date']).toBe('20261205T120000Z')

    const head = await s3.head('files/ab/test.pdf')
    expect(head).toEqual({ size: 10, etag: '"mock-etag"' })

    const range = await s3.getRange('files/ab/test.pdf', 'bytes=2-5')
    expect(range?.status).toBe(206)
    expect(range?.contentRange).toBe('bytes 2-5/10')
    expect(new TextDecoder().decode(range!.body)).toBe('2345')

    const url = new URL(await s3.presignGet('files/ab/test.pdf', 120))
    expect(url.origin).toBe('https://my-papers.tos-cn-beijing.volces.com')
    expect(url.pathname).toBe('/Flax/files/ab/test.pdf')
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256')
    expect(url.searchParams.get('X-Amz-Credential')).toBe('AKIDEXAMPLE/20261205/cn-beijing/s3/aws4_request')
    expect(url.searchParams.get('X-Amz-Expires')).toBe('120')
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host')
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('supports path-style listing across paginated responses and SyncEngine round-trip', async () => {
    const srv = mockS3({ bucket: 'papers', pathStyle: true })
    const s3 = s3Backend({
      endpoint: 'http://127.0.0.1:9000',
      bucket: 'papers',
      region: 'us-east-1',
      accessKeyId: 'minio',
      secretAccessKey: 'miniosecret',
      prefix: 'Flax',
      forcePathStyle: true,
      fetch: srv.fetch,
      crypto: nodeS3Crypto
    })

    // 写入多个文件验证分页
    await s3.put('snap/d1-0000000001.flx', new Uint8Array([1]))
    await s3.put('snap/d2-0000000001.flx', new Uint8Array([2]))
    await s3.put('snap/d3-0000000001.flx', new Uint8Array([3]))
    await s3.put('log/d1/0000000001.flx', new Uint8Array([4]))
    expect((await s3.list('snap/'))?.sort()).toEqual(['d1-0000000001.flx', 'd2-0000000001.flx', 'd3-0000000001.flx'])
    expect(await s3.list('log/')).toEqual(['d1/'])

    // 与 SyncEngine 完整端到端同步测试
    const srv2 = mockS3({ bucket: 'flax-sync' })
    const backend = s3Backend({
      endpoint: 'https://tos-cn-beijing.volces.com',
      bucket: 'flax-sync',
      region: 'cn-beijing',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      fetch: srv2.fetch,
      crypto: nodeS3Crypto
    })
    const { key } = await createLibrary(backend, nodeCodec, 'sync-pass')

    const makeDev = (name: string) => {
      const db = new DatabaseSync(':memory:')
      const lib = new Library(db)
      const docs = new Map<string, NoteDoc>()
      const files: NoteFiles = {
        all: () => [...docs.values()],
        put: (d) => void docs.set(d.id, d),
        remove: (id) => void docs.delete(id)
      }
      const tx = <T>(fn: () => T): T => {
        db.exec('BEGIN')
        try {
          const r = fn()
          db.exec('COMMIT')
          return r
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
      }
      const engine = new SyncEngine({
        backend,
        codec: nodeCodec,
        stores: [lib.syncStore(), lib.conversationSyncStore(), createNoteSyncStore(db, lib.deviceId, files, tx, () => crypto.randomUUID())],
        state: { get: (k) => lib.metaGet(k), set: (k, v) => lib.metaSet(k, v) },
        deviceId: lib.deviceId,
        deviceName: name,
        platform: 'linux',
        key
      })
      return { lib, engine }
    }

    const a = makeDev('Server')
    const b = makeDev('Browser')
    a.lib.addPaper({ title: 'Attention Is All You Need', authors: [{ family: 'Vaswani' }], identifiers: { arxiv: '1706.03762' }, source: 'arxiv' })
    await a.engine.sync()
    const res = await b.engine.sync()
    expect(res.received).toBeGreaterThan(0)
    expect(b.lib.listPapers().map((p) => p.title)).toEqual(['Attention Is All You Need'])
  })

  it('maps auth and rate-limit HTTP statuses to SyncError', async () => {
    const denied = s3Backend({
      endpoint: 'https://tos-cn-beijing.volces.com',
      bucket: 'b',
      region: 'cn-beijing',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      fetch: async () => ({ status: 403, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }),
      crypto: nodeS3Crypto
    })
    await expect(denied.get('flax.json')).rejects.toMatchObject({ code: 'auth' })

    const limited = s3Backend({
      endpoint: 'https://tos-cn-beijing.volces.com',
      bucket: 'b',
      region: 'cn-beijing',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      fetch: async () => ({ status: 503, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }),
      crypto: nodeS3Crypto
    })
    await expect(limited.put('x', new Uint8Array([1]))).rejects.toMatchObject({ code: 'rate_limited' })
  })
})
