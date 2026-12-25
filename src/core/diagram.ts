/**
 * Relationships, group panels and standalone nodes, kept at the end of the same Markdown file:
 *
 *   <the document>
 *
 *   <!-- branchmd:floating -->
 *   - A standalone node <!-- floating:120,-80 id:f1 -->
 *   <!-- /branchmd:floating -->
 *
 *   <!-- branchmd:diagram
 *   {"group":"g1","title":"…","members":["n1"],"branches":[],"color":""}
 *   {"link":"r1","from":"n1","to":"g1","label":"…","dir":"forward","dashed":false,"color":""}
 *   -->
 *
 * The document and the standalone list are each ordinary Markdown, edited by the operations in
 * edit.ts; this module splits the file, routes an edit to the right part and keeps references whole.
 */
import * as ops from './edit.ts'
import { blockMd } from './md.ts'
import { parse, splitLines, type Doc, type MapNode } from './parse.ts'

export interface Group {
  id: string
  title: string
  /** Node ids drawn inside the panel. */
  members: string[]
  /** Node ids whose whole branch is inside. */
  branches: string[]
  color: string
}

export type Direction = 'forward' | 'both' | 'none'

export interface Link {
  id: string
  /** A node id or a group id. */
  from: string
  to: string
  label: string
  dir: Direction
  dashed: boolean
  color: string
}

export interface Diagram {
  groups: Group[]
  links: Link[]
}

/** A tree id (`0.1.2`, or `f:0.1` for a standalone node and its children), or a group. */
export type End = { node: string } | { group: string }

interface Parts {
  body: string
  floating: string
  data: Diagram
  /** A diagram block that could not be read is carried along untouched. */
  broken: string
  eol: string
}

const OPEN = '<!-- branchmd:floating -->'
const CLOSE = '<!-- /branchmd:floating -->'
const DATA = '<!-- branchmd:diagram'
export const FLOAT = 'f:'
export const isFloating = (id: string): boolean => id.startsWith(FLOAT)
/** A standalone node itself, not one of its children. */
export const isFloatingRoot = (id: string): boolean => isFloating(id) && id.slice(FLOAT.length).split('.').length === 2

const refuse = (message: string) => new ops.EditRefused(message)

function readData(block: string): Diagram | null {
  const data: Diagram = { groups: [], links: [] }
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const lines = block.split(/\r?\n|\r/).map((l) => l.trim()).filter(Boolean)
  if (lines.shift() !== DATA || lines.pop() !== '-->') return null
  for (const line of lines) {
    let item: any
    try {
      item = JSON.parse(line)
    } catch {
      return null
    }
    if (str(item?.group)) {
      data.groups.push({ id: item.group, title: str(item.title), members: list(item.members), branches: list(item.branches), color: str(item.color) })
    } else if (str(item?.link) && str(item.from) && str(item.to)) {
      const dir: Direction = item.dir === 'both' || item.dir === 'none' ? item.dir : 'forward'
      data.links.push({ id: item.link, from: item.from, to: item.to, label: str(item.label), dir, dashed: item.dashed === true, color: str(item.color) })
    } else return null
  }
  return data
}

function writeData(data: Diagram, eol: string): string {
  // `>` is escaped so that no title or label can close the comment.
  const json = (value: unknown) => JSON.stringify(value).replaceAll('>', '\\u003e')
  const rows = [
    ...data.groups.map((g) => json({ group: g.id, title: g.title, members: g.members, branches: g.branches, color: g.color })),
    ...data.links.map((l) => json({ link: l.id, from: l.from, to: l.to, label: l.label, dir: l.dir, dashed: l.dashed, color: l.color }))
  ]
  return rows.length ? [DATA, ...rows, '-->'].map((l) => l + eol).join('') : ''
}

const blankLine = (line: string | undefined) => line !== undefined && /^[ \t]*\r?\n?$|^\r$/.test(line)

