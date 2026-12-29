import { useEffect, useRef, useState } from 'react'
import { unwrap } from './App'

interface Item { role: 'user' | 'assistant'; content: string }
const STARTERS = ['회의 안내문 써줘. 날짜와 장소는 비워두고', '아래 문장을 공손하게 다듬어줘:\n', '아래 글을 세 줄로 요약해줘:\n', '엑셀에서 빈칸이 아닌 칸만 세는 수식 알려줘']

export function Chat({ ready }: { ready: boolean }) {
  const [items, setItems] = useState<Item[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => window.api.onChatText((text) => setItems((old) => {
    const last = old.at(-1)
    return last?.role === 'assistant' ? [...old.slice(0, -1), { ...last, content: last.content + text }] : old
  })), [])
  useEffect(() => { void end.current?.scrollIntoView({ block: 'end' }) }, [items])

  async function ask() {
    const content = draft.trim()
    if (!content || busy || !ready) return
    const history = [...items.filter((i) => i.content), { role: 'user' as const, content }]
    setItems([...history, { role: 'assistant', content: '' }])
    setDraft('')
    setError('')
    setBusy(true)
    try { await unwrap(window.api.chat(history)) } catch (e) {
      if ((e as { code?: string }).code !== 'cancel') { setError((e as Error).message); setDraft(content) }
      setItems((old) => (old.at(-1)?.content === '' ? old.slice(0, -1) : old))
    }
    setBusy(false)
  }

  return (
    <section className="chat">
      <div className="log">
        {!items.length && (
          <div className="empty">
            <h1>무엇을 써 드릴까요?</h1>
            <p className="muted">안내문 쓰기, 문장 다듬기, 요약, 엑셀 수식 질문을 할 수 있어요. 앱을 닫으면 대화가 사라져요.</p>
            <div className="chips">{STARTERS.map((s) => <button key={s} onClick={() => { setDraft(s); input.current?.focus() }}>{s.trim().replace(/:$/, '')}</button>)}</div>
          </div>
        )}
        {items.map((item, i) => (
          <article key={i} className={item.role}>
            <span className="sr">{item.role === 'user' ? '나' : 'AI'}</span>
            <p>{item.content || '쓰고 있어요…'}</p>
            {item.role === 'assistant' && item.content && !(busy && i === items.length - 1) && <button className="link" onClick={() => void window.api.copyText(item.content)}>복사</button>}
          </article>
        ))}
        <div ref={end} />
      </div>
      {error && <p className="note bad" role="alert">{error}</p>}
      <form className="ask" onSubmit={(e) => { e.preventDefault(); void ask() }}>
        <textarea ref={input} rows={3} value={draft} maxLength={6000} aria-label="질문" placeholder="여기에 적어 주세요. 줄을 바꾸려면 Shift+Enter"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask() } }} />
        {busy ? <button type="button" onClick={() => void window.api.cancelAi()}>멈추기</button> : <button className="primary" disabled={!ready || !draft.trim()}>보내기</button>}
      </form>
      <p className="fine">AI가 틀릴 수 있어요. 진료 판단에는 쓰지 마세요. {items.length > 0 && !busy && <button className="link" onClick={() => setItems([])}>대화 지우기</button>}</p>
    </section>
  )
}
