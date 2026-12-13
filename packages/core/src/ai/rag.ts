// 单篇精读与全库跨论文检索增强（RAG）：纯 TypeScript，不依赖平台或模型 SDK。
// 从本地已有的 Paper 元数据、TextIndex 全文页、批注和笔记中召回最相关片段，拼成带页码/论文引用的上下文。
import type { Annotation, Paper } from '../model'

/** 跨全库 AI 对话在 ai_conversations 表里使用的保留 paperId */
export const LIBRARY_CHAT_ID = '__library__'

const STOP_EN = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'what', 'which', 'how', 'why',
  'when', 'where', 'who', 'can', 'does', 'did', 'into', 'about', 'paper', 'papers', 'compare', 'between',
  'summary', 'summarize', 'explain', 'using', 'used', 'based', 'have', 'has', 'had', 'not', 'but', 'all', 'any',
  'is', 'in', 'on', 'at', 'to', 'of', 'or', 'an', 'be', 'by', 'it', 'as'
])

const CJK_CHAR = /[\u3400-\u9fff]/

/** 从中英文问题里提取检索词：英文词 + 中文字词（2~3 字切片），去重保序 */
export function extractQueryTerms(text: string): string[] {
  const clean = text.normalize('NFKC').trim()
  if (!clean) return []
  const out: string[] = []
  const seen = new Set<string>()
  const push = (t: string) => {
    const k = t.toLowerCase()
    if (!seen.has(k)) {
      seen.add(k)
      out.push(t)
    }
  }

  for (const m of clean.matchAll(/[A-Za-z0-9][A-Za-z0-9._-]{1,}/g)) {
    const w = m[0]!
    if (!STOP_EN.has(w.toLowerCase())) push(w)
  }
  for (const m of clean.matchAll(/[\u3400-\u9fff]{2,}/g)) {
    const seg = m[0]!
    if (seg.length <= 8) push(seg)
    if (seg.length > 4) {
      for (let i = 0; i <= seg.length - 2; i++) {
        push(seg.slice(i, i + 2))
        if (i <= seg.length - 3) push(seg.slice(i, i + 3))
        if (out.length >= 24) break
      }
    }
  }
  if (out.length === 0 && CJK_CHAR.test(clean)) {
    const chars = [...clean].filter((c) => CJK_CHAR.test(c))
    if (chars.length >= 2) push(chars.slice(0, 4).join(''))
  }
  return out.slice(0, 16)
}

function scoreText(text: string, terms: string[]): number {
  if (!text || !terms.length) return 0
  const low = text.toLowerCase()
  let score = 0
  for (const t of terms) {
    const needle = t.toLowerCase()
    let idx = low.indexOf(needle)
    if (idx < 0) continue
    let hits = 0
    while (idx >= 0 && hits < 5) {
      hits++
      idx = low.indexOf(needle, idx + needle.length)
    }
    // 命中不同检索词越多越重要，同一词多次命中递减加分
    score += 3 + (hits - 1) * 0.8 + (needle.length >= 5 ? 1.5 : 0)
  }
  return score
}

export interface PaperContextNote {
  title: string
  paperId?: string
  body: string
}

