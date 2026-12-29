import type { SheetInfo } from '../core/engine'
import { metricName, parseReply, replyJsonSchema, type Condition, type Operation, type Reply } from '../core/plan'
import { PLAN_SYSTEM, planRequest } from '../core/prompt'
import type { LlamaServer, Message } from './llama'

const flat = (s: string) => s.replace(/\s/g, '').toLowerCase()

const QUESTION = /몇|얼마|누구|누가|언제|뭐야|뭐지|뭔가|무엇|있어|있나|인가요|세줘|세어|알려|궁금|\?$/
const EDIT = /남겨|남기고|지워|지우|삭제|없애|빼줘|빼고|정렬|바꿔|바꾸|고쳐|통일|맞춰|추가|만들어|넣어|옮겨|옮기|칠해|표시해|꾸며|저장|시트|채워|나눠|합쳐|중복/
const READ_ONLY = new Set(['filter', 'sort', 'limit', 'dedupe', 'select_columns', 'calculate', 'aggregate'])

/** 작업은 맞는데 질문인지 수정인지만 틀리게 적은 계획은 다시 시키지 않고 바로잡는다. */
export function settleMode(request: string, reply: Reply): Reply {
  const asked = flat(request)
  const readOnly = reply.operations.every((o) => READ_ONLY.has(o.type))
  if (reply.status === 'answer' && (!readOnly || (EDIT.test(asked) && !QUESTION.test(asked)))) return { ...reply, status: 'edit' }
  if (reply.status === 'edit' && readOnly && QUESTION.test(asked) && !EDIT.test(asked)) return { ...reply, status: 'answer' }
  return reply
}

/** 한 열이 두 값 중 하나인 줄을 고르면서 all로 적은 조건은 any가 맞다. all이면 늘 0줄이다. */
export function settleMatch(operations: Operation[]): Operation[] {
  return operations.map((o) => {
    if ((o.type !== 'filter' && o.type !== 'highlight') || o.match !== 'all' || o.conditions.length < 2) return o
    const [first] = o.conditions
    const either = o.conditions.every((c) => c.op === 'equals' && flat(c.column) === flat(first.column)) && new Set(o.conditions.map((c) => c.value)).size > 1
    return either ? { ...o, match: 'any' } : o
  })
}

/** 고칠 방법이 하나뿐인 집계 실수를 바로잡는다. */
export function settleAggregate(info: SheetInfo, request: string, reply: Reply): Operation[] {
  const asked = flat(request)
  const known = (name: string) => info.columns.some((c) => flat(c.name) === flat(name))
  const out: Operation[] = []
  for (const o of reply.operations) {
    const last = out.at(-1)
    // 집계한 뒤에 원래 표의 열로 거르려는 조건은 집계 조건이다.
    if (o.type === 'filter' && o.action === 'keep' && (o.match === 'all' || o.conditions.length === 1) && last?.type === 'aggregate' && o.conditions.every((c) => known(c.column) && !last.group_by.some((g) => flat(g) === flat(c.column)))) {
      out[out.length - 1] = { ...last, where: [...last.where, ...o.conditions.filter((c) => !last.where.some((w) => JSON.stringify(w) === JSON.stringify(c)))] }
    } else if (o.type === 'select_columns' && last?.type === 'aggregate' && !o.columns.every((c) => [...last.group_by, ...last.metrics.map(metricName)].some((n) => flat(n) === flat(c)))) {
      continue // 집계표에 없는 원래 열을 고르려는 군더더기다.
    } else if (o.type === 'delete_columns' && last?.type === 'select_columns' && !o.columns.some((c) => last.columns.includes(c))) {
      continue // 이미 빠진 열을 또 지우려 한다.
    } else if (o.type === 'sort' && last?.type === 'aggregate' && o.keys.length === 1 && last.group_by.includes(o.keys[0].column) && /많은|적은|높은|낮은/.test(asked)) {
      out.push({ ...o, keys: [{ ...o.keys[0], column: metricName(last.metrics[0]) }] }) // "많은 사람부터"는 이름이 아니라 구한 값의 순서다.
    } else out.push(o)
  }
  // 한 값으로 고정한 열로 다시 묶으면 답이 표로 나올 뿐이다. "3병동은 몇 번이야?"에는 숫자로 답한다.
  if (reply.status !== 'answer') return out
  return out.map((o) => (o.type === 'aggregate' ? { ...o, group_by: o.group_by.filter((g) => asked.includes(`${flat(g)}별`) || !o.where.some((w) => w.op === 'equals' && flat(w.column) === flat(g))) } : o))
}

