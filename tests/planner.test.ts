import { expect, it } from 'vitest'
import { contradiction, dropRedundantFilter, unnamedDeletes } from '../src/ai/planner'
import { parseReply } from '../src/core/plan'
import type { SheetInfo } from '../src/core/engine'

const info: SheetInfo = { sheet: 's', headerRow: 1, rowCount: 1, notices: [], columns: ['진료과', '성명', '연락처', '금액'].map((name) => ({ name, kind: 'text', samples: [] })) }

it('요청과 정반대인 계획을 찾는다', () => {
  const count = { type: 'aggregate' as const, where: [], metrics: [{ fn: 'count' as const, column: '' }] }
  expect(contradiction(info, '진료과 별 인원', [{ ...count, group_by: [] }])).toContain('group_by')
  expect(contradiction(info, '진료과별 인원', [{ ...count, group_by: ['진료과'] }])).toBeNull()
  expect(contradiction(info, '성명, 연락처만 남기고 다 지워줘', [{ type: 'delete_columns', columns: ['성명', '연락처'] }])).toContain('select_columns')
  expect(contradiction(info, '성명, 연락처만 남기고 다 지워줘', [{ type: 'delete_columns', columns: ['진료과', '금액'] }])).toBeNull()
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
  const reply = parseReply('{"status":"ok","message":"","operations":[{"type":"filter","action":"keep","match":"all","conditions":[{"column":"금액","op":"lt","value":20}]}]}')
  expect(reply.operations[0]).toMatchObject({ conditions: [{ value: '20' }] })
})

it('집계 조건과 같은 filter를 뺀다', () => {
  const conditions = [{ column: '진료과', op: 'equals' as const, value: '내과' }]
  const filter = { type: 'filter' as const, action: 'keep' as const, match: 'all' as const, conditions }
  const aggregate = { type: 'aggregate' as const, group_by: [], where: conditions, metrics: [{ fn: 'count' as const, column: '' }] }
  expect(dropRedundantFilter([filter, aggregate])).toEqual([aggregate])
  expect(dropRedundantFilter([filter, { ...aggregate, where: [] }])).toHaveLength(2)
})
