import { useEffect, useState, type DragEvent } from 'react'
import type { Fix, Preview, PreviewTable } from '../core/engine'
import type { OpenedFile, PlanResult, SheetView } from '../shared/api'
import { unwrap } from './App'

const IDEAS = ['표 보기 좋게 꾸며줘', '중복된 줄 지워줘', '날짜 형식 통일해줘', '전화번호 형식 통일해줘', '빈칸과 띄어쓰기 정리해줘']

export function Excel({ ready }: { ready: boolean }) {
  const [file, setFile] = useState<OpenedFile>()
  const [view, setView] = useState<SheetView>()
  const [request, setRequest] = useState('')
  const [result, setResult] = useState<PlanResult>()
  const [saved, setSaved] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [over, setOver] = useState(false)

  async function act(label: string, run: () => Promise<void>) {
    if (busy) return
    setBusy(label)
    setError('')
    try { await run() } catch (e) {
      if ((e as { code?: string }).code !== 'cancel') setError((e as Error).message)
    }
    setBusy('')
  }
  function show(opened: OpenedFile) {
    setFile(opened); setView(opened.view); setResult(undefined); setSaved(''); setRequest('')
  }
  const pick = () => act('파일을 여는 중이에요…', async () => { const f = await unwrap(window.api.openFile()); if (f) show(f) })
  const drop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    const dropped = e.dataTransfer.files[0]
    if (dropped) void act('파일을 여는 중이에요…', async () => show(await unwrap(window.api.openDropped(dropped))))
  }
  const read = (sheet: string, header?: number) => act('시트를 읽는 중이에요…', async () => { setView(await unwrap(window.api.readSheet(sheet, header))); setResult(undefined); setSaved('') })
  const plan = () => view && request.trim() && ready && act('AI가 요청을 읽고 있어요…', async () => {
    setSaved('')
    setResult(undefined)
    setResult(await unwrap(window.api.plan(view.info.sheet, view.info.headerRow, request)))
  })
  const save = (id: number) => act('저장하는 중이에요…', async () => { const s = await unwrap(window.api.save(id)); if (s) setSaved(s.name) })

  const dropProps = { onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(true) }, onDragLeave: () => setOver(false), onDrop: drop }
  if (!file || !view) {
    return (
      <section className={`drop ${over ? 'over' : ''}`} {...dropProps}>
        <h1>정리할 엑셀 파일을 여기에 놓으세요</h1>
        <p className="muted">원본은 그대로 두고, 정리한 파일을 새로 만들어요.</p>
        <button className="primary" disabled={!!busy} onClick={pick}>{busy || '파일 고르기'}</button>
        {error && <p className="note bad" role="alert">{error}</p>}
      </section>
    )
  }
  const preview = result?.kind === 'preview' ? result.preview : undefined
  return (
    <section className={`excel ${over ? 'over' : ''}`} {...dropProps}>
      <div className="filebar">
        <h1 title={file.name}>{file.name}</h1>
        {file.sheets.length > 1 && (
          <label>시트 <select value={view.info.sheet} disabled={!!busy} onChange={(e) => void read(e.target.value)}>
            {file.sheets.map((s) => <option key={s.name} value={s.name}>{s.name}{s.hidden ? ' (숨김)' : ''}</option>)}
          </select></label>
        )}
        <button disabled={!!busy} onClick={pick}>다른 파일 열기</button>
      </div>

      <div className="sheet-area">
        {saved && result?.kind === 'preview' ? (
          <div className="done" role="status">
            <h2>새 파일로 저장했어요</h2>
            <p>{saved}</p>
            <div className="row">
              <button className="primary" onClick={() => void window.api.showSaved()}>폴더에서 보기</button>
              <button onClick={() => void act('파일을 여는 중이에요…', async () => show(await unwrap(window.api.openSaved())))}>이 파일로 이어서 정리하기</button>
            </div>
            <p className="muted">중요한 자료는 원본과 한 번 비교해 주세요.</p>
          </div>
        ) : preview && result?.kind === 'preview' ? (
          <PreviewView key={result.planId} preview={preview} busy={!!busy} onSave={() => save(result.planId)} onCancel={() => setResult(undefined)} />
        ) : (
          <Original view={view} busy={!!busy} onHeader={(n) => void read(view.info.sheet, n)} />
        )}
      </div>

      {result?.kind === 'message' && <p className={`note ${result.status === 'ask' ? 'ask-note' : 'warn'}`} role="status">{result.message}</p>}
      {result?.kind === 'blocked' && <Blocked key={result.planId} reason={result.reason} fixes={result.fixes} busy={!!busy} onAgree={(fixes) => act('적용하는 중이에요…', async () => setResult(await unwrap(window.api.applyFixes(result.planId, fixes))))} />}
      {error && <p className="note bad" role="alert">{error}</p>}

      <form className="ask" onSubmit={(e) => { e.preventDefault(); void plan() }}>
        <textarea rows={2} value={request} maxLength={1000} aria-label="엑셀 정리 요청" placeholder="예: 퇴원일 최신순으로 정렬하고 중복된 등록번호는 지워줘"
          onChange={(e) => setRequest(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void plan() } }} />
        {busy.startsWith('AI') ? <button type="button" onClick={() => void window.api.cancelAi()}>멈추기</button> : <button className="primary" disabled={!ready || !!busy || !request.trim() || !view.info.rowCount}>{preview ? '다시 요청' : '미리보기'}</button>}
      </form>
      {busy ? <Waiting label={busy} /> : (
        <div className="chips small">{IDEAS.map((idea) => <button key={idea} onClick={() => setRequest(idea)}>{idea}</button>)}</div>
      )}
    </section>
  )
}

