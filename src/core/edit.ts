import { ITEM_PREFIX, chomp, columns, isBlank, leading, parse, type Doc, type MapNode, type NodeType } from './parse.ts'

/** An edit the Markdown cannot express without changing something else. */
export class EditRefused extends Error {}

export interface EditResult {
  text: string
  /** The node to select afterwards. */
  id: string | null
}

export type DropPosition = 'child' | 'before' | 'after'

/** What the tree must look like after an edit; every operation is checked against it. */
interface Shape {
  type: NodeType
  level: number
  text: string
  checked: boolean | null
  children: Shape[]
  mark?: boolean
}

function shapeOf(node: MapNode, marked?: MapNode): Shape {
  return {
    type: node.type,
    level: node.level,
    // Code blocks are re-indented when moved, so compare them without indentation.
    text: node.type === 'code' || node.type === 'table' || node.type === 'math'
      ? node.text.split(/\r?\n|\r/).map((l) => l.trim()).join('\n').trim()
      : node.text.trim(),
    checked: node.checked,
    mark: node === marked,
    children: node.children.map((c) => shapeOf(c, marked))
  }
}

const bare = (shape: Shape): unknown => [
  shape.type, shape.level, shape.text, shape.checked, shape.children.map(bare)
]

function findMarked(shape: Shape, id = '0'): string | null {
  if (shape.mark) return id
  for (let i = 0; i < shape.children.length; i++) {
    const found = findMarked(shape.children[i]!, `${id}.${i}`)
    if (found) return found
  }
  return null
}

function shapeAt(shape: Shape, id: string): Shape {
  return id.split('.').slice(1).reduce((s, n) => s.children[Number(n)]!, shape)
}
const parentId = (id: string) => id.slice(0, id.lastIndexOf('.'))
const indexOf = (id: string) => Number(id.slice(id.lastIndexOf('.') + 1))

function get(doc: Doc, id: string): MapNode {
  const node = doc.nodes.get(id)
  if (!node || node.type === 'root') throw new EditRefused('That node no longer exists')
  return node
}

/** Join lines, keeping the file's newline style and its final newline (or lack of one). */
function join(doc: Doc, lines: string[]): string {
  const ended = lines.map((l, i) => (i < lines.length - 1 && !/[\r\n]$/.test(l) ? l + doc.eol : l)).join('')
  const had = doc.lines.length === 0 || /[\r\n]$/.test(doc.lines[doc.lines.length - 1]!)
  return had ? ended : ended.replace(/(\r\n|\n|\r)$/, '')
}

function verify(doc: Doc, lines: string[], expected: Shape): EditResult {
  const text = join(doc, lines)
  const next = parse(text)
  const actual = JSON.stringify(bare(shapeOf(next.root)))
  if (actual !== JSON.stringify(bare(expected)) || next.frontmatter.trimEnd() !== doc.frontmatter.trimEnd()) {
    throw new EditRefused('This change cannot be written to Markdown without altering other content')
  }
  return { text, id: findMarked(expected) }
}

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ').trim()

/** A label that stays a label: one line, and no leading block syntax. */
export function cleanLabel(text: string): string {
  return oneLine(text)
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^(?=([-+*]|#{1,6})(\s|$)|>|```|~~~|([-*_])(\s*\3){2,}\s*$|=+\s*$|\[[ xX]\](\s|$))/, '\\')
}

export function rename(source: string, id: string, label: string): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  let text = cleanLabel(label)
  const lines = [...doc.lines]
  const first = lines[node.textStart]!
  const ending = first.slice(chomp(first).length)
  if (node.type === 'heading') {
    const atx = /^([ \t]{0,3}#{1,6})([ \t]+|$)(.*?)([ \t]+#+)?([ \t]*)$/.exec(chomp(first).replace(/^\uFEFF/, ''))
    if (atx) {
      // After `## ` everything is literal, so "1. Intro" needs no escaping.
      text = oneLine(label)
      const bom = first.startsWith('\uFEFF') ? '\uFEFF' : ''
      lines[node.start] = `${bom}${atx[1]} ${text}${atx[4] ?? ''}${ending}`
    } else {
      if (!text) throw new EditRefused('A heading underlined with === or --- needs a title')
      // Setext: keep the underline, which is the last line.
      lines.splice(node.start, node.textEnd - node.start - 1, leading(first) + text + ending)
    }
  } else if (node.type === 'item') {
    const onMarkerLine = node.textStart === node.start
    const prefix = onMarkerLine
      ? ITEM_PREFIX.exec(chomp(first))![0].replace(/([-*+.)\]])$/, '$1 ')
      : leading(first)
    // A quote, comment or `#` after the marker is not part of the label and would be overwritten.
    const written = onMarkerLine ? chomp(first).replace(ITEM_PREFIX, '') : chomp(first)
    if (!node.text.startsWith(written.trim())) {
      throw new EditRefused('Edit this item in the Markdown pane')
    }
    const count = node.text ? node.textEnd - node.textStart : 1
    lines.splice(node.textStart, count, prefix + text + ending)
  } else {
    throw new EditRefused('Edit code, tables and math in the Markdown pane')
  }
  const expected = shapeOf(doc.root, node)
  shapeAt(expected, id).text = text
  return verify(doc, lines, expected)
}

