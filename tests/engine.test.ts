import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { csvToXlsx } from '../src/core/csv'
import { detectHeader, formatPhone, inspect, run, type Fix } from '../src/core/engine'
import type { Operation } from '../src/core/plan'
import { parseDateText, parseNumberText, text } from '../src/core/values'
import { Workbook } from '../src/core/workbook'

const file = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures', name)))
const make = (csv: string) => csvToXlsx(new TextEncoder().encode(csv))

async function ok(bytes: Uint8Array, sheet: string, header: number, ops: Operation[], fixes: Fix[] = []) {
  const result = await run(bytes, sheet, header, ops, fixes)
  if (result.kind !== 'ok') throw new Error(result.kind === 'blocked' ? result.reason : result.kind)
  return result
}
async function grid(bytes: Uint8Array, sheet = 'Sheet1') {
  const data = (await Workbook.load(bytes)).readSheet(sheet)
  return Array.from({ length: data.lastRow }, (_, i) => Array.from({ length: data.width }, (_, c) => text(data.rows.get(i + 1)?.cells[c])))
}
const act = async (csv: string, ...ops: Operation[]) => grid((await ok(await make(csv), 'Sheet1', 1, ops)).bytes)

describe('값 읽기', () => {
  it('한국식 날짜를 읽고 모호한 날짜는 읽지 않는다', () => {
    const same = ['2026-01-05', '2026.1.5', '2026. 1. 5.', '2026년 1월 5일', '20260105', '26.01.05', '2026-01-05(월)'].map((s) => parseDateText(s, 2026)?.serial)
    expect(new Set(same).size).toBe(1)
    expect(parseDateText('03/04/2026')).toBeNull()
    expect(parseDateText('2026-02-30')).toBeNull()
    expect(parseDateText('2026-01-05 13:20')).toBeNull()
  })
  it('앞자리 0이 있는 번호를 숫자로 보지 않는다', () => {
    expect(parseNumberText('00123')).toBeNull()
    expect(parseNumberText('1,234.5')).toBe(1234.5)
    expect(parseNumberText('1,23')).toBeNull()
  })
  it('전화번호를 정리한다', () => {
    expect(['01000001234', '010 0000 1234', '+82 10-0000-1234', '1000001234'].map(formatPhone)).toEqual(Array(4).fill('010-0000-1234'))
    expect(formatPhone('021234567')).toBe('02-123-4567')
    expect(formatPhone('031-123-4567')).toBe('031-123-4567')
    expect(formatPhone('없음')).toBeNull()
    expect(formatPhone('123')).toBeNull()
  })
})

