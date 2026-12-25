import { blockMd } from './md.ts'
import { BRANCH_COLORS, THEMES } from './themes.ts'
import { META_ANYWHERE, META_AT_END, metaComment, TEXT_SIZES, type Meta, type TextSize } from './meta.ts'
import { textStyles, toggleStyle, type TextStyle } from './typography.ts'
import { parse as parseYaml } from 'yaml'
import { FLAGS, PRIORITIES, ICONS, joinLabel, splitLabel, type Label } from './markers.ts'
import { CALLOUT_TYPES, ITEM_PREFIX, chomp, columns, isBlank, leading, noteText, parse, type CalloutType, type Doc, type MapNode, type NodeType } from './parse.ts'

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
  color: string | null
  fg: string | null
  size: string | null
  uid: string | null
  pos: string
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
    color: node.color,
    fg: node.fg,
    size: node.size,
    uid: node.uid,
    pos: node.pos?.join() ?? '',
    mark: node === marked,
    children: node.children.map((c) => shapeOf(c, marked))
  }
}

const bare = (shape: Shape): unknown => [
  shape.type, shape.level, shape.text, shape.checked, shape.color, shape.fg, shape.size, shape.uid, shape.pos, shape.children.map(bare)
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

/** Escape block syntax at the start of a label. */
function escapeStart(text: string): string {
  return text
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^(?=([-+*]|#{1,6})(\s|$)|>|```|~~~|([-*_])(\s*\3){2,}\s*$|=+\s*$|\[[ xX]\](\s|$))/, '\\')
}

/** A label that stays a label: one line, and no leading block syntax. */
export function cleanLabel(text: string): string {
  return escapeStart(oneLine(text))
}

export function rename(source: string, id: string, label: string): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  let text = cleanLabel(label)
  // A comment alone on a marker line reads as an HTML block, and the id would be lost.
  if (!text && (node.uid || node.pos)) throw new EditRefused('A standalone or linked node needs a title')
  const lines = [...doc.lines]
  const first = lines[node.textStart]!
  const ending = first.slice(chomp(first).length)
  if (node.type === 'heading') {
    const atx = /^([ \t]{0,3}#{1,6})([ \t]+|$)(.*?)([ \t]+#+)?([ \t]*)$/.exec(chomp(first).replace(/^\uFEFF/, ''))
    if (atx) {
      // After `## ` everything is literal, so "1. Intro" needs no escaping.
      text = oneLine(label)
      const bom = first.startsWith('\uFEFF') ? '\uFEFF' : ''
      lines[node.start] = `${bom}${atx[1]} ${text}${text ? metaComment(node) : ''}${atx[4] ?? ''}${ending}`
    } else {
      if (!text) throw new EditRefused('A heading underlined with === or --- needs a title')
      // Setext: keep the underline, which is the last line.
      lines.splice(node.start, node.textEnd - node.start - 1, leading(first) + text + metaComment(node) + ending)
    }
  } else if (node.type === 'item') {
    const onMarkerLine = node.textStart === node.start
    const prefix = onMarkerLine
      ? ITEM_PREFIX.exec(chomp(first))![0].replace(/([-*+.)\]])$/, '$1 ')
      : leading(first)
    // A quote, comment or `#` after the marker is not part of the label and would be overwritten.
    const written = (onMarkerLine ? chomp(first).replace(ITEM_PREFIX, '') : chomp(first)).replace(META_AT_END, '')
    if (!node.text.startsWith(written.trim())) {
      throw new EditRefused('Edit this item in the Markdown pane')
    }
    const count = node.text ? node.textEnd - node.textStart : 1
    lines.splice(node.textStart, count, prefix + text + (text ? metaComment(node) : '') + ending)
  } else {
    throw new EditRefused('Edit code, tables and math in the Markdown pane')
  }
  const expected = shapeOf(doc.root, node)
  shapeAt(expected, id).text = text
  if (!text) Object.assign(shapeAt(expected, id), { color: null, fg: null, size: null })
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
function paste(doc: Doc, lines: string[], at: number, block: string[], isList: boolean, loose: boolean, endsList = isList): void {
  const out = block.map((l) => (/[\r\n]$/.test(l) ? l : l + doc.eol))
  const before = lines[at - 1]
  const after = lines[at]
  if (at > 0 && !/[\r\n]$/.test(lines[at - 1]!)) lines[at - 1] += doc.eol
  const listNeighbour = (l: string | undefined, list: boolean) => list && !loose && (isListLine(l) || isHeadingLine(l))
  if (before !== undefined && !isBlank(before) && !listNeighbour(before, isList)) out.unshift(doc.eol)
  if (after !== undefined && !isBlank(after) && !listNeighbour(after, endsList)) out.push(doc.eol)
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
  type, level, text, checked: null, color: null, fg: null, size: null, uid: null, pos: '', children: [], mark: true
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
      out.splice(at, end - at, `${'#'.repeat(level)} ${heading.text}${metaComment(heading)}${/\r?\n$/.exec(out[end - 1]!)?.[0] ?? ''}`)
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

const isContainer = (node: MapNode) => node.type === 'heading' || node.type === 'item'
const isAtx = (line: string) => /^\uFEFF?[ \t]{0,3}#{1,6}([ \t]|\r?\n?$)/.test(line)

/** Where the label starts on its first line: after `## `, a list marker and checkbox, or indentation. */
function labelColumn(doc: Doc, node: MapNode): number {
  const line = chomp(doc.lines[node.textStart]!)
  if (node.type === 'heading') {
    const atx = /^\uFEFF?[ \t]{0,3}#{1,6}([ \t]+|$)/.exec(line)
    return atx ? atx[0].length : (/^\uFEFF?[ \t]*/.exec(line)![0]).length
  }
  if (node.textStart !== node.start) return leading(line).length
  const prefix = ITEM_PREFIX.exec(line.replace(/^\uFEFF/, ''))![0]
  const column = prefix.length + (line.startsWith('\uFEFF') ? 1 : 0)
  // A quote, comment or `#` after the marker is not part of the label and would be overwritten.
  if (!node.text.startsWith(line.slice(column).replace(META_AT_END, '').trim())) throw new EditRefused('Edit this item in the Markdown pane')
  return column
}

/** Rewrite the markers in front of a title; the rest of the line stays byte for byte. */
function mark(source: string, id: string, change: (label: Label) => void): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  if (!isContainer(node)) throw new EditRefused('Mark headings and list items')
  const heading = node.type === 'heading'
  const column = labelColumn(doc, node)
  const lines = [...doc.lines]
  const first = lines[node.textStart]!
  const body = chomp(first)
  const written = splitLabel(body.slice(column), heading)
  const parsed = splitLabel(node.text, heading)
  change(written)
  change(parsed)
  const escape = (text: string) => (heading && isAtx(first) ? text : escapeStart(text))
  let head = body.slice(0, column)
  const next = escape(joinLabel(written))
  if (next && !/(^\uFEFF?|[ \t])$/.test(head)) head += ' '
  lines[node.textStart] = head + next + first.slice(body.length)
  const expected = shapeOf(doc.root, node)
  shapeAt(expected, id).text = escape(joinLabel(parsed))
  return verify(doc, lines, expected)
}

/** One flag per node: a new one replaces the old; null clears it. */
export function setFlag(source: string, id: string, flag: string | null): EditResult {
  if (flag && !FLAGS.some((f) => f.icon === flag)) throw new EditRefused('Unknown flag')
  return mark(source, id, (label) => { label.flag = flag })
}

/** Priorities share one slot; other icons switch on and off independently. */
export function toggleIcon(source: string, id: string, icon: string): EditResult {
  if (PRIORITIES.includes(icon)) {
    return mark(source, id, (label) => { label.priority = label.priority === icon ? null : icon })
  }
  if (!ICONS.some((i) => i.icon === icon)) throw new EditRefused('Unknown icon')
  return mark(source, id, (label) => {
    label.icons = label.icons.includes(icon) ? label.icons.filter((i) => i !== icon) : [...label.icons, icon]
  })
}

export function clearIcons(source: string, id: string): EditResult {
  return mark(source, id, (label) => {
    label.priority = null
    label.icons = []
  })
}

/** Change an item's list marker, moving its content with the new content column. */
function setMarker(lines: string[], node: MapNode, marker: string): void {
  const line = lines[node.start]!
  const found = /^(\uFEFF?[ \t]*)([-*+]|\d{1,9}[.)])/.exec(line)!
  lines[node.start] = found[1] + marker + line.slice(found[0].length)
  const delta = marker.length - node.marker.length
  if (!delta) return
  for (let i = node.start + 1; i < node.end; i++) {
    const space = leading(lines[i]!)
    // Lines left of the content column are lazy continuations and stay where they are.
    if (!isBlank(lines[i]) && columns(space) >= node.contentCol) {
      lines[i] = ' '.repeat(columns(space) + delta) + lines[i]!.slice(space.length)
    }
  }
}

/** Number (or unnumber) a node's child items and child headings. */
function renumber(source: string, id: string, numbered: boolean): EditResult {
  const doc = parse(source)
  const parent = doc.nodes.get(id)
  if (!parent || !(parent.type === 'root' || isContainer(parent)) || !parent.children.some(isContainer)) {
    throw new EditRefused('There are no headings or list items to number')
  }
  const expected = shapeOf(doc.root, parent.type === 'root' ? undefined : parent)
  const lines = [...doc.lines]
  let items = parent.children.filter((c) => c.type === 'item').length
  let headings = parent.children.filter((c) => c.type === 'heading').length
  // Bottom-up, so earlier line offsets stay valid.
  for (let n = parent.children.length - 1; n >= 0; n--) {
    const child = parent.children[n]!
    if (child.type === 'item') {
      const ordered = /^\d/.test(child.marker)
      const marker = numbered ? `${items--}.` : ordered ? '-' : child.marker
      setMarker(lines, child, marker)
    } else if (child.type === 'heading') {
      const number = numbered ? String(headings--) : null
      const column = labelColumn(doc, child)
      const first = lines[child.textStart]!
      const body = chomp(first)
      const label = (text: string) => joinLabel({ ...splitLabel(text, true), number })
      let head = body.slice(0, column)
      if (number && !/(^\uFEFF?|[ \t])$/.test(head)) head += ' '
      // "1. x" on a setext title line would start a list.
      if (number && !isAtx(first)) throw new EditRefused('Underlined headings cannot be numbered; use # headings')
      lines[child.textStart] = head + label(body.slice(column)) + first.slice(body.length)
      shapeAt(expected, child.id).text = label(child.text)
    }
  }
  return verify(doc, lines, expected)
}

export const numberChildren = (source: string, id: string): EditResult => renumber(source, id, true)
export const unnumberChildren = (source: string, id: string): EditResult => renumber(source, id, false)

export function addSiblingBefore(source: string, id: string, label = 'New node'): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  if (!isContainer(node)) throw new EditRefused('Add siblings next to headings and list items')
  const expected = shapeOf(doc.root)
  const lines = [...doc.lines]
  let shape: Shape
  if (node.type === 'heading') {
    shape = blank('heading', node.level, oneLine(label))
    paste(doc, lines, node.start, [`${'#'.repeat(node.level)} ${shape.text}`], false, false)
  } else {
    shape = blank('item', 0, cleanLabel(label))
    const box = node.checked === null ? '' : '[ ] '
    if (box) shape.checked = false
    paste(doc, lines, node.start, [`${' '.repeat(node.indent)}${node.marker} ${box}${shape.text}`], true, isLoose(doc, node))
  }
  shapeAt(expected, node.parent!.id).children.splice(indexOf(id), 0, shape)
  return verify(doc, lines, expected)
}