export function toggleCheck(source: string, id: string): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  if (node.checked === null) throw new EditRefused('This node has no checkbox')
  const lines = [...doc.lines]
  lines[node.start] = lines[node.start]!.replace(/\[[ xX]\]/, node.checked ? '[ ]' : '[x]')
  const expected = shapeOf(doc.root, node)
  shapeAt(expected, id).checked = !node.checked
  return verify(doc, lines, expected)
}

/** Delete `[start, end)` without leaving two blank lines where there was one. */
function cut(lines: string[], start: number, end: number): number {
  if (start === 0 || isBlank(lines[start - 1])) {
    while (isBlank(lines[end])) end++
  }
  if (end >= lines.length) {
    while (start > 0 && isBlank(lines[start - 1])) start--
  }
  lines.splice(start, end - start)
  return end - start
}

export function remove(source: string, id: string): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  const lines = [...doc.lines]
  cut(lines, node.start, node.end)
  const expected = shapeOf(doc.root)
  const siblings = shapeAt(expected, parentId(id)).children
  siblings.splice(indexOf(id), 1)
  const next = siblings[Math.min(indexOf(id), siblings.length - 1)] ?? shapeAt(expected, parentId(id))
  next.mark = true
  return verify(doc, lines, expected)
}

const isListLine = (line: string | undefined) => line !== undefined && ITEM_PREFIX.test(chomp(line))
const isHeadingLine = (line: string | undefined) => line !== undefined && /^ {0,3}#{1,6}([ \t]|\r?$)/.test(chomp(line))

/** Insert a block at `at`, padding with blank lines where Markdown would otherwise merge it. */
function paste(doc: Doc, lines: string[], at: number, block: string[], isList: boolean, loose: boolean): void {
  const out = block.map((l) => (/[\r\n]$/.test(l) ? l : l + doc.eol))
  const before = lines[at - 1]
  const after = lines[at]
  if (at > 0 && !/[\r\n]$/.test(lines[at - 1]!)) lines[at - 1] += doc.eol
  const listNeighbour = (l: string | undefined) => isList && !loose && (isListLine(l) || isHeadingLine(l))
  if (before !== undefined && !isBlank(before) && !listNeighbour(before)) out.unshift(doc.eol)
  if (after !== undefined && !isBlank(after) && !listNeighbour(after)) out.push(doc.eol)
  // Keep a loose list loose.
  if (loose && after !== undefined && isBlank(before) && isListLine(after)) out.push(doc.eol)
  lines.splice(at, 0, ...out)
}

function isLoose(doc: Doc, node: MapNode | undefined): boolean {
  const siblings = node?.parent?.children.filter((c) => c.type === 'item') ?? []
  return siblings.some((c, i) => i > 0 && isBlank(doc.lines[c.start - 1]))
}

function nextMarker(marker: string): string {
  const ordered = /^(\d+)([.)])$/.exec(marker)
  return ordered ? `${Number(ordered[1]) + 1}${ordered[2]}` : marker || '-'
}

/** Where list items and blocks go when dropped on a heading or the root: before its first sub-heading. */
function contentSlot(doc: Doc, parent: MapNode): { index: number; line: number } {
  const firstHeading = parent.children.findIndex((c) => c.type === 'heading')
  const index = firstHeading < 0 ? parent.children.length : firstHeading
  const limit = firstHeading < 0 ? parent.end : parent.children[firstHeading]!.start
  const previous = parent.children[index - 1]
  if (previous) return { index, line: previous.end }
  let line = limit
  while (line > doc.bodyStart && isBlank(doc.lines[line - 1])) line--
  return { index, line }
}

