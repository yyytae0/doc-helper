import { createHash } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import tls from 'node:tls'

export interface Download {
  url: string
  target: string
  size: number
  sha256: string
}

const sizeOf = (path: string) => { try { return statSync(path).size } catch { return 0 } }

/** 병원 보안 장비가 자체 인증서를 쓰는 경우를 위해 운영체제가 믿는 인증서도 함께 쓴다. */
function trustSystem() {
  try { tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])]) } catch { /* 지원하지 않는 버전 */ }
}

/**
 * 파일을 내려받는다. 끊기면 받은 곳부터 이어받고, 끝까지 받은 뒤 해시가 맞을 때만 정식 이름으로 바꾼다.
 * 요청에는 파일 주소 외에 어떤 정보도 넣지 않는다.
 */
export async function download(file: Download, onProgress: (done: number) => void, signal: AbortSignal, retryDelay = 3000): Promise<void> {
  trustSystem()
  const part = `${file.target}.download`
  if (sizeOf(part) > file.size) await rm(part, { force: true })
  for (let failures = 0; sizeOf(part) < file.size; ) {
    const from = sizeOf(part)
    try {
      await fetchPart(file, part, from, onProgress, signal)
    } catch (error) {
      if (signal.aborted) throw new Error('취소했어요. 다시 설치하면 이어서 받아요.')
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw new Error('저장 공간이 부족해요.')
      // 조금이라도 받았으면 연결이 살아 있는 것이므로 다시 센다.
      failures = sizeOf(part) > from ? 1 : failures + 1
      if (failures >= 5) throw new Error('인터넷에서 AI 파일을 받지 못했어요. 연결을 확인하고 다시 시도해 주세요. 이어서 받아요. 병원에서 막아 둔 경우에는 USB로 설치해 주세요.')
      await new Promise((r) => setTimeout(r, retryDelay))
    }
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(part, { highWaterMark: 4 * 1024 * 1024, signal })) hash.update(chunk)
  if (hash.digest('hex') !== file.sha256) {
    await rm(part, { force: true })
    throw new Error('받은 파일이 손상되었어요. 다시 시도해 주세요.')
  }
  await rename(part, file.target)
}

async function fetchPart(file: Download, part: string, from: number, onProgress: (done: number) => void, signal: AbortSignal) {
  // 1분 동안 아무것도 오지 않으면 끊고 다시 연결한다.
  const stall = new AbortController()
  let timer = setTimeout(() => stall.abort(), 60_000)
  const response = await fetch(file.url, { headers: from ? { range: `bytes=${from}-` } : {}, signal: AbortSignal.any([signal, stall.signal]) }).catch((e) => { clearTimeout(timer); throw e })
  const resumed = response.status === 206
  if (!response.ok || !response.body) { clearTimeout(timer); throw new Error(`HTTP ${response.status}`) }
  const out = await open(part, resumed ? 'a' : 'w')
  let done = resumed ? from : 0
  let last = 0
  try {
    for await (const chunk of response.body) {
      clearTimeout(timer)
      timer = setTimeout(() => stall.abort(), 60_000)
      done += chunk.length
      if (done > file.size) throw new Error('파일 크기가 다릅니다')
      await out.write(chunk)
      if (Date.now() - last > 200) { onProgress(done); last = Date.now() }
    }
  } finally {
    clearTimeout(timer)
    await out.close()
  }
}
