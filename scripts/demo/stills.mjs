// 截取高分屏深色模式静态截图：node stills.mjs → docs/media/library-dark.png & reader-dark.png
import { mkdirSync } from 'node:fs'
import { DEMO_LOCALE, findTextBounds, openApp, sleep } from './lib.mjs'

const ZH = DEMO_LOCALE === 'zh'
const outDir = ZH ? 'docs/media/zh' : 'docs/media'
mkdirSync(outDir, { recursive: true })

// 1. 深色文献库
{
  const s = await openApp({ width: 1280, height: 800, scale: 2, dark: true })
  try {
    await s.page.locator('.tr.td', { hasText: 'Sparse-Route' }).click()
    await sleep(600)
    await s.page.screenshot({ path: `${outDir}/library-dark.png` })
  } finally {
    await s.close()
  }
}

// 2. 深色阅读器（反色纸张 + 荧光高亮 + 笔记分栏）
{
  const s = await openApp({ width: 1280, height: 800, scale: 2, dark: true })
  try {
    await s.page.locator('.tr.td', { hasText: 'Sparse-Route' }).dblclick()
    await s.page.waitForSelector('.textLayer span', { timeout: 10_000 })
    await sleep(700)
    const b = await findTextBounds(s.page, 'Hierarchical block routing reduces quadratic self-attention cost to near-linear time')
    if (b) {
      await s.page.locator(`.reader-toolbar [aria-label="${ZH ? '高亮' : 'Highlight'}"]`).click()
      await sleep(150)
      await s.page.mouse.move(b.left - 2, b.cy)
      await s.page.mouse.down()
      await s.page.mouse.move(b.endX + 2, b.endY, { steps: 14 })
      await s.page.mouse.up()
      await s.page.waitForSelector('.hl.hl-highlight', { timeout: 4000 }).catch(() => {})
      await sleep(400)
      await s.page.locator(`.reader-toolbar [aria-label="${ZH ? '选择文字' : 'Select text'}"]`).click()
    }
    await sleep(600)
    await s.page.screenshot({ path: `${outDir}/reader-dark.png` })
  } finally {
    await s.close()
  }
}

console.log(`Stills saved to ${outDir}/library-dark.png and ${outDir}/reader-dark.png`)