/** Put a new node where this one is, and this one (with its subtree) under it. */
export function wrapParent(source: string, id: string, label = 'New node'): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  if (!isContainer(node)) throw new EditRefused('Only headings and list items can get a parent')
  const expected = shapeOf(doc.root)
  const siblings = shapeAt(expected, node.parent!.id).children
  const child = siblings[indexOf(id)]!
  const lines = [...doc.lines]
  let shape: Shape
  if (node.type === 'heading') {
    shape = blank('heading', node.level, oneLine(label))
    const block = relevel(doc.lines.slice(node.start, node.end), node, 1)
    shiftLevels(child, 1)
    lines.splice(node.start, node.end - node.start, `${'#'.repeat(node.level)} ${shape.text}${doc.eol}`, doc.eol, ...block)
  } else {
    shape = blank('item', 0, cleanLabel(label))
    const own = [...doc.lines]
    // A nested ordered list can only start at 1.
    if (/^\d/.test(node.marker)) setMarker(own, node, '1.')
    const block = reindent(own.slice(node.start, node.end), node.indent, node.indent + node.marker.length + 1)
    lines.splice(node.start, node.end - node.start,
      `${' '.repeat(node.indent)}${node.marker} ${shape.text}${doc.eol}`, ...block)
  }
  shape.children = [child]
  siblings[indexOf(id)] = shape
  return verify(doc, lines, expected)
}

