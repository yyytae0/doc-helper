import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, readdir, rename, rm, statfs } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { app } from 'electron'
import { download } from '../ai/download'
import catalog from '../../resources/catalog.json'
import type { ModelView, SetupState } from '../shared/api'

export type Model = (typeof catalog.models)[number]
export const models: Model[] = catalog.models
export const findModel = (id: string) => models.find((m) => m.id === id)

const GB = 1024 ** 3
const dir = () => join(app.getPath('userData'), 'models')
export const modelPath = (model: Model) => join(dir(), model.file)
const sizeOf = (path: string) => { try { return statSync(path).size } catch { return -1 } }
export const isInstalled = (model: Model) => sizeOf(modelPath(model)) === model.size

let chosen: string | undefined
export const setFolder = (path: string) => (chosen = path)

/** USB 드라이브와 설치 파일 옆에서 모델 폴더를 찾는다. */
function folders(): string[] {
  const roots: string[] = []
  if (chosen) roots.push(chosen)
  if (!app.isPackaged) roots.push(join(app.getAppPath(), 'vendor'))
  if (process.platform === 'win32') for (let c = 67; c <= 90; c++) roots.push(`${String.fromCharCode(c)}:\\`)
  else try { roots.push(...readdirSync('/Volumes').map((v) => join('/Volumes', v))) } catch { /* 볼 수 없는 위치 */ }
  // USB 폴더 이름이 바뀌어도 찾도록 한 단계 아래 폴더까지 본다.
  return roots.flatMap((root) => {
    let below: string[] = []
    try { below = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).slice(0, 200).map((d) => join(root, d.name)) } catch { /* 없는 드라이브 */ }
    return [root, ...below, ...below.map((d) => join(d, 'models'))]
  })
}
const findSource = (model: Model) => folders().map((f) => join(f, model.file)).find((p) => sizeOf(p) === model.size) ?? null

export async function setupState(currentId: string | null, speedSeconds: number | null): Promise<SetupState> {
  await mkdir(dir(), { recursive: true })
  // 운영체제가 쓰는 몫이 빠져 15.7GB처럼 보이므로 반올림한다.
  const memoryGB = Math.round(totalmem() / GB)
  const disk = await statfs(dir())
  const free = disk.bavail * disk.bsize
  const best = models.filter((m) => memoryGB >= m.recommendedMemoryGB).sort((a, b) => b.recommendedMemoryGB - a.recommendedMemoryGB)[0]
  const views = models.map((m): ModelView => {
    const installed = isInstalled(m)
    const noRoom = !installed && free < m.size + 2 * GB
    return {
      id: m.id, label: m.label, description: m.description, modelName: m.modelName, size: m.size, installed,
      source: installed ? null : findSource(m),
      recommended: m === best,
      blocked: memoryGB < m.minMemoryGB ? `메모리가 ${m.minMemoryGB}GB 이상 필요해요.` : noRoom ? `저장 공간이 ${Math.ceil(m.size / GB + 2)}GB 이상 필요해요.` : null,
      caution: memoryGB < m.recommendedMemoryGB ? '이 컴퓨터에서는 느리거나 다른 프로그램이 버벅일 수 있어요.' : null
    }
  })
  return {
    computer: { memoryGB, cpu: cpus()[0]?.model.trim() ?? '', freeDiskGB: Math.floor(free / GB) },
    models: views, currentId, speedSeconds, tooWeak: !best
  }
}

/** USB에 파일이 있으면 복사하고, 없으면 인터넷에서 받는다. 해시가 맞을 때만 정식 이름으로 바꾼다. */
export async function install(model: Model, onProgress: (done: number) => void, signal: AbortSignal) {
  if (isInstalled(model)) return
  const source = findSource(model)
  await cleanPartial()
  if (!source) {
    for (const other of models) if (other !== model) await rm(`${modelPath(other)}.download`, { force: true })
    return download({ url: model.url, target: modelPath(model), size: model.size, sha256: model.sha256 }, onProgress, signal)
  }
  const part = `${modelPath(model)}.part`
  const hash = createHash('sha256')
  let done = 0
  let last = 0
  try {
    await pipeline(
      createReadStream(source, { highWaterMark: 4 * 1024 * 1024 }),
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          hash.update(chunk)
          done += chunk.length
          if (Date.now() - last > 200) onProgress(done), (last = Date.now())
          yield chunk
        }
      },
      createWriteStream(part),
      { signal }
    )
  } catch (error) {
    await rm(part, { force: true })
    if (signal.aborted) throw new Error('취소했어요.')
    throw new Error((error as NodeJS.ErrnoException).code === 'ENOSPC' ? '저장 공간이 부족해요.' : 'AI 파일을 복사하지 못했어요. USB 연결을 확인해 주세요.')
  }
  if (hash.digest('hex') !== model.sha256) {
    await rm(part, { force: true })
    throw new Error('AI 파일이 손상되었어요. USB의 파일을 다시 받아야 해요.')
  }
  await rename(part, modelPath(model))
}

export async function cleanPartial() {
  if (!existsSync(dir())) return
  for (const file of await readdir(dir())) if (file.endsWith('.part')) await rm(join(dir(), file), { force: true })
}

export const remove = (model: Model) => rm(modelPath(model), { force: true })
