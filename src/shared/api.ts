import type { Doc } from '../core/document'
import type { Answer, Fix, Preview, SheetInfo } from '../core/engine'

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

export type OpenedFile = OpenedTable | { kind: 'document'; id: number; name: string; doc: Doc }

export interface OpenedTable {
  kind: 'table'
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

export interface Message { role: 'user' | 'assistant'; content: string }

export type AskResult =
  /** 글은 onChatText로 이미 다 보냈다. notes는 덧붙일 주의 사항 */
  | { kind: 'text'; notes?: string[] }
  /** 문서에서 찾은 답. lines는 근거가 된 원문 줄 번호 */
  | { kind: 'found'; answer: string; lines: number[]; notes: string[] }
  | { kind: 'answer'; answerId: number; answer: Answer }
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
  closeFile(): Promise<Result<null>>
  /** 대화의 마지막 말에 답한다. 파일을 열었으면 보고 있는 시트와 제목 줄을 함께 보낸다. 글 문서면 null이다. */
  ask(messages: Message[], place: { sheet: string; headerRow: number } | null): Promise<Result<AskResult>>
  /** 질문의 답으로 나온 집계표를 새 시트로 저장할 수 있게 미리보기를 만든다. */
  answerToSheet(answerId: number): Promise<Result<AskResult>>
  forgetChat(): Promise<Result<null>>
  applyFixes(planId: number, fixes: Fix[]): Promise<Result<AskResult>>
  save(planId: number): Promise<Result<{ name: string } | null>>
  /** 글을 워드 파일로 저장하고 폴더에서 보여 준다. */
  saveText(text: string): Promise<Result<{ name: string } | null>>
  showSaved(): Promise<Result<null>>
  cancelAi(): Promise<Result<null>>
  copyText(text: string): Promise<Result<null>>
  onAiStatus(fn: (status: AiStatus) => void): () => void
  onInstallProgress(fn: (progress: { id: string; done: number; total: number; stage: 'copy' | 'start' | 'test' }) => void): () => void
  /** 긴 문서를 나눠 읽는 중일 때 몇 번째 부분인지 알린다. */
  onReading(fn: (step: { now: number; total: number }) => void): () => void
  onChatText(fn: (text: string) => void): () => void
}

/** 응답이 이보다 느리면 더 가벼운 모델을 권한다. */
export const SLOW_SECONDS = 60
