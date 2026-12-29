// 설치 파일, AI 파일, 설명서를 USB에 넣을 폴더로 모은다. 결과를 exFAT 또는 NTFS USB에 복사한다.
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const root = join(import.meta.dirname, '..')
const out = join(root, 'dist/usb/DocHelper')
const installers = readdirSync(join(root, 'dist')).filter((f) => /^DocHelper-.*\.(exe|dmg)$/.test(f))
if (!installers.length) throw new Error('먼저 npm run dist:win 또는 npm run dist:mac 을 실행하세요.')
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'models'), { recursive: true })
const copy = (from, to) => copyFileSync(from, to, constants.COPYFILE_FICLONE)
for (const file of installers) copy(join(root, 'dist', file), join(out, file))
for (const { file } of JSON.parse(readFileSync(join(root, 'resources/catalog.json'))).models) {
  const from = join(root, 'vendor/models', file)
  if (!existsSync(from)) throw new Error(`AI 파일이 없습니다: ${file} (npm run assets)`)
  copy(from, join(out, 'models', file))
}
copy(join(root, 'docs/USER-GUIDE.md'), join(out, '사용설명서.md'))
console.log('USB 폴더:', out, readdirSync(out).join(', '))