export function split(source: string): Parts {
  const eol = /\r\n/.test(source) ? '\r\n' : '\n'
  const parts: Parts = { body: source, floating: '', data: { groups: [], links: [] }, broken: '', eol }
  if (!source.includes('branchmd:')) return parts
  const lines = splitLines(source)
  const skip = parse(source).bodyStart
  // Markers count only as top-level HTML blocks, so ones quoted inside code are left alone.
  const blocks = blockMd.parse(lines.slice(skip).join('').replace(/^\uFEFF/, ''), {})
    .filter((t) => t.type === 'html_block' && t.level === 0 && t.map)
    .map((t) => ({ text: t.content.trim(), start: t.map![0] + skip, end: t.map![1] + skip }))
  const cuts: [number, number][] = []
  const open = blocks.find((b) => b.text === OPEN)
  const close = open && blocks.find((b) => b.text === CLOSE && b.start >= open.end)
  if (open && close) {
    let from = open.end
    let to = close.start
    while (from < to && blankLine(lines[from])) from++
    while (to > from && blankLine(lines[to - 1])) to--
    parts.floating = lines.slice(from, to).join('')
    cuts.push([open.start, close.start + 1])
  }
  const data = blocks.find((b) => b.text.startsWith(DATA) && b.text.endsWith('-->'))
  if (data) {
    let end = data.end
    while (end > data.start + 1 && blankLine(lines[end - 1])) end--
    const block = lines.slice(data.start, end).join('')
    const read = readData(block.trim())
    if (read) parts.data = read
    else parts.broken = block
    cuts.push([data.start, end])
  }
  for (const [start, end] of cuts.sort((a, b) => b[0] - a[0])) {
    lines.splice(start, end - start)
    // Each block was written after one blank line, which goes with it.
    if (blankLine(lines[start - 1]) && (start >= lines.length || blankLine(lines[start]))) lines.splice(start - 1, 1)
  }
  parts.body = lines.join('')
  return parts
}

export function assemble({ body, floating, data, broken, eol }: Parts): string {
  let out = body
  const add = (block: string) => {
    if (out) out += (/[\r\n]$/.test(out) ? '' : eol) + eol
    out += block
  }
  const line = (text: string) => (/[\r\n]$/.test(text) ? text : text + eol)
  if (floating.trim()) add(line(OPEN) + eol + line(floating) + eol + line(CLOSE))
  const written = broken ? line(broken) : writeData(data, eol)
  if (written) add(written)
  return out
}

/**
 * Assemble, then read the file back. Each part was checked on its own; a document ending in an
 * unclosed fence or comment would still swallow the blocks written after it.
 */
function write(parts: Parts): string {
  const text = assemble(parts)
  const again = split(text)
  const shape = (p: Parts) => JSON.stringify([p.body.trimEnd(), p.floating.trim(), p.broken.trim(), p.broken ? null : p.data])
  if (shape(again) !== shape(parts)) {
    throw refuse('The diagram cannot be written after this document; close any open code fence or comment at its end')
  }
  return text
}

export interface DiagramDoc {
  /** The document itself; its lines are those of the file until the first block of ours. */
  doc: Doc
  float: Doc
  /** The file line the standalone list starts on. */
  floatLine: number
  data: Diagram
  broken: boolean
  /** Every node of both, by tree id. */
  nodes: Map<string, MapNode>
  byUid: Map<string, string>
}

export function readDiagram(source: string): DiagramDoc {
  const parts = split(source)
  const doc = parse(parts.body)
  const float = parse(parts.floating)
  // Prefix the standalone ids in place, so the map and every operation share one id space.
  for (const node of float.nodes.values()) node.id = FLOAT + node.id
  float.nodes = new Map([...float.nodes.values()].map((n) => [n.id, n]))
  const nodes = new Map([...doc.nodes, ...float.nodes])
  const byUid = new Map<string, string>()
  for (const node of nodes.values()) if (node.uid && !byUid.has(node.uid)) byUid.set(node.uid, node.id)
  const at = parts.floating ? source.indexOf(parts.floating, source.indexOf(OPEN)) : -1
  const floatLine = at < 0 ? Infinity : splitLines(source.slice(0, at)).length
  return { doc, float, floatLine, data: parts.data, broken: !!parts.broken, nodes, byUid }
}

// ---- Editing ------------------------------------------------------------------

type Side = 'body' | 'floating'
const sideOf = (id: string): Side => (isFloating(id) ? 'floating' : 'body')
const local = (id: string) => (isFloating(id) ? id.slice(FLOAT.length) : id)
const global = (side: Side, id: string | null) => (id && side === 'floating' ? (id === '0' ? null : FLOAT + id) : id)

const uidsOf = (text: string): Set<string> =>
  new Set([...parse(text).nodes.values()].flatMap((n) => (n.uid ? [n.uid] : [])))

const referenced = (data: Diagram): Set<string> => new Set([
  ...data.groups.flatMap((g) => [...g.members, ...g.branches]),
  ...data.links.flatMap((l) => [l.from, l.to])
])

/** Forget removed nodes, then any panel that has nothing left and the links to it. */
function forget(data: Diagram, gone: Set<string>): void {
  const emptied = new Set<string>()
  for (const group of data.groups) {
    const before = group.members.length + group.branches.length
    group.members = group.members.filter((m) => !gone.has(m))
    group.branches = group.branches.filter((m) => !gone.has(m))
    if (before && !group.members.length && !group.branches.length) emptied.add(group.id)
  }
  data.groups = data.groups.filter((g) => !emptied.has(g.id))
  data.links = data.links.filter((l) => !gone.has(l.from) && !gone.has(l.to) && !emptied.has(l.from) && !emptied.has(l.to))
}

