// PDF에 들어 있는 글자를 줄 단위로 읽는다. 그림으로 된 글자는 읽지 못한다.
import { FileError } from './workbook'

const MAX_PAGES = 300
export interface Line { text: string; page: number }

export async function readPdf(bytes: Uint8Array, cMapDir: string): Promise<{ lines: Line[]; pages: number; readPages: number; emptyPages: number }> {
  const scope = globalThis as Record<string, unknown>
  // 글자만 읽을 때는 그림 기능이 필요 없다. 없다는 경고가 나오지 않게 빈 자리만 채운다.
  scope.DOMMatrix ??= class {}
  scope.ImageData ??= class {}
  scope.Path2D ??= class {}
  scope.pdfjsWorker ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
  const { getDocument, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: bytes.slice(), cMapUrl: `${cMapDir.replace(/\\/g, '/').replace(/\/$/, '')}/`, cMapPacked: true, useSystemFonts: false, disableFontFace: true, verbosity: VerbosityLevel.ERRORS })
  try {
    const pdf = await task.promise
    const readPages = Math.min(pdf.numPages, MAX_PAGES)
    const lines: Line[] = []
    let emptyPages = 0
    for (let n = 1; n <= readPages; n++) {
      const page = await pdf.getPage(n)
      const { items } = await page.getTextContent()
      const found = joinLines(items.filter((i) => 'str' in i).map((i) => ({ text: i.str, x: i.transform[4], y: i.transform[5], width: i.width, height: i.height || Math.abs(i.transform[3]) || 10 })))
      if (!found.length) emptyPages++
      lines.push(...found.map((text) => ({ text, page: n })))
      page.cleanup()
    }
    return { lines, pages: pdf.numPages, readPages, emptyPages }
  } catch (error) {
    if ((error as Error).name === 'PasswordException') throw new FileError('암호가 걸린 PDF예요. 암호를 푼 사본을 만들어 다시 열어 주세요.')
    throw new FileError('PDF를 읽을 수 없어요. 파일이 손상되지 않았는지 확인해 주세요.')
  } finally { await task.destroy() }
}

interface Piece { text: string; x: number; y: number; width: number; height: number }

/** 같은 높이의 글자를 한 줄로 잇고, 넓게 벌어진 곳은 표의 칸으로 보고 " | "로 나눈다. 이어지는 줄은 한 문단으로 합친다. */
export function joinLines(pieces: Piece[]): string[] {
  const rows: { text: string; y: number; end: number; height: number }[] = []
  for (const p of pieces) {
    if (!p.text) continue
    const row = rows.at(-1)
    if (row && Math.abs(row.y - p.y) < p.height * 0.5 && p.x >= row.end - p.height) {
      const gap = p.x - row.end
      if (p.text.trim()) row.text += (gap > p.height * 1.5 && row.text.trim() ? ' | ' : gap > p.height * 0.15 ? ' ' : '') + p.text
      else if (gap <= p.height * 1.5 && p.width <= p.height * 1.5) row.text += ' '
      else continue // 칸 사이를 채운 넓은 공백
      row.end = p.x + p.width
    } else if (p.text.trim()) rows.push({ text: p.text, y: p.y, end: p.x + p.width, height: p.height })
  }
  const right = rows.reduce((max, r) => Math.max(max, r.end), 0)
  const spaced = rows.some((r) => /\s$/.test(r.text))
  const out: string[] = []
  let previous: (typeof rows)[number] | undefined
  for (const row of rows) {
    const text = row.text.replace(/\s+/g, ' ').trim()
    const wrapped = previous && previous.end > right * 0.93 && previous.y - row.y > 0 && previous.y - row.y < row.height * 2.2 && Math.abs(previous.height - row.height) < 1 &&
      !/[.!?:]$/.test(out.at(-1)!) && !/^([-•·※○●□■▶*]|\d+[.)]\s|[가-힣][.)]\s)/.test(text) && !text.includes(' | ') && !out.at(-1)!.includes(' | ')
    // 한글은 낱말 중간에서도 줄이 바뀐다. 줄 끝 공백을 남기는 PDF면 그것을 따르고, 아니면 한 칸 띄운다.
    if (wrapped) out[out.length - 1] += `${spaced && !/\s$/.test(previous!.text) ? '' : ' '}${text}`
    else out.push(text)
    previous = row
  }
  return out
}
