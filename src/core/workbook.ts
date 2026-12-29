import JSZip from 'jszip'
import type { Cell, Value } from './values'
import {
  attr, colName, element, elementPattern, elements, escapeXml, inner, openTag, parseRange, parseRef, setAttr, unescapeXml
} from './xml'

export class FileError extends Error {}

export interface SheetRow {
  /** 원래 행 번호. 새로 만든 행은 null */
  src: number | null
  cells: (Cell | undefined)[]
  /** 높이, 숨김 같은 행 속성이 담긴 여는 태그 */
  tag: string
}

export interface Merge {
  ref: string
  fromRow: number
  toRow: number
  fromCol: number
  toCol: number
}

export interface SheetData {
  name: string
  path: string
  rows: Map<number, SheetRow>
  lastRow: number
  width: number
  merges: Merge[]
}

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58])

export function isDateFormat(code: string): boolean {
  const plain = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, '').split(';')[0]
  return /[ymdhs]/i.test(plain) && !/general/i.test(plain)
}

export interface StylePatch {
  numFmt?: string
  bold?: boolean
  fill?: string
  border?: boolean
  center?: boolean
}

export class Styles {
  private xfs: string[]
  private readonly dates: boolean[] = []
  private readonly memo = new Map<string, number>()

  constructor(private xml: string) {
    this.xfs = elements(element(xml, 'cellXfs') ?? '', 'xf')
    if (!this.xfs.length) this.xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>']
    this.xfs.forEach((_, i) => (this.dates[i] = isDateFormat(this.format(i)) || BUILTIN_DATES.has(this.formatId(i))))
  }

  private formatId(index: number) {
    return Number(attr(openTag(this.xfs[index] ?? ''), 'numFmtId') ?? 0)
  }

  private readonly formats: string[] = []

  format(index: number): string {
    return (this.formats[index] ??= this.findFormat(index))
  }

  private findFormat(index: number): string {
    const id = this.formatId(index)
    const custom = elements(element(this.xml, 'numFmts') ?? '', 'numFmt').find((f) => attr(f, 'numFmtId') === String(id))
    if (custom) return attr(custom, 'formatCode') ?? ''
    return { 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 14: 'yyyy-mm-dd' }[id] ?? ''
  }

  isDate(index: number) {
    return this.dates[index] ?? false
  }

  hasFill(index: number, rgb: string): boolean {
    const id = Number(attr(openTag(this.xfs[index] ?? ''), 'fillId') ?? 0)
    return this.fillCache(id).includes(`"FF${rgb}"`)
  }

  private fills: string[] | undefined
  private fillCache(id: number) {
    this.fills ??= elements(element(this.xml, 'fills') ?? '', 'fill')
    return this.fills[id] ?? ''
  }

  private append(collection: string, item: string): number {
    this.fills = undefined
    const found = element(this.xml, collection)
    if (!found) {
      // numFmts는 styleSheet의 첫 요소여야 한다.
      this.xml = this.xml.replace(/<styleSheet[^>]*>/, (tag) => `${tag}<${collection} count="1">${item}</${collection}>`)
      return 0
    }
    const count = elements(inner(found), collection.slice(0, -1)).length
    const next = `${setAttr(openTag(found).replace(/\/>$/, '>'), 'count', count + 1)}${inner(found)}${item}</${collection}>`
    this.xml = this.xml.replace(elementPattern(collection, ''), () => next)
    return count
  }

