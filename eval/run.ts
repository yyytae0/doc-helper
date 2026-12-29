// 사용법: npx tsx eval/run.ts <light|standard> [--cpu] [--set main|holdout|used|final] [--from n] [--to n]
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import catalog from '../resources/catalog.json'
import { LlamaServer } from '../src/ai/llama'
import { makePlan } from '../src/ai/planner'
import { inspect, run } from '../src/core/engine'
import type { Operation } from '../src/core/plan'
import { PLAN_SYSTEM } from '../src/core/prompt'
import { text } from '../src/core/values'
import { Workbook } from '../src/core/workbook'
import { cases as main, final, holdout, used } from './cases'

const root = join(import.meta.dirname, '..')
const [id] = process.argv.slice(2)
const cpu = process.argv.includes('--cpu')
const option = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const set = option('--set') ?? 'main'
const cases = { main, holdout, used, final }[set]!.slice(Number(option('--from') ?? 0), Number(option('--to') ?? 99))
const model = catalog.models.find((m) => m.id === id)!
const engine = process.platform === 'win32' ? 'win-x64' : 'mac-arm64'
const ai = new LlamaServer(join(root, 'vendor/engine', engine), cpu ? ['--device', 'none', '-ngl', '0', '-t', '4', '-tb', '4'] : [])
const today = new Date(2026, 11, 29)

/** 서식과 새 열 이름을 빼고 결과를 비교한다. */
async function outcome(bytes: Uint8Array, sheet: string, header: number, ops: Operation[]) {
  const result = await run(bytes, sheet, header, ops)
  if (result.kind !== 'ok') return `blocked:${result.reason}`
  const book = await Workbook.load(result.bytes)
  return JSON.stringify(book.sheets.map((s) => {
    const data = book.readSheet(s.name)
    return Array.from({ length: data.lastRow }, (_, r) => Array.from({ length: data.width }, (_, c) => text(data.rows.get(r + 1)?.cells[c])))
  }))
}

const started = performance.now()
await ai.start(join(root, 'vendor/models', model.file))
const loaded = performance.now()
await ai.warmUp(PLAN_SYSTEM)
console.log(`모델 준비 ${((loaded - started) / 1000).toFixed(1)}초, 안내문 읽기 ${((performance.now() - loaded) / 1000).toFixed(1)}초`)
const rows = []
for (const c of cases) {
  const bytes = new Uint8Array(readFileSync(join(root, 'tests/fixtures', c.file)))
  const book = await Workbook.load(bytes)
  await book.prepare(c.sheet)
  const info = inspect(book, book.readSheet(c.sheet), c.header)
  const at = performance.now()
  let got = ''
  let pass = false
  let retried = false
  try {
    const plan = await makePlan(ai, info, c.ask, async (r) => (r.status === 'ok' ? outcome(bytes, c.sheet, c.header, r.operations) : ''), undefined, today)
    retried = plan.retried
    got = JSON.stringify(plan.reply.status === 'ok' ? plan.reply.operations : { [plan.reply.status]: plan.reply.message })
    pass = c.want === 'blocked' ? String(plan.result).startsWith('blocked') : typeof c.want === 'string' ? plan.reply.status === c.want : plan.reply.status === 'ok' && plan.result === (await outcome(bytes, c.sheet, c.header, c.want))
  } catch (error) {
    got = `오류: ${(error as Error).message}`
  }
  const seconds = (performance.now() - at) / 1000
  rows.push({ ask: c.ask, pass, retried, seconds, got })
  console.log(`${pass ? 'O' : 'X'} ${seconds.toFixed(1)}s${retried ? ' 재시도' : ''} ${c.ask}${pass ? '' : `\n    ${got}`}`)
}
await ai.stop()
const scored = set === 'main' ? rows.slice(0, 30) : rows
const times = rows.map((r) => r.seconds).sort((a, b) => a - b)
const summary = { model: model.modelName, cpu, score: `${scored.filter((r) => r.pass).length}/${scored.length}`, firstTry: scored.filter((r) => r.pass && !r.retried).length, median: times[times.length >> 1], max: times.at(-1) }
console.log(summary)
writeFileSync(join(root, `eval/result-${id}-${set}${cpu ? '-cpu' : ''}.json`), JSON.stringify({ summary, rows }, null, 2))
