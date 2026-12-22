import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EditRefused, addSiblingBefore, wrapParent, merge, mergeIntoParent, mergeWithPrevious, move, setFlag,
  toggleIcon, clearIcons, numberChildren, unnumberChildren, splitLabel, keyAction, navigate, foldToLevel,
  dropMode, layout, parse, searchNodes, rename, setColor, setTheme, readOptions, setNote, setCallout, noteText
} from '../editor/core.js'

const id = (source: string, label: string): string => {
  const found = [...parse(source).nodes.values()].find((n) => n.text === label)
  assert.ok(found, `node ${label}`)
  return found.id
}

const DOC = `---
title: Demo
---

# Root

## Plan

Intro **text** with [a link](https://example.com) and $x^2$.

- [ ] alpha with \`code\`
- beta

  Beta paragraph.

  \`\`\`js
  run()
  \`\`\`

  <!-- beta comment -->

  > beta quote

  - kid
- gamma

## Ship

Ship notes.

### Later

Later notes.
`

test('add sibling above', () => {
  assert.equal(addSiblingBefore('- a\n- b\n', '0.1', 'n').text, '- a\n- n\n- b\n')
  assert.equal(addSiblingBefore('- [x] a\n', '0.0', 'n').text, '- [ ] n\n- [x] a\n')
  assert.equal(addSiblingBefore('## A\n\n## B\n', '0.1', 'n').text, '## A\n\n## n\n\n## B\n')
  const out = addSiblingBefore(DOC, id(DOC, 'Ship'), 'Build')
  assert.equal(out.text, DOC.replace('## Ship', '## Build\n\n## Ship'))
})

test('wrap in a new parent', () => {
  assert.equal(wrapParent('- a\n- b\n  - c\n', '0.1', 'P').text, '- a\n- P\n  - b\n    - c\n')
  assert.equal(wrapParent('1. a\n2. b\n', '0.1', 'P').text, '1. a\n2. P\n   1. b\n')
  const heading = wrapParent(DOC, id(DOC, 'Ship'), 'P')
  assert.equal(heading.text, DOC.replace('## Ship', '## P\n\n### Ship').replace('### Later', '#### Later'))
  assert.equal(parse(heading.text).nodes.get(heading.id!)!.text, 'P')
  assert.throws(() => wrapParent('###### a\n', '0.0'), EditRefused)
})

test('flags replace and clear, leaving the rest of the line alone', () => {
  const at = id(DOC, 'alpha with `code`')
  const red = setFlag(DOC, at, '🚩').text
  assert.equal(red, DOC.replace('- [ ] alpha', '- [ ] 🚩 alpha'))
  const blue = setFlag(red, at, '🔵').text
  assert.equal(blue, DOC.replace('- [ ] alpha', '- [ ] 🔵 alpha'))
  assert.equal(setFlag(blue, at, null).text, DOC)
  assert.equal(setFlag('## T ##\n', '0.0', '🟢').text, '## 🟢 T ##\n')
  assert.equal(setFlag('- soft\n  wrap\n', '0.0', '🟢').text, '- 🟢 soft\n  wrap\n')
  assert.equal(setFlag('- 🚩 # not a heading\n', '0.0', null).text, '- \\# not a heading\n')
  assert.equal(setFlag('- a\r\n- b\r\n', '0.1', '🟣').text, '- a\r\n- 🟣 b\r\n')
  assert.throws(() => setFlag('- > quote\n', '0.0', '🚩'), EditRefused)
})

test('icons toggle and priorities replace each other', () => {
  let text = toggleIcon('- [x] $a$ [l](u)\n', '0.0', '✅').text
  assert.equal(text, '- [x] ✅ $a$ [l](u)\n')
  text = toggleIcon(text, '0.0', '1️⃣').text
  text = toggleIcon(text, '0.0', '3️⃣').text
  assert.equal(text, '- [x] 3️⃣ ✅ $a$ [l](u)\n')
  text = setFlag(toggleIcon(text, '0.0', '⚠️').text, '0.0', '🚩').text
  assert.equal(text, '- [x] 🚩 3️⃣ ✅ ⚠️ $a$ [l](u)\n')
  assert.equal(toggleIcon(text, '0.0', '✅').text, '- [x] 🚩 3️⃣ ⚠️ $a$ [l](u)\n')
  assert.equal(toggleIcon(text, '0.0', '3️⃣').text, '- [x] 🚩 ✅ ⚠️ $a$ [l](u)\n')
  assert.equal(clearIcons(text, '0.0').text, '- [x] 🚩 $a$ [l](u)\n')
  assert.deepEqual(splitLabel('⚠ x').icons, ['⚠️'])
  assert.equal(splitLabel('🚩 🟢 x').rest, '🟢 x')
})

