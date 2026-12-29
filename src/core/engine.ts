import { COLORS, describe, metricName, type Condition, type Operation } from './plan'
import {
  dateSerial, isEmpty, kindOf, numeric, parseDateText, parseNumberText, text, ymdToSerial, type Cell, type Kind, type Value
} from './values'
import { FileError, newCell, Workbook, type SheetData, type SheetRow } from './workbook'
import { colName } from './xml'

/** 계획을 그대로 실행할 수 없을 때. 메시지는 사용자와 AI 모두에게 보여 준다. */
export class PlanError extends Error {}

export type Fix = 'freezeFormulas' | 'unmerge' | 'dropComments'

export interface Column {
  name: string
  /** 원래 열 번호. 새 열은 -1 */
  src: number
  header: Cell | undefined
}

interface DataRow {
  src: number | null
  tag: string
  cells: (Cell | undefined)[]
}

interface Table {
  columns: Column[]
  rows: DataRow[]
}

export interface ColumnInfo {
  name: string
  kind: Kind
  samples: string[]
  /** 값 종류가 적은 열은 전체 목록을 알려 준다 */
  choices?: string[]
}

export interface SheetInfo {
  sheet: string
  headerRow: number
  rowCount: number
  columns: ColumnInfo[]
  notices: string[]
}

export interface PreviewCell {
  t: string
  changed?: boolean
  fill?: string
}

export interface PreviewTable {
  title: string
  isNew: boolean
  columns: { name: string; isNew: boolean }[]
  rows: { n: number | null; cells: PreviewCell[] }[]
  totalRows: number
}

export interface Preview {
  steps: { text: string; effect: string; warn?: boolean }[]
  tables: PreviewTable[]
  removed: { n: number | null; cells: string[] }[]
  removedColumns: string[]
  sourceColumns: string[]
  stats: { rowsBefore: number; rowsAfter: number; removedRows: number; changedCells: number }
  warnings: string[]
}

export interface Answer {
  /** 대화창에 크게 보여 줄 답. 코드가 계산한 값으로만 만든다. */
  headline: string
  basis: string[]
  columns: string[]
  rows: string[][]
  totalRows: number
  notes: string[]
  canSave: boolean
}

export type RunResult =
  | { kind: 'answer'; answer: Answer }
  | { kind: 'blocked'; reason: string; fixes: { id: Fix; label: string }[] }
  | { kind: 'ok'; preview: Preview; bytes: Uint8Array }

const PREVIEW_ROWS = 200
const ANSWER_ROWS = 50
const FOOTER = /^(합\s*계|총\s*계|소\s*계|총\s*합|계|total|sum)\s*:?$/i
const NEW_ROW = '<row>'
const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase()

export function detectHeader(sheet: SheetData): number {
  let best = 1
  let bestScore = -1
  for (let r = 1; r <= Math.min(sheet.lastRow, 15); r++) {
    const cells = sheet.rows.get(r)?.cells ?? []
    const filled = cells.filter((c) => !isEmpty(c))
    if (filled.length < Math.min(2, sheet.width)) continue
    const labels = filled.filter((c) => typeof c!.v === 'string' && !c!.formula && parseNumberText(c!.v) === null && parseDateText(c!.v) === null)
    const merged = sheet.merges.some((m) => m.fromRow <= r && m.toRow >= r && m.toCol > m.fromCol)
    const score = labels.length / Math.max(1, sheet.width) - (filled.length - labels.length) / filled.length - (merged ? 0.3 : 0) - r * 0.02
    if (score > bestScore) [best, bestScore] = [r, score]
  }
  return best
}

function layout(sheet: SheetData, headerRow: number) {
  if (headerRow < 1 || headerRow > sheet.lastRow) throw new FileError('제목 줄 위치가 올바르지 않아요.')
  const width = Math.max(sheet.width, sheet.rows.get(headerRow)?.cells.length ?? 0)
  const header = sheet.rows.get(headerRow)?.cells ?? []
  const used = new Map<string, number>()
  const columns: Column[] = Array.from({ length: width }, (_, c) => {
    const base = text(header[c]).replace(/\s+/g, ' ').trim() || `${colName(c)}열`
    const count = (used.get(norm(base)) ?? 0) + 1
    used.set(norm(base), count)
    return { name: count > 1 ? `${base} (${count})` : base, src: c, header: header[c] }
  })
  const rows: DataRow[] = []
  for (let r = headerRow + 1; r <= sheet.lastRow; r++) {
    const row = sheet.rows.get(r)
    rows.push({ src: r, tag: row?.tag ?? NEW_ROW, cells: Array.from({ length: width }, (_, c) => row?.cells[c]) })
  }
  let footerAt = rows.length
  for (let i = rows.length - 1, seen = 0; i > 0 && seen < 3; i--) {
    const first = rows[i].cells.find((c) => !isEmpty(c))
    if (!first) continue
    seen++
    if (FOOTER.test(text(first).trim())) footerAt = i
  }
  return { columns, rows: rows.slice(0, footerAt), footer: rows.slice(footerAt), width }
}

