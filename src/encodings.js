// The encodings that tools fall back to when they do not use UTF-8: Windows "ANSI" code pages and old console code pages.
const HIGH = {
  cp437: 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0',
  cp850: 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0',
  latin1: Array.from({ length: 128 }, (_, i) => String.fromCharCode(128 + i)).join('')
}
const BUILT_IN = ['windows-1252', 'windows-1250', 'windows-1251', 'windows-1253', 'windows-1254', 'windows-1255', 'windows-1256', 'windows-1257', 'windows-1258', 'windows-874', 'iso-8859-2', 'ibm866', 'gbk', 'big5', 'euc-kr', 'shift_jis']
const WIDE = new Set(['gbk', 'big5', 'euc-kr', 'shift_jis'])
export const ENCODINGS = [...BUILT_IN.slice(0, 1), 'latin1', ...BUILT_IN.slice(1), 'cp437', 'cp850']

const decoders = new Map()
/** Bytes to text. Bytes that mean nothing become U+FFFD. */
export function decode(bytes, name) {
  if (HIGH[name]) {
    let text = ''
    for (const b of bytes) text += b < 128 ? String.fromCharCode(b) : HIGH[name][b - 128]
    return text
  }
  if (!decoders.has(name)) decoders.set(name, new TextDecoder(name, { ignoreBOM: true }))
  return decoders.get(name).decode(bytes)
}

/**
 * Windows code page 949 holds the 8822 syllables that EUC-KR lacks, in the order of Unicode, in the free places.
 * Not every version of Node.js knows them.
 */
function hangul(put, map) {
  const missing = []
  for (let c = 0xac00; c <= 0xd7a3; c++) if (!map.has(String.fromCharCode(c))) missing.push(String.fromCharCode(c))
  let n = 0
  for (let a = 0x81; a <= 0xc6 && n < missing.length; a++)
    for (let b = 0x41; b <= (a < 0xa1 ? 0xfe : 0xa0) && n < missing.length; b++) if (b <= 0x5a || (b >= 0x61 && b <= 0x7a) || b >= 0x81) put(missing[n++], [a, b])
}

const tables = new Map()
const alternatives = new Map()
function table(name) {
  if (tables.has(name)) return tables.get(name)
  const map = new Map()
  const more = []
  const put = (text, bytes) => {
    if ([...text].length !== 1 || text === '\ufffd') return
    if (!map.has(text)) map.set(text, bytes)
    else more.push([text, bytes])
  }
  const add = (...bytes) => put(decode(Uint8Array.from(bytes), name), bytes)
  for (let a = 128; a < 256; a++) add(a)
  if (WIDE.has(name)) for (let a = 129; a < 255; a++) for (let b = 64; b < 255; b++) add(a, b)
  if (name === 'euc-kr') hangul(put, map)
  tables.set(name, map)
  alternatives.set(name, more)
  return map
}

/** Text to bytes. Letters the encoding does not have become a question mark, as in most programs. */
export function encode(text, name, wide = false) {
  const map = table(name)
  const out = []
  let lost = 0
  for (const c of text) {
    if (c < '\x80') out.push(c.charCodeAt(0))
    else if (map.has(c)) out.push(...map.get(c))
    else {
      lost++
      out.push(63)
      if (wide && c.length === 2) out.push(63) // Windows counts an emoji as two letters.
    }
  }
  return { bytes: Uint8Array.from(out), lost }
}

const pairs = new Map()
/**
 * Bytes to text for the encodings with two bytes per letter, as other programs do it. After two bytes that
 * mean nothing, some programs go on behind both and most behind the first. Some also know no single bytes above 127.
 */
export function decodeWide(bytes, name, step, singles = true) {
  if (!pairs.has(name)) pairs.set(name, new Map([...table(name), ...alternatives.get(name)].filter(([c]) => c < '\ue000' || c > '\uf8ff').map(([c, b]) => [b.length === 2 ? b[0] * 256 + b[1] : b[0], c])))
  const map = pairs.get(name)
  let text = ''
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]
    if (b < 128) text += String.fromCharCode(b)
    else if (singles && map.has(b)) text += map.get(b)
    else if (map.has(b * 256 + bytes[i + 1])) text += map.get(b * 256 + bytes[++i])
    else {
      text += '\ufffd'
      if (step === 2 && bytes[i + 1] > 127) i++
    }
  }
  return text
}
export const isWide = (name) => WIDE.has(name)

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
/** The text, or undefined when the bytes are not UTF-8. */
export function utf8(bytes) {
  try {
    return strict.decode(bytes)
  } catch {}
}
