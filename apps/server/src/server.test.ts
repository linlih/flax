import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { s3Backend, type S3Fetch } from '@flax/core'
import { afterEach, describe, expect, it } from 'vitest'
import { makePdf } from '../../desktop/src/main/testing/makePdf'
import { createFlaxServer, type FlaxServer } from './app'
import { localBlobStore, nodeS3Crypto, sha256, tosBlobStore } from './blobStore'
import { isLoopbackHost, loadConfig, type ServerConfig } from './config'

const dirs: string[] = []
const servers: FlaxServer[] = []

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'flax-server-test-'))
  dirs.push(d)
  return d
}

function baseConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    dataDir: tempDir(),
    host: '127.0.0.1',
    port: 0,
    password: null,
    allowNoAuth: false,
    cookieSecure: 'auto',
    webDist: join(tempDir(), 'no-dist'),
    storage: { kind: 'local' },
    ...overrides
  }
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.close()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

async function rpc<T = unknown>(baseUrl: string, method: string, args: unknown[] = [], cookie = ''): Promise<T> {
  const res = await fetch(`${baseUrl}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify({ method, args })
  })
  const data = (await res.json()) as { ok: boolean; value?: T; error?: string }
  if (!res.ok || !data.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data.value as T
}

describe('server config & auth guard', () => {
  it('parses local and TOS storage config from env', () => {
    const local = loadConfig({ FLAX_DATA_DIR: '/tmp/flax-a', FLAX_PORT: '4000' })
    expect(local.storage).toEqual({ kind: 'local' })
    expect(local.port).toBe(4000)
    expect(isLoopbackHost('127.0.0.1')).toBe(true)
    expect(isLoopbackHost('0.0.0.0')).toBe(false)

    expect(() => loadConfig({ FLAX_STORAGE: 'tos' })).toThrow(/FLAX_TOS_ENDPOINT/)
    const tos = loadConfig({
      FLAX_STORAGE: 'tos',
      FLAX_TOS_ENDPOINT: 'https://tos-cn-beijing.volces.com',
      FLAX_TOS_BUCKET: 'flax-bucket',
      FLAX_TOS_REGION: 'cn-beijing',
      FLAX_TOS_ACCESS_KEY: 'ak',
      FLAX_TOS_SECRET_KEY: 'sk',
      FLAX_TOS_PRESIGN: 'true'
    })
    expect(tos.storage).toEqual({
      kind: 'tos',
      endpoint: 'https://tos-cn-beijing.volces.com',
      bucket: 'flax-bucket',
      region: 'cn-beijing',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      prefix: 'blobs',
      forcePathStyle: false,
      presign: true
    })
  })

  it('refuses binding non-loopback host without password unless allowNoAuth is set', () => {
    expect(() => createFlaxServer(baseConfig({ host: '0.0.0.0', password: null, allowNoAuth: false }))).toThrow(/FLAX_PASSWORD/)
    const srv = createFlaxServer(baseConfig({ host: '0.0.0.0', password: null, allowNoAuth: true }))
    servers.push(srv)
  })
})

describe('Flax HTTP server', () => {
  it('enforces passphrase authentication with HttpOnly session cookie', async () => {
    const srv = createFlaxServer(baseConfig({ password: 'secret-passphrase' }))
    servers.push(srv)
    const { url } = await srv.listen()

    const auth0 = await (await fetch(`${url}/api/auth`)).json()
    expect(auth0).toEqual({ required: true, authenticated: false })

    const unauthRpc = await fetch(`${url}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'library.snapshot', args: [] })
    })
    expect(unauthRpc.status).toBe(401)

    const badLogin = await fetch(`${url}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' })
    })
    expect(badLogin.status).toBe(401)

    const okLogin = await fetch(`${url}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret-passphrase' })
    })
    expect(okLogin.status).toBe(200)
    const setCookie = okLogin.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('flax_session=')
    expect(setCookie).toContain('HttpOnly')
    const cookie = setCookie.split(';')[0]!

    const auth1 = await (await fetch(`${url}/api/auth`, { headers: { Cookie: cookie } })).json()
    expect(auth1).toEqual({ required: true, authenticated: true })

    const snap = await rpc<{ papers: unknown[] }>(url, 'library.snapshot', [], cookie)
    expect(snap.papers).toEqual([])

    await fetch(`${url}/api/logout`, { method: 'POST', headers: { Cookie: cookie } })
  })

  it('supports PDF upload, Range serving, annotations, notes, search, and SSE events (local fs)', async () => {
    const srv = createFlaxServer(baseConfig(), { fetchImpl: async () => new Response('not found', { status: 404 }) })
    servers.push(srv)
    const { url } = await srv.listen()

    // 订阅 SSE 事件
    const sseAbort = new AbortController()
    const sseRes = await fetch(`${url}/api/events`, { signal: sseAbort.signal })
    expect(sseRes.status).toBe(200)
    const reader = sseRes.body!.getReader()
    const receivedEvents: string[] = []
    const pump = (async () => {
      const dec = new TextDecoder()
      let buf = ''
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          for (const block of buf.split('\n\n')) {
            const m = /^data:\s*(.+)$/m.exec(block)
            if (m) receivedEvents.push((JSON.parse(m[1]!) as { event: string }).event)
          }
          const last = buf.lastIndexOf('\n\n')
          if (last >= 0) buf = buf.slice(last + 2)
        }
      } catch {
        /* abort */
      }
    })()

    // 上传一份最小有效 PDF 并导入
    const pdf = makePdf([[{ text: 'Attention Is All You Need', size: 18, y: 700 }]], { title: 'Attention Is All You Need', author: 'Vaswani' })
    const hash = sha256(pdf)
    const up = await fetch(`${url}/api/upload?name=attention.pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: new Uint8Array(pdf)
    })
    const { token } = (await up.json()) as { token: string }
    await rpc(url, 'library.importPaths', [[token]])

    const snap = await rpc<{ papers: { id: string; title: string; files: { hash: string }[] }[] }>(url, 'library.snapshot')
    expect(snap.papers).toHaveLength(1)
    const paper = snap.papers[0]!
    expect(paper.title).toBe('Attention Is All You Need')
    expect(paper.files[0]!.hash).toBe(hash)

    // HTTP Range 请求读取 PDF 切片
    const full = await fetch(`${url}/files/${hash}`)
    expect(full.status).toBe(200)
    expect(full.headers.get('content-type')).toBe('application/pdf')
    expect(full.headers.get('accept-ranges')).toBe('bytes')

    const part = await fetch(`${url}/files/${hash}`, { headers: { Range: 'bytes=0-7' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe(`bytes 0-7/${pdf.length}`)
    expect(new TextDecoder().decode(await part.arrayBuffer())).toBe(new TextDecoder().decode(pdf.slice(0, 8)))

    const badRange = await fetch(`${url}/files/${hash}`, { headers: { Range: `bytes=${pdf.length + 10}-${pdf.length + 20}` } })
    expect(badRange.status).toBe(416)

    // 批注、笔记与全文检索
    const anno = await rpc<{ id: string }>(url, 'library.addAnnotation', [
      {
        paperId: paper.id,
        fileHash: hash,
        type: 'highlight',
        origin: 'select',
        color: 'yellow',
        page: 0,
        target: { rects: [[10, 20, 100, 30]], quote: { exact: 'Attention Is All You Need', prefix: '', suffix: '' } }
      }
    ])
    expect(anno.id).toBeTruthy()

    const note = await rpc<{ id: string }>(url, 'notes.create', [{ paperId: paper.id, body: 'Transformer 核心论文' }])
    expect((await rpc<{ body: string }>(url, 'notes.read', [note.id])).body).toContain('Transformer')

    await rpc(url, 'search.put', [hash, ['Attention Is All You Need']])
    const searchRes = await rpc<{ papers: { paperId: string }[]; notes: { id: string }[] }>(url, 'search.query', ['Attention'])
    expect(searchRes.papers.map((p) => p.paperId)).toContain(paper.id)

    // 给 SSE 一点时间刷新缓冲区
    await new Promise((r) => setTimeout(r, 40))
    sseAbort.abort()
    await pump
    expect(receivedEvents).toContain('library:changed')
    expect(receivedEvents).toContain('notes:changed')
  })

  it('serves PDFs from TOS BlobStore (Range proxy and presigned 302 redirect)', async () => {
    const objects = new Map<string, Uint8Array>()
    const mockFetch: S3Fetch = async (rawUrl, init) => {
      const u = new URL(rawUrl)
      const key = decodeURIComponent(u.pathname).replace(/^\/+/, '')
      if (init.method === 'PUT') {
        objects.set(key, init.body ? new Uint8Array(init.body) : new Uint8Array(0))
        return { status: 200, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      }
      if (init.method === 'HEAD') {
        const d = objects.get(key)
        if (!d) return { status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
        const h = new Map([['content-length', String(d.length)]])
        return { status: 200, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0), headers: { get: (n) => h.get(n.toLowerCase()) ?? null } }
      }
      if (init.method === 'GET') {
        const d = objects.get(key)
        if (!d) return { status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
        const range = init.headers['Range']
        if (range) {
          const m = /^bytes=(\d+)-(\d+)$/.exec(range)!
          const s = Number(m[1])
          const e = Math.min(d.length - 1, Number(m[2]))
          const slice = d.slice(s, e + 1)
          const h = new Map([
            ['content-range', `bytes ${s}-${e}/${d.length}`],
            ['content-length', String(slice.length)]
          ])
          return {
            status: 206,
            text: async () => '',
            arrayBuffer: async () => new Uint8Array(slice).buffer,
            headers: { get: (n) => h.get(n.toLowerCase()) ?? null }
          }
        }
        const h = new Map([['content-length', String(d.length)]])
        return { status: 200, text: async () => '', arrayBuffer: async () => new Uint8Array(d).buffer, headers: { get: (n) => h.get(n.toLowerCase()) ?? null } }
      }
      if (init.method === 'DELETE') {
        objects.delete(key)
        return { status: 204, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
      }
      return { status: 405, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    }

    const s3 = s3Backend({
      endpoint: 'https://tos-cn-beijing.volces.com',
      bucket: 'flax-test',
      region: 'cn-beijing',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      prefix: 'blobs',
      fetch: mockFetch,
      crypto: nodeS3Crypto
    })

    const pdf = makePdf([[{ text: 'TOS Stored Paper', size: 16, y: 700 }]], { title: 'TOS Stored Paper' })
    const hash = sha256(pdf)

    // 1. 服务端代理 Range 模式
    const proxySrv = createFlaxServer(baseConfig(), { blobStore: tosBlobStore(s3, { presign: false }) })
    servers.push(proxySrv)
    const { url } = await proxySrv.listen()
    const up = await fetch(`${url}/api/upload?name=tos.pdf`, { method: 'POST', body: new Uint8Array(pdf) })
    const { token } = (await up.json()) as { token: string }
    await rpc(url, 'library.importPaths', [[token]])
    expect(objects.has(`blobs/${hash.slice(0, 2)}/${hash}.pdf`)).toBe(true)

    const part = await fetch(`${url}/files/${hash}`, { headers: { Range: 'bytes=0-4' } })
    expect(part.status).toBe(206)
    expect(new TextDecoder().decode(await part.arrayBuffer())).toBe('%PDF-')

    // 2. 预签名 302 重定向模式
    const presignStore = tosBlobStore(s3, { presign: true })
    const served = await presignStore.serve(hash, null)
    expect(served?.kind).toBe('redirect')
    if (served?.kind === 'redirect') {
      expect(served.location).toContain('https://flax-test.tos-cn-beijing.volces.com/blobs/')
      expect(served.location).toContain('X-Amz-Signature=')
    }

    // 确认 localBlobStore 直接删除清理也正常
    const lb = localBlobStore(tempDir())
    await lb.put(pdf, hash)
    expect(await lb.has(hash)).toBe(true)
    await lb.remove(hash)
    expect(await lb.has(hash)).toBe(false)
  })

  it('rate-limits repeated /api/login failures and exposes diagnostics RPCs', async () => {
    const srv = createFlaxServer(baseConfig({ password: 'correct-passphrase' }))
    servers.push(srv)
    const { url } = await srv.listen()

    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${url}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong' })
      })
      expect(r.status).toBe(401)
    }

    const blocked = await fetch(`${url}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'correct-passphrase' })
    })
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)

    // 换一个 X-Forwarded-For IP 验证正确登录后能调诊断与自动轻备份 RPC
    const ok = await fetch(`${url}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.42' },
      body: JSON.stringify({ password: 'correct-passphrase' })
    })
    expect(ok.status).toBe(200)
    const cookie = ok.headers.get('set-cookie')!.split(';')[0]!

    const backup = await rpc<{ count: number }>(url, 'diagnostics.backup', [], cookie)
    expect(backup.count).toBe(1)

    const summary = await rpc<{ autoBackup: { count: number } | null; recentLogs: { msg: string }[] }>(url, 'diagnostics.summary', [], cookie)
    expect(summary.autoBackup?.count).toBe(1)
    expect(summary.recentLogs.some((e) => e.msg === 'login.rate_limited')).toBe(true)

    const exported = await rpc<{ text: string }>(url, 'diagnostics.export', [], cookie)
    expect(exported.text).toContain('# Flax 诊断报告')
    expect(exported.text).not.toContain('correct-passphrase')
  })
})
