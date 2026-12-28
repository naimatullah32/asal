<p align="center"><img src="assets/logo.svg" width="84" alt=""></p>
<h1 align="center">asal</h1>
<p align="center">Brings back non-English text that an AI coding tool or a script has damaged.<br><i>Asal</i> is Urdu for original.</p>
<p align="center"><a href="https://github.com/naimatullah32/asal/actions/workflows/test.yml"><img src="https://github.com/naimatullah32/asal/actions/workflows/test.yml/badge.svg" alt="test"></a></p>

<p align="center"><img src="assets/terminal.png" width="760" alt="asal finds four damaged lines in German, Urdu, Korean and Turkish, and asal fix puts the original text back"></p>

You ask an AI tool to change one number. It changes the number, and on the way `Größe` becomes `GrÃ¶ÃŸe` and `محفوظ` becomes `?????`. The code still runs, so you find out when a user does.

People report this for [Cursor](https://forum.cursor.com/t/encoding-errors-on-new-files/161536), [Codex](https://github.com/openai/codex/issues/13743) and [Claude Code](https://github.com/anthropics/claude-code/issues/7134), most often on Windows.

Your last commit still has the right text. asal compares each changed line with it, puts the original text back, and keeps the edit you asked for.

## Use it

You need [Node.js](https://nodejs.org) 20 or newer, and a project in git.

```
npx github:naimatullah32/asal          # look at the files you have changed
npx github:naimatullah32/asal fix      # put the original text back
npx github:naimatullah32/asal hook     # check before every commit from now on
```

`fix` keeps the damaged files in `.git/asal`, in case you want them back.

Already committed the damage? Compare with a version from before it:

```
npx github:naimatullah32/asal fix --base abc1234
```

The hook starts faster if asal is part of the project: `npm install --save-dev github:naimatullah32/asal`, then `npx asal hook`.

### In GitHub Actions

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- run: npx --yes github:naimatullah32/asal check --base "origin/$BASE"
  env:
    BASE: ${{ github.base_ref }}
```

This is for the `pull_request` event. Exit code 1 means damaged text was found.

### Files that show damaged text on purpose

Leave them out with `--ignore 'docs/encoding.md'`, or list them in a file named `.asalignore`, one pattern per line.

## What it repairs

| What happened | What you see |
| --- | --- |
| UTF-8 was read as another encoding | `Größe` is now `GrÃ¶ÃŸe`, `用户` is now `鐢ㄦ埛` |
| The same, twice | `Größe` is now `GrÃƒÂ¶ÃƒÅ¸e` |
| It was saved in an encoding without these letters | `محفوظ` is now `?????` |
| An old file that is not UTF-8 was read as UTF-8 | `Größe` is now `Gr��e` |
| An old file was changed to UTF-8 without asking | Looks fine in the editor, breaks the program that reads it |

It knows 19 encodings, among them the Windows code pages, GBK, Big5, Shift JIS and the Korean code page 949.

## Why it does not guess

Other tools look at the damaged text and work out what it might have been. That can't work for `?????`, where the letters are gone.

asal goes the other way. It takes the older line from git, damages it in every way it knows, and looks for the result in your file. If it fits, the older line is proven to be the original. If it doesn't, asal leaves the line alone, and points it out if it looks wrong.

## How well it works

**Repair.** I took translation files from [Mastodon](https://github.com/mastodon/mastodon) in 18 languages that I had not used while building asal. I edited some lines, then damaged the files in 11 ways with Python and the Node package iconv-lite. Of 246,163 damaged lines, 245,246 came back exactly (99.6%). None was replaced with wrong text.

**False alarms.** I ran it over 4,439 real commits of 15 translated documentation projects, 22,381 files. In the final version it raised no alarm.

The damage in the first test was made by scripts. I have not measured it on damage made by the AI tools themselves.

## What it can't do

- **New files and new lines** have no older version. `GrÃ¶ÃŸe` is pointed out with a suggestion, but `????` in a new file is not noticed.
- **A single wrong letter.** Some models [misspell a Korean syllable now and then](https://github.com/anthropics/claude-code/issues/83033). That looks the same as an edit, so asal says nothing.
- **Letters swapped on purpose**, such as `ü` for `u` or curly quotes for straight ones. That is also just an edit.
- **UTF-16 files** and files over 5 MB are skipped.
- **Changing a project to UTF-8 on purpose** sets it off. Commit that with `git commit --no-verify`.

## Similar tools

[ftfy](https://github.com/rspeer/python-ftfy) repairs damaged text when you don't have the original. [text-encoding-guard](https://github.com/haodehaode378/text-encoding-guard) finds and repairs damaged Chinese. [nojibake](https://github.com/don9x2E/nojibake) checks a file's encoding before an AI tool opens it.

## License

[MIT](LICENSE)
