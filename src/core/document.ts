import JSZip from 'jszip'
import { decodeText } from './csv'
import { readHwp } from './hwp'
import { readPdf } from './pdf'
import { FileError } from './workbook'
import { unescapeXml } from './xml'

/** 글 문서. 문단 번호(1부터)로 원문을 가리킨다. */
export interface Doc {
  lines: { text: string; page?: number }[]
  notices: string[]
}

export const DOC_TYPES = /\.(txt|md|docx|hwpx|hwp|pdf)$/i
const MAX_CHARS = 400_000
const MAX_XML = 100 * 1024 * 1024

/** 워드와 한글(.hwpx)의 XML에서 문단과 표를 순서대로 읽는다. 표는 한 줄을 "칸 | 칸"으로 적는다. */
export function readXmlText(xml: string): string[] {
  const out: string[] = []
  const boxes: string[][] = [out] // 지금 글을 담을 곳. 표의 칸에 들어가면 하나 늘어난다.
  const paragraphs: string[] = []
  const rows: string[][] = []
  let inText = 0
  let skip = 0
  const flush = () => { if (paragraphs.length && paragraphs.at(-1)!.trim()) { boxes.at(-1)!.push(paragraphs.at(-1)!); paragraphs[paragraphs.length - 1] = '' } }
  const write = (s: string) => { if (paragraphs.length) paragraphs[paragraphs.length - 1] += s }
  for (const [, close, tag, , self, plain] of xml.matchAll(/<(\/?)(?:[\w-]+:)?([\w-]+)((?:\s[^<>]*?)?)(\/?)>|([^<]+)/g)) {
    if (plain !== undefined) { if (inText && !skip) write(unescapeXml(plain)); continue }
    // 예전 프로그램용으로 똑같은 내용을 한 번 더 적은 부분, 머리말과 꼬리말, 숨은 설명은 뺀다.
    if (['Fallback', 'header', 'footer', 'hiddenComment'].includes(tag)) { if (!self) skip += close ? -1 : 1; continue }
    if (skip) continue
    if (tag === 'p') {
      if (close) { flush(); paragraphs.pop() } else if (!self) paragraphs.push('')
    } else if (tag === 't') inText += self ? 0 : close ? -1 : 1
    else if (tag === 'tbl') { if (!close) flush() }
    else if (tag === 'tr') { if (close) boxes.at(-1)!.push((rows.pop() ?? []).join(' | ')); else if (!self) rows.push([]) }
    else if (tag === 'tc') {
      if (!close) { if (!self) boxes.push([]) } else if (boxes.length > 1) rows.at(-1)?.push(boxes.pop()!.map((s) => s.trim()).filter(Boolean).join(' '))
    } else if (!close && paragraphs.length) {
      if (tag === 'tab' && (inText || self)) write('\t')
      else if (tag === 'br' || tag === 'lineBreak' || tag === 'cr') write('\n')
      else if (tag === 'nbSpace' || tag === 'fwSpace') write(' ')
    }
  }
  return out
}

async function unzip(bytes: Uint8Array): Promise<JSZip> {
  try { return await JSZip.loadAsync(bytes) } catch { throw new FileError('파일을 읽을 수 없어요. 손상되지 않았는지 확인해 주세요.') }
}
async function part(zip: JSZip, name: string): Promise<string> {
  const file = zip.file(name)
  if (!file) return ''
  // 압축을 풀면 지나치게 커지는 파일로 앱이 멈추지 않게 한다.
  if ((file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize! > MAX_XML) throw new FileError('문서가 너무 커서 열 수 없어요. 나눠서 저장한 뒤 다시 시도해 주세요.')
  return file.async('string')
}

/** 탭으로 나뉜 표를 붙여 넣은 글자 파일인지 본다. */
export function looksLikeTable(text: string): boolean {
  const counts = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split('\t').length)
  return counts.length > 1 && counts[0] > 1 && counts.every((n) => n === counts[0])
}

