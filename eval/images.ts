// 문서 사진의 글자를 얼마나 정확하고 빠르게 옮기는지 잰다. 사용법: npx tsx eval/images.ts <light|standard> [--tokens n] [--only 이름]
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import catalog from '../resources/catalog.json'
import { LlamaServer, type Message } from '../src/ai/llama'

const VISION = {
  light: { url: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/mmproj-F16.gguf', sha256: 'cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864' },
  standard: { url: 'https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/3885219b6810b007914f3a7950a8d1b469d598a5/mmproj-F16.gguf', sha256: 'f70dc3509053962b0d0d3ee8a7eacebf5d60aa560cad78254ae8698516ae029f' }
}
const root = join(import.meta.dirname, '..')
const id = process.argv[2] as keyof typeof VISION
const option = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const model = catalog.models.find((m) => m.id === id)!
const vision = join(root, `vendor/models/mmproj-${id}.gguf`)
if (!existsSync(vision)) execFileSync('curl', ['-fL', '--retry', '5', '-sS', '-o', vision, VISION[id].url], { stdio: 'inherit' })
if (createHash('sha256').update(readFileSync(vision)).digest('hex') !== VISION[id].sha256) throw new Error('해시가 다릅니다')

const answers = JSON.parse(readFileSync(join(root, 'eval/images/answers.json'), 'utf8')) as Record<string, { rows?: string[][]; lines?: string[] }>
const ai = new LlamaServer(join(root, 'vendor/engine', process.platform === 'win32' ? 'win-x64' : 'mac-arm64'), ['--mmproj', vision, '--image-max-tokens', option('--tokens') ?? '1600'])
const at0 = performance.now()
await ai.start(join(root, 'vendor/models', model.file))
console.log(`준비 ${((performance.now() - at0) / 1000).toFixed(1)}s, 컴퓨터 메모리 ${(totalmem() / 2 ** 30).toFixed(0)}GB`)
const flat = (s: string) => s.normalize('NFKC').replace(/\s/g, '')
const schema = (item: object) => ({ type: 'object', properties: { rows: { type: 'array', items: item } }, required: ['rows'], additionalProperties: false })
for (const [name, answer] of Object.entries(answers)) {
  if (option('--only') && !name.includes(option('--only')!)) continue
  const image = `data:image/jpeg;base64,${readFileSync(join(root, 'eval/images', `${name}.jpg`)).toString('base64')}`
  const ask = answer.rows
    ? '사진 속 표를 제목 줄부터 빠짐없이 그대로 옮겨 적어라. 표의 한 줄이 rows의 한 항목이고, 그 안에 칸의 글자를 순서대로 적는다. 글자나 숫자를 고치거나 짐작하지 않는다. 읽을 수 없는 글자는 ?로 적는다.'
    : '사진 속 글을 줄마다 빠짐없이 그대로 옮겨 적어라. 한 줄이 rows의 한 항목이다. 고치거나 짐작하지 않는다. 읽을 수 없는 글자는 ?로 적는다.'
  const content = [{ type: 'image_url', image_url: { url: image } }, { type: 'text', text: ask }]
  const at = performance.now()
  try {
    const got = JSON.parse(await ai.json([{ role: 'user', content }] as unknown as Message[], schema(answer.rows ? { type: 'array', items: { type: 'string' } } : { type: 'string' }), undefined, 2500)).rows as (string | string[])[]
    const seconds = ((performance.now() - at) / 1000).toFixed(0)
    const want = answer.rows ?? answer.lines!.map((l) => [l])
    const have = got.map((r) => (Array.isArray(r) ? r : [r]))
    let right = 0
    const wrong: string[] = []
    want.forEach((row, r) => row.forEach((cell, c) => { if (flat(have[r]?.[c] ?? '') === flat(cell)) right++; else wrong.push(`${cell} → ${have[r]?.[c] ?? '없음'}`) }))
    const total = want.flat().length
    console.log(`${name}: ${right}/${total}칸 정확, ${seconds}초, 줄 ${have.length}/${want.length}${wrong.length ? `\n    ${wrong.slice(0, 14).join('\n    ')}` : ''}`)
    writeFileSync(join(root, `eval/result-image-${id}-${name}.json`), JSON.stringify(got))
  } catch (error) { console.log(`${name}: 실패 ${((performance.now() - at) / 1000).toFixed(0)}초 ${(error as Error).message}`) }
}
await ai.stop()
