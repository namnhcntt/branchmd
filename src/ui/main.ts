import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Annotation, Compartment, EditorState, Transaction } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import * as ops from '../core/edit.ts'
import { dropMode, foldToLevel, keyAction, navigate, SHORTCUTS, type DropMode } from '../core/keys.ts'
import { joinLabel, PRIORITIES, splitLabel } from '../core/markers.ts'
import { THEMES } from '../core/themes.ts'
import { mergeText, textChange } from '../core/merge.ts'
import { readOptions, type Layout, type MapOptions } from '../core/options.ts'
import { nodeAtLine, noteText, parse, viewRoot, type Doc } from '../core/parse.ts'
import type { Placed, ViewNode } from '../core/layout.ts'
import { MindMap } from './map.ts'
import { viewTree } from './view-tree.ts'
import { toHtml, toPng, toSvg } from './export.ts'
import { menuSections, openMenu } from './menu.ts'
import { popover } from './popover.ts'
import { searchBar } from './search.ts'
import { searchNodes } from '../core/search.ts'

type Mode = 'split' | 'map' | 'markdown'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const app = $('app')
const stage = $('stage')
const toast = $('toast')
const input = $<HTMLInputElement>('rename')
const help = $('help')
const menu = $('menu')
const dropLabel = $('drop-label')

if (!orca.document) throw new Error('this page runs as a custom editor')
const session = await orca.document.session<string>({ merge: mergeText })

let doc: Doc
let root: ViewNode
let options: MapOptions
let layoutChoice: Layout | null = null
let fitted = false
const folds = new Map<string, boolean>()
const map = new MindMap(stage)
let search: ReturnType<typeof searchBar> | undefined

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
  const wasRenaming = !!renaming
  cancelRename()
  if (wasRenaming && document.hasFocus()) stage.focus()
  notePopover.close()
  draw()
})

let pending = 0
function schedule(): void {
  clearTimeout(pending)
  pending = window.setTimeout(draw, 120)
}

const mode = () => (app.dataset.mode ?? 'split') as Mode
const currentLayout = () => layoutChoice ?? options.layout
/** A choice made while the file is read-only, else the file's, else the last one picked. */
let themeChoice: string | null = null
// Read once: an undone pick must not come back from what it just stored.
let remembered = localStorage.getItem('theme') || 'auto'
const currentTheme = () => themeChoice ?? (options.theme || remembered)

function chooseTheme(id: string): void {
  localStorage.setItem('theme', id)
  if (id === 'auto') remembered = id
  themeChoice = null
  const line = id === 'auto' ? null : id
  // `auto` is the default, so it needs no line in the file.
  if (!session.readOnly) apply((s) => ops.setTheme(s, line))
  // Read-only, or a frontmatter this cannot edit: still show the pick.
  if (session.readOnly || options.theme !== (line ?? '')) themeChoice = id
  draw()
}

function draw(): void {
  clearTimeout(pending)
  doc = parse(text())
  options = readOptions(doc.frontmatter)
  const theme = currentTheme()
  stage.dataset.theme = theme
  stage.classList.toggle('map-dark',
    theme === 'neon' || (theme === 'auto' && document.documentElement.classList.contains('dark')))
  for (const button of document.querySelectorAll<HTMLElement>('[data-action^="theme-"]')) {
    button.setAttribute('aria-pressed', String(button.dataset.action === `theme-${theme}`))
  }
  root = viewTree(doc, options, folds, theme)
  if (mode() === 'markdown') return
  map.render(root, currentLayout(), options.maxWidth)
  if (!fitted) fitted = map.fit(false)
  // Undo, folding or an outside write can remove the selected node: keep the keyboard somewhere.
  let id = map.selected
  while (id && !find(id)) id = id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : null
  if (id !== map.selected) map.select(id ?? viewRoot(doc).id)
  search?.refresh()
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

/** `from`: for a node just added, what was selected before, to go back to on Escape. */
let renaming: { id: string; from: string | null; initial: string } | null = null

function startRename(id: string, from: string | null = null): boolean {
  const item = find(id)
  const node = doc.nodes.get(id)
  if (!item || !node || session.readOnly) return false
  if (node.type !== 'heading' && node.type !== 'item') {
    notify('Edit this block in the Markdown pane')
    return false
  }
  const { x, y, k } = map.view
  const width = Math.max(200, item.node.w * k + 24)
  const box = stage.getBoundingClientRect()
  input.style.left = `${Math.max(4, Math.min(box.width - width - 4, item.x * k + x))}px`
  // Callouts sit above the label; the box belongs over the label.
  const cards = map.svg.querySelector(`.node[data-id="${id}"] .callouts`)
  const above = cards ? (cards as HTMLElement).offsetHeight + 16 : 0
  input.style.top = `${(item.y + above) * k + y}px`
  input.style.width = `${width}px`
  input.value = node.text
  input.hidden = false
  renaming = { id, from, initial: node.text }
  input.focus()
  input.select()
  return true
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
    const from = renaming?.from
    cancelRename()
    if (from) {
      undo(editor)
      draw()
      select(from)
    }
    stage.focus()
  }
})
input.addEventListener('blur', () => finishRename())

