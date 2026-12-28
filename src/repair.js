import { ENCODINGS, decode, decodeWide, encode, isWide, utf8 } from './encodings.js'

const bytesOf = (text) => new TextEncoder().encode(text)
const raw = (bytes) => decode(bytes, 'latin1')
const isPlain = (bytes) => bytes.every((b) => b < 128)

// Programs disagree on how they mark a byte or a letter they can't handle: U+FFFD, a control character, one or two question marks.
const MARKS = /[?\ufffd\u0080-\u009f\ue000-\uf8ff]+/g
const NOT_QUESTIONS = /[\ufffd\u0080-\u009f\ue000-\uf8ff]+/g
// With nothing left but question marks, only their exact number tells one line from another.
const telling = (text) => /[^\x00-\x7f]/.test(text.replace(MARKS, ''))
const level = (text, all = telling(text)) => text.replace(all ? MARKS : NOT_QUESTIONS, '\ufffd')

/** Splits a file into lines of bytes, each without its line ending. */
export function split(bytes) {
  const lines = []
  let from = 0
  while (from <= bytes.length) {
    let to = bytes.indexOf(10, from)
    if (to < 0) to = bytes.length
    const cr = to > from && bytes[to - 1] === 13 ? 1 : 0
    lines.push({ bytes: bytes.subarray(from, to - cr), end: bytes.subarray(to - cr, to + 1) })
    from = to + 1
  }
  return lines
}

// Text that was already double-encoded turns into proper UTF-8 this way. That is somebody's repair, not damage.
const healed = (bytes) => !isPlain(bytes) && utf8(bytes) !== undefined
const marked = (text) => text.replace(/[\u0080-\u009f]/g, '\ufffd')

/**
 * The known kinds of damage. `apply` takes the bytes of an older line and returns what became of it:
 * text when the result was saved as UTF-8, bytes when it was saved in another encoding, undefined if it can't be this.
 */
function kinds(legacy) {
  if (legacy) return [{ how: 'unreadable', apply: (b) => ({ text: decode(b, 'utf-8') }) }, ...ENCODINGS.map((name) => ({ how: 'converted', name, apply: (b) => clean(decode(b, name)) }))]
  const list = []
  for (const name of ENCODINGS) {
    const readers = isWide(name) ? [(b) => decode(b, name), ...[[1], [1, false], [2]].map((how) => (b) => decodeWide(b, name, ...how))] : [(b) => decode(b, name)]
    for (const read of readers) {
      list.push({ how: 'misread', name, apply: (b) => ({ text: read(b) }) })
      // Twice. The first time, undefined bytes became either a control character or U+FFFD.
      list.push({ how: 'misread', name, apply: (b) => ({ text: read(bytesOf(read(b))) }) })
      if (!isWide(name)) list.push({ how: 'misread', name, apply: (b) => ({ text: read(bytesOf(marked(read(b)))) }) })
    }
    for (const wide of [false, true]) {
      const apply = (b) => {
        const { bytes } = encode(utf8(b), name, wide)
        return healed(bytes) ? undefined : { bytes }
      }
      list.push({ how: 'written', name, apply })
    }
  }
  return list
}
const clean = (text) => (text.includes('\ufffd') ? undefined : { text })
// Text and bytes are kept apart by their first letter.
const id = (d) => d && (d.text === undefined ? `b${raw(d.bytes)}` : `t${d.text}`)
const ids = (line) => [line.text === undefined ? undefined : `t${line.text}`, `b${line.key}`]

const count = (text, c) => text.split(c).length - 1
const plain = (text) => !/[^\x00-\x7f]/.test(text)

/**
 * A line that was edited and damaged at the same time. The edit has to be plain ASCII, and everything
 * around it has to be the older line, damaged in this way. Then the older text goes back around the edit.
 */
