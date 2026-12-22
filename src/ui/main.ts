import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Annotation, Compartment, EditorState, Transaction } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import * as ops from '../core/edit.ts'
import { mergeText, textChange } from '../core/merge.ts'
import { readOptions, type Layout, type MapOptions } from '../core/options.ts'
import { nodeAtLine, parse, viewRoot, type Doc } from '../core/parse.ts'
import type { Placed, ViewNode } from '../core/layout.ts'
import { MindMap } from './map.ts'
import { viewTree } from './view-tree.ts'
import { toHtml, toPng, toSvg } from './export.ts'

type Mode = 'split' | 'map' | 'markdown'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const app = $('app')
const stage = $('stage')
const toast = $('toast')
const input = $<HTMLInputElement>('rename')
const help = $('help')

if (!orca.document) throw new Error('this page runs as a custom editor')
const session = await orca.document.session<string>({ merge: mergeText })

let doc: Doc
let root: ViewNode
let options: MapOptions
let layoutChoice: Layout | null = null
let fitted = false
const folds = new Map<string, boolean>()
const map = new MindMap(stage)

/** Marks changes that came from Orca, so they are not sent back. */
const outside = Annotation.define<boolean>()
const readOnly = new Compartment()
const highlight = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--orca-primary)', fontWeight: '600' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], textDecoration: 'underline' },
  { tag: [tags.meta, tags.comment, tags.processingInstruction], color: 'var(--orca-muted-foreground)' }
])

// Keep the file's own newlines: CodeMirror holds "\n" and `text()` restores them.
let eol = /\r\n/.test(session.value) ? '\r\n' : '\n'
const normal = (text: string) => text.replace(/\r\n?/g, '\n')
const text = () => editor.state.doc.toString().replaceAll('\n', eol)

const editor = new EditorView({
  parent: $('source'),
  state: EditorState.create({
    doc: normal(session.value),
    extensions: [
      history(),
      keymap.of([indentWithTab, ...historyKeymap, ...defaultKeymap]),
      markdown(),
      syntaxHighlighting(highlight),
      highlightActiveLine(),
      EditorView.lineWrapping,
      readOnly.of([EditorState.readOnly.of(session.readOnly), EditorView.editable.of(!session.readOnly)]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          if (!update.transactions.some((t) => t.annotation(outside))) session.change(text())
          schedule()
        } else if (update.selectionSet && editor.hasFocus && doc) {
          const node = nodeAtLine(doc, editor.state.doc.lineAt(editor.state.selection.main.head).number - 1)
          select(node.id, false)
          map.reveal(node.id)
        }
      })
    ]
  })
})

function replaceText(next: string, extra: { annotations?: any[] } = {}): void {
  const change = textChange(editor.state.doc.toString(), normal(next))
  editor.dispatch({ changes: change, ...extra })
}

session.onReplace((value) => {
  if (/\r\n/.test(value)) eol = '\r\n'
  else if (/\n/.test(value)) eol = '\n'
  replaceText(value, { annotations: [outside.of(true), Transaction.addToHistory.of(false)] })
  cancelRename()
  draw()
})

let pending = 0
function schedule(): void {
  clearTimeout(pending)
  pending = window.setTimeout(draw, 120)
}

const mode = () => (app.dataset.mode ?? 'split') as Mode
const currentLayout = () => layoutChoice ?? options.layout

function draw(): void {
  clearTimeout(pending)
  doc = parse(text())
  options = readOptions(doc.frontmatter)
  root = viewTree(doc, options, folds)
  if (mode() === 'markdown') return
  map.render(root, currentLayout(), options.maxWidth)
  if (!fitted) fitted = map.fit()
  $('layout').textContent = currentLayout() === 'right' ? 'One-sided' : 'Two-sided'
}

function notify(message: string): void {
  toast.textContent = message
  toast.classList.add('show')
  window.setTimeout(() => toast.classList.remove('show'), 3200)
}

function select(id: string | null, scroll = true): void {
  map.select(id)
  const node = id ? doc.nodes.get(id) : null
  if (!scroll || !node || node.type === 'root') return
  const line = editor.state.doc.line(Math.min(node.start + 1, editor.state.doc.lines))
  editor.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) })
}

const find = (id: string): Placed | undefined => map.placed.find((p) => p.node.id === id)