/** Take the id comments off nodes that nothing points at any more. */
function release(parts: Parts, was: Set<string>): void {
  const now = referenced(parts.data)
  for (const uid of was) {
    if (now.has(uid)) continue
    for (const side of ['body', 'floating'] as const) {
      const node = [...parse(parts[side]).nodes.values()].find((n) => n.uid === uid)
      if (node) parts[side] = ops.setMeta(parts[side], node.id, { uid: null }).text
    }
  }
}

/** Run one Markdown operation on the part of the file `id` is in. */
export function edit(source: string, id: string, op: (part: string, id: string) => ops.EditResult): ops.EditResult {
  const parts = split(source)
  const side = sideOf(id)
  const before = uidsOf(parts[side])
  const result = op(parts[side], local(id))
  const after = uidsOf(result.text)
  parts[side] = result.text
  const gone = new Set([...before].filter((u) => !after.has(u)))
  if (gone.size && !parts.broken) {
    const was = referenced(parts.data)
    forget(parts.data, gone)
    release(parts, was)
  }
  return { text: write(parts), id: global(side, result.id) }
}

/** An operation on two nodes, which must be in the same part. */
export function editPair(source: string, id: string, targetId: string, op: (part: string, id: string, target: string) => ops.EditResult): ops.EditResult {
  if (sideOf(id) !== sideOf(targetId)) throw refuse('Standalone nodes and the main map cannot be moved into each other yet')
  return edit(source, id, (part, own) => op(part, own, local(targetId)))
}

export function merge(source: string, id: string, targetId: string): ops.EditResult {
  const { nodes } = readDiagram(source)
  const from = nodes.get(id)?.uid
  const to = nodes.get(targetId)?.uid
  // The merged node keeps the target's id; what pointed at the source now points there.
  let text = source
  const was = referenced(split(source).data)
  if (from && to && from !== to) {
    const parts = split(source)
    const swap = (value: string) => (value === from ? to : value)
    for (const g of parts.data.groups) {
      g.members = [...new Set(g.members.map(swap))]
      g.branches = [...new Set(g.branches.map(swap))]
    }
    parts.data.links = parts.data.links.map((l) => ({ ...l, from: swap(l.from), to: swap(l.to) })).filter((l) => l.from !== l.to)
    text = write(parts)
  }
  const result = editPair(text, id, targetId, ops.merge)
  const parts = split(result.text)
  if (parts.broken) return result
  release(parts, was)
  return { text: write(parts), id: result.id }
}

export function mergeIntoParent(source: string, id: string): ops.EditResult {
  const parent = readDiagram(source).nodes.get(id)?.parent
  if (!parent || parent.type === 'root') throw refuse('There is no parent to merge into')
  return merge(source, id, parent.id)
}

export function mergeWithPrevious(source: string, id: string): ops.EditResult {
  const node = readDiagram(source).nodes.get(id)
  const previous = node?.parent?.children[node.parent.children.indexOf(node) - 1]
  if (!previous || isFloatingRoot(id)) throw refuse('There is no previous sibling')
  return merge(source, id, previous.id)
}

function change(source: string, act: (parts: Parts, was: Set<string>) => string | null): ops.EditResult {
  const parts = split(source)
  if (parts.broken) throw refuse('Fix the branchmd:diagram block in the Markdown first')
  const was = referenced(parts.data)
  const id = act(parts, was)
  release(parts, was)
  return { text: write(parts), id }
}

const nextId = (prefix: string, used: Set<string>): string => {
  let n = 1
  while (used.has(`${prefix}${n}`)) n++
  return `${prefix}${n}`
}

/** The node's stable id, writing one the first time something points at it. */
function ensureUid(parts: Parts, treeId: string): string {
  const side = sideOf(treeId)
  const node = parse(parts[side]).nodes.get(local(treeId))
  if (!node || (node.type !== 'item' && node.type !== 'heading')) {
    throw refuse('Only headings and list items can be linked or grouped')
  }
  if (node.uid) return node.uid
  // Ids still referenced but missing from the text are taken too: a cut line may come back.
  const used = new Set([...uidsOf(parts.body), ...uidsOf(parts.floating), ...referenced(parts.data)])
  const uid = nextId(side === 'body' ? 'n' : 'f', used)
  parts[side] = ops.setMeta(parts[side], node.id, { uid }).text
  return uid
}

const endId = (parts: Parts, end: End): string => {
  if ('node' in end) return ensureUid(parts, end.node)
  if (!parts.data.groups.some((g) => g.id === end.group)) throw refuse('That panel no longer exists')
  return end.group
}