// ---- Notes and callouts -------------------------------------------------------

const notePopover = popover($('popover'), () => stage.focus())

/** Open the editor for a node's note, or for its callout number `index`. */
function editBlock(id: string | null, kind: 'note' | 'callout', index = 0): void {
  const node = id ? doc.nodes.get(id) : null
  if (!id || !node || session.readOnly || (node.type !== 'heading' && node.type !== 'item')) return
  // The node may have moved while the editor was open, if the Markdown pane was edited.
  const save = (edit: (s: string) => ops.EditResult): boolean => {
    if (doc.nodes.get(id)?.text !== node.text) {
      notify('The node changed; open the editor again')
      return false
    }
    return apply(edit) !== null
  }
  if (kind === 'note') {
    notePopover.open({
      title: 'Note',
      text: noteText(doc, node),
      onRemove: node.notes.length ? () => save((s) => ops.setNote(s, id, '')) : null,
      onSave: (value) => save((s) => ops.setNote(s, id, value))
    })
  } else {
    const callout = node.callouts[index]
    const at = callout ? index : null
    notePopover.open({
      title: 'Callout',
      text: callout?.text ?? '',
      type: callout?.type ?? 'NOTE',
      onRemove: callout ? () => save((s) => ops.setCallout(s, id, at, null)) : null,
      onSave: (value, type) => save((s) => ops.setCallout(s, id, at, type, value))
    })
  }
}

// ---- Search -------------------------------------------------------------------

search = searchBar($('search'), {
  find: (query) => searchNodes(doc, query),
  show(ids, active, reveal) {
    map.highlight(ids, active)
    if (!reveal || !active) return
    unfold(active)
    select(active)
    map.center(active)
  },
  done: () => stage.focus()
})
window.addEventListener('keydown', (event) => {
  // The map handles its own keys; this catches the shortcut from the toolbar or an unfocused page.
  const target = event.target as Element
  if (target.closest('#stage, #source, #popover, #menu')) return
  if (keyAction(event) === 'search') {
    event.preventDefault()
    actions.search!()
  }
})

// ---- Operations ---------------------------------------------------------------

function add(kind: 'child' | 'sibling' | 'sibling-above', id = map.selected): void {
  if (!id) id = viewRoot(doc).id
  const target = id === viewRoot(doc).id ? 'child' : kind
  const make = { child: ops.addChild, sibling: ops.addSibling, 'sibling-above': ops.addSiblingBefore }[target]
  const next = apply((s) => make(s, id!))
  if (next) startRename(next, id)
}

const withSelection = (edit: (s: string, id: string) => ops.EditResult) => () => {
  const id = map.selected
  if (id) apply((s) => edit(s, id))
}

