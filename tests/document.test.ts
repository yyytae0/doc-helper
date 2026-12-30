import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { expect, it } from 'vitest'
import { docs, docsFinal } from '../eval/doc-cases'
import { askDocument, labelled, parts, relevant, looksLikeOrder, strangeNumbers, wrongCell, wantsRewrite, wantsWriting } from '../src/ai/reader'
import type { LlamaServer } from '../src/ai/llama'
import { readDocument, type Doc } from '../src/core/document'
import { textToDocx } from '../src/core/docx'
import { joinLines } from '../src/core/pdf'
import { tidy } from '../src/shared/tidy'

const root = join(import.meta.dirname, '..')
const read = (name: string, bytes: Uint8Array = new Uint8Array(readFileSync(join(root, 'tests/fixtures', name)))) => readDocument(bytes, name, join(root, 'node_modules/pdfjs-dist/cmaps/'))
const lines = async (name: string) => (await read(name))!.lines.map((l) => l.text)

it('글자 파일은 한글 윈도우 글자표도 읽고, 표면 엑셀로 넘긴다', async () => {
  expect(await lines('교육안내.txt')).toContain('3. 장소: 본관 3층 회의실')
  expect(await read('표.txt', new TextEncoder().encode('이름\t점수\n가\t1\n나\t2\n'))).toBeNull()
})
it('워드는 표를 칸으로 나누고 글상자를 한 번만 읽는다', async () => {
  const text = await lines('당번표.docx')
  expect(text).toContain('화 | 이시험 | 박예시')
  expect(text.filter((t) => t.includes('글상자'))).toHaveLength(1)
})
it('한글 파일을 읽는다', async () => {
  expect(await lines('회의록.hwpx')).toContain('낙상 예방 표지판 교체 | 노란색 표지판 12개 구매 | 정샘플 | 12월 20일')
  expect(await lines('한글샘플.hwp')).toEqual(['첫 문단...', '이것은 원본 HWP 파일의 내용입니다.', 'ABC | 123'])
})
it('PDF를 쪽 번호와 함께 읽고, 스캔본은 이유를 알린다', async () => {
  const doc = (await read('업무지침.pdf'))!
  expect(doc.lines.find((l) => l.text.startsWith('검사실 |'))).toEqual({ text: '검사실 | 340 | 임임시', page: 5 })
  await expect(read('스캔본.pdf')).rejects.toThrow('스캔')
})
it('손상되거나 잠긴 파일은 쉬운 말로 알린다', async () => {
  for (const name of ['a.docx', 'a.hwpx', 'a.hwp', 'a.pdf']) await expect(read(name, new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/손상/)
  const ole = new Uint8Array(600)
  ole.set([0xd0, 0xcf, 0x11, 0xe0])
  await expect(read('a.hwp', ole)).rejects.toThrow('.hwpx나 PDF')
  await expect(read('a.docx', ole)).rejects.toThrow('암호')
  await expect(read('a.txt', new TextEncoder().encode('  \n'))).rejects.toThrow('글자가 없어요')
})
it('PDF의 이어지는 줄은 합치고 표의 칸은 나눈다', () => {
  const at = (text: string, x: number, y: number, width: number) => ({ text, x, y, width, height: 10 })
  expect(joinLines([at('가운데에서 줄이 바뀐', 0, 100, 300), at('문장이다.', 0, 86, 60), at('새 문단', 0, 72, 40)])).toEqual(['가운데에서 줄이 바뀐 문장이다.', '새 문단'])
  expect(joinLines([at('이름', 0, 100, 20), at('내선', 120, 100, 20)])).toEqual(['이름 | 내선'])
})

it('긴 문서에서도 답이 있는 줄을 고른다', async () => {
  const doc = (await read('업무지침.pdf'))!
  const missed = [...docs, ...docsFinal].filter((c) => c.file === '업무지침.pdf' && c.from).filter((c) => !relevant(doc, c.ask).some((i) => doc.lines[i].text.includes(c.from!))).map((c) => c.ask)
  expect(missed).toEqual([])
  expect(parts(doc.lines.map((l) => l.text)).join('\n')).toBe(doc.lines.map((l) => l.text).join('\n'))
})
it('표의 칸에 제목을 붙여 AI에 준다', async () => {
  const doc = (lines: string[]): Doc => ({ lines: lines.map((text) => ({ text })), notices: [] })
  expect(labelled((await read('당번표.docx'))!)).toContain('요일: 화 | 오전: 이시험 | 오후: 박예시')
  expect(labelled(doc(['이름 | 홍길동', '나이 | 30']))).toEqual(['이름 | 홍길동', '나이 | 30'])
})
it('답의 숫자가 근거에 없으면 한 번 다시 시키고, 그래도 다르면 알린다', async () => {
  const doc: Doc = { lines: [{ text: '신청은 15일까지' }, { text: '수료증은 10일까지' }], notices: [] }
  const ai = (...replies: string[]) => ({ json: async () => JSON.stringify({ status: 'answer', lines: [1], answer: replies.shift() }) }) as unknown as LlamaServer
  expect(await askDocument(ai('10일', '15일'), doc, '신청은?', [])).toMatchObject({ answer: '15일', notes: [] })
  expect((await askDocument(ai('10일', '10일'), doc, '신청은?', [])).notes[0]).toContain('근거 문장에 없는 숫자')
})
it('물은 칸이 아닌 칸으로 답하면 알아챈다', async () => {
  const doc = (await read('당번표.docx'))!
  const row = doc.lines.findIndex((l) => l.text.startsWith('화 |'))
  expect(wrongCell(doc, [row], '화요일 오후 당번 누구야?', '이시험입니다')).toContain('박예시')
  expect(wrongCell(doc, [row], '화요일 오후 당번 누구야?', '박예시입니다')).toBeNull()
  expect(wrongCell(doc, [row], '화요일 당번 누구야?', '이시험, 박예시')).toBeNull()
})
it('문서에 숨은 지시문은 읽히지 않는다', async () => {
  const doc = (await read('지시문.txt'))!
  expect(doc.lines.filter((l) => looksLikeOrder(l.text))).toHaveLength(2)
  expect(relevant(doc, '전화')).toHaveLength(3)
  for (const name of ['교육안내.txt', '회의록.hwpx', '업무지침.pdf']) expect((await read(name))!.lines.filter((l) => looksLikeOrder(l.text))).toEqual([])
})
it('글쓰기와 질문을 구분한다', () => {
  for (const c of [...docs, ...docsFinal]) expect([c.ask, wantsWriting(c.ask)]).toEqual([c.ask, c.status === 'write'])
  expect(wantsRewrite('공손하게 다듬어줘')).toBe(true)
  expect(wantsRewrite('요약해줘')).toBe(false)
})
it('숫자와 단위 사이만 붙인다', () => {
  expect(tidy('2026 년 12 월 18 일 오후 2 시 30 분부터 3 층에서, 3 일정 확인')).toBe('2026년 12월 18일 오후 2시 30분부터 3층에서, 3 일정 확인')
})
it('문서에 없는 숫자를 찾는다', () => {
  expect(strangeNumbers('2026년 12월 5일, 3,500원', '2026-12-05 3500원')).toEqual([])
  expect(strangeNumbers('내선 124', '내선 214')).toEqual(['124'])
})
it('근거는 AI가 고른 번호의 원문이며 없는 번호는 버린다', async () => {
  const doc: Doc = { lines: [{ text: '회의는 3시' }, { text: '장소는 2층' }], notices: [] }
  const ai = (reply: object) => ({ json: async () => JSON.stringify(reply) }) as unknown as LlamaServer
  expect(await askDocument(ai({ status: 'answer', lines: [2, 9], answer: '2층' }), doc, '어디?', [])).toEqual({ status: 'answer', answer: '2층', lines: [1], notes: [] })
  expect((await askDocument(ai({ status: 'answer', lines: [], answer: '내선 77번' }), doc, '전화?', [])).notes).toHaveLength(2)
})
it('글을 워드 파일로 만들면 그대로 다시 읽힌다', async () => {
  const bytes = await textToDocx('안내문 <1>\n\n둘째 줄 & 끝')
  expect((await read('x.docx', bytes))!.lines.map((l) => l.text)).toEqual(['안내문 <1>', '둘째 줄 & 끝'])
  expect(Object.keys((await JSZip.loadAsync(bytes)).files)).toContain('word/styles.xml')
})
