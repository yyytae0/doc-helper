import type { SheetInfo } from '../core/engine'
import { parseReply, replyJsonSchema, type Operation, type Reply } from '../core/plan'
import { PLAN_SYSTEM, planRequest } from '../core/prompt'
import type { LlamaServer, Message } from './llama'

const flat = (s: string) => s.replace(/\s/g, '').toLowerCase()

/** 작은 모델이 자주 틀리는, 요청과 정반대인 계획을 찾는다. */
export function contradiction(info: SheetInfo, request: string, operations: Operation[]): string | null {
  const asked = flat(request)
  const each = info.columns.find((c) => asked.includes(`${flat(c.name)}별`))
  if (each && operations.some((o) => o.type === 'aggregate' && !o.group_by.length)) return `‘${each.name}’별로 묶어야 하니 group_by에 넣어야 해요.`
  for (const o of operations) {
    const conditions = o.type === 'aggregate' ? o.where : (o.type === 'filter' || o.type === 'highlight') && o.match === 'all' ? o.conditions : []
    const equal = conditions.filter((c) => c.op === 'equals')
    if (equal.some((a, i) => equal.slice(i + 1).some((b) => flat(a.column) === flat(b.column) && a.value !== b.value))) return '한 칸이 동시에 두 값일 수는 없어요. 둘 중 하나면 되는 조건은 match를 any로 써야 해요.'
  }
  if (operations.some((o) => o.type === 'sort') && !/순|정렬|먼저|부터|위로|아래로|차례|오름|내림|앞으로|뒤로/.test(asked)) return '정렬은 요청하지 않았어요. sort를 빼야 해요.'
  for (const o of operations) {
    if (o.type === 'replace' && /[\p{L}\p{N}]/u.test(o.find) && !asked.includes(flat(o.find))) return `“${o.find}”을 바꾸라는 요청은 없었어요. 그 replace를 빼야 해요.`
    if (o.type === 'add_column' && info.columns.some((c) => flat(c.name) === flat(o.new_name))) return `‘${o.new_name}’ 열은 이미 있어요. 요청하지 않은 add_column을 빼야 해요.`
  }
  if (asked.includes('그대로') && operations.some((o) => o.type === 'aggregate') && operations.some((o) => o.type === 'filter')) return '원래 표의 행을 지우면 안 돼요. filter 대신 aggregate의 where에 조건을 써야 해요.'
  const keep = /^(.*?)만남/.exec(asked)?.[1]
  if (keep) {
    const deleted = operations.flatMap((o) => (o.type === 'delete_columns' ? o.columns : []))
    const wrong = deleted.find((name) => keep.includes(flat(name)))
    if (wrong) return `‘${wrong}’ 열은 남겨야 하는데 지우고 있어요. 적은 열만 남기려면 select_columns를 써야 해요.`
  }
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
export async function makePlan<T>(ai: LlamaServer, info: SheetInfo, request: string, check: (reply: Reply) => Promise<T>, signal?: AbortSignal, today?: Date): Promise<{ reply: Reply; result: T; retried: boolean }> {
  const messages: Message[] = [
    { role: 'system', content: PLAN_SYSTEM },
    { role: 'user', content: planRequest(info, request, today) }
  ]
  for (let attempt = 0; ; attempt++) {
    const content = await ai.json(messages, replyJsonSchema, signal)
    try {
      const reply = parseReply(content)
      if (reply.status !== 'ok') reply.operations = []
      else if (!reply.operations.length) throw new Error('operations가 비어 있어요.')
      reply.operations = dropRedundantFilter(reply.operations)
      const mistake = contradiction(info, request, reply.operations)
      if (mistake) throw new Error(mistake)
      return { reply, result: await check(reply), retried: attempt > 0 }
    } catch (error) {
      if (attempt > 0) throw error
      const reason = error instanceof Error && error.name !== 'ZodError' ? error.message : '형식이 맞지 않아요.'
      messages.push({ role: 'assistant', content }, { role: 'user', content: `이 계획은 실행할 수 없다: ${reason}\n고쳐서 다시 답해라. 정할 수 없으면 "ask"로 물어라.` })
    }
  }
}