function repairEdited(line, old, kind) {
  if (old.text === undefined) return
  // Damage never reaches further than one letter behind a non-English piece, so these units can be looked at one by one.
  const units = old.text.match(/[^\x00-\x7f]+[\x00-\x7f]?|[\x00-\x7f]/g)
  const broken = units.map((u) => (plain(u) ? undefined : kind.apply(bytesOf(u))))
  const sample = broken.find((x) => x)
  if (!sample || units.some((u, i) => !plain(u) && !broken[i])) return
  const isText = sample.text !== undefined
  if (isText && line.text === undefined) return
  const after = broken.map((d, i) => (d ? (isText ? d.text : raw(d.bytes)) : units[i]))
  const all = telling(isText ? line.text : line.key)
  const now = level(isText ? line.text : line.key, all)
  let head = 0
  for (let done = ''; head < units.length; head++) {
    done += after[head]
    if (!now.startsWith(level(done, all))) break
  }
  const start = level(after.slice(0, head).join(''), all)
  let tail = units.length
  while (tail > head) {
    const end = level(after.slice(tail - 1).join(''), all)
    if (!now.endsWith(end) || start.length + end.length > now.length) break
    tail--
  }
  const end = level(after.slice(tail).join(''), all)
  const middle = now.slice(start.length, now.length - end.length)
  const [first, last] = [units.slice(0, head).join(''), units.slice(tail).join('')]
  if (!plain(middle) || !plain(units.slice(head, tail).join('')) || (first + last).length < old.text.length / 2) return
  // Question marks also occur in normal text, so they have to add up exactly, and one or two prove nothing.
  const marks = after.reduce((n, a, i) => n + (broken[i] ? count(a, '?') : 0), 0)
  if (marks && (marks < 3 || count(isText ? line.text : line.key, '?') !== count(after.join(''), '?'))) return
  return bytesOf(first + middle + last)
}

/** Undoes a misreading, more than once if needed. All the way or not at all. */
function backwards(text, name) {
  let bytes
  for (let n = 0; n < 3; n++) {
    const step = encode(text, name)
    if (step.lost || !healed(step.bytes)) break
    bytes = step.bytes
    text = utf8(bytes)
  }
  return bytes && !text.includes('\ufffd') && !looksMisread(text) ? bytes : undefined
}

/** Double-encoded text in a line that has no older version: Ã¼ for ü. */
function looksMisread(text) {
  for (const run of text.match(/[^\x00-\x7f]{2,}/g) ?? []) {
    for (const name of ['windows-1252', 'latin1']) {
      const { bytes, lost } = encode(run, name)
      const fixed = lost ? undefined : utf8(bytes)
      if (fixed !== undefined) return { was: run, fixed }
    }
  }
}

function spoiled(bytes) {
  const text = utf8(bytes)
  return text !== undefined && (text.includes('\ufffd') || Boolean(looksMisread(text)))
}

/**
 * Compares a file with its older version. `before` and `now` are bytes, `before` is undefined for a new file.
 * Returns the damaged lines and the repaired file. A line is only changed when it is provably the older
 * line, damaged in a known way. Everything else is left as it is.
 */
