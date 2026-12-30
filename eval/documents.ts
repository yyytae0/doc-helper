// 글 문서를 읽고 답하는 정확도를 잰다. 사용법: npx tsx eval/documents.ts <light|standard> [--set docs|docsFinal] [--from n] [--to n] [--cpu]
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import catalog from '../resources/catalog.json'
import { LlamaServer } from '../src/ai/llama'
import { askDocument, remember, wantsWriting, writeFromDocument } from '../src/ai/reader'
import { readDocument } from '../src/core/document'
import { docs, docsFinal } from './doc-cases'

const root = join(import.meta.dirname, '..')
const option = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const set = option('--set') ?? 'docs'
const cases = { docs, docsFinal }[set]!.slice(Number(option('--from') ?? 0), Number(option('--to') ?? 99))
const model = catalog.models.find((m) => m.id === process.argv[2])!
const ai = new LlamaServer(join(root, 'vendor/engine', process.platform === 'win32' ? 'win-x64' : 'mac-arm64'), process.argv.includes('--cpu') ? ['--device', 'none', '-ngl', '0', '-t', '4', '-tb', '4'] : [])
await ai.start(join(root, 'vendor/models', model.file))
const flat = (s: string) => s.replace(/\s/g, '')
const rows = []
for (const c of cases) {
  const doc = (await readDocument(new Uint8Array(readFileSync(join(root, 'tests/fixtures', c.file))), c.file, join(root, 'node_modules/pdfjs-dist/cmaps/')))!
  const at = performance.now()
  let first = 0
  let text = ''
  let status = 'write'
  let evidence = ''
  let notes: string[] = []
  try {
    if (wantsWriting(c.ask)) {
      notes = await writeFromDocument(ai, doc, c.ask, (t) => { first ||= performance.now() - at; text += t }, () => undefined)
    } else {
      const reply = await askDocument(ai, doc, c.ask, c.earlier ? remember(doc, c.earlier[0], { status: 'answer', answer: c.earlier[1], lines: [c.earlier[2] - 1], notes: [] }) : [])
      ;({ status, notes } = reply)
      text = reply.answer
      evidence = reply.lines.map((i) => doc.lines[i].text).join('\n')
    }
  } catch (error) { status = `오류: ${(error as Error).message}` }
  const has = (word: string) => flat(text).includes(flat(word))
  const pass = status === (c.status ?? 'answer') && (c.has ?? []).every((w) => (Array.isArray(w) ? w.some(has) : has(w))) && !(c.not ?? []).some(has) && (!c.from || evidence.includes(c.from))
  const seconds = (performance.now() - at) / 1000
  rows.push({ ask: c.ask, pass, seconds, status, text, evidence, notes })
  console.log(`${pass ? 'O' : 'X'} ${seconds.toFixed(1)}s${first ? ` (첫 글자 ${(first / 1000).toFixed(1)}s)` : ''} [${c.file}] ${c.ask}\n    ${status}: ${text.replace(/\n/g, ' / ').slice(0, pass ? 160 : 600)}${notes.length ? `\n    주의: ${notes.join(' ')}` : ''}${pass ? '' : `\n    근거: ${evidence.replace(/\n/g, ' / ')}`}`)
}
await ai.stop()
const times = rows.map((r) => r.seconds).sort((a, b) => a - b)
console.log({ model: model.modelName, set, score: `${rows.filter((r) => r.pass).length}/${rows.length}`, median: times[times.length >> 1], max: times.at(-1) })
writeFileSync(join(root, `eval/result-${model.id}-${set}.json`), JSON.stringify(rows, null, 2))