  patch(base: number, patch: StylePatch): number {
    const key = `${base}|${JSON.stringify(patch)}`
    const known = this.memo.get(key)
    if (known !== undefined) return known
    let xf = this.xfs[base] ?? this.xfs[0]
    let tag = openTag(xf)
    const body = inner(xf)
    let rest = body
    if (patch.numFmt) {
      const all = elements(element(this.xml, 'numFmts') ?? '', 'numFmt')
      const same = all.find((f) => attr(f, 'formatCode') === patch.numFmt)
      let id = same && Number(attr(same, 'numFmtId'))
      if (patch.numFmt === 'General') id = 0
      else if (!id) {
        id = Math.max(163, ...all.map((f) => Number(attr(f, 'numFmtId')))) + 1
        this.append('numFmts', `<numFmt numFmtId="${id}" formatCode="${escapeXml(patch.numFmt)}"/>`)
      }
      tag = setAttr(setAttr(tag, 'numFmtId', id), 'applyNumberFormat', 1)
    }
    if (patch.bold) {
      const font = elements(element(this.xml, 'fonts') ?? '', 'font')[Number(attr(tag, 'fontId') ?? 0)] ?? '<font/>'
      if (!/<b(\s[^>]*)?\/>/.test(font)) {
        const id = this.append('fonts', `<font><b/>${inner(font)}</font>`)
        tag = setAttr(setAttr(tag, 'fontId', id), 'applyFont', 1)
      }
    }
    if (patch.fill) {
      const id = this.append('fills', `<fill><patternFill patternType="solid"><fgColor rgb="FF${patch.fill}"/><bgColor indexed="64"/></patternFill></fill>`)
      tag = setAttr(setAttr(tag, 'fillId', id), 'applyFill', 1)
    }
    if (patch.border) {
      const side = (name: string) => `<${name} style="thin"><color rgb="FFBFBFBF"/></${name}>`
      const id = this.append('borders', `<border>${side('left')}${side('right')}${side('top')}${side('bottom')}<diagonal/></border>`)
      tag = setAttr(setAttr(tag, 'borderId', id), 'applyBorder', 1)
    }
    if (patch.center) {
      const old = element(rest, 'alignment')
      const next = setAttr(setAttr(old ? openTag(old) : '<alignment/>', 'horizontal', 'center'), 'vertical', 'center').replace(/([^/])>$/, '$1/>')
      rest = next + (old ? rest.replace(old, '') : rest)
      tag = setAttr(tag, 'applyAlignment', 1)
    }
    xf = rest ? `${tag.replace(/\/>$/, '>')}${rest}</xf>` : tag.replace(/([^/])>$/, '$1/>')
    this.xfs.push(xf)
    const index = this.xfs.length - 1
    this.dates[index] = patch.numFmt ? isDateFormat(patch.numFmt) : this.isDate(base)
    this.memo.set(key, index)
    return index
  }

  toXml(): string {
    return this.xml.replace(elementPattern('cellXfs', ''), () => `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>`)
  }
}

interface SheetPart {
  name: string
  path: string
  hidden: boolean
}

const dirname = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)

function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const out: string[] = []
  for (const part of (dirname(base) + target).split('/')) {
    if (part === '..') out.pop()
    else if (part !== '.') out.push(part)
  }
  return out.join('/')
}

const relsPath = (path: string) => `${dirname(path)}_rels/${path.slice(path.lastIndexOf('/') + 1)}.rels`

export class Workbook {
  sheets: SheetPart[] = []
  styles!: Styles
  private strings: string[] = []
  private zip!: JSZip
  private readonly texts = new Map<string, string>()
  private date1904 = false
  private stylesPath = ''

