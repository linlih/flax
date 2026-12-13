// 服务端全文检索：与桌面 main/search.ts 一致，但用 BlobStore.has(hash) 兼容本地盘与 TOS。
import { collectHits, firstHit, normalizeQuery, plainNote, searchable, TextIndex, type Library, type NoteHit, type SqlDb, type TextSearchResult } from '@flax/core'
import type { BlobStore } from './blobStore'

export interface ServerSearchDeps {
  db: SqlDb
  library: Library
  blobs: BlobStore
  notes: { list(): { id: string; title: string }[]; read(id: string): { body: string } | null }
}

const MAX_PAGE_CHARS = 50_000
const MAX_PAGES = 5_000

export function createSearch(d: ServerSearchDeps) {
  const index = new TextIndex(d.db)

  const pending = async (): Promise<string[]> => {
    const out = new Set<string>()
    for (const p of d.library.listPapers()) {
      for (const f of p.files) {
        if (!index.has(f.hash) && (await d.blobs.has(f.hash))) out.add(f.hash)
      }
    }
    return [...out]
  }

  return {
    pending,

    put(hash: string, pages: unknown): void {
      if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('bad hash')
      if (!Array.isArray(pages) || pages.length > MAX_PAGES || pages.some((t) => typeof t !== 'string')) throw new Error('bad pages')
      index.put(hash, (pages as string[]).map((t) => t.slice(0, MAX_PAGE_CHARS)))
    },

    prune(): void {
      const keep = new Set(d.library.liveFileHashes())
      for (const p of d.library.listTrash()) for (const f of p.files) keep.add(f.hash)
      index.prune(keep)
    },

    pagesFor: (hash: string) => index.pagesFor(hash),
    searchPages: (q: string, limit?: number) => index.search(q, limit),
    indexedCount: () => index.indexedCount(),

    async query(raw: string): Promise<TextSearchResult> {
      const query = normalizeQuery(raw)
      if (!searchable(query)) return { query, papers: [], notes: [], pending: 0 }
      const papers = d.library.listPapers()
      const live = new Set(papers.map((p) => p.id))
      const files = papers.flatMap((p) => p.files.map((f) => ({ paperId: p.id, hash: f.hash })))
      const hits = collectHits({
        query,
        files,
        pages: index.search(query),
        annotations: d.library.searchAnnotations(query).filter((a) => live.has(a.paperId))
      })
      const notes: NoteHit[] = []
      for (const n of d.notes.list()) {
        const body = d.notes.read(n.id)?.body ?? ''
        const found = firstHit(plainNote(body), query)
        if (found) notes.push({ id: n.id, ...found.snippet })
        else if (firstHit(n.title, query)) notes.push({ id: n.id, before: '', match: '', after: '' })
      }
      return { query, papers: hits, notes, pending: (await pending()).length }
    }
  }
}
