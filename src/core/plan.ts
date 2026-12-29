import { z } from 'zod'

const name = z.string().min(1).max(100)
const names = z.array(name).min(1).max(40)
/** 빈 배열은 모든 열을 뜻한다. */
const namesOrAll = z.array(name).max(40)

/** 모델이 숫자를 따옴표 없이 쓰려 할 때 억지로 글자를 쓰게 하면 답이 무너진다. 숫자도 받아서 글자로 바꾼다. */
const scalar = (max: number, min = 0) => z.union([z.string().min(min).max(max), z.number()])

const RawCondition = z.object({
  column: name,
  op: z.enum(['equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty']),
  value: scalar(200)
})
const conditions = z.array(RawCondition).min(1).max(12)
const match = z.enum(['all', 'any'])

const RawOperation = z.union([
  z.object({ type: z.literal('sort'), keys: z.array(z.object({ column: name, order: z.enum(['asc', 'desc']) })).min(1).max(5) }),
  z.object({ type: z.literal('filter'), action: z.enum(['keep', 'remove']), match, conditions }),
  z.object({ type: z.literal('limit'), count: z.int().min(1).max(1000) }),
  z.object({ type: z.literal('dedupe'), columns: names, keep: z.enum(['first', 'last']) }),
  z.object({ type: z.literal('delete_columns'), columns: names }),
  z.object({ type: z.literal('select_columns'), columns: names }),
  z.object({ type: z.literal('move_column'), column: name, position: z.enum(['first', 'last', 'before', 'after']), target: z.string().max(100) }),
  z.object({ type: z.literal('rename_column'), column: name, new_name: name }),
  z.object({ type: z.literal('add_column'), new_name: name, value: scalar(200) }),
  z.object({ type: z.literal('add_number'), new_name: name }),
  z.object({ type: z.literal('calculate'), new_name: name, left: scalar(100, 1), operator: z.enum(['+', '-', '*', '/']), right: scalar(100, 1) }),
  z.object({ type: z.literal('trim'), columns: namesOrAll }),
  z.object({ type: z.literal('format_date'), columns: names, format: z.enum(['yyyy-mm-dd', 'yyyy.mm.dd', 'yyyy/mm/dd', 'yyyy년 m월 d일', 'yyyymmdd']) }),
  z.object({ type: z.literal('format_phone'), columns: names }),
  z.object({ type: z.literal('format_number'), columns: names, decimals: z.int().min(0).max(4) }),
  z.object({ type: z.literal('replace'), columns: namesOrAll, find: scalar(200, 1), replace: scalar(200), whole_cell: z.boolean() }),
  z.object({ type: z.literal('fill_empty'), columns: names, value: scalar(200, 1) }),
  z.object({ type: z.literal('split_column'), column: name, delimiter: z.string().min(1).max(5), new_names: z.array(name).min(2).max(8) }),
  z.object({ type: z.literal('merge_columns'), columns: z.array(name).min(2).max(8), delimiter: z.string().max(5), new_name: name, keep_original: z.boolean() }),
  z.object({
    type: z.literal('aggregate'),
    group_by: z.array(name).max(4),
    where: z.array(RawCondition).max(8),
    metrics: z.array(z.object({ fn: z.enum(['count', 'count_distinct', 'sum', 'average', 'min', 'max']), column: z.string().max(100) })).min(1).max(8)
  }),
  z.object({ type: z.literal('highlight'), color: z.enum(['yellow', 'red', 'green', 'blue']), match, conditions }),
  z.object({ type: z.literal('style'), bold_header: z.boolean(), borders: z.boolean(), auto_width: z.boolean(), freeze_header: z.boolean() })
])

const RawReply = z.object({
  status: z.enum(['edit', 'answer', 'write', 'ask', 'unsupported', 'medical']),
  message: z.string().max(300),
  operations: z.array(RawOperation).max(10)
})

type Texts<T> = T extends string | number ? (string extends T ? string : number extends T ? (T extends number ? T : string) : T) : T extends (infer U)[] ? Texts<U>[] : T extends object ? { [K in keyof T]: K extends 'value' | 'find' | 'replace' | 'left' | 'right' ? string : Texts<T[K]> } : T
export type Condition = Texts<z.infer<typeof RawCondition>>
export type Operation = Texts<z.infer<typeof RawOperation>>
export type Reply = Omit<z.infer<typeof RawReply>, 'operations'> & { operations: Operation[] }

const SCALARS = new Set(['value', 'find', 'replace', 'left', 'right'])
export function parseReply(json: string): Reply {
  const data: unknown = JSON.parse(json, (key, value) => (SCALARS.has(key) && typeof value === 'number' ? String(value) : value))
  return RawReply.parse(data) as Reply
}

export const replyJsonSchema = z.toJSONSchema(RawReply)

const OPS: Record<Condition['op'], (v: string) => string> = {
  equals: (v) => `“${v}”인`,
  not_equals: (v) => `“${v}”이 아닌`,
  contains: (v) => `“${v}”을 포함하는`,
  not_contains: (v) => `“${v}”을 포함하지 않는`,
  starts_with: (v) => `“${v}”로 시작하는`,
  gt: (v) => `${v}보다 큰(이후인)`,
  gte: (v) => `${v} 이상인(이후이거나 같은)`,
  lt: (v) => `${v}보다 작은(이전인)`,
  lte: (v) => `${v} 이하인(이전이거나 같은)`,
  is_empty: () => '비어 있는',
  is_not_empty: () => '비어 있지 않은'
}
const q = (list: string[]) => list.map((n) => `‘${n}’`).join(', ')
const where = (list: Condition[], how: 'all' | 'any') =>
  list.map((c) => `‘${c.column}’ 값이 ${OPS[c.op](c.value)}`).join(how === 'all' ? ' 동시에 ' : ' 또는 ')