/** Run one map edit: write it to the Markdown, redraw, and select the result. */
function apply(edit: (source: string) => ops.EditResult): string | null {
  if (session.readOnly) {
    notify('This file is read-only')
    return null
  }
  let result: ops.EditResult
  try {
    result = edit(text())
  } catch (error) {
    if (!(error instanceof ops.EditRefused)) throw error
    notify(error.message)
    return null
  }
  replaceText(result.text, { annotations: [Transaction.userEvent.of('input.map')] })
  draw()
  if (result.id) {
    unfold(result.id)
    select(result.id)
    map.reveal(result.id)
  }
  return result.id
}

function unfold(id: string): void {
  const parts = id.split('.')
  let changed = false
  for (let n = 1; n < parts.length; n++) {
    const item = find(parts.slice(0, n).join('.'))
    if (item?.node.folded) {
      folds.set(item.node.key, false)
      changed = true
      draw()
    }
  }
  if (changed) draw()
}

map.onFold = (node) => {
  folds.set(node.key, !node.folded)
  draw()
}

// ---- Rename -----------------------------------------------------------------

let renaming: { id: string; added: boolean; initial: string } | null = null

function startRename(id: string, added = false): void {
  const item = find(id)
  const node = doc.nodes.get(id)
  if (!item || !node || session.readOnly) return
  if (node.type !== 'heading' && node.type !== 'item') {
    notify('Edit this block in the Markdown pane')
    return
  }
  const { x, y, k } = map.view
  const width = Math.max(200, item.node.w * k + 24)
  const box = stage.getBoundingClientRect()
  input.style.left = `${Math.max(4, Math.min(box.width - width - 4, item.x * k + x))}px`
  input.style.top = `${item.y * k + y}px`
  input.style.width = `${width}px`
  input.value = node.text
  input.hidden = false
  renaming = { id, added, initial: node.text }
  input.focus()
  input.select()
}

function finishRename(): string | null {
  const active = renaming
  if (!active) return null
  renaming = null
  input.hidden = true
  if (input.value === active.initial) return active.id
  return apply((s) => ops.rename(s, active.id, input.value)) ?? active.id
}

function cancelRename(): void {
  renaming = null
  input.hidden = true
}

input.addEventListener('keydown', (event) => {
  event.stopPropagation()
  // Input methods (Vietnamese, Chinese, Japanese…) use Enter to accept a composition.
  if (event.isComposing) return
  if (event.key === 'Enter') {
    event.preventDefault()
    finishRename()
    stage.focus()
  } else if (event.key === 'Tab') {
    event.preventDefault()
    const id = finishRename()
    if (id) add('child', id)
  } else if (event.key === 'Escape') {
    const added = renaming?.added
    cancelRename()
    if (added) undo(editor)
    stage.focus()
  }
})
input.addEventListener('blur', () => finishRename())

// ---- Operations ---------------------------------------------------------------

function add(kind: 'child' | 'sibling', id = map.selected): void {
  if (!id) id = viewRoot(doc).id
  const target = id === viewRoot(doc).id ? 'child' : kind
  const next = apply((s) => (target === 'child' ? ops.addChild(s, id!) : ops.addSibling(s, id!)))
  if (next) startRename(next, true)
}

const withSelection = (edit: (s: string, id: string) => ops.EditResult) => () => {
  const id = map.selected
  if (id) apply((s) => edit(s, id))
}

const actions: Record<string, () => void> = {
  child: () => add('child'),
  sibling: () => add('sibling'),
  delete: withSelection(ops.remove),
  up: withSelection((s, id) => ops.moveStep(s, id, -1)),
  down: withSelection((s, id) => ops.moveStep(s, id, 1)),
  indent: withSelection(ops.indentNode),
  outdent: withSelection(ops.outdentNode),
  check: withSelection(ops.toggleCheck),
  rename: () => map.selected && startRename(map.selected),
  undo: () => { undo(editor); draw() },
  redo: () => { redo(editor); draw() },
  fold: () => {
    const item = map.selected ? find(map.selected) : undefined
    if (item?.node.children.length) map.onFold(item.node)
  },
  'fold-all': () => {
    const visit = (node: ViewNode, depth: number) => {
      if (depth > 0 && node.children.length) folds.set(node.key, true)
      node.children.forEach((c) => visit(c, depth + 1))
    }
    visit(root, 0)
    draw()
    map.fit()
  },
  'expand-all': () => {
    const visit = (node: ViewNode) => {
      folds.set(node.key, false)
      node.children.forEach(visit)
    }
    visit(root)
    draw()
    map.fit()
  },
  layout: () => {
    layoutChoice = currentLayout() === 'right' ? 'two-sided' : 'right'
    draw()
    map.fit()
  },
  fit: () => void map.fit(),
  'zoom-in': () => map.zoom(1.25),
  'zoom-out': () => map.zoom(0.8),
  help: () => (help.hidden = !help.hidden),
  'mode-split': () => setMode('split'),
  'mode-map': () => setMode('map'),
  'mode-markdown': () => setMode('markdown'),
  'export-svg': () => save('svg', 'image/svg+xml', async () => toSvg(map).svg),
  'export-html': () => save('html', 'text/html', async () => toHtml(map, root, currentLayout(), options.maxWidth, title())),
  'export-png': () => save('png', 'image/png', () => toPng(map))
}

