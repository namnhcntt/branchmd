import { blockMd } from './md.ts'
import { splitMeta, type TextSize } from './meta.ts'

export type NodeType = 'root' | 'heading' | 'item' | 'code' | 'table' | 'math'

export const CALLOUT_TYPES = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] as const
export type CalloutType = (typeof CALLOUT_TYPES)[number]

/** A `> [!TYPE]` blockquote: lines `[start, end)`, the rest of its first line, and its unquoted body. */
export interface Callout {
  start: number
  end: number
  type: CalloutType
  /** Obsidian's fold sign and title, kept as written. */
  header: string
  text: string
}

export interface MapNode {
  /** Position in the tree ("0.2.1"); stable across edits that do not reorder. */
  id: string
  type: NodeType
  /** Heading level 1-6; 0 for everything else. */
  level: number
  /** First source line of the node, and the line after its whole subtree (trailing blanks excluded). */
  start: number
  end: number
  /** Lines holding the node's own label. */
  textStart: number
  textEnd: number
  /** Label as raw Markdown (code/table/math: the whole block). */
  text: string
  checked: boolean | null
  /** The branch colour written after the label, which `text` leaves out. */
  color: string | null
  fg: string | null
  size: TextSize | null
  /** The stable id and standalone position, also written after the label. */
  uid: string | null
  pos: [number, number] | null
  /** Line ranges of the plain paragraphs under the node, other than its label. */
  notes: [number, number][]
  callouts: Callout[]
  /** Columns before the list marker or block, and before an item's content. */
  indent: number
  contentCol: number
  marker: string
  children: MapNode[]
  parent: MapNode | null
}

export interface Doc {
  lines: string[]
  eol: string
  frontmatter: string
  bodyStart: number
  root: MapNode
  nodes: Map<string, MapNode>
}

export const ITEM_PREFIX = /^([ \t]*)([-*+]|\d{1,9}[.)])(?=[ \t]|\r?\n|$)([ \t]*)(\[[ xX]\](?=[ \t]|\r?\n|$)[ \t]*)?/

export const splitLines = (text: string): string[] => text.split(/(?<=\n|\r(?!\n))/).filter((l) => l !== '')
export const chomp = (line: string): string => line.replace(/\r?\n$|\r$/, '')
export const isBlank = (line: string | undefined): boolean => line !== undefined && /^[ \t]*\r?\n?$/.test(line)

export function columns(whitespace: string): number {
  let col = 0
  for (const ch of whitespace) {
    col = ch === '\t' ? col + 4 - (col % 4) : col + 1
  }
  return col
}
export const leading = (line: string): string => /^[ \t]*/.exec(line)![0]

function frontmatterEnd(lines: string[]): number {
  if (!lines.length || !/^---[ \t]*$/.test(chomp(lines[0]!).replace(/^\uFEFF/, ''))) {
    return 0
  }
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)[ \t]*$/.test(chomp(lines[i]!))) {
      return i + 1
    }
  }
  return 0
}

function makeNode(type: NodeType, start: number, end: number, parent: MapNode | null): MapNode {
  return {
    id: '', type, level: 0, start, end, textStart: start, textEnd: end, text: '', checked: null, color: null, fg: null, size: null, uid: null, pos: null, notes: [], callouts: [],
    indent: 0, contentCol: 0, marker: '', children: [], parent
  }
}

