// PDF.js 的初始化：worker、字体、CMap、wasm 解码器都从本地读，不联网。
import * as pdfjsLib from 'pdfjs-dist'
import { getDocument, GlobalWorkerOptions, OPS, PDFWorker, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { FILE_BASE, PDFJS_ASSETS } from '../lib/platform'
import {
  extractPlacedGlyphs,
  resolveTextLayerFontFamily,
  splitTextItemsByGlyphs,
  type FontLike,
  type PlacedGlyph,
  type TextItemLike
} from './textLayerAlign'

GlobalWorkerOptions.workerSrc = workerUrl
// pdf_viewer.mjs 在加载时读 globalThis.pdfjsLib，所以 Reader 要先导入这个文件
;(globalThis as unknown as { pdfjsLib: typeof pdfjsLib }).pdfjsLib = pdfjsLib

const ASSETS = PDFJS_ASSETS

// 启动 worker 要一两秒（解析 1 MB 多的脚本）。应用打开后空闲时先启动好，所有文档共用一个
let worker: PDFWorker | null = null
export function warmUp(): PDFWorker {
  worker ??= new PDFWorker()
  return worker
}

export function fileUrl(hash: string): string {
  return `${FILE_BASE}${hash}`
}

export function loadDocument(hash: string): { promise: Promise<PDFDocumentProxy>; destroy: () => void } {
  const task = getDocument({
    url: fileUrl(hash),
    worker: warmUp(),
    cMapUrl: `${ASSETS}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSETS}/standard_fonts/`,
    wasmUrl: `${ASSETS}/wasm/`,
    iccUrl: `${ASSETS}/iccs/`,
    // 先显示第一页：按需分段读，不等整个文件
    disableAutoFetch: true,
    rangeChunkSize: 256 * 1024,
    enableHWA: true,
    // 字体的名字要带到这边来，下面按名字认衬线体
    fontExtraProperties: true
  })
  return { promise: task.promise.then(fixTextLayerFonts), destroy: () => void task.destroy() }
}

interface TextChunk {
  items?: TextItemLike[]
  styles?: Record<string, { fontFamily: string }>
}

/**
 * 文字层（看不见、用来选文字的那层）原本把整行甚至多词塞进一个 <span> 并按回退字体拉伸，
 * 字体度量差异或两端对齐的字距/词距变化会导致行中单词视觉高亮整体右移或左移。
 * 这里结合字体名/元信息修正 fontFamily，并在渲染 TextLayer 时按真实字形坐标把多词条目拆成逐词 span。
 */
function fixTextLayerFonts(doc: PDFDocumentProxy): PDFDocumentProxy {
  const getPage = doc.getPage.bind(doc)
  const patchedPages = new WeakSet<PDFPageProxy>()
  doc.getPage = async (n: number) => {
    const page = await getPage(n)
    if (patchedPages.has(page)) return page
    patchedPages.add(page)
    const stream = page.streamTextContent.bind(page)
    page.streamTextContent = (params) => {
      const raw = stream(params)
      // 只在 TextLayer 渲染（传了 includeMarkedContent）时按真实字形位置拆词，避免全文索引/元数据识别额外触发 getOperatorList
      let glyphsPromise: Promise<PlacedGlyph[] | null> | null = null
      const ensureGlyphs = () => {
        if (!glyphsPromise) {
          glyphsPromise = params?.includeMarkedContent
            ? page
                .getOperatorList()
                .then((opList) =>
                  extractPlacedGlyphs(
                    opList,
                    (id) => (page.commonObjs.has(id) ? (page.commonObjs.get(id) as FontLike) : null),
                    OPS
                  )
                )
                .catch(() => null)
            : Promise.resolve(null)
        }
        return glyphsPromise
      }
      let cursor = 0
      return raw.pipeThrough(
        new TransformStream({
          async transform(chunk: TextChunk, ctl) {
            const glyphs = await ensureGlyphs()
            for (const [id, style] of Object.entries(chunk.styles ?? {})) {
              const font = page.commonObjs.has(id) ? (page.commonObjs.get(id) as FontLike) : null
              style.fontFamily = resolveTextLayerFontFamily(style.fontFamily, font)
            }
            if (glyphs && glyphs.length > 0 && chunk.items?.length) {
              const res = splitTextItemsByGlyphs(chunk.items, glyphs, cursor)
              cursor = res.nextCursor
              ctl.enqueue({ ...chunk, items: res.items })
            } else {
              ctl.enqueue(chunk)
            }
          }
        })
      ) as ReturnType<typeof stream>
    }
    return page
  }
  return doc
}
