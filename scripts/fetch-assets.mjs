// 개발자 PC에서만 실행한다. AI 실행기와 모델을 내려받아 해시를 확인한다.
// 사용법: node scripts/fetch-assets.mjs [engine] [light] [standard]   (생략하면 전부)
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const BUILD = 'b13368'
const ENGINES = [
  { dir: 'mac-arm64', file: `llama-${BUILD}-bin-macos-arm64.tar.gz`, sha256: '615d610946ca893197d29d6fe4fced29db4a65aafc06c6883617902cdf8b066c' },
  { dir: 'win-x64', file: `llama-${BUILD}-bin-win-cpu-x64.zip`, sha256: '6ddc1b22f4d41c191097cb1474e6ccc64d76f006c2b178cb04c61e64cddc103f' }
]
const { models } = JSON.parse(readFileSync(join(root, 'resources/catalog.json'), 'utf8'))
// Windows의 Git에 든 tar는 zip을 풀지 못하므로 시스템 tar를 쓴다.
const TAR = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar'
const want = process.argv.slice(2)
const wanted = (name) => want.length === 0 || want.includes(name)

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function download(url, target, expected) {
  if (existsSync(target) && (await sha256(target)) === expected) return console.log('이미 있음:', target)
  mkdirSync(dirname(target), { recursive: true })
  const part = `${target}.part`
  console.log('내려받는 중:', url)
  execFileSync('curl', ['-fL', '--retry', '5', '-C', '-', '-sS', '-o', part, url], { stdio: 'inherit' })
  const actual = await sha256(part)
  if (actual !== expected) {
    rmSync(part)
    throw new Error(`해시가 다릅니다: ${target}\n기대 ${expected}\n실제 ${actual}`)
  }
  renameSync(part, target)
  console.log('완료:', target, statSync(target).size)
}

// Windows용 실행기는 Visual C++ 런타임이 필요하다. 인터넷이 없는 PC에는 없을 수 있어 Microsoft 공식 배포본에서 꺼내 함께 넣는다.
async function addVcRuntime(out) {
  const sha = 'cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b'
  const file = join(root, 'vendor/archives/VC_redist.x64.exe')
  await download(`https://download.visualstudio.microsoft.com/download/pr/ced55bd0-7b56-4221-832d-ba87f2f40e8c/${sha.toUpperCase()}/VC_redist.x64.exe`, file, sha)
  const work = join(root, 'vendor/archives/vc')
  rmSync(work, { recursive: true, force: true })
  const bytes = readFileSync(file)
  const unpack = (cab, dir) => {
    mkdirSync(dir, { recursive: true })
    execFileSync(TAR, ['-xf', cab, '-C', dir])
    return readdirSync(dir).map((name) => join(dir, name))
  }
  let found = 0
  for (let at = bytes.indexOf('MSCF\0\0\0\0'), n = 0; at >= 0; at = bytes.indexOf('MSCF\0\0\0\0', at + 4), n++) {
    const size = bytes.readUInt32LE(at + 8)
    if (size < 1_000_000 || at + size > bytes.length) continue
    mkdirSync(work, { recursive: true })
    const cab = join(work, `${n}.cab`)
    writeFileSync(cab, bytes.subarray(at, at + size))
    for (const inner of unpack(cab, join(work, `${n}`))) {
      if (readFileSync(inner).subarray(0, 4).toString() !== 'MSCF') continue
      for (const dll of unpack(inner, `${inner}.d`)) {
        const name = /[\\/](msvcp140|vcruntime140|vcruntime140_1)\.dll_amd64$/.exec(dll)?.[1]
        if (name) { copyFileSync(dll, join(out, `${name}.dll`)); found++ }
      }
    }
  }
  rmSync(work, { recursive: true, force: true })
  if (found !== 3) throw new Error(`Visual C++ 런타임 파일을 ${found}개만 찾았습니다.`)
  console.log('Visual C++ 런타임 추가 완료')
}

if (wanted('engine')) {
  for (const engine of ENGINES) {
    if (process.platform === 'win32' && engine.dir !== 'win-x64') continue // 심볼릭 링크가 있어 Windows에서 풀 수 없다
    const archive = join(root, 'vendor/archives', engine.file)
    await download(`https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}/${engine.file}`, archive, engine.sha256)
    const out = join(root, 'vendor/engine', engine.dir)
    rmSync(out, { recursive: true, force: true })
    mkdirSync(out, { recursive: true })
    // macOS와 Windows 10 이상의 tar(bsdtar)는 zip과 cab도 푼다.
    execFileSync(TAR, ['-xf', archive, '-C', out, ...(engine.dir === 'mac-arm64' ? ['--strip-components', '1'] : [])])
    // 서버 실행에 필요한 파일만 남긴다.
    const keep = /^(llama-server(\.exe)?|(lib)?(llama-server-impl|llama-common|llama|mtmd|ggml(-(?!rpc-server).*)?)(\.[\d.]+)?\.(dll|dylib)|libomp\.dll|LICENSE.*)$/
    for (const file of readdirSync(out)) if (!keep.test(file)) rmSync(join(out, file), { recursive: true })
  }
  await addVcRuntime(join(root, 'vendor/engine/win-x64'))
}
for (const model of models) {
  if (wanted(model.id)) await download(model.url, join(root, 'vendor/models', model.file), model.sha256)
}
