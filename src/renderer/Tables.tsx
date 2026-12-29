import { useState } from 'react'
import type { Preview, PreviewTable } from '../core/engine'
import type { SheetView } from '../shared/api'

export function Original({ view, busy, onHeader }: { view: SheetView; busy: boolean; onHeader: (n: number) => void }) {
  const { info, rows } = view
  if (!rows.length) return <p className="blank">이 시트는 비어 있어요.</p>
  return (
    <>
      <p className="summary">데이터 {info.rowCount.toLocaleString()}줄 · 제목 줄 <select aria-label="제목 줄" value={info.headerRow} disabled={busy} onChange={(e) => onHeader(Number(e.target.value))}>
        {rows.filter((r) => r.n <= Math.max(15, info.headerRow)).map((r) => <option key={r.n} value={r.n}>{r.n}행: {r.cells.filter(Boolean).slice(0, 3).join(', ').slice(0, 30)}</option>)}
      </select>{info.notices.map((n) => <span key={n} className="hint">{n}</span>)}</p>
      <div className="grid" tabIndex={0}>
        <table>
          <tbody>
            {rows.map((r) => (
              <tr key={r.n} className={r.n === info.headerRow ? 'head' : r.n < info.headerRow ? 'before' : ''}>
                <th scope="row">{r.n}</th>
                {r.cells.map((c, i) => (r.n === info.headerRow ? <th key={i} scope="col">{c}</th> : <td key={i}>{c}</td>))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

/** 바뀐 뒤의 표와 원본을 오가며 비교한다. */
export function Compare({ preview, saved, original }: { preview: Preview; saved: boolean; original: React.ReactNode }) {
  const removed = preview.stats.removedRows
  const tabs = [...preview.tables.map((t) => (t.isNew ? `새 시트: ${t.title}` : '바뀐 뒤')), ...(removed ? [`${saved ? '지운' : '지워질'} 줄 ${removed.toLocaleString()}개`] : []), '원본']
  const [tab, setTab] = useState(0)
  const table: PreviewTable | undefined = preview.tables[tab]
  return (
    <>
      <div className="subtabs">{tabs.map((t, i) => <button key={t} className="tab" aria-pressed={tab === i} onClick={() => setTab(i)}>{t}</button>)}</div>
      {tab === tabs.length - 1 ? original : (
        <>
          <div className="grid" tabIndex={0}>
            {table ? (
              <table>
                <thead><tr><th aria-label="원래 줄 번호" />{table.columns.map((c, i) => <th key={i} scope="col" className={c.isNew ? 'changed' : ''}>{c.name}</th>)}</tr></thead>
                <tbody>{table.rows.map((r, i) => <tr key={i}><th scope="row">{r.n ?? ''}</th>{r.cells.map((c, j) => <td key={j} className={c.changed ? 'changed' : ''} style={c.fill ? { background: `#${c.fill}` } : undefined}>{c.t}</td>)}</tr>)}</tbody>
              </table>
            ) : (
              <table className="removed">
                <thead><tr><th aria-label="원래 줄 번호" />{preview.sourceColumns.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
                <tbody>{preview.removed.map((r) => <tr key={r.n}><th scope="row">{r.n}</th>{r.cells.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
              </table>
            )}
          </div>
          <p className="fine">{!table?.isNew && '왼쪽 번호는 원본의 줄 번호예요. '}{table && table.totalRows > table.rows.length && `처음 ${table.rows.length}줄만 보여 드려요. `}{table && !table.isNew && '노란 칸이 바뀐 곳이에요.'}</p>
        </>
      )}
    </>
  )
}