const title = () => options.title || doc.nodes.get(viewRoot(doc).id)?.text || 'mindmap'

async function save(extension: string, mimeType: string, make: () => Promise<string | ArrayBuffer>): Promise<void> {
  if (!orca.files) return notify('Saving files needs the Orca desktop app')
  if (mode() === 'markdown') return notify('Show the map to export it')
  try {
    const made = await make()
    const data = typeof made === 'string' ? (new TextEncoder().encode(made).buffer as ArrayBuffer) : made
    const name = title().replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'mindmap'
    const { status } = await orca.files.saveAs({ suggestedName: `${name}.${extension}`, mimeType, data })
    if (status === 'saved') notify(`Saved ${extension.toUpperCase()}`)
  } catch (error) {
    notify(`Export failed: ${(error as Error).message}`)
  }
}

function setMode(next: Mode): void {
  app.dataset.mode = next
  localStorage.setItem('mode', next)
  for (const button of document.querySelectorAll<HTMLElement>('[data-action^="mode-"]')) {
    button.setAttribute('aria-pressed', String(button.dataset.action === `mode-${next}`))
  }
  editor.requestMeasure()
  fitted = false
  requestAnimationFrame(draw)
}

$('toolbar').addEventListener('mousedown', (event) => event.preventDefault())
document.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLElement>('[data-action]')
  if (!button) return
  // Toolbar buttons keep focus in the rename box, so commit it before acting.
  finishRename()
  actions[button.dataset.action!]!()
  button.closest('details')?.removeAttribute('open')
})

// ---- Keyboard -----------------------------------------------------------------

function navigate(key: string): void {
  const item = map.selected ? find(map.selected) : undefined
  let next: Placed | undefined
  if (!item) next = map.placed[0]
  else if (key === 'ArrowUp' || key === 'ArrowDown') {
    const peers = map.placed
      .filter((p) => p.side === item.side && p.parent && item.parent && depth(p) === depth(item))
      .sort((a, b) => a.y - b.y)
    next = peers[peers.indexOf(item) + (key === 'ArrowUp' ? -1 : 1)]
  } else {
    const direction = key === 'ArrowRight' ? 1 : -1
    next = item.side === direction || item.side === 0
      ? map.placed.find((p) => p.parent === item && p.side === direction)
      : item.parent ?? undefined
  }
  if (next) {
    select(next.node.id)
    map.reveal(next.node.id)
  }
}
const depth = (p: Placed): number => (p.parent ? depth(p.parent) + 1 : 0)

stage.addEventListener('keydown', (event) => {
  const mod = event.metaKey || event.ctrlKey
  const key = event.key
  let action: string | undefined
  if (mod && key.toLowerCase() === 'z') action = event.shiftKey ? 'redo' : 'undo'
  else if (mod && key.toLowerCase() === 'y') action = 'redo'
  else if (mod) return
  else if (event.altKey) {
    // "Deeper" points away from the centre, so it flips on the left side.
    const left = find(map.selected ?? '')?.side === -1
    if (key === 'ArrowUp') action = 'up'
    else if (key === 'ArrowDown') action = 'down'
    else if (key === 'ArrowRight') action = left ? 'outdent' : 'indent'
    else if (key === 'ArrowLeft') action = left ? 'indent' : 'outdent'
  } else if (key.startsWith('Arrow')) {
    event.preventDefault()
    return navigate(key)
  } else {
    action = ({
      Tab: 'child', Enter: 'sibling', F2: 'rename', Delete: 'delete', Backspace: 'delete', ' ': 'fold',
      x: 'check', f: 'fit', '?': 'help', '+': 'zoom-in', '=': 'zoom-in', '-': 'zoom-out'
    } as Record<string, string>)[key]
    if (key === 'Escape') help.hidden = true
  }
  if (!action) return
  event.preventDefault()
  actions[action]!()
  if (!renaming) stage.focus()
})