export function addLink(source: string, from: End, to: End, label = ''): ops.EditResult {
  if (JSON.stringify(from) === JSON.stringify(to)) throw refuse('A relationship needs two different ends')
  return change(source, (parts) => {
    const link: Link = { id: '', from: endId(parts, from), to: endId(parts, to), label, dir: 'forward', dashed: false, color: '' }
    link.id = nextId('r', new Set(parts.data.links.map((l) => l.id)))
    parts.data.links.push(link)
    return link.id
  })
}

export function updateLink(source: string, id: string, patch: Partial<Pick<Link, 'label' | 'dir' | 'dashed' | 'color'>>): ops.EditResult {
  return change(source, (parts) => {
    const link = parts.data.links.find((l) => l.id === id)
    if (!link) throw refuse('That relationship no longer exists')
    Object.assign(link, patch)
    return id
  })
}

export function removeLink(source: string, id: string): ops.EditResult {
  return change(source, (parts) => {
    parts.data.links = parts.data.links.filter((l) => l.id !== id)
    return null
  })
}

/** `branch`: the panel follows each node's whole subtree. */
export function addGroup(source: string, ids: string[], branch = false, title = 'Group'): ops.EditResult {
  if (!ids.length) throw refuse('Select the nodes to group first')
  return change(source, (parts) => {
    const uids = [...new Set(ids.map((id) => ensureUid(parts, id)))]
    const group: Group = { id: nextId('g', new Set(parts.data.groups.map((g) => g.id))), title, members: branch ? [] : uids, branches: branch ? uids : [], color: '' }
    parts.data.groups.push(group)
    return group.id
  })
}

const groupOf = (parts: Parts, id: string): Group => {
  const group = parts.data.groups.find((g) => g.id === id)
  if (!group) throw refuse('That panel no longer exists')
  return group
}

export function updateGroup(source: string, id: string, patch: Partial<Pick<Group, 'title' | 'color'>>): ops.EditResult {
  return change(source, (parts) => {
    Object.assign(groupOf(parts, id), patch)
    return id
  })
}

export function addToGroup(source: string, id: string, ids: string[]): ops.EditResult {
  return change(source, (parts) => {
    const group = groupOf(parts, id)
    for (const node of ids) {
      const uid = ensureUid(parts, node)
      if (!group.members.includes(uid) && !group.branches.includes(uid)) group.members.push(uid)
    }
    return id
  })
}

export function removeFromGroup(source: string, id: string, ids: string[]): ops.EditResult {
  const { nodes } = readDiagram(source)
  const uids = new Set(ids.map((n) => nodes.get(n)?.uid))
  return change(source, (parts) => {
    const group = groupOf(parts, id)
    if (![...group.members, ...group.branches].some((m) => uids.has(m))) {
      throw refuse('Those nodes are not in the panel on their own; a node inside a grouped branch stays with it')
    }
    group.members = group.members.filter((m) => !uids.has(m))
    group.branches = group.branches.filter((m) => !uids.has(m))
    if (!group.members.length && !group.branches.length) throw refuse('That would empty the panel; use Ungroup')
    return id
  })
}

/** Delete a panel and the relationships to it. The nodes inside stay. */
export function ungroup(source: string, id: string): ops.EditResult {
  return change(source, (parts) => {
    groupOf(parts, id)
    parts.data.groups = parts.data.groups.filter((g) => g.id !== id)
    parts.data.links = parts.data.links.filter((l) => l.from !== id && l.to !== id)
    return null
  })
}

const coordinates = (x: number, y: number): [number, number] => [Math.round(x) || 0, Math.round(y) || 0]

export function addFloating(source: string, x: number, y: number, label = 'New node'): ops.EditResult {
  const parts = split(source)
  const text = ops.cleanLabel(label) || 'New node'
  const [px, py] = coordinates(x, y)
  const before = parts.floating && !/[\r\n]$/.test(parts.floating) ? parts.floating + parts.eol : parts.floating
  const count = parse(before).root.children.length
  parts.floating = `${before}- ${text} <!-- floating:${px},${py} -->${parts.eol}`
  const added = parse(parts.floating).root.children
  if (added.length !== count + 1) throw refuse('A standalone node cannot be added after what is in that block; edit it in the Markdown pane')
  return { text: write(parts), id: FLOAT + added[count]!.id }
}

export function moveFloating(source: string, id: string, x: number, y: number): ops.EditResult {
  if (!isFloatingRoot(id)) throw refuse('Only standalone nodes are placed freely')
  return edit(source, id, (part, own) => ops.setMeta(part, own, { pos: coordinates(x, y) }))
}
