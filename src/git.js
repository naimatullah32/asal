import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { repair } from './repair.js'

const MOST = 5e6
const git = (args, options = {}) => execFileSync('git', args, { maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], ...options })
const text = (args, options) => git(args, options).toString()
// The commit before the first one.
const EMPTY = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

export function repository(cwd = process.cwd()) {
  try {
    return text(['rev-parse', '--show-toplevel'], { cwd }).trim()
  } catch {
    throw new Error('This folder is not in a git repository. asal needs the older version of a file to bring its text back.')
  }
}

const commit = (root, name) => {
  try {
    return text(['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`], { cwd: root }).trim()
  } catch {
    if (name === 'HEAD') return EMPTY
    throw new Error(`There is no commit called ${name}`)
  }
}

/** Files that differ: [{ path, from }]. `from` is the older name, or undefined for a new file. */
function changes(root, base, { staged, to }) {
  const args = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--name-status', '-M', '-z', '--diff-filter=AMR']
  if (staged) args.push('--cached')
  const parts = text([...args, base, ...(to ? [to] : []), '--'], { cwd: root }).split('\0')
  const list = []
  for (let i = 0; parts[i]; ) {
    const kind = parts[i][0]
    if (kind === 'R') {
      list.push({ from: parts[i + 1], path: parts[i + 2] })
      i += 3
    } else {
      list.push({ from: kind === 'A' ? undefined : parts[i + 1], path: parts[i + 1] })
      i += 2
    }
  }
  if (!staged && !to) for (const path of text(['ls-files', '--others', '--exclude-standard', '-z'], { cwd: root }).split('\0')) if (path) list.push({ path })
  return list
}

/** Reads many files out of git with one process. */
function blobs(root, names) {
  if (!names.length) return []
  const out = spawnSync('git', ['cat-file', '--batch', '-z'], { cwd: root, input: names.map((n) => `${n}\0`).join(''), maxBuffer: 1 << 30 })
  if (out.status !== 0) return names.map((n) => one(root, n)) // git older than 2.38
  let at = 0
  return names.map(() => {
    const end = out.stdout.indexOf(10, at)
    const [, type, size] = out.stdout.subarray(at, end).toString().match(/ (\w+) (\d+)$/) ?? []
    at = end + 1
    if (!type) return undefined
    const bytes = out.stdout.subarray(at, at + Number(size))
    at += Number(size) + 1
    return type === 'blob' ? bytes : undefined
  })
}
const one = (root, name) => {
  const r = spawnSync('git', ['cat-file', 'blob', name], { cwd: root, maxBuffer: 1 << 30 })
  return r.status === 0 ? r.stdout : undefined
}

const usable = (bytes) => bytes && bytes.length <= MOST && !bytes.subarray(0, 8000).includes(0)

function onDisk(file) {
  try {
    const s = lstatSync(file)
    return s.isFile() && s.size <= MOST ? readFileSync(file) : undefined
  } catch {}
}

/**
 * Looks at every changed file.
 * base:   the version to compare with, HEAD unless given
 * staged: look at what the next commit would hold, instead of the files on disk
 * to:     look at this commit, instead of the files on disk
 */
export function inspect({ root = repository(), base = 'HEAD', staged = false, to, ignore = [] } = {}) {
  const from = commit(root, base)
  const until = to && commit(root, to)
  const skip = ignore.map(pattern)
  const list = changes(root, from, { staged, to: until }).filter((f) => !skip.some((p) => p.test(f.path)))
  const before = blobs(root, list.map((f) => (f.from ? `${from}:${f.from}` : `${from}:`)))
  const now = staged || until ? blobs(root, list.map((f) => `${until ?? ''}:${f.path}`)) : list.map((f) => onDisk(join(root, f.path)))
  const results = []
  list.forEach((f, i) => {
    if (!usable(now[i]) || (f.from && !usable(before[i]))) return
    const r = repair(f.from && before[i], now[i])
    if (r.found.length || r.unsure.length) results.push({ path: f.path, ...r })
  })
  return { root, files: list.length, results }
}

/** Writes the repaired files. The damaged ones are kept inside .git first. */
export function write(root, results) {
  const folder = join(text(['rev-parse', '--absolute-git-dir'], { cwd: root }).trim(), 'asal', new Date().toISOString().replace(/[:.]/g, '-'))
  for (const r of results.filter((x) => x.found.length)) {
    const copy = join(folder, r.path)
    mkdirSync(dirname(copy), { recursive: true })
    copyFileSync(join(root, r.path), copy)
    writeFileSync(join(root, r.path), r.bytes)
  }
  return folder
}

/** * stays inside one folder, ** does not, and a pattern without / fits in every folder. */
function pattern(glob) {
  const body = glob.replace(/\/$/, '/**').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?|\*|\?/g, (m) => (m === '*' ? '[^/]*' : m === '?' ? '[^/]' : '.*'))
  return new RegExp(`^${glob.replace(/\/$/, '').includes('/') ? '' : '(?:.*/)?'}${body.replace(/^\//, '')}$`)
}

const HOOK = '# asal: stop a commit that would lose non-English text'
export function installHook(root, command) {
  const file = resolve(root, text(['rev-parse', '--git-path', 'hooks/pre-commit'], { cwd: root }).trim())
  let old = ''
  try {
    old = readFileSync(file, 'utf8')
  } catch {}
  if (old.includes(HOOK)) return { file, already: true }
  if (old && !/^#!.*\bsh\b/.test(old)) throw new Error(`There is already a pre-commit hook that is not a shell script. Add this line to it yourself: ${command}`)
  if (old && process.platform !== 'win32' && !(statSync(file).mode & 0o111)) throw new Error(`There is already a pre-commit hook, but it is switched off. Switch it on with chmod +x "${file}", or delete it, then run asal hook again.`)
  mkdirSync(dirname(file), { recursive: true })
  const [first, ...rest] = old ? old.split('\n') : ['#!/bin/sh']
  // At the top, because an older hook can end with exit or exec.
  writeFileSync(file, [first, HOOK, `${command} || exit 1`, ...rest].join('\n').replace(/\n*$/, '\n'), { mode: 0o755 })
  return { file }
}