// ---- Pointer: select, pan, drag to move ----------------------------------------

interface Drag { id: string | null; x: number; y: number; moved: boolean }
let drag: Drag | null = null
let drop: { id: string; position: ops.DropPosition } | null = null

const nodeFrom = (target: Element | null) => target?.closest('.node')?.getAttribute('data-id') ?? null

map.svg.addEventListener('pointerdown', (event) => {
  const target = event.target as Element
  if (event.button !== 0 || target.closest('.fold, .check, a')) return
  event.preventDefault()
  finishRename()
  stage.focus()
  const id = nodeFrom(target)
  if (id) select(id)
  drag = { id, x: event.clientX, y: event.clientY, moved: false }
  map.svg.setPointerCapture(event.pointerId)
})

function clearDrop(): void {
  drop = null
  map.svg.querySelectorAll('.drop-child, .drop-before, .drop-after').forEach((n) =>
    n.classList.remove('drop-child', 'drop-before', 'drop-after'))
}

map.svg.addEventListener('pointermove', (event) => {
  if (!drag) return
  const dx = event.clientX - drag.x
  const dy = event.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 5) return
  drag.moved = true
  if (!drag.id) {
    map.pan(dx, dy)
    drag.x = event.clientX
    drag.y = event.clientY
    return
  }
  clearDrop()
  const over = document.elementFromPoint(event.clientX, event.clientY)?.closest('.node')
  const id = over?.getAttribute('data-id')
  if (!over || !id || id === drag.id || id.startsWith(`${drag.id}.`) || session.readOnly) return
  const box = over.querySelector('.hit')!.getBoundingClientRect()
  const at = (event.clientY - box.top) / box.height
  const position = id === viewRoot(doc).id ? 'child' : at < 0.28 ? 'before' : at > 0.72 ? 'after' : 'child'
  drop = { id, position }
  over.classList.add(`drop-${position}`)
})

map.svg.addEventListener('pointerup', () => {
  const from = drag
  const to = drop
  drag = null
  clearDrop()
  if (from?.moved && from.id && to) apply((s) => ops.move(s, from.id!, to.id, to.position))
})
map.svg.addEventListener('pointercancel', () => {
  drag = null
  clearDrop()
})

map.svg.addEventListener('dblclick', () => {
  // Pointer capture retargets the event, so use the selection the first click made.
  if (map.selected) startRename(map.selected)
})

stage.addEventListener('click', (event) => {
  const target = event.target as Element
  const link = target.closest('a')
  if (link) {
    event.preventDefault()
    const href = link.getAttribute('href') ?? ''
    if (/^(https?|mailto):/i.test(href)) void orca.shell?.openExternal(href)
    else notify('Only web and mail links open from the map')
    return
  }
  const id = target.closest('.check') && nodeFrom(target)
  if (id) apply((s) => ops.toggleCheck(s, id))
})

// ---- Splitter and start --------------------------------------------------------

const splitter = $('splitter')
splitter.addEventListener('pointerdown', (event) => splitter.setPointerCapture(event.pointerId))
splitter.addEventListener('pointermove', (event) => {
  if (!splitter.hasPointerCapture(event.pointerId)) return
  const share = Math.min(75, Math.max(15, (event.clientX / window.innerWidth) * 100))
  app.style.setProperty('--source-width', `${share}%`)
})

let sized = stage.clientWidth
new ResizeObserver(() => {
  if (!sized || !fitted) {
    fitted = false
    draw()
  }
  sized = stage.clientWidth
}).observe(stage)

$('readonly').hidden = !session.readOnly
setMode((localStorage.getItem('mode') as Mode | null) ?? 'split')
draw()
// Math fonts load on first use; measure again with them.
document.fonts.addEventListener('loadingdone', () => {
  map.clearSizes()
  fitted = false
  draw()
})
