import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decode, encode } from '../src/encodings.js'
import { repair } from '../src/repair.js'

const TEXT = {
  Urdu: 'یہ فائل محفوظ ہو گئی ہے', Hindi: 'फ़ाइल सेव हो गई है', Arabic: 'تم حفظ الملف بنجاح', Korean: '점검도 완료된 상황입니다', Japanese: 'ファイルを保存しました',
  Chinese: '文件已成功保存', Turkish: 'Dosya başarıyla değiştirildi', Portuguese: 'Documentação e preço', German: 'Größe später ändern', Russian: 'Файл успешно сохранён', Emoji: 'saved ✅ 🎉 🚀 naïve'
}
const old = `const retries = 3\n${Object.entries(TEXT).map(([k, v]) => `const ${k} = "${v}" // ${k}`).join('\n')}\nend\n`
const bytes = (s) => new TextEncoder().encode(s)
const string = (b) => new TextDecoder().decode(b)
const edited = old.replace('retries = 3', 'retries = 5')
const misread = (s, name) => bytes(decode(bytes(s), name))

for (const name of ['windows-1252', 'latin1', 'gbk', 'euc-kr', 'shift_jis', 'big5', 'windows-1254', 'windows-1256', 'cp437', 'cp850'])
  test(`${name}: text comes back and the edit stays`, () => {
    for (const damaged of [misread(edited, name), misread(string(misread(edited, name)), name), encode(edited, name).bytes]) {
      const r = repair(bytes(old), damaged)
      assert.equal(string(r.bytes), edited)
      assert.ok(r.found.length > 5)
      assert.deepEqual(r.unsure, [])
    }
  })

test('a line that was edited and damaged keeps the edit', () => {
  for (const change of [(s) => s.replace('// German', '// size'), (s) => s.replace('const Urdu', 'let Urdu'), (s) => s.replaceAll('" //', '"; //')]) {
    assert.equal(string(repair(bytes(old), misread(change(old), 'windows-1252')).bytes), change(old))
    assert.equal(string(repair(bytes(old), encode(change(old), 'windows-1252').bytes).bytes), change(old))
  }
})

test('new text in a misread file is read backwards, also twice', () => {
  const more = old.replace('end', 'const neu = "Übergröße"\nend')
  const once = misread(more, 'windows-1252')
  assert.equal(string(repair(bytes(old), once).bytes), more)
  assert.equal(string(repair(bytes(old), misread(string(once), 'windows-1252')).bytes), more)
})

test('an old file that is not UTF-8 goes back byte by byte', () => {
  const [before, after] = ['a = "Größe"\nb = "später"\nc = 1\n', 'a = "Größe"\nb = "später"\nc = 2\nd = "über"\n'].map((s) => encode(s, 'windows-1252').bytes)
  const lost = repair(before, bytes(decode(after, 'utf-8')))
  assert.deepEqual([lost.found.map((f) => f.how), lost.unsure.map((u) => u.line)], [['unreadable', 'unreadable'], [4]])
  assert.equal(decode(lost.bytes, 'windows-1252').split('\n')[1], 'b = "später"')
  const converted = repair(before, bytes(decode(after, 'windows-1252')))
  assert.equal(converted.found[0].how, 'converted')
  assert.deepEqual(Buffer.from(converted.bytes), Buffer.from(after))
})

test('real edits are left alone', () => {
  const pairs = [
    ['msg = "فائل محفوظ ہو گئی"', 'msg = "فائل حذف ہو گئی"'], ['t = "Größe ändern"', 't = "Größe später ändern"'], ['x = "文件已保存"', 'x = "文件已删除"'],
    ['a = "preço"', 'a = "preco"'], ['q = "Größe?"', 'q = "?"'], ['m = "완료"', 'm = "실패"'], ['s = "“quoted”"', 's = "quoted"'], ['m = "저장"', 'm = "saved"'],
    // From real projects: a stray letter elsewhere fits the bytes of 책, and somebody repairs what was damaged before.
    ['[Håkon](x)\nold', 'new\n가능한 해결책을 검토'], [string(misread('t = "Größe ändern"', 'latin1')), 't = "Größe ändern"'], [string(misread('本文档介绍流程', 'windows-1252')), '本文档介绍流程']
  ]
  for (const [a, b] of pairs) {
    const r = repair(bytes(`${a}\nz\n`), bytes(`${b}\nz\n`))
    assert.equal(string(r.bytes), `${b}\nz\n`)
    assert.deepEqual([r.found, r.unsure], [[], []], b)
  }
})

