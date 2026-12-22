import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse, viewRoot, nodeAtLine, type MapNode } from '../editor/core.js'
import {
  EditRefused, addChild, addSibling, indentNode, move, moveStep, outdentNode, remove, rename, toggleCheck
} from '../editor/core.js'

const SAMPLE = `---
title: Demo
markmap:
  colorFreezeLevel: 2
---

# Root

Intro paragraph with **bold**.

## Alpha ##

<!-- keep me -->

- [ ] one
- [x] two
  - nested \`code\`
- three

\`\`\`js
# not a heading
- not a list
\`\`\`

> - quoted, not a node

## Beta

1. first
2. second

### Deep

Text under deep.
`

const id = (source: string, label: string): string => {
  const found = [...parse(source).nodes.values()].find((n) => n.text === label)
  assert.ok(found, `node ${label}`)
  return found.id
}
const tree = (node: MapNode): unknown =>
  node.children.length ? [node.text.slice(0, 20), node.children.map(tree)] : node.text.slice(0, 20)
const without = (text: string, ...parts: string[]) => parts.reduce((t, p) => t.replace(p, ''), text)

test('parses headings, items, blocks; skips frontmatter, quotes and fence contents', () => {
  const doc = parse(SAMPLE)
  assert.equal(viewRoot(doc).text, 'Root')
  assert.deepEqual(tree(viewRoot(doc)), ['Root', [
    ['Alpha', ['one', ['two', ['nested `code`']], 'three', '```js\n# not a headin']],
    ['Beta', ['first', 'second', 'Deep']]
  ]])
  assert.equal(nodeAtLine(doc, doc.lines.indexOf('- [x] two\n')).text, 'two')
})

test('rename changes only the label', () => {
  assert.equal(rename(SAMPLE, id(SAMPLE, 'Alpha'), 'Gamma').text, SAMPLE.replace('## Alpha ##', '## Gamma ##'))
  assert.equal(rename(SAMPLE, id(SAMPLE, 'two'), 'TWO').text, SAMPLE.replace('[x] two', '[x] TWO'))
  assert.equal(rename(SAMPLE, id(SAMPLE, 'second'), '**2nd**').text, SAMPLE.replace('2. second', '2. **2nd**'))
})

test('rename cannot inject structure', () => {
  for (const evil of ['# x', '- x', '1. x', '> x', '```', '---', '[ ] x', 'a\n## b']) {
    for (const label of ['Alpha', 'three']) {
      const out = rename(SAMPLE, id(SAMPLE, label), evil).text
      assert.equal(parse(out).nodes.size, parse(SAMPLE).nodes.size, `${label}: ${evil}`)
    }
  }
})

test('toggle checkbox', () => {
  assert.equal(toggleCheck(SAMPLE, id(SAMPLE, 'one')).text, SAMPLE.replace('[ ] one', '[x] one'))
  assert.equal(toggleCheck(SAMPLE, id(SAMPLE, 'two')).text, SAMPLE.replace('[x] two', '[ ] two'))
  assert.throws(() => toggleCheck(SAMPLE, id(SAMPLE, 'three')), EditRefused)
})

test('add child and sibling', () => {
  assert.equal(addChild(SAMPLE, id(SAMPLE, 'one'), 'kid').text, SAMPLE.replace('- [ ] one\n', '- [ ] one\n  - kid\n'))
  assert.equal(addSibling(SAMPLE, id(SAMPLE, 'one'), 'new').text, SAMPLE.replace('- [ ] one\n', '- [ ] one\n- [ ] new\n'))
  assert.equal(addSibling(SAMPLE, id(SAMPLE, 'first'), 'mid').text, SAMPLE.replace('1. first\n', '1. first\n2. mid\n'))
  assert.equal(addChild(SAMPLE, id(SAMPLE, 'Deep'), 'leaf').text, `${SAMPLE}\n- leaf\n`)
  assert.equal(addSibling(SAMPLE, id(SAMPLE, 'Alpha'), 'New H').text, SAMPLE.replace('## Beta', '## New H\n\n## Beta'))
  const root = addChild(SAMPLE, id(SAMPLE, 'Root'), 'Zed')
  assert.equal(root.text, `${SAMPLE}\n## Zed\n`)
  assert.equal(parse(root.text).nodes.get(root.id!)!.text, 'Zed')
})

test('remove deletes the subtree and nothing else', () => {
  assert.equal(remove(SAMPLE, id(SAMPLE, 'two')).text, without(SAMPLE, '- [x] two\n  - nested `code`\n'))
  const beta = remove(SAMPLE, id(SAMPLE, 'Beta')).text
  assert.equal(beta, SAMPLE.slice(0, SAMPLE.indexOf('\n## Beta')))
})

