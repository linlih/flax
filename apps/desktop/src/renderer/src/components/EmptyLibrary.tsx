import { useState, type DragEvent } from 'react'
import { Icon } from './Icon'
import { useL } from '../lib/i18n'

interface Props {
  onFiles: (files: File[]) => void
  onPick: () => void
  onZotero: () => void
  onOpenSettings: () => void
}

/** 空文献库：整块就是拖放区。不弹设置向导（见 DESIGN.md「MVP 必需界面」）。 */
export function EmptyLibrary({ onFiles, onPick, onZotero, onOpenSettings }: Props) {
  const L = useL()
  const [over, setOver] = useState(false)
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    // 窗口本身也接受拖放，这里处理过就不再往上传
    e.stopPropagation()
    setOver(false)
    const pdfs = [...e.dataTransfer.files].filter((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'))
    if (pdfs.length) onFiles(pdfs)
  }
  return (
    <>
      <section className="tray" aria-label={L('添加第一篇论文', 'Add your first paper')}>
        <div
          className={'card drop' + (over ? ' over' : '')}
          onDragOver={(e) => { e.preventDefault(); setOver(true) }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
        >
          <span className="icon-badge"><Icon name="upload" size={28} /></span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h2>{L('把 PDF 拖到这里，就能开始读', 'Drop PDFs here to start reading')}</h2>
            <p>{L('标题、作者、年份会自动识别。也可以粘贴 DOI 或 arXiv 链接。', 'Titles, authors, and years are extracted automatically. You can also paste a DOI or arXiv link.')}</p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-p" onClick={onPick}>{L('选择 PDF', 'Choose PDFs')}</button>
            <button type="button" className="btn" onClick={onZotero} title={L('在 Zotero 里：文件 › 导出文献库…，格式选 BibTeX，勾选「导出文件」', 'In Zotero: File › Export Library…, choose BibTeX and check "Export Files"')}>{L('从 Zotero 迁移', 'Import from Zotero')}</button>
          </div>
        </div>
      </section>
      <div className="grid2">
        <section className="tray" aria-labelledby="h-ai">
          <div className="tray-h">
            <h2 id="h-ai" className="lbl" style={{ margin: 0 }}>AI</h2>
            <span style={{ fontWeight: 500 }}>{L('可选 · 不设置也能阅读、高亮和写笔记', 'Optional · Read, highlight, and take notes without AI')}</span>
          </div>
          <div className="card">
            <button type="button" className="row row-btn" onClick={onOpenSettings}><span className="rt"><b>{L('用自己的 API Key', 'Use your own API key')}</b><small>{L('Anthropic、OpenAI、DeepSeek 等，按用量直接付给服务商', 'Anthropic, OpenAI, DeepSeek, etc., billed directly by your provider')}</small></span><Icon name="chevron" size={14} /></button>
            <button type="button" className="row row-btn" onClick={onOpenSettings}><span className="rt"><b>{L('用本机模型', 'Use local models')}</b><small>{L('通过 Ollama 在这台电脑上运行，不用联网', 'Run offline on your machine via Ollama')}</small></span><Icon name="chevron" size={14} /></button>
          </div>
        </section>
        <section className="tray" aria-labelledby="h-data">
          <div className="tray-h"><h2 id="h-data" className="lbl" style={{ margin: 0 }}>{L('你的数据', 'Your Data')}</h2></div>
          <div className="card">
            <div className="row"><span className="rt"><b>{L('文件在你的电脑上', 'Files stay on your computer')}</b><small>{L('普通 PDF 和 Markdown，随时可以带走', 'Plain PDFs and Markdown files, always yours')}</small></span></div>
            <div className="row"><span className="rt"><b>{L('开源', 'Open Source')}</b><small>{L('AGPL-3.0，代码公开', 'AGPL-3.0, source available')}</small></span></div>
          </div>
        </section>
      </div>
    </>
  )
}
