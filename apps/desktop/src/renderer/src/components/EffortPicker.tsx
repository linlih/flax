// 对话框里的思考深度：和模型一样在对话里选，选了就记住。翻译不受影响（固定用最快的）。
// 只列当前模型支持的几档；模型不能调时按钮变灰并说明。换到不支持所选那档的模型时，用最近的浅一档。
import { useEffect, useRef, useState } from 'react'
import type { AiEffort, AiModel, AiStatus } from '../../../shared/api'
import { vendorOf } from '../../../shared/aiVendors'
import { levelsFor, resolveEffort } from '../../../shared/effort'
import { useL } from '../lib/i18n'
import { api } from '../lib/library'
import { Icon } from './Icon'

export function EffortPicker({ status, up = true }: { status: AiStatus; up?: boolean }) {
  const l = useL()
  const label: Record<AiEffort, string> = {
    auto: l('自动', 'Auto'),
    low: l('低', 'Low'),
    medium: l('中', 'Medium'),
    high: l('高', 'High'),
    xhigh: l('很高', 'Very High'),
    max: l('最高', 'Max')
  }
  const hint: Record<AiEffort, string> = {
    auto: l('用模型自己的默认', 'Model default'),
    low: l('最快，适合查词和简单问题', 'Fastest, great for lookups and quick questions'),
    medium: l('一般的问题', 'Everyday questions'),
    high: l('想得更久，适合推导和比较', 'Deeper reasoning for proofs and comparisons'),
    xhigh: l('比"高"更久，适合难的推导', 'Extra deep for hard derivations'),
    max: l('最慢，也最费 token', 'Slowest and uses the most tokens')
  }
  const [open, setOpen] = useState(false)
  const [models, setModels] = useState<{ service: string; list: AiModel[] } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const sel = status.selection
  const service = sel ? status.services.find((s) => s.id === sel.service) : undefined
  const kind = vendorOf(service?.vendor ?? '')?.kind ?? 'openai'

  // 当前模型支持哪几档：主进程缓存了模型列表，这里要一次
  useEffect(() => {
    if (!sel) return
    let alive = true
    void api.ai.models(sel.service).then((r) => alive && r.ok && setModels({ service: sel.service, list: r.models }))
    return () => {
      alive = false
    }
  }, [sel?.service])

  const model = models && sel && models.service === sel.service ? models.list.find((m) => m.id === sel.model) : undefined
  const levels = levelsFor(kind, model)
  const cur = status.effort
  const used = resolveEffort(cur, levels) ?? 'auto'
  const fixed = levels.length === 0

  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', esc, true)
    }
  }, [open])

  if (!sel) return null
  const title = fixed
    ? l('这个模型不能调思考深度', 'Reasoning effort cannot be adjusted for this model')
    : used !== cur
      ? l(`思考深度：${label[used]}（这个模型没有"${label[cur]}"，用最接近的一档）`, `Effort: ${label[used]} ("${label[cur]}" unsupported; using closest level)`)
      : l(`思考深度：${label[cur]}`, `Reasoning effort: ${label[cur]}`)

  return (
    <div className="mp" ref={root}>
      <button type="button" className="mp-btn" aria-haspopup="listbox" aria-expanded={open} disabled={fixed} title={title} onClick={() => setOpen((o) => !o)}>
        <span className="mp-cur">{fixed ? l('思考 不可调', 'Effort N/A') : l(`思考 ${label[used]}`, `Effort: ${label[used]}`)}</span>
        {!fixed && <Icon name="down" size={12} />}
      </button>
      {open && !fixed && (
        <div className={`mp-menu ep-menu ${up ? 'up' : 'down'}`} role="listbox" aria-label={l('思考深度', 'Reasoning Effort')}>
          <div className="mp-scroll">
            {(['auto', ...levels] as AiEffort[]).map((e) => (
              <button
                key={e}
                type="button"
                role="option"
                aria-selected={e === used}
                className="mp-item"
                onClick={() => {
                  void api.ai.setEffort(e)
                  setOpen(false)
                }}
              >
                <span className="ep-name">{label[e]}</span>
                <span className="ep-hint">{hint[e]}</span>
                {e === used && <Icon name="done" size={14} />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
