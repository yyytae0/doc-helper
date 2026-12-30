import { useEffect, useRef } from 'react'
import type { Doc } from '../core/document'

/** 읽은 글을 원문 순서대로 보여 주고, 답의 근거가 된 줄을 칠한다. */
export function Paper({ doc, marked }: { doc: Doc; marked: number[] }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const line = box.current?.querySelector<HTMLElement>(`[data-line="${marked[0]}"]`)
    // scrollIntoView는 바깥 영역까지 움직일 수 있어 이 상자만 직접 움직인다.
    if (line && box.current) box.current.scrollTop = line.offsetTop - box.current.clientHeight / 3
  }, [marked])
  return (
    <>
      {doc.notices.map((n) => <p key={n} className="note warn small">{n}</p>)}
      <div className="paper" ref={box} tabIndex={0} aria-label="문서 내용">
        {doc.lines.map((l, i) => (
          <div key={i}>
            {l.page && l.page !== doc.lines[i - 1]?.page && <small className="page-no">{l.page}쪽</small>}
            <p data-line={i} className={marked.includes(i) ? 'changed' : ''}>{l.text}</p>
          </div>
        ))}
      </div>
      <p className="fine">글자만 뽑아서 보여 드려요. 그림과 모양은 원본에서 확인하세요.</p>
    </>
  )
}
