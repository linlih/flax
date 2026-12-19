// 录制 README 演示动图：node scenes.mjs <read|notes|ai|search>
import { readFileSync } from 'node:fs'
import { DEMO_LOCALE, DEMO_TMP, click, dblclick, dragXY, findTextBounds, moveTo, moveXY, record, typeSlow } from './lib.mjs'

const SIZE = { width: 1280, height: 760 }
const which = process.argv[2]
const D = 36
const ZH = DEMO_LOCALE === 'zh'
const t = (zh, en) => (ZH ? zh : en)
const meta = JSON.parse(readFileSync(`${DEMO_TMP}/meta.json`, 'utf8'))

async function openMainPaper(page, { notes = false, ai = false } = {}) {
  await dblclick(page, page.locator('.tr.td', { hasText: 'Sparse-Route' }), { after: 800 })
  await page.waitForSelector('.textLayer span', { timeout: 10_000 })
  await page.waitForTimeout(700)
  const notesBtn = page.locator(`header.reader-bar [aria-label="${t('笔记', 'Notes')}"]`)
  const hasNotesPanel = await page.locator('.reader-panel.notes').isVisible()
  if (notes && !hasNotesPanel) await notesBtn.click()
  if (!notes && hasNotesPanel) await notesBtn.click()
  const hasAiPanel = await page.locator('.ai-panel').isVisible()
  if (ai && !hasAiPanel) await page.locator('header.reader-bar [aria-label="AI"]').click()
  if (!ai && hasAiPanel) await page.locator('header.reader-bar [aria-label="AI"]').click()
  await page.waitForTimeout(450)
}

