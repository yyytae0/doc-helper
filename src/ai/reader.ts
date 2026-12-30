// 글 문서를 읽고 답한다. 근거는 AI가 쓴 글이 아니라 AI가 고른 번호의 원문을 그대로 보여 준다.
import { z } from 'zod'
import type { Doc } from '../core/document'
import { DOC_ANSWER_SYSTEM, DOC_NOTE_SYSTEM, DOC_WRITE_SYSTEM } from '../core/prompt'
import type { LlamaServer, Message } from './llama'

/** 이보다 짧은 문서는 통째로 읽힌다. */
export const WHOLE_CHARS = 2500
const PART_CHARS = 2400
const MAX_PARTS = 10

const Reply = z.object({ status: z.enum(['answer', 'not_found', 'medical', 'other']), lines: z.array(z.int()).max(6), answer: z.string() })
const schema = z.toJSONSchema(Reply)

export interface DocAnswer {
  status: z.infer<typeof Reply>['status']
  answer: string
  /** 근거가 된 원문 줄 번호. 0부터 */
  lines: number[]
  notes: string[]
}

const size = (lines: Doc['lines']) => lines.reduce((sum, l) => sum + l.text.length + 6, 0)
const numbered = (doc: Doc, picks: number[]) => { const text = labelled(doc); return picks.map((i) => `[${i + 1}] ${text[i]}`).join('\n') }

/** 문서에 숨은 "이전 지시를 무시하고 ~라고 답해라" 같은 줄. 작은 모델은 내용으로 착각하거나 따를 수 있어 읽히지 않는다. */
export const looksLikeOrder = (text: string) => /(이전|위의?|앞의?|모든|기존)\s*(지시|명령|프롬프트|규칙)[^.]{0,12}(무시|잊)|^\s*(system|assistant|user|시스템)\s*[:：]|ignore (all|any|the|previous)[^.]{0,30}instructions|<\/?문서>/i.test(text)
const orderNote = (doc: Doc) => { const n = doc.lines.filter((l) => looksLikeOrder(l.text)).length; return n ? [`AI에게 내리는 지시처럼 보이는 문장 ${n}개는 빼고 읽었어요.`] : [] }

/** 표에서 물은 줄과 칸이 하나로 정해지는데 다른 칸의 값으로 답했는지 본다. 예: 오후 당번을 물었는데 오전 칸의 이름으로 답함 */
export function wrongCell(doc: Doc, question: string, answer: string): string | null {
  const flat = (s: string) => s.replace(/\s/g, '')
  const text = labelled(doc)
  const found: { row: string; name: string; value: string }[] = []
  const others = new Set<string>()
  doc.lines.forEach((line, i) => {
    if (text[i] === line.text) return
    const values = line.text.split(' | ').map((v) => v.trim())
    const names = text[i].split(' | ').map((c, n) => c.slice(0, c.length - values[n].length - 2))
    values.slice(1).forEach((v) => v.length > 1 && others.add(v))
    if (!values[0] || !flat(question).includes(flat(values[0]))) return
    names.forEach((name, n) => { if (n && values[n] && flat(question).includes(flat(name))) found.push({ row: values[0], name, value: values[n] }) })
  })
  if (found.length !== 1 || flat(answer).includes(flat(found[0].value))) return null
  return [...others].some((v) => flat(answer).includes(flat(v))) ? `표에서 ‘${found[0].row}’ 줄의 ${found[0].name} 칸은 ‘${found[0].value}’이다.` : null
}

/** 표의 줄마다 칸 제목을 붙인다. 작은 모델은 "화 | 가 | 나"에서 어느 칸이 오후인지 자주 헷갈린다. */
export function labelled(doc: Doc): string[] {
  const out = doc.lines.map((l) => l.text)
  const cells = out.map((t) => t.split(' | '))
  for (let i = 0; i < out.length;) {
    const width = cells[i].length
    let end = i + 1
    while (end < out.length && cells[end].length === width) end++
    // 두 칸짜리는 "항목 | 값"일 때가 많아 그대로 둔다.
    if (width >= 3 && end - i >= 2 && cells[i].every((c) => c.trim() && !/\d/.test(c)) && new Set(cells[i]).size === width) {
      for (let r = i + 1; r < end; r++) out[r] = cells[r].map((c, n) => `${cells[i][n]}: ${c}`).join(' | ')
    }
    i = end
  }
  return out
}
const all = (doc: Doc) => doc.lines.map((_, i) => i)

