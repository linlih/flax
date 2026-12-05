import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, call, CallError, onUnauthorized } from './api'

describe('@flax/web server client api', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('calls /api/rpc and returns value or throws CallError', async () => {
    const mockFetch = vi.fn(async (input: string, init?: RequestInit) => {
      expect(input).toBe('/api/rpc')
      expect(init?.method).toBe('POST')
      const body = JSON.parse(String(init?.body)) as { method: string; args: unknown[] }
      if (body.method === 'library.snapshot') {
        return new Response(JSON.stringify({ ok: true, value: { papers: [] } }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: false, error: 'bad request' }), { status: 400 })
    })
    vi.stubGlobal('fetch', mockFetch)

    await expect(call('library.snapshot')).resolves.toEqual({ papers: [] })
    await expect(call('library.bad')).rejects.toThrowError(CallError)
  })

  it('notifies unauthorized listeners on 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })))
    const listener = vi.fn()
    const off = onUnauthorized(listener)
    await expect(call('library.snapshot')).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(1)
    off()
  })

  it('uploads File objects via /api/upload before calling library.importPaths', async () => {
    const calls: { url: string; body: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body })
        if (url.startsWith('/api/upload')) {
          return new Response(JSON.stringify({ ok: true, token: 'upload-abc/paper.pdf' }), { status: 200 })
        }
        return new Response(JSON.stringify({ ok: true, value: null }), { status: 200 })
      })
    )

    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'paper.pdf', { type: 'application/pdf' })
    const p = api.pathForFile(file)
    await api.library.importPaths([p])

    expect(calls[0]!.url).toBe('/api/upload?name=paper.pdf')
    expect(calls[1]!.url).toBe('/api/rpc')
    expect(JSON.parse(String(calls[1]!.body))).toEqual({ method: 'library.importPaths', args: [['upload-abc/paper.pdf']] })
  })
})
