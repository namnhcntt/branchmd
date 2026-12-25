import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EditRefused, diagram as d, layoutAll, panelSpace, shapes, PANEL_PAD, type ViewNode, move, parse, rename, remove, setColor, setFlag, setNote, merge, addChild, indentNode
} from '../editor/core.js'

const PLAIN = '---\ntitle: T\n---\n\n# Root\n\n## Plan\n\n- alpha\n- beta <!-- color:#e6194b -->\n  - kid\n\n## Ship\n\n- gamma\n'

const id = (source: string, label: string): string => {
  const found = [...d.readDiagram(source).nodes.values()].find((n) => n.text === label)
  assert.ok(found, `node ${label}`)
  return found.id
}
const node = (source: string, label: string) => ({ node: id(source, label) })
const data = (source: string) => d.readDiagram(source).data
const uid = (source: string, label: string) => d.readDiagram(source).nodes.get(id(source, label))!.uid

test('ids are written only on nodes something points at, and invisibly', () => {
  const out = d.addLink(PLAIN, node(PLAIN, 'alpha'), node(PLAIN, 'gamma'), 'feeds').text
  assert.match(out, /^- alpha <!-- id:n1 -->$/m)
  assert.match(out, /^- gamma <!-- id:n2 -->$/m)
  assert.equal(out.match(/id:n/g)!.length, 2)
  assert.equal(parse(out).nodes.get(id(out, 'alpha'))!.text, 'alpha')
  assert.ok(out.startsWith(PLAIN.slice(0, PLAIN.indexOf('- alpha'))))
})

test('removing what was added restores the file byte for byte', () => {
  for (const source of [PLAIN, PLAIN.replaceAll('\n', '\r\n'), '# A\n\n- one\n- two\n']) {
    const [a, b] = source.includes('alpha') ? ['alpha', 'beta'] : ['one', 'two']
    const linked = d.addLink(source, node(source, a!), node(source, b!))
    assert.equal(d.removeLink(linked.text, linked.id!).text, source)
    const grouped = d.addGroup(source, [id(source, a!)])
    assert.equal(d.ungroup(grouped.text, grouped.id!).text, source)
    const floated = d.addFloating(source, 10, -20, 'free')
    assert.equal(d.edit(floated.text, floated.id!, remove).text, source)
  }
})

