// arXiv 网页版：使用 BlobStore 存放打包后的 HTML，兼容本地文件系统与 TOS。
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, normalize, sep } from 'node:path'
import { ensureWebCopy, type HtmlFiles, type HtmlGet, type WebCopyDeps, type WebCopyResult } from '@flax/core'
import type { BlobStore } from './blobStore'

export function createWebCopies(o: {
  cacheRoot: string
  blobs: BlobStore
  library: WebCopyDeps['library']
  fetchSynced: (hash: string) => Promise<boolean>
  fetchImpl: typeof fetch
}): (paperId: string, id: string, version: string | null) => Promise<WebCopyResult> {
  const at = (key: string, name: string) => {
    const p = normalize(join(o.cacheRoot, key, name))
    if (!p.startsWith(normalize(o.cacheRoot) + sep)) throw new Error('bad path')
    return p
  }
  const cache: HtmlFiles = {
    readText: async (key, name) => readFile(at(key, name), 'utf8').catch(() => null),
    readBytes: async (key, name) => readFile(at(key, name)).then((b) => new Uint8Array(b), () => null),
    writeText: async (key, name, text) => {
      const p = at(key, name)
      await mkdir(dirname(p), { recursive: true })
      await writeFile(p, text)
    }
  }
  const get: HtmlGet = async (url) => {
    const res = await o.fetchImpl(url, {
      headers: { 'User-Agent': 'Flax/0.1 (open-source server reference manager)' },
      signal: AbortSignal.timeout(60_000)
    })
    return { status: res.status, body: new Uint8Array(await res.arrayBuffer()), type: res.headers.get('content-type') ?? '' }
  }
  const store = {
    has: (hash: string) => o.blobs.has(hash),
    put: (data: Uint8Array) => o.blobs.put(data)
  }
  const running = new Map<string, Promise<WebCopyResult>>()
  return (paperId, id, version) => {
    const k = `${paperId}/${version ?? ''}`
    let p = running.get(k)
    if (!p) {
      p = ensureWebCopy(paperId, id, version, { library: o.library, store, fetchSynced: o.fetchSynced, get, cache }).finally(() => running.delete(k))
      running.set(k, p)
    }
    return p
  }
}
