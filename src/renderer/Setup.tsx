import { useEffect, useState } from 'react'
import { SLOW_SECONDS, type SetupState } from '../shared/api'
import { unwrap } from './App'

const gb = (n: number) => `${(n / 1e9).toFixed(1)}GB`

export function Setup({ setup, onChange, first }: { setup: SetupState; onChange: (s: SetupState) => void; first?: boolean }) {
  const recommended = setup.models.find((m) => m.recommended && !m.blocked) ?? setup.models.find((m) => !m.blocked)
  const [picked, setPicked] = useState(setup.currentId ?? recommended?.id ?? '')
  const [progress, setProgress] = useState<{ stage: string; done: number; total: number }>()
  const [error, setError] = useState('')
  const model = setup.models.find((m) => m.id === picked)
  const current = setup.models.find((m) => m.id === setup.currentId)
  const lighter = current && setup.models.find((m) => m.size < current.size && !m.blocked)

  useEffect(() => window.api.onInstallProgress(setProgress), [])

  async function act(run: () => Promise<SetupState>) {
    setError('')
    try { onChange(await run()) } catch (e) {
      if ((e as { code?: string }).code !== 'cancel') setError((e as Error).message)
    } finally { setProgress(undefined) }
  }
  const install = () => act(async () => { setProgress({ stage: 'copy', done: 0, total: 1 }); return unwrap(window.api.installModel(picked)) })

  return (
    <section className="setup">
      <h1>{first ? '이 컴퓨터에 맞는 AI를 골라 주세요' : 'AI 설정'}</h1>
      <p className="muted">메모리 {setup.computer.memoryGB}GB · {setup.computer.cpu} · 남은 저장 공간 {setup.computer.freeDiskGB}GB</p>
      {setup.tooWeak && <p className="note warn">이 컴퓨터는 메모리가 부족해서 AI를 쓰기 어려워요. 다른 컴퓨터에 설치하는 것을 권해요.</p>}
      {!first && setup.speedSeconds !== null && (
        <p className={`note ${setup.speedSeconds > SLOW_SECONDS ? 'warn' : ''}`}>
          이 컴퓨터에서는 요청 하나에 약 {Math.max(1, Math.round(setup.speedSeconds))}초가 걸려요.
          {setup.speedSeconds > SLOW_SECONDS && (lighter ? ` 느린 편이라 ‘${lighter.label}’을 권해요.` : ' 많이 느려요. 다른 컴퓨터에서 쓰는 것을 권해요.')}
        </p>
      )}

      <fieldset disabled={!!progress} className="models">
        <legend className="sr">AI 종류</legend>
        {setup.models.map((m) => (
          <label key={m.id} className={`model ${picked === m.id ? 'on' : ''} ${m.blocked ? 'off' : ''}`}>
            <input type="radio" name="model" checked={picked === m.id} disabled={!!m.blocked} onChange={() => setPicked(m.id)} />
            <span>
              <b>{m.label}</b>
              {m.recommended && <em className="tag">추천</em>}
              {m.id === setup.currentId && <em className="tag plain">사용 중</em>}
              <br />{m.description}
              <small>{m.modelName} · {gb(m.size)}{m.installed ? ' · 설치됨' : m.source ? ' · USB에서 설치 파일을 찾았어요' : ' · 인터넷에서 받아요'}</small>
              {(m.blocked ?? m.caution) && <small className="bad">{m.blocked ?? m.caution}</small>}
            </span>
            {m.installed && m.id !== setup.currentId && (
              <button className="link" onClick={(e) => { e.preventDefault(); void act(() => unwrap(window.api.removeModel(m.id))) }}>지우기</button>
            )}
          </label>
        ))}
      </fieldset>

      {model && !model.installed && !model.source && <p className="muted">AI 파일을 받을 때만 인터넷을 써요. 엑셀 내용이나 요청은 보내지 않아요.</p>}
      {error && <p className="note bad" role="alert">{error}</p>}
      {progress ? (
        <div className="progress" role="status">
          <p>{progress.stage === 'copy' ? `${model?.source ? 'AI를 복사하고 있어요' : 'AI를 내려받고 있어요. 시간이 걸려도 창을 닫지 마세요'}. ${gb(progress.done)} / ${gb(progress.total)}` : progress.stage === 'start' ? 'AI를 켜고 있어요. 1~2분 걸릴 수 있어요.' : '이 컴퓨터에서 얼마나 빠른지 재고 있어요.'}</p>
          <progress {...(progress.stage === 'copy' && { value: progress.done, max: progress.total })} />
          {progress.stage === 'copy' && <button onClick={() => void window.api.cancelInstall()}>취소</button>}
        </div>
      ) : (
        <div className="row">
          <button className="primary" disabled={!model || !!model.blocked || picked === setup.currentId} onClick={install}>
            {model?.installed ? '이 AI로 바꾸기' : model?.source ? '설치하기' : `인터넷에서 받아 설치하기${model ? ` (${gb(model.size)})` : ''}`}
          </button>
          {setup.models.some((m) => !m.installed) && <button onClick={() => void act(() => unwrap(window.api.chooseModelFolder()))}>USB 폴더 직접 고르기</button>}
          {first && <button onClick={() => void act(() => unwrap(window.api.setup()))}>USB 다시 찾기</button>}
        </div>
      )}
    </section>
  )
}
