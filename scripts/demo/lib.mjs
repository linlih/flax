// Playwright + @flax/server 演示录制工具（供 docs/media/*.gif 与截图使用）
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../..')
const PW_PATH = process.env.PLAYWRIGHT ?? '/Users/linlh/proj/PKM/folio-video/node_modules/playwright/index.mjs'
const { chromium } = await import(PW_PATH)

export const DEMO_TMP = '/tmp/flax-demo'
export const SEED_DIR = `${DEMO_TMP}/seed`
export const RAW_DIR = `${DEMO_TMP}/raw`
export const DEMO_LOCALE = process.env.DEMO_LOCALE === 'zh' ? 'zh' : 'en'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 启动一个指向独立数据目录的本地 @flax/server */
export async function startServer(dataDir, port = 0) {
  const proc = spawn(process.execPath, [join(ROOT, 'apps/server/dist/index.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      FLAX_DATA_DIR: dataDir,
      FLAX_WEB_DIST: join(ROOT, 'apps/web/dist'),
      FLAX_HOST: '127.0.0.1',
      FLAX_PORT: String(port)
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const url = await new Promise((resolveUrl, rejectUrl) => {
    let buf = ''
    const onData = (d) => {
      buf += d.toString('utf8')
      const m = /Flax Server listening on (http:\/\/[^\s]+)/.exec(buf)
      if (m) resolveUrl(m[1])
    }
    proc.stdout.on('data', onData)
    proc.stderr.on('data', (d) => { buf += d.toString('utf8') })
    proc.once('exit', (code) => rejectUrl(new Error(`Server exited (${code}): ${buf}`)))
  })
  return {
    url,
    async close() {
      if (proc.exitCode !== null || proc.signalCode !== null) return
      proc.kill('SIGTERM')
      await Promise.race([
        new Promise((r) => proc.once('exit', r)),
        sleep(1500).then(() => { if (proc.exitCode === null) proc.kill('SIGKILL') })
      ])
    }
  }
}

/** 注入前端 SSE 拦截，使离线环境也能流畅演示翻译和流式 AI 引用问答 */
export async function installAiMock(page, targetPaperId) {
  await page.addInitScript(() => {
    const NativeES = window.EventSource
    const instances = new Set()
    window.__demoEmit = (event, payload) => {
      const data = JSON.stringify({ event, payload })
      for (const es of instances) es.onmessage?.({ data })
    }
    window.EventSource = function MockableES(url, init) {
      const es = new NativeES(url, init)
      instances.add(es)
      const origClose = es.close.bind(es)
      es.close = () => { instances.delete(es); origClose() }
      return es
    }
  })

  await page.route('**/api/rpc', async (route) => {
    const req = route.request()
    const body = JSON.parse(req.postData() || '{}')
    const { method, args = [] } = body
    if (method === 'ai.status') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          value: {
            services: [{ id: 'anthropic', vendor: 'anthropic', name: '', baseUrl: '', hasKey: true }],
            selection: { service: 'anthropic', model: 'claude-sonnet-4-5' },
            effort: 'medium',
            ready: true,
            canEncrypt: true,
            usage: { inputTokens: 1840, outputTokens: 520, costUsd: 0.012, calls: 2 },
            translate: { engine: 'apple', auto: true, apple: 'installed', ready: true, accounts: [] }
          }
        })
      })
    }
    if (method === 'ai.models') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          value: { ok: true, models: [{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', efforts: ['low', 'medium', 'high'] }] }
        })
      })
    }
    if (method === 'ai.translate') {
      const rid = 'tr-' + Date.now()
      const text = String(args[0] ?? '')
      const reply = DEMO_LOCALE === 'zh'
        ? (text.toLowerCase().includes('sparse')
            ? '稀疏注意力（Sparse Attention）通过动态路由机制仅聚焦关键语义块，在保持长上下文推理精度的同时，将自注意力的二次方复杂度降至近线性。'
            : '本文提出一种面向长上下文科学推理的稀疏路由架构，显著降低了长序列推理时的显存开销与延迟。')
        : (text.toLowerCase().includes('sparse')
            ? '稀疏注意力（Sparse Attention）通过动态块路由只聚焦相关语义块，在保持推理精度的同时将二次方计算复杂度降至近线性。'
            : '分层块路由将自注意力的二次方开销降至接近线性，同时保持多跳推理精度。')
      setTimeout(async () => {
        const chunks = [reply.slice(0, 18), reply.slice(18, 42), reply.slice(42)]
        for (const c of chunks) {
          if (!c) continue
          await page.evaluate(([id, t]) => window.__demoEmit('ai:event', { requestId: id, type: 'delta', text: t }), [rid, c])
          await sleep(110)
        }
        await page.evaluate(([id, t]) => window.__demoEmit('ai:event', {
          requestId: id,
          type: 'done',
          text: t,
          usage: { inputTokens: 48, outputTokens: 42, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null }
        }), [rid, reply])
      }, 80)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value: rid }) })
    }
    if (method === 'ai.ask') {
      const rid = 'ask-' + Date.now()
      const answer = DEMO_LOCALE === 'zh'
        ? [
            '这篇论文的核心思路是把全局全连接注意力替换为**分层块路由稀疏注意力**：',
            '',
            '1. **块级重要性筛选**：先对序列按语义块计算紧凑摘要向量，动态选出 top-k 相关块 ⟦1|Hierarchical block routing reduces quadratic self-attention cost to near-linear time while preserving multi-hop reasoning accuracy.⟧。',
            '2. **长文跨段检索不丢精度**：在 128k 科学文献评测中保持与全注意力相当的准确率 ⟦1|Sparse-Route achieves 98.4% recall on long-horizon citation synthesis across 128k-token technical documents.⟧。'
          ].join('\n')
        : [
            'The paper replaces dense full attention with **hierarchical block routing**:',
            '',
            '1. **Block-level routing**: Computes lightweight summaries per semantic block and selects top-k relevant blocks ⟦1|Hierarchical block routing reduces quadratic self-attention cost to near-linear time while preserving multi-hop reasoning accuracy.⟧.',
            '2. **Long-context recall**: Reaches 98.4% citation synthesis recall at 128k tokens while cutting peak KV-cache memory by 6.3x ⟦1|Sparse-Route achieves 98.4% recall on long-horizon citation synthesis across 128k-token technical documents.⟧.'
          ].join('\n')
      setTimeout(async () => {
        for (let i = 0; i < answer.length; i += 14) {
          const piece = answer.slice(i, i + 14)
          await page.evaluate(([id, t]) => window.__demoEmit('ai:event', { requestId: id, type: 'delta', text: t }), [rid, piece])
          await sleep(75)
        }
        await page.evaluate(([id, t]) => window.__demoEmit('ai:event', {
          requestId: id,
          type: 'done',
          text: t,
          usage: { inputTokens: 620, outputTokens: 165, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.004 }
        }), [rid, answer])
      }, 100)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value: rid }) })
    }
    if (method === 'ai.conversation' && args[0] === targetPaperId) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value: [] }) })
    }
    if (method === 'ai.conversations' && args[0] === targetPaperId) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value: { current: null, list: [] } }) })
    }
    return route.continue()
  })
}

