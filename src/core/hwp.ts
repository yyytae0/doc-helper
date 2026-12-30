// 구형 한글 파일(.hwp 5.0)에서 글자만 읽는다. 겉은 OLE 묶음 파일이고 안의 본문은 압축된 레코드의 나열이다.
import { inflateRawSync } from 'node:zlib'
import { FileError } from './workbook'

const MAX_STREAM = 100 * 1024 * 1024

/** OLE 묶음 파일을 풀어 "폴더/이름" → 내용으로 돌려준다. */
export function readOle(bytes: Uint8Array): Map<string, () => Buffer> {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const size = 1 << file.readUInt16LE(30)
  const miniSize = 1 << file.readUInt16LE(32)
  const cutoff = file.readUInt32LE(56)
  const perSector = size / 4
  const sector = (n: number) => file.subarray((n + 1) * size, (n + 2) * size)
  const difat = Array.from({ length: 109 }, (_, i) => file.readUInt32LE(76 + i * 4))
  for (let next = file.readUInt32LE(68), left = file.readUInt32LE(72); next < 0xfffffffa && left > 0; left--) {
    const s = sector(next)
    for (let i = 0; i < perSector - 1; i++) difat.push(s.readUInt32LE(i * 4))
    next = s.readUInt32LE(size - 4)
  }
  const fat = Buffer.concat(difat.filter((n) => n < 0xfffffffa).map(sector))
  const chain = (table: Buffer, first: number, at: (n: number) => Buffer) => {
    const parts: Buffer[] = []
    for (let n = first, seen = 0; n < 0xfffffffa; n = table.readUInt32LE(n * 4)) {
      if (++seen > table.length / 4) throw new Error('끊긴 파일')
      parts.push(at(n))
    }
    return Buffer.concat(parts)
  }
  const directory = chain(fat, file.readUInt32LE(48), sector)
  const miniFat = chain(fat, file.readUInt32LE(60), sector)
  const entry = (i: number) => {
    const e = directory.subarray(i * 128, i * 128 + 128)
    return { name: e.subarray(0, Math.max(0, e.readUInt16LE(64) - 2)).toString('utf16le'), type: e[66], left: e.readUInt32LE(68), right: e.readUInt32LE(72), child: e.readUInt32LE(76), start: e.readUInt32LE(116), size: e.readUInt32LE(120) }
  }
  const mini = chain(fat, entry(0).start, sector)
  const out = new Map<string, () => Buffer>()
  const seen = new Set<number>()
  const visit = (i: number, path: string) => {
    if (i === 0xffffffff || seen.has(i)) return
    seen.add(i)
    const e = entry(i)
    visit(e.left, path)
    if (e.type === 1) visit(e.child, `${path}${e.name}/`)
    else if (e.type === 2) out.set(path + e.name, () => (e.size < cutoff ? chain(miniFat, e.start, (n) => mini.subarray(n * miniSize, (n + 1) * miniSize)) : chain(fat, e.start, sector)).subarray(0, e.size))
    visit(e.right, path)
  }
  visit(entry(0).child, '')
  return out
}

interface Node { tag: number; data: Buffer; children: Node[] }
const PARA = 66, PARA_TEXT = 67, CONTROL = 71, LIST = 72

function parseRecords(data: Buffer): Node[] {
  const root: Node = { tag: 0, data, children: [] }
  const path = [root]
  for (let at = 0; at + 4 <= data.length;) {
    const head = data.readUInt32LE(at)
    at += 4
    let length = head >>> 20
    if (length === 0xfff) { length = data.readUInt32LE(at); at += 4 }
    const node: Node = { tag: head & 0x3ff, data: data.subarray(at, at + length), children: [] }
    at += length
    path.length = Math.min(path.length, ((head >>> 10) & 0x3ff) + 1)
    path.at(-1)!.children.push(node)
    path.push(node)
  }
  return root.children
}

function paraText(data: Buffer): string {
  let text = ''
  for (let i = 0; i + 1 < data.length; i += 2) {
    const code = data.readUInt16LE(i)
    if (code >= 32) text += String.fromCharCode(code)
    else if (code === 9) { text += '\t'; i += 14 }
    else if (code === 10) text += '\n'
    else if (code === 30 || code === 31) text += ' '
    else if (code === 24) text += '-'
    else if (code !== 0 && code !== 13 && code < 24) i += 14 // 그림이나 표의 자리. 8글자를 차지한다.
  }
  return text
}

function walk(nodes: Node[], out: string[]) {
  for (const node of nodes) {
    if (node.tag === PARA) {
      const text = node.children.find((c) => c.tag === PARA_TEXT)
      if (text) out.push(paraText(text.data))
      walk(node.children, out)
    } else if (node.tag === CONTROL) {
      const id = node.data.subarray(0, 4).toString('latin1').split('').reverse().join('')
      if (id === 'tbl ') table(node.children, out)
      else if (!['head', 'foot', 'tcmt'].includes(id)) walk(node.children, out) // 머리말, 꼬리말, 숨은 설명은 뺀다
    } else walk(node.children, out)
  }
}

function table(nodes: Node[], out: string[]) {
  const rows = new Map<number, string[]>()
  let cell: string[] | undefined
  let row = -1
  const close = () => { if (cell && row >= 0) rows.set(row, [...(rows.get(row) ?? []), cell.map((t) => t.trim()).filter(Boolean).join(' ')]) }
  for (const node of nodes) {
    if (node.tag === LIST) {
      close()
      cell = []
      row = node.data.length >= 16 ? node.data.readUInt16LE(10) : -1
      if (row < 0) cell = out // 표 제목
    } else if (cell) walk([node], cell)
  }
  close()
  for (const [, cells] of [...rows].sort(([a], [b]) => a - b)) out.push(cells.join(' | '))
}

export function readHwp(bytes: Uint8Array): string[] {
  const streams = readOle(bytes)
  const header = streams.get('FileHeader')?.()
  if (!header?.subarray(0, 17).toString('latin1').startsWith('HWP Document File')) throw new FileError('한글 파일이 아니거나 손상된 파일이에요.')
  const flags = header.readUInt32LE(36)
  if (flags & 2) throw new FileError('암호가 걸린 한글 파일이에요. 한글에서 암호를 푼 사본을 만들어 다시 열어 주세요.')
  if (flags & 4) throw new FileError('배포용으로 잠긴 한글 파일이라 읽을 수 없어요. 원본이나 PDF가 있는지 확인해 주세요.')
  const out: string[] = []
  for (let i = 0; streams.has(`BodyText/Section${i}`); i++) {
    const raw = streams.get(`BodyText/Section${i}`)!()
    walk(parseRecords(flags & 1 ? inflateRawSync(raw, { maxOutputLength: MAX_STREAM }) : raw), out)
  }
  return out
}
