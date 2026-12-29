import { expect, it } from 'vitest'
import { contradiction, dropRedundantFilter, unnamedDeletes, settleAggregate, settleFollowUp, settleKeep, settleMatch, settleMode } from '../src/ai/planner'
import { parseReply, type Operation } from '../src/core/plan'
import type { SheetInfo } from '../src/core/engine'

const info: SheetInfo = { sheet: 's', headerRow: 1, rowCount: 1, notices: [], columns: ['진료과', '성명', '연락처', '금액'].map((name) => ({ name, kind: 'text', samples: [] })) }

it('요청과 정반대인 계획을 찾는다', () => {
  const count = { type: 'aggregate' as const, where: [], metrics: [{ fn: 'count' as const, column: '' }] }
  expect(contradiction(info, '진료과 별 인원', [{ ...count, group_by: [] }])).toContain('group_by')
  expect(contradiction(info, '진료과별 인원', [{ ...count, group_by: ['진료과'] }])).toBeNull()
  const drop: Operation[] = [{ type: 'delete_columns', columns: ['성명', '연락처'] }]
  expect(settleKeep(info, '성명, 연락처만 남기고 다 지워줘', drop)).toEqual([{ type: 'select_columns', columns: ['성명', '연락처'] }])
  expect(settleKeep(info, '성명이 홍길동인 줄만 남기고 성명 지워줘', drop)).toEqual(drop)
  expect(settleKeep(info, '성명, 연락처만 남기고 다 지워줘', [{ type: 'delete_columns', columns: ['진료과', '금액'] }])[0].type).toBe('delete_columns')
  expect(contradiction(info, '연락처 형식 통일', [{ type: 'replace', columns: ['연락처'], find: '없음', replace: '', whole_cell: true }])).toContain('replace')
  expect(contradiction(info, '금액 열 지워줘', [{ type: 'sort', keys: [{ column: '성명', order: 'asc' }] }])).toContain('sort')
  const eq = (value: string) => ({ column: '진료과', op: 'equals' as const, value })
  expect(contradiction(info, '내과랑 외과', [{ type: 'filter', action: 'keep', match: 'all', conditions: [eq('내과'), eq('외과')] }])).toContain('any')
})

it('요청에 없는 열을 지우면 알려 준다', () => {
  expect(unnamedDeletes('필요 없는 열 지워줘', [{ type: 'delete_columns', columns: ['금액'] }])).toEqual(['금액'])
  expect(unnamedDeletes('금액 열 지워줘', [{ type: 'delete_columns', columns: ['금액'] }])).toEqual([])
})

it('따옴표 없는 숫자도 받는다', () => {
  const reply = parseReply('{"status":"edit","message":"","operations":[{"type":"filter","action":"keep","match":"all","conditions":[{"column":"금액","op":"lt","value":20}]}]}')
  expect(reply.operations[0]).toMatchObject({ conditions: [{ value: '20' }] })
})

it('집계 조건과 같은 filter를 뺀다', () => {
  const conditions = [{ column: '진료과', op: 'equals' as const, value: '내과' }]
  const filter = { type: 'filter' as const, action: 'keep' as const, match: 'all' as const, conditions }
  const aggregate = { type: 'aggregate' as const, group_by: [], where: conditions, metrics: [{ fn: 'count' as const, column: '' }] }
  expect(dropRedundantFilter([filter, aggregate])).toEqual([aggregate])
  expect(dropRedundantFilter([filter, { ...aggregate, where: [] }])).toHaveLength(2)
})

it('질문과 수정을 구분한다', () => {
  const mode = (request: string, status: 'edit' | 'answer', operation: Operation) => settleMode(request, { status, message: '', operations: [operation] }).status
  const count: Operation = { type: 'aggregate', group_by: [], where: [], metrics: [{ fn: 'count', column: '' }] }
  const remove: Operation = { type: 'delete_columns', columns: ['성별'] }
  expect(mode('몇 명이야?', 'edit', count)).toBe('answer')
  expect(mode('몇 명이야?', 'answer', count)).toBe('answer')
  expect(mode('성별 열 지워줘', 'answer', { type: 'select_columns', columns: ['성명'] })).toBe('edit')
  // 표를 고치는 작업은 어떤 말로 물어도 미리보기를 거친다
  expect(mode('성별 열 지우면 어때?', 'answer', remove)).toBe('edit')
})
it('한 열의 두 값은 둘 중 하나로 고친다', () => {
  const pick = (...values: string[]): Operation => ({ type: 'filter', action: 'keep', match: 'all', conditions: values.map((value) => ({ column: '진료과', op: 'equals', value })) })
  expect(settleMatch([pick('내과', '외과')])[0]).toMatchObject({ match: 'any' })
  expect(settleMatch([pick('내과')])[0]).toMatchObject({ match: 'all' })
})

it('집계 뒤의 거르기와 필요 없는 묶기를 바로잡는다', () => {
  const where = [{ column: '진료과', op: 'equals' as const, value: '내과' }]
  const count: Operation = { type: 'aggregate', group_by: [], where: [], metrics: [{ fn: 'count', column: '' }] }
  const reply = (operations: Operation[]) => ({ status: 'answer' as const, message: '', operations })
  expect(settleAggregate(info, '내과 몇 명이야?', reply([count, { type: 'filter', action: 'keep', match: 'all', conditions: where }]))).toEqual([{ ...count, where }])
  expect(settleAggregate(info, '내과 몇 명이야?', reply([{ ...count, group_by: ['진료과'], where }]))).toEqual([{ ...count, where }])
  expect(settleAggregate(info, '진료과별 인원 많은 순', reply([{ ...count, group_by: ['진료과'] }, { type: 'sort', keys: [{ column: '진료과', order: 'desc' }] }]))[1]).toEqual({ type: 'sort', keys: [{ column: '건수', order: 'desc' }] })
  expect(settleAggregate(info, '진료과별로 내과 몇 명이야?', reply([{ ...count, group_by: ['진료과'], where }]))).toEqual([{ ...count, group_by: ['진료과'], where }])
})

it('이어지는 질문은 앞의 조건을 이어받는다', () => {
  const is = (column: string, value: string) => ({ column, op: 'equals' as const, value })
  const count = (...where: ReturnType<typeof is>[]): Operation => ({ type: 'aggregate', group_by: [], where, metrics: [{ fn: 'count', column: '' }] })
  const only = (...conditions: ReturnType<typeof is>[]): Operation => ({ type: 'filter', action: 'keep', match: 'all', conditions })
  const answer = (...operations: Operation[]) => ({ status: 'answer' as const, message: '', operations })
  const before = answer(count(is('진료과', '내과')))
  expect(settleFollowUp('그중 여자는?', answer(only(is('성별', '여'))), before).operations).toEqual([count(is('진료과', '내과'), is('성별', '여'))])
  expect(settleFollowUp('그중 여자는?', answer(count(is('성별', '여'))), before).operations).toEqual([count(is('진료과', '내과'), is('성별', '여'))])
  expect(settleFollowUp('그럼 외과는?', answer(only(is('진료과', '외과'))), before).operations).toEqual([count(is('진료과', '외과'))])
  // 이름을 물으면 줄을 보여 주되 앞의 조건은 지킨다
  expect(settleFollowUp('그중 여자는 누구야?', answer(only(is('성별', '여'))), before).operations).toEqual([only(is('진료과', '내과')), only(is('성별', '여'))])
  // 새 요청에는 앞 조건을 섞지 않는다
  expect(settleFollowUp('여자는 몇 명이야?', answer(count(is('성별', '여'))), before).operations).toEqual([count(is('성별', '여'))])
})