export async function openApp({ width = 1200, height = 750, video = null, scale = 1, dark = false, mockAiFor = null } = {}) {
  const workDir = mkdtempSync(join(tmpdir(), 'flax-demo-run-'))
  cpSync(SEED_DIR, workDir, { recursive: true })
  const server = await startServer(workDir)
  const browser = await chromium.launch()
  const ctx = await browser.newContext({
    viewport: { width, height },
    locale: DEMO_LOCALE === 'zh' ? 'zh-CN' : 'en-US',
    deviceScaleFactor: scale,
    colorScheme: dark ? 'dark' : 'light',
    ...(video ? { recordVideo: { dir: video, size: { width, height } } } : {})
  })
  const page = await ctx.newPage()
  if (mockAiFor) await installAiMock(page, mockAiFor)
  const t0 = Date.now()
  page.on('pageerror', (e) => console.log('PAGEERR:', e.message))
  await page.goto(server.url)
  await page.waitForSelector('.tr.td, .side', { timeout: 10_000 })
  await page.waitForTimeout(800)
  let closed = false
  return {
    browser,
    ctx,
    page,
    url: server.url,
    now: () => (Date.now() - t0) / 1000,
    async close() {
      if (closed) return
      closed = true
      await ctx.close().catch(() => {})
      await browser.close().catch(() => {})
      await server.close().catch(() => {})
      rmSync(workDir, { recursive: true, force: true })
    }
  }
}

let at = { x: 600, y: 380 }