const blank = (type: NodeType, level: number, text: string): Shape => ({
  type, level, text, checked: null, children: [], mark: true
})

function insert(doc: Doc, parent: MapNode, after: MapNode | null, label: string): EditResult {
  const text = cleanLabel(label)
  const headings = parent.children.filter((c) => c.type === 'heading')
  const items = parent.children.filter((c) => c.type === 'item')
  const container = parent.type === 'heading' || parent.type === 'root'
  const asHeading = after ? after.type === 'heading' : container && !items.length && headings.length > 0
  const lines = [...doc.lines]
  const expected = shapeOf(doc.root)
  const target = shapeAt(expected, parent.id)

  if (asHeading) {
    const sibling = after ?? headings[headings.length - 1]!
    const at = after ? after.end : parent.end
    const title = oneLine(label)
    paste(doc, lines, at, [`${'#'.repeat(sibling.level)} ${title}`], false, false)
    const index = after ? indexOf(after.id) + 1 : parent.children.length
    target.children.splice(index, 0, blank('heading', sibling.level, title))
    return verify(doc, lines, expected)
  }

  const model = after ?? items[items.length - 1]
  let indent: number
  let marker: string
  let at: number
  let index: number
  if (model) {
    indent = model.indent
    marker = nextMarker(model.marker)
    at = model.end
    index = indexOf(model.id) + 1
  } else if (parent.type === 'item') {
    indent = parent.contentCol
    marker = /^\d/.test(parent.marker) ? '1.' : parent.marker
    at = parent.end
    index = parent.children.length
  } else {
    const slot = contentSlot(doc, parent)
    indent = 0
    marker = '-'
    at = slot.line
    index = slot.index
  }
  const box = model && model.checked !== null ? '[ ] ' : ''
  paste(doc, lines, at, [`${' '.repeat(indent)}${marker} ${box}${text}`], true, isLoose(doc, model))
  const shape = blank('item', 0, text)
  if (box) shape.checked = false
  target.children.splice(index, 0, shape)
  return verify(doc, lines, expected)
}

export function addChild(source: string, id: string, label = 'New node'): EditResult {
  const doc = parse(source)
  const parent = doc.nodes.get(id)
  if (!parent || !['root', 'heading', 'item'].includes(parent.type)) {
    throw new EditRefused('Only headings and list items can have children')
  }
  return insert(doc, parent, null, label)
}

export function addSibling(source: string, id: string, label = 'New node'): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  if (node.type !== 'heading' && node.type !== 'item') {
    throw new EditRefused('Add siblings next to headings and list items')
  }
  return insert(doc, node.parent!, node, label)
}

/** Change a moved block's indentation from `from` columns to `to`. */
function reindent(block: string[], from: number, to: number): string[] {
  if (from === to) return block
  return block.map((line) => {
    if (isBlank(line)) return line
    const space = leading(line)
    return ' '.repeat(Math.max(0, columns(space) - from + to)) + line.slice(space.length)
  })
}