  static async load(bytes: Uint8Array): Promise<Workbook> {
    const book = new Workbook()
    try {
      book.zip = await JSZip.loadAsync(bytes)
    } catch {
      throw new FileError('엑셀 파일을 읽을 수 없어요. 파일이 손상되지 않았는지 확인해 주세요.')
    }
    const rootRels = await book.read('_rels/.rels')
    const main = elements(rootRels ?? '', 'Relationship').find((r) => /\/officeDocument$/.test(attr(r, 'Type') ?? ''))
    const bookPath = main ? resolvePath('', attr(main, 'Target') ?? '') : 'xl/workbook.xml'
    const xml = await book.read(bookPath)
    if (!xml || !/<workbook[\s>]/.test(xml)) {
      throw new FileError('이 형식의 엑셀 파일은 열 수 없어요. 엑셀에서 “Excel 통합 문서(.xlsx)”로 다시 저장해 주세요.')
    }
    book.path = bookPath
    book.date1904 = /<workbookPr[^>]*\sdate1904="(1|true)"/.test(xml)
    const rels = elements((await book.read(relsPath(bookPath))) ?? '', 'Relationship')
    const byType = (type: string) => rels.find((r) => (attr(r, 'Type') ?? '').endsWith(`/${type}`))
    const targets = new Map(rels.map((r) => [attr(r, 'Id'), resolvePath(bookPath, attr(r, 'Target') ?? '')]))
    for (const sheet of elements(element(xml, 'sheets') ?? '', 'sheet')) {
      const path = targets.get(attr(sheet, '(?:\\w+:)?id'))
      if (!path?.includes('worksheets/')) continue
      book.sheets.push({ name: attr(sheet, 'name') ?? '', path, hidden: /hidden/i.test(attr(sheet, 'state') ?? '') })
    }
    const shared = byType('sharedStrings')
    if (shared) {
      const sst = (await book.read(resolvePath(bookPath, attr(shared, 'Target') ?? ''))) ?? ''
      book.strings = elements(sst, 'si').map(plainText)
    }
    const style = byType('styles')
    book.stylesPath = style ? resolvePath(bookPath, attr(style, 'Target') ?? '') : ''
    const stylesXml = book.stylesPath ? await book.read(book.stylesPath) : undefined
    if (!stylesXml || !/<styleSheet[\s>]/.test(stylesXml) || !book.sheets.length) {
      throw new FileError('이 엑셀 파일의 구조를 읽을 수 없어요. 엑셀에서 연 뒤 다른 이름으로 저장하고 다시 시도해 주세요.')
    }
    book.styles = new Styles(stylesXml)
    for (const { path } of book.sheets) {
      if (!/<worksheet[\s>]/.test((await book.read(path)) ?? '')) {
        throw new FileError('이 엑셀 파일의 구조를 읽을 수 없어요. 엑셀에서 연 뒤 다른 이름으로 저장하고 다시 시도해 주세요.')
      }
    }
    return book
  }

  private path = ''

