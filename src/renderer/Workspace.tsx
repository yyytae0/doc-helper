import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import type { Doc } from '../core/document'
import type { Answer, Fix, Preview } from '../core/engine'
import type { AskResult, Message, OpenedFile, SheetView } from '../shared/api'
import { tidy } from '../shared/tidy'
import { unwrap } from './App'
import { Paper } from './Paper'
import { Compare, Original } from './Tables'

type Body =
  | { kind: 'user' | 'event'; text: string }
  | { kind: 'text'; text: string; notes?: string[] }
  | { kind: 'wait' }
  | (Exclude<AskResult, { kind: 'text' }> & { saved?: string })
/** past: 파일이 바뀌었거나 더 새로운 미리보기가 있어 이제 누를 수 없는 카드 */
type Item = Body & { id: number; past?: boolean }

const STARTERS = ['회의 안내문 써줘. 날짜와 장소는 비워두고', '아래 문장을 공손하게 다듬어줘:\n', '아래 글을 세 줄로 요약해줘:\n', '엑셀에서 빈칸이 아닌 칸만 세는 수식 알려줘']
let lastId = 0

/** AI가 앞 대화를 읽을 수 있게 카드도 글로 바꾼다. */
function asMessage(item: Item): Message | null {
  switch (item.kind) {
    case 'user': return { role: 'user', content: item.text }
    case 'text': return { role: 'assistant', content: item.text }
    case 'found': return { role: 'assistant', content: item.answer }
    case 'message': return { role: 'assistant', content: item.message }
    case 'answer': return { role: 'assistant', content: [item.answer.headline, ...item.answer.basis, ...(item.answer.rows.length ? [item.answer.columns, ...item.answer.rows.slice(0, 20)].map((r) => r.join(' | ')) : [])].join('\n') }
    case 'preview': return { role: 'assistant', content: `엑셀을 이렇게 바꾸는 미리보기를 보여 줬어요.\n${item.preview.steps.map((s) => `${s.text} (${s.effect})`).join('\n')}` }
    case 'blocked': return { role: 'assistant', content: item.reason }
    default: return null
  }
}

/** 열린 표에 맞는 요청 예시. 값이 몇 가지로 정해진 열이 있으면 그 열로 세는 질문을 보여 준다. */
function ideas(view: SheetView | undefined): string[] {
  if (!view) return ['세 줄로 요약해줘', '꼭 해야 할 일만 정리해줘', '날짜와 장소 알려줘', '직원 안내문으로 바꿔줘']
  const group = view.info.columns.find((c) => c.choices)
  return ['모두 몇 줄이야?', ...(group ? [`${group.name}별로 몇 건이야?`] : []), '중복된 줄 지워줘', '날짜 형식 통일해줘', '표 보기 좋게 꾸며줘']
}