/** Every piece of text in a document, ignoring where it sits: what a merge must not lose or fuse. */
function contents(source: string): string[] {
  const doc = parse(source)
  let quoted = 0
  const out: string[] = []
  for (const token of blockMd.parse(doc.lines.slice(doc.bodyStart).join('').replace(/^\uFEFF/, ''), {})) {
    if (token.type === 'blockquote_open') quoted++
    if (token.type === 'blockquote_close') quoted--
    if (!['inline', 'html_block', 'fence', 'code_block', 'math_block', 'hr'].includes(token.type)) continue
    const text = token.content.replace(META_ANYWHERE, '').replace(/^\[[ xX]\]([ \t\r\n]+|$)/, '').split('\n').map((l) => l.trim()).join(' ').trim()
    if (text || token.type !== 'inline') out.push(`${quoted} ${token.type === 'inline' ? '' : token.type} ${text}`)
  }
  return out
}

/** The label of a merged pair: both titles, and the target's markers winning over the source's. */
function mergedLabel(target: MapNode, source: MapNode): string {
  const a = splitLabel(target.text, target.type === 'heading')
  const b = splitLabel(source.text, source.type === 'heading')
  return joinLabel({
    number: a.number,
    flag: a.flag ?? b.flag,
    priority: a.priority ?? b.priority,
    icons: [...new Set([...a.icons, ...b.icons])],
    rest: [a.rest.trim(), b.rest.trim()].filter(Boolean).join(' — ')
  })
}