test('says nothing sure about what it can not know', () => {
  // Two old lines, one line of question marks: either could be it.
  const two = repair(bytes('"保存"\n"削除"\n'), bytes('"??"\n'))
  assert.equal(two.found.length, 0)
  assert.deepEqual(repair(undefined, misread('Größe', 'windows-1252')).unsure.map((u) => u.guess), ['Größe'])
  assert.equal(repair(undefined, bytes('Gr\ufffd\ufffde')).unsure[0].why, 'lost letters')
  assert.equal(repair(undefined, encode('Größe', 'windows-1252').bytes).unsure[0].why, 'not UTF-8')
  assert.deepEqual(repair(undefined, bytes(old)).unsure, [])
})

test('line endings and a missing last line ending stay as they are', () => {
  const crlf = old.replaceAll('\n', '\r\n').trimEnd()
  assert.equal(string(repair(bytes(old), misread(crlf, 'windows-1252')).bytes), crlf)
})

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
function project() {
  const dir = mkdtempSync(join(tmpdir(), 'asal-'))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'pipe' }).toString()
  const asal = (...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  const put = (name, data) => writeFileSync(join(dir, name), data)
  git('init', '-q')
  git('config', 'core.autocrlf', 'false')
  put('app.js', old)
  put('ترجمہ.json', old)
  git('add', '.')
  git('commit', '-qm', 'one')
  return { dir, git, asal, put, get: (name) => readFileSync(join(dir, name), 'utf8') }
}

test('command: check, fix, keep a copy', () => {
  const p = project()
  assert.match(p.asal().out, /No damaged text in 0 changed files/)
  p.put('app.js', misread(edited, 'windows-1252'))
  p.put('ترجمہ.json', misread(old, 'gbk'))
  const check = p.asal()
  assert.equal(check.code, 1)
  assert.match(check.out, /22 damaged lines in 2 files/)
  assert.equal(p.asal('fix').code, 0)
  assert.equal(p.get('app.js'), edited)
  assert.equal(p.get('ترجمہ.json'), old)
  const kept = join(p.dir, '.git', 'asal')
  assert.deepEqual(readFileSync(join(kept, readdirSync(kept)[0], 'app.js')), Buffer.from(misread(edited, 'windows-1252')))
  assert.equal(p.asal().code, 0)
})

test('command: next commit, older commits, moved files, ignored files', () => {
  const p = project()
  p.put('app.js', misread(edited, 'windows-1252'))
  p.git('add', '.')
  p.put('app.js', edited)
  assert.equal(p.asal().code, 0)
  assert.equal(p.asal('check', '--staged').code, 1)
  assert.equal(p.asal('check', '--staged', '--ignore', '*.js').code, 0)
  p.put('.asalignore', '# generated\napp.js\n')
  assert.equal(p.asal('check', '--staged').code, 0)
  p.put('.asalignore', '')
  p.git('commit', '-qm', 'two')
  assert.equal(p.asal('check', '--base', 'HEAD~1', '--to', 'HEAD').code, 1)
  p.git('mv', 'ترجمہ.json', 'ur.json')
  p.put('ur.json', misread(old, 'windows-1252'))
  p.git('add', '.')
  assert.match(p.asal('check', '--staged').out, /ur\.json/)
  assert.equal(p.asal('check', '--base', 'nothing').code, 2)
  assert.equal(p.asal('nonsense').code, 2)
})

test('command: outside git, and text that would steer the terminal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'asal-'))
  const r = spawnSync(process.execPath, [cli], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /not in a git repository/)
  const p = project()
  p.put('x.txt', 'GrÃ¶ÃŸe \x1b[2J')
  assert.ok(!p.asal().out.includes('\x1b[2J'))
})

test('hook: goes in front of the hook that is there, once', () => {
  const p = project()
  const file = join(p.dir, '.git', 'hooks', 'pre-commit')
  writeFileSync(file, '#!/bin/sh\necho mine\nexit 0\n', { mode: 0o755 })
  p.asal('hook')
  p.asal('hook')
  const lines = readFileSync(file, 'utf8').split('\n')
  assert.equal(lines.filter((l) => l.includes('check --staged')).length, 1)
  assert.ok(lines.findIndex((l) => l.includes('check --staged')) < lines.indexOf('echo mine'))
  // The same hook with this copy of asal, so that the test needs no network.
  writeFileSync(file, readFileSync(file, 'utf8').replace('npx --yes github:naimatullah32/asal', `"${process.execPath.replaceAll('\\', '/')}" "${cli.replaceAll('\\', '/')}"`))
  p.put('app.js', misread(edited, 'windows-1252'))
  p.git('add', '.')
  assert.throws(() => p.git('commit', '-qm', 'damaged'))
  p.asal('fix')
  p.git('add', '.')
  p.git('commit', '-qm', 'fine')
  assert.equal(p.git('show', 'HEAD:app.js'), edited)
})