test('ids survive rename, move, colour, flag, note and indent', () => {
  let out = d.addLink(PLAIN, node(PLAIN, 'beta'), node(PLAIN, 'gamma'), 'x').text
  const want = uid(out, 'beta')
  out = d.edit(out, id(out, 'beta'), (s, i) => rename(s, i, 'bravo')).text
  assert.match(out, /^- bravo <!-- color:#e6194b --> <!-- id:n1 -->$/m)
  out = d.edit(out, id(out, 'bravo'), (s, i) => setFlag(s, i, '🚩')).text
  out = d.edit(out, id(out, '🚩 bravo'), (s, i) => setColor(s, i, '#3cb44b')).text
  out = d.edit(out, id(out, '🚩 bravo'), (s, i) => setNote(s, i, 'why')).text
  out = d.edit(out, id(out, '🚩 bravo'), indentNode).text
  out = d.editPair(out, id(out, '🚩 bravo'), id(out, 'Ship'), (s, a, b) => move(s, a, b, 'child')).text
  assert.equal(uid(out, '🚩 bravo'), want)
  assert.equal(data(out).links.length, 1)
  assert.throws(() => d.edit(out, id(out, '🚩 bravo'), (s, i) => rename(s, i, '')), EditRefused)
})

test('headings, setext headings and checkboxes carry ids', () => {
  const source = 'Title\n=====\n\n## A\n\n- [ ] task\n'
  const out = d.addLink(source, node(source, 'Title'), node(source, 'task')).text
  assert.match(out, /^Title <!-- id:n1 -->\n=====$/m)
  assert.match(out, /^- \[ \] task <!-- id:n2 -->$/m)
  assert.equal(data(d.edit(out, id(out, 'A'), (s, i) => addChild(s, i, 'z')).text).links.length, 1)
})

test('merge keeps the target id and retargets links', () => {
  let out = d.addLink(PLAIN, node(PLAIN, 'alpha'), node(PLAIN, 'gamma')).text
  out = d.addLink(out, node(out, 'beta'), node(out, 'gamma')).text
  out = d.addLink(out, node(out, 'beta'), node(out, 'alpha')).text
  const target = uid(out, 'alpha')
  out = d.merge(out, id(out, 'beta'), id(out, 'alpha')).text
  assert.equal(uid(out, 'alpha — beta'), target)
  assert.deepEqual(data(out).links.map((l) => l.from), [target, target])
  // A node with an id merged into one without keeps it.
  const one = d.addGroup(PLAIN, [id(PLAIN, 'gamma')]).text
  const two = d.edit(one, id(one, 'alpha'), (s, i) => merge(s, id(one, 'gamma'), i)).text
  assert.equal(uid(two, 'alpha — gamma'), 'n1')
  assert.equal(data(two).groups.length, 1)
})

test('many-to-many between nodes and groups, with parallel links and labels', () => {
  const g1 = d.addGroup(PLAIN, [id(PLAIN, 'alpha'), id(PLAIN, 'beta')], false, 'Left')
  const g2 = d.addGroup(g1.text, [id(g1.text, 'Ship')], true, 'Right')
  let out = g2.text
  const ends: [any, any][] = [
    [node(out, 'alpha'), node(out, 'gamma')], [{ group: 'g1' }, node(out, 'gamma')], [node(out, 'kid'), { group: 'g2' }],
    [{ group: 'g1' }, { group: 'g2' }], [{ group: 'g1' }, { group: 'g2' }]
  ]
  for (const [from, to] of ends) out = d.addLink(out, from, to).text
  assert.deepEqual(data(out).links.map((l) => l.id), ['r1', 'r2', 'r3', 'r4', 'r5'])
  out = d.updateLink(out, 'r4', { label: 'a --> b', dir: 'both', dashed: true, color: '#e6194b' }).text
  assert.equal(data(out).links[3]!.label, 'a --> b')
  assert.equal(out.match(/-->\n$/g)!.length, 1)
  out = d.removeLink(out, 'r5').text
  assert.equal(data(out).links.length, 4)
  assert.throws(() => d.addLink(out, { group: 'g1' }, { group: 'g1' }), EditRefused)
  assert.throws(() => d.addLink('```\nx\n```\n', { node: '0.0' }, { node: '0.0' }), EditRefused)
})

test('group rename, recolour, membership and ungroup keep the nodes', () => {
  let out = d.addGroup(PLAIN, [id(PLAIN, 'alpha')]).text
  out = d.updateGroup(out, 'g1', { title: 'Core', color: '#00b8a9' }).text
  out = d.addToGroup(out, 'g1', [id(out, 'gamma')]).text
  assert.equal(data(out).groups[0]!.members.length, 2)
  out = d.removeFromGroup(out, 'g1', [id(out, 'gamma')]).text
  assert.doesNotMatch(out, /gamma <!--/)
  out = d.addLink(out, { group: 'g1' }, node(out, 'gamma')).text
  assert.equal(d.ungroup(out, 'g1').text, PLAIN)
})

test('deleting nodes drops their links, and empty panels with theirs', () => {
  let out = d.addGroup(PLAIN, [id(PLAIN, 'kid')]).text
  out = d.addLink(out, { group: 'g1' }, node(out, 'gamma')).text
  out = d.addLink(out, node(out, 'alpha'), node(out, 'gamma')).text
  out = d.edit(out, id(out, 'beta'), remove).text
  assert.deepEqual([data(out).groups.length, data(out).links.length], [0, 1])
})

test('standalone nodes: add, move, children, rename, delete, round trip', () => {
  const first = d.addFloating(PLAIN, 300.4, -90, 'Idea')
  assert.equal(first.id, 'f:0.0')
  assert.ok(first.text.startsWith(PLAIN))
  assert.match(first.text, /<!-- branchmd:floating -->\n\n- Idea <!-- floating:300,-90 -->\n\n<!-- \/branchmd:floating -->\n$/)
  let out = d.addFloating(first.text, 0, 200, 'Other').text
  out = d.moveFloating(out, id(out, 'Idea'), -50, 75).text
  assert.deepEqual(d.readDiagram(out).nodes.get('f:0.0')!.pos, [-50, 75])
  out = d.edit(out, 'f:0.0', (s, i) => addChild(s, i, 'sub')).text
  out = d.edit(out, 'f:0.0', (s, i) => rename(s, i, 'Big idea')).text
  out = d.addLink(out, node(out, 'sub'), node(out, 'alpha')).text
  assert.equal(uid(out, 'sub'), 'f1')
  const read = d.readDiagram(out)
  assert.equal(read.doc.root.children.length, 1)
  assert.equal(read.float.root.children.length, 2)
  out = d.edit(out, id(out, 'Big idea'), remove).text
  assert.equal(data(out).links.length, 0)
  assert.doesNotMatch(out, /alpha <!--/)
  out = d.edit(out, id(out, 'Other'), remove).text
  assert.equal(out, PLAIN)
  assert.throws(() => d.editPair(first.text, first.id!, id(first.text, 'alpha'), (s, a, b) => move(s, a, b, 'child')), EditRefused)
})

test('the document can still be edited at its end, and markers in code are text', () => {
  const floated = d.addFloating(PLAIN, 1, 2).text
  const out = d.edit(floated, id(floated, 'Ship'), (s, i) => addChild(s, i, 'last')).text
  assert.ok(out.indexOf('- last') < out.indexOf('<!-- branchmd:floating -->'))
  const fenced = '- a\n\n```\n<!-- branchmd:floating -->\n- no\n<!-- /branchmd:floating -->\n```\n'
  assert.equal(d.split(fenced).body, fenced)
  // Anyone else's comment stays part of the label.
  assert.equal(parse('- a <!-- id: see ticket -->\n').nodes.get('0.0')!.text, 'a <!-- id: see ticket -->')
})

test('an unreadable diagram block is preserved and not rewritten', () => {
  const broken = '- a\n- b\n\n<!-- branchmd:diagram\n{oops\n-->\n'
  assert.ok(d.readDiagram(broken).broken)
  assert.throws(() => d.addLink(broken, { node: '0.0' }, { node: '0.1' }), EditRefused)
  assert.equal(d.edit(broken, '0.0', (s, i) => rename(s, i, 'z')).text, broken.replace('- a', '- z'))
})

test('a document that would swallow the blocks refuses them', () => {
  for (const open of ['- a\n- b\n\n```\ncode\n', '- a\n- b\n\n<!-- never closed\n']) {
    assert.throws(() => d.addLink(open, { node: '0.0' }, { node: '0.1' }), EditRefused)
    assert.throws(() => d.addGroup(open, ['0.0']), EditRefused)
    assert.throws(() => d.addFloating(open, 0, 0), EditRefused)
  }
})

test('merging two nodes linked only to each other leaves no id behind', () => {
  const linked = d.addLink('- a\n- b\n', { node: '0.0' }, { node: '0.1' }).text
  assert.equal(d.merge(linked, '0.1', '0.0').text, '- a — b\n')
})

test('removing a node that is only in a panel through its branch is refused', () => {
  const out = d.addGroup(PLAIN, [id(PLAIN, 'beta')], true).text
  assert.throws(() => d.removeFromGroup(out, 'g1', [id(out, 'kid')]), EditRefused)
})

const view = (name: string, children: ViewNode[] = [], folded = false): ViewNode => ({
  id: name, key: name, html: '', type: 'item', color: '', checked: null, folded, children, w: 80, h: 24
})
const tree = (folded = false) => view('0', [
  view('0.0', [view('0.0.0'), view('0.0.1')], folded), view('0.1'), view('0.2')
])
const ids = { a: '0.0.0', b: '0.0.1', c: '0.1', d: '0.2' }
const panel = (name: string, members: string[]) => ({ id: name, title: '', members, branches: [], color: '' })
const link = (name: string, from: string, to: string) => ({ id: name, from, to, label: 'x', dir: 'forward' as const, dashed: false, color: '' })
const draw = (root: ViewNode, groups: any[], links: any[] = []) => {
  const placed = layoutAll(root, [], 'right', panelSpace(groups, ids))
  return { placed, ...shapes(placed, ids, groups, links) }
}

test('a panel holds its members with room around them, and follows them', () => {
  const open = draw(tree(), [panel('g1', ['a', 'c'])])
  const { rect } = open.panels[0]!
  for (const name of ['0.0.0', '0.1']) {
    const item = open.placed.find((p) => p.node.id === name)!
    assert.ok(rect.x <= item.x - PANEL_PAD && rect.y <= item.y - PANEL_PAD && rect.x + rect.w >= item.x + item.node.w + PANEL_PAD && rect.y + rect.h >= item.y + item.node.h + PANEL_PAD)
  }
  const moved = shapes(open.placed, ids, [panel('g1', ['a', 'c'])], [], (p) => (p.node.id === '0.1' ? { x: p.x + 300, y: p.y } : p))
  assert.ok(moved.panels[0]!.rect.w > rect.w)
  assert.notDeepEqual(draw(tree(true), [panel('g1', ['a', 'c'])]).panels[0]!.rect, rect)
})

test('panels beside each other do not overlap', () => {
  const { panels } = draw(tree(), [panel('g1', ['c']), panel('g2', ['d'])])
  const [one, two] = panels.map((p) => p.rect).sort((x, y) => x.y - y.y)
  assert.ok(one!.y + one!.h <= two!.y)
})

test('parallel links part ways, and a link folded into one node is hidden', () => {
  const { curves } = draw(tree(), [], [link('r1', 'c', 'd'), link('r2', 'c', 'd'), link('r3', 'd', 'c')])
  assert.equal(new Set(curves.map((c) => c.d)).size, 3)
  assert.equal(new Set(curves.map((c) => c.mid.join())).size, 3)
  assert.equal(draw(tree(true), [], [link('r1', 'a', 'b')]).curves.length, 0)
  assert.equal(draw(tree(true), [], [link('r1', 'a', 'c')]).curves.length, 1)
})