test('number and unnumber children', () => {
  const list = '- p\n  - a\n\n    more\n\n  - b\n    - c\n- q\n'
  const numbered = numberChildren(list, '0.0').text
  assert.equal(numbered, '- p\n  1. a\n\n     more\n\n  2. b\n     - c\n- q\n')
  assert.equal(numberChildren(numbered, '0.0').text, numbered)
  assert.equal(unnumberChildren(numbered, '0.0').text, list)
  const many = Array.from({ length: 11 }, (_, i) => `- n${i}\n  - k\n`).join('')
  const out = numberChildren(many, '0').text
  assert.match(out, /9\. n8\n {3}- k\n10\. n9\n {4}- k\n11\. n10\n {4}- k\n$/)
  assert.equal(unnumberChildren(out, '0').text, many)
  const headings = numberChildren(DOC, id(DOC, 'Root'))
  assert.equal(headings.text, DOC.replace('## Plan', '## 1. Plan').replace('## Ship', '## 2. Ship'))
  assert.equal(unnumberChildren(headings.text, id(headings.text, 'Root')).text, DOC)
  assert.equal(setFlag(headings.text, id(headings.text, '1. Plan'), '🚩').text, headings.text.replace('1. Plan', '1. 🚩 Plan'))
})

test('merge a list item into its sibling keeps every body block', () => {
  const out = mergeWithPrevious(DOC, id(DOC, 'beta'))
  assert.equal(out.text, DOC
    .replace('alpha with `code`\n- beta\n\n', 'alpha with `code` — beta\n\n'))
  assert.equal(parse(out.text).nodes.get(out.id!)!.checked, false)
})

test('merge titles, markers and checkboxes', () => {
  assert.equal(merge('- a\n- b\n', '0.1', '0.0').text, '- a — b\n')
  assert.equal(merge('- a\n- b\n', '0.0', '0.1').text, '- b — a\n')
  assert.equal(merge('- a\n- [x] b\n', '0.1', '0.0').text, '- [x] a — b\n')
  assert.equal(merge('- 🚩 ✅ a\n- 🔵 2️⃣ ⭐ b\n', '0.1', '0.0').text, '- 🚩 2️⃣ ✅ ⭐ a — b\n')
  assert.equal(merge('- a\n-\n', '0.1', '0.0').text, '- a\n')
  assert.equal(merge('-\n- b\n', '0.1', '0.0').text, '- b\n')
  assert.equal(merge('## A ##\n\n## B\n', '0.1', '0.0').text, '## A — B ##\n')
})

test('merge headings: own body before sub-headings, sub-headings at the end', () => {
  const source = '# R\n\n## A\n\na text\n\n### A1\n\n## B\n\nb text\n\n- item\n\n### B1\n\nb1 text\n'
  const out = merge(source, id(source, 'B'), id(source, 'A'))
  assert.equal(out.text, '# R\n\n## A — B\n\na text\n\nb text\n\n- item\n\n### A1\n\n### B1\n\nb1 text\n')
  const up = mergeIntoParent(DOC, id(DOC, 'Later'))
  assert.equal(up.text, DOC.replace('## Ship', '## Ship — Later').replace('### Later\n\n', ''))
  assert.ok(up.text.startsWith('---\ntitle: Demo\n---\n'))
})

