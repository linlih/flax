// 生成逼真的学术论文 PDF（含双栏排版、SVG 图表、数学公式、内部引用链接 [1]），
// 并通过真实 @flax/server 接口写入演示文献库快照到 /tmp/flax-demo/seed。
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { DEMO_LOCALE, DEMO_TMP, SEED_DIR, findTextBounds, sleep, startServer } from './lib.mjs'

const PW_PATH = process.env.PLAYWRIGHT ?? '/Users/linlh/proj/PKM/folio-video/node_modules/playwright/index.mjs'
const { chromium } = await import(PW_PATH)

const PAPERS = [
  {
    fileName: 'sparse-route-2025.pdf',
    title: 'Sparse-Route: Hierarchical Block Attention for Long-Context Scientific Reasoning',
    authors: [{ given: 'Clara', family: 'Lin' }, { given: 'David', family: 'Chen' }, { given: 'Marco', family: 'Rossi' }],
    year: 2025,
    venue: 'NeurIPS',
    readingStatus: 'reading',
    tags: ['Attention', 'LLM'],
    folders: ['Foundation Models'],
    abstract:
      'Scaling Transformer inference to 128k-token scientific manuscripts remains bottlenecked by quadratic key-value cache overhead. We introduce Sparse-Route, a hierarchical block routing mechanism that selects top-k semantic blocks prior to fine-grained token attention.',
    bodyLeft: [
      'Modern scientific workflows require synthesizing claims across multi-page PDFs, experimental tables, and extensive bibliographies. Standard dense attention scales quadratically with sequence length, motivating sparse routing architectures [1].',
      'Hierarchical block routing reduces quadratic self-attention cost to near-linear time while preserving multi-hop reasoning accuracy. Rather than dropping distant tokens uniformly, Sparse-Route computes lightweight block summaries at each layer.',
      'As shown in Figure 1, dynamic block selection allocates computation toward equation derivations and citation contexts while skipping boilerplate formatting.'
    ],
    bodyRight: [
      'Sparse-Route achieves 98.4% recall on long-horizon citation synthesis across 128k-token technical documents while reducing peak KV-cache memory by 6.3x compared to dense FlashAttention baselines [2].',
      'Unlike fixed sliding-window approximations, learned routing preserves cross-section dependencies between introductory hypotheses and appendix proofs.',
      'Finally, we evaluate robustness under noisy OCR layouts and demonstrate graceful degradation when figure captions span column boundaries.'
    ],
    references: [
      '[1] Vaswani et al., "Attention Is All You Need," Advances in Neural Information Processing Systems (NeurIPS), pp. 5998–6008, 2017.',
      '[2] Dao et al., "FlashAttention-2: Faster Attention with Better Parallelism and Work Partitioning," ICLR, 2024.'
    ]
  },
  {
    fileName: 'verifiable-alignment-2025.pdf',
    title: 'Process-Level Preference Alignment for Verifiable Multi-Step Synthesis',
    authors: [{ given: 'Elena', family: 'Zhang' }, { given: 'Yuki', family: 'Tanaka' }],
    year: 2025,
    venue: 'ICLR',
    readingStatus: 'to_read',
    tags: ['Alignment', 'LLM'],
    folders: ['Alignment & RL'],
    abstract: 'Outcome-only reward modeling fails to localize intermediate reasoning flaws in literature review tasks. We formulate step-level preference optimization with citation grounding.',
    bodyLeft: ['Chain-of-thought verification improves faithfulness when intermediate claims are anchored to verbatim source sentences [1].'],
    bodyRight: ['Experiments on scientific QA benchmarks show a 14.2% reduction in unsupported citations [2].'],
    references: [
      '[1] Rafailov et al., "Direct Preference Optimization," NeurIPS, 2023.',
      '[2] Lightman et al., "Let’s Verify Step by Step," ICLR, 2024.'
    ]
  },
  {
    fileName: 'mixture-experts-speculative-2024.pdf',
    title: 'Cache-Aware Speculative Decoding for Mixture-of-Experts Language Models',
    authors: [{ given: 'Noah', family: 'Patel' }, { given: 'Sora', family: 'Kim' }],
    year: 2024,
    venue: 'ICML',
    readingStatus: 'done',
    tags: ['MoE', 'Systems'],
    folders: ['Systems', 'Foundation Models'],
    abstract: 'Sparse Mixture-of-Experts layers suffer from irregular memory traffic during autoregressive generation. We co-design draft verification with expert routing locality.',
    bodyLeft: ['Expert prefetching overlaps router score estimation with weight streaming across PCIe interconnects [1].'],
    bodyRight: ['On 8xH100 nodes, throughput increases by 2.4x without altering output token distributions [2].'],
    references: [
      '[1] Fedus et al., "Switch Transformers: Scaling to Trillion Parameter Models," JMLR, 2022.',
      '[2] Leviathan et al., "Fast Inference from Transformers via Speculative Decoding," ICML, 2023.'
    ]
  },
  {
    fileName: 'agentic-code-search-2025.pdf',
    title: 'Tool-Augmented Graph Retrieval for Repository-Scale Code Reasoning',
    authors: [{ given: 'Lucas', family: 'Wang' }, { given: 'Hannah', family: 'Müller' }],
    year: 2025,
    venue: 'ACL',
    readingStatus: 'reading',
    tags: ['Agents', 'RAG'],
    folders: ['Foundation Models'],
    abstract: 'Flat chunk retrieval misses call-graph dependencies in large codebases. We unify AST symbol edges with semantic dense retrieval.',
    bodyLeft: ['Interleaving structural symbol expansion with semantic queries resolves cross-module bugs twice as reliably [1].'],
    bodyRight: ['Our benchmark spans 400 multi-file patches across TypeScript, Rust, and Python repositories [2].'],
    references: [
      '[1] Lewis et al., "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks," NeurIPS, 2020.',
      '[2] Jimenez et al., "SWE-bench: Can Language Models Resolve Real-World GitHub Issues?," ICLR, 2024.'
    ]
  },
  {
    fileName: 'local-crdt-sync-2024.pdf',
    title: 'Hybrid Logical Clocks and Three-Way Markdown Merging in Local-First Tools',
    authors: [{ given: 'Mei', family: 'Zhou' }, { given: 'Arthur', family: 'Dupont' }],
    year: 2024,
    venue: 'UIST',
    readingStatus: 'done',
    tags: ['Systems'],
    folders: ['Systems'],
    abstract: 'Local-first knowledge tools must keep human-editable Markdown notes interoperable with external editors while preserving conflict-free multi-device sync.',
    bodyLeft: ['Combining append-only encrypted device logs with line-level three-way merging keeps plain .md files clean [1].'],
    bodyRight: ['Zero-knowledge encryption ensures WebDAV storage providers only observe opaque ciphertext blobs [2].'],
    references: [
      '[1] Kleppmann et al., "Local-First Software: You Own Your Data, in spite of the Cloud," Onward!, 2019.',
      '[2] Kulkarni et al., "Logical Physical Clocks," OPODIS, 2014.'
    ]
  },
  {
    fileName: 'multimodal-doc-layout-2025.pdf',
    title: 'Layout-Preserving Bilingual Reading Overlays for Dual-Column Technical PDFs',
    authors: [{ given: 'Wei', family: 'Xu' }, { given: 'Grace', family: 'Okafor' }],
    year: 2025,
    venue: 'CHI',
    readingStatus: 'inbox',
    tags: ['Attention', 'RAG'],
    folders: ['Alignment & RL'],
    abstract: 'Side-by-side bilingual reading often breaks mental flow across two-column scientific layouts. We evaluate inline terminology-aligned cards and cross-anchored HTML views.',
    bodyLeft: ['Shared domain glossaries eliminate inconsistent translation of recurring technical terms across sections [1].'],
    bodyRight: ['Eye-tracking studies indicate 31% faster comprehension when citation previews open inline without page jumps [2].'],
    references: [
      '[1] Head et al., "Augmenting Scientific Papers with Just-in-Time, Position-Sensitive Definitions," CHI, 2021.',
      '[2] Lo et al., "The Semantic Reader Project," Communications of the ACM, 2024.'
    ]
  }
]

