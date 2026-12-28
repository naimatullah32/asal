#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { inspect, installHook, repository, write } from './git.js'

const HELP = `asal brings back non-English text that an AI tool or a script has damaged

  asal              look at the files you have changed
  asal fix          put the original text back, from the version in git
  asal hook         check before every commit from now on

  --base main       compare with this commit or branch instead of the last commit
  --to abc123       look at this commit instead of the files on disk
  --staged          look at what the next commit would hold
  --ignore '*.txt'  leave files out, also one pattern per line in .asalignore
  --json            print the findings as JSON

Exit code 1 means damaged text was found.`

const HOW = {
  misread: (n) => `UTF-8 read as ${n}`,
  lost: (n) => `saved as ${n}, which does not have these letters`,
  'other encoding': (n) => `saved as ${n} instead of UTF-8`,
  unreadable: () => 'the file is not UTF-8, but was read as UTF-8',
  converted: () => 'the file was not UTF-8 and has been changed to UTF-8'
}
const WHY = {
  'looks misread': 'looks damaged, but there is no older version of this line',
  'lost letters': 'has letters that were lost, and there is no older version of this line',
  'not UTF-8': 'is not UTF-8',
  'damaged file': 'is new or changed, in a file that was damaged',
  mixed: 'is in UTF-8, the rest of the file is not'
}
const color = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (n, s) => (color ? `\x1b[${n}m${s}\x1b[0m` : s)
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`
const short = (s) => {
  // Control characters in a file must not reach the terminal.
  const clean = s.trim().replace(/[\x00-\x1f\x7f-\x9f]/g, '·')
  return clean.length > 90 ? `${clean.slice(0, 89)}…` : clean
}

function print(results, { fixing }) {
  for (const r of results) {
    console.log(`\n${paint(1, r.path)}`)
    let how
    for (const f of r.found.slice(0, 8)) {
      const say = HOW[f.how](f.name)
      if (say !== how) console.log(`  ${paint(2, (how = say))}`)
      console.log(`  ${String(f.line).padStart(5)}  ${paint(31, `- ${short(f.now)}`)}\n         ${paint(32, `+ ${short(f.fixed)}`)}`)
    }
    if (r.found.length > 8) console.log(`         and ${count(r.found.length - 8, 'more line')}`)
    for (const u of r.unsure.slice(0, 5)) console.log(`  ${String(u.line).padStart(5)}  ${paint(33, `? ${short(u.now)}`)}\n         ${WHY[u.why]}${u.guess ? `. Maybe: ${short(u.guess)}` : ''}`)
    if (r.unsure.length > 5) console.log(`         and ${count(r.unsure.length - 5, 'more line')} to look at`)
  }
  const lines = results.reduce((n, r) => n + r.found.length, 0)
  const files = results.filter((r) => r.found.length).length
  const unsure = results.reduce((n, r) => n + r.unsure.length, 0)
  console.log()
  if (lines) console.log(fixing ? paint(32, `Put the original text back in ${count(lines, 'line')} of ${count(files, 'file')}`) : paint(31, `${count(lines, 'damaged line')} in ${count(files, 'file')}`))
  if (unsure) console.log(paint(33, `${count(unsure, 'line')} to look at yourself`))
  return { lines, unsure }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { base: { type: 'string' }, to: { type: 'string' }, staged: { type: 'boolean' }, ignore: { type: 'string', multiple: true }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }
  })
  const [what = 'check', ...rest] = positionals
  if (values.help) return console.log(HELP)
  if (!['check', 'fix', 'hook'].includes(what) || rest.length) throw new Error(HELP)
  const root = repository()
  if (what === 'hook') {
    const { file, already } = installHook(root, `npx ${existsSync(join(root, 'node_modules/asal')) ? '--no-install asal' : '--yes github:naimatullah32/asal'} check --staged`)
    return console.log(`${already ? 'The check is already in' : 'Every commit is now checked first. The check is in'} ${relative(process.cwd(), file) || file}`)
  }
  if (what === 'fix' && (values.staged || values.to)) throw new Error('asal fix works on the files on disk, so it has no --staged and no --to')
  let ignore = values.ignore ?? []
  try {
    ignore = [...ignore, ...readFileSync(join(root, '.asalignore'), 'utf8').split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'))]
  } catch {}
  const { files, results } = inspect({ root, base: values.base, staged: values.staged, to: values.to, ignore })
  const fixing = what === 'fix'
  const folder = fixing && results.some((r) => r.found.length) ? write(root, results) : undefined
  if (values.json) {
    console.log(JSON.stringify(results.map(({ path, found, unsure }) => ({ path, found, unsure })), null, 2))
    process.exitCode = results.some((r) => (fixing ? 0 : r.found.length) + r.unsure.length) ? 1 : 0
    return
  }
  if (!results.length) return console.log(`No damaged text in ${count(files, 'changed file')}`)
  const { lines, unsure } = print(results, { fixing })
  if (folder) console.log(`The damaged versions are kept in ${relative(process.cwd(), folder)}`)
  else if (lines) console.log(`Run ${paint(1, `npx github:naimatullah32/asal fix${values.base ? ` --base ${values.base}` : ''}`)} to put the original text back${values.staged ? ', then git add the files again' : ''}`)
  if (values.staged && !fixing) console.log('To commit anyway: git commit --no-verify')
  process.exitCode = unsure || (lines && !fixing) ? 1 : 0
}

try {
  main()
} catch (e) {
  console.error(e.message)
  process.exitCode = 2
}