function Waiting({ label }: { label: string }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => { const t = setInterval(() => setSeconds((s) => s + 1), 1000); return () => clearInterval(t) }, [])
  return <p className="waiting" role="status">{label} {seconds >= 3 && <span aria-hidden>{seconds}초</span>}</p>
}

function Original({ view, busy, onHeader }: { view: SheetView; busy: boolean; onHeader: (n: number) => void }) {
  const { info, rows } = view
  if (!rows.length) return <div className="done"><p>이 시트는 비어 있어요.</p></div>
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

function PreviewView({ preview, busy, onSave, onCancel }: { preview: Preview; busy: boolean; onSave: () => void; onCancel: () => void }) {
  const tabs = [...preview.tables.map((t) => (t.isNew ? `새 시트: ${t.title}` : '바뀐 뒤')), ...(preview.stats.removedRows ? [`지워질 줄 ${preview.stats.removedRows.toLocaleString()}개`] : [])]
  const [tab, setTab] = useState(0)
  const [checked, setChecked] = useState(false)
  const table: PreviewTable | undefined = preview.tables[tab]
  const { stats, warnings } = preview
  return (
    <div className="preview">
      <aside>
        <h2>이렇게 바꿀게요</h2>
        <ol>{preview.steps.map((s, i) => <li key={i}>{s.text}<small className={s.warn ? 'bad' : ''}>{s.effect}</small></li>)}</ol>
        <dl>
          <div><dt>줄 수</dt><dd>{stats.rowsBefore.toLocaleString()} → {stats.rowsAfter.toLocaleString()}</dd></div>
          <div><dt>지워질 줄</dt><dd className={stats.removedRows ? 'bad' : ''}>{stats.removedRows.toLocaleString()}</dd></div>
          <div><dt>내용이 바뀐 칸</dt><dd>{stats.changedCells.toLocaleString()}</dd></div>
          {preview.removedColumns.length > 0 && <div><dt>지워질 열</dt><dd className="bad">{preview.removedColumns.join(', ')}</dd></div>}
        </dl>
        {warnings.length > 0 && (
          <div className="note warn">
            <ul>{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            <label><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> 확인했어요</label>
          </div>
        )}
        <div className="row">
          <button className="primary" disabled={busy || (warnings.length > 0 && !checked)} onClick={onSave}>새 파일로 저장</button>
          <button disabled={busy} onClick={onCancel}>취소</button>
        </div>
      </aside>
      <div className="preview-table">
        <div className="subtabs">{tabs.map((t, i) => <button key={t} className="tab" aria-pressed={tab === i} onClick={() => setTab(i)}>{t}</button>)}</div>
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
        <p className="fine">왼쪽 번호는 원본의 줄 번호예요. {table && table.totalRows > table.rows.length && `처음 ${table.rows.length}줄만 보여 드려요. `}{table && !table.isNew && '형광펜으로 칠한 칸이 바뀐 곳이에요.'}</p>
      </div>
    </div>
  )
}

function Blocked({ reason, fixes, busy, onAgree }: { reason: string; fixes: { id: Fix; label: string }[]; busy: boolean; onAgree: (fixes: Fix[]) => void }) {
  const [agreed, setAgreed] = useState<Fix[]>([])
  return (
    <div className="note warn" role="alert">
      <p>{reason}</p>
      {fixes.map((f) => <label key={f.id}><input type="checkbox" checked={agreed.includes(f.id)} onChange={(e) => setAgreed(e.target.checked ? [...agreed, f.id] : agreed.filter((a) => a !== f.id))} /> {f.label}</label>)}
      {fixes.length > 0 && <button disabled={busy || agreed.length < fixes.length} onClick={() => onAgree(agreed)}>동의하고 미리보기</button>}
    </div>
  )
}
