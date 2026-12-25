import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  EditRefused, diagram as d, dropTarget, merge, move, parse, rename, setColor, setTextColor, setTextSize, textStyles,
  toggleStyle, toggleTextStyle, type DropBox
} from '../editor/core.js'

const id = (source: string, label: string): string => {
  const found = [...parse(source).nodes.values()].find((n) => n.text === label)
  assert.ok(found, `node ${label}`)
  return found.id
}

test('bold, italic and strikethrough toggle in any order and come off cleanly', () => {
  let text = 'a plan'
  for (const style of ['bold', 'italic', 'strike'] as const) text = toggleStyle(text, style)
  assert.equal(text, '~~***a plan***~~')
  assert.deepEqual({ ...textStyles(text), inner: 0 }, { bold: true, italic: true, strike: true, inner: 0 })
  for (const style of ['bold', 'strike', 'italic'] as const) text = toggleStyle(text, style)
  assert.equal(text, 'a plan')
  assert.equal(textStyles('**a** and **b**').bold, false)
  assert.equal(textStyles('*a* and *b*').italic, false)
  assert.equal(toggleStyle('a **b** c', 'bold'), '**a b c**')
  assert.equal(toggleStyle('__a__', 'bold'), 'a')
})

test('styling a title leaves its checkbox, markers, hashes and comments where they are', () => {
  const tail = ' <!-- color:#e6194b --> <!-- id:n1 -->'
  for (const [source, expected, label] of [
    [`- [x] 🚩 ⭐ Ship it${tail}\n`, `- [x] 🚩 ⭐ **Ship it**${tail}\n`, '🚩 ⭐ Ship it'],
    ['## 2. 🚩 Plan ##\n', '## 2. 🚩 **Plan** ##\n', '2. 🚩 Plan'],
    ['- a <!-- mine -->\n', '- **a** <!-- mine -->\n', 'a <!-- mine -->'],
    ['Plan\n====\n', '**Plan**\n====\n', 'Plan']
  ] as const) {
    const styled = toggleTextStyle(source, id(source, label), 'bold')
    assert.equal(styled.text, expected)
    assert.equal(toggleTextStyle(styled.text, styled.id!, 'bold').text, source)
  }
  assert.throws(() => toggleTextStyle('- 🚩\n', '0.0', 'bold'), EditRefused)
  assert.throws(() => toggleTextStyle('- first line\n  second line\n', '0.0', 'bold'), EditRefused)
})

test('text colour and size share the comment with the branch colour and ids', () => {
  const source = '- a <!-- id:n1 -->\n- b\n'
  let text = setColor(source, '0.0', '#1e90ff').text
  text = setTextColor(text, '0.0', '#e6194b').text
  text = setTextSize(text, '0.0', 'lg').text
  assert.equal(text, '- a <!-- color:#1e90ff fg:#e6194b size:lg --> <!-- id:n1 -->\n- b\n')
  const node = parse(text).nodes.get('0.0')!
  assert.deepEqual([node.text, node.color, node.fg, node.size, node.uid], ['a', '#1e90ff', '#e6194b', 'lg', 'n1'])
  assert.match(rename(text, '0.0', 'z').text, /^- z <!-- color:#1e90ff fg:#e6194b size:lg --> <!-- id:n1 -->/)
  assert.match(move(text, '0.0', '0.1', 'after').text, /- b\n- a <!-- color:#1e90ff fg:#e6194b size:lg -->/)
  assert.match(move(text, '0.0', '0.1', 'child').text, /  - a <!-- color:#1e90ff fg:#e6194b size:lg -->/)
  assert.match(merge(text, '0.0', '0.1').text, /- b — a <!-- color:#1e90ff fg:#e6194b size:lg -->/)
  const reset = setTextColor(setTextSize(text, '0.0', null).text, '0.0', null).text
  assert.equal(reset, '- a <!-- color:#1e90ff --> <!-- id:n1 -->\n- b\n')
  assert.throws(() => setTextColor(source, '0.0', 'red'), EditRefused)
})

test('size:md reads as the normal size, and long runs of spaces do not stall styling', () => {
  const node = parse('- a <!-- color:#e6194b size:md -->\n').nodes.get('0.0')!
  assert.deepEqual([node.text, node.color, node.size], ['a', '#e6194b', null])
  const spaced = `- a${' '.repeat(40)}b\n`
  assert.equal(toggleTextStyle(spaced, '0.0', 'bold').text, `- **a${' '.repeat(40)}b**\n`)
})

test('standalone nodes take the same styles', () => {
  const made = d.addFloating('# Root\n', 10, 20)
  const bold = d.edit(made.text, made.id!, (p, i) => toggleTextStyle(p, i, 'bold'))
  const sized = d.edit(bold.text, bold.id!, (p, i) => setTextSize(p, i, 'xl'))
  assert.match(sized.text, /- \*\*New node\*\* <!-- size:xl --> <!-- floating:10,20 -->/)
})

const box = (id: string, y: number, extra: Partial<DropBox> = {}): DropBox =>
  ({ id, parent: 'p', side: 1, x: 100, y, w: 80, h: 24, sibling: true, ...extra })

test('a drop lands on a node, or between the siblings around the pointer', () => {
  const boxes = [box('a', 0), box('b', 40), box('far', 200, { parent: 'q', x: 400 })]
  const at = (x: number, y: number, alt = false) => dropTarget(boxes, x, y, alt)
  assert.deepEqual(at(140, 3), { id: 'a', position: 'before' })
  assert.deepEqual(at(140, 12), { id: 'a', position: 'child' })
  assert.deepEqual(at(140, 21), { id: 'a', position: 'after' })
  assert.deepEqual(at(140, 28), { id: 'a', position: 'after' })
  assert.deepEqual(at(140, 37), { id: 'b', position: 'before' })
  assert.deepEqual(at(140, -10), { id: 'a', position: 'before' })
  assert.deepEqual(at(140, 76), { id: 'b', position: 'after' })
  assert.equal(at(140, 120), null)
  assert.equal(at(260, 32), null)
  assert.equal(at(140, 32, true), null)
  assert.deepEqual(dropTarget([box('c', 0, { sibling: false })], 140, 2, false), { id: 'c', position: 'child' })
})