const actions: Record<string, () => void> = {
  child: () => add('child'),
  sibling: () => add('sibling'),
  'sibling-above': () => add('sibling-above'),
  parent: () => {
    const id = map.selected
    const next = id && apply((s) => ops.wrapParent(s, id))
    if (id && next) startRename(next, id)
  },
  delete: withSelection(ops.remove),
  up: withSelection((s, id) => ops.moveStep(s, id, -1)),
  down: withSelection((s, id) => ops.moveStep(s, id, 1)),
  indent: withSelection(ops.indentNode),
  outdent: withSelection(ops.outdentNode),
  check: withSelection(ops.toggleCheck),
  rename: () => map.selected && startRename(map.selected),
  note: () => editBlock(map.selected, 'note'),
  search: () => {
    if (mode() === 'markdown') return
    finishRename()
    search?.open()
  },
  menu: () => map.selected && showMenu(map.selected),
  edit: () => {
    if (map.selected && startRename(map.selected)) input.setSelectionRange(input.value.length, input.value.length)
  },
  callout: () => editBlock(map.selected, 'callout'),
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

function goTo(key: string): void {
  const next = navigate(map.placed, map.selected, key)
  if (next) {
    select(next.node.id)
    map.reveal(next.node.id)
  }
}

function showLevel(level: number): void {
  for (const [key, folded] of foldToLevel(root, level)) folds.set(key, folded)
  draw()
  map.fit()
}

stage.addEventListener('keydown', (event) => {
  if (event.isComposing || (event.target as Element).closest('input, textarea, select, button')) return
  const action = keyAction(event, find(map.selected ?? '')?.side === -1)
  if (!action) return
  if (action === 'escape') {
    help.hidden = true
    return
  }
  if (action === 'type') {
    // Not prevented: the browser puts this key press into the box that now has focus.
    const node = map.selected ? doc.nodes.get(map.selected) : null
    if (node && startRename(node.id)) {
      // The new title keeps the node's flag, icons and number; the key lands after them.
      const prefix = joinLabel({ ...splitLabel(node.text, node.type === 'heading'), rest: '' })
      input.value = prefix && `${prefix} `
      input.setSelectionRange(input.value.length, input.value.length)
    }
    return
  }
  event.preventDefault()
  if (action.startsWith('nav-')) return goTo(action.slice(4))
  if (action.startsWith('level-')) showLevel(Number(action.slice(6)))
  else if (action.startsWith('priority-')) {
    withSelection((s, id) => ops.toggleIcon(s, id, PRIORITIES[Number(action.slice(9)) - 1]!))()
  } else actions[action]!()
  // Editors that opened keep the focus; otherwise it stays on the map.
  if (!renaming && menu.hidden && $('popover').hidden && $('search').hidden) stage.focus()
})

// ---- Context menu ---------------------------------------------------------------

let menuFor: string | null = null

function closeMenu(focus = true): void {
  if (menu.hidden) return
  menu.hidden = true
  menuFor = null
  if (focus) stage.focus()
}

/** Open the node's menu at the pointer, or beside the node when asked from the keyboard. */
function showMenu(id: string, at?: { x: number; y: number }): void {
  const node = doc.nodes.get(id)
  if (!node) return closeMenu()
  select(id)
  menuFor = id
  map.reveal(id)
  const item = find(id)
  const box = stage.getBoundingClientRect()
  const { x, y, k } = map.view
  const point = at ?? { x: box.left + (item ? item.x * k + x : 0), y: box.top + (item ? (item.y + item.node.h) * k + y : 0) }
  openMenu(menu, menuSections(node, !!item?.node.folded, session.readOnly), point.x, point.y)
}

map.svg.addEventListener('contextmenu', (event) => {
  event.preventDefault()
  finishRename()
  const id = nodeFrom(event.target as Element)
  if (id) showMenu(id, { x: event.clientX, y: event.clientY })
  else closeMenu()
})

const commands: Record<string, (s: string, id: string, value: string) => ops.EditResult> = {
  'merge-parent': ops.mergeIntoParent,
  'merge-previous': ops.mergeWithPrevious,
  number: ops.numberChildren,
  unnumber: ops.unnumberChildren,
  flag: (s, id, value) => ops.setFlag(s, id, value || null),
  icon: ops.toggleIcon,
  color: (s, id, value) => ops.setColor(s, id, value || null),
  'clear-icons': ops.clearIcons
}

menu.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-command]')
  const id = menuFor
  if (!button || !id) return
  const [name, value = ''] = button.dataset.command!.split(':')
  closeMenu()
  select(id)
  const command = commands[name!]
  if (command) apply((s) => command(s, id, value))
  else actions[name!]!()
})
menu.addEventListener('keydown', (event) => {
  event.stopPropagation()
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    closeMenu()
  } else if (event.key.startsWith('Arrow')) {
    event.preventDefault()
    const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    buttons[(at + step + buttons.length) % buttons.length]?.focus()
  }
})
menu.addEventListener('contextmenu', (event) => event.preventDefault())
document.addEventListener('pointerdown', (event) => {
  if (!menu.contains(event.target as Node)) closeMenu(false)
}, true)
// Never pull focus back from the rest of Orca; take it up again when the person returns.
window.addEventListener('blur', () => closeMenu(false))
window.addEventListener('focus', () => {
  if (document.activeElement === document.body) stage.focus()
})
window.addEventListener('resize', () => closeMenu())
map.svg.addEventListener('wheel', () => closeMenu(), { passive: true })

// ---- Pointer: select, pan, drag to move or merge --------------------------------

interface Drag { id: string | null; x: number; y: number; moved: boolean }
let drag: Drag | null = null
let drop: { id: string; position: DropMode } | null = null
let pointer = { x: 0, y: 0 }

const nodeFrom = (target: Element | null) => target?.closest('.node')?.getAttribute('data-id') ?? null