const trimBlank = (block: string[]): string[] => {
  let start = 0
  let end = block.length
  while (start < end && isBlank(block[start])) start++
  while (end > start && isBlank(block[end - 1])) end--
  return block.slice(start, end)
}

function append(doc: Doc, lines: string[], at: number, block: string[]): void {
  const body = trimBlank(block)
  if (!body.length) return
  paste(doc, lines, at, body, isListLine(body[0]), false, isListLine(body[body.length - 1]) && !isHeadingLine(lines[at]))
}

/** Fold `id` into `targetId`: titles join, children and body text move across, and `id` goes. */
export function merge(source: string, id: string, targetId: string): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  const target = get(doc, targetId)
  if (targetId === id || targetId.startsWith(`${id}.`)) throw new EditRefused('A node cannot merge into itself')
  if (!isContainer(node) || !isContainer(target)) throw new EditRefused('Only headings and list items can merge')
  const firstSub = node.children.findIndex((c) => c.type === 'heading')
  if (target.type === 'item' && firstSub >= 0) throw new EditRefused('A heading with sub-headings cannot merge into a list item')
  // Refuse labels that share their line with other syntax, on both sides.
  labelColumn(doc, node)
  labelColumn(doc, target)

  const subs = firstSub < 0 ? [] : node.children.slice(firstSub)
  const delta = target.level - node.level
  const textEnd = node.text || node.type === 'heading' ? node.textEnd : node.start + 1
  let head = doc.lines.slice(textEnd, subs[0]?.start ?? node.end)
  if (node.type === 'item') head = reindent(head, node.contentCol, target.type === 'item' ? target.contentCol : 0)
  else if (target.type === 'item') head = reindent(head, 0, target.contentCol)
  const tail = subs.flatMap((child, n) => {
    const block = relevel(doc.lines.slice(child.start, subs[n + 1]?.start ?? node.end), child, delta)
    return n < subs.length - 1 ? block : [...trimBlank(block)]
  })

  // Remove the source first and read again: the target may be its parent.
  const rest = [...doc.lines]
  const removed = cut(rest, node.start, node.end)
  const without = parse(join(doc, rest))
  const at = target.start < node.start ? target.start : target.start - removed
  const found = [...without.nodes.values()].find((n) => n.start === at && n.type === target.type && n.level === target.level)
  if (!found) throw new EditRefused('These two nodes cannot be merged without altering other content')

  const lines = [...without.lines]
  const ownSub = found.children.find((c) => c.type === 'heading')
  // Bottom-up: sub-headings, then the body, then the title.
  append(without, lines, found.end, tail)
  if (found.type === 'heading' && ownSub) append(without, lines, ownSub.start, head)
  else append(without, lines, found.end, head) // above the sub-headings just appended

  const label = mergedLabel(target, node)
  const first = without.lines[found.textStart]!
  const atx = found.type === 'heading' && isAtx(first)
  const text = atx ? label : escapeStart(label)
  const column = labelColumn(without, found)
  const body = chomp(first)
  let prefix = body.slice(0, column)
  if (text && !/(^\uFEFF?|[ \t])$/.test(prefix)) prefix += ' '
  // A target without a checkbox takes the source's, so a task stays a task.
  const box = found.type === 'item' && found.checked === null && node.checked !== null && found.textStart === found.start
  const closing = atx ? /[ \t]+#+[ \t]*$/.exec(body)?.[0] ?? '' : ''
  const color = text ? target.color ?? node.color : null
  const fg = text ? target.fg ?? node.fg : null
  const size = text ? target.size ?? node.size : null
  const uid = text ? target.uid ?? node.uid : null
  const count = found.type === 'heading' ? (atx ? 1 : found.textEnd - found.textStart - 1) : Math.max(1, found.textEnd - found.textStart)
  lines.splice(found.textStart, count,
    prefix + (box ? `[${node.checked ? 'x' : ' '}] ` : '') + text + metaComment({ color, fg, size, uid, pos: target.pos }) + closing + first.slice(body.length))

  const expected = shapeOf(doc.root, target)
  const to = shapeAt(expected, targetId)
  const siblings = shapeAt(expected, node.parent!.id).children
  const moved = shapeAt(expected, id)
  siblings.splice(indexOf(id), 1)
  const split = (children: Shape[]) => {
    const n = children.findIndex((c) => c.type === 'heading')
    return n < 0 ? [children, []] as const : [children.slice(0, n), children.slice(n)] as const
  }
  const [mine, mySubs] = split(to.children)
  const [theirs, theirSubs] = split(moved.children)
  theirSubs.forEach((s) => shiftLevels(s, delta))
  to.children = [...mine, ...theirs, ...mySubs, ...theirSubs]
  to.text = text
  to.color = color
  to.fg = fg
  to.size = size
  to.uid = uid
  if (box) to.checked = node.checked

  const result = verify(doc, lines, expected)
  const wanted = contents(source)
  for (const gone of [node, target]) {
    const n = wanted.indexOf(`0  ${gone.text.trim()}`)
    if (gone.text.trim() && n >= 0) wanted.splice(n, 1)
  }
  if (text) wanted.push(`0  ${text}`)
  if (JSON.stringify(wanted.sort()) !== JSON.stringify(contents(result.text).sort())) {
    throw new EditRefused('These two nodes cannot be merged without altering other content')
  }
  return result
}

