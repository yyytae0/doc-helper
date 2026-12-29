const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

export function unescapeXml(text: string): string {
  return text
    .replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (whole, name: string) => {
      if (name[0] !== '#') return NAMED[name] ?? whole
      const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

export function escapeXml(text: string): string {
  return text
    .replace(/_x([0-9A-Fa-f]{4})_/g, '_x005F_x$1_')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function attr(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)
  return match ? unescapeXml(match[1] ?? match[2]) : undefined
}

/** 여는 태그 문자열의 속성을 바꾼다. value가 null이면 지운다. */
export function setAttr(tag: string, name: string, value: string | number | null): string {
  const removed = tag.replace(new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`), '')
  if (value === null) return removed
  return removed.replace(/^<([\w:]+)/, `<$1 ${name}="${escapeXml(String(value))}"`)
}

/** <name ...>...</name> 또는 <name .../> 전체를 찾는다. 같은 이름이 중첩되지 않는 요소에만 쓴다. */
export function elements(xml: string, name: string): string[] {
  return xml.match(elementPattern(name, 'g')) ?? []
}

export function element(xml: string, name: string): string | undefined {
  return elementPattern(name, '').exec(xml)?.[0]
}

export function elementPattern(name: string, flags: string): RegExp {
  return new RegExp(`<${name}(?:\\s[^>]*)?(?:/>|(?<!/)>[\\s\\S]*?</${name}>)`, flags)
}

export function openTag(xml: string): string {
  return /^<[^>]*>/.exec(xml)?.[0] ?? ''
}

export function inner(xml: string): string {
  if (/^<[^>]*\/>/.test(xml)) return ''
  return xml.replace(/^<[^>]*>/, '').replace(/<\/[^>]*>$/, '')
}

export function colName(index: number): string {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

/** "B3" → { row: 3, col: 1 } (행은 1부터, 열은 0부터) */
export function parseRef(ref: string): { row: number; col: number } {
  const match = /^\$?([A-Z]+)\$?(\d+)$/.exec(ref)
  if (!match) throw new Error(`잘못된 셀 주소: ${ref}`)
  let col = 0
  for (const ch of match[1]) col = col * 26 + ch.charCodeAt(0) - 64
  return { row: Number(match[2]), col: col - 1 }
}

export function parseRange(ref: string) {
  const [a, b = a] = ref.split(':')
  return { from: parseRef(a), to: parseRef(b) }
}