export async function pointer(page) {
  await page.evaluate(() => {
    if (document.getElementById('demo-cursor')) return
    const c = document.createElement('div')
    c.id = 'demo-cursor'
    c.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24"><path d="M5 3l14 8-6 1.5L10 19z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>`
    Object.assign(c.style, {
      position: 'fixed', zIndex: 999999, pointerEvents: 'none',
      left: '600px', top: '380px', margin: '-3px 0 0 -5px', transition: 'transform .08s'
    })
    document.body.appendChild(c)
    window.addEventListener('mousemove', (e) => { c.style.left = `${e.clientX}px`; c.style.top = `${e.clientY}px` }, true)
    window.addEventListener('mousedown', () => { c.style.transform = 'scale(.8)' }, true)
    window.addEventListener('mouseup', () => { c.style.transform = '' }, true)
  })
  at = { x: 600, y: 380 }
  await page.mouse.move(at.x, at.y)
}

export async function moveXY(page, x, y, ms = 450) {
  const steps = Math.max(8, Math.round(ms / 16))
  const sx = at.x, sy = at.y
  for (let i = 1; i <= steps; i++) {
    const k = i / steps
    const e = k < 0.5 ? 2 * k * k : 1 - ((-2 * k + 2) ** 2) / 2
    await page.mouse.move(sx + (x - sx) * e, sy + (y - sy) * e)
    await page.waitForTimeout(16)
  }
  at = { x, y }
}

export async function moveTo(page, target, { dx = 0, dy = 0, ms = 450 } = {}) {
  const loc = typeof target === 'string' ? page.locator(target).first() : target
  const b = await loc.boundingBox()
  if (!b) throw new Error(`Element not visible for moveTo: ${target}`)
  await moveXY(page, b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, ms)
  return at
}

export async function click(page, target, opts = {}) {
  const to = await moveTo(page, target, opts)
  await page.waitForTimeout(120)
  await page.mouse.down()
  await page.waitForTimeout(70)
  await page.mouse.up()
  await page.waitForTimeout(opts.after ?? 350)
  return to
}

export async function dblclick(page, target, opts = {}) {
  const to = await moveTo(page, target, opts)
  await page.waitForTimeout(120)
  await page.mouse.dblclick(to.x, to.y)
  await page.waitForTimeout(opts.after ?? 600)
  return to
}

export async function dragXY(page, from, to, ms = 650) {
  await moveXY(page, from.x, from.y, 400)
  await page.waitForTimeout(120)
  await page.mouse.down()
  await page.waitForTimeout(80)
  await moveXY(page, to.x, to.y, ms)
  await page.waitForTimeout(80)
  await page.mouse.up()
  await page.waitForTimeout(350)
}

export async function typeSlow(page, text, delay = 40) {
  for (const ch of text) {
    await page.keyboard.insertText(ch)
    await page.waitForTimeout(delay * (0.65 + Math.random() * 0.7))
  }
}

/** 获取 PDF 文字层里某段文字的屏幕起止坐标（容忍 PDF.js 跨 span 拆字与无空格拼接） */
export async function findTextBounds(page, snippet) {
  return page.evaluate((q) => {
    const clean = (s) => s.toLowerCase().replace(/\s+/g, '')
    const want = clean(q)
    const layers = Array.from(document.querySelectorAll('.textLayer'))
    for (const layer of layers) {
      const nodes = []
      let compact = ''
      const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const raw = n.data
        for (let i = 0; i < raw.length; i++) {
          if (/\s/.test(raw[i])) continue
          nodes.push({ node: n, offset: i })
          compact += raw[i].toLowerCase()
        }
      }
      const at = compact.indexOf(want)
      if (at === -1) continue
      const start = nodes[at]
      const end = nodes[at + want.length - 1]
      if (!start || !end) continue
      const r = document.createRange()
      r.setStart(start.node, start.offset)
      r.setEnd(end.node, end.offset + 1)
      const rects = Array.from(r.getClientRects()).filter((x) => x.width > 1 && x.height > 1)
      if (!rects.length) continue
      const first = rects[0], last = rects[rects.length - 1]
      return {
        left: first.left,
        top: first.top,
        cy: first.top + first.height / 2,
        endX: last.right,
        endY: last.top + last.height / 2
      }
    }
    return null
  }, snippet)
}

export async function record(name, size, setup, scene, opts = {}) {
  const dir = `${RAW_DIR}/${name}`
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(RAW_DIR, { recursive: true })
  const s = await openApp({ ...size, video: dir, ...opts })
  try {
    await setup(s.page, s)
    await pointer(s.page)
    await s.page.waitForTimeout(450)
    const from = s.now()
    await scene(s.page, s)
    const to = s.now()
    await s.close()
    const file = `${dir}/` + readdirSync(dir)[0]
    console.log(name, 'scene', from.toFixed(2), '->', to.toFixed(2), file)
    writeFileSync(`${RAW_DIR}/${name}.json`, JSON.stringify({ file, from, to }))
  } finally {
    await s.close().catch(() => {})
  }
}