export function mergeIntoParent(source: string, id: string): EditResult {
  const node = get(parse(source), id)
  if (node.parent!.type === 'root') throw new EditRefused('There is no parent to merge into')
  return merge(source, id, node.parent!.id)
}

export function mergeWithPrevious(source: string, id: string): EditResult {
  const node = get(parse(source), id)
  const previous = node.parent!.children[indexOf(id) - 1]
  if (!previous) throw new EditRefused('There is no previous sibling')
  return merge(source, id, previous.id)
}

/** Rewrite the comments after a node's label, keeping the ones `patch` does not name. */
export function setMeta(source: string, id: string, patch: Partial<Meta>): EditResult {
  const doc = parse(source)
  const node = get(doc, id)
  if (!isContainer(node) || !node.text) throw new EditRefused('Only headings and list items with a title can carry that')
  labelColumn(doc, node)
  const meta: Meta = { color: node.color, fg: node.fg, size: node.size, uid: node.uid, pos: node.pos, ...patch }
  const atx = node.type === 'heading' && isAtx(doc.lines[node.textStart]!)
  // The last line of the label: a setext heading ends with its underline.
  const at = atx ? node.textStart : node.textEnd - (node.type === 'heading' ? 2 : 1)
  const lines = [...doc.lines]
  const body = chomp(lines[at]!)
  const tail = atx ? /([ \t]+#+)?[ \t]*$/ : /[ \t]*$/
  const end = tail.exec(body)![0]
  const label = body.slice(0, body.length - end.length).replace(META_AT_END, '')
  lines[at] = label + metaComment(meta) + end + lines[at]!.slice(body.length)
  const expected = shapeOf(doc.root, node)
  const shape = shapeAt(expected, id)
  shape.color = meta.color
  shape.fg = meta.fg
  shape.size = meta.size
  shape.uid = meta.uid
  shape.pos = meta.pos?.join() ?? ''
  return verify(doc, lines, expected)
}

/** Give a node's branch its own colour, or with null go back to the theme's. */
export function setColor(source: string, id: string, color: string | null): EditResult {
  if (color && !BRANCH_COLORS.some((c) => c.color === color)) throw new EditRefused('Unknown colour')
  return setMeta(source, id, { color })
}

export function setTextColor(source: string, id: string, fg: string | null): EditResult {
  if (fg && !/^#[0-9a-fA-F]{3,8}$/.test(fg)) throw new EditRefused('Unknown colour')
  return setMeta(source, id, { fg })
}

/** Null is the normal size. */
export function setTextSize(source: string, id: string, size: TextSize | null): EditResult {
  if (size && !TEXT_SIZES.includes(size)) throw new EditRefused('Unknown size')
  return setMeta(source, id, { size })
}

/** Switch Markdown bold, italic or strikethrough around a title; markers, checkbox and comments stay outside. */
export function toggleTextStyle(source: string, id: string, style: TextStyle): EditResult {
  const node = get(parse(source), id)
  if (isContainer(node) && node.textEnd - node.textStart > (node.type === 'heading' && !isAtx(parse(source).lines[node.textStart]!) ? 2 : 1)) {
    throw new EditRefused('Format a title of several lines in the Markdown pane')
  }
  return mark(source, id, (label) => {
    // Our comments, anyone else's, and a heading's closing hashes follow the title.
    const tail = /(?:[ \t]*<!--(?:(?!-->).)*-->|[ \t]+#+(?=[ \t]*$)|[ \t]+|\\)*$/.exec(label.rest)![0]
    const core = label.rest.slice(0, label.rest.length - tail.length)
    if (!core) throw new EditRefused('This node has no text to format')
    const next = toggleStyle(core, style)
    if (textStyles(next)[style] === textStyles(core)[style]) throw new EditRefused('Format this title in the Markdown pane')
    label.rest = next + tail
  })
}

/** Equal YAML data, whatever the key order. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b || Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (a instanceof Date || b instanceof Date) return String(a) === String(b)
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length &&
    keys.every((k) => k in b && sameData((a as any)[k], (b as any)[k]))
}

const yamlData = (frontmatter: string): any => {
  try {
    return parseYaml(frontmatter.replace(/^\uFEFF?---[ \t]*/, '').replace(/(---|\.\.\.)\s*$/, '')) ?? {}
  } catch {
    throw new EditRefused('Fix the frontmatter first')
  }
}