export function parse(source: string): Doc {
  const lines = splitLines(source)
  const eol = /\r\n/.test(source) ? '\r\n' : '\n'
  const bodyStart = frontmatterEnd(lines)
  const body = lines.slice(bodyStart).join('').replace(/^\uFEFF/, '')
  const tokens = blockMd.parse(body, {})

  const root = makeNode('root', bodyStart, lines.length, null)
  const headings: MapNode[] = []
  const items: MapNode[] = []
  let quoted = 0
  const container = () => items[items.length - 1] ?? headings[headings.length - 1] ?? root
  const trimEnd = (start: number, end: number) => {
    while (end > start + 1 && isBlank(lines[end - 1])) end--
    return end
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.type === 'blockquote_open') {
      if (!quoted && token.map) {
        const start = token.map[0] + bodyStart
        const callout = readCallout(lines, start, trimEnd(start, token.map[1] + bodyStart))
        if (callout) container().callouts.push(callout)
      }
      quoted++
    }
    if (token.type === 'blockquote_close') quoted--
    if (token.type === 'list_item_close' && !quoted) items.pop()
    if (quoted || !token.map) continue
    const start = token.map[0] + bodyStart
    const end = trimEnd(start, token.map[1] + bodyStart)

    if (token.type === 'paragraph_open') {
      const owner = container()
      // Inside an item, the first paragraph is its label.
      const label = owner.type === 'item' && start <= owner.textStart
      if (!label) owner.notes.push([start, end])
    } else if (token.type === 'heading_open' && !items.length) {
      const level = Number(token.tag.slice(1))
      while (headings.length && headings[headings.length - 1]!.level >= level) {
        const closed = headings.pop()!
        closed.end = trimEnd(closed.start, start)
      }
      const node = makeNode('heading', start, lines.length, container())
      node.level = level
      node.textEnd = end
      node.text = tokens[i + 1]!.content.replace(/\s*\n\s*/g, ' ')
      node.parent!.children.push(node)
      headings.push(node)
    } else if (token.type === 'list_item_open') {
      const node = makeNode('item', start, end, container())
      const match = ITEM_PREFIX.exec(chomp(lines[start]!).replace(/^\uFEFF/, ''))
      if (match) {
        node.indent = columns(match[1]!)
        node.marker = match[2]!
        const gap = match[3]!.length >= 1 && match[3]!.length <= 4 ? match[3]!.length : 1
        node.contentCol = node.indent + node.marker.length + gap
        node.checked = match[4] ? /x/i.test(match[4]) : null
      }
      const first = tokens[i + 1]
      const inline = tokens[i + 2]
      if (first && (first.type === 'paragraph_open' || first.type === 'heading_open') && inline?.map) {
        node.textStart = inline.map[0] + bodyStart
        node.textEnd = inline.map[1] + bodyStart
        node.text = inline.content.replace(/^\[[ xX]\]([ \t]+|$)/, '').replace(/\s*\n\s*/g, ' ')
      } else {
        node.textEnd = start + 1
      }
      node.parent!.children.push(node)
      items.push(node)
    } else if (
      token.type === 'fence' || token.type === 'code_block' ||
      token.type === 'table_open' || token.type === 'math_block'
    ) {
      const type = token.type === 'table_open' ? 'table' : token.type === 'math_block' ? 'math' : 'code'
      const node = makeNode(type, start, end, container())
      // A block opening on the marker line ("- ```js") belongs to the item and cannot move alone.
      if (node.parent!.type === 'item' && node.parent!.start === start) continue
      node.indent = columns(leading(lines[start]!))
      node.text = lines.slice(start, end).join('')
      node.parent!.children.push(node)
    }
  }
  for (const heading of headings) heading.end = trimEnd(heading.start, lines.length)

  const nodes = new Map<string, MapNode>()
  const index = (node: MapNode, id: string) => {
    if (node.type === 'heading' || node.type === 'item') {
      const meta = splitMeta(node.text)
      node.text = meta.text
      node.color = meta.color
      node.fg = meta.fg
      node.size = meta.size
      node.uid = meta.uid
      node.pos = meta.pos
    }
    node.id = id
    nodes.set(id, node)
    node.children.forEach((child, n) => index(child, `${id}.${n}`))
  }
  index(root, '0')
  return { lines, eol, frontmatter: lines.slice(0, bodyStart).join(''), bodyStart, root, nodes }
}

function readCallout(lines: string[], start: number, end: number): Callout | null {
  const unquote = (line: string) => chomp(line).replace(/^[ \t]*>[ \t]?/, '')
  // A quote that opens on a list marker line stays part of the label.
  const first = /^[ \t]*>/.test(lines[start]!) ? /^\[!(\w+)\](.*)$/.exec(unquote(lines[start]!).trim()) : null
  const type = CALLOUT_TYPES.find((t) => t === first?.[1]!.toUpperCase())
  if (!type) return null
  return { start, end, type, header: first![2]!, text: lines.slice(start + 1, end).map(unquote).join('\n').trimEnd() }
}

/** A node's note as the person edits it: its paragraphs without their indentation. */
export function noteText(doc: Doc, node: MapNode): string {
  return node.notes
    .map(([start, end]) => doc.lines.slice(start, end).map((l) => chomp(l).replace(/^[ \t]+/, '')).join('\n'))
    .join('\n\n')
}

/** The node drawn in the centre: a document's only top-level node stands for the document. */
export function viewRoot(doc: Doc): MapNode {
  const only = doc.root.children.length === 1 ? doc.root.children[0]! : null
  return only && (only.type === 'heading' || only.type === 'item') ? only : doc.root
}

/** The deepest node whose lines contain `line`. */
export function nodeAtLine(doc: Doc, line: number): MapNode {
  let node = doc.root
  for (;;) {
    const next = node.children.find((c) => line >= c.start && line < c.end)
    if (!next) return node
    node = next
  }
}