const conditionsOf = (o: Operation): Condition[] => (o.type === 'aggregate' ? o.where : o.type === 'filter' && o.action === 'keep' && (o.match === 'all' || o.conditions.length === 1) ? o.conditions : [])

/**
 * "그중 여자는?"처럼 이어지는 요청에서 앞의 조건이 빠지면 그럴듯한 틀린 답이 나온다.
 * 앞 조건을 이어받게 하고, 숫자를 물은 뒤의 짧은 물음에는 같은 방식의 숫자로 답하게 한다.
 */
export function settleFollowUp(request: string, reply: Reply, previous: Reply | undefined): Reply {
  if (!previous?.operations.length || !reply.operations.length) return reply
  const asked = flat(request)
  const narrowing = /그중|이중에|거기서|거기에서|여기서|그사람들|그환자들/.test(asked)
  const same = (a: Condition, b: Condition) => flat(a.column) === flat(b.column)
  const before = previous.operations.flatMap(conditionsOf)
  let { operations } = reply
  const counted = previous.operations.findLast((o) => o.type === 'aggregate')
  const [only] = operations
  if (previous.status === 'answer' && counted?.type === 'aggregate' && operations.length === 1 && only.type === 'filter' && conditionsOf(only).length && !EDIT.test(asked) && !/누구|누가|명단|목록|이름|보여|알려/.test(asked)) {
    const now = conditionsOf(only)
    return { ...reply, status: 'answer', operations: [{ ...counted, where: [...before.filter((b) => !now.some((n) => same(n, b))), ...now] }] }
  }
  if (!narrowing) return reply
  const missing = before.filter((b) => !operations.flatMap(conditionsOf).some((c) => same(c, b)))
  if (missing.length) {
    const [first, ...rest] = operations
    operations = first.type === 'aggregate' ? [{ ...first, where: [...missing, ...first.where] }, ...rest] : [{ type: 'filter', action: 'keep', match: 'all', conditions: missing }, ...operations]
  }
  return { ...reply, operations }
}

/** "성명, 연락처만 남기고"라는데 그 열을 지우려는 계획은 적은 열만 남기는 작업으로 바꾼다. */
export function settleKeep(info: SheetInfo, request: string, operations: Operation[]): Operation[] {
  const keep = keptColumns(info, request)
  return operations.map((o) => (o.type === 'delete_columns' && o.columns.some((c) => keep.includes(c)) ? { type: 'select_columns', columns: keep } : o))
}
function keptColumns(info: SheetInfo, request: string): string[] {
  const part = /^(.*?)만남/.exec(flat(request))?.[1] ?? ''
  if (/(줄|행|사람|환자|직원|것|인)$/.test(part)) return [] // 열이 아니라 줄을 고르는 말이다
  return info.columns.map((c) => c.name).filter((name) => part.includes(flat(name)))
}

/** 이어지는 대화. json은 앞 요청에 AI가 낸 계획이다. */
export interface Turn {
  request: string
  json: string
}