export function inspect(book: Workbook, sheet: SheetData, headerRow = detectHeader(sheet)): SheetInfo {
  if (!sheet.lastRow) return { sheet: sheet.name, headerRow: 1, rowCount: 0, columns: [], notices: ['이 시트는 비어 있어요.'] }
  const { columns, rows, footer } = layout(sheet, headerRow)
  const filled = rows.filter((r) => r.cells.some((c) => !isEmpty(c)))
  const f = book.features(sheet)
  const notices: string[] = []
  if (footer.length) notices.push('맨 아래 합계 줄은 정렬이나 삭제에서 제외하고 그대로 둬요.')
  if (f.formulasHere || f.formulasElsewhere) notices.push('수식이 들어 있어요. 순서를 바꾸거나 행을 지울 때는 확인이 필요해요.')
  if (sheet.merges.some((m) => m.toRow >= headerRow)) notices.push('합쳐진 칸(병합)이 있어요.')
  if (f.macros) notices.push('매크로가 있는 파일이에요. 매크로는 고치지 않고 그대로 둬요.')
  return {
    sheet: sheet.name,
    headerRow,
    rowCount: filled.length,
    notices,
    columns: columns.map((col, c) => {
      const cells = filled.map((r) => r.cells[c])
      const kind = kindOf(cells)
      const distinct = new Set<string>()
      for (const cell of cells) {
        if (!isEmpty(cell)) distinct.add(text(cell).trim())
        if (distinct.size > 15) break
      }
      const all = [...distinct]
      const few = kind === 'text' && all.length <= 15 && all.length < filled.length * 0.6
      return { name: col.name, kind, samples: all.slice(0, 3).map((s) => s.slice(0, 40)), ...(few && { choices: all.map((s) => s.slice(0, 30)) }) }
    })
  }
}

function resolver(table: Table) {
  return (name: string): number => {
    let index = table.columns.findIndex((c) => c.name === name)
    if (index < 0) index = table.columns.findIndex((c) => norm(c.name) === norm(name))
    if (index < 0) throw new PlanError(`‘${name}’ 열을 찾을 수 없어요. 있는 열: ${table.columns.map((c) => c.name).join(', ')}`)
    return index
  }
}

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

/** [빈칸 여부와 종류, 값]. 빈칸은 오름차순과 내림차순 모두 맨 뒤로 간다. */
function sortKey(cell: Cell | undefined, kind: Kind): [number, number | string] {
  if (isEmpty(cell)) return [2, '']
  const n = kind === 'date' ? dateSerial(cell) : kind === 'number' ? numeric(cell) : null
  return n === null ? [1, text(cell).trim()] : [0, n]
}

function matcher(table: Table, conditions: Condition[], how: 'all' | 'any'): (row: DataRow) => boolean {
  const find = resolver(table)
  const tests = conditions.map((cond) => {
    const c = find(cond.column)
    const kind = kindOf(table.rows.map((r) => r.cells[c]))
    const raw = cond.value.normalize('NFKC').trim()
    const want = raw.toLowerCase()
    const wantNumber = parseNumberText(raw)
    const wantDate = kind === 'date' ? (parseDateText(raw)?.serial ?? null) : null
    const ordered = ['gt', 'gte', 'lt', 'lte'].includes(cond.op)
    // "재고가 최소수량보다 적은"처럼 같은 줄의 다른 열과 비교하는 조건
    const other = ordered && wantNumber === null && wantDate === null ? table.columns.findIndex((col) => norm(col.name) === norm(raw)) : -1
    if (other >= 0) {
      const read = kind === 'date' ? dateSerial : numeric
      return (row: DataRow): boolean => {
        const a = read(row.cells[c])
        const b = read(row.cells[other])
        if (a === null || b === null) return false
        return cond.op === 'gt' ? a > b : cond.op === 'gte' ? a >= b : cond.op === 'lt' ? a < b : a <= b
      }
    }
    if (ordered && kind === 'date' && wantDate === null) throw new PlanError(`‘${cond.column}’은 날짜 열이라 “${raw}”와 비교할 수 없어요. 2026-01-31처럼 날짜로 써 주세요.`)
    if (ordered && kind !== 'date' && wantNumber === null) throw new PlanError(`“${raw}”은 숫자가 아니라서 크기를 비교할 수 없어요.`)
    if (!['is_empty', 'is_not_empty'].includes(cond.op) && !raw) throw new PlanError(`‘${cond.column}’ 조건에 비교할 값이 없어요.`)
    return (row: DataRow): boolean => {
      const cell = row.cells[c]
      const have = text(cell).normalize('NFKC').trim().toLowerCase()
      const same = () => {
        if (wantDate !== null) {
          const d = dateSerial(cell)
          if (d !== null) return Math.floor(d) === wantDate
        }
        if (wantNumber !== null) {
          const n = numeric(cell)
          if (n !== null) return n === wantNumber
        }
        return have === want
      }
      switch (cond.op) {
        case 'equals': return same()
        case 'not_equals': return !same()
        case 'contains': return have.includes(want)
        case 'not_contains': return !have.includes(want)
        case 'starts_with': return have.startsWith(want)
        case 'is_empty': return isEmpty(cell)
        case 'is_not_empty': return !isEmpty(cell)
        default: {
          const a = kind === 'date' ? dateSerial(cell) : numeric(cell)
          const b = kind === 'date' ? wantDate! : wantNumber!
          if (a === null) return false
          const left = kind === 'date' ? Math.floor(a) : a
          return cond.op === 'gt' ? left > b : cond.op === 'gte' ? left >= b : cond.op === 'lt' ? left < b : left <= b
        }
      }
    }
  })
  return (row) => (how === 'all' ? tests.every((t) => t(row)) : tests.some((t) => t(row)))
}