/** Move every heading in a moved section `delta` levels. */
function relevel(block: string[], node: MapNode, delta: number): string[] {
  if (!delta) return block
  const out = [...block]
  const visit = (heading: MapNode) => {
    heading.children.forEach((c) => c.type === 'heading' && visit(c))
    const level = heading.level + delta
    if (level < 1 || level > 6) throw new EditRefused('Markdown only has heading levels 1 to 6')
    const at = heading.start - node.start
    const line = out[at]!
    if (/^\uFEFF?[ \t]{0,3}#/.test(line)) {
      out[at] = line.replace(/#{1,6}/, '#'.repeat(level))
    } else {
      // Setext becomes ATX; later lines are edited first, so earlier offsets stay valid.
      const end = heading.textEnd - node.start
      out.splice(at, end - at, `${'#'.repeat(level)} ${heading.text}${/\r?\n$/.exec(out[end - 1]!)?.[0] ?? ''}`)
    }
  }
  const later = (heading: MapNode) => [...heading.children].reverse().forEach((c) => {
    if (c.type === 'heading') { later(c); visit({ ...c, children: [] }) }
  })
  later(node)
  visit({ ...node, children: [] })
  return out
}

function shiftLevels(shape: Shape, delta: number): void {
  if (shape.type !== 'heading') return
  shape.level += delta
  shape.children.forEach((c) => shiftLevels(c, delta))
}

export function move(source: string, id: string, targetId: string, position: DropPosition): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  const target = doc.nodes.get(targetId)
  if (!target || targetId === id || targetId.startsWith(`${id}.`)) {
    throw new EditRefused('A node cannot move into itself')
  }
  if (position !== 'child' && target.type === 'root') throw new EditRefused('The root has no siblings')
  const parent = position === 'child' ? target : target.parent!
  if (!['root', 'heading', 'item'].includes(parent.type)) {
    throw new EditRefused('Only headings and list items can have children')
  }

  let at: number
  let index: number
  let level = 0
  let indent = 0
  if (node.type === 'heading') {
    if (parent.type === 'item') throw new EditRefused('A heading cannot go inside a list item')
    if (position !== 'child' && target.type !== 'heading') {
      throw new EditRefused('A heading can only sit next to another heading')
    }
    level = position === 'child'
      ? (parent.children.find((c) => c.type === 'heading' && c !== node)?.level ?? parent.level + 1)
      : target.level
    at = position === 'before' ? target.start : target.end
    index = position === 'child' ? parent.children.length : indexOf(target.id) + (position === 'after' ? 1 : 0)
  } else if (position === 'child') {
    const model = parent.children.find((c) => c.type === 'item' && c !== node)
    if (parent.type === 'item') {
      indent = model?.indent ?? parent.contentCol
      at = parent.end
      index = parent.children.length
    } else {
      indent = model?.indent ?? 0
      const slot = contentSlot(doc, parent)
      at = slot.line
      index = slot.index
    }
  } else {
    if (target.type === 'heading') throw new EditRefused('Drop onto a heading, not next to it')
    indent = target.indent
    at = position === 'before' ? target.start : target.end
    index = indexOf(target.id) + (position === 'after' ? 1 : 0)
  }
  if (at > node.start && at < node.end) at = node.end

  const expected = shapeOf(doc.root, node)
  const from = shapeAt(expected, parentId(id))
  const to = shapeAt(expected, parent.id)
  const moved = from.children.splice(indexOf(id), 1)[0]!
  if (from === to && indexOf(id) < index) index--
  to.children.splice(index, 0, moved)
  if (node.type === 'heading') shiftLevels(moved, level - node.level)

  let block = doc.lines.slice(node.start, node.end)
  block = node.type === 'heading' ? relevel(block, node, level - node.level) : reindent(block, node.indent, indent)
  const lines = [...doc.lines]
  const isList = node.type === 'item'
  const loose = isList && (isLoose(doc, node) || isLoose(doc, target.type === 'item' ? target : undefined))

  if (at === node.start || at === node.end) {
    // Same place, new depth: replace in place.
    lines.splice(node.start, node.end - node.start, ...block)
  } else if (at > node.end) {
    paste(doc, lines, at, block, isList, loose)
    cut(lines, node.start, node.end)
  } else {
    cut(lines, node.start, node.end)
    paste(doc, lines, at, block, isList, loose)
  }
  return verify(doc, lines, expected)
}

export function moveStep(source: string, id: string, direction: -1 | 1): EditResult {
  const node = get(parse(source), id)
  const sibling = node.parent!.children[indexOf(id) + direction]
  if (!sibling) throw new EditRefused('Already at the end')
  return move(source, id, sibling.id, direction < 0 ? 'before' : 'after')
}

export function indentNode(source: string, id: string): EditResult {
  const node = get(parse(source), id)
  const previous = node.parent!.children[indexOf(id) - 1]
  if (!previous) throw new EditRefused('Nothing above to indent under')
  return move(source, id, previous.id, 'child')
}

export function outdentNode(source: string, id: string): EditResult {
  const node = get(parse(source), id)
  const parent = node.parent!
  if (parent.type === 'root' || (node.type !== 'heading' && parent.type !== 'item')) {
    throw new EditRefused('Cannot outdent further')
  }
  return move(source, id, parent.id, 'after')
}