test('move reorders and re-parents, preserving content', () => {
  assert.equal(
    move(SAMPLE, id(SAMPLE, 'three'), id(SAMPLE, 'one'), 'before').text,
    SAMPLE.replace('- three\n', '').replace('- [ ] one\n', '- three\n- [ ] one\n')
  )
  const nested = move(SAMPLE, id(SAMPLE, 'two'), id(SAMPLE, 'first'), 'child').text
  assert.match(nested, /1\. first\n {3}- \[x\] two\n {5}- nested `code`\n2\. second/)
  const up = moveStep(SAMPLE, id(SAMPLE, 'Beta'), -1).text
  assert.ok(up.indexOf('## Beta') < up.indexOf('## Alpha'))
  for (const part of ['Text under deep.', '<!-- keep me -->', '> - quoted', '# not a heading', 'Intro paragraph']) {
    assert.ok(up.includes(part) && nested.includes(part), part)
  }
  const down = move(SAMPLE, id(SAMPLE, 'Beta'), id(SAMPLE, 'Alpha'), 'child').text
  assert.match(down, /### Beta\n/)
  assert.match(down, /#### Deep\n/)
})

test('indent and outdent', () => {
  const indented = indentNode(SAMPLE, id(SAMPLE, 'three'))
  assert.equal(indented.text, SAMPLE.replace('- three', '  - three'))
  assert.equal(outdentNode(indented.text, indented.id!).text, SAMPLE)
  assert.throws(() => outdentNode(SAMPLE, id(SAMPLE, 'one')), EditRefused)
})

test('refuses moves Markdown cannot express', () => {
  assert.throws(() => move(SAMPLE, id(SAMPLE, 'Beta'), id(SAMPLE, 'one'), 'child'), EditRefused)
  assert.throws(() => move(SAMPLE, id(SAMPLE, 'two'), id(SAMPLE, 'nested `code`'), 'child'), EditRefused)
  assert.throws(() => move(SAMPLE, id(SAMPLE, 'one'), id(SAMPLE, 'Alpha'), 'before'), EditRefused)
})

test('keeps CRLF, BOM and a missing final newline', () => {
  const crlf = SAMPLE.replaceAll('\n', '\r\n')
  assert.equal(rename(crlf, id(crlf, 'three'), '3').text, crlf.replace('- three', '- 3'))
  assert.equal(addSibling(crlf, id(crlf, 'one'), 'n').text, crlf.replace('- [ ] one\r\n', '- [ ] one\r\n- [ ] n\r\n'))
  assert.equal(addSibling('- a\n- b', '0.1', 'c').text, '- a\n- b\n- c')
  assert.equal(moveStep('- a\n- b', '0.1', -1).text, '- b\n- a')
  assert.equal(rename('\uFEFF# T\n\n- a\n', '0.0', 'U').text, '\uFEFF# U\n\n- a\n')
})

test('setext headings, tabs, loose lists, multi-paragraph items', () => {
  const setext = 'Title\n=====\n\nSub\n---\n\n- a\n'
  assert.equal(rename(setext, id(setext, 'Sub'), 'S2').text, setext.replace('Sub', 'S2'))
  const tabs = '- a\n\t- b\n\t- c\n- d\n'
  assert.equal(move(tabs, id(tabs, 'c'), id(tabs, 'b'), 'before').text, '- a\n\t- c\n\t- b\n- d\n')
  const loose = '- a\n\n  second para\n\n- b\n\n- c\n'
  assert.equal(moveStep(loose, id(loose, 'b'), -1).text.replace(/\n+/g, '\n'), '- b\n- a\n  second para\n- c\n')
})

test('every operation on every node either preserves the rest or refuses', () => {
  const docs = [SAMPLE, '- a\n  - b\n\n    ```\n    x\n    ```\n- c\n', '## a\n\n#### b\n\ntext\n# c\n- d\n| h |\n|---|\n| 1 |\n\n$$\nx\n$$\n']
  const words = (t: string) => t.split(/\n/).map((l) => l.replace(/^[\s#]*/, '').trim()).filter(Boolean).sort()
  for (const source of docs) {
    const ids = [...parse(source).nodes.keys()]
    for (const a of ids) {
      for (const b of ids) {
        for (const position of ['child', 'before', 'after'] as const) {
          try {
            const out = move(source, a, b, position).text
            assert.deepEqual(words(out), words(source), `move ${a} ${position} ${b}`)
          } catch (error) {
            if (!(error instanceof EditRefused)) throw error
          }
        }
      }
    }
  }
})

test('headings and lists inside HTML comments are not nodes and stay intact', () => {
  const comment = '<!--\n## Hidden\n- old\n-->'
  const source = `## A\n\n${comment}\n\n## B\n`
  assert.deepEqual(tree(parse(source).root), ['', ['A', 'B']])
  for (const out of [moveStep(source, '0.0', 1), moveStep(source, '0.1', -1), remove(source, '0.1')]) {
    assert.ok(out.text.includes(comment), out.text)
  }
  try {
    const removed = remove(source, '0.0').text
    assert.equal((removed.match(/<!--/g) ?? []).length, (removed.match(/-->/g) ?? []).length)
  } catch (error) {
    assert.ok(error instanceof EditRefused)
  }
})

test('rename refuses to overwrite a quote, comment or # after the marker', () => {
  for (const source of ['- > quote\n', '- <!-- c -->\n', '- # Title\n']) {
    assert.throws(() => rename(source, '0.0', 'x'), EditRefused, source)
  }
})

test('numbered headings are not escaped, numbered items are', () => {
  assert.equal(rename('## Intro\n\n## B\n', '0.0', '1. Intro').text, '## 1. Intro\n\n## B\n')
  assert.equal(rename('- a\n- b\n', '0.0', '1. x').text, '- 1\\. x\n- b\n')
})