/** 작은 모델이 자주 틀리는, 요청과 정반대인 계획을 찾는다. */
export function contradiction(info: SheetInfo, request: string, operations: Operation[], earlier = ''): string | null {
  const said = flat(earlier + request)
  const asked = flat(request)
  const each = info.columns.find((c) => asked.includes(`${flat(c.name)}별`))
  if (each && operations.some((o) => o.type === 'aggregate' && !o.group_by.length)) return `‘${each.name}’별로 묶어야 하니 group_by에 넣어야 해요.`
  for (const o of operations) {
    const conditions = o.type === 'aggregate' ? o.where : (o.type === 'filter' || o.type === 'highlight') && o.match === 'all' ? o.conditions : []
    const equal = conditions.filter((c) => c.op === 'equals')
    if (equal.some((a, i) => equal.slice(i + 1).some((b) => flat(a.column) === flat(b.column) && a.value !== b.value))) return '한 칸이 동시에 두 값일 수는 없어요. 둘 중 하나면 되는 조건은 match를 any로 써야 해요.'
  }
  if (operations.some((o) => o.type === 'sort') && !/순|정렬|먼저|부터|위로|아래로|차례|오름|내림|앞으로|뒤로|제일|가장|최고|최대|최소|상위|하위|많은|적은|큰|높은|낮은|최근|오래/.test(said)) return '정렬은 요청하지 않았어요. sort를 빼야 해요.'
  for (const o of operations) {
    if (o.type === 'replace' && /[\p{L}\p{N}]/u.test(o.find) && !said.includes(flat(o.find))) return `“${o.find}”을 바꾸라는 요청은 없었어요. 그 replace를 빼야 해요.`
    if (o.type === 'add_column' && info.columns.some((c) => flat(c.name) === flat(o.new_name))) return `‘${o.new_name}’ 열은 이미 있어요. 요청하지 않은 add_column을 빼야 해요.`
  }
  if (asked.includes('그대로') && operations.some((o) => o.type === 'aggregate') && operations.some((o) => o.type === 'filter')) return '원래 표의 행을 지우면 안 돼요. filter 대신 aggregate의 where에 조건을 써야 해요.'
  return null
}

/** 집계 조건과 똑같은 filter는 원래 표의 행만 지울 뿐 집계 결과를 바꾸지 않으므로 뺀다. */
export function dropRedundantFilter(operations: Operation[]): Operation[] {
  return operations.filter((o, i) => {
    const next = operations[i + 1]
    return !(o.type === 'filter' && o.action === 'keep' && (o.match === 'all' || o.conditions.length === 1) && next?.type === 'aggregate' && JSON.stringify(o.conditions) === JSON.stringify(next.where))
  })
}

/** 요청에 이름이 나오지 않은 열을 지우면 사용자에게 한 번 더 확인시킨다. */
export function unnamedDeletes(request: string, operations: Operation[]): string[] {
  const asked = flat(request)
  return operations.flatMap((o) => (o.type === 'delete_columns' ? o.columns : [])).filter((name) => !asked.includes(flat(name)))
}

/**
 * 요청을 작업 계획으로 바꾼다. check는 계획을 실제로 실행해 보고 문제가 있으면 오류를 던진다.
 * 한 번 틀리면 이유를 알려 주고 한 번만 다시 시킨다.
 */
export async function makePlan<T>(ai: LlamaServer, info: SheetInfo, request: string, check: (reply: Reply) => Promise<T>, signal?: AbortSignal, today?: Date, earlier: Turn[] = []): Promise<{ reply: Reply; result: T; retried: boolean }> {
  const messages: Message[] = [
    { role: 'system', content: PLAN_SYSTEM },
    ...[...earlier.map((t) => t.request), request].flatMap((text, i): Message[] => [
      // 표 정보는 첫 요청에만 붙인다.
      { role: 'user', content: i ? `요청: ${text.trim()}` : planRequest(info, text, today) },
      ...(earlier[i] ? [{ role: 'assistant' as const, content: earlier[i].json }] : [])
    ])
  ]
  for (let attempt = 0; ; attempt++) {
    const content = await ai.json(messages, replyJsonSchema, signal)
    try {
      let reply = parseReply(content)
      if (reply.status !== 'edit' && reply.status !== 'answer') reply.operations = []
      else if (!reply.operations.length) throw new Error('operations가 비어 있어요.')
      reply = settleMode(request, { ...reply, operations: settleKeep(info, request, settleMatch(dropRedundantFilter(reply.operations))) })
      reply = settleFollowUp(request, { ...reply, operations: settleAggregate(info, request, reply) }, earlier.length ? JSON.parse(earlier.at(-1)!.json) as Reply : undefined)
      const mistake = contradiction(info, request, reply.operations, earlier.map((t) => t.request).join(' '))
      if (mistake) throw new Error(mistake)
      return { reply, result: await check(reply), retried: attempt > 0 }
    } catch (error) {
      if (attempt > 0) throw error
      const reason = error instanceof Error && error.name !== 'ZodError' ? error.message : '형식이 맞지 않아요.'
      messages.push({ role: 'assistant', content }, { role: 'user', content: `이 계획은 실행할 수 없다: ${reason}\n이유에 맞게 계획을 고쳐서 다시 답해라.` })
    }
  }
}