describe('작업', () => {
  const csv = '번호,이름,과,금액\n003,나,내과,300\n001,가,외과,1000\n002,다,내과,\n003,나,내과,300\n'
  it('정렬: 숫자 크기순, 빈칸은 마지막', async () => {
    const rows = await act(csv, { type: 'sort', keys: [{ column: '금액', order: 'desc' }] })
    expect(rows.slice(1).map((r) => r[3])).toEqual(['1000', '300', '300', ''])
    expect(rows[1][0]).toBe('001')
  })
  it('중복 제거, 필터', async () => {
    expect(await act(csv, { type: 'dedupe', columns: ['번호'], keep: 'first' })).toHaveLength(4)
    expect(await act(csv, { type: 'filter', action: 'keep', match: 'all', conditions: [{ column: '과', op: 'equals', value: '외과' }] })).toEqual([['번호', '이름', '과', '금액'], ['001', '가', '외과', '1000']])
    expect(await act(csv, { type: 'filter', action: 'remove', match: 'any', conditions: [{ column: '금액', op: 'is_empty', value: '' }, { column: '금액', op: 'gte', value: '1,000' }] })).toHaveLength(3)
  })
  it('날짜 조건은 표기가 달라도 비교한다', async () => {
    const rows = await act('일\n2026-12-01\n2026.12.15\n20261231\n', { type: 'filter', action: 'keep', match: 'all', conditions: [{ column: '일', op: 'gte', value: '2026-12-15' }] })
    expect(rows).toEqual([['일'], ['2026.12.15'], ['20261231']])
  })
  it('같은 줄의 다른 열과 비교한다', async () => {
    expect(await act('재고,최소\n5,10\n10,10\n,3\n', { type: 'filter', action: 'keep', match: 'all', conditions: [{ column: '재고', op: 'lt', value: '최소' }] })).toEqual([['재고', '최소'], ['5', '10']])
  })
  it('열 작업', async () => {
    expect((await act(csv, { type: 'select_columns', columns: ['이름', '번호'] }))[1]).toEqual(['나', '003'])
    expect((await act(csv, { type: 'move_column', column: '금액', position: 'after', target: '번호' }))[0]).toEqual(['번호', '금액', '이름', '과'])
    expect((await act(csv, { type: 'rename_column', column: '과', new_name: '진료과' }))[0][2]).toBe('진료과')
    expect((await act(csv, { type: 'add_number', new_name: '순번' }))[2].slice(0, 2)).toEqual(['2', '001'])
    expect((await act(csv, { type: 'merge_columns', columns: ['과', '이름'], delimiter: ' ', new_name: '합', keep_original: false }))[1]).toEqual(['003', '내과 나', '300'])
    expect((await act('주소\n서울-강남-역삼\n', { type: 'split_column', column: '주소', delimiter: '-', new_names: ['시', '구'] }))[1]).toEqual(['서울-강남-역삼', '서울', '강남-역삼'])
  })
  it('계산과 날짜 차이', async () => {
    expect((await act('입원,퇴원\n2026-12-01,2026.12.05\n', { type: 'calculate', new_name: '일수', left: '퇴원', operator: '-', right: '입원' }))[1][2]).toBe('4')
    expect((await act('a,b\n0.1,3\n5,0\n', { type: 'calculate', new_name: 'c', left: 'a', operator: '/', right: 'b' })).map((r) => r[2] ?? '')).toEqual(['c', '0.0333333333333333', ''])
    expect((await act('a\n0.1\n', { type: 'calculate', new_name: 'c', left: 'a', operator: '+', right: '0.2' }))[1][1]).toBe('0.3')
  })
  it('찾아 바꾸기와 공백 정리는 앞자리 0을 지키고 특수문자를 그대로 쓴다', async () => {
    expect(await act('a\n 00 1 \n$&<x>\n', { type: 'trim', columns: [] }, { type: 'replace', columns: [], find: '<x>', replace: '&$1"', whole_cell: false })).toEqual([['a'], ['00 1'], ['$&&$1"']])
  })
  it('집계는 새 시트에 만들고 원래 시트를 바꾸지 않는다', async () => {
    const source = await make(csv)
    const result = await ok(source, 'Sheet1', 1, [{ type: 'aggregate', group_by: ['과'], where: [], metrics: [{ fn: 'count', column: '' }, { fn: 'sum', column: '금액' }] }, { type: 'sort', keys: [{ column: '건수', order: 'desc' }] }])
    expect(await grid(result.bytes, '집계')).toEqual([['과', '건수', '금액 합계'], ['내과', '3', '600'], ['외과', '1', '1000']])
    expect(await grid(result.bytes)).toEqual(await grid(source))
    expect(result.preview.stats).toMatchObject({ removedRows: 0, changedCells: 0 })
  })
  it('질문은 파일을 만들지 않고 코드가 센 값으로 답한다', async () => {
    const ask = async (bytes: Uint8Array, sheet: string, header: number, ...ops: Operation[]) => {
      const r = await run(bytes, sheet, header, ops, [], true)
      if (r.kind !== 'answer') throw new Error(r.kind === 'blocked' ? r.reason : r.kind)
      return r.answer
    }
    const source = await make(csv)
    const count = (value: string): Operation => ({ type: 'aggregate', group_by: [], where: [{ column: '과', op: 'equals', value }], metrics: [{ fn: 'count', column: '' }] })
    expect(await ask(source, 'Sheet1', 1, count('내과'))).toMatchObject({ headline: '3건', basis: ['‘과’ 값이 “내과”인 줄만 골라 건수를 구했어요'] })
    expect((await ask(source, 'Sheet1', 1, count('안과'))).headline).toBe('0건')
    expect((await ask(source, 'Sheet1', 1, { type: 'aggregate', group_by: [], where: [], metrics: [{ fn: 'count_distinct', column: '번호' }, { fn: 'sum', column: '금액' }] })).headline).toBe('번호 종류 수 3, 금액 합계 1,600')
    expect(await ask(source, 'Sheet1', 1, { type: 'sort', keys: [{ column: '금액', order: 'desc' }] }, { type: 'limit', count: 1 }, { type: 'select_columns', columns: ['이름', '금액'] })).toMatchObject({ rows: [['가', '1000']], totalRows: 1, canSave: false })
    // 합쳐진 칸 아래의 빈칸도 같은 병동으로 센다
    expect((await ask(file('복잡한파일.xlsx'), '표', 1, { type: 'aggregate', group_by: [], where: [{ column: '병동', op: 'equals', value: '3병동' }], metrics: [{ fn: 'count', column: '' }] })).headline).toBe('2건')
    await expect(ask(file('재고.xlsx'), '재고', 1, { type: 'aggregate', group_by: [], where: [], metrics: [{ fn: 'sum', column: '금액' }] })).rejects.toThrow('저장되지 않은 수식')
  })
  it('없는 열, 잘못된 비교는 거절한다', async () => {
    await expect(act(csv, { type: 'delete_columns', columns: ['주민번호'] })).rejects.toThrow('찾을 수 없어요')
    await expect(act(csv, { type: 'filter', action: 'keep', match: 'all', conditions: [{ column: '이름', op: 'gt', value: '가' }] })).rejects.toThrow('숫자가 아니라서')
  })
})

