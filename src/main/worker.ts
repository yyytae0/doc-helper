// 큰 엑셀 파일을 처리하는 동안 화면이 멈추지 않도록 별도 스레드에서 실행한다.
import { parentPort } from 'node:worker_threads'
import { csvToXlsx } from '../core/csv'
import { DOC_TYPES, readDocument } from '../core/document'
import { display, inspect, PlanError, run } from '../core/engine'
import { isEmpty } from '../core/values'
import { FileError, Workbook } from '../core/workbook'

const VIEW_ROWS = 200

async function load(bytes: Uint8Array, name: string, cMapDir: string) {
  if (DOC_TYPES.test(name)) {
    const doc = await readDocument(bytes, name, cMapDir)
    if (doc) return { doc }
  }
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    const locked = Buffer.from(bytes).includes(Buffer.from('EncryptedPackage', 'utf16le'))
    throw new FileError(locked ? '암호가 걸린 파일이에요. 엑셀에서 암호를 푼 사본을 만들어 다시 열어 주세요.' : '예전 엑셀 형식(.xls)이에요. 엑셀에서 “Excel 통합 문서(.xlsx)”로 다시 저장해 주세요.')
  }
  const data = /\.(csv|txt)$/i.test(name) ? await csvToXlsx(bytes) : bytes
  const book = await Workbook.load(data)
  return { bytes: data, sheets: book.sheets.map(({ name, hidden }) => ({ name, hidden })) }
}

async function view(bytes: Uint8Array, sheetName: string, headerRow?: number) {
  const book = await Workbook.load(bytes)
  await book.prepare(sheetName)
  const sheet = book.readSheet(sheetName)
  const info = inspect(book, sheet, headerRow)
  const rows = []
  for (let n = 1; n <= Math.min(sheet.lastRow, info.headerRow + VIEW_ROWS); n++) {
    const cells = sheet.rows.get(n)?.cells ?? []
    if (n > info.headerRow && !cells.some((c) => !isEmpty(c))) continue
    rows.push({ n, cells: Array.from({ length: sheet.width }, (_, c) => display(cells[c], book)) })
  }
  return { info, rows }
}

const tasks = { load, view, run }

parentPort!.on('message', async ({ id, task, args }: { id: number; task: keyof typeof tasks; args: never[] }) => {
  try {
    parentPort!.postMessage({ id, value: await (tasks[task] as (...a: never[]) => Promise<unknown>)(...args) })
  } catch (error) {
    const known = error instanceof PlanError || error instanceof FileError
    parentPort!.postMessage({ id, error: { kind: error instanceof PlanError ? 'plan' : error instanceof FileError ? 'file' : 'bug', message: known ? error.message : '파일을 처리하지 못했어요. 다시 저장한 뒤 시도해 주세요.' } })
  }
})
