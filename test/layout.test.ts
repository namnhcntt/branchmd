import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layout, linkPath, splitBranches, type ViewNode } from '../editor/core.js'
import { readOptions } from '../editor/core.js'
import { mergeText, textChange } from '../editor/core.js'

const node = (id: string, children: ViewNode[] = []): ViewNode => ({
  id, key: id, html: id, type: 'item', color: '#000', checked: null, folded: false, children, w: 80, h: 24
})
const tree = () => node('0', [node('0.0', [node('0.0.0'), node('0.0.1')]), node('0.1'), node('0.2', [node('0.2.0')])])

test('two-sided mirrors the left subtrees; right keeps everything on one side', () => {
  const two = layout(tree(), 'two-sided')
  const root = two[0]!
  assert.ok(two.some((p) => p.side === -1) && two.some((p) => p.side === 1))
  for (const p of two.slice(1)) {
    if (p.side === -1) assert.ok(p.x + p.node.w < p.parent!.x, p.node.id)
    else assert.ok(p.x > p.parent!.x + p.parent!.node.w, p.node.id)
    assert.match(linkPath(p), /^M.+C/)
  }
  assert.equal(root.x, -40)
  assert.ok(layout(tree(), 'right').slice(1).every((p) => p.side === 1))
})

test('nodes never overlap and folded children are hidden', () => {
  const placed = layout(tree(), 'two-sided')
  for (const a of placed) for (const b of placed) {
    if (a !== b) {
      assert.ok(a.x + a.node.w <= b.x || b.x + b.node.w <= a.x || a.y + a.node.h <= b.y || b.y + b.node.h <= a.y)
    }
  }
  const folded = tree()
  folded.children[0]!.folded = true
  assert.equal(layout(folded, 'right').length, placed.length - 2)
})

test('branches split by leaf count', () => {
  assert.equal(splitBranches(tree().children), 1)
  assert.equal(splitBranches([node('a'), node('b'), node('c'), node('d')]), 2)
})

test('frontmatter options', () => {
  const options = readOptions('---\nmarkmap:\n  colorFreezeLevel: 3\n  initialExpandLevel: 2\n  maxWidth: 0\n  layout: right\n---\n')
  assert.deepEqual([options.colorFreezeLevel, options.initialExpandLevel, options.maxWidth, options.layout], [3, 2, 2000, 'right'])
  assert.equal(readOptions('---\n: : [\n---\n').layout, 'two-sided')
})

test('three-way merge keeps both sides, outside wins a true conflict', () => {
  const base = 'a\nb\nc\nd\n'
  assert.equal(mergeText(base, 'A\nb\nc\nd\n', 'a\nb\nc\nD\n'), 'A\nb\nc\nD\n')
  assert.equal(mergeText(base, 'X\nb\nc\nd\n', 'Y\nb\nc\nd\n'), 'X\nb\nc\nd\n')
  assert.deepEqual(textChange('abc', 'abXc'), { from: 2, to: 2, insert: 'X' })
})
