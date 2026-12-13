import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { Library } from '../library'
import { TextIndex } from '../search'
import { buildLibraryContext, buildPaperContext, extractQueryTerms } from './rag'

it('extracts English technical terms and CJK segments without stopword noise', () => {
  const terms = extractQueryTerms('What is FlashAttention in transformer 注意力机制 optimization?')
  expect(terms).toContain('FlashAttention')
  expect(terms).toContain('transformer')
  expect(terms).toContain('注意力机制')
  expect(terms).not.toContain('What')
})

it('builds grounded single-paper context from pages, annotations, and notes', () => {
  const db = new DatabaseSync(':memory:')
  const lib = new Library(db)
  const hash = '11'.repeat(32)
  const paper = lib.addPaper(
    { title: 'Sparse Mixture Transformers', authors: [{ given: 'Ada', family: 'Lovelace' }], year: 2025, venue: 'ICML', identifiers: {}, source: 'user' },
    { file: { hash, size: 100, mime: 'application/pdf', role: 'main', addedAt: '2026-12-01T00:00:00Z' } }
  )
  lib.addAnnotation({
    paperId: paper.id,
    fileHash: hash,
    type: 'highlight',
    origin: 'select',
    color: 'yellow',
    page: 3,
    target: { rects: [[10, 10, 50, 20]], quote: { exact: 'Routing uses top-2 gating with load balance loss.', prefix: '', suffix: '' } },
    comment: '关键设计'
  })

  const searchDb = new DatabaseSync(':memory:')
  const idx = new TextIndex(searchDb)
  idx.put(hash, [
    'Introduction to dense models and scaling laws.',
    'Related work on conditional computation.',
    'Background on token dropping.',
    'Section 3 Method: Top-2 gating selects two experts per token with an auxiliary load balance loss.',
    'Experiments on WMT and MMLU.'
  ])

  const r = buildPaperContext({
    paper,
    pages: idx.pagesFor(hash),
    annotations: lib.listAnnotations(paper.id),
    notes: [{ title: '阅读笔记', paperId: paper.id, body: '这里的 load balance loss 很关键' }],
    question: '这篇论文的 gating 和 load balance loss 是怎么设计的？'
  })

  expect(r.usedPages).toContain(4)
  expect(r.context).toContain('[第 4 页]')
  expect(r.context).toContain('Routing uses top-2 gating')
  expect(r.context).toContain('阅读笔记')
  expect(r.system).toContain('⟦页码|原文里一段简短原话⟧')
})

it('builds cross-library RAG context ranked across papers, annotations, notes, and pages', () => {
  const db = new DatabaseSync(':memory:')
  const lib = new Library(db)
  const h1 = 'aa'.repeat(32)
  const h2 = 'bb'.repeat(32)
  const p1 = lib.addPaper(
    { title: 'Unrelated Vision Backbone', authors: [{ family: 'Kim' }], identifiers: {}, source: 'user' },
    { file: { hash: h1, size: 10, mime: 'application/pdf', role: 'main', addedAt: '2026-12-01T00:00:00Z' } }
  )
  const p2 = lib.addPaper(
    { title: 'KV Cache Eviction via Heavy Hitters', authors: [{ family: 'Chen' }], year: 2024, identifiers: {}, source: 'user' },
    { file: { hash: h2, size: 10, mime: 'application/pdf', role: 'main', addedAt: '2026-12-02T00:00:00Z' } }
  )

  const searchDb = new DatabaseSync(':memory:')
  const idx = new TextIndex(searchDb)
  idx.put(h1, ['Convolutional filters for image classification.'])
  idx.put(h2, ['Abstract about memory.', 'We keep heavy hitter tokens in KV cache eviction to preserve 99% accuracy.'])

  const r = buildLibraryContext({
    papers: [p1, p2],
    annotations: [],
    notes: [{ title: '推理优化总结', body: 'Heavy Hitter KV cache eviction 能显著降低显存' }],
    searchPages: (term, limit) => idx.search(term, limit),
    pagesForHash: (h) => idx.pagesFor(h),
    question: '库里哪篇讲了 KV cache eviction 和 heavy hitter？'
  })

  expect(r.sources[0]!.paperId).toBe(p2.id)
  expect(r.context).toContain(`[论文 ID:${p2.id}]`)
  expect(r.context).toContain('heavy hitter tokens in KV cache eviction')
  expect(r.context).toContain('推理优化总结')
  expect(r.system).toContain('⟦论文ID#页码|原文短句⟧')
})