test('merge across item and heading', () => {
  const out = mergeIntoParent(DOC, id(DOC, 'beta'))
  for (const part of ['## Plan — beta', '\nBeta paragraph.\n', '```js\nrun()\n```', '<!-- beta comment -->', '> beta quote', '\n- kid']) {
    assert.ok(out.text.includes(part), part)
  }
  assert.equal(merge('- a\n- b\n  - c\n', '0.1.0', '0.0').text, '- a — c\n- b\n')
  const heading = '- a\n\n## H\n\nbody\n\n- x\n'
  assert.throws(() => merge(heading, '0.1', '0.1'), EditRefused)
  assert.throws(() => merge(DOC, id(DOC, 'Ship'), id(DOC, 'beta')), EditRefused)
  assert.throws(() => merge(DOC, id(DOC, 'Plan'), id(DOC, 'beta')), EditRefused)
})

test('every merge of every pair keeps all the text, or refuses', () => {
  const docs = [DOC, '- a\n  - b\n\n    ```\n    x\n    ```\n- c\n\n  p\n1. d\n2. e\n', '## a\n\ntext\n\n#### b\n\nmore\n# c\n- d\n| h |\n|---|\n| 1 |\n\n$$\nx\n$$\n']
  const words = (t: string) => (t.match(/[\p{L}\p{N}]+/gu) ?? []).sort()
  let merged = 0
  for (const source of docs) {
    const ids = [...parse(source).nodes.keys()]
    for (const a of ids) {
      for (const b of ids) {
        try {
          const out = merge(source, a, b).text
          // Ordered-list markers are digits too; the merged item's marker goes away.
          const strip = (t: string) => words(t.replace(/^[ \t]*\d+\.[ \t]/gm, ''))
          assert.deepEqual(strip(out), strip(source), `merge ${a} into ${b}:\n${out}`)
          merged++
        } catch (error) {
          if (!(error instanceof EditRefused)) throw error
        }
      }
    }
  }
  assert.ok(merged > 40, `${merged} merges`)
})

test('move before, after and child still preserve content', () => {
  assert.equal(move('- a\n- b\n- c\n', '0.2', '0.0', 'before').text, '- c\n- a\n- b\n')
  assert.equal(move('- a\n- b\n- c\n', '0.0', '0.1', 'after').text, '- b\n- a\n- c\n')
  assert.equal(move('- a\n- b\n', '0.1', '0.0', 'child').text, '- a\n  - b\n')
})

const press = (key: string, mods = '', code = '') => ({
  key, code, ctrlKey: mods.includes('c'), metaKey: mods.includes('m'), altKey: mods.includes('a'), shiftKey: mods.includes('s')
})

test('shortcuts', () => {
  const cases: [ReturnType<typeof press>, string | undefined][] = [
    [press('Enter', 'c'), 'child'], [press('Enter', 'm'), 'child'], [press('Insert'), 'child'], [press('Tab'), 'child'],
    [press('Enter'), 'sibling'], [press('Enter', 's'), 'sibling-above'],
    [press('Enter', 'cs'), 'parent'], [press('Insert', 'cs'), 'parent'], [press('F2'), 'rename'],
    [press('Delete'), 'delete'], [press('Backspace'), 'delete'],
    [press('ArrowUp', 'a'), 'up'], [press('ArrowDown', 'a'), 'down'], [press('ArrowRight', 'a'), 'indent'],
    [press('/', 'c', 'Slash'), 'fold'], [press(')', 'as', 'Digit0'), 'level-1'], [press('⁄', 'as', 'Digit1'), 'level-1'],
    [press('€', 'as', 'Digit5'), 'level-5'], [press('0', 'm', 'Digit0'), 'fit'], [press('=', 'c'), 'zoom-in'],
    [press('-', 'c'), 'zoom-out'], [press('!', 'cs', 'Digit1'), 'priority-1'], [press('%', 'ms', 'Digit5'), 'priority-5'],
    [press(' '), 'edit'], [press('a'), 'type'], [press('A', 's'), 'type'], [press('đ'), 'type'], [press('x'), 'type'],
    [press('f'), 'type'], [press('?', 's'), 'type'], [press('m'), 'type'], [press('+', 's'), 'type'],
    [press('t', 'c', 'KeyT'), 'note'], [press('t', 'm', 'KeyT'), 'note'], [press('f', 'm', 'KeyF'), 'search'],
    [press('F10', 's'), 'menu'], [press('F10'), undefined], [press('ContextMenu'), 'menu'], [press('.', 'c'), 'menu'],
    [press('M', 'cs', 'KeyM'), 'menu'], [press('K', 'ms', 'KeyK'), 'callout'], [press('c', 'ca', 'KeyC'), 'callout'],
    [press('X', 'cs', 'KeyX'), 'check'], [press('F1'), 'help'], [press('?', 'cs', 'Slash'), 'help'],
    [press('Shift', 's'), undefined], [press('a', 'a'), undefined],
    [press('z', 'm'), 'undo'], [press('Z', 'ms'), 'redo'], [press('y', 'c'), 'redo'], [press('s', 'c'), undefined]
  ]
  for (const [event, action] of cases) assert.equal(keyAction(event), action, JSON.stringify(event))
  assert.equal(keyAction(press('ArrowRight', 'a'), true), 'outdent')
  assert.equal(keyAction(press('ArrowLeft', 'a'), true), 'indent')
})

