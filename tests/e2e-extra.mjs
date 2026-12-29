// 수식 차단 흐름, 강제 종료 뒤 남은 AI 실행기 정리를 확인한다. e2e.mjs를 먼저 실행해 AI가 설치된 작업 폴더를 준다.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { join } from 'node:path'
import JSZip from 'jszip'
import { _electron } from 'playwright-core'
const root = join(import.meta.dirname, '..')
const [work, executable] = process.argv.slice(2)
const launch = () => _electron.launch({ args: [...(executable ? [] : [root]), `--user-data-dir=${join(work, 'data')}`], ...(executable && { executablePath: executable }) })
const list = (pid) => (process.platform === 'win32' ? `tasklist /FI "PID eq ${pid}" /NH` : `ps -p ${pid} -o comm=`)
const alive = (pid) => { try { return execSync(list(pid)).toString().includes('llama-server') } catch { return false } }
const pid = () => readFileSync(join(work, 'data/engine.pid'), 'utf8')

let app = await launch()
await (await app.firstWindow()).locator('.status.ready').waitFor({ timeout: 300_000 })
const old = pid()
// Windows에서는 app.process()가 앱이 아니라 앱을 띄운 cmd일 수 있어 앱의 번호를 직접 묻는다.
process.kill(await app.evaluate(() => process.pid), 'SIGKILL')
await new Promise((r) => setTimeout(r, 1000))
console.log('강제 종료 직후 실행기 남음:', alive(old))
app = await launch()
const page = await app.firstWindow()
await page.locator('.status.ready').waitFor({ timeout: 300_000 })
console.log('다시 켠 뒤 예전 실행기 남음:', alive(old))
try {
  const zip = await JSZip.loadAsync(readFileSync(join(root, 'tests/fixtures/재고.xlsx')))
  const sheet = 'xl/worksheets/sheet1.xml'
  zip.file(sheet, (await zip.file(sheet).async('string')).replace(/<v\s*\/>|<v><\/v>/g, '<v>77</v>'))
  const input = join(work, 'files/재고.xlsx')
  writeFileSync(input, await zip.generateAsync({ type: 'nodebuffer' }))
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, input)
  await page.getByRole('button', { name: '엑셀 파일 고르기' }).click()
  await page.getByLabel('질문이나 요청').fill('재고 적은 순으로 정렬해줘')
  await page.getByRole('button', { name: '보내기' }).click()
  const fix = page.getByLabel(/수식을 지금 계산된 값으로/)
  await fix.waitFor({ timeout: 300_000 })
  await page.screenshot({ path: join(work, '9-blocked.png') })
  await fix.check()
  await page.getByRole('button', { name: '동의하고 미리보기' }).click()
  await page.locator('.card').waitFor()
  console.log('확인 전 저장 가능:', await page.getByRole('button', { name: '새 파일로 저장' }).isEnabled())
  await page.screenshot({ path: join(work, '10-warned.png') })
  await page.getByLabel('확인했어요').check()
  copyFileSync(join(root, 'tests/fixtures/재고.xlsx'), input) // 연 뒤에 원본이 바뀐 상황
  await page.getByRole('button', { name: '새 파일로 저장' }).click()
  console.log('원본 변경 감지:', await page.locator('.chat > .note.bad').innerText())
} finally {
  const last = pid()
  await app.close()
  console.log('정상 종료 뒤 실행기 남음:', alive(last))
}
