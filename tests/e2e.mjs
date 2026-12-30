// 빌드한 앱을 실제로 실행해 설치부터 저장까지 확인한다. 사용법: node tests/e2e.mjs <작업 폴더> [모델 id]
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { _electron } from 'playwright-core'

const root = join(import.meta.dirname, '..')
const [work, id = 'light', executable] = process.argv.slice(2)
mkdirSync(join(work, 'files'), { recursive: true })
const input = join(work, 'files', '환자명단.xlsx')
copyFileSync(join(root, 'tests/fixtures/환자명단.xlsx'), input)
const hash = () => createHash('sha256').update(readFileSync(input)).digest('hex')
const before = hash()
const app = await _electron.launch({ args: [...(executable ? [] : [root]), `--user-data-dir=${join(work, 'data')}`], ...(executable && { executablePath: executable }) })
const page = await app.firstWindow()
const problems = []
page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
page.on('pageerror', (e) => problems.push(String(e)))
const shot = (name) => page.screenshot({ path: join(work, `${name}.png`) })
const step = (name) => console.log(`${(performance.now() / 1000).toFixed(1)}s ${name}`)
try {
  const install = page.getByRole('button', { name: /설치하기/ })
  await page.locator('.setup, .work').first().waitFor()
  if (await install.count()) {
    if (executable && existsSync(join(root, 'dist/usb'))) { // USB 폴더가 없으면 인터넷에서 받는다
      await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, join(root, 'dist/usb'))
      await page.getByRole('button', { name: 'USB 폴더 직접 고르기' }).click()
      await page.getByText('USB에서 설치 파일을 찾았어요').first().waitFor()
    }
    await shot('1-setup')
    await page.locator(`.model:has-text("${id === 'light' ? '가벼움' : '표준'}")`).click()
    await install.click()
  }
  await page.locator('.work').waitFor({ timeout: 1_500_000 })
  await page.locator('.status.ready').waitFor({ timeout: 300_000 })
  step('AI 준비')
  if (process.platform === 'win32') {
    const ps = (script) => execSync(`powershell -NoProfile -Command "${script}"`, { encoding: 'utf8' }).trim()
    console.log('런타임 위치:\n' + ps("(Get-Process llama-server).Modules | Where-Object ModuleName -match 'vcruntime|msvcp' | ForEach-Object FileName"))
    const outside = ps("$ids = (Get-Process DocHelper,llama-server).Id; Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess -and $_.State -eq 'Established' -and $_.RemoteAddress -notin '127.0.0.1','::1' } | ForEach-Object { $_.RemoteAddress }")
    console.log('설치 뒤 외부 연결:', outside || '없음')
  }
  await shot('2-empty')
  /** 적어서 보내고 새 답이 끝날 때까지 기다린다. */
  const ask = async (text) => {
    const count = await page.locator('.assistant').count()
    await page.getByLabel('질문이나 요청').fill(text)
    await page.getByRole('button', { name: '보내기' }).click()
    const reply = page.locator('.assistant').nth(count)
    await reply.waitFor()
    await page.getByRole('button', { name: '보내기' }).waitFor({ timeout: 300_000 })
    return reply
  }
  const expect = (ok, what) => { if (!ok) throw new Error(`확인 실패: ${what}`); step(what) }

  const letter = await ask('12월 직원 회의 안내문을 세 줄로 써줘. 날짜는 비워줘')
  expect(await letter.getByRole('button', { name: '복사' }).count(), '파일 없이 글쓰기')
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, input)
  await page.getByRole('button', { name: '파일 열기' }).click()
  await page.locator('.head').waitFor()
  await shot('3-open')

  const first = await ask('내과 환자 몇 명이야?')
  await shot('4-answer')
  console.log('표 스크롤 위치:', await page.locator('.panel .grid').evaluate((e) => e.scrollTop))
  expect(/^\d+건$/.test(await first.locator('.big').innerText()), `질문: ${await first.locator('.big').innerText()}`)
  const second = await ask('그중 여자는?')
  expect(/내과.*여/s.test(await second.locator('.basis').innerText()), `이어서 질문: ${await second.locator('.big').innerText()}`)
  expect(readdirSync(join(work, 'files')).length === 1 && !(await page.locator('.card').count()), '질문만으로는 파일이 생기지 않음')

  const edit = await ask('등록번호 중복 지우고 연락처 형식 맞추고 입원일 최신순으로 정렬해줘')
  await edit.locator('.card').waitFor()
  await shot('5-preview')
  const agree = edit.getByLabel('확인했어요')
  if (await agree.count()) await agree.check()
  await edit.getByRole('button', { name: '새 파일로 저장' }).click()
  await edit.getByRole('button', { name: '폴더에서 보기' }).waitFor()
  await shot('6-saved')
  expect(readdirSync(join(work, 'files')).length === 2, `저장: ${readdirSync(join(work, 'files')).join(', ')}`)
  if (hash() !== before) throw new Error('원본이 바뀌었다')

  // 대화가 길어져도 스크롤은 대화 영역에만 하나 있어야 한다.
  const scroll = await page.evaluate(() => {
    const log = document.querySelector('.log')
    const one = log.querySelector('.assistant')
    for (let i = 0; i < 60; i++) log.append(one.cloneNode(true))
    const root = document.documentElement
    const page = document.querySelector('.page')
    return { 대화: log.scrollHeight > log.clientHeight, 창: root.scrollHeight > root.clientHeight || document.body.scrollHeight > root.clientHeight, 화면: page.scrollHeight > page.clientHeight }
  })
  await shot('7-long')
  expect(scroll.대화 && !scroll.창 && !scroll.화면, `스크롤 하나: ${JSON.stringify(scroll)}`)
  // 글 문서: 종류마다 열리는지, 답의 근거가 원문에 표시되는지 본다.
  const openDoc = async (name) => {
    const path = join(work, 'files', name)
    copyFileSync(join(root, 'tests/fixtures', name), path)
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, path)
    await page.getByRole('button', { name: '다른 파일' }).click()
    await page.locator('.filebar h1', { hasText: name }).waitFor()
    return page.locator('.paper').innerText()
  }
  await page.getByRole('button', { name: '대화 지우기' }).click()
  for (const [name, word] of [['교육안내.txt', '본관 3층'], ['당번표.docx', '화 | 이시험'], ['한글샘플.hwp', '원본 HWP'], ['회의록.hwpx', '정샘플'], ['업무지침.pdf', '여름휴가']]) {
    expect((await openDoc(name)).includes(word), `열기: ${name}`)
  }
  const found = await ask('여름휴가는 며칠까지 쓸 수 있어?')
  await shot('8-document')
  expect(/5일/.test(await found.innerText()) && /여름휴가/.test(await page.locator('.paper .changed').first().innerText()), '문서 질문과 근거 표시')
  await openDoc('교육안내.txt')
  const summary = await ask('두 줄로 요약해줘')
  await summary.getByRole('button', { name: '워드 파일로 저장' }).click()
  await page.locator('.event', { hasText: '_글_' }).waitFor()
  await shot('9-summary')
  expect(readdirSync(join(work, 'files')).some((f) => /^교육안내_글_.*docx$/.test(f)), '요약을 워드로 저장')

  const outside = await page.evaluate(() => fetch('https://example.com').then(() => '열림', () => '막힘'))
  console.log('화면에서 외부 접속:', outside)
  await page.getByRole('button', { name: 'AI 설정' }).click()
  await shot('10-settings')
  console.log(await page.locator('.setup .note').allInnerTexts())
  console.log('앱 로그:\n' + readFileSync(join(work, 'data/app.log'), 'utf8'))
  console.log('화면 오류:', problems.filter((p) => !p.includes('example.com')))
} catch (error) {
  await shot('error')
  console.log('실패:', error, problems)
  process.exitCode = 1
} finally { await app.close() }