test('arrows follow the side in two-sided layout; fold levels; drop modes', () => {
  const node = (key: string, children: any[] = []): any =>
    ({ id: key, key, children, w: 10, h: 10, folded: false, html: '', type: 'item', color: '', checked: null })
  const root = node('0', [node('0.0', [node('0.0.0')]), node('0.1', [node('0.1.0')])])
  const placed = layout(root, 'two-sided')
  const go = (from: string, key: string) => navigate(placed, from, key)?.node.id
  assert.equal(go('0', 'ArrowRight'), '0.0')
  assert.equal(go('0', 'ArrowLeft'), '0.1')
  assert.equal(go('0.0', 'ArrowRight'), '0.0.0')
  assert.equal(go('0.0', 'ArrowLeft'), '0')
  assert.equal(go('0.1', 'ArrowLeft'), '0.1.0')
  assert.equal(go('0.1', 'ArrowRight'), '0')
  assert.deepEqual([...foldToLevel(root, 1)], [['0', false], ['0.0', true], ['0.0.0', false], ['0.1', true], ['0.1.0', false]])
  assert.equal(foldToLevel(root, 2).get('0.0'), false)
  assert.equal(dropMode(0.1, false, false), 'before')
  assert.equal(dropMode(0.5, false, false), 'child')
  assert.equal(dropMode(0.9, false, false), 'after')
  assert.equal(dropMode(0.9, false, true), 'child')
  assert.equal(dropMode(0.9, true, true), 'merge')
})

test('branch colour round-trips and survives edits', () => {
  const red = '#e6194b'
  const tag = ' <!-- color:#e6194b -->'
  for (const [source, expected, at] of [
    ['- a\n  - b\n', `- a${tag}\n  - b\n`, '0.0'],
    ['- [ ] a\n', `- [ ] a${tag}\n`, '0.0'],
    ['## T ##\n', `## T${tag} ##\n`, '0.0'],
    ['Title\n=====\n\n- a\n', `Title${tag}\n=====\n\n- a\n`, '0.0'],
    ['- soft\n  wrap\n', `- soft\n  wrap${tag}\n`, '0.0'],
    ['- a\r\n- b\r\n', `- a\r\n- b${tag}\r\n`, '0.1']
  ] as const) {
    const out = setColor(source, at, red).text
    assert.equal(out, expected)
    assert.equal(parse(out).nodes.get(at)!.color, red)
    assert.ok(!parse(out).nodes.get(at)!.text.includes('<!--'))
    assert.equal(setColor(out, at, red).text, expected)
    assert.equal(setColor(out, at, null).text, source)
  }
  const one = `## A${tag}\n\n- x${tag}\n- y\n`
  assert.equal(rename(one, '0.0', 'B').text, one.replace('## A', '## B'))
  assert.equal(rename(one, '0.0.0', 'z').text, one.replace('- x', '- z'))
  assert.equal(setFlag(one, '0.0.0', '🚩').text, one.replace('- x', '- 🚩 x'))
  assert.equal(move(one, '0.0.1', '0.0.0', 'before').text, `## A${tag}\n\n- y\n- x${tag}\n`)
  assert.equal(merge(one, '0.0.0', '0.0.1').text, `## A${tag}\n\n- y — x${tag}\n`)
  assert.equal(numberChildren(one, '0.0').text, `## A${tag}\n\n1. x${tag}\n2. y\n`)
  assert.equal(wrapParent(`- x${tag}\n`, '0.0', 'P').text, `- P\n  - x${tag}\n`)
  assert.throws(() => setColor('-\n', '0.0', red), EditRefused)
  assert.throws(() => setColor('- a\n', '0.0', '#000000'), EditRefused)
})