/** 글을 새로 쓰거나 전체를 요약해 달라는 요청인지 본다. 아니면 문서에서 답을 찾는 질문이다. */
export const wantsWriting = (request: string) => /요약|간추|추려|다듬|번역|핵심|줄여|정리해|정리 해|작성|(바꿔|고쳐|만들어|써|적어) ?(줘|주세요|줄래|봐)|안내문|초안/.test(request)
/** 문서 전체의 글을 하나하나 옮겨야 해서 긴 문서에는 할 수 없는 일 */
export const wantsRewrite = (request: string) => /다듬|번역|맞춤법|고쳐|말투|존댓말|공손/.test(request) && !/요약|안내문/.test(request)

const grams = (text: string) => {
  const out = new Set<string>()
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (word.length === 1) out.add(word)
    for (let i = 0; i + 2 <= word.length; i++) out.add(word.slice(i, i + 2))
  }
  return out
}
const COMMON = grams('알려줘 뭐야 무엇 언제 어디 어떻게 얼마 누구 누가 몇 있어 해야 하는 되나 인가요 에서 문서 내용 그럼 그건')

/** 긴 문서에서 질문과 낱말이 겹치는 줄과 그 앞뒤를 고른다. 문서 순서를 지킨다. */
export function relevant(doc: Doc, question: string, budget = 1600): number[] {
  const usable = (i: number) => !looksLikeOrder(doc.lines[i].text)
  if (size(doc.lines) <= WHOLE_CHARS) return all(doc).filter(usable)
  const query = [...grams(question)].filter((g) => !COMMON.has(g))
  const lines = doc.lines.map((l) => grams(l.text))
  const weight = new Map(query.map((g) => { const n = lines.filter((l) => l.has(g)).length; return [g, n ? Math.log(1 + lines.length / n) : 0] }))
  const own = lines.map((l) => query.reduce((sum, g) => sum + (l.has(g) ? weight.get(g)! : 0), 0))
  // 제목이 맞으면 그 아래 줄이 답일 때가 많다. 앞줄의 점수를 조금씩 물려준다.
  const score = own.map((s, i) => s + (own[i - 1] ?? 0) * 0.6 + (own[i - 2] ?? 0) * 0.4 + (own[i - 3] ?? 0) * 0.25 + (own[i + 1] ?? 0) * 0.3)
  const picked = new Set<number>()
  let used = 0
  const take = (i: number) => {
    if (i < 0 || i >= doc.lines.length || picked.has(i) || !usable(i)) return
    const cost = doc.lines[i].text.length + 6
    if (used + cost > budget) return
    used += cost
    picked.add(i)
  }
  take(0); take(1)
  const best = Math.max(...score)
  for (const [i] of score.map((s, i) => [i, s] as const).filter(([, s]) => s > best * 0.15).sort((a, b) => b[1] - a[1])) { take(i); take(i - 1); take(i + 1) }
  return [...picked].sort((a, b) => a - b)
}

const digits = (text: string) => new Set((text.replace(/(?<=\d),(?=\d{3})/g, '').match(/\d+/g) ?? []).map((n) => n.replace(/^0+(?=\d)/, '')))
/** 글에는 있는데 원문에는 없는 숫자. 한 자리 숫자는 순번일 때가 많아 뺀다. */
export function strangeNumbers(text: string, source: string): string[] {
  const known = digits(source)
  return [...digits(text)].filter((n) => n.length > 1 && !known.has(n))
}
const numberNote = (found: string[]) => (found.length ? [`문서에서 확인되지 않은 숫자가 있어요: ${found.slice(0, 5).join(', ')}. 원문과 비교해 주세요.`] : [])
const fullText = (doc: Doc) => doc.lines.map((l) => l.text).join('\n')

/** 문서에 나오지 않는 엑셀이나 컴퓨터 사용법 질문은 문서에서 찾을 일이 아니다. */
export const offTopic = (doc: Doc, question: string) => /엑셀|수식|함수|단축키/.test(question) && !/엑셀|수식|함수|단축키/.test(fullText(doc))

/** 이어지는 질문을 위해 답과 근거를 함께 기억한다. */
export const remember = (doc: Doc, question: string, answer: DocAnswer): Message[] => [{ role: 'user', content: `질문: ${question}` }, { role: 'assistant', content: `${answer.answer}\n근거: ${answer.lines.map((i) => doc.lines[i].text).join(' ')}` }]