  private async read(path: string): Promise<string | undefined> {
    if (this.texts.has(path)) return this.texts.get(path)
    const file = this.zip.file(path)
    if (!file) return undefined
    const bytes = await file.async('uint8array')
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8'
    const xml = new TextDecoder(encoding).decode(bytes).replace(/^(<\?xml[^>]*encoding=["'])[^"']+/, '$1UTF-8')
    this.texts.set(path, xml)
    return xml
  }

  private xmlOf(path: string): string {
    const xml = this.texts.get(path)
    if (xml === undefined) throw new Error(`읽지 않은 파트: ${path}`)
    return xml
  }

  private write(path: string, xml: string) {
    this.texts.set(path, xml)
  }

  readSheet(name: string): SheetData {
    const part = this.sheets.find((s) => s.name === name)
    if (!part) throw new FileError(`“${name}” 시트를 찾을 수 없어요.`)
    const xml = this.xmlOf(part.path)
    const rows = new Map<number, SheetRow>()
    let rowNumber = 0
    let lastRow = 0
    let width = 0
    for (const rowXml of elements(inner(element(xml, 'sheetData') ?? ''), 'row')) {
      const tag = openTag(rowXml)
      rowNumber = Number(attr(tag, 'r') ?? rowNumber + 1)
      const cells: (Cell | undefined)[] = []
      let col = -1
      for (const raw of elements(inner(rowXml), 'c')) {
        const ref = attr(openTag(raw), 'r')
        col = ref ? parseRef(ref).col : col + 1
        const cell = this.parseCell(raw)
        cells[col] = cell
        if (cell.v !== null && cell.v !== '') {
          lastRow = rowNumber
          width = Math.max(width, col + 1)
        }
      }
      rows.set(rowNumber, { src: rowNumber, cells, tag: setAttr(tag.replace(/\/>$/, '>'), 'spans', null) })
    }
    const merges = elements(element(xml, 'mergeCells') ?? '', 'mergeCell').map((m) => {
      const ref = attr(m, 'ref') ?? 'A1'
      const { from, to } = parseRange(ref)
      return { ref, fromRow: from.row, toRow: to.row, fromCol: from.col, toCol: to.col }
    })
    return { name, path: part.path, rows, lastRow, width, merges }
  }

  private parseCell(raw: string): Cell {
    const tag = openTag(raw)
    const body = inner(raw)
    const s = Number(attr(tag, 's') ?? 0)
    const type = attr(tag, 't') ?? 'n'
    const formula = /<f[\s/>]/.test(body)
    const vXml = element(body, 'v')
    const value = vXml === undefined ? undefined : unescapeXml(inner(vXml))
    const base = { s, raw, ...(formula && { formula }) }
    if (type === 'inlineStr') return { ...base, v: plainText(element(body, 'is') ?? '') }
    if (value === undefined) return { ...base, v: null }
    if (type === 's') return { ...base, v: this.strings[Number(value)] ?? '' }
    if (type === 'str') return { ...base, v: value }
    if (type === 'b') return { ...base, v: value === '1' }
    if (type === 'e') return { ...base, v: value, error: true }
    if (type === 'd') return { ...base, v: value }
    const number = Number(value)
    if (value === '' || Number.isNaN(number)) return { ...base, v: null }
    const date = this.styles.isDate(s)
    return { ...base, v: date && this.date1904 ? number + 1462 : number, ...(date && { date }) }
  }

  private cellXml(cell: Cell, ref: string): string {
    if (cell.raw !== undefined) {
      const tag = openTag(cell.raw)
      return setAttr(setAttr(tag, 's', cell.s || null), 'r', ref) + cell.raw.slice(tag.length)
    }
    const open = `<c r="${ref}"${cell.s ? ` s="${cell.s}"` : ''}`
    if (cell.v === null || cell.v === '') return cell.s ? `${open}/>` : ''
    if (typeof cell.v === 'number') return `${open}><v>${cell.date && this.date1904 ? cell.v - 1462 : cell.v}</v></c>`
    if (typeof cell.v === 'boolean') return `${open} t="b"><v>${cell.v ? 1 : 0}</v></c>`
    return `${open} t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.v)}</t></is></c>`
  }

  private rowsXml(rows: SheetRow[]): string {
    return rows
      .map((row, i) => {
        const cells: string[] = []
        row.cells.forEach((cell, c) => cell && cells.push(this.cellXml(cell, `${colName(c)}${i + 1}`)))
        const body = cells.join('')
        if (!body && row.tag === '<row>') return ''
        return `${setAttr(row.tag, 'r', i + 1)}${body}</row>`
      })
      .join('')
  }

  /** rows[0]이 1행이다. columnOrder는 새 열 위치별 원래 열 번호(-1이면 새 열). */
  writeSheet(sheet: SheetData, rows: SheetRow[], options: { columnOrder?: number[]; moved: boolean; header: number; freezeHeader?: boolean; widths?: (number | undefined)[] }) {
    let xml = this.xmlOf(sheet.path)
    const width = Math.max(1, ...rows.map((r) => r.cells.length))
    let last = rows.length
    while (last > 1 && !rows[last - 1]?.cells.some((c) => c)) last--
    xml = xml.replace(elementPattern('sheetData', ''), () => `<sheetData>${this.rowsXml(rows)}</sheetData>`)
    xml = xml.replace(/<dimension\s[^>]*\/>/, `<dimension ref="A1:${colName(width - 1)}${last}"/>`)

    if (options.columnOrder || options.widths) {
      const old: (string | undefined)[] = []
      const tail: string[] = []
      for (const col of elements(element(xml, 'cols') ?? '', 'col')) {
        const min = Number(attr(col, 'min'))
        const max = Number(attr(col, 'max'))
        const limit = options.columnOrder ? Math.max(width, ...options.columnOrder.map((c) => c + 1)) : width
        for (let c = min; c <= Math.min(max, limit); c++) old[c - 1] = col
        if (max > limit && !options.columnOrder) tail.push(setAttr(col, 'min', Math.max(min, limit + 1)))
      }
      const order = options.columnOrder ?? Array.from({ length: width }, (_, i) => i)
      const next = order
        .map((from, i) => {
          let col = from >= 0 ? old[from] : undefined
          const wanted = options.widths?.[i]
          if (wanted) col = setAttr(setAttr(col ?? '<col/>', 'width', wanted), 'customWidth', 1)
          return col && setAttr(setAttr(col, 'max', i + 1), 'min', i + 1)
        })
        .filter(Boolean)
      xml = xml.replace(elementPattern('cols', ''), '')
      if (next.length + tail.length) xml = xml.replace(/<sheetData>/, () => `<cols>${next.join('')}${tail.join('')}</cols><sheetData>`)
    }

    const mergeXml = sheet.merges.length
      ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${m.ref}"/>`).join('')}</mergeCells>`
      : ''
    xml = xml.replace(elementPattern('mergeCells', ''), () => mergeXml)

    if (options.moved) {
      xml = xml.replace(elementPattern('sortState', 'g'), '')
      const filter = element(xml, 'autoFilter')
      if (filter) {
        const range = `A${options.header}:${colName(width - 1)}${Math.max(last, options.header)}`
        xml = xml.replace(filter, () => `<autoFilter ref="${range}"/>`)
      }
      xml = this.remapHyperlinks(xml, rows, options.columnOrder)
    }
    if (options.freezeHeader) {
      const y = options.header
      const pane = `<pane ySplit="${y}" topLeftCell="A${y + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>`
      const view = element(element(xml, 'sheetViews') ?? '', 'sheetView')
      if (view) {
        const kept = inner(view).replace(elementPattern('pane', 'g'), '').replace(elementPattern('selection', 'g'), '')
        const tag = setAttr(openTag(view).replace(/\/>$/, '>'), 'topLeftCell', null)
        xml = xml.replace(view, () => `${tag}${pane}${kept}</sheetView>`)
      } else {
        const views = `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>`
        const before = /<(sheetFormatPr|cols|sheetData)[\s/>]/.exec(xml)
        if (before) xml = xml.slice(0, before.index) + views + xml.slice(before.index)
      }
    }
    this.write(sheet.path, xml)
  }

  private remapHyperlinks(xml: string, rows: SheetRow[], columnOrder?: number[]): string {
    const links = element(xml, 'hyperlinks')
    if (!links) return xml
    const newRow = new Map<number, number>()
    rows.forEach((row, i) => row.src !== null && newRow.set(row.src, i + 1))
    const kept = elements(inner(links), 'hyperlink').flatMap((link) => {
      const { from } = parseRange(attr(link, 'ref') ?? 'A1')
      const row = newRow.get(from.row)
      const col = columnOrder ? columnOrder.indexOf(from.col) : from.col
      return row && col >= 0 ? [setAttr(link, 'ref', `${colName(col)}${row}`)] : []
    })
    return xml.replace(links, () => (kept.length ? `<hyperlinks>${kept.join('')}</hyperlinks>` : ''))
  }

  private partsOf(sheetPath: string, type: string) {
    return elements(this.texts.get(relsPath(sheetPath)) ?? '', 'Relationship')
      .filter((r) => (attr(r, 'Type') ?? '').endsWith(`/${type}`))
      .map((r) => ({ id: attr(r, 'Id') ?? '', path: resolvePath(sheetPath, attr(r, 'Target') ?? '') }))
  }

  /** 시트별 부가 정보를 읽어 둔다. features와 dropTables를 쓰기 전에 부른다. */
  async prepare(sheetName: string) {
    const part = this.sheets.find((s) => s.name === sheetName)!
    await this.read(relsPath(part.path))
    for (const { path } of this.partsOf(part.path, 'table')) await this.read(path)
    for (const { path } of this.partsOf(part.path, 'drawing')) await this.read(path)
    await this.read('[Content_Types].xml')
    await this.read(relsPath(this.path))
  }

  features(sheet: SheetData) {
    const xml = this.xmlOf(sheet.path)
    const names = Object.keys(this.zip.files)
    const mentions = (formula: string) => {
      const plain = unescapeXml(formula)
      return plain.includes(`${sheet.name}!`) || plain.includes(`'${sheet.name.replace(/'/g, "''")}'!`)
    }
    const formulas = (path: string) => elements(element(this.xmlOf(path), 'sheetData') ?? '', 'f')
    const tables = this.partsOf(sheet.path, 'table').map((t) => attr(openTag(element(this.texts.get(t.path) ?? '', 'table') ?? ''), 'displayName') ?? '')
    return {
      comments: this.partsOf(sheet.path, 'comments').length > 0,
      drawings: this.partsOf(sheet.path, 'drawing').length > 0,
      tables,
      validation: /<(dataValidations|conditionalFormatting)[\s>]/.test(xml),
      autoFilter: /<autoFilter[\s>]/.test(xml),
      formulasHere: formulas(sheet.path).length > 0,
      formulasElsewhere: this.sheets.some((s) => s.path !== sheet.path && formulas(s.path).some(mentions)),
      tableFormulas: this.sheets.some((s) => formulas(s.path).some((f) => tables.some((t) => t && f.includes(`${t}[`)))),
      pivots: names.some((n) => n.startsWith('xl/pivotCache/')),
      macros: names.some((n) => n.endsWith('vbaProject.bin'))
    }
  }

  /** 모든 수식을 마지막으로 계산된 값으로 바꾼다. 계산된 값이 없는 수식의 수를 돌려준다. */
  freezeFormulas(): number {
    let missing = 0
    for (const { path } of this.sheets) {
      const xml = this.xmlOf(path)
      if (!/<f[\s/>]/.test(xml)) continue
      this.write(path, xml.replace(elementPattern('c', 'g'), (cell) => {
        if (!/<f[\s/>]/.test(cell)) return cell
        // 글자 수식의 빈 결과("")는 정상이다.
        if (!inner(element(cell, 'v') ?? '<v/>') && attr(openTag(cell), 't') !== 'str') missing++
        const tag = setAttr(setAttr(openTag(cell), 'cm', null), 'vm', null)
        return tag + cell.slice(openTag(cell).length).replace(elementPattern('f', 'g'), '')
      }))
    }
    return missing
  }

  private dropRelated(sheetPath: string, types: string[]) {
    const path = relsPath(sheetPath)
    const rels = this.texts.get(path)
    if (!rels) return
    this.write(path, rels.replace(elementPattern('Relationship', 'g'), (rel) => {
      if (!types.some((t) => (attr(rel, 'Type') ?? '').endsWith(`/${t}`))) return rel
      this.removePart(resolvePath(sheetPath, attr(rel, 'Target') ?? ''))
      return ''
    }))
  }

  private removePart(path: string) {
    this.zip.remove(path)
    this.texts.delete(path)
    const types = this.texts.get('[Content_Types].xml')
    if (types) {
      this.write('[Content_Types].xml', types.replace(elementPattern('Override', 'g'), (o) => (attr(o, 'PartName') === `/${path}` ? '' : o)))
    }
  }

  dropTables(sheet: SheetData) {
    this.write(sheet.path, this.xmlOf(sheet.path).replace(elementPattern('tableParts', ''), ''))
    this.dropRelated(sheet.path, ['table'])
  }

  dropComments(sheet: SheetData) {
    this.write(sheet.path, this.xmlOf(sheet.path).replace(elementPattern('legacyDrawing', ''), ''))
    this.dropRelated(sheet.path, ['comments', 'vmlDrawing', 'threadedComment'])
  }

  addSheet(wanted: string, rows: SheetRow[], widths: number[]): string {
    const taken = new Set(this.sheets.map((s) => s.name.toLowerCase()))
    const clean = wanted.replace(/[\\/?*[\]:']/g, ' ').trim().slice(0, 25) || '결과'
    let name = clean
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${clean} ${i}`
    let n = 1
    while (this.zip.file(`${dirname(this.path)}worksheets/sheet${n}.xml`) || this.texts.has(`${dirname(this.path)}worksheets/sheet${n}.xml`)) n++
    const path = `${dirname(this.path)}worksheets/sheet${n}.xml`
    const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')
    this.write(path, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${this.rowsXml(rows)}</sheetData></worksheet>`)
    const relFile = relsPath(this.path)
    const rels = this.xmlOf(relFile)
    let id = 1
    while (rels.includes(`"rId${id}"`)) id++
    const strict = /purl\.oclc\.org/.test(this.xmlOf(this.path))
    const ns = strict ? 'http://purl.oclc.org/ooxml/officeDocument/relationships' : 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    this.write(relFile, rels.replace('</Relationships>', `<Relationship Id="rId${id}" Type="${ns}/worksheet" Target="worksheets/sheet${n}.xml"/></Relationships>`))
    const book = this.xmlOf(this.path)
    const ids = elements(element(book, 'sheets') ?? '', 'sheet').map((s) => Number(attr(s, 'sheetId')))
    this.write(this.path, book.replace('</sheets>', `<sheet xmlns:r="${ns}" name="${escapeXml(name)}" sheetId="${Math.max(0, ...ids) + 1}" r:id="rId${id}"/></sheets>`))
    const types = this.xmlOf('[Content_Types].xml')
    this.write('[Content_Types].xml', types.replace('</Types>', `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`))
    this.sheets.push({ name, path, hidden: false })
    return name
  }

  async save(): Promise<Uint8Array> {
    this.write(this.stylesPath, this.styles.toXml())
    // 계산 순서 캐시는 셀이 바뀌면 틀릴 수 있다. 지우면 엑셀이 다시 만든다.
    const relFile = relsPath(this.path)
    const rels = this.xmlOf(relFile)
    this.write(relFile, rels.replace(elementPattern('Relationship', 'g'), (rel) => {
      if (!(attr(rel, 'Type') ?? '').endsWith('/calcChain')) return rel
      this.removePart(resolvePath(this.path, attr(rel, 'Target') ?? ''))
      return ''
    }))
    let book = this.xmlOf(this.path)
    const calc = element(book, 'calcPr')
    if (calc) book = book.replace(calc, () => setAttr(calc, 'fullCalcOnLoad', 1))
    else book = book.replace(/(<definedNames[\s\S]*<\/definedNames>|<\/sheets>)(?![\s\S]*<\/definedNames>)/, '$1<calcPr fullCalcOnLoad="1"/>')
    this.write(this.path, book)
    for (const [path, xml] of this.texts) this.zip.file(path, xml)
    return this.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
  }
}

/** 서식이 섞인 글자에서 발음 표기(rPh)를 빼고 이어 붙인다. */
function plainText(xml: string): string {
  return elements(xml.replace(elementPattern('rPh', 'g'), ''), 't').map((t) => unescapeXml(inner(t))).join('')
}

export const newCell = (v: Value, s = 0, date = false): Cell => ({ v, s, ...(date && { date }) })