test('theme is written to frontmatter without touching anything else', () => {
  const plain = '# T\n\n- a\n'
  const added = setTheme(plain, 'ocean').text
  assert.equal(added, `---\nbranchmd:\n  theme: ocean\n---\n\n${plain}`)
  assert.equal(readOptions(parse(added).frontmatter).theme, 'ocean')
  assert.equal(setTheme(added, null).text, plain)
  assert.equal(setTheme(added, 'neon').text, added.replace('ocean', 'neon'))
  const full = '---\ntitle: D # keep\nmarkmap:\n    maxWidth: 200\ntags: [a]\n---\n\nbody\n'
  const themed = setTheme(full, 'sunset').text
  assert.equal(themed, full.replace('markmap:\n', 'markmap:\n    theme: sunset\n'))
  assert.equal(setTheme(themed, null).text, full)
  assert.equal(setTheme('---\ntitle: D\n---\n', 'pastel').text, '---\ntitle: D\nbranchmd:\n  theme: pastel\n---\n')
  const crlf = '\uFEFF# T\r\n'
  assert.ok(setTheme(crlf, 'minimal').text.startsWith('\uFEFF---\r\nbranchmd:\r\n  theme: minimal\r\n'))
  assert.throws(() => setTheme('---\nmarkmap: {maxWidth: 1}\n---\n', 'ocean'), EditRefused)
  assert.equal(readOptions('---\nmarkmap:\n  theme: nope\n---\n').theme, '')
})

test('notes are plain paragraphs under the node and round-trip', () => {
  const list = '- a\n- b\n'
  const noted = setNote(list, '0.0', 'First line\nsecond\n\nAnother').text
  assert.equal(noted, '- a\n\n  First line\n  second\n\n  Another\n\n- b\n')
  assert.equal(noteText(parse(noted), parse(noted).nodes.get('0.0')!), 'First line\nsecond\n\nAnother')
  assert.equal(setNote(noted, '0.0', '').text.replace(/\n\n/g, '\n'), list)
  assert.equal(setNote(setNote(list, '0.0', 'x').text, '0.0', '').text, list)
  assert.equal(setNote('## H\n\n- a\n', '0.0', 'why').text, '## H\n\nwhy\n\n- a\n')
  const at = id(DOC, 'beta')
  const changed = setNote(DOC, at, 'New words.').text
  assert.equal(changed, DOC.replace('Beta paragraph.', 'New words.'))
  const plan = id(DOC, 'Plan')
  assert.equal(setNote(DOC, plan, 'Changed intro.').text, DOC.replace('Intro **text** with [a link](https://example.com) and $x^2$.', 'Changed intro.'))
  for (const evil of ['- x', '# x', '```', '> x', '<!-- x', '1. x']) {
    const out = setNote(list, '0.0', evil).text
    assert.equal(parse(out).nodes.size, parse(list).nodes.size, evil)
    assert.equal(parse(out).nodes.get('0.0')!.notes.length, 1, evil)
  }
})

