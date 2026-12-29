import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, session, shell } from 'electron'
import { AiError, LlamaServer } from '../ai/llama'
import { makePlan, unnamedDeletes, type Turn } from '../ai/planner'
import type { Fix, RunResult, SheetInfo } from '../core/engine'
import type { Operation } from '../core/plan'
import { CHAT_SYSTEM, PLAN_SYSTEM } from '../core/prompt'
import type { AiStatus, AskResult, Message, OpenedFile, Result, SheetView } from '../shared/api'
import { cleanPartial, findModel, install, isInstalled, modelPath, remove, setFolder, setupState } from './models'

const dev = !app.isPackaged && process.env.ELECTRON_RENDERER_URL

// 화면 쪽 네트워크 기능을 모두 끈다. AI 실행기와의 통신은 이 PC 안(127.0.0.1)에서만 한다.
// 인터넷은 사용자가 설치를 눌렀을 때 AI 파일을 받는 데만 쓴다(ai/download.ts).
for (const name of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability', 'disable-sync', 'no-pings']) app.commandLine.appendSwitch(name)
if (!dev) app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')

class UserError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

let window: BrowserWindow | undefined
const send = (channel: string, value: unknown) => window && !window.isDestroyed() && window.webContents.send(channel, value)

/** 시각과 오류 코드만 남긴다. 파일명, 셀 값, 요청 문장은 남기지 않는다. */
function log(event: string, code: string) {
  try {
    const file = join(app.getPath('userData'), 'app.log')
    if (existsSync(file) && statSync(file).size > 200_000) rmSync(file)
    appendFileSync(file, `${new Date().toISOString()} ${event} ${code}\n`)
  } catch { /* 기록하지 못해도 계속 쓴다 */ }
}

// ── 설정 ─────────────────────────────────────────────
interface Settings { modelId: string | null; speedSeconds: number | null }
const settingsFile = () => join(app.getPath('userData'), 'settings.json')
let settings: Settings = { modelId: null, speedSeconds: null }
function saveSettings(next: Partial<Settings>) {
  settings = { ...settings, ...next }
  writeFileSync(settingsFile(), JSON.stringify(settings))
}
const state = () => setupState(settings.modelId, settings.speedSeconds)

// ── AI 실행기 ────────────────────────────────────────
const engineDir = app.isPackaged ? join(process.resourcesPath, 'engine') : join(app.getAppPath(), 'vendor/engine', process.platform === 'win32' ? 'win-x64' : 'mac-arm64')
const ai = new LlamaServer(engineDir)
let status: AiStatus = { state: 'none' }
const setStatus = (next: AiStatus) => { status = next; send('ai-status', next) }
const pidFile = () => join(app.getPath('userData'), 'engine.pid')
ai.onExit = () => { log('ai', 'exit'); setStatus({ state: 'error', message: 'AI가 멈췄어요. 다시 시작해 주세요.' }) }

/** 앱이 강제로 꺼졌을 때 남은 실행기를 정리한다. 번호가 재사용됐을 수 있어 프로그램 이름도 확인한다. */
function killLeftover() {
  try {
    const pid = Number(readFileSync(pidFile(), 'utf8'))
    rmSync(pidFile(), { force: true })
    if (!pid) return
    const found = process.platform === 'win32'
      ? execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
      : execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' })
    if (found.includes('llama-server')) process.kill(pid)
  } catch { /* 남은 실행기가 없다 */ }
}

async function startAi(signal?: AbortSignal) {
  const model = findModel(settings.modelId ?? '')
  if (!model || !isInstalled(model)) return setStatus({ state: 'none' })
  setStatus({ state: 'loading' })
  try {
    await ai.start(modelPath(model), signal)
    if (ai.pid) writeFileSync(pidFile(), String(ai.pid))
    await ai.warmUp(PLAN_SYSTEM)
    setStatus({ state: 'ready' })
  } catch (error) {
    log('ai', error instanceof AiError ? error.code : 'unknown')
    setStatus({ state: 'error', message: error instanceof Error ? error.message : 'AI를 시작하지 못했어요.' })
    throw error
  }
}

/** 실제 업무와 비슷한 가상 요청으로 걸리는 시간을 잰다. */
async function speedTest(): Promise<number> {
  const info: SheetInfo = {
    sheet: '시험', headerRow: 1, rowCount: 120, notices: [],
    columns: [
      { name: '번호', kind: 'text', samples: ['0001', '0002', '0003'] }, { name: '이름', kind: 'text', samples: ['가가가', '나나나', '다다다'] },
      { name: '부서', kind: 'text', samples: ['총무', '원무'], choices: ['총무', '원무', '간호'] }, { name: '날짜', kind: 'date', samples: ['2026-01-01', '2026-01-02', '2026-01-03'] },
      { name: '금액', kind: 'number', samples: ['1000', '2000', '3000'] }
    ]
  }
  const start = performance.now()
  await makePlan(ai, info, '간호 부서만 남기고 날짜 최신순으로 정렬한 뒤 번호가 중복된 줄은 지워줘', async () => null)
  return (performance.now() - start) / 1000
}

// ── 엑셀 작업 스레드 ─────────────────────────────────
let worker: Worker | undefined
let nextJob = 0
const waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>()
function work<T>(task: string, ...args: unknown[]): Promise<T> {
  if (!worker) {
    const created = new Worker(join(import.meta.dirname, 'worker.js'))
    created.on('message', ({ id, value, error }) => {
      const job = waiting.get(id)
      waiting.delete(id)
      if (error) { log('excel', error.kind); job?.reject(new UserError(error.kind, error.message)) }
      else job?.resolve(value as never)
    })
    const fail = () => {
      if (worker !== created) return
      worker = undefined
      for (const job of waiting.values()) job.reject(new UserError('worker', '파일이 너무 크거나 복잡해서 처리하지 못했어요.'))
      waiting.clear()
    }
    created.on('error', fail)
    created.on('exit', fail)
    worker = created
  }
  return new Promise((resolve, reject) => {
    const id = ++nextJob
    waiting.set(id, { resolve, reject })
    worker!.postMessage({ id, task, args })
  })
}

// ── 열린 파일과 계획 ─────────────────────────────────
interface Source { id: number; path: string; name: string; bytes: Uint8Array; hash: string }
interface Plan { source: Source; sheet: string; headerRow: number; operations: Operation[]; bytes?: Uint8Array }
let source: Source | undefined
let nextId = 0
let plan: { id: number; data: Plan } | undefined
/** "그중 여자는?"처럼 이어지는 요청을 위해 지금 표에 대한 최근 요청을 기억한다. */
let turns: Turn[] = []
let answers = new Map<number, Plan>()
function forgetTable() { plan = undefined; turns = []; answers = new Map() }
let savedPath: string | undefined
let job: AbortController | undefined
const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const needSource = () => { if (!source) throw new UserError('file', '먼저 파일을 열어 주세요.'); return source }

async function open(path: string): Promise<OpenedFile> {
  if (!/\.(xlsx|xlsm|xls|csv|txt)$/i.test(path)) throw new UserError('type', '엑셀(.xlsx)이나 CSV 파일만 열 수 있어요.')
  if (statSync(path).size > 50 * 1024 * 1024) throw new UserError('size', '50MB보다 큰 파일은 열 수 없어요.')
  let raw: Uint8Array
  try { raw = new Uint8Array(await readFile(path)) } catch { throw new UserError('read', '파일을 읽을 수 없어요. 다른 프로그램에서 쓰고 있다면 닫고 다시 시도해 주세요.') }
  const name = basename(path)
  const loaded = await work<{ bytes: Uint8Array; sheets: OpenedFile['sheets'] }>('load', raw, name)
  const first = loaded.sheets.find((s) => !s.hidden) ?? loaded.sheets[0]
  const view = await work<SheetView>('view', loaded.bytes, first.name)
  source = { id: ++nextId, path, name, bytes: loaded.bytes, hash: hashOf(raw) }
  forgetTable()
  return { id: source.id, name, sheets: loaded.sheets, view }
}

const runPlan = (p: Plan, fixes: Fix[], asking = false) => work<RunResult>('run', p.source.bytes, p.sheet, p.headerRow, p.operations, fixes, asking)
function present(data: Plan, result: RunResult): AskResult {
  const id = ++nextId
  if (result.kind === 'answer') {
    answers.set(id, data)
    return { ...result, answerId: id }
  }
  plan = { id, data: { ...data, ...(result.kind === 'ok' && { bytes: result.bytes }) } }
  return result.kind === 'ok' ? { kind: 'preview', planId: id, preview: result.preview } : { ...result, planId: id }
}

/** 엑셀과 상관없는 글을 써서 화면으로 흘려보낸다. */
async function write(messages: Message[], signal: AbortSignal): Promise<AskResult> {
  // 최근 대화만 보낸다. 대략 글자 수로 AI가 읽을 수 있는 양을 넘지 않게 한다.
  const recent: Message[] = []
  let size = 0
  for (const m of messages.slice().reverse()) {
    size += m.content.length
    if (recent.length && size > 5000) break
    recent.unshift(m)
  }
  while (recent[0]?.role === 'assistant') recent.shift()
  await ai.stream([{ role: 'system', content: CHAT_SYSTEM }, ...recent], (text) => send('chat-text', text), signal)
  return { kind: 'text' }
}

function stamp() {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function beginJob() {
  job?.abort()
  job = new AbortController()
  return job.signal
}

// ── 화면에서 부르는 기능 ─────────────────────────────
const handlers: Record<string, (...args: never[]) => Promise<unknown>> = {
  setup: state,
  async chooseModelFolder() {
    const picked = await dialog.showOpenDialog(window!, { title: 'AI 파일이 있는 폴더 고르기', properties: ['openDirectory'] })
    if (picked.filePaths[0]) setFolder(picked.filePaths[0])
    return state()
  },
  async installModel(id: string) {
    const model = findModel(id)
    if (!model) throw new UserError('model', 'AI를 찾을 수 없어요.')
    if ((await state()).models.find((m) => m.id === id)?.blocked) throw new UserError('model', '이 컴퓨터에는 설치할 수 없어요.')
    const signal = beginJob()
    const report = (stage: string, done = model.size) => send('install-progress', { id, stage, done, total: model.size })
    try {
      report('copy', 0)
      await install(model, (done) => report('copy', done), signal)
    } catch (error) {
      log('install', signal.aborted ? 'cancel' : 'fail')
      throw new UserError(signal.aborted ? 'cancel' : 'install', (error as Error).message)
    }
    saveSettings({ modelId: id, speedSeconds: null })
    report('start')
    await startAi(signal)
    report('test')
    saveSettings({ speedSeconds: await speedTest() })
    return state()
  },
  async cancelInstall() { job?.abort(); return null },
  async removeModel(id: string) {
    const model = findModel(id)
    if (!model) return state()
    if (settings.modelId === id) {
      await ai.stop()
      saveSettings({ modelId: null, speedSeconds: null })
      setStatus({ state: 'none' })
    }
    await remove(model)
    return state()
  },
  async aiStatus() { return status },
  async restartAi() { await startAi(); return null },

  async openFile() {
    const picked = await dialog.showOpenDialog(window!, { title: '엑셀 파일 고르기', properties: ['openFile'], filters: [{ name: '엑셀, CSV', extensions: ['xlsx', 'xlsm', 'xls', 'csv'] }] })
    return picked.filePaths[0] ? open(picked.filePaths[0]) : null
  },
  openPath: (path: string) => open(path),
  async openSaved() {
    if (!savedPath) throw new UserError('file', '저장한 파일을 찾을 수 없어요.')
    return open(savedPath)
  },
  async closeFile() { source = undefined; forgetTable(); return null },
  async forgetChat() { forgetTable(); return null },
  readSheet: (sheet: string, headerRow?: number) => { forgetTable(); return work('view', needSource().bytes, sheet, headerRow) },

  async ask(messages: Message[], place: { sheet: string; headerRow: number } | null): Promise<AskResult> {
    if (status.state !== 'ready') throw new UserError('ai', 'AI가 아직 준비되지 않았어요. 잠시 뒤 다시 시도해 주세요.')
    const request = messages.at(-1)?.content.trim() ?? ''
    if (!request) throw new UserError('request', '요청을 적어 주세요.')
    if (request.length > 6000) throw new UserError('long', '글이 너무 길어요. 6,000자 안으로 나눠서 넣어 주세요.')
    const signal = beginJob()
    // 긴 글을 붙여 넣었다면 표에 대한 요청이 아니라 다듬거나 요약할 글이다.
    if (!place || request.length > 1000) return write(messages, signal)

    const current = needSource()
    const { info } = await work<SheetView>('view', current.bytes, place.sheet, place.headerRow)
    const draft: Plan = { source: current, ...place, operations: [] }
    const { reply, result } = await makePlan(ai, info, request, async (r) => (r.operations.length ? runPlan({ ...draft, operations: r.operations }, [], r.status === 'answer') : null), signal, undefined, turns)
    if (reply.status === 'write') return write(messages, signal)
    if (reply.status !== 'medical' && reply.status !== 'unsupported') turns = [...turns, { request, json: JSON.stringify(reply) }].slice(-3)
    if (!result) {
      const status = reply.status === 'medical' || reply.status === 'unsupported' ? reply.status : 'ask'
      const fallback = { ask: '어떤 열을 어떻게 바꿀지 조금 더 자세히 적어 주세요.', unsupported: '이 프로그램으로는 할 수 없는 작업이에요.', medical: '' }[status]
      const message = status === 'medical' ? '진단, 약, 환자 상태 같은 진료 판단은 도와드릴 수 없어요. 담당 의료진에게 확인해 주세요.' : reply.message || fallback
      return { kind: 'message', status, message }
    }
    const unnamed = unnamedDeletes(request, reply.operations)
    if (result.kind === 'ok' && unnamed.length) result.preview.warnings.unshift(`요청에 이름이 없던 ${unnamed.map((n) => `‘${n}’`).join(', ')} 열도 지워요. 맞는지 확인해 주세요.`)
    return present({ ...draft, operations: reply.operations }, result)
  },
  async answerToSheet(answerId: number) {
    const data = answers.get(answerId)
    if (!data) throw new UserError('plan', '파일이나 시트가 바뀌었어요. 다시 물어봐 주세요.')
    return present(data, await runPlan(data, []))
  },
  async applyFixes(planId: number, fixes: Fix[]) {
    if (plan?.id !== planId) throw new UserError('plan', '계획이 바뀌었어요. 다시 요청해 주세요.')
    return present(plan.data, await runPlan(plan.data, fixes))
  },
  async save(planId: number) {
    if (plan?.id !== planId || !plan.data.bytes) throw new UserError('plan', '저장할 결과가 없어요. 다시 요청해 주세요.')
    const { source: from, bytes } = plan.data
    let now: string | undefined
    try { now = hashOf(await readFile(from.path)) } catch { /* 원본이 옮겨졌거나 USB가 빠졌다 */ }
    if (now !== from.hash) throw new UserError('changed', '파일을 연 뒤에 원본이 바뀌었거나 사라졌어요. 원본을 다시 열고 요청해 주세요.')
    const ext = /\.xlsm$/i.test(from.name) ? '.xlsm' : '.xlsx'
    const name = `${basename(from.name, extname(from.name)).replace(/_정리_\d{8}_\d{6}$/, '')}_정리_${stamp()}${ext}`
    let target = join(dirname(from.path), name)
    try {
      await writeFile(target, bytes, { flag: 'wx' }) // 같은 이름이 있으면 덮어쓰지 않는다
    } catch {
      const picked = await dialog.showSaveDialog(window!, { title: '저장할 위치 고르기', defaultPath: join(app.getPath('documents'), name), filters: [{ name: '엑셀', extensions: [ext.slice(1)] }] })
      if (!picked.filePath) return null
      if (picked.filePath === from.path) throw new UserError('overwrite', '원본 파일에는 덮어쓸 수 없어요. 다른 이름을 써 주세요.')
      target = picked.filePath
      await writeFile(target, bytes)
    }
    savedPath = target
    log('save', 'ok')
    return { name: basename(target) }
  },
  async showSaved() { if (savedPath) shell.showItemInFolder(savedPath); return null },

  async cancelAi() { job?.abort(); return null },
  async copyText(text: string) { clipboard.writeText(text); return null }
}

for (const [name, handler] of Object.entries(handlers)) {
  ipcMain.handle(name, async (event, ...args): Promise<Result<unknown>> => {
    if (event.senderFrame !== window?.webContents.mainFrame) return { ok: false, code: 'frame', message: '허용되지 않은 요청이에요.' }
    try {
      return { ok: true, value: await handler(...(args as never[])) }
    } catch (error) {
      const known = error instanceof UserError || error instanceof AiError
      if (!known) log(name, 'unexpected')
      return { ok: false, code: known ? error.code : 'unexpected', message: known ? error.message : '요청을 이해하지 못했어요. 조금 더 간단하게 나눠서 적어 주세요.' }
    }
  })
}

// ── 창 ───────────────────────────────────────────────
function createWindow() {
  window = new BrowserWindow({
    width: 1240, height: 840, minWidth: 900, minHeight: 640, show: false, backgroundColor: '#F4F6F8', title: '문서도우미',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false,
      spellcheck: false // Windows에서 맞춤법 사전을 인터넷으로 내려받는 기능을 끈다
    }
  })
  window.once('ready-to-show', () => window?.show())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  if (dev) void window.loadURL(dev)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus() })
  app.on('window-all-closed', () => app.quit())
  let stopping = false
  app.on('before-quit', (event) => {
    if (stopping) return
    event.preventDefault()
    stopping = true
    job?.abort()
    void ai.stop().finally(() => { rmSync(pidFile(), { force: true }); app.quit() })
  })
  void app.whenReady().then(async () => {
    mkdirSync(app.getPath('userData'), { recursive: true })
    try { settings = { ...settings, ...JSON.parse(readFileSync(settingsFile(), 'utf8')) } } catch { /* 첫 실행 */ }
    session.defaultSession.webRequest.onBeforeRequest((details, done) => {
      const local = /^(file|devtools|data|blob):/.test(details.url) || (dev && /^(https?|ws):\/\/(localhost|127\.0\.0\.1)[:/]/.test(details.url))
      done({ cancel: !local })
    })
    session.defaultSession.setPermissionRequestHandler((_, __, done) => done(false))
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null)
    killLeftover()
    await cleanPartial()
    createWindow()
    await startAi().catch(() => undefined)
  })
}
