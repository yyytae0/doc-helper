export type Value = string | number | boolean | null

export interface Cell {
  v: Value
  /** 숫자 값이 날짜 서식으로 표시되는지 */
  date?: boolean
  /** styles.xml의 cellXfs 순번 */
  s: number
  formula?: boolean
  error?: boolean
  /** 바꾸지 않은 셀은 원래 XML을 그대로 다시 쓴다 */
  raw?: string
}

const DAY = 86_400_000
const EPOCH = Date.UTC(1899, 11, 30)

export const serialToDate = (serial: number) => new Date(EPOCH + Math.round(serial * DAY))

export function ymdToSerial(y: number, m: number, d: number): number | null {
  const time = Date.UTC(y, m - 1, d)
  const date = new Date(time)
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null
  // 1900-03-01 이전은 엑셀의 윤년 오류 때문에 일련번호가 어긋나므로 다루지 않는다.
  const serial = Math.round((time - EPOCH) / DAY)
  return serial >= 61 && y <= 2200 ? serial : null
}

export interface ParsedDate {
  serial: number
  twoDigitYear: boolean
}

/** 한국에서 흔한 날짜 표기만 읽는다. 월/일 순서가 모호한 표기(03/04/2026)는 읽지 않는다. */
export function parseDateText(input: string, thisYear = new Date().getFullYear()): ParsedDate | null {
  const text = input.normalize('NFKC').trim().replace(/\s*\(?[일월화수목금토](요일)?\)$/, '')
  let m = /^(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*[일.]?$/.exec(text) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(text)
  if (m) {
    const serial = ymdToSerial(+m[1], +m[2], +m[3])
    return serial === null ? null : { serial, twoDigitYear: false }
  }
  m = /^['’]?(\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*[일.]?$/.exec(text)
  if (!m) return null
  const short = +m[1]
  const year = 2000 + short <= thisYear + 5 ? 2000 + short : 1900 + short
  const serial = ymdToSerial(year, +m[2], +m[3])
  return serial === null ? null : { serial, twoDigitYear: true }
}

/** 숫자로 봐도 정보가 사라지지 않는 글자만 숫자로 읽는다. "00123"은 숫자가 아니다. */
export function parseNumberText(input: string): number | null {
  const text = input.trim().replace(/\s*(원|명|개|건)$/, '')
  if (!/^[+-]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(text)) return null
  if (/^[+-]?0\d/.test(text)) return null
  const digits = text.replace(/\D/g, '')
  if (digits.length > 15) return null
  return Number(text.replace(/,/g, ''))
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

export function formatSerial(serial: number): string {
  if (serial >= 0 && serial < 1) {
    const time = serialToDate(serial)
    return `${pad(time.getUTCHours())}:${pad(time.getUTCMinutes())}`
  }
  const d = serialToDate(serial)
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  return serial % 1 === 0 ? day : `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

export const isEmpty = (cell: Cell | undefined) =>
  !cell || cell.v === null || (typeof cell.v === 'string' && cell.v.trim() === '')

/** 검색, 비교, AI 전달에 쓰는 글자 */
export function text(cell: Cell | undefined): string {
  if (!cell || cell.v === null) return ''
  if (typeof cell.v === 'number') return cell.date ? formatSerial(cell.v) : String(cell.v)
  if (typeof cell.v === 'boolean') return cell.v ? 'TRUE' : 'FALSE'
  return cell.v
}

export function numeric(cell: Cell | undefined): number | null {
  if (!cell || cell.error) return null
  if (typeof cell.v === 'number') return cell.date ? null : cell.v
  return typeof cell.v === 'string' ? parseNumberText(cell.v) : null
}

export function dateSerial(cell: Cell | undefined): number | null {
  if (!cell || cell.error) return null
  if (typeof cell.v === 'number') return cell.date && cell.v >= 1 ? cell.v : null
  return typeof cell.v === 'string' ? (parseDateText(cell.v)?.serial ?? null) : null
}

export type Kind = 'date' | 'number' | 'text' | 'empty'

export function kindOf(cells: (Cell | undefined)[]): Kind {
  let filled = 0
  let dates = 0
  let numbers = 0
  for (const cell of cells) {
    if (isEmpty(cell)) continue
    filled++
    if (dateSerial(cell) !== null) dates++
    else if (numeric(cell) !== null) numbers++
  }
  if (!filled) return 'empty'
  if (dates / filled >= 0.8) return 'date'
  if ((numbers + (dates && numbers ? dates : 0)) / filled >= 0.8) return 'number'
  return 'text'
}
