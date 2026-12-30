// 함께 배포하는 오픈소스의 라이선스 문서를 모은다.
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
const root = join(import.meta.dirname, '..')
const out = join(root, 'resources/licenses')
const apache = join(out, 'Apache-2.0.txt')
if (!existsSync(apache)) execFileSync('curl', ['-fsSL', '-o', apache, 'https://www.apache.org/licenses/LICENSE-2.0.txt'])
copyFileSync(join(root, 'vendor/engine/mac-arm64/LICENSE'), join(out, 'llama.cpp-MIT.txt'))
copyFileSync(join(root, 'node_modules/pdfjs-dist/cmaps/LICENSE'), join(out, 'pdfjs-cmaps-BSD.txt'))
copyFileSync(join(root, 'vendor/engine/win-x64/LICENSE-LLVM-OpenMP'), join(out, 'LLVM-OpenMP.txt'))
const paths = execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: root, encoding: 'utf8' }).trim().split('\n').slice(1)
for (const name of ['react', 'react-dom', 'scheduler', 'pdfjs-dist']) paths.push(join(root, 'node_modules', name))
const parts = [...new Set(paths)].filter((p) => existsSync(p)).sort().map((dir) => {
  const { name, version, license } = JSON.parse(readFileSync(join(dir, 'package.json')))
  const file = readdirSync(dir).find((f) => /^licen[sc]e/i.test(f))
  return `${'='.repeat(60)}\n${name} ${version} (${license})\n${'='.repeat(60)}\n${file ? readFileSync(join(dir, file), 'utf8') : ''}`
})
writeFileSync(join(out, 'npm-packages.txt'), parts.join('\n\n'))
writeFileSync(join(out, 'README.txt'), `문서도우미에 포함된 오픈소스와 AI 모델

- AI 모델 Qwen3.5-4B, Qwen3.5-9B (Alibaba Cloud Qwen 팀, 양자화 파일: Unsloth): Apache-2.0
- AI 실행기 llama.cpp b13368: MIT
- LLVM OpenMP: Apache-2.0 WITH LLVM-exception
- Microsoft Visual C++ 런타임: Microsoft 재배포 가능 구성 요소
- PDF 글자표(cmaps): Adobe, BSD-3-Clause (pdfjs-cmaps-BSD.txt)
- npm 패키지: npm-packages.txt
- Electron과 Chromium: 앱 폴더의 LICENSE.electron.txt, LICENSES.chromium.html
`)
console.log(readdirSync(out).join(', '))