/** 문서를 읽는다. 표로 된 .txt면 null을 돌려주어 엑셀처럼 열게 한다. */
export async function readDocument(bytes: Uint8Array, name: string, cMapDir: string): Promise<Doc | null> {
  const notices: string[] = []
  let raw: { text: string; page?: number }[]
  const plain = (lines: string[]) => lines.map((text) => ({ text }))
  const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf
  if (/\.pdf$/i.test(name)) {
    const pdf = await readPdf(bytes, cMapDir)
    raw = pdf.lines
    if (raw.reduce((sum, l) => sum + l.text.length, 0) < 20) throw new FileError('글자가 들어 있지 않은 PDF예요. 종이를 스캔한 파일로 보여요. 스캔한 문서는 아직 읽을 수 없어요.')
    if (pdf.emptyPages) notices.push(`글자를 찾지 못한 쪽이 ${pdf.emptyPages}개 있어요. 그림이나 스캔이면 읽지 못해요.`)
    if (pdf.readPages < pdf.pages) notices.push(`전체 ${pdf.pages}쪽 중 앞의 ${pdf.readPages}쪽만 읽었어요.`)
  } else if (/\.hwp$/i.test(name) && ole) {
    try { raw = plain(readHwp(bytes)) } catch (error) {
      if (error instanceof FileError) throw error
      throw new FileError('한글 파일을 읽을 수 없어요. 한글에서 .hwpx나 PDF로 저장한 뒤 다시 시도해 주세요.')
    }
  } else if (/\.(hwpx|hwp)$/i.test(name)) {
    if (bytes[0] !== 0x50) throw new FileError('아주 예전 한글 파일이거나 손상된 파일이에요. 한글에서 .hwpx나 PDF로 저장한 뒤 다시 시도해 주세요.')
    const zip = await unzip(bytes)
    if ((await part(zip, 'META-INF/manifest.xml')).includes('encryption-data')) throw new FileError('암호가 걸린 한글 파일이에요. 한글에서 암호를 푼 사본을 만들어 다시 열어 주세요.')
    const sections = Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/.test(n)).sort((a, b) => Number(/\d+/.exec(a)) - Number(/\d+/.exec(b)))
    if (!sections.length) throw new FileError('한글 파일을 읽을 수 없어요. 한글에서 다시 저장한 뒤 시도해 주세요.')
    raw = []
    for (const s of sections) raw.push(...plain(readXmlText(await part(zip, s))))
  } else if (/\.docx$/i.test(name)) {
    if (ole) throw new FileError('암호가 걸린 워드 파일이에요. 워드에서 암호를 푼 사본을 만들어 다시 열어 주세요.')
    const xml = await part(await unzip(bytes), 'word/document.xml')
    if (!xml) throw new FileError('워드 파일을 읽을 수 없어요. 워드에서 다시 저장한 뒤 시도해 주세요.')
    raw = plain(readXmlText(xml))
  } else {
    const text = decodeText(bytes)
    if (text.includes('\0')) throw new FileError('글자로 된 파일이 아니에요.')
    if (looksLikeTable(text)) return null
    raw = plain([text])
  }
  const lines: Doc['lines'] = []
  let size = 0
  for (const { text, page } of raw) {
    for (const piece of split(text)) {
      if ((size += piece.length) > MAX_CHARS) break
      lines.push({ text: piece, ...(page && { page }) })
    }
  }
  if (!lines.length) throw new FileError('문서에 글자가 없어요. 그림으로 된 글자는 읽을 수 없어요.')
  if (size > MAX_CHARS) notices.push('문서가 너무 길어서 앞부분만 읽었어요.')
  return { lines, notices }
}

/** 줄바꿈으로 나누고, 아주 긴 문단은 문장으로 더 나눠 근거를 짧게 가리킬 수 있게 한다. */
function split(text: string): string[] {
  return text.split(/\r\n|\r|\n/).map((l) => l.replace(/[^\S\n]+/g, ' ').trim()).filter((l) => /[\p{L}\p{N}]/u.test(l)).flatMap((line) => {
    if (line.length <= 400) return [line]
    const out: string[] = []
    for (const s of line.split(/(?<=[.!?])\s+/)) {
      if (out.length && out.at(-1)!.length + s.length < 300) out[out.length - 1] += ` ${s}`
      else for (let i = 0; i < s.length; i += 800) out.push(s.slice(i, i + 800))
    }
    return out
  })
}
