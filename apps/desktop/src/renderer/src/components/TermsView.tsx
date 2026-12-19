// 术语页：读论文时加入的术语都在这里。点译法或备注直接改，翻译时同一个词都按这里的译法。
import { useMemo, useState } from 'react'
import type { Paper, Term } from '@flax/core'
import { Icon } from './Icon'
import { useL } from '../lib/i18n'
import { api } from '../lib/library'

export function TermsView({ terms, papers, onOpenPaper, toast }: {
  terms: Term[]
  papers: Paper[]
  onOpenPaper: (id: string) => void
  toast: (t: { text: string; action?: { label: string; run: () => void } }) => void
}) {
  const L = useL()
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)

  const rows = useMemo(() => {
    const n = q.trim().toLowerCase()
    return n ? terms.filter((t) => [t.term, t.translation, t.note ?? ''].some((s) => s.toLowerCase().includes(n))) : terms
  }, [terms, q])
  const titleOf = (id?: string) => (id ? papers.find((p) => p.id === id)?.title : undefined)

  const remove = (t: Term) => {
    void api.library.removeTerm(t.id)
    toast({ text: L(`已删除术语：${t.term}`, `Deleted term: ${t.term}`), action: { label: L('撤销', 'Undo'), run: () => void api.library.restoreTerm(t.id) } })
  }

  return (
    <section className="tray" aria-labelledby="h-terms">
      <div className="tray-h tray-h-row">
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <h2 id="h-terms" className="lbl" style={{ margin: 0 }}>{L('术语表', 'Glossary')}</h2>
          <span className="big num">{rows.length === terms.length ? L(`${terms.length} 个`, `${terms.length} ${terms.length === 1 ? 'term' : 'terms'}`) : L(`${rows.length} / ${terms.length} 个`, `${rows.length} / ${terms.length}`)}</span>
        </div>
        {terms.length > 0 && (
          <label className="filter">
            <Icon name="search" size={16} />
            <span className="sr">{L('筛选术语', 'Filter terms')}</span>
            <input type="text" placeholder={L('筛选原文、译法、备注', 'Filter term, translation, notes')} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQ('')} />
          </label>
        )}
        <button type="button" className="btn" onClick={() => setAdding(true)} disabled={adding}><Icon name="plus" size={16} />{L('添加术语', 'Add Term')}</button>
      </div>

      {adding && <AddTerm onDone={(t) => { setAdding(false); if (t) toast({ text: L(`已加入：${t.term} → ${t.translation}`, `Added: ${t.term} → ${t.translation}`) }) }} />}

      {terms.length === 0 && !adding ? (
        <div className="card terms-empty">
          <Icon name="terms" size={22} />
          <p>{L('读论文时选中一个词，右键"翻译"，再点"加入术语表"。', 'Select a term while reading, right-click "Translate", then click "Add to Glossary".')}</p>
          <p className="hint">{L('之后翻译时，同一个词都按这里定的译法，全文一致。', 'Future translations will apply your chosen translation consistently across papers.')}</p>
        </div>
      ) : terms.length > 0 && (
        <div className="card" style={{ overflow: 'hidden' }}>
          <div role="table" aria-label={L('术语', 'Glossary')}>
            <div role="row" className="tr th terms-tr">
              <span role="columnheader">{L('原文', 'Term')}</span>
              <span role="columnheader">{L('译法', 'Translation')}</span>
              <span role="columnheader">{L('备注', 'Notes')}</span>
              <span role="columnheader" className="sr">{L('操作', 'Actions')}</span>
            </div>
            <div role="rowgroup">
              {rows.map((t) => {
                const from = titleOf(t.paperId)
                return (
                  <div key={t.id} role="row" className="tr terms-tr terms-row">
                    <div role="cell"><Cell value={t.term} label={L(`${t.term}的原文`, `Term for ${t.term}`)} strong onSave={(v) => void api.library.updateTerm(t.id, { term: v })} /></div>
                    <div role="cell"><Cell value={t.translation} label={L(`${t.term}的译法`, `Translation for ${t.term}`)} onSave={(v) => void api.library.updateTerm(t.id, { translation: v })} /></div>
                    <div role="cell" className="terms-note">
                      <Cell value={t.note ?? ''} label={L(`${t.term}的备注`, `Notes for ${t.term}`)} placeholder={L('加备注', 'Add note')} allowEmpty onSave={(v) => void api.library.updateTerm(t.id, { note: v })} />
                      {from && <button type="button" className="link terms-from" title={from} onClick={() => onOpenPaper(t.paperId!)}>{L(`来自 ${from}`, `From ${from}`)}</button>}
                    </div>
                    <div role="cell" className="r">
                      <button type="button" className="icon-btn tool terms-del" aria-label={L(`删除${t.term}`, `Delete ${t.term}`)} title={L('删除', 'Delete')} onClick={() => remove(t)}><Icon name="trash" size={14} /></button>
                    </div>
                  </div>
                )
              })}
              {rows.length === 0 && <div className="table-empty">{L('没有符合的术语。', 'No matching terms.')}<button type="button" className="link" onClick={() => setQ('')}>{L('清除筛选', 'Clear filter')}</button></div>}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

/** 点一下就能改的格子：回车或离开时保存，Esc 放弃 */
function Cell({ value, label, onSave, strong, placeholder, allowEmpty }: { value: string; label: string; onSave: (v: string) => void; strong?: boolean; placeholder?: string; allowEmpty?: boolean }) {
  const [v, setV] = useState(value)
  const [prev, setPrev] = useState(value)
  if (value !== prev) {
    setPrev(value)
    setV(value)
  }
  const commit = () => {
    const t = v.trim()
    if (t === value.trim()) return
    if (!t && !allowEmpty) return setV(value)
    onSave(t)
  }
  return (
    <input
      className={'cell-input' + (strong ? ' strong' : '')}
      aria-label={label}
      value={v}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') { setV(value); e.stopPropagation(); requestAnimationFrame(() => (e.target as HTMLInputElement).blur()) }
      }}
    />
  )
}

function AddTerm({ onDone }: { onDone: (t?: Term) => void }) {
  const L = useL()
  const [term, setTerm] = useState('')
  const [translation, setTranslation] = useState('')
  const [note, setNote] = useState('')
  const ok = term.trim() && translation.trim()
  return (
    <form
      className="card terms-add"
      onSubmit={(e) => {
        e.preventDefault()
        if (ok) void api.library.addTerm({ term, translation, note }).then(onDone)
      }}
      onKeyDown={(e) => e.key === 'Escape' && onDone()}
    >
      <input className="input" placeholder={L('原文，例如 attention head', 'Term, e.g. attention head')} aria-label={L('原文', 'Term')} value={term} onChange={(e) => setTerm(e.target.value)} autoFocus spellCheck={false} />
      <input className="input" placeholder={L('译法，例如 注意力头', 'Translation')} aria-label={L('译法', 'Translation')} value={translation} onChange={(e) => setTranslation(e.target.value)} />
      <input className="input" placeholder={L('备注（可以不填）', 'Notes (optional)')} aria-label={L('备注', 'Notes')} value={note} onChange={(e) => setNote(e.target.value)} />
      <button type="button" className="btn" onClick={() => onDone()}>{L('取消', 'Cancel')}</button>
      <button type="submit" className="btn btn-p" disabled={!ok}>{L('加入', 'Add')}</button>
    </form>
  )
}