const scenes = {
  // 1. 精读与批注：悬停引用预览 -> 划词高亮 -> 划词下划线 -> 原地将下划线转为高亮并改色写批注
  async read() {
    await record('read', SIZE, async (page) => {
      await openMainPaper(page, { notes: false, ai: false })
    }, async (page) => {
      // 悬停论文里的引用链接 [1]，触发内联预览卡片
      const citeLink = page.locator('.annotationLayer a').first()
      if (await citeLink.count()) {
        await moveTo(page, citeLink, { ms: 550 })
        await page.waitForTimeout(1300)
      }

      // 1) 切到底部工具栏的高亮工具，拖动选中一句英文
      await click(page, `.reader-toolbar [aria-label="${t('高亮', 'Highlight')}"]`, { after: 200 })
      const b1 = await findTextBounds(page, 'Hierarchical block routing reduces quadratic self-attention cost to near-linear time')
      if (!b1) throw new Error('b1 not found')
      await dragXY(page, { x: b1.left - 2, y: b1.cy }, { x: b1.endX + 2, y: b1.endY }, 600)
      await page.waitForTimeout(450)

      // 2) 切到下划线工具，给右栏一句加上下划线
      await click(page, `.reader-toolbar [aria-label="${t('下划线', 'Underline')}"]`, { after: 200 })
      const b2 = await findTextBounds(page, 'Unlike fixed sliding-window approximations, learned routing preserves cross-section dependencies')
      if (!b2) throw new Error('b2 not found')
      await dragXY(page, { x: b2.left - 2, y: b2.cy }, { x: b2.endX + 2, y: b2.endY }, 600)
      await page.waitForSelector('.hl.hl-underline', { timeout: 5000 })
      await page.waitForTimeout(450)

      // 3) 回到选择工具，点击刚画的下划线，原地转成蓝色高亮并加评论
      await click(page, `.reader-toolbar [aria-label="${t('选择文字', 'Select text')}"]`, { after: 200 })
      const ulBox = await page.locator('.hl.hl-underline').first().boundingBox()
      if (!ulBox) throw new Error('underline rect not visible')
      await moveXY(page, ulBox.x + ulBox.width * 0.45, ulBox.y + ulBox.height / 2, 420)
      await page.mouse.down()
      await page.waitForTimeout(60)
      await page.mouse.up()
      await page.waitForSelector('.anno-card', { timeout: 5000 })
      await page.waitForTimeout(450)
      await click(page, `.anno-card [aria-label="${t('高亮', 'Highlight')}"]`, { after: 500 })
      await click(page, '.anno-card .swatch-s.sw-blue', { after: 500 })
      await click(page, '.anno-card textarea', { after: 180 })
      await typeSlow(page, t('保留跨章节依赖，长文精度稳定', 'Preserves cross-section dependencies at 128k'), D)
      await page.waitForTimeout(300)
      await page.keyboard.press('Meta+Enter')
      await page.waitForTimeout(800)
      const mark = page.locator('.hl-mark').first()
      if (await mark.count()) {
        await moveTo(page, mark, { ms: 480 })
        await page.waitForTimeout(1400)
      }
    })
  },

  // 2. 边读边写 Markdown 笔记：划词摘录进笔记 -> 输入感想与双链 -> 点摘录回跳原文
  async notes() {
    await record('notes', SIZE, async (page) => {
      await openMainPaper(page, { notes: true, ai: false })
      await page.waitForSelector('.cm-editor', { timeout: 8000 })
    }, async (page) => {
      const b = await findTextBounds(page, 'Modern scientific workflows require synthesizing claims across multi-page PDFs')
      if (!b) throw new Error('notes text not found')
      await dragXY(page, { x: b.left - 2, y: b.cy }, { x: b.endX + 2, y: b.endY }, 650)
      await page.mouse.click(b.endX - 20, b.endY, { button: 'right' })
      await page.waitForSelector('.ctx-menu', { timeout: 4000 })
      await page.waitForTimeout(400)
      await click(page, `.ctx-menu [role="menuitem"]:has-text("${t('摘到笔记', 'Excerpt to Note')}")`, { after: 800 })
      await click(page, '.reader-panel.notes .cm-content', { dy: 60, after: 250 })
      await page.keyboard.press('Meta+ArrowDown')
      await page.keyboard.press('Enter')
      await typeSlow(page, t('后续可结合 [[长上下文注意力综述清单]] 做实验对比。', 'Compare with [[Long-Context Attention Survey]] next.'), D)
      await page.waitForTimeout(700)
      const ex = page.locator('.cm-lp-excerpt').first()
      if (await ex.count()) {
        await click(page, ex, { after: 1400 })
      }
    })
  },

  // 3. 翻译与 AI 引用问答：划词翻译 -> 打开 AI 提问 -> 点击回答里的引用角标跳回原文
  async ai() {
    await record('ai', SIZE, async (page) => {
      await openMainPaper(page, { notes: false, ai: false })
    }, async (page) => {
      const b = await findTextBounds(page, 'Hierarchical block routing reduces quadratic self-attention cost to near-linear time')
      if (b) {
        await dragXY(page, { x: b.left - 2, y: b.cy }, { x: b.endX + 2, y: b.endY }, 650)
        await page.mouse.click(b.endX - 30, b.endY, { button: 'right' })
        await page.waitForSelector('.ctx-menu', { timeout: 4000 })
        await page.waitForTimeout(300)
        await click(page, `.ctx-menu [role="menuitem"]:has-text("${t('翻译', 'Translate')}")`, { after: 1600 })
      }
      // 打开右侧 AI 面板提问
      await click(page, 'header.reader-bar [aria-label="AI"]', { after: 500 })
      await page.waitForSelector('.ai-box textarea', { timeout: 5000 })
      await click(page, '.ai-box textarea', { after: 200 })
      await typeSlow(page, t('这篇论文的核心机制和长上下文表现如何？', 'What is the core mechanism and long-context performance?'), D)
      await page.waitForTimeout(250)
      await click(page, '.ai-send', { after: 2400 })
      await page.waitForSelector('.ai-cite', { timeout: 8000 })
      await page.waitForTimeout(700)
      await click(page, '.ai-cite', { after: 1400 })
    }, { mockAiFor: meta.mainId })
  },

  // 4. 文献库管理与全文检索：文件夹切换 -> ⌘K 全文搜索 -> 论文详情与进入精读
  async search() {
    await record('search', SIZE, async () => {}, async (page) => {
      await page.waitForTimeout(500)
      await click(page, '.app-sidebar .side:has-text("Foundation Models")', { after: 750 })
      await click(page, `.app-sidebar .side:has-text("${t('全部论文', 'All Papers')}")`, { after: 600 })
      await click(page, '.app-sidebar .search', { after: 350 })
      await typeSlow(page, '98.4%', D + 25)
      await page.waitForTimeout(1300)
      await click(page, '.tr.td:has-text("Sparse-Route")', { after: 900 })
      await page.locator('.filter input').fill('')
      await page.waitForTimeout(450)
      await dblclick(page, '.tr.td:has-text("Sparse-Route")', { after: 1300 })
    })
  }
}

if (!scenes[which]) throw new Error(`Unknown scene: ${which}`)
await scenes[which]()