function renderPaperHtml(p) {
  const linkify = (s) =>
    s
      .replace(/\[1\]/g, '<a href="#ref1">[1]</a>')
      .replace(/\[2\]/g, '<a href="#ref2">[2]</a>')
      .replace(/Figure 1/g, '<a href="#fig1">Figure 1</a>')
  const authorLine = p.authors.map((a) => `${a.given} ${a.family}`).join(', ')
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  @page { size: letter; margin: 0.65in 0.68in; }
  body { font-family: Georgia, "Times New Roman", serif; color: #16181d; line-height: 1.42; font-size: 10pt; margin: 0; }
  .venue { text-align: center; font-size: 8.5pt; letter-spacing: 0.08em; text-transform: uppercase; color: #5b6270; margin-bottom: 6px; }
  h1 { text-align: center; font-size: 16pt; line-height: 1.24; font-weight: 700; margin: 0 0 8px; }
  .authors { text-align: center; font-size: 10pt; color: #303642; margin-bottom: 14px; }
  .abstract { border-top: 1px solid #d5d9e0; border-bottom: 1px solid #d5d9e0; padding: 9px 14px; margin: 0 0 14px; background: #fafbfd; }
  .abstract b { font-size: 9.5pt; text-transform: uppercase; letter-spacing: 0.04em; }
  .cols { column-count: 2; column-gap: 20px; text-align: justify; }
  h2 { font-size: 11pt; margin: 10px 0 5px; break-after: avoid; color: #111318; }
  p { margin: 0 0 8px; }
  a { color: #1d5bd6; text-decoration: none; }
  .eq { text-align: center; font-style: italic; margin: 8px 0; padding: 5px 0; background: #f6f8fb; border-radius: 4px; break-inside: avoid; }
  .fig { border: 1px solid #e2e6ee; border-radius: 6px; padding: 8px; margin: 10px 0; background: #fff; break-inside: avoid; }
  .fig-cap { font-size: 8.5pt; color: #475060; margin-top: 5px; text-align: left; }
  .page-break { break-before: page; }
  .refs { font-size: 9pt; line-height: 1.45; }
  .ref-item { margin-bottom: 6px; }
</style>
</head>
<body>
  <div class="venue">${p.venue} ${p.year} · Conference Paper</div>
  <h1>${p.title}</h1>
  <div class="authors">${authorLine}</div>
  <div class="abstract"><b>Abstract —</b> ${p.abstract}</div>
  <div class="cols">
    <h2>1. Introduction</h2>
    ${p.bodyLeft.map((t) => `<p>${linkify(t)}</p>`).join('')}
    <div class="eq">Attn(Q, K, V) = softmax((Q K<sub>S(i)</sub><sup>T</sup>) / √d<sub>k</sub>) V<sub>S(i)</sub> &nbsp;&nbsp; (1)</div>
    <h2>2. Method &amp; Evaluation</h2>
    ${p.bodyRight.map((t) => `<p>${linkify(t)}</p>`).join('')}
    <div id="fig1" class="fig">
      <svg viewBox="0 0 280 112" width="100%" height="auto" xmlns="http://www.w3.org/2000/svg">
        <rect x="0" y="0" width="280" height="112" fill="#fbfcfe"/>
        <line x1="34" y1="90" x2="262" y2="90" stroke="#9aa3b2" stroke-width="1"/>
        <line x1="34" y1="16" x2="34" y2="90" stroke="#9aa3b2" stroke-width="1"/>
        <text x="42" y="24" font-size="8.5" fill="#475060" font-family="sans-serif">Recall (%) vs. Context Length</text>
        <polyline fill="none" stroke="#2563eb" stroke-width="2.2" points="42,74 92,52 146,35 202,26 254,23"/>
        <polyline fill="none" stroke="#94a3b8" stroke-width="1.6" stroke-dasharray="4 3" points="42,76 92,68 146,61 202,55 254,51"/>
        <circle cx="42" cy="74" r="2.6" fill="#2563eb"/><circle cx="92" cy="52" r="2.6" fill="#2563eb"/>
        <circle cx="146" cy="35" r="2.6" fill="#2563eb"/><circle cx="202" cy="26" r="2.6" fill="#2563eb"/>
        <circle cx="254" cy="23" r="2.6" fill="#2563eb"/>
        <text x="180" y="42" font-size="8" fill="#2563eb" font-family="sans-serif">Sparse-Route (98.4%)</text>
        <text x="182" y="66" font-size="8" fill="#64748b" font-family="sans-serif">Window Baseline</text>
      </svg>
      <div class="fig-cap"><b>Figure 1:</b> Retrieval recall at 128k tokens compared against fixed sliding-window attention.</div>
    </div>
  </div>

  <div class="page-break"></div>
  <h2>3. Ablation &amp; Discussion</h2>
  <div class="cols">
    <p>Across three scientific benchmarks, top-k block routing preserves gradient signal on long citation chains while cutting memory traffic by an order of magnitude.</p>
    <p>When deployed in local-first academic readers, sub-second indexing enables instant full-text search and position-accurate citation backlinks.</p>
  </div>
  <h2>References</h2>
  <div class="refs">
    <div id="ref1" class="ref-item">${p.references[0]}</div>
    <div id="ref2" class="ref-item">${p.references[1]}</div>
  </div>
</body>
</html>`
}

async function rpc(baseUrl, method, ...args) {
  const res = await fetch(`${baseUrl}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, args })
  })
  const j = await res.json()
  if (!res.ok || !j.ok) throw new Error(`RPC ${method} failed: ${j.error ?? res.status}`)
  return j.value
}

rmSync(DEMO_TMP, { recursive: true, force: true })
mkdirSync(SEED_DIR, { recursive: true })
const pdfDir = `${DEMO_TMP}/pdfs`
mkdirSync(pdfDir, { recursive: true })

const browser = await chromium.launch()
const pdfCtx = await browser.newContext()
const pdfPage = await pdfCtx.newPage()
for (const p of PAPERS) {
  await pdfPage.setContent(renderPaperHtml(p), { waitUntil: 'load' })
  await pdfPage.pdf({ path: `${pdfDir}/${p.fileName}`, format: 'Letter', printBackground: true })
}
await pdfCtx.close()
await browser.close()

const server = await startServer(SEED_DIR)
try {
  // 建文件夹
  const folderIds = {}
  for (const name of ['Foundation Models', 'Alignment & RL', 'Systems']) {
    const f = await rpc(server.url, 'library.createFolder', name)
    folderIds[name] = f.id
  }

  // 标签颜色
  await rpc(server.url, 'library.setTagColor', 'Attention', 'blue')
  await rpc(server.url, 'library.setTagColor', 'LLM', 'purple')
  await rpc(server.url, 'library.setTagColor', 'Alignment', 'green')
  await rpc(server.url, 'library.setTagColor', 'MoE', 'yellow')
  await rpc(server.url, 'library.setTagColor', 'Agents', 'orange')
  await rpc(server.url, 'library.setTagColor', 'Systems', 'blue')

  // 术语表
  await rpc(server.url, 'library.addTerm', {
    term: 'Sparse Attention',
    translation: '稀疏注意力',
    note: DEMO_LOCALE === 'zh' ? '核心注意力机制' : 'Core routing mechanism'
  })
  await rpc(server.url, 'library.addTerm', { term: 'Mixture-of-Experts', translation: '混合专家模型' })

  // 上传 PDF 并导入，然后写入整齐的论文元数据与全文检索索引
  const { readFileSync } = await import('node:fs')
  const paperIds = {}
  for (const p of PAPERS) {
    const bytes = readFileSync(`${pdfDir}/${p.fileName}`)
    const up = await fetch(`${server.url}/api/upload?name=${encodeURIComponent(p.fileName)}`, {
      method: 'POST',
      body: bytes
    }).then((r) => r.json())
    await rpc(server.url, 'library.importPaths', [up.token])
    await sleep(150)
    const snap = await rpc(server.url, 'library.snapshot')
    const found = snap.papers.find((x) => x.files[0]?.originalName === p.fileName)
    if (!found) throw new Error(`Paper not imported: ${p.fileName}`)
    paperIds[p.fileName] = found.id
    await rpc(server.url, 'library.update', found.id, {
      title: p.title,
      authors: p.authors,
      year: p.year,
      venue: p.venue,
      abstract: p.abstract,
      readingStatus: p.readingStatus,
      tags: p.tags,
      folderIds: p.folders.map((fn) => folderIds[fn]),
      needsMatch: false
    })
    const hash = found.files[0].hash
    const page1Text = [p.title, p.abstract, ...p.bodyLeft, ...p.bodyRight].join('\n')
    const page2Text = p.references.join('\n')
    await rpc(server.url, 'search.put', hash, [page1Text, page2Text])
  }

  // 打开主论文，用真实 PDF.js 选区加一条下划线（供 read.gif 展示"下划线原地转高亮"），并建一条论文笔记
  const mainId = paperIds['sparse-route-2025.pdf']
  const b2 = await chromium.launch()
  const p2 = await (await b2.newContext({ viewport: { width: 1200, height: 750 }, locale: DEMO_LOCALE === 'zh' ? 'zh-CN' : 'en-US' })).newPage()
  await p2.goto(server.url)
  await p2.waitForSelector('.tr.td')
  await p2.locator('.tr.td', { hasText: 'Sparse-Route' }).dblclick()
  await p2.waitForSelector('.textLayer span')
  await sleep(700)
  const bnd = await findTextBounds(p2, 'Sparse-Route achieves 98.4% recall on long-horizon citation synthesis')
  if (bnd) {
    // 点工具栏下划线工具 (U) 并拖动选中这一句
    await p2.locator(`.reader-toolbar [aria-label="${DEMO_LOCALE === 'zh' ? '下划线' : 'Underline'}"]`).click()
    await sleep(150)
    await p2.mouse.move(bnd.left - 2, bnd.cy)
    await p2.mouse.down()
    await p2.mouse.move(bnd.endX + 2, bnd.endY, { steps: 12 })
    await p2.mouse.up()
    await sleep(500)
  }
  await b2.close()

  // 创建初始笔记
  if (DEMO_LOCALE === 'zh') {
    await rpc(server.url, 'notes.create', {
      paperId: mainId,
      title: 'Sparse-Route 精读笔记',
      body: `# Sparse-Route 精读笔记\n\n关注点：如何在长上下文下替代全局二次方注意力。\n\n- 核心收益：显存降至 1/6.3，召回率保持 **98.4%**\n`
    })
    await rpc(server.url, 'notes.create', {
      title: '长上下文注意力综述清单',
      body: `# 长上下文注意力综述清单\n\n- [[Sparse-Route 精读笔记]]：分层块路由机制\n- 对比 FlashAttention-2 与 Sliding Window\n`
    })
  } else {
    await rpc(server.url, 'notes.create', {
      paperId: mainId,
      title: 'Sparse-Route Reading Notes',
      body: `# Sparse-Route Reading Notes\n\nFocus: replacing quadratic dense attention across 128k-token manuscripts.\n\n- Key win: **6.3x** lower KV-cache memory at **98.4%** recall\n`
    })
    await rpc(server.url, 'notes.create', {
      title: 'Long-Context Attention Survey',
      body: `# Long-Context Attention Survey\n\n- [[Sparse-Route Reading Notes]]: hierarchical block routing\n- Compare against FlashAttention-2 and sliding-window baselines\n`
    })
  }

  writeFileSync(`${DEMO_TMP}/meta.json`, JSON.stringify({ mainId, paperIds, folderIds }, null, 2))
  console.log('Seed ready:', SEED_DIR, 'mainId=', mainId)
} finally {
  await server.close()
}