export function buildPaperContext(input: {
  paper: Paper
  pages: { page: number; text: string }[]
  annotations: Annotation[]
  notes: PaperContextNote[]
  question: string
  quote?: string
  maxChars?: number
}): { system: string; context: string; usedPages: number[]; totalPages: number } {
  const budget = input.maxChars ?? 18_000
  const { paper, pages, annotations, notes, question, quote } = input
  const terms = extractQueryTerms([question, quote ?? ''].join(' '))
  const parts: string[] = []
  let used = 0

  const append = (block: string): boolean => {
    if (!block) return true
    const extra = block.length + 2
    if (used + extra > budget && parts.length > 0) return false
    parts.push(block)
    used += extra
    return true
  }

  const authors = paper.authors.map((a) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean).join(', ')
  const head = [
    `当前论文：《${paper.title}》`,
    authors ? `作者：${authors}` : '',
    paper.year || paper.venue ? `发表：${[paper.venue, paper.year].filter(Boolean).join(' · ')}` : '',
    paper.abstract ? `摘要：${paper.abstract.slice(0, 1600)}` : ''
  ].filter(Boolean).join('\n')
  append(head)

  if (notes.length) {
    const scoredNotes = notes
      .map((n) => ({ n, s: scoreText(`${n.title}\n${n.body}`, terms) }))
      .sort((a, b) => b.s - a.s)
    const noteLines: string[] = []
    for (const { n } of scoredNotes.slice(0, 3)) {
      const body = n.body.replace(/\s+/g, ' ').trim().slice(0, 800)
      if (body) noteLines.push(`- 笔记《${n.title}》：${body}`)
    }
    if (noteLines.length) append(`相关笔记：\n${noteLines.join('\n')}`)
  }

  if (annotations.length) {
    const scoredAnnos = annotations
      .map((a) => ({ a, s: scoreText(`${a.target.quote.exact} ${a.comment ?? ''}`, terms) }))
      .sort((a, b) => b.s - a.s || a.a.page - b.a.page)
    const annoLines: string[] = []
    for (const { a } of scoredAnnos.slice(0, 12)) {
      const txt = a.target.quote.exact.replace(/\s+/g, ' ').trim().slice(0, 220)
      const c = a.comment?.trim() ? `（评论：${a.comment.trim().slice(0, 140)}）` : ''
      annoLines.push(`- 第 ${a.page + 1} 页：「${txt}」${c}`)
    }
    if (annoLines.length) append(`用户在这篇论文里的批注：\n${annoLines.join('\n')}`)
  }

  const usedPages: number[] = []
  if (pages.length) {
    const ranked = pages
      .map((p) => ({
        page: p.page,
        text: p.text,
        score: scoreText(p.text, terms) + (p.page === 1 ? 0.5 : 0)
      }))
      .sort((a, b) => b.score - a.score || a.page - b.page)

    const picked = new Map<number, string>()
    // 没有关键词命中时（例如“总结一下这篇论文”）至少带上前 2 页和分布靠后页
    if (ranked.every((r) => r.score <= 0.5)) {
      for (const p of pages.slice(0, 3)) picked.set(p.page, p.text)
      if (pages.length > 4) {
        const mid = pages[Math.floor(pages.length / 2)]
        const tail = pages[pages.length - 1]
        if (mid) picked.set(mid.page, mid.text)
        if (tail) picked.set(tail.page, tail.text)
      }
    } else {
      // 总是保留第 1 页作背景，再按相关性挑最匹配的页
      if (pages[0]) picked.set(pages[0].page, pages[0].text)
      for (const r of ranked) {
        if (picked.size >= 8) break
        if (r.score > 0 || picked.size < 3) picked.set(r.page, r.text)
      }
    }

    const ordered = [...picked.entries()].sort((a, b) => a[0] - b[0])
    for (const [pg, text] of ordered) {
      const room = budget - used
      if (room < 300) break
      const slice = text.slice(0, Math.min(3500, room - 30))
      if (!append(`[第 ${pg} 页]\n${slice}`)) break
      usedPages.push(pg)
    }
  }

  const system = [
    '你是帮助中文读者精读学术论文的助手。用简体中文回答，术语第一次出现时在括号里附英文原词。',
    '回答直接、具体、不客套，优先依据下面给出的论文原文、用户批注和笔记作答；没提供到的细节不要编造，明确说明未在当前上下文中找到。',
    '当你引用上方 [第 N 页] 里的原文作为依据时，请在对应句子末尾附上定位标记，格式严格为 ⟦页码|原文里一段简短原话⟧（例如 ⟦3|We propose a residual learning framework⟧），方便读者点击直接跳到那一页。'
  ].join('\n')

  return { system, context: parts.join('\n\n'), usedPages, totalPages: pages.length }
}

