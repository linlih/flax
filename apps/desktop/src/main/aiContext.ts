// 为桌面主进程和服务端组装 AI 上下文检索（单篇感知 + 全库 RAG），复用 TextIndex、Library 与 NoteStore。
import { buildLibraryContext, buildPaperContext, LIBRARY_CHAT_ID, type Library, type PaperContextNote, type TextIndex } from '@flax/core'

export interface NoteReader {
  list(): { id: string; title: string; paperId?: string }[]
  read(id: string): { note: { id: string; title: string; paperId?: string }; body: string } | null
}

export function createAiContextProvider(opts: {
  library: Library
  searchDb: {
    pagesFor(hash: string): { page: number; text: string }[]
    searchPages(q: string, limit?: number): { hash: string; page: number; text: string }[]
  }
  notes: NoteReader
}) {
  const allNotes = (): PaperContextNote[] => {
    const out: PaperContextNote[] = []
    for (const n of opts.notes.list()) {
      const full = opts.notes.read(n.id)
      if (full) out.push({ title: n.title, ...(n.paperId ? { paperId: n.paperId } : {}), body: full.body })
    }
    return out
  }

  return (paperId: string, question: string, quote?: string): { system?: string; context: string } | null => {
    if (paperId === LIBRARY_CHAT_ID) {
      const papers = opts.library.listPapers()
      if (!papers.length) return null
      const r = buildLibraryContext({
        papers,
        annotations: opts.library.listAllAnnotations(1000),
        notes: allNotes(),
        searchPages: (term, limit) => opts.searchDb.searchPages(term, limit),
        pagesForHash: (hash) => opts.searchDb.pagesFor(hash),
        question,
        ...(quote ? { quote } : {})
      })
      return r.context ? { system: r.system, context: r.context } : null
    }

    const paper = opts.library.getPaper(paperId)
    if (!paper) return null
    const main = paper.files.find((f) => f.role === 'main') ?? paper.files[0]
    const pages = main ? opts.searchDb.pagesFor(main.hash) : []
    const annotations = opts.library.listAnnotations(paperId)
    const paperNotes = allNotes().filter((n) => n.paperId === paperId)
    const r = buildPaperContext({
      paper,
      pages,
      annotations,
      notes: paperNotes,
      question,
      ...(quote ? { quote } : {})
    })
    return r.context ? { system: r.system, context: r.context } : null
  }
}

export type { TextIndex }