/**
 * Save the theme in the frontmatter, touching no other line. It goes in the block the file
 * already has (`branchmd:` first), else a new `branchmd:`; null removes it from both.
 */
export function setTheme(source: string, theme: string | null): EditResult {
  if (theme && !THEMES.some((t) => t.id === theme)) throw new EditRefused('Unknown theme')
  const data = yamlData(parse(source).frontmatter)
  if (theme) {
    const block = 'branchmd' in data || !('markmap' in data) ? 'branchmd' : 'markmap'
    return writeTheme(source, block, theme)
  }
  let text = source
  for (const block of ['branchmd', 'markmap'] as const) {
    if (yamlData(parse(text).frontmatter)[block]?.theme !== undefined) text = writeTheme(text, block, null).text
  }
  return { text, id: null }
}

function writeTheme(source: string, block: 'branchmd' | 'markmap', theme: string | null): EditResult {
  const doc = parse(source)
  const refused = () => new EditRefused(`Set ${block}.theme in the frontmatter by hand`)
  const lines = [...doc.lines]
  const bom = lines[0]?.startsWith('\uFEFF') ? '\uFEFF' : ''
  if (bom) lines[0] = lines[0]!.slice(1)
  if (!doc.bodyStart) {
    if (theme) lines.unshift(...['---', `${block}:`, `  theme: ${theme}`, '---', ''].map((l) => l + doc.eol))
  } else {
    const close = doc.bodyStart - 1
    const key = lines.findIndex((l, i) => i > 0 && i < close && new RegExp(`^${block}[ \\t]*:`).test(l))
    if (key < 0) {
      if (theme) lines.splice(close, 0, `${block}:${doc.eol}`, `  theme: ${theme}${doc.eol}`)
    } else {
      if (!new RegExp(`^${block}[ \\t]*:[ \\t]*(#.*)?$`).test(chomp(lines[key]!))) throw refused()
      let end = key + 1
      while (end < close && (isBlank(lines[end]) || /^([ \t]|#)/.test(lines[end]!))) end++
      const child = lines.slice(key + 1, end).find((l) => !isBlank(l) && !/^[ \t]*#/.test(l))
      const indent = child ? leading(child) : '  '
      const at = lines.findIndex((l, i) => i > key && i < end && l.startsWith(`${indent}theme:`))
      if (theme) {
        if (at < 0) lines.splice(key + 1, 0, `${indent}theme: ${theme}${doc.eol}`)
        else lines[at] = `${indent}theme: ${theme}${/[ \t]+#.*/.exec(chomp(lines[at]!))?.[0] ?? ''}${doc.eol}`
      } else if (at >= 0) {
        lines.splice(at, 1)
        if (!lines.slice(key + 1, end - 1).some((l) => !isBlank(l))) lines.splice(key, 1)
        // Nothing left: take the frontmatter out, with the blank line that followed it.
        if (/^---/.test(lines[1] ?? '')) lines.splice(0, isBlank(lines[2]) ? 3 : 2)
      }
    }
  }
  if (bom && lines.length) lines[0] = bom + lines[0]
  const text = join(doc, lines)
  const next = parse(text)
  const wanted = yamlData(doc.frontmatter)
  if (theme) wanted[block] = { ...wanted[block], theme }
  else if (wanted[block]) {
    delete wanted[block].theme
    if (!Object.keys(wanted[block]).length) delete wanted[block]
  }
  const got = yamlData(next.frontmatter)
  if (got[block] === null) delete got[block]
  const body = (d: Doc) => d.lines.slice(d.bodyStart).join('').replace(/^\uFEFF/, '').trim()
  if (!sameData(got, wanted) ||
      body(next) !== body(doc)) {
    throw refused()
  }
  return { text, id: null }
}

/** Everything written under the other blocks, unchanged by editing a note or callout. */
const others = (source: string, skip: (node: MapNode, doc: Doc) => [number, number][]): string[] => {
  const doc = parse(source)
  const lines = [...doc.lines]
  const ranges = [...doc.nodes.values()].flatMap((n) => skip(n, doc)).sort((a, b) => b[0] - a[0])
  for (const [start, end] of ranges) lines.splice(start, end - start)
  return contents(lines.join(''))
}

/** Where a new note or callout goes, and how far in. */
function bodySlot(doc: Doc, node: MapNode): { at: number; pad: string } {
  const pad = ' '.repeat(node.type === 'item' ? node.contentCol : 0)
  const blocks = [...node.notes, ...node.callouts.map((c) => [c.start, c.end] as const)]
  const at = blocks.length ? Math.max(...blocks.map((b) => b[1]))
    : node.text || node.type === 'heading' ? node.textEnd : node.start + 1
  return { at, pad }
}

/** Remove a block, and the blank line it alone had put between two list items. */
function drop(lines: string[], start: number, end: number): void {
  cut(lines, start, end)
  if (isBlank(lines[start - 1]) && isListLine(lines[start]) && isListLine(lines[start - 2])) lines.splice(start - 1, 1)
}

function owner(doc: Doc, id: string): MapNode {
  const node = get(doc, id)
  if (!isContainer(node)) throw new EditRefused('Only headings and list items carry notes and callouts')
  labelColumn(doc, node)
  return node
}

/** Set the node's note: plain paragraphs under it. An empty text removes it. */
export function setNote(source: string, id: string, text: string): EditResult {
  const doc = parse(source)
  const node = owner(doc, id)
  const tidy = (value: string) => value.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)
    .map((p) => p.split('\n').map((l) => l.replace(/^[ \t]+/, '')).filter((l) => l !== '').join('\n'))
    .filter(Boolean)
  const paragraphs = tidy(text)
  if (paragraphs.join('\n\n') === tidy(noteText(doc, node)).join('\n\n')) return { text: source, id }
  try {
    return writeNote(source, id, paragraphs)
  } catch (error) {
    if (!(error instanceof EditRefused)) throw error
    // As typed it would become a list, heading, quote, fence or HTML block: escape it so it stays text.
    const escaped = paragraphs.map((p) => p.split('\n')
      .map((l) => escapeStart(l).replace(/^<(?![a-z][a-z0-9+.-]+:)(?=[!?/a-z])/i, '\\<')).join('\n'))
    return writeNote(source, id, escaped)
  }
}

function writeNote(source: string, id: string, paragraphs: string[]): EditResult {
  const doc = parse(source)
  const node = owner(doc, id)
  const { at, pad } = bodySlot(doc, node)
  const written = paragraphs.map((p) => p.split('\n').map((l) => pad + l + doc.eol))
  const lines = [...doc.lines]
  const old = node.notes
  if (old.length === written.length) {
    for (let n = old.length - 1; n >= 0; n--) lines.splice(old[n]![0], old[n]![1] - old[n]![0], ...written[n]!)
  } else {
    for (let n = old.length - 1; n > 0; n--) drop(lines, old[n]![0], old[n]![1])
    const block = written.flatMap((p, n) => (n ? [doc.eol, ...p] : p))
    if (old.length && block.length) lines.splice(old[0]![0], old[0]![1] - old[0]![0], ...block)
    else if (old.length) drop(lines, old[0]![0], old[0]![1])
    else if (block.length) paste(doc, lines, at, block, false, false)
  }
  const result = verify(doc, lines, shapeOf(doc.root, node))
  const after = parse(result.text)
  const trimmed = (value: string) => value.replace(/[ \t]+$/gm, '')
  const skip = (n: MapNode) => (n.id === id ? n.notes : [])
  if (trimmed(noteText(after, after.nodes.get(id)!)) !== trimmed(paragraphs.join('\n\n')) ||
      JSON.stringify(others(source, skip)) !== JSON.stringify(others(result.text, skip))) {
    throw new EditRefused('This note cannot be written without altering other content; edit it in the Markdown pane')
  }
  return result
}

/** Add (`index` null), change, or with `type` null remove one of the node's callouts. */
export function setCallout(source: string, id: string, index: number | null, type: CalloutType | null, text = ''): EditResult {
  const doc = parse(source)
  const node = owner(doc, id)
  if (type && !CALLOUT_TYPES.includes(type)) throw new EditRefused('Unknown callout type')
  const old = index === null ? null : node.callouts[index]
  if (index !== null && !old) throw new EditRefused('That callout no longer exists')
  const { at, pad } = bodySlot(doc, node)
  const indent = old ? leading(doc.lines[old.start]!) : pad
  const body = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '')
  const block = type
    ? [`> [!${type}]${old?.header ?? ''}`, ...(body ? body.split('\n').map((l) => (l ? `> ${l}` : '>')) : [])]
        .map((l) => indent + l + doc.eol)
    : []
  const lines = [...doc.lines]
  if (old && type) lines.splice(old.start, old.end - old.start, ...block)
  else if (old) drop(lines, old.start, old.end)
  else if (type) paste(doc, lines, at, block, false, false)
  const result = verify(doc, lines, shapeOf(doc.root, node))
  const after = parse(result.text)
  const got = after.nodes.get(id)!.callouts
  const position = index ?? node.callouts.length
  const written = type ? got[position] : null
  const at_ = (present: boolean) => (n: MapNode): [number, number][] =>
    present && n.id === id && n.callouts[position] ? [[n.callouts[position]!.start, n.callouts[position]!.end]] : []
  if (got.length !== node.callouts.length + (old ? (type ? 0 : -1) : type ? 1 : 0) ||
      (type && (written?.type !== type || written.text !== body)) ||
      JSON.stringify(others(source, at_(!!old))) !== JSON.stringify(others(result.text, at_(!!type)))) {
    throw new EditRefused('This callout cannot be written without altering other content; edit it in the Markdown pane')
  }
  return result
}