test('callouts are read, edited, removed and travel with their node', () => {
  const source = '## A\n\n- x\n\n  > [!warning] Careful\n  > one\n  >\n  > two\n\n  > plain quote\n\n- y\n\n## B\n'
  const x = parse(source).nodes.get('0.0.0')!
  assert.deepEqual(x.callouts.map((c) => [c.type, c.header, c.text]), [['WARNING', ' Careful', 'one\n\ntwo']])
  assert.equal(setCallout(source, '0.0.0', 0, 'TIP', 'new').text, source.replace('[!warning] Careful\n  > one\n  >\n  > two', '[!TIP] Careful\n  > new'))
  const removed = setCallout(source, '0.0.0', 0, null).text
  assert.ok(!removed.includes('[!') && removed.includes('> plain quote'))
  const added = setCallout('- a\n- b\n', '0.0', null, 'NOTE', 'hi').text
  assert.equal(added, '- a\n\n  > [!NOTE]\n  > hi\n\n- b\n')
  assert.equal(setCallout(added, '0.0', 0, null).text, '- a\n- b\n')
  assert.equal(setCallout('## H\n', '0.0', null, 'CAUTION', 'c').text, '## H\n\n> [!CAUTION]\n> c\n')
  for (const out of [
    move(source, '0.0.0', '0.1', 'child').text,
    merge(source, '0.0.0', '0.0.1').text
  ]) {
    const owner = [...parse(out).nodes.values()].find((n) => n.callouts.length)!
    assert.equal(owner.callouts[0]!.text, 'one\n\ntwo', out)
  }
  const moved = move(source, '0.0.0', '0.1', 'child').text
  assert.equal(parse(moved).nodes.get('0.1.0')!.callouts.length, 1, moved)
  assert.throws(() => setCallout(source, '0.0.0', 3, 'TIP', 'z'), EditRefused)
})

test('notes keep autolinks and inline HTML, and an unchanged save writes nothing', () => {
  for (const line of ['<https://example.com>', '<kbd>K</kbd> saves', 'first\n2. foo']) {
    const source = `- a\n\n  ${line.replace('\n', '\n  ')}\n\n- b\n`
    const node = parse(source).nodes.get('0.0')!
    assert.equal(setNote(source, '0.0', noteText(parse(source), node)).text, source, line)
    assert.equal(setNote('- a\n- b\n', '0.0', line).text, source, line)
  }
  assert.equal(setNote('## H\n', '0.0', '<div>x').text, '## H\n\n\\<div>x\n')
})

test('theme editing checks nested frontmatter values', () => {
  const nested = '---\nmarkmap:\n  colors:\n    - a\n  maxWidth: 1\nother:\n  deep: {k: [1, 2]}\n---\n\nx\n'
  assert.equal(setTheme(nested, 'ocean').text, nested.replace('markmap:\n', 'markmap:\n  theme: ocean\n'))
})

test('search finds titles, notes and callouts in document order', () => {
  const source = '# Đường\n\n## alpha\n\nA hidden NOTE.\n\n- beta\n\n  > [!TIP] Head\n  > inside tip\n\n## note here\n'
  const doc = parse(source)
  const names = (q: string) => searchNodes(doc, q).map((i) => doc.nodes.get(i)!.text)
  assert.deepEqual(names('note'), ['alpha', 'note here'])
  assert.deepEqual(names('INSIDE'), ['beta'])
  assert.deepEqual(names('head'), ['beta'])
  assert.deepEqual(names('đường'.normalize('NFD')), ['Đường'])
  assert.deepEqual(names('  '), [])
  assert.deepEqual(names('zzz'), [])
})

test('branchmd: and markmap: frontmatter options both work, branchmd: winning', () => {
  for (const key of ['branchmd', 'markmap']) {
    const options = readOptions(`---\n${key}:\n  maxWidth: 200\n  layout: right\n  theme: ocean\n---\n`)
    assert.deepEqual([options.maxWidth, options.layout, options.theme], [200, 'right', 'ocean'], key)
  }
  const both = '---\nmarkmap:\n  maxWidth: 100\n  colorFreezeLevel: 3\n  theme: ocean\nbranchmd:\n  maxWidth: 200\n  theme: neon\n---\n\nx\n'
  const options = readOptions(parse(both).frontmatter)
  assert.deepEqual([options.maxWidth, options.colorFreezeLevel, options.theme], [200, 3, 'neon'])
  assert.equal(setTheme(both, 'pastel').text, both.replace('neon', 'pastel'))
  assert.equal(setTheme(both, null).text, both.replace('  theme: ocean\n', '').replace('  theme: neon\n', ''))
  const old = '---\nmarkmap:\n  maxWidth: 100\n---\n\nx\n'
  assert.equal(setTheme(old, 'sunset').text, old.replace('markmap:\n', 'markmap:\n  theme: sunset\n'))
})