map.svg.addEventListener('pointerdown', (event) => {
  const target = event.target as Element
  // Ctrl+click opens the menu on macOS and must not start a drag.
  if (event.button !== 0 || event.ctrlKey || target.closest('.fold, .check, a, .callout, .note-badge')) return
  event.preventDefault()
  finishRename()
  stage.focus()
  const id = nodeFrom(target)
  if (id) select(id)
  drag = { id, x: event.clientX, y: event.clientY, moved: false }
  map.svg.setPointerCapture(event.pointerId)
})

const DROP_LABELS: Record<DropMode, string> = {
  before: 'Before', child: 'Child', after: 'After', merge: 'Merge (Alt)'
}

function clearDrop(): void {
  drop = null
  dropLabel.hidden = true
  map.svg.querySelectorAll('.drop-child, .drop-before, .drop-after, .drop-merge').forEach((n) =>
    n.classList.remove('drop-child', 'drop-before', 'drop-after', 'drop-merge'))
}

/** Show what dropping here would do. Also run when Alt changes without the pointer moving. */
function aim(alt: boolean): void {
  clearDrop()
  if (!drag?.moved || !drag.id || session.readOnly) return
  const over = document.elementFromPoint(pointer.x, pointer.y)?.closest('.node')
  const id = over?.getAttribute('data-id')
  if (!over || !id || id === drag.id || id.startsWith(`${drag.id}.`)) return
  const box = over.querySelector('.hit')!.getBoundingClientRect()
  const position = dropMode((pointer.y - box.top) / box.height, alt, id === viewRoot(doc).id)
  drop = { id, position }
  over.classList.add(`drop-${position}`)
  dropLabel.textContent = position === 'merge' ? DROP_LABELS.merge : `${DROP_LABELS[position]} · hold Alt to merge`
  dropLabel.hidden = false
  dropLabel.style.left = `${Math.min(pointer.x + 14, window.innerWidth - dropLabel.offsetWidth - 4)}px`
  dropLabel.style.top = `${Math.min(pointer.y + 16, window.innerHeight - dropLabel.offsetHeight - 4)}px`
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
  pointer = { x: event.clientX, y: event.clientY }
  aim(event.altKey)
})

const altChanged = (event: KeyboardEvent) => {
  if (event.key !== 'Alt' || !drag?.moved) return
  event.preventDefault()
  aim(event.type === 'keydown')
}
window.addEventListener('keydown', altChanged)
window.addEventListener('keyup', altChanged)

map.svg.addEventListener('pointerup', (event) => {
  if (drag?.moved && drag.id) {
    pointer = { x: event.clientX, y: event.clientY }
    aim(event.altKey)
  }
  const from = drag
  const to = drop
  drag = null
  clearDrop()
  if (!from?.moved || !from.id || !to) return
  const { id, position } = to
  apply((s) => (position === 'merge' ? ops.merge(s, from.id!, id) : ops.move(s, from.id!, id, position)))
})
map.svg.addEventListener('pointercancel', () => {
  drag = null
  clearDrop()
})

map.svg.addEventListener('dblclick', () => {
  // Pointer capture retargets the event, so use the selection the first click made.
  if (map.selected && $('popover').hidden) startRename(map.selected)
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
  const id = nodeFrom(target)
  if (!id) return
  const card = target.closest<HTMLElement>('.callout')
  if (target.closest('.check')) apply((s) => ops.toggleCheck(s, id))
  else if (card || target.closest('.note-badge')) {
    select(id)
    editBlock(id, card ? 'callout' : 'note', Number(card?.dataset.callout ?? 0))
  }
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
new MutationObserver(() => draw()).observe(document.documentElement, { attributeFilter: ['class'] })
for (const theme of THEMES) {
  const button = $('themes').appendChild(document.createElement('button'))
  button.dataset.action = `theme-${theme.id}`
  button.textContent = theme.name
  const dots = button.appendChild(document.createElement('span'))
  dots.className = 'dots'
  for (const color of theme.palette.slice(0, 4)) {
    dots.appendChild(document.createElement('span')).style.background = color
  }
  actions[`theme-${theme.id}`] = () => chooseTheme(theme.id)
}
for (const [keys, does] of SHORTCUTS) {
  const row = $('shortcuts').appendChild(document.createElement('tr'))
  for (const cell of [keys, does]) row.appendChild(document.createElement('td')).textContent = cell
}
setMode((localStorage.getItem('mode') as Mode | null) ?? 'split')
draw()
// Math fonts load on first use; measure again with them.
document.fonts.addEventListener('loadingdone', () => {
  map.clearSizes()
  fitted = false
  draw()
  map.settle()
})