describe('실제와 비슷한 파일', () => {
  it('제목 줄과 열 정보를 찾는다', async () => {
    const book = await Workbook.load(file('환자명단.xlsx'))
    await book.prepare('환자명단')
    const sheet = book.readSheet('환자명단')
    expect(detectHeader(sheet)).toBe(3)
    const info = inspect(book, sheet)
    expect(info.rowCount).toBe(42)
    expect(info.columns.map((c) => c.kind)).toEqual(['text', 'text', 'text', 'text', 'date', 'date', 'text', 'number'])
  })
  it('정렬해도 행의 짝이 섞이지 않고 제목과 서식이 남는다', async () => {
    const source = file('환자명단.xlsx')
    const result = await ok(source, '환자명단', 3, [{ type: 'sort', keys: [{ column: '퇴원일', order: 'desc' }] }])
    const [a, b] = [await grid(source, '환자명단'), await grid(result.bytes, '환자명단')]
    expect(b.slice(0, 3)).toEqual(a.slice(0, 3))
    expect(b.slice(3).map((r) => r.join('|')).sort()).toEqual(a.slice(3).map((r) => r.join('|')).sort())
    const zip = await JSZip.loadAsync(result.bytes)
    expect(await zip.file('xl/worksheets/sheet1.xml')!.async('string')).toContain('<mergeCell ref="A1:H1"/>')
  })
  it('수식이 있으면 막고, 동의하면 값으로 바꾼다. 합계 줄은 맨 아래에 남는다', async () => {
    const source = file('재고.xlsx')
    const sort: Operation[] = [{ type: 'sort', keys: [{ column: '재고', order: 'asc' }] }]
    expect(await run(source, '재고', 1, sort)).toMatchObject({ kind: 'blocked', fixes: [{ id: 'freezeFormulas' }] })
    // openpyxl은 계산 결과를 저장하지 않는다. 결과를 넣어 엑셀이 저장한 파일처럼 만든다.
    const zip = await JSZip.loadAsync(source)
    const path = 'xl/worksheets/sheet1.xml'
    const xml = await zip.file(path)!.async('string')
    expect(await run(source, '재고', 1, sort, ['freezeFormulas'])).toMatchObject({ kind: 'blocked', fixes: [] })
    zip.file(path, xml.replace(/<v\s*\/>|<v><\/v>/g, '<v>77</v>'))
    const result = await ok(await zip.generateAsync({ type: 'uint8array' }), '재고', 1, sort, ['freezeFormulas'])
    const rows = await grid(result.bytes, '재고')
    expect(rows.at(-1)![0]).toBe('합계')
    const stock = rows.slice(1, -1).map((r) => Number(r[2]))
    expect(stock).toEqual([...stock].sort((a, b) => a - b))
    expect((await JSZip.loadAsync(result.bytes)).file(/charts\/chart/)).toHaveLength(1)
  })
  it('수식이 있어도 자리를 옮기지 않는 작업은 수식을 지킨다', async () => {
    const result = await ok(file('재고.xlsx'), '재고', 1, [{ type: 'trim', columns: [] }, { type: 'style', bold_header: true, borders: true, auto_width: true, freeze_header: true }])
    const xml = await (await JSZip.loadAsync(result.bytes)).file('xl/worksheets/sheet1.xml')!.async('string')
    expect(xml).toContain('<f>C2*E2</f>')
    expect(xml).toContain('state="frozen"')
  })
  it('병합과 메모는 동의해야 옮긴다', async () => {
    const source = file('복잡한파일.xlsx')
    const sort: Operation[] = [{ type: 'sort', keys: [{ column: '점수', order: 'asc' }] }]
    const blocked = await run(source, '표', 1, sort)
    expect(blocked).toMatchObject({ kind: 'blocked', fixes: [{ id: 'unmerge' }, { id: 'dropComments' }] })
    const result = await ok(source, '표', 1, sort, ['unmerge', 'dropComments'])
    expect(await grid(result.bytes, '표')).toEqual([['병동', '이름', '점수'], ['3병동', '나', '1'], ['5병동', '다', '2'], ['3병동', '가', '3']])
    const table = await ok(source, '표기능', 1, [{ type: 'sort', keys: [{ column: '값', order: 'asc' }] }])
    expect((await JSZip.loadAsync(table.bytes)).file(/tables\//)).toHaveLength(0)
  })
  it('한글 Windows CSV를 읽고 앞자리 0을 지킨다', async () => {
    expect((await grid(await csvToXlsx(file('검사일정.csv'))))[1]).toEqual(['0012', '홍길동', 'X-ray', '2026-12-30', '금식, 필요'])
  })
  it('1만 행을 5초 안에 처리한다', async () => {
    const start = performance.now()
    const result = await ok(file('큰파일.xlsx'), '환자명단', 3, [
      { type: 'format_date', columns: ['입원일', '퇴원일'], format: 'yyyy-mm-dd' }, { type: 'format_phone', columns: ['연락처'] },
      { type: 'dedupe', columns: ['등록번호'], keep: 'first' }, { type: 'sort', keys: [{ column: '입원일', order: 'desc' }] }
    ])
    expect(result.preview.stats).toMatchObject({ rowsBefore: 10002, rowsAfter: 10000, removedRows: 2 })
    expect(performance.now() - start).toBeLessThan(5000)
  })
})