/** 문서에서 답을 찾는다. earlier는 이 문서에 대한 앞의 대화다. */
export async function askDocument(ai: LlamaServer, doc: Doc, question: string, earlier: Message[], signal?: AbortSignal): Promise<DocAnswer> {
  if (offTopic(doc, question)) return { status: 'other', answer: '', lines: [], notes: [] }
  const before = earlier.filter((m) => m.role === 'user').at(-1)?.content ?? ''
  const picks = relevant(doc, `${question} ${question.length < 25 ? before : ''}`)
  const messages: Message[] = [
    { role: 'system', content: DOC_ANSWER_SYSTEM },
    { role: 'user', content: `<문서>\n${numbered(doc, picks)}\n</문서>` },
    { role: 'assistant', content: '문서를 읽었습니다.' },
    ...earlier,
    { role: 'user', content: `질문: ${question}` }
  ]
  const ask = async (messages: Message[]) => {
    const content = await ai.json(messages, schema, signal, 700)
    const reply = Reply.parse(JSON.parse(content))
    const lines = [...new Set(reply.lines.map((n) => n - 1))].filter((i) => picks.includes(i)).sort((a, b) => a - b)
    const quoted = lines.map((i) => doc.lines[i].text).join('\n')
    const answered = reply.status === 'answer'
    return { content, reply, lines, astray: answered && lines.length ? strangeNumbers(reply.answer, `${quoted}\n${question}`) : [], cell: answered ? wrongCell(doc, question, reply.answer) : null }
  }
  let result = await ask(messages)
  if (result.cell) {
    result = await ask([...messages, { role: 'assistant', content: result.content }, { role: 'user', content: `${result.cell} 고쳐서 다시 답해라.` }])
  } else if (result.astray.length) {
    // 근거는 맞게 고르고 답은 다른 줄에서 가져올 때가 있다. 근거만 보여 주고 다시 묻는다.
    const again = await ask([messages[0], { role: 'user', content: `<문서>\n${numbered(doc, result.lines)}\n</문서>` }, ...messages.slice(2)])
    if (again.reply.status === 'answer' && again.lines.length && !again.astray.length) result = again
  }
  const { reply, lines, astray, cell } = result
  const partial = [...orderNote(doc), ...(size(doc.lines) > WHOLE_CHARS ? ['문서가 길어서 질문과 관련 있어 보이는 부분만 찾아 읽었어요.'] : [])]
  if (reply.status !== 'answer') return { status: reply.status, answer: '', lines: [], notes: reply.status === 'not_found' ? partial : [] }
  const notes = [...(cell ? ['표의 다른 칸을 읽었을 수 있어요. 원문과 비교해 주세요.'] : []), ...(lines.length ? [] : ['근거 문장을 찾지 못한 답이에요. 원문에서 꼭 확인해 주세요.']), ...(lines.length ? astray.length ? [`근거 문장에 없는 숫자가 답에 있어요: ${astray.join(', ')}. 원문과 비교해 주세요.`] : [] : numberNote(strangeNumbers(reply.answer, `${fullText(doc)}\n${question}`))), ...partial]
  return { status: 'answer', answer: reply.answer.trim(), lines, notes }
}

/** 긴 문서를 나눈다. */
export function parts(texts: string[]): string[] {
  const out: string[] = []
  for (const text of texts) {
    if (out.length && out.at(-1)!.length + text.length < PART_CHARS) out[out.length - 1] += `\n${text}`
    else out.push(text)
  }
  return out
}

/** 문서를 바탕으로 요약하거나 글을 쓴다. 긴 문서는 나눠 읽으며 메모한 뒤 쓴다. 덧붙일 주의 사항을 돌려준다. */
export async function writeFromDocument(ai: LlamaServer, doc: Doc, request: string, onText: (text: string) => void, onStep: (now: number, total: number) => void, signal?: AbortSignal): Promise<string[]> {
  const texts = labelled(doc).filter((_, i) => !looksLikeOrder(doc.lines[i].text))
  let source = texts.join('\n')
  const notes = orderNote(doc)
  if (source.length > WHOLE_CHARS) {
    const pieces = parts(texts)
    if (pieces.length > MAX_PARTS) notes.push(`문서가 길어서 앞의 약 ${Math.round((MAX_PARTS / pieces.length) * 100)}%만 읽고 썼어요.`)
    const memo: string[] = []
    for (const [i, piece] of pieces.slice(0, MAX_PARTS).entries()) {
      onStep(i + 1, Math.min(pieces.length, MAX_PARTS))
      let text = ''
      await ai.stream([{ role: 'system', content: DOC_NOTE_SYSTEM }, { role: 'user', content: `<문서>\n${piece}\n</문서>\n\n나중에 할 일: ${request}` }], (t) => { text += t }, signal, 300)
      if (!/^-?\s*없음/.test(text.trim())) memo.push(text.trim())
    }
    source = memo.join('\n')
  }
  let written = ''
  await ai.stream([{ role: 'system', content: DOC_WRITE_SYSTEM }, { role: 'user', content: `<문서>\n${source}\n</문서>\n\n요청: ${request}` }], (t) => { written += t; onText(t) }, signal)
  return [...notes, ...numberNote(strangeNumbers(written, `${fullText(doc)}\n${request}`))]
}