export function Workspace({ ready }: { ready: boolean }) {
  const [file, setFile] = useState<OpenedFile>()
  const [view, setView] = useState<SheetView>()
  const [items, setItems] = useState<Item[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  /** 원문에서 짚어 보여 줄 줄 */
  const [marked, setMarked] = useState<number[]>([])
  const [reading, setReading] = useState('')
  const [over, setOver] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)

  useEffect(() => window.api.onChatText((text) => setItems((old) => {
    const last = old.at(-1)
    if (last?.kind === 'wait') return [...old.slice(0, -1), { id: last.id, kind: 'text', text }]
    return last?.kind === 'text' ? [...old.slice(0, -1), { ...last, text: tidy(last.text + text) }] : old
  })), [])
  useEffect(() => window.api.onReading(({ now, total }) => setReading(`긴 문서를 나눠 읽고 있어요 (${now}/${total})`)), [])
  // 새 글이 오면 따라 내려간다. 위로 올려서 읽는 중이면 그대로 둔다.
  useLayoutEffect(() => { if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight }, [items])

  const add = (body: Body) => {
    const replaces = body.kind === 'preview' || body.kind === 'blocked'
    setItems((old) => [...old.filter((i) => i.kind !== 'wait').map((i) => (replaces && (i.kind === 'preview' || i.kind === 'blocked') ? { ...i, past: true } : i)), { ...body, id: ++lastId }])
  }
  const change = (id: number, next: Partial<Item>) => setItems((old) => old.map((i) => (i.id === id ? { ...i, ...next } as Item : i)))
  const retire = () => setItems((old) => old.map((i) => ({ ...i, past: true })))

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
    retire()
    follow.current = true
    setFile(opened)
    setView(opened.kind === 'table' ? opened.view : undefined)
    setMarked([])
    add({ kind: 'event', text: `‘${opened.name}’ 파일을 열었어요` })
    input.current?.focus()
  }
  const pick = () => act('파일을 여는 중이에요…', async () => { const f = await unwrap(window.api.openFile()); if (f) show(f) })
  const read = (sheet: string, header?: number) => act('시트를 읽는 중이에요…', async () => {
    const next = await unwrap(window.api.readSheet(sheet, header))
    retire()
    setView(next)
    add({ kind: 'event', text: header ? `제목 줄을 ${header}행으로 바꿨어요` : `‘${sheet}’ 시트를 보고 있어요` })
  })
  const close = () => act('닫는 중이에요…', async () => { await unwrap(window.api.closeFile()); retire(); setFile(undefined); setView(undefined) })
  const clear = () => act('지우는 중이에요…', async () => { await unwrap(window.api.forgetChat()); setItems([]) })

  const ask = () => {
    const text = draft.trim()
    if (!text || busy || !ready) return
    void act('AI가 읽고 있어요…', async () => {
      const mine: Item = { id: ++lastId, kind: 'user', text }
      const history = [...items, mine].flatMap((i) => asMessage(i) ?? [])
      follow.current = true
      setItems((old) => [...old, mine, { id: ++lastId, kind: 'wait' }])
      setDraft('')
      setReading('')
      try {
        const result = await unwrap(window.api.ask(history, view ? { sheet: view.info.sheet, headerRow: view.info.headerRow } : null))
        if (result.kind !== 'text') add(result)
        else if (result.notes?.length) setItems((old) => [...old.slice(0, -1), { ...old.at(-1)!, notes: result.notes } as Item])
        if (result.kind === 'found') setMarked(result.lines)
      } catch (e) {
        // 답을 받지 못했으면 적은 글을 돌려준다. 쓰다가 멈춘 글은 남긴다.
        setItems((old) => (old.at(-1)?.kind === 'wait' ? old.slice(0, -2) : old))
        if (!(e as { code?: string }).code?.match(/^cancel$/) || !log.current?.querySelector('.assistant:last-child .prose')) setDraft(text)
        throw e
      }
    })
  }

  const drop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    const dropped = e.dataTransfer.files[0]
    if (dropped) void act('파일을 여는 중이에요…', async () => show(await unwrap(window.api.openDropped(dropped))))
  }
  const live = items.findLast((i) => i.kind === 'preview' && !i.past)
  const fresh = !items.some((i) => i.kind === 'user' && !i.past)
  const writing = busy.startsWith('AI')

  return (
    <section className={`work ${file ? 'with-file' : ''} ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <div className="chat">
        <div className="log" ref={log} tabIndex={0} aria-label="대화" onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60 }}>
          {!items.length && !file && (
            <div className="empty">
              <h1>무엇을 도와드릴까요?</h1>
              <div className="attach">
                <p>파일을 여기에 놓으면 내용을 물어보거나 정리할 수 있어요.<br /><span className="muted">엑셀, 워드, 한글, PDF, TXT · 원본은 바뀌지 않아요.</span></p>
                <button className="primary" disabled={!!busy} onClick={pick}>파일 고르기</button>
              </div>
              <p className="muted">파일이 없어도 안내문 쓰기, 문장 다듬기, 요약, 엑셀 수식 질문도 할 수 있어요.</p>
              <div className="chips">{STARTERS.map((s) => <button key={s} onClick={() => { setDraft(s); input.current?.focus() }}>{s.trim().replace(/:$/, '')}</button>)}</div>
            </div>
          )}
          {items.map((item) => <Bubble key={item.id} item={item} busy={!!busy} writing={writing && item === items.at(-1)} reading={reading} doc={file?.kind === 'document' && !item.past ? file.doc : undefined}
            onMark={setMarked}
            onWord={(text) => act('저장하는 중이에요…', async () => { const s = await unwrap(window.api.saveText(text)); if (s) add({ kind: 'event', text: `‘${s.name}’ 파일로 저장했어요` }) })}
            onSave={(planId) => act('저장하는 중이에요…', async () => { const s = await unwrap(window.api.save(planId)); if (s) change(item.id, { saved: s.name }) })}
            onCancel={() => change(item.id, { past: true })}
            onFix={(planId, fixes) => act('적용하는 중이에요…', async () => add(await unwrap(window.api.applyFixes(planId, fixes)) as Body))}
            onSheet={(answerId) => act('표를 만드는 중이에요…', async () => add(await unwrap(window.api.answerToSheet(answerId)) as Body))}
            onContinue={() => act('파일을 여는 중이에요…', async () => show(await unwrap(window.api.openSaved())))} />)}
        </div>
        {error && <p className="note bad" role="alert">{error}</p>}
        {busy && !writing && <p className="muted" role="status">{busy}</p>}
        {file && fresh && !busy && <div className="chips small">{ideas(view).map((idea) => <button key={idea} onClick={() => { setDraft(idea); input.current?.focus() }}>{idea}</button>)}</div>}
        <form className="ask" onSubmit={(e) => { e.preventDefault(); ask() }}>
          <textarea ref={input} rows={file ? 2 : 3} value={draft} maxLength={6000} aria-label="질문이나 요청" placeholder={view ? '표에 대해 묻거나, 바꿀 내용을 적어 주세요' : file ? '문서에 대해 묻거나, 요약을 부탁해 보세요' : '여기에 적어 주세요. 줄을 바꾸려면 Shift+Enter'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask() } }} />
          {writing ? <button type="button" onClick={() => void window.api.cancelAi()}>멈추기</button> : <button className="primary" disabled={!ready || !!busy || !draft.trim()}>보내기</button>}
        </form>
        <p className="fine">AI가 틀릴 수 있어요. 진료 판단에는 쓰지 마세요.
          {!file && items.length > 0 && <> <button className="link" disabled={!!busy} onClick={pick}>파일 열기</button></>}
          {items.length > 0 && <> <button className="link" disabled={!!busy} onClick={clear}>대화 지우기</button></>}
        </p>
      </div>

      {file?.kind === 'document' && (
        <div className="panel">
          <div className="filebar">
            <h1 title={file.name}>{file.name}</h1>
            <button disabled={!!busy} onClick={pick}>다른 파일</button>
            <button disabled={!!busy} onClick={close}>닫기</button>
          </div>
          <Paper key={file.id} doc={file.doc} marked={marked} />
        </div>
      )}
      {file?.kind === 'table' && view && (
        <div className="panel">
          <div className="filebar">
            <h1 title={file.name}>{file.name}</h1>
            {file.sheets.length > 1 && (
              <label>시트 <select value={view.info.sheet} disabled={!!busy} onChange={(e) => void read(e.target.value)}>
                {file.sheets.map((s) => <option key={s.name} value={s.name}>{s.name}{s.hidden ? ' (숨김)' : ''}</option>)}
              </select></label>
            )}
            <button disabled={!!busy} onClick={pick}>다른 파일</button>
            <button disabled={!!busy} onClick={close}>닫기</button>
          </div>
          {live?.kind === 'preview'
            ? <Compare key={live.id} preview={live.preview} saved={!!live.saved} original={<Original view={view} busy={!!busy} onHeader={(n) => void read(view.info.sheet, n)} />} />
            : <Original view={view} busy={!!busy} onHeader={(n) => void read(view.info.sheet, n)} />}
        </div>
      )}
    </section>
  )
}

interface Actions {
  onMark: (lines: number[]) => void
  onWord: (text: string) => void
  onSave: (planId: number) => void
  onCancel: () => void
  onFix: (planId: number, fixes: Fix[]) => void
  onSheet: (answerId: number) => void
  onContinue: () => void
}

function Bubble({ item, busy, writing, reading, doc, onMark, onWord, onSave, onCancel, onFix, onSheet, onContinue }: { item: Item; busy: boolean; writing: boolean; reading: string; doc?: Doc } & Actions) {
  if (item.kind === 'event') return <p className="event">{item.text}</p>
  if (item.kind === 'user') return <article className="user"><span className="sr">나</span><p className="prose">{item.text}</p></article>
  const faded = item.past && (item.kind === 'preview' || item.kind === 'blocked')
  return (
    <article className={`assistant ${faded ? 'past' : ''}`}>
      <span className="sr">AI</span>
      {item.kind === 'wait' && <Waiting label={reading || 'AI가 읽고 있어요…'} />}
      {item.kind === 'text' && <><p className="prose">{item.text}</p>{!writing && (
        <>
          {item.notes?.map((n) => <p key={n} className="note warn small">{n}</p>)}
          <div className="row">
            <button className="link" onClick={() => void window.api.copyText(item.text)}>복사</button>
            <button className="link" disabled={busy} onClick={() => onWord(item.text)}>워드 파일로 저장</button>
          </div>
        </>
      )}</>}
      {item.kind === 'found' && (
        <>
          <p className="prose">{item.answer}</p>
          {doc && item.lines.length > 0 && (
            <div className="quotes">
              <small>근거가 된 원문. 누르면 오른쪽에서 보여 드려요.</small>
              {item.lines.map((i) => <button key={i} onClick={() => onMark([i])}>{doc.lines[i].page && <small>{doc.lines[i].page}쪽 </small>}{doc.lines[i].text}</button>)}
            </div>
          )}
          {item.notes.map((n) => <p key={n} className="note warn small">{n}</p>)}
          <button className="link" onClick={() => void window.api.copyText(item.answer)}>복사</button>
        </>
      )}
      {item.kind === 'message' && <p role="status">{item.message}</p>}
      {item.kind === 'answer' && <AnswerCard answer={item.answer} busy={busy} onSheet={item.past ? undefined : () => onSheet(item.answerId)} />}
      {item.kind === 'blocked' && <Blocked reason={item.reason} fixes={item.past ? [] : item.fixes} busy={busy} onAgree={(fixes) => onFix(item.planId, fixes)} />}
      {item.kind === 'preview' && <PreviewCard preview={item.preview} saved={item.saved} past={!!item.past} busy={busy} onSave={() => onSave(item.planId)} onCancel={onCancel} onContinue={onContinue} />}
    </article>
  )
}

function Waiting({ label }: { label: string }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => { const t = setInterval(() => setSeconds((s) => s + 1), 1000); return () => clearInterval(t) }, [])
  return <p className="muted" role="status">{label} {seconds >= 3 && <span aria-hidden>{seconds}초</span>}</p>
}

function AnswerCard({ answer, busy, onSheet }: { answer: Answer; busy: boolean; onSheet?: () => void }) {
  const table = [answer.columns, ...answer.rows].map((r) => r.join('\t')).join('\n')
  return (
    <>
      <p className="big" role="status">{answer.headline}</p>
      {answer.rows.length > 0 && (
        <div className="grid" tabIndex={0}>
          <table>
            <thead><tr>{answer.columns.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
            <tbody>{answer.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
      <ul className="basis">
        {answer.basis.map((b) => <li key={b}>{b}</li>)}
        {answer.totalRows > answer.rows.length && answer.rows.length > 0 && <li>처음 {answer.rows.length}줄만 보여 드려요.</li>}
        {answer.notes.map((n) => <li key={n}>{n}</li>)}
      </ul>
      <div className="row">
        <button className="link" onClick={() => void window.api.copyText(answer.rows.length ? table : answer.headline)}>복사</button>
        {answer.canSave && onSheet && <button className="link" disabled={busy} onClick={onSheet}>새 시트로 만들기</button>}
      </div>
    </>
  )
}

function PreviewCard({ preview, saved, past, busy, onSave, onCancel, onContinue }: { preview: Preview; saved?: string; past: boolean; busy: boolean; onSave: () => void; onCancel: () => void; onContinue: () => void }) {
  const [checked, setChecked] = useState(false)
  const { stats, warnings } = preview
  return (
    <div className="card">
      <h2>{saved ? '새 파일로 저장했어요' : past ? '지난 미리보기' : '이렇게 바꿀게요'}</h2>
      {saved && <p>{saved}</p>}
      <ol>{preview.steps.map((s, i) => <li key={i}>{s.text}<small className={s.warn ? 'bad' : ''}>{s.effect}</small></li>)}</ol>
      {!past && !saved && (
        <>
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
        </>
      )}
      {saved && !past && (
        <>
          <div className="row">
            <button className="primary" onClick={() => void window.api.showSaved()}>폴더에서 보기</button>
            <button disabled={busy} onClick={onContinue}>이 파일로 이어서 하기</button>
          </div>
          <p className="fine">중요한 자료는 원본과 한 번 비교해 주세요.</p>
        </>
      )}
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