export function formatPhone(input: string): string | null {
  let digits = input.normalize('NFKC').trim()
  if (!/^[+\d\s().\-]+$/.test(digits)) return null
  digits = digits.replace(/^\+?82[\s\-]*\(?0?\)?/, (m, offset) => (offset === 0 && /^\+|^82[\s-]/.test(m) ? '0' : m)).replace(/\D/g, '')
  if (/^10\d{8}$/.test(digits)) digits = `0${digits}` // 엑셀이 앞자리 0을 지운 휴대전화 번호
  const m =
    /^(01[016789])(\d{3,4})(\d{4})$/.exec(digits) ?? /^(02)(\d{3,4})(\d{4})$/.exec(digits) ??
    /^(0(?:3[1-3]|4[1-4]|5[1-5]|6[1-4]|70|50\d))(\d{3,4})(\d{4})$/.exec(digits) ?? /^(1[568]\d{2})(\d{4})$/.exec(digits)
  return m ? m.slice(1).join('-') : null
}

const DATE_FORMATS: Record<string, string> = {
  'yyyy-mm-dd': 'yyyy\\-mm\\-dd', 'yyyy.mm.dd': 'yyyy\\.mm\\.dd', 'yyyy/mm/dd': 'yyyy\\/mm\\/dd', 'yyyy년 m월 d일': 'yyyy"년" m"월" d"일"', yyyymmdd: 'yyyymmdd'
}

function showDate(serial: number, format: string): string {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000)
  const y = String(d.getUTCFullYear())
  const m = d.getUTCMonth() + 1
  const day = d.getUTCDate()
  if (format.includes('"년"')) return `${y}년 ${m}월 ${day}일`
  const sep = /yyyy\\?([.\-/]?)/.exec(format)?.[1] ?? '-'
  return [y, String(m).padStart(2, '0'), String(day).padStart(2, '0')].join(sep)
}

export function display(cell: Cell | undefined, book: Workbook): string {
  if (!cell || typeof cell.v !== 'number') return text(cell)
  const format = book.styles.format(cell.s)
  if (cell.date) return /y/i.test(format) && cell.v >= 1 && cell.v % 1 === 0 ? showDate(cell.v, format) : text(cell)
  const decimals = /\.(0+)/.exec(format)?.[1].length
  if (format.includes('%')) return `${(cell.v * 100).toFixed(decimals ?? 0)}%`
  if (/^0{2,}$/.test(format)) return String(cell.v).padStart(format.length, '0')
  if (format.includes('#,##0')) return cell.v.toLocaleString('ko-KR', { minimumFractionDigits: decimals ?? 0, maximumFractionDigits: decimals ?? 0 })
  return String(cell.v)
}

const widthOf = (s: string) => [...s].reduce((w, ch) => w + (/[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch) ? 2 : 1), 0)
const round = (n: number) => Number(n.toPrecision(15))
const typed = (value: string): Value => {
  const n = parseNumberText(value)
  return n !== null && String(n) === value.trim() ? n : value
}