export function buildLibraryContext(input: {
  papers: Paper[]
  annotations: Annotation[]
  notes: PaperContextNote[]
  searchPages?: (term: string, limit?: number) => { hash: string; page: number; text: string }[]
  pagesForHash?: (hash: string) => { page: number; text: string }[]
  question: string
  quote?: string
  maxPapers?: number
  maxChars?: number
}): { system: string; context: string; sources: { paperId: string; title: string }[] } {
  const maxPapers = input.maxPapers ?? 6
  const budget = input.maxChars ?? 20_000
  const terms = extractQueryTerms([input.question, input.quote ?? ''].join(' '))

  const hashToPaper = new Map<string, Paper[]>()
  for (const p of input.papers) {
    for (const f of p.files) {
      const arr = hashToPaper.get(f.hash) ?? []
      arr.push(p)
      hashToPaper.set(f.hash, arr)
    }
  }

  const annosByPaper = new Map<string, Annotation[]>()
  for (const a of input.annotations) {
    const arr = annosByPaper.get(a.paperId) ?? []
    arr.push(a)
    annosByPaper.set(a.paperId, arr)
  }

  const notesByPaper = new Map<string, PaperContextNote[]>()
  const freeNotes: PaperContextNote[] = []
  for (const n of input.notes) {
    if (n.paperId) {
      const arr = notesByPaper.get(n.paperId) ?? []
      arr.push(n)
      notesByPaper.set(n.paperId, arr)
    } else {
      freeNotes.push(n)
    }
  }

  // 用 TextIndex 按关键词快速召回命中的页，再归并到论文维度评分
  const pageHitsByPaper = new Map<string, Map<number, { text: string; score: number }>>()
  if (input.searchPages && terms.length) {
    for (const term of terms.slice(0, 8)) {
      for (const row of input.searchPages(term, 40)) {
        const owners = hashToPaper.get(row.hash)
        if (!owners) continue
        const sc = scoreText(row.text, terms)
        for (const owner of owners) {
          let map = pageHitsByPaper.get(owner.id)
          if (!map) {
            map = new Map()
            pageHitsByPaper.set(owner.id, map)
          }
          const prev = map.get(row.page)
          if (!prev || sc > prev.score) map.set(row.page, { text: row.text, score: sc })
        }
      }
    }
  }

  const scoredPapers = input.papers.map((p) => {
    const metaText = `${p.title}\n${p.tags.join(' ')}\n${p.venue ?? ''}\n${p.abstract ?? ''}`
    let score = scoreText(metaText, terms) * 1.5
    for (const a of annosByPaper.get(p.id) ?? []) score += scoreText(`${a.target.quote.exact} ${a.comment ?? ''}`, terms) * 1.2
    for (const n of notesByPaper.get(p.id) ?? []) score += scoreText(`${n.title}\n${n.body}`, terms) * 1.2
    const pageMap = pageHitsByPaper.get(p.id)
    if (pageMap) {
      const topPages = [...pageMap.values()].sort((a, b) => b.score - a.score).slice(0, 3)
      for (const tp of topPages) score += tp.score
    }
    return { paper: p, score }
  })

  scoredPapers.sort((a, b) => b.score - a.score || (b.paper.lastOpenedAt ?? b.paper.addedAt).localeCompare(a.paper.lastOpenedAt ?? a.paper.addedAt))
  const chosen = scoredPapers.slice(0, maxPapers).filter((x, i) => x.score > 0 || i < 4)

  const blocks: string[] = []
  const sources: { paperId: string; title: string }[] = []
  let used = 0

  const append = (block: string): boolean => {
    if (!block) return true
    if (used + block.length + 2 > budget && blocks.length > 0) return false
    blocks.push(block)
    used += block.length + 2
    return true
  }

  for (const { paper: p } of chosen) {
    sources.push({ paperId: p.id, title: p.title })
    const sub: string[] = []
    const authors = p.authors.slice(0, 3).map((a) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean).join(', ')
    sub.push(`[论文 ID:${p.id}] 《${p.title}》${authors ? ` · ${authors}` : ''}${p.year ? ` (${p.year})` : ''}${p.venue ? ` · ${p.venue}` : ''}`)
    if (p.abstract) sub.push(`摘要：${p.abstract.slice(0, 500)}`)

    const annos = (annosByPaper.get(p.id) ?? [])
      .map((a) => ({ a, s: scoreText(`${a.target.quote.exact} ${a.comment ?? ''}`, terms) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 4)
    for (const { a } of annos) {
      sub.push(`- 批注(第 ${a.page + 1} 页)：「${a.target.quote.exact.slice(0, 160)}」${a.comment ? ` — ${a.comment.slice(0, 100)}` : ''}`)
    }

    const pNotes = (notesByPaper.get(p.id) ?? []).slice(0, 2)
    for (const n of pNotes) {
      sub.push(`- 笔记《${n.title}》：${n.body.replace(/\s+/g, ' ').trim().slice(0, 350)}`)
    }

    let pageEntries = [...(pageHitsByPaper.get(p.id)?.entries() ?? [])]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, 2)
    if (!pageEntries.length && input.pagesForHash && p.files[0]) {
      pageEntries = input.pagesForHash(p.files[0].hash).slice(0, 1).map((x) => [x.page, { text: x.text, score: 0 }])
    }
    for (const [pg, info] of pageEntries) {
      sub.push(`[第 ${pg} 页] ${info.text.slice(0, 1200)}`)
    }
    if (!append(sub.join('\n'))) break
  }

  // 独立笔记（未绑定论文）若命中问题也一并提供
  const matchedFree = freeNotes
    .map((n) => ({ n, s: scoreText(`${n.title}\n${n.body}`, terms) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 3)
  if (matchedFree.length) {
    append(`独立笔记：\n${matchedFree.map(({ n }) => `- 《${n.title}》：${n.body.replace(/\s+/g, ' ').trim().slice(0, 400)}`).join('\n')}`)
  }

  const system = [
    '你是连接用户个人学术文献库的知识助手。用简体中文回答，回答具体、有条理，直接对比和归纳多篇文献中的依据。',
    '只基于下面检索到的文献元数据、原文页、批注和笔记作答；未涉及的文献不要猜测。',
    '引用某篇论文的具体内容时，请在句子末尾使用跨篇定位标记：⟦论文ID#页码|原文短句⟧（例如 ⟦abc-123#4|We evaluate across five benchmarks⟧），注意论文ID必须原样复制上方 [论文 ID:...] 中的 ID，这样用户点击编号即可直接打开对应论文并跳到该页。'
  ].join('\n')

  return { system, context: blocks.join('\n\n'), sources }
}