const FN = { count: '건수', count_distinct: '종류 수', sum: '합계', average: '평균', min: '최솟값', max: '최댓값' }
export const metricName = (m: { fn: keyof typeof FN; column: string }) => (m.fn === 'count' ? FN.count : `${m.column} ${FN[m.fn]}`)
export const COLORS = { yellow: ['노란색', 'FFF2A8'], red: ['빨간색', 'FFC9C9'], green: ['초록색', 'CFEFD3'], blue: ['파란색', 'CFE3FF'] } as const

/** 실제로 실행할 내용을 그대로 설명한다. AI가 쓴 문장이 아니다. asking이면 파일을 고치지 않는 질문의 근거로 쓴다. */
export function describe(op: Operation, asking = false): string {
  if (asking && op.type === 'filter') return `${where(op.conditions, op.match)} 줄${op.action === 'keep' ? '만 골랐어요' : '은 뺐어요'}`
  if (asking && op.type === 'aggregate') {
    return `${op.where.length ? `${where(op.where, 'all')} 줄만 골라 ` : ''}${op.group_by.length ? `${q(op.group_by)}별로 ` : ''}${op.metrics.map(metricName).join(', ')}를 구했어요`
  }
  switch (op.type) {
    case 'limit': return `위에서부터 ${op.count}줄만 남기기`
    case 'sort': return `${op.keys.map((k) => `‘${k.column}’ ${k.order === 'asc' ? '오름차순(작은 값·과거·가나다 먼저)' : '내림차순(큰 값·최근 먼저)'}`).join(', 그다음 ')}으로 정렬`
    case 'filter': return `${where(op.conditions, op.match)} 행${op.action === 'keep' ? '만 남기고 나머지 삭제' : ' 삭제'}`
    case 'dedupe': return `${q(op.columns)} 값이 같은 행은 ${op.keep === 'first' ? '맨 위' : '맨 아래'} 하나만 남기고 삭제`
    case 'delete_columns': return `${q(op.columns)} 열 삭제`
    case 'select_columns': return `${q(op.columns)} 열만 이 순서로 남기고 나머지 열 삭제`
    case 'move_column': return `‘${op.column}’ 열을 ${{ first: '맨 앞', last: '맨 뒤', before: `‘${op.target}’ 앞`, after: `‘${op.target}’ 뒤` }[op.position]}으로 이동`
    case 'rename_column': return `‘${op.column}’ 열 이름을 ‘${op.new_name}’로 변경`
    case 'add_column': return `‘${op.new_name}’ 열을 맨 뒤에 추가${op.value ? ` (모든 행에 “${op.value}” 입력)` : ' (빈칸)'}`
    case 'add_number': return `맨 앞에 ‘${op.new_name}’ 열을 추가하고 1부터 번호 매기기`
    case 'calculate': return `‘${op.new_name}’ 열 추가: ${op.left} ${op.operator.replace('*', '×').replace('/', '÷')} ${op.right}`
    case 'trim': return `${op.columns.length ? `${q(op.columns)} 열` : '모든 열'}의 앞뒤 공백과 겹친 공백 정리`
    case 'format_date': return `${q(op.columns)} 날짜를 ${op.format} 형식으로 통일`
    case 'format_phone': return `${q(op.columns)} 전화번호를 010-0000-0000 형식으로 통일`
    case 'format_number': return `${q(op.columns)} 숫자에 천 단위 쉼표 표시${op.decimals ? ` (소수 ${op.decimals}자리)` : ''}`
    case 'replace': return `${op.columns.length ? `${q(op.columns)} 열` : '모든 열'}에서 “${op.find}”${op.whole_cell ? '인 칸' : ''}을 “${op.replace}”로 바꾸기`
    case 'fill_empty': return `${q(op.columns)} 열의 빈칸을 “${op.value}”로 채우기`
    case 'split_column': return `‘${op.column}’ 열을 “${op.delimiter}” 기준으로 ${q(op.new_names)} 열로 나누기`
    case 'merge_columns': return `${q(op.columns)} 열을 합쳐 ‘${op.new_name}’ 열 만들기${op.keep_original ? '' : ' (원래 열은 삭제)'}`
    case 'aggregate': return `${op.where.length ? `${where(op.where, 'all')} 행만 골라 ` : ''}${op.group_by.length ? `${q(op.group_by)}별 ` : '전체 '}${op.metrics.map(metricName).join(', ')}를 새 시트에 정리`
    case 'highlight': return `${where(op.conditions, op.match)} 행을 ${COLORS[op.color][0]}으로 표시`
    case 'style': return `표 꾸미기: ${[op.bold_header && '제목 줄 강조', op.borders && '테두리', op.auto_width && '열 너비 맞춤', op.freeze_header && '제목 줄 고정'].filter(Boolean).join(', ') || '변경 없음'}`
  }
}