export async function run(bytes: Uint8Array, sheetName: string, headerRow: number, operations: Operation[], fixes: Fix[] = [], asking = false): Promise<RunResult> {
  const book = await Workbook.load(bytes)
  await book.prepare(sheetName)
  if (fixes.includes('freezeFormulas')) {
    const missing = book.freezeFormulas()
    if (missing) return { kind: 'blocked', reason: `계산 결과가 저장되지 않은 수식이 ${missing}개 있어요. 엑셀에서 파일을 열어 저장한 뒤 다시 시도해 주세요.`, fixes: [] }
  }
  const sheet = book.readSheet(sheetName)
  if (!sheet.lastRow) throw new PlanError('이 시트에는 데이터가 없어요.')
  const warnings: string[] = []
  const inData = (m: SheetData['merges'][number]) => m.toRow >= headerRow
  if (asking) {
    // 질문은 읽기만 하므로 묻지 않고 합쳐진 칸을 채워서 센다.
    if (sheet.merges.some(inData)) { fixes = [...fixes, 'unmerge']; warnings.push('합쳐진 칸은 모든 줄에 같은 값이 있는 것으로 보고 계산했어요.') }
    const missing = [...sheet.rows.values()].flatMap((r) => r.cells).filter((c) => c?.formula && c.v === null).length
    if (missing) return { kind: 'blocked', reason: `계산 결과가 저장되지 않은 수식이 ${missing}개 있어 정확히 답할 수 없어요. 엑셀에서 파일을 열어 저장한 뒤 다시 시도해 주세요.`, fixes: [] }
  }
  if (fixes.includes('unmerge')) {
    for (const m of sheet.merges.filter(inData)) {
      const source = sheet.rows.get(m.fromRow)?.cells[m.fromCol]
      for (let r = m.fromRow; r <= m.toRow; r++) {
        const row = sheet.rows.get(r) ?? { src: r, cells: [], tag: NEW_ROW }
        sheet.rows.set(r, row)
        for (let c = m.fromCol; c <= m.toCol; c++) {
          if (source && (r !== m.fromRow || c !== m.fromCol)) row.cells[c] = { ...source, raw: undefined, formula: false, s: row.cells[c]?.s ?? source.s }
        }
      }
    }
    sheet.merges = sheet.merges.filter((m) => !inData(m))
    sheet.width = Math.max(sheet.width, ...[...sheet.rows.values()].map((r) => r.cells.length))
  }
  const features = book.features(sheet)
  const { columns, rows, footer, width } = layout(sheet, headerRow)
  const original = rows.map((r) => ({ src: r.src, cells: r.cells.slice() }))
  const main: Table = { columns: columns.map((c) => ({ ...c })), rows: rows.map((r) => ({ ...r, cells: r.cells.slice() })) }
  let table = main
  const extra: Table[] = []
  const steps: Preview['steps'] = []
  let tidy: Extract<Operation, { type: 'style' }> | undefined
  const footerRows = footer.map((r) => ({ ...r, cells: r.cells.slice() }))

  const eachWithFooter = (fn: (cells: (Cell | undefined)[], row?: DataRow) => void) => {
    table.rows.forEach((r) => fn(r.cells, r))
    if (table === main) footerRows.forEach((r) => fn(r.cells))
  }
  const freshName = (name: string, except = -1) => {
    const clean = name.trim()
    if (table.columns.some((c, i) => i !== except && norm(c.name) === norm(clean))) throw new PlanError(`‘${clean}’ 열이 이미 있어요. 다른 이름을 써 주세요.`)
    return clean
  }
  /** 옆 칸의 서식을 물려받되 날짜·숫자 서식은 버린다. */
  const styleLike = (s: number | undefined) => (s === undefined ? 0 : book.styles.format(s) ? book.styles.patch(s, { numFmt: 'General' }) : s)
  const insertColumn = (at: number, name: string, make: (row: DataRow, i: number) => Cell | undefined) => {
    const near = Math.min(at === 0 ? 0 : at - 1, table.columns.length - 1)
    const clean = freshName(name)
    const headerStyle = table.columns[near]?.header?.s
    const made = table.rows.map((row, i) => (row.cells.some((c) => !isEmpty(c)) ? make(row, i) : undefined))
    table.columns.splice(at, 0, { name: clean, src: -1, header: newCell(clean, headerStyle ?? 0) })
    table.rows.forEach((row, i) => row.cells.splice(at, 0, made[i]))
    if (table === main) footerRows.forEach((row) => row.cells.splice(at, 0, row.cells[near] && newCell(null, styleLike(row.cells[near]!.s))))
  }
  const reorder = (order: number[]) => {
    table.columns = order.map((i) => table.columns[i])
    eachWithFooter((cells) => cells.splice(0, cells.length, ...order.map((i) => cells[i])))
  }
  /** 수식이 아닌 칸만 바꾸고, 바뀐 칸 수를 센다. */
  const edit = (indexes: number[], fn: (cell: Cell | undefined, row: DataRow) => Cell | null) => {
    let changed = 0
    let formulas = 0
    for (const row of table.rows) {
      for (const c of indexes) {
        const cell = row.cells[c]
        const next = fn(cell, row)
        if (!next) continue
        if (cell?.formula) { formulas++; continue }
        row.cells[c] = next
        changed++
      }
    }
    if (formulas) warnings.push(`수식이 들어 있는 칸 ${formulas}개는 바꾸지 않았어요.`)
    return changed
  }
  const real = () => table.rows.filter((r) => r.cells.some((c) => !isEmpty(c))).length

  for (const op of operations) {
    const find = resolver(table)
    const list = (names: string[]) => (names.length ? [...new Set(names.map(find))] : table.columns.map((_, i) => i))
    let effect = ''
    let warn = false
    switch (op.type) {
      case 'sort': {
        const keys = op.keys.map((k) => {
          const c = find(k.column)
          return { c, kind: kindOf(table.rows.map((r) => r.cells[c])), sign: k.order === 'asc' ? 1 : -1 }
        })
        const keyed = table.rows.map((row) => ({ row, k: keys.map((k) => sortKey(row.cells[k.c], k.kind)) }))
        keyed.sort((a, b) => {
          for (let i = 0; i < keys.length; i++) {
            const [ra, va] = a.k[i]
            const [rb, vb] = b.k[i]
            if (ra !== rb) return ra - rb
            const d = typeof va === 'number' && typeof vb === 'number' ? va - vb : collator.compare(String(va), String(vb))
            if (d) return d * keys[i].sign
          }
          return 0
        })
        const odd = keyed.filter((x) => x.k[0][0] === 1).length
        table.rows = keyed.map((x) => x.row)
        effect = `${real()}행 정렬`
        if (keys[0].kind !== 'text' && odd) { effect += ` · ${keys[0].kind === 'date' ? '날짜' : '숫자'}로 읽을 수 없는 ${odd}행은 뒤쪽에 배치`; warn = true }
        break
      }
      case 'filter': {
        const test = matcher(table, op.conditions, op.match)
        const before = real()
        table.rows = table.rows.filter((r) => !r.cells.some((c) => !isEmpty(c)) || test(r) === (op.action === 'keep'))
        const after = real()
        effect = `${before - after}행 삭제, ${after}행 남음`
        warn = after === 0 || after === before
        if (after === 0) warnings.push('조건에 맞는 행이 없어 모든 행이 삭제돼요. 조건을 확인해 주세요.')
        break
      }
      case 'limit': {
        const before = real()
        table.rows = table.rows.filter((r) => r.cells.some((c) => !isEmpty(c))).slice(0, op.count)
        effect = `${before - table.rows.length}행 삭제, ${table.rows.length}행 남음`
        break
      }
      case 'dedupe': {
        const cols = list(op.columns)
        const seen = new Set<string>()
        const source = op.keep === 'last' ? table.rows.slice().reverse() : table.rows
        const kept = source.filter((row) => {
          const parts = cols.map((c) => text(row.cells[c]).normalize('NFKC').trim())
          if (parts.every((p) => !p)) return true
          const key = JSON.stringify(parts)
          return seen.has(key) ? false : (seen.add(key), true)
        })
        const removed = table.rows.length - kept.length
        table.rows = op.keep === 'last' ? kept.reverse() : kept
        effect = removed ? `중복 ${removed}행 삭제` : '중복된 행 없음'
        break
      }
      case 'delete_columns': {
        const drop = new Set(list(op.columns))
        if (drop.size === table.columns.length) throw new PlanError('모든 열을 지울 수는 없어요.')
        reorder(table.columns.map((_, i) => i).filter((i) => !drop.has(i)))
        effect = `${drop.size}개 열 삭제`
        break
      }
      case 'select_columns': {
        const keep = list(op.columns)
        effect = `${table.columns.length - keep.length}개 열 삭제`
        reorder(keep)
        break
      }
      case 'move_column': {
        const from = find(op.column)
        const order = table.columns.map((_, i) => i).filter((i) => i !== from)
        const target = op.position === 'before' || op.position === 'after' ? order.indexOf(find(op.target)) : 0
        if (target < 0) throw new PlanError('열을 자기 자신의 옆으로 옮길 수는 없어요.')
        order.splice({ first: 0, last: order.length, before: target, after: target + 1 }[op.position], 0, from)
        reorder(order)
        effect = '열 이동'
        break
      }
      case 'rename_column': {
        const c = find(op.column)
        const name = freshName(op.new_name, c)
        table.columns[c] = { ...table.columns[c], name, header: newCell(name, table.columns[c].header?.s ?? 0) }
        effect = '열 이름 변경'
        break
      }
      case 'add_column':
        insertColumn(table.columns.length, op.new_name, (row) => newCell(op.value ? typed(op.value) : null, styleLike(row.cells.at(-1)?.s)))
        effect = '열 추가'
        break
      case 'add_number': {
        let n = 0
        insertColumn(0, op.new_name, (row) => newCell(++n, styleLike(row.cells[0]?.s)))
        effect = `1부터 ${n}까지 번호 입력`
        break
      }
      case 'calculate': {
        const side = (name: string): ((row: DataRow) => { n: number; date: boolean } | null) => {
          const constant = parseNumberText(name)
          if (constant !== null && !table.columns.some((c) => norm(c.name) === norm(name))) return () => ({ n: constant, date: false })
          const c = find(name)
          const isDate = kindOf(table.rows.map((r) => r.cells[c])) === 'date'
          return (row) => {
            const n = isDate ? dateSerial(row.cells[c]) : numeric(row.cells[c])
            return n === null ? null : { n, date: isDate }
          }
        }
        const left = side(op.left)
        const right = side(op.right)
        let failed = 0
        insertColumn(table.columns.length, op.new_name, (row) => {
          const a = left(row)
          const b = right(row)
          const s = styleLike(row.cells.at(-1)?.s)
          if (!a || !b || (op.operator === '/' && b.n === 0)) { failed++; return newCell(null, s) }
          if ((a.date || b.date) && !(op.operator === '-' && a.date) && !(op.operator === '+' && !b.date)) throw new PlanError('날짜는 서로 빼거나 날수를 더하고 빼는 계산만 할 수 있어요.')
          const n = { '+': a.n + b.n, '-': a.n - b.n, '*': a.n * b.n, '/': a.n / b.n }[op.operator]
          const date = a.date && !b.date
          return newCell(round(date || !a.date ? n : Math.floor(a.n) - Math.floor(b.n)), date ? book.styles.patch(s, { numFmt: DATE_FORMATS['yyyy-mm-dd'] }) : s, date)
        })
        effect = `계산 완료${failed ? ` · 값이 없거나 숫자가 아닌 ${failed}행은 빈칸` : ''}`
        warn = failed > 0
        break
      }
      case 'trim': {
        const n = edit(list(op.columns), (cell) => {
          if (typeof cell?.v !== 'string') return null
          const v = cell.v.replace(/[\u00a0\u3000\t ]+/g, ' ').replace(/ *(\r?\n) */g, '$1').trim()
          return v === cell.v ? null : newCell(v || null, cell.s)
        })
        effect = `${n}칸 정리`
        break
      }
      case 'format_date': {
        const cols = list(op.columns)
        let skipped = 0
        let short = 0
        const n = edit(cols, (cell) => {
          if (isEmpty(cell)) return null
          let serial = dateSerial(cell)
          if (typeof cell!.v === 'string') short += parseDateText(cell!.v)?.twoDigitYear ? 1 : 0
          if (serial === null && typeof cell!.v === 'number' && cell!.v >= 19000101 && cell!.v <= 22001231) {
            const s = String(cell!.v)
            serial = ymdToSerial(+s.slice(0, 4), +s.slice(4, 6), +s.slice(6))
          }
          if (serial === null) { skipped++; return null }
          const s = book.styles.patch(cell!.s, { numFmt: DATE_FORMATS[op.format] + (serial % 1 ? ' hh:mm' : '') })
          return book.styles.format(cell!.s) === book.styles.format(s) && typeof cell!.v === 'number' ? null : newCell(serial, s, true)
        })
        effect = `${n}칸 변경${skipped ? ` · 날짜로 읽을 수 없는 ${skipped}칸은 그대로 둠` : ''}`
        warn = skipped > 0
        if (short) warnings.push(`연도가 두 자리인 날짜 ${short}개를 네 자리로 바꿨어요. 예: 26 → 2026, 55 → 1955. 생년월일이라면 꼭 확인해 주세요.`)
        break
      }
      case 'format_phone': {
        let skipped = 0
        const n = edit(list(op.columns), (cell) => {
          if (isEmpty(cell)) return null
          const v = formatPhone(text(cell))
          if (!v) { skipped++; return null }
          return v === cell!.v ? null : newCell(v, cell!.s)
        })
        effect = `${n}칸 변경${skipped ? ` · 전화번호로 읽을 수 없는 ${skipped}칸은 그대로 둠` : ''}`
        warn = skipped > 0
        break
      }
      case 'format_number': {
        let skipped = 0
        const n = edit(list(op.columns), (cell) => {
          if (isEmpty(cell)) return null
          const v = numeric(cell)
          if (v === null) { skipped++; return null }
          return newCell(v, book.styles.patch(cell!.s, { numFmt: op.decimals ? `#,##0.${'0'.repeat(op.decimals)}` : '#,##0' }))
        })
        effect = `${n}칸 변경${skipped ? ` · 숫자가 아닌 ${skipped}칸은 그대로 둠` : ''}`
        warn = skipped > 0
        break
      }
      case 'replace': {
        const n = edit(list(op.columns), (cell) => {
          if (isEmpty(cell) || cell!.date || typeof cell!.v === 'boolean') return null
          const old = text(cell)
          const v = op.whole_cell ? (old.trim() === op.find.trim() ? op.replace : old) : old.split(op.find).join(op.replace)
          if (v === old) return null
          return newCell(v === '' ? null : typeof cell!.v === 'number' ? typed(v) : v, cell!.s)
        })
        effect = n ? `${n}칸 변경` : '바꿀 내용을 찾지 못함'
        warn = n === 0
        break
      }
      case 'fill_empty': {
        const n = edit(list(op.columns), (cell, row) => (isEmpty(cell) && row.cells.some((c) => !isEmpty(c)) ? newCell(typed(op.value), cell?.s ?? 0) : null))
        effect = `빈칸 ${n}개 채움`
        break
      }
      case 'split_column': {
        const c = find(op.column)
        let over = 0
        const parts = new Map<DataRow, string[]>()
        for (const row of table.rows) {
          const all = text(row.cells[c]).split(op.delimiter).map((p) => p.trim())
          if (all.length > op.new_names.length) {
            over++
            all.splice(op.new_names.length - 1, all.length, all.slice(op.new_names.length - 1).join(op.delimiter))
          }
          parts.set(row, all)
        }
        op.new_names.forEach((name, i) => insertColumn(c + 1 + i, name, (row) => newCell(parts.get(row)?.[i] || null, styleLike(row.cells[c]?.s))))
        effect = `${op.new_names.length}개 열 추가 (원래 열은 유지)${over ? ` · 더 많이 나뉘는 ${over}행은 마지막 열에 이어 붙임` : ''}`
        warn = over > 0
        break
      }
      case 'merge_columns': {
        const cols = list(op.columns)
        const at = Math.max(...cols) + 1
        insertColumn(at, op.new_name, (row) => newCell(cols.map((c) => display(row.cells[c], book).trim()).filter(Boolean).join(op.delimiter) || null, styleLike(row.cells[cols[0]]?.s)))
        if (!op.keep_original) reorder(table.columns.map((_, i) => i).filter((i) => !cols.includes(i)))
        effect = '열 합치기 완료'
        break
      }
      case 'aggregate': {
        const groups = op.group_by.map(find)
        const metrics = op.metrics.map((m) => ({ ...m, c: m.fn === 'count' ? -1 : find(m.column) }))
        const test = op.where.length ? matcher(table, op.where, 'all') : () => true
        const buckets = new Map<string, DataRow[]>()
        for (const row of table.rows) {
          if (!row.cells.some((c) => !isEmpty(c)) || !test(row)) continue
          const key = JSON.stringify(groups.map((g) => text(row.cells[g]).trim()))
          const bucket = buckets.get(key)
          if (bucket) bucket.push(row)
          else buckets.set(key, [row])
        }
        if (!groups.length && !buckets.size) buckets.set('', []) // 하나도 없으면 0건이라고 답한다
        let bad = 0
        const head = book.styles.patch(0, { bold: true, fill: 'E3ECF7', border: true })
        const cellStyle = book.styles.patch(0, { border: true })
        const names = [...groups.map((g) => table.columns[g].name), ...metrics.map(metricName)]
        const result: DataRow[] = [...buckets.values()].map((rows) => ({
          src: null,
          tag: NEW_ROW,
          cells: [
            ...groups.map((g) => {
              const cell = rows[0].cells[g]
              return cell?.date ? newCell(cell.v, book.styles.patch(cellStyle, { numFmt: 'yyyy\\-mm\\-dd' }), true) : newCell(typeof cell?.v === 'string' ? cell.v.trim() : isEmpty(cell) ? '(빈칸)' : cell!.v, cellStyle)
            }),
            ...metrics.map((m) => {
              if (m.fn === 'count') return newCell(rows.length, cellStyle)
              if (m.fn === 'count_distinct') return newCell(new Set(rows.map((r) => text(r.cells[m.c]).normalize('NFKC').trim()).filter(Boolean)).size, cellStyle)
              const values = rows.flatMap((r) => {
                const n = numeric(r.cells[m.c])
                if (n === null && !isEmpty(r.cells[m.c])) bad++
                return n === null ? [] : [n]
              })
              if (!values.length) return newCell(null, cellStyle)
              const sum = values.reduce((a, b) => a + b, 0)
              const v = m.fn === 'sum' ? sum : m.fn === 'average' ? sum / values.length : m.fn === 'min' ? values.reduce((a, b) => Math.min(a, b)) : values.reduce((a, b) => Math.max(a, b))
              return newCell(m.fn === 'average' ? Math.round(v * 100) / 100 : round(v), cellStyle)
            })
          ]
        }))
        table = { columns: names.map((name) => ({ name, src: -1, header: newCell(name, head) })), rows: result }
        extra.push(table)
        effect = `${result.length}개 항목으로 정리${bad ? ` · 숫자가 아닌 ${bad}칸은 계산에서 제외` : ''}`
        warn = bad > 0
        break
      }
      case 'highlight': {
        const test = matcher(table, op.conditions, op.match)
        let n = 0
        for (const row of table.rows) {
          if (!row.cells.some((c) => !isEmpty(c)) || !test(row)) continue
          n++
          row.cells = Array.from({ length: table.columns.length }, (_, c) => {
            const cell = row.cells[c] ?? newCell(null)
            return { ...cell, s: book.styles.patch(cell.s, { fill: COLORS[op.color][1] }) }
          })
        }
        effect = `${n}행 표시`
        warn = n === 0
        break
      }
      case 'style':
        tidy = op
        if (op.bold_header) table.columns.forEach((c) => (c.header = { ...(c.header ?? newCell(null)), s: book.styles.patch(c.header?.s ?? 0, { bold: true, fill: 'E3ECF7', center: true }) }))
        if (op.borders) {
          table.columns.forEach((c) => (c.header = { ...(c.header ?? newCell(null)), s: book.styles.patch(c.header?.s ?? 0, { border: true }) }))
          eachWithFooter((cells) => {
            for (let c = 0; c < table.columns.length; c++) cells[c] = { ...(cells[c] ?? newCell(null)), s: book.styles.patch(cells[c]?.s ?? 0, { border: true }) }
          })
        }
        effect = '서식 적용'
        break
    }
    steps.push({ text: describe(op, asking), effect, ...(warn && { warn }) })
  }

  if (asking) {
    const rows = table.rows.filter((r) => r.cells.some((c) => !isEmpty(c)))
    const grouped = table !== main
    const show = (cell: Cell | undefined) => (grouped && typeof cell?.v === 'number' && !cell.date ? cell.v.toLocaleString('ko-KR', { maximumFractionDigits: 10 }) : display(cell, book))
    const last = operations.findLast((o) => o.type === 'aggregate')
    const single = grouped && last?.type === 'aggregate' && !last.group_by.length && rows.length === 1
    const headline = single
      ? last.metrics.map((m, i) => { const v = show(rows[0].cells[i]); return m.fn === 'count' ? `${v}건` : `${metricName(m)} ${v || '계산할 값이 없어요'}` }).join(', ')
      : rows.length ? (grouped ? `${rows.length.toLocaleString()}개 항목으로 나눴어요` : `${rows.length.toLocaleString()}줄을 찾았어요`) : '조건에 맞는 줄이 없어요'
    if (operations.some((o) => o.type === 'aggregate' && o.metrics.some((m) => m.fn === 'count'))) warnings.push('건수는 줄 수예요. 같은 사람이 여러 줄에 있으면 따로 세요.')
    for (const s of steps) if (s.warn && !/^0행|남음$/.test(s.effect)) warnings.push(s.effect)
    return {
      kind: 'answer',
      answer: {
        headline, basis: steps.filter((_, i) => operations[i].type !== 'select_columns').map((s) => s.text), notes: [...new Set(warnings.filter((w) => !w.includes('삭제돼요')))], canSave: grouped,
        columns: single ? [] : table.columns.map((c) => c.name),
        rows: single ? [] : rows.slice(0, ANSWER_ROWS).map((r) => table.columns.map((_, i) => show(r.cells[i]))),
        totalRows: rows.length
      }
    }
  }

  // 원래 자리에서 움직인 행이나 열이 있는지 결과로 판단한다.
  const columnsMoved = main.columns.some((c, i) => c.src !== i && (c.src !== -1 || i < width)) || main.columns.filter((c) => c.src >= 0).length < width
  const rowsMoved = main.rows.length !== original.length || main.rows.some((r, i) => r.src !== original[i].src)
  const moved = columnsMoved || rowsMoved
  const columnsTouched = columnsMoved || main.columns.length !== width || main.columns.some((c, i) => text(c.header) !== text(columns[i]?.header))

  const needs: { id: Fix; label: string }[] = []
  if ((moved && (features.formulasHere || features.formulasElsewhere)) || ((moved || columnsTouched) && features.tableFormulas)) {
    needs.push({ id: 'freezeFormulas', label: '파일의 모든 수식을 지금 계산된 값으로 바꾸고 진행하기' })
  }
  if (moved && sheet.merges.some(inData)) needs.push({ id: 'unmerge', label: '합쳐진 칸을 풀고 같은 값으로 채운 뒤 진행하기' })
  if (moved && features.comments && !fixes.includes('dropComments')) needs.push({ id: 'dropComments', label: '메모를 모두 지우고 진행하기' })
  if (needs.length) {
    const what = needs.map((n) => ({ freezeFormulas: '수식', unmerge: '합쳐진 칸', dropComments: '메모' })[n.id]).join(', ')
    return { kind: 'blocked', reason: `이 시트에는 ${what}이(가) 있어서 행이나 열을 옮기면 내용이 어긋날 수 있어요. 아래 방법에 동의하면 진행할 수 있어요. 원본 파일은 바뀌지 않아요.`, fixes: needs }
  }

  if (fixes.includes('freezeFormulas')) warnings.push('파일의 모든 수식이 값으로 바뀌었어요. 앞으로 숫자를 고쳐도 자동으로 다시 계산되지 않아요.')
  if (fixes.includes('dropComments')) {
    book.dropComments(sheet)
    warnings.push('이 시트의 메모를 모두 지웠어요.')
  }
  if (footer.length && rowsMoved && main.rows.length !== original.length) warnings.push('맨 아래 합계 줄의 숫자는 다시 계산하지 않았어요. 직접 확인해 주세요.')
  if (features.tables.length && (moved || columnsTouched)) {
    book.dropTables(sheet)
    warnings.push('엑셀의 “표” 기능이 일반 칸으로 바뀌어 줄무늬 같은 표 서식이 사라져요. 내용은 그대로예요.')
  }
  if (moved && features.drawings) warnings.push('차트나 그림은 원래 자리에 그대로 있어요. 데이터 위치가 바뀌었으니 확인해 주세요.')
  if (moved && features.validation) warnings.push('목록 선택이나 조건부 서식의 적용 위치는 바뀌지 않아요. 확인해 주세요.')
  if (moved && features.macros) warnings.push('매크로가 특정 칸 위치를 쓰고 있다면 제대로 동작하지 않을 수 있어요.')
  if (moved && features.pivots) warnings.push('피벗 테이블은 자동으로 바뀌지 않아요. 엑셀에서 새로 고침해 주세요.')

  if (moved && features.autoFilter) {
    const hidden = main.rows.filter((r) => /\shidden=/.test(r.tag))
    hidden.forEach((r) => (r.tag = r.tag.replace(/\shidden="[^"]*"/, '')))
    if (hidden.length) warnings.push(`필터로 숨겨져 있던 ${hidden.length}행도 함께 처리하고 다시 보이게 했어요.`)
  }

  const fit = (t: Table) =>
    t.columns.map((c, i) => Math.min(50, Math.max(8, ...[c.name, ...t.rows.slice(0, 2000).map((r) => display(r.cells[i], book))].map((s) => Math.max(...s.split('\n').map(widthOf)) + 2))))

  const out: SheetRow[] = []
  for (let r = 1; r < headerRow; r++) out.push(sheet.rows.get(r) ?? { src: r, cells: [], tag: NEW_ROW })
  out.push({ src: headerRow, tag: sheet.rows.get(headerRow)?.tag ?? NEW_ROW, cells: main.columns.map((c) => c.header) })
  out.push(...main.rows, ...footerRows)
  book.writeSheet(sheet, out, {
    moved,
    header: headerRow,
    ...((columnsMoved || main.columns.length !== width) && { columnOrder: main.columns.map((c) => c.src) }),
    ...(tidy && { freezeHeader: tidy.freeze_header, ...(tidy.auto_width && { widths: fit(main) }) })
  })

  const tables: PreviewTable[] = []
  const show = (t: Table, title: string, isNew: boolean): PreviewTable => {
    const before = new Map(original.map((r) => [r.src, r.cells]))
    return {
      title,
      isNew,
      columns: t.columns.map((c) => ({ name: c.name, isNew: !isNew && (c.src < 0 || c.name !== columns[c.src]?.name) })),
      totalRows: t.rows.length,
      rows: t.rows.slice(0, PREVIEW_ROWS).map((r) => ({
        n: r.src,
        cells: t.columns.map((c, i) => {
          const cell = r.cells[i]
          const old = r.src !== null && c.src >= 0 ? before.get(r.src)?.[c.src] : undefined
          const shown = display(cell, book)
          const color = Object.values(COLORS).find(([, hex]) => cell && book.styles.hasFill(cell.s, hex))
          return { t: shown, ...(!isNew && (c.src < 0 ? shown !== '' : shown !== display(old, book)) && { changed: true }), ...(color && { fill: color[1] }) }
        })
      }))
    }
  }
  for (const t of extra) {
    const name = book.addSheet('집계', [{ src: null, tag: NEW_ROW, cells: t.columns.map((c) => c.header) }, ...t.rows], fit(t))
    tables.push(show(t, name, true))
  }
  tables.push(show(main, sheet.name, false))

  const left = new Set(main.rows.map((r) => r.src))
  const removed = original.filter((r) => !left.has(r.src) && r.cells.some((c) => !isEmpty(c)))
  const before = new Map(original.map((r) => [r.src, r.cells]))
  let changedCells = 0
  for (const row of main.rows) {
    main.columns.forEach((c, i) => {
      if (c.src >= 0 && display(row.cells[i], book) !== display(before.get(row.src)?.[c.src], book)) changedCells++
    })
  }
  const kept = new Set(main.columns.map((c) => c.src))
  const count = (rows: { cells: (Cell | undefined)[] }[]) => rows.filter((r) => r.cells.some((c) => !isEmpty(c))).length
  return {
    kind: 'ok',
    bytes: await book.save(),
    preview: {
      steps,
      tables,
      removed: removed.slice(0, PREVIEW_ROWS).map((r) => ({ n: r.src, cells: r.cells.map((c) => display(c, book)) })),
      removedColumns: columns.filter((c) => !kept.has(c.src)).map((c) => c.name),
      sourceColumns: columns.map((c) => c.name),
      stats: { rowsBefore: count(original), rowsAfter: count(main.rows), removedRows: removed.length, changedCells },
      warnings: [...new Set(warnings)]
    }
  }
}