export function repair(before, now) {
  const current = split(now)
  const older = before ? split(before) : []
  const key = (l) => raw(l.bytes)
  const inOld = new Set(older.map(key))
  const inNow = new Set(current.map(key))
  const full = (l, i) => ({ ...l, i, key: key(l), text: utf8(l.bytes) })
  const changed = current.map(full).filter((l) => !inOld.has(l.key) && l.bytes.length)
  let gone = older.map(full).filter((l) => !inNow.has(l.key) && !isPlain(l.bytes))
  const legacy = Boolean(before) && utf8(before) === undefined
  const found = []
  const fixed = new Map()
  const used = new Set()
  const mark = (line, kind, bytes, from) => {
    // Never swap clean text for damaged text, whatever the comparison says.
    if (spoiled(bytes) && !spoiled(line.bytes)) return
    fixed.set(line.i, bytes)
    if (from) used.add(from.i)
    const how = kind.how !== 'written' ? kind.how : line.text === undefined ? 'other encoding' : 'lost'
    found.push({ line: line.i + 1, how, name: kind.name, now: show(line.bytes), fixed: show(bytes) })
  }

  if (gone.length && changed.length) {
    // One accident usually explains a whole file, so start with the kind that fits most lines.
    const present = new Set(changed.flatMap(ids).filter(Boolean).map((x) => level(x)))
    const some = gone.length <= 60 ? gone : gone.filter((_, i) => i % Math.ceil(gone.length / 60) === 0)
    const likely = kinds(legacy)
      .map((kind) => ({ kind, hits: some.filter((o) => { const x = id(kind.apply(o.bytes)); return x && x.slice(1) !== (o.text ?? '') && present.has(level(x)) }).length }))
      .filter((k) => k.hits)
      .sort((a, b) => b.hits - a.hits)
      .map((k) => k.kind)
    for (const kind of likely) {
      // With question marks only their exact number tells one line from another.
      for (const by of kind.how === 'written' ? [(x) => x] : [(x) => x, (x) => level(x)]) {
        const table = new Map()
        for (const old of gone) {
          if (used.has(old.i)) continue
          const x = id(kind.apply(old.bytes))
          if (!x || x.slice(1) === (old.text ?? '')) continue
          table.set(by(x), [...(table.get(by(x)) ?? []), old])
        }
        const groups = new Map()
        for (const line of changed) {
          if (fixed.has(line.i)) continue
          const x = ids(line).find((x) => x && table.has(by(x)))
          if (x) groups.set(by(x), [...(groups.get(by(x)) ?? []), line])
        }
        for (const [x, lines] of groups) {
          const from = table.get(x)
          // Two different lines can end up the same, such as ????. In the same number they are still in the same order.
          const one = new Set(from.map((o) => o.key)).size === 1
          if (one || from.length === lines.length) lines.forEach((line, n) => mark(line, kind, from[one ? Math.min(n, from.length - 1) : n].bytes, from[one ? Math.min(n, from.length - 1) : n]))
        }
      }
    }
    // Lines that were edited as well. If the file shows no other damage, every kind has to be tried.
    gone = gone.filter((o) => !used.has(o.i))
    if (!legacy) {
      const rest = changed.filter((l) => !fixed.has(l.i) && (!isPlain(l.bytes) || l.key.includes('?')))
      const all = likely.length ? likely : kinds(false)
      for (const line of rest) {
        const close = gone.filter((o) => !used.has(o.i)).sort((a, b) => Math.abs(a.i - line.i) - Math.abs(b.i - line.i)).slice(0, likely.length ? 20 : 5)
        search: for (const kind of all) {
          for (const old of close) {
            const bytes = repairEdited(line, old, kind)
            if (!bytes || raw(bytes) === line.key) continue
            mark(line, kind, bytes, old)
            break search
          }
        }
      }
      // New text in a file where everything else was misread in one way: read it backwards.
      const names = [...new Set(found.filter((f) => f.how === 'misread').map((f) => f.name))]
      for (const line of changed) {
        if (fixed.has(line.i) || isPlain(line.bytes) || line.text === undefined) continue
        for (const name of names) {
          const bytes = backwards(line.text, name)
          if (!bytes) continue
          mark(line, { how: 'misread', name }, bytes)
          break
        }
      }
    }
  }

  // Lines without an older version can only be pointed out.
  const oldText = before && utf8(before)
  // If the whole file was converted, the encoding it had is the one that explains every line.
  const converted = found.filter((f) => f.how === 'converted')
  const encoding = legacy && converted.length ? ENCODINGS.find((name) => converted.every((f) => encode(f.now, name).lost === 0 && raw(encode(f.now, name).bytes) === raw(fixed.get(f.line - 1)))) : undefined
  const unsure = []
  for (const line of changed) {
    if (fixed.has(line.i) || isPlain(line.bytes)) continue
    const text = utf8(line.bytes)
    if (legacy) {
      if (text === undefined || !found.length) continue
      // A new line, in UTF-8, among lines that are going back to their older encoding.
      const back = encoding && encode(text, encoding)
      if (back && !back.lost) fixed.set(line.i, back.bytes)
      else unsure.push({ line: line.i + 1, why: 'mixed', now: text })
    } else if (text === undefined) unsure.push({ line: line.i + 1, why: 'not UTF-8', now: decode(line.bytes, 'utf-8') })
    else if (text.includes('\ufffd') && !oldText?.includes('\ufffd')) unsure.push({ line: line.i + 1, why: 'lost letters', now: text })
    else if (found.some((f) => f.how === 'misread')) unsure.push({ line: line.i + 1, why: 'damaged file', now: text })
    else {
      const m = looksMisread(text)
      if (m && !oldText?.includes(m.was)) unsure.push({ line: line.i + 1, why: 'looks misread', now: text, guess: text.replace(m.was, m.fixed) })
    }
  }
  found.sort((a, b) => a.line - b.line)
  const out = current.flatMap((l, i) => [fixed.get(i) ?? l.bytes, l.end])
  return { found, unsure, encoding, bytes: fixed.size ? concat(out) : now }
}

const show = (bytes) => utf8(bytes) ?? decode(bytes, 'windows-1252')
function concat(parts) {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    all.set(p, at)
    at += p.length
  }
  return all
}
