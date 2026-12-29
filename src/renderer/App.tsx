import { useCallback, useEffect, useState } from 'react'
import type { AiStatus, Result, SetupState } from '../shared/api'
import { Chat } from './Chat'
import { Excel } from './Excel'
import { Setup } from './Setup'

export async function unwrap<T>(promise: Promise<Result<T>>): Promise<T> {
  const result = await promise
  if (!result.ok) throw Object.assign(new Error(result.message), { code: result.code })
  return result.value
}

type Tab = 'excel' | 'chat' | 'setup'
const TABS: [Tab, string][] = [['excel', '엑셀 정리'], ['chat', '문서 도움'], ['setup', 'AI 설정']]

export function App() {
  const [setup, setSetup] = useState<SetupState>()
  const [status, setStatus] = useState<AiStatus>({ state: 'none' })
  const [tab, setTab] = useState<Tab>('excel')
  const [failure, setFailure] = useState('')

  useEffect(() => {
    const off = window.api.onAiStatus(setStatus)
    unwrap(window.api.setup()).then(setSetup, (e: Error) => setFailure(e.message))
    unwrap(window.api.aiStatus()).then(setStatus, () => undefined)
    return off
  }, [])

  const restart = useCallback(() => { window.api.restartAi().catch(() => undefined) }, [])

  if (failure) return <main className="center"><p role="alert">{failure}</p></main>
  if (!setup) return <main className="center"><p>준비하고 있어요…</p></main>
  if (!setup.models.some((m) => m.installed && m.id === setup.currentId)) {
    return <main className="page"><Setup setup={setup} onChange={setSetup} first /></main>
  }
  return (
    <>
      <header className="top">
        <strong className="brand">문서도우미</strong>
        <nav aria-label="화면 이동">
          {TABS.map(([id, label]) => <button key={id} className="tab" aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{label}</button>)}
        </nav>
        <Status status={status} onRestart={restart} />
      </header>
      {/* 화면을 옮겨도 작업 중인 내용이 사라지지 않도록 숨기기만 한다. */}
      <main hidden={tab !== 'excel'} className="page wide"><Excel ready={status.state === 'ready'} /></main>
      <main hidden={tab !== 'chat'} className="page"><Chat ready={status.state === 'ready'} /></main>
      {tab === 'setup' && <main className="page"><Setup setup={setup} onChange={setSetup} /></main>}
    </>
  )
}

function Status({ status, onRestart }: { status: AiStatus; onRestart: () => void }) {
  const text = { none: 'AI 없음', loading: 'AI 준비 중… 1~2분 걸릴 수 있어요', ready: 'AI 준비됨 · 입력한 내용은 이 컴퓨터에만 있어요', error: 'AI가 멈췄어요' }[status.state]
  return (
    <div className={`status ${status.state}`} role="status">
      <span className="dot" aria-hidden />{text}
      {status.state === 'error' && <button className="link" onClick={onRestart} title={status.message}>다시 시작</button>}
    </div>
  )
}
