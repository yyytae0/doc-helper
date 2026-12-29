import type { Fix, Preview, SheetInfo } from '../core/engine'

export interface ModelView {
  id: string
  label: string
  description: string
  modelName: string
  size: number
  installed: boolean
  /** 옮길 파일을 찾은 위치. 없으면 null */
  source: string | null
  recommended: boolean
  /** 고를 수 없거나 주의할 이유 */
  blocked: string | null
  caution: string | null
}

export interface SetupState {
  computer: { memoryGB: number; cpu: string; freeDiskGB: number }
  models: ModelView[]
  currentId: string | null
  speedSeconds: number | null
  /** 모든 모델이 이 컴퓨터에 맞지 않을 때의 안내 */
  tooWeak: boolean
}

export type AiStatus = { state: 'none' } | { state: 'loading' } | { state: 'ready' } | { state: 'error'; message: string }

export interface OpenedFile {
  id: number
  name: string
  sheets: { name: string; hidden: boolean }[]
  view: SheetView
}

export interface SheetView {
  info: SheetInfo
  /** 화면에 보여 줄 앞부분. n은 엑셀 행 번호 */
  rows: { n: number; cells: string[] }[]
}

export type PlanResult =
  | { kind: 'preview'; planId: number; preview: Preview }
  | { kind: 'blocked'; planId: number; reason: string; fixes: { id: Fix; label: string }[] }
  | { kind: 'message'; status: 'ask' | 'unsupported' | 'medical'; message: string }

export type Result<T> = { ok: true; value: T } | { ok: false; code: string; message: string }

export interface Api {
  setup(): Promise<Result<SetupState>>
  chooseModelFolder(): Promise<Result<SetupState>>
  installModel(id: string): Promise<Result<SetupState>>
  cancelInstall(): Promise<Result<null>>
  removeModel(id: string): Promise<Result<SetupState>>
  aiStatus(): Promise<Result<AiStatus>>
  restartAi(): Promise<Result<null>>
  openFile(): Promise<Result<OpenedFile | null>>
  openDropped(file: File): Promise<Result<OpenedFile>>
  openSaved(): Promise<Result<OpenedFile>>
  readSheet(sheet: string, headerRow?: number): Promise<Result<SheetView>>
  plan(sheet: string, headerRow: number, request: string): Promise<Result<PlanResult>>
  applyFixes(planId: number, fixes: Fix[]): Promise<Result<PlanResult>>
  save(planId: number): Promise<Result<{ name: string } | null>>
  showSaved(): Promise<Result<null>>
  chat(messages: { role: 'user' | 'assistant'; content: string }[]): Promise<Result<null>>
  cancelAi(): Promise<Result<null>>
  copyText(text: string): Promise<Result<null>>
  onAiStatus(fn: (status: AiStatus) => void): () => void
  onInstallProgress(fn: (progress: { id: string; done: number; total: number; stage: 'copy' | 'start' | 'test' }) => void): () => void
  onChatText(fn: (text: string) => void): () => void
}

/** 응답이 이보다 느리면 더 가벼운 모델을 권한다. */
export const SLOW_SECONDS = 60
