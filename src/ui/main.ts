import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Annotation, Compartment, EditorState, Transaction } from '@codemirror/state'
import { EditorView, highlightActiveLine, keymap } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import * as ops from '../core/edit.ts'
import type { TextSize } from '../core/meta.ts'
import type { TextStyle } from '../core/typography.ts'
import * as d from '../core/diagram.ts'
import { dropTarget, foldToLevel, keyAction, navigate, SHORTCUTS, type DropBox, type DropMode } from '../core/keys.ts'
import { joinLabel, PRIORITIES, splitLabel } from '../core/markers.ts'
import { THEMES } from '../core/themes.ts'
import { mergeText, textChange } from '../core/merge.ts'
import { namedLayout, readOptions, type Layout, type MapOptions } from '../core/options.ts'
import { nodeAtLine, noteText, viewRoot, type Doc } from '../core/parse.ts'
import type { Placed, ViewNode } from '../core/layout.ts'
import { MindMap, type Chosen, type Extra, type Target } from './map.ts'
import { viewExtra, viewTree } from './view-tree.ts'
import { toHtml, toPng, toSvg } from './export.ts'
import { canvasSections, groupSections, linkSections, markerSections, menuSections, openMenu, textColorSections, textSizeSections, type Section } from './menu.ts'
import { drawBar, groupItems, linkItems, nodeItems, type BarItem } from './bar.ts'
import { popover } from './popover.ts'
import { searchBar } from './search.ts'
import { identity, viewStore, type View, type ViewState } from './view-state.ts'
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

let model: d.DiagramDoc
/** The document without the diagram blocks. */
let doc: Doc
let root: ViewNode
let extra: Extra
let options: MapOptions
let layoutChoice: ViewState['layout'] = null
let fitted = false
const folds = new Map<string, boolean>()
const map = new MindMap(stage)
const bar = $('bar')
// The toolbar floats over the top of the map.
map.topInset = 44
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
          const line = editor.state.doc.lineAt(editor.state.selection.main.head).number - 1
          const node = line >= model.floatLine ? nodeAtLine(model.float, line - model.floatLine) : nodeAtLine(doc, line)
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
  // Node ids are positions: a pick made before the file changed may mean other nodes now.
  map.marked.clear()
  stopLink()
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
const currentLayout = () => layoutChoice?.value ?? options.layout
/** A choice made while the file is read-only, else the file's, else the last one picked. */
let themeChoice: ViewState['theme'] = null
// Read once: an undone pick must not come back from what it just stored.
let remembered = localStorage.getItem('theme') || 'auto'
const currentTheme = () => themeChoice?.value ?? (options.theme || remembered)

function chooseTheme(id: string): void {
  localStorage.setItem('theme', id)
  if (id === 'auto') remembered = id
  themeChoice = null
  const line = id === 'auto' ? null : id
  // `auto` is the default, so it needs no line in the file.
  if (!session.readOnly) apply((s) => d.edit(s, '0', (part) => ops.setTheme(part, line)))
  // Read-only, or a frontmatter this cannot edit: still show the pick.
  if (session.readOnly || options.theme !== (line ?? '')) themeChoice = { value: id, over: options.theme }
  draw()
}

function draw(): void {
  clearTimeout(pending)
  model = d.readDiagram(text())
  doc = model.doc
  options = readOptions(doc.frontmatter)
  // The file has come to say something else since the pick was made: the file wins.
  if (layoutChoice && layoutChoice.over !== namedLayout(doc.frontmatter)) layoutChoice = null
  if (themeChoice && themeChoice.over !== options.theme) themeChoice = null
  const theme = currentTheme()
  stage.dataset.theme = theme
  stage.classList.toggle('map-dark',
    theme === 'neon' || (theme === 'auto' && document.documentElement.classList.contains('dark')))
  for (const button of document.querySelectorAll<HTMLElement>('[data-action^="theme-"]')) {
    button.setAttribute('aria-pressed', String(button.dataset.action === `theme-${theme}`))
  }
  root = viewTree(doc, options, folds, theme)
  extra = viewExtra(model, options, folds, theme)
  remember()
  if (mode() === 'markdown') return
  if (map.chosen && !(map.chosen.kind === 'link' ? model.data.links : model.data.groups).some((x) => x.id === map.chosen!.id)) {
    map.chosen = null
    map.selected = viewRoot(doc).id
  }
  map.render(root, currentLayout(), options.maxWidth, extra)
  if (!fitted) fitted = restoreView()
  // Undo, folding or an outside write can remove the selected node: keep the keyboard somewhere.
  let id = map.selected
  while (id && !find(id)) id = id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : null
  if (id !== map.selected && !map.chosen) map.select(id ?? viewRoot(doc).id)
  search?.refresh()
  updateBar()
  $('layout').textContent = currentLayout() === 'right' ? 'One-sided' : 'Two-sided'
}

// ---- What survives the tab being switched away ---------------------------------

const store = viewStore(localStorage)
const fileIdentity = () => {
  const top = viewRoot(doc)
  return identity(text(), options.title || top.text, top.children.map((child) => child.text))
}
/** The view the person left the map at; null while it is just fitted to the window. */
let kept: View | null = null
let moved = false
/** Fitting on our own is not something the person chose. */
let fitting = false
/** The map's last size on screen: a hidden tab has none. */
let shownSize = { w: 0, h: 0 }
let fileId = ''
let saveDue = 0

function snapshotView(): void {
  if (!moved) return
  const w = stage.clientWidth || shownSize.w
  const h = stage.clientHeight || shownSize.h
  if (!w || !h) return
  const { x, y, k } = map.view
  kept = { cx: (w / 2 - x) / k, cy: (h / 2 - y) / k, k }
  moved = false
}

function restoreView(): boolean {
  snapshotView()
  fitting = true
  const done = kept ? map.place(kept) : map.fit(false)
  fitting = false
  return done
}

function saveViewState(): void {
  clearTimeout(saveDue)
  saveDue = 0
  if (!fileId) return
  snapshotView()
  store.save(fileId, fileIdentity(), {
    mode: mode(), layout: layoutChoice, theme: themeChoice, remembered, folds: [...folds], view: kept
  })
}

/** Once per burst of changes, so a wheel gesture does not write on every event. */
function remember(): void {
  saveDue ||= window.setTimeout(saveViewState, 120)
}

map.onView = () => {
  if (fitting) return
  moved = true
  remember()
}
window.addEventListener('pagehide', saveViewState)
window.addEventListener('blur', saveViewState)
document.addEventListener('visibilitychange', saveViewState)

function loadViewState(): ViewState['mode'] {
  model = d.readDiagram(text())
  doc = model.doc
  options = readOptions(doc.frontmatter)
  const { id, state } = store.load(fileIdentity())
  fileId = id
  layoutChoice = state.layout ?? null
  themeChoice = state.theme ?? null
  remembered = state.remembered ?? remembered
  for (const [key, folded] of state.folds ?? []) folds.set(key, folded)
  kept = state.view ?? null
  const width = localStorage.getItem('source-width')
  if (width) app.style.setProperty('--source-width', width)
  return state.mode
}

function notify(message: string): void {
  toast.textContent = message
  toast.classList.add('show')
  window.setTimeout(() => toast.classList.remove('show'), 3200)
}

function select(id: string | null, scroll = true): void {
  map.select(id)
  const node = id ? model.nodes.get(id) : null
  if (!scroll || !node || node.type === 'root') return
  const start = node.start + (d.isFloating(node.id) ? model.floatLine : 0)
  const line = editor.state.doc.line(Math.min(start + 1, editor.state.doc.lines))
  editor.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) })
}

const find = (id: string): Placed | undefined => map.placed.find((p) => p.node.id === id)

/** Write one change to the Markdown and redraw. */
function commit(edit: (source: string) => ops.EditResult): ops.EditResult | null {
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
  map.marked.clear()
  replaceText(result.text, { annotations: [Transaction.userEvent.of('input.map')] })
  draw()
  return result
}

/** A panel or relationship edit; what it made or changed stays selected. */
function applyDiagram(kind: Chosen['kind'], edit: (source: string) => ops.EditResult): string | null {
  const result = commit(edit)
  if (result) {
    map.choose(result.id ? { kind, id: result.id } : null)
    if (!result.id) map.select(viewRoot(doc).id)
  }
  return result?.id ?? null
}

/** Run one node edit and select the result. */
function apply(edit: (source: string) => ops.EditResult): string | null {
  const result = commit(edit)
  if (!result) return null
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
let renaming: { id: string; from: string | null; initial: string; kind?: Chosen['kind'] } | null = null

/** Point the rename box at a spot given in map coordinates. */
function placeInput(x: number, y: number, width: number): void {
  const { x: dx, y: dy, k } = map.view
  input.style.left = `${Math.max(4, Math.min(stage.clientWidth - width - 4, x * k + dx))}px`
  input.style.top = `${y * k + dy}px`
  input.style.width = `${width}px`
  input.hidden = false
}

/** Edit a panel's title or a relationship's label. */
function renameChosen(): void {
  const chosen = map.chosen
  if (!chosen || session.readOnly) return
  let initial: string
  if (chosen.kind === 'group') {
    const rect = map.rectOf({ group: chosen.id })
    const group = model.data.groups.find((g) => g.id === chosen.id)
    if (!rect || !group) return
    initial = group.title
    placeInput(rect.x + 2, rect.y, 200)
  } else {
    const mid = map.midOf(chosen.id)
    const link = model.data.links.find((l) => l.id === chosen.id)
    if (!mid || !link) return
    initial = link.label
    placeInput(mid[0] - 90 / map.view.k, mid[1] - 14 / map.view.k, 180)
  }
  renaming = { id: chosen.id, from: null, initial, kind: chosen.kind }
  input.value = initial
  input.focus()
  input.select()
}

function startRename(id: string, from: string | null = null): boolean {
  const item = find(id)
  const node = model.nodes.get(id)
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
  if (input.value === active.initial) return active.kind ? null : active.id
  const value = input.value.trim()
  if (active.kind === 'link') applyDiagram('link', (s) => d.updateLink(s, active.id, { label: value }))
  else if (active.kind === 'group') applyDiagram('group', (s) => d.updateGroup(s, active.id, { title: value }))
  else return apply((s) => d.edit(s, active.id, (part, id) => ops.rename(part, id, input.value))) ?? active.id
  return null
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
  const node = id ? model.nodes.get(id) : null
  if (!id || !node || session.readOnly || (node.type !== 'heading' && node.type !== 'item')) return
  // The node may have moved while the editor was open, if the Markdown pane was edited.
  const save = (edit: (s: string) => ops.EditResult): boolean => {
    if (model.nodes.get(id)?.text !== node.text) {
      notify('The node changed; open the editor again')
      return false
    }
    return apply(edit) !== null
  }
  if (kind === 'note') {
    notePopover.open({
      title: 'Note',
      text: noteText(d.isFloating(id) ? model.float : doc, node),
      onRemove: node.notes.length ? () => save((s) => d.edit(s, id, (p, i) => ops.setNote(p, i, ''))) : null,
      onSave: (value) => save((s) => d.edit(s, id, (p, i) => ops.setNote(p, i, value)))
    })
  } else {
    const callout = node.callouts[index]
    const at = callout ? index : null
    notePopover.open({
      title: 'Callout',
      text: callout?.text ?? '',
      type: callout?.type ?? 'NOTE',
      onRemove: callout ? () => save((s) => d.edit(s, id, (p, i) => ops.setCallout(p, i, at, null))) : null,
      onSave: (value, type) => save((s) => d.edit(s, id, (p, i) => ops.setCallout(p, i, at, type, value)))
    })
  }
}

// ---- Search -------------------------------------------------------------------

search = searchBar($('search'), {
  find: (query) => [...searchNodes(doc, query), ...searchNodes(model.float, query)],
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
  // Beside a standalone node there is only empty canvas: its sibling is another one.
  if (target !== 'child' && d.isFloatingRoot(id)) {
    const rect = map.rectOf({ node: id })!
    return addFloating(rect.x, target === 'sibling' ? rect.y + rect.h + 24 : rect.y - rect.h - 24)
  }
  const make = { child: ops.addChild, sibling: ops.addSibling, 'sibling-above': ops.addSiblingBefore }[target]
  const next = apply((s) => d.edit(s, id!, make))
  if (next) startRename(next, id)
}

function addFloating(x: number, y: number): void {
  const before = map.selected
  const next = apply((s) => d.addFloating(s, x, y))
  // Escape undoes the new node, also when nothing was selected before.
  if (next) startRename(next, before ?? viewRoot(doc).id)
}

const withSelection = (edit: (s: string, id: string) => ops.EditResult) => () => {
  const id = map.selected
  if (id) apply((s) => d.edit(s, id, edit))
}

/** Moves that would take a standalone node out of being one. */
const unlessFloating = (act: (id: string) => ops.EditResult | null | void, childToo = false) => () => {
  const id = map.selected
  if (!id) return
  if (d.isFloatingRoot(id) || (childToo && d.isFloatingRoot(model.nodes.get(id)?.parent?.id ?? ''))) {
    notify('A standalone node is placed by dragging it')
  } else act(id)
}
/** Delete every picked node in one step: last first, so earlier positions stay valid. */
function removeMarked(): void {
  const order = (a: string, b: string) => b.localeCompare(a, 'en', { numeric: true })
  const ids = [...map.marked]
    .filter((id) => ![...map.marked].some((other) => id.startsWith(`${other}.`)))
    .sort(order)
  apply((s) => ({ text: ids.reduce((text, id) => d.edit(text, id, ops.remove).text, s), id: null }))
}

const structure = (edit: (s: string, id: string) => ops.EditResult, childToo = false) =>
  unlessFloating((id) => void apply((s) => d.edit(s, id, edit)), childToo)

// ---- Relationships and panels ---------------------------------------------------

/** Link mode: what the next relationship starts from, once picked. */
let linking: { from: Target | null } | null = null
const hint = $('hint')

const chosenTarget = (): Target | null =>
  map.chosen?.kind === 'group' ? { group: map.chosen.id } : map.selected ? { node: map.selected } : null

function startLink(from: Target | null = chosenTarget()): void {
  if (session.readOnly) return notify('This file is read-only')
  linking = { from }
  hint.textContent = from ? 'Click the node or panel to connect to · Esc cancels' : 'Click where the relationship starts · Esc cancels'
  hint.hidden = false
}

function stopLink(): void {
  linking = null
  hint.hidden = true
  map.preview(null)
}

function connect(from: Target, to: Target): void {
  applyDiagram('link', (s) => d.addLink(s, from, to))
}

const sameTarget = (a: Target | null, b: Target | null) => JSON.stringify(a) === JSON.stringify(b)

/** The nodes a panel command acts on. */
const picked = (): string[] =>
  map.marked.size ? [...map.marked] : map.selected ? [map.selected] : []

function group(branch = false): void {
  const ids = branch && map.selected ? [map.selected] : picked()
  applyDiagram('group', (s) => d.addGroup(s, ids, branch))
}

function deleteChosen(): void {
  const chosen = map.chosen
  if (!chosen) return
  applyDiagram(chosen.kind, (s) => (chosen.kind === 'group' ? d.ungroup(s, chosen.id) : d.removeLink(s, chosen.id)))
}

const actions: Record<string, () => void> = {
  child: () => add('child'),
  sibling: () => add('sibling'),
  'sibling-above': () => add('sibling-above'),
  parent: unlessFloating((id) => {
    const next = apply((s) => d.edit(s, id, ops.wrapParent))
    if (next) startRename(next, id)
  }),
  delete: () => (map.chosen ? deleteChosen() : map.marked.size ? removeMarked() : withSelection(ops.remove)()),
  up: structure((s, id) => ops.moveStep(s, id, -1)),
  down: structure((s, id) => ops.moveStep(s, id, 1)),
  indent: structure(ops.indentNode),
  outdent: structure(ops.outdentNode, true),
  check: withSelection(ops.toggleCheck),
  rename: () => (map.chosen ? renameChosen() : map.selected && startRename(map.selected)),
  'rename-item': () => renameChosen(),
  'delete-item': () => deleteChosen(),
  link: () => (linking ? stopLink() : startLink()),
  group: () => group(),
  'group-branch': () => group(true),
  'group-add': () => {
    const id = map.chosen?.id
    const ids = [...map.marked]
    if (id) applyDiagram('group', (s) => d.addToGroup(s, id, ids.length ? ids : map.selected ? [map.selected] : []))
  },
  'group-remove': () => {
    const id = map.chosen?.id
    const ids = [...map.marked]
    if (id) applyDiagram('group', (s) => d.removeFromGroup(s, id, ids))
  },
  floating: () => {
    const extent = map.extent()
    addFloating(extent.x + extent.width / 2 - 40, extent.y + extent.height + 16)
  },
  note: () => editBlock(map.selected, 'note'),
  search: () => {
    if (mode() === 'markdown') return
    finishRename()
    search?.open()
  },
  menu: () => map.selected && showMenu(map.selected),
  edit: () => {
    if (map.chosen) return renameChosen()
    if (map.selected && startRename(map.selected)) input.setSelectionRange(input.value.length, input.value.length)
  },
  callout: () => editBlock(map.selected, 'callout'),
  bold: withSelection((s, id) => ops.toggleTextStyle(s, id, 'bold')),
  italic: withSelection((s, id) => ops.toggleTextStyle(s, id, 'italic')),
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
    for (const float of extra.floats) visit(float.tree, 0)
    draw()
    map.fit()
  },
  'expand-all': () => {
    const visit = (node: ViewNode) => {
      folds.set(node.key, false)
      node.children.forEach(visit)
    }
    visit(root)
    for (const float of extra.floats) visit(float.tree)
    draw()
    map.fit()
  },
  layout: () => {
    layoutChoice = { value: currentLayout() === 'right' ? 'two-sided' : 'right', over: namedLayout(doc.frontmatter) }
    draw()
    map.fit()
  },
  fit: () => void map.fit(),
  'zoom-in': () => map.zoom(1.25),
  'zoom-out': () => map.zoom(0.8),
  help: () => (help.hidden = !help.hidden),
  'mode-split': () => chooseMode('split'),
  'mode-map': () => chooseMode('map'),
  'mode-markdown': () => chooseMode('markdown'),
  'export-svg': () => save('svg', 'image/svg+xml', async () => toSvg(map).svg),
  'export-html': () => save('html', 'text/html', async () => toHtml(map, root, currentLayout(), options.maxWidth, title(), extra)),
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

/** A new pane arrangement fits the map afresh. */
function chooseMode(next: Mode): void {
  kept = null
  moved = false
  setMode(next)
  remember()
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
    stopLink()
    map.mark([])
    if (map.chosen) map.choose(null)
    return
  }
  // With a panel or relationship selected, node editing keys must not reach a node.
  if (map.chosen) {
    if (action.startsWith('nav-')) {
      event.preventDefault()
      map.choose(null)
      return select(viewRoot(doc).id)
    }
    if (['type', 'child', 'sibling', 'sibling-above', 'parent', 'up', 'down', 'indent', 'outdent', 'check', 'note', 'callout', 'fold', 'menu', 'bold', 'italic'].includes(action) || action.startsWith('priority-')) {
      event.preventDefault()
      if (action === 'sibling') renameChosen()
      return
    }
  }
  if (action === 'type') {
    // Not prevented: the browser puts this key press into the box that now has focus.
    const node = map.selected ? model.nodes.get(map.selected) : null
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
  const node = model.nodes.get(id)
  if (!node) return closeMenu()
  if (!map.marked.has(id)) map.mark([])
  select(id)
  menuFor = id
  map.reveal(id)
  const item = find(id)
  const box = stage.getBoundingClientRect()
  const { x, y, k } = map.view
  const point = at ?? { x: box.left + (item ? item.x * k + x : 0), y: box.top + (item ? (item.y + item.node.h) * k + y : 0) }
  openMenu(menu, menuSections(node, !!item?.node.folded, session.readOnly), point.x, point.y)
}

/** The menu of a panel, a relationship, or the empty canvas. */
let canvasAt = { x: 0, y: 0 }
function showOtherMenu(target: Element, at: { x: number; y: number }): void {
  const chosen = chosenFrom(target)
  let sections: Section[]
  if (chosen) {
    // Read before selecting the panel: a single clicked node is what gets added or removed.
    const marked = picked()
    map.selected = null
    map.choose(chosen)
    map.mark(marked)
    const found = model.data.groups.find((g) => g.id === chosen.id)
    sections = chosen.kind === 'group'
      ? groupSections(found!, marked.length, session.readOnly)
      : linkSections(model.data.links.find((l) => l.id === chosen.id)!, session.readOnly)
  } else {
    canvasAt = toMap(at.x, at.y)
    sections = canvasSections(session.readOnly)
  }
  menuFor = ''
  openMenu(menu, sections, at.x, at.y)
}

map.svg.addEventListener('contextmenu', (event) => {
  event.preventDefault()
  // Touch times its own long press.
  if (lastPointer === 'touch') return
  finishRename()
  const id = nodeFrom(event.target as Element)
  if (id) showMenu(id, { x: event.clientX, y: event.clientY })
  else showOtherMenu(event.target as Element, { x: event.clientX, y: event.clientY })
})

const commands: Record<string, (s: string, id: string, value: string) => ops.EditResult> = {
  'merge-parent': (s, id) => d.mergeIntoParent(s, id),
  'merge-previous': (s, id) => d.mergeWithPrevious(s, id),
  number: (s, id) => d.edit(s, id, ops.numberChildren),
  unnumber: (s, id) => d.edit(s, id, ops.unnumberChildren),
  flag: (s, id, value) => d.edit(s, id, (p, i) => ops.setFlag(p, i, value || null)),
  icon: (s, id, value) => d.edit(s, id, (p, i) => ops.toggleIcon(p, i, value)),
  color: (s, id, value) => d.edit(s, id, (p, i) => ops.setColor(p, i, value || null)),
  type: (s, id, value) => d.edit(s, id, (p, i) => ops.toggleTextStyle(p, i, value as TextStyle)),
  fg: (s, id, value) => d.edit(s, id, (p, i) => ops.setTextColor(p, i, value || null)),
  // The normal size needs nothing written.
  size: (s, id, value) => d.edit(s, id, (p, i) => ops.setTextSize(p, i, value === 'md' ? null : (value as TextSize))),
  'clear-icons': (s, id) => d.edit(s, id, ops.clearIcons)
}

/** Menu commands on the selected panel or relationship. */
function chosenCommand(name: string, value: string): boolean {
  const chosen = map.chosen
  if (!chosen || !['tint', 'dir', 'style'].includes(name)) return false
  applyDiagram(chosen.kind, (s) => {
    if (chosen.kind === 'group') return d.updateGroup(s, chosen.id, { color: value })
    const patch = name === 'tint' ? { color: value } : name === 'dir' ? { dir: value as d.Direction } : { dashed: value === 'dashed' }
    return d.updateLink(s, chosen.id, patch)
  })
  return true
}

/** A button of the menu or the toolbar. `id`: the node it acts on, empty for none. */
function runCommand(command: string, id: string): void {
  const colon = command.indexOf(':')
  const name = colon < 0 ? command : command.slice(0, colon)
  const value = colon < 0 ? '' : command.slice(colon + 1)
  if (name === 'floating-here') return addFloating(canvasAt.x, canvasAt.y)
  if (chosenCommand(name, value)) return
  if (id) {
    const marked = [...map.marked]
    select(id)
    map.mark(marked)
  }
  const run = commands[name]
  if (run) apply((s) => run(s, id, value))
  else actions[name]!()
}

menu.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-command]')
  const id = menuFor
  if (!button || id === null) return
  closeMenu()
  runCommand(button.dataset.command!, id)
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

// ---- Toolbar over the selection -------------------------------------------------

function barItems(): BarItem[] | null {
  if (map.chosen) {
    const { kind, id } = map.chosen
    if (kind === 'link') {
      const link = model.data.links.find((l) => l.id === id)
      return link ? linkItems(link, session.readOnly) : null
    }
    const found = model.data.groups.find((g) => g.id === id)
    return found ? groupItems(found, session.readOnly) : null
  }
  const id = barTarget()
  const node = id ? model.nodes.get(id) : null
  return id && node ? nodeItems(node, map.marked.size, d.isFloatingRoot(id), id === viewRoot(doc).id, session.readOnly) : null
}

/** The node the toolbar shows and acts on: the only picked one, else the selected one. */
function barTarget(): string | null {
  const [first] = map.marked
  return map.marked.size === 1 ? first! : map.selected ?? first ?? null
}

/** Once per burst of selection changes. */
let barDue = false
function updateBar(): void {
  if (barDue) return
  barDue = true
  queueMicrotask(() => {
    barDue = false
    const scroll = bar.scrollLeft
    drawBar(bar, barItems())
    bar.scrollLeft = scroll
    // The connector follows the selection, so that a touch screen can reach it.
    const target = chosenTarget()
    map.showHandle(!session.readOnly && linkable(target) ? target : null)
  })
}
map.onSelection = updateBar

// Buttons must not take focus from the map or the rename box.
bar.addEventListener('mousedown', (event) => event.preventDefault())
bar.addEventListener('wheel', (event) => {
  event.preventDefault()
  bar.scrollLeft += event.deltaX || event.deltaY
}, { passive: false })
bar.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-command]')
  if (!button || button.disabled) return
  const command = button.dataset.command!
  finishRename()
  const picker = { markers: markerSections, 'text-color': textColorSections, 'text-size': textSizeSections }[command]
  if (picker) {
    const id = barTarget()
    const node = id ? model.nodes.get(id) : null
    if (!id || !node) return
    select(id)
    menuFor = id
    const at = button.getBoundingClientRect()
    return openMenu(menu, picker(node, session.readOnly), at.left, at.bottom + 4)
  }
  runCommand(command, map.chosen ? '' : barTarget() ?? '')
  // Editors that opened keep the focus; otherwise it goes back to the map.
  if (!renaming && menu.hidden && $('popover').hidden && $('search').hidden) stage.focus()
})

// ---- Pointer: select, pan, drag to move, merge, place or connect ------------------

interface Drag {
  kind: 'node' | 'pan' | 'marquee' | 'connect'
  id: string | null
  x: number
  y: number
  moved: boolean
  /** Connect: where the relationship starts. */
  from?: Target
  /** A standalone node being placed: its corner when picked up. */
  home?: { x: number; y: number }
}
let drag: Drag | null = null
let drop: { id: string; position: DropMode } | null = null
let pointer = { x: 0, y: 0 }
/** What the last press was on: pointer capture retargets the double-click. */
let pressed: { node: string | null; chosen: Chosen | null } | null = null
const marquee = $('marquee')
const mac = /Mac/.test(navigator.platform)

const nodeFrom = (target: Element | null) => target?.closest('.node')?.getAttribute('data-id') ?? null

function chosenFrom(target: Element | null): Chosen | null {
  const link = target?.closest('[data-link]')?.getAttribute('data-link')
  if (link) return { kind: 'link', id: link }
  const panel = target?.closest('[data-group]')?.getAttribute('data-group')
  return panel ? { kind: 'group', id: panel } : null
}

function targetFrom(element: Element | null): Target | null {
  const node = nodeFrom(element)
  if (node) return { node }
  const panel = element?.closest('[data-group]')?.getAttribute('data-group')
  return panel ? { group: panel } : null
}

function toMap(clientX: number, clientY: number): { x: number; y: number } {
  const box = map.svg.getBoundingClientRect()
  const { x, y, k } = map.view
  return { x: (clientX - box.left - x) / k, y: (clientY - box.top - y) / k }
}

/** Show the curve being made, snapped onto what is under the pointer. */
function aimLink(from: Target, x: number, y: number): Target | null {
  const under = targetFrom(document.elementFromPoint(x, y))
  const to = under && !sameTarget(under, from) ? under : null
  const at = toMap(x, y)
  map.preview(from, to ?? [at.x, at.y])
  return to
}

/** A finger or mouse going down on the map: choose what is under it, and say what dragging does. */
function press(target: Element, x: number, y: number, add: boolean, shift: boolean): Drag | null {
  const id = nodeFrom(target)
  const chosen = chosenFrom(target)
  pressed = { node: id, chosen }
  const start = { x, y, moved: false }
  if (target.closest('.handle, .handle-hit')) {
    const from = map.handleTarget
    return from ? { ...start, kind: 'connect', id: null, from } : null
  }
  if (linking) {
    const at = targetFrom(target)
    if (!at) stopLink()
    else if (!linking.from) startLink(at)
    else if (!sameTarget(linking.from, at)) {
      const from = linking.from
      stopLink()
      connect(from, at)
    }
    return null
  }
  if (id && add) {
    const marked = new Set(map.marked.size ? map.marked : map.selected ? [map.selected] : [])
    if (marked.has(id)) marked.delete(id)
    else marked.add(id)
    if (map.chosen) map.choose(null)
    select(id)
    map.mark(marked)
    return null
  }
  if (id) {
    if (!map.marked.has(id)) map.mark([])
    select(id)
    return nodeDrag(id, start)
  }
  // Shift+drag is always the marquee, also when it starts on a panel or a curve.
  if (chosen && !shift) {
    // The picked nodes stay picked, so they can be added to or removed from the panel.
    const marked = [...map.marked]
    map.selected = null
    map.select(null)
    map.choose(chosen)
    map.mark(marked)
  } else {
    if (!shift) map.mark([])
    if (map.chosen) map.choose(null)
  }
  return { ...start, kind: shift ? 'marquee' : 'pan', id: null }
}

function nodeDrag(id: string, start: { x: number; y: number; moved: boolean }): Drag {
  const rect = d.isFloatingRoot(id) ? map.rectOf({ node: id }) : null
  return { ...start, kind: 'node', id, home: rect ? { x: rect.x, y: rect.y } : undefined }
}

/** A click or tap on empty canvas lets go of the selection, which hides the toolbar. */
const deselect = () => {
  map.marked.clear()
  map.select(null)
  map.mark([])
}

/** The larger touch targets give way to a node under the same point. */
function aimed(event: PointerEvent): Element {
  const target = event.target as Element
  if (!target.matches('.handle-hit, .fold-hit')) return target
  return document.elementsFromPoint(event.clientX, event.clientY).find((e) => e.matches('.node .hit')) ?? target
}

// ---- Touch ----------------------------------------------------------------------

const LONG_PRESS = 500
/** How far a finger may wander and still be a tap or a long press. */
const SLOP = 8
/** Fingers on the map. */
const fingers = new Map<number, { x: number; y: number }>()
/** The one finger that is tapping, dragging or holding. */
let touch: { id: number; target: Element; x: number; y: number; timer: number; spent: boolean } | null = null
let lastTap: { at: number; x: number; y: number; on: string } | null = null
let lastPointer = 'mouse'

const two = () => [...fingers.values()].slice(0, 2) as [{ x: number; y: number }, { x: number; y: number }]

/** Give up whatever a finger or the mouse was in the middle of. */
function cancelDrag(): void {
  const redraw = drag?.kind === 'node' && !!drag.home && drag.moved
  drag = null
  clearDrop()
  marquee.hidden = true
  map.preview(null)
  if (redraw) draw()
}

function endHold(): void {
  clearTimeout(touch?.timer)
}

/** What a tap or hold is on, to tell a second tap on the same thing. */
const touched = (target: Element) => `${nodeFrom(target) ?? ''}|${JSON.stringify(chosenFrom(target))}`

function touchDown(event: PointerEvent): void {
  // The first finger of a gesture: nothing else can still be down.
  if (event.isPrimary) fingers.clear()
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  if (fingers.size > 1) {
    // Two fingers move the view; what one finger had started is dropped.
    endHold()
    touch = null
    lastTap = null
    cancelDrag()
    map.svg.setPointerCapture(event.pointerId)
    return
  }
  const target = aimed(event)
  if (target.closest('.fold, .fold-hit, .check, a, .callout, .note-badge')) return
  event.preventDefault()
  finishRename()
  closeMenu(false)
  stage.focus()
  map.hold()
  map.svg.setPointerCapture(event.pointerId)
  const { clientX: x, clientY: y } = event
  touch = { id: event.pointerId, target, x, y, spent: false, timer: window.setTimeout(() => hold(), LONG_PRESS) }
  const start = { x, y, moved: false }
  const id = nodeFrom(target)
  if (target.closest('.handle, .handle-hit')) {
    const from = map.handleTarget
    drag = from ? { ...start, kind: 'connect', id: null, from } : null
  } else if (id && !linking && !session.readOnly) drag = nodeDrag(id, start)
  else drag = { ...start, kind: 'pan', id: null }
}

/** A finger held still opens the menu where it is. */
function hold(): void {
  if (!touch || drag?.moved) return
  touch.spent = true
  drag = null
  if (linking) stopLink()
  const { target, x, y } = touch
  const id = nodeFrom(target)
  if (id) showMenu(id, { x, y })
  else showOtherMenu(target, { x, y })
}

function tap(target: Element, x: number, y: number): void {
  const on = touched(target)
  const again = lastTap && lastTap.on === on && performance.now() - lastTap.at < 350 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30
  lastTap = again ? null : { at: performance.now(), x, y, on }
  const wasLinking = !!linking
  const found = press(target, x, y, false, false)
  if (found?.kind === 'pan' && !chosenFrom(target) && !wasLinking) deselect()
  if (!again || wasLinking) return
  const id = nodeFrom(target)
  if (id) startRename(id)
  else if (chosenFrom(target)) renameChosen()
  else {
    const at = toMap(x, y)
    addFloating(at.x - 40, at.y - 12)
  }
}

map.svg.addEventListener('pointerdown', (event) => {
  lastPointer = event.pointerType
  if (event.pointerType === 'touch') return touchDown(event)
  const target = aimed(event)
  pressed = null
  // Ctrl+click opens the menu on macOS and must not start a drag.
  if (event.button !== 0 || (mac && event.ctrlKey) || target.closest('.fold, .fold-hit, .check, a, .callout, .note-badge')) return
  event.preventDefault()
  finishRename()
  stage.focus()
  map.hold()
  map.svg.setPointerCapture(event.pointerId)
  drag = press(target, event.clientX, event.clientY, event.shiftKey || event.metaKey || event.ctrlKey, event.shiftKey)
})

const DROP_LABELS: Record<DropMode, string> = {
  before: 'Before', child: 'Child', after: 'After', merge: 'Merge (Alt)'
}

function clearDrop(): void {
  drop = null
  dropLabel.hidden = true
  map.insertion(null)
  map.svg.querySelectorAll('.drop-child, .drop-before, .drop-after, .drop-merge').forEach((n) =>
    n.classList.remove('drop-child', 'drop-before', 'drop-after', 'drop-merge'))
}

/** Show what dropping here would do. Also run when Alt changes without the pointer moving. */
function aim(alt: boolean): void {
  clearDrop()
  if (!drag?.moved || drag.kind !== 'node' || drag.home || !drag.id || session.readOnly) return
  // The pointer is captured: outside the map, or over the toolbar on it, nothing is being aimed at.
  const area = stage.getBoundingClientRect()
  const { x: px, y: py } = pointer
  if (px < area.left || px > area.right || py < area.top || py > area.bottom || document.elementFromPoint(px, py)?.closest('#bar')) return
  const source = drag.id
  const at = toMap(pointer.x, pointer.y)
  const moving = (id: string) => id === source || id.startsWith(`${source}.`)
  // Over itself nothing moves.
  if (map.placed.some((p) => moving(p.node.id) && at.x >= p.x && at.x <= p.x + p.node.w && at.y >= p.y && at.y <= p.y + p.node.h)) return
  const centre = viewRoot(doc).id
  const type = model.nodes.get(source)?.type
  const boxes: DropBox[] = map.placed
    .filter((p) => !moving(p.node.id) && d.isFloating(p.node.id) === d.isFloating(source))
    .map((p) => ({
      id: p.node.id, parent: p.parent?.node.id ?? null, side: p.side, x: p.x, y: p.y, w: p.node.w, h: p.node.h,
      // A heading sits only beside headings, and nothing else beside one.
      sibling: p.node.id !== centre && !d.isFloatingRoot(p.node.id) && (model.nodes.get(p.node.id)?.type === 'heading') === (type === 'heading')
    }))
  const found = dropTarget(boxes, at.x, at.y, alt)
  if (!found) return
  const { id, position } = found
  drop = found
  map.svg.querySelector(`.node[data-id="${id}"]`)?.classList.add(`drop-${position}`)
  if (position === 'before' || position === 'after') map.insertion({ id, position })
  dropLabel.textContent = position === 'merge' ? DROP_LABELS.merge : `${DROP_LABELS[position]} · hold Alt to merge`
  dropLabel.hidden = false
  dropLabel.style.left = `${Math.min(pointer.x + 14, window.innerWidth - dropLabel.offsetWidth - 4)}px`
  dropLabel.style.top = `${Math.min(pointer.y + 16, window.innerHeight - dropLabel.offsetHeight - 4)}px`
}

/** Redraw with one standalone tree somewhere else, without writing it yet. */
function preplace(id: string, x: number, y: number): void {
  const index = Number(id.slice(id.lastIndexOf('.') + 1))
  const floats = extra.floats.map((f, n) => (n === index ? { ...f, x, y } : f))
  map.render(root, currentLayout(), options.maxWidth, { ...extra, floats }, true)
}

function drawMarquee(from: Drag, x: number, y: number): void {
  const box = stage.getBoundingClientRect()
  Object.assign(marquee.style, {
    left: `${Math.min(from.x, x) - box.left}px`,
    top: `${Math.min(from.y, y) - box.top}px`,
    width: `${Math.abs(x - from.x)}px`,
    height: `${Math.abs(y - from.y)}px`
  })
  marquee.hidden = false
}

map.svg.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'touch') {
    const finger = fingers.get(event.pointerId)
    if (!finger) return
    if (fingers.size > 1) {
      const [a0, b0] = two().map((p) => ({ ...p }))
      finger.x = event.clientX
      finger.y = event.clientY
      const [a1, b1] = two()
      const spread = Math.hypot(a0!.x - b0!.x, a0!.y - b0!.y)
      const mid = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 }
      map.pinch(spread ? Math.hypot(a1.x - b1.x, a1.y - b1.y) / spread : 1, mid.x, mid.y,
        mid.x - (a0!.x + b0!.x) / 2, mid.y - (a0!.y + b0!.y) / 2)
      return
    }
    finger.x = event.clientX
    finger.y = event.clientY
    if (touch?.spent || (touch && event.pointerId !== touch.id)) return
    if (drag && !drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < SLOP) return
      endHold()
      lastTap = null
      // Dragging a node selects it, as a mouse press does.
      if (drag.kind === 'node') {
        if (!map.marked.has(drag.id!)) map.mark([])
        select(drag.id)
      }
    }
  }
  if (!drag) {
    if (linking?.from) aimLink(linking.from, event.clientX, event.clientY)
    // The connector follows the hovered node or panel, else the selection.
    const under = event.target as Element
    if (!under.closest('.handle') && !session.readOnly) {
      const found = targetFrom(under)
      map.showHandle(found && linkable(found) ? found : linkable(chosenTarget()) ? chosenTarget() : null)
    }
    return
  }
  const dx = event.clientX - drag.x
  const dy = event.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 5) return
  drag.moved = true
  if (drag.kind === 'pan') {
    map.pan(dx, dy)
    drag.x = event.clientX
    drag.y = event.clientY
  } else if (drag.kind === 'marquee') drawMarquee(drag, event.clientX, event.clientY)
  else if (drag.kind === 'connect') aimLink(drag.from!, event.clientX, event.clientY)
  else if (drag.home && !session.readOnly) preplace(drag.id!, drag.home.x + dx / map.view.k, drag.home.y + dy / map.view.k)
  else {
    pointer = { x: event.clientX, y: event.clientY }
    aim(event.altKey)
  }
})

/** Only headings and list items (and panels) can carry a relationship. */
function linkable(target: Target | null): boolean {
  if (!target) return false
  if ('group' in target) return true
  const type = model.nodes.get(target.node)?.type
  return type === 'heading' || type === 'item'
}

const altChanged = (event: KeyboardEvent) => {
  if (event.key !== 'Alt' || !drag?.moved) return
  event.preventDefault()
  aim(event.type === 'keydown')
}
window.addEventListener('keydown', altChanged)
window.addEventListener('keyup', altChanged)

map.svg.addEventListener('pointerup', (event) => {
  if (event.pointerType === 'touch') {
    if (!fingers.delete(event.pointerId)) return
    if (fingers.size) {
      // One finger of a pinch stays down: it pans on from where it is, and is no tap.
      const [rest] = two()
      drag = fingers.size === 1 ? { kind: 'pan', id: null, x: rest.x, y: rest.y, moved: true } : drag
      return
    }
    const finger = touch
    touch = null
    clearTimeout(finger?.timer)
    if (finger?.spent) return
    if (finger && !drag?.moved) {
      const connecting = drag?.kind === 'connect' ? drag.from : undefined
      drag = null
      if (connecting) startLink(connecting)
      else tap(finger.target, event.clientX, event.clientY)
      return
    }
  }
  const from = drag
  if (from?.moved && from.kind === 'node') {
    pointer = { x: event.clientX, y: event.clientY }
    aim(event.altKey)
  }
  const to = drop
  drag = null
  clearDrop()
  marquee.hidden = true
  if (!from) return
  if (from.kind === 'connect') {
    const target = from.moved ? aimLink(from.from!, event.clientX, event.clientY) : null
    map.preview(null)
    if (target) connect(from.from!, target)
    else if (!from.moved) startLink(from.from!)
    return
  }
  if (!from.moved) {
    // A plain click on empty canvas (not one that was part of link mode).
    if (from.kind === 'pan' && pressed && !pressed.node && !pressed.chosen) deselect()
    return
  }
  if (from.kind === 'marquee') {
    const a = toMap(from.x, from.y)
    const b = toMap(event.clientX, event.clientY)
    const inside = map.placed.filter((p) => p.x < Math.max(a.x, b.x) && p.x + p.node.w > Math.min(a.x, b.x) &&
      p.y < Math.max(a.y, b.y) && p.y + p.node.h > Math.min(a.y, b.y) && linkable({ node: p.node.id }))
    map.mark([...map.marked, ...inside.map((p) => p.node.id)])
    return
  }
  if (from.kind !== 'node' || !from.id) return
  if (from.home) {
    const x = from.home.x + (event.clientX - from.x) / map.view.k
    const y = from.home.y + (event.clientY - from.y) / map.view.k
    if (apply((s) => d.moveFloating(s, from.id!, x, y)) === null) draw()
    return
  }
  if (!to) return
  const { id, position } = to
  apply((s) => (position === 'merge' ? d.merge(s, from.id!, id) : d.editPair(s, from.id!, id, (p, a, b) => ops.move(p, a, b, position))))
})
map.svg.addEventListener('pointercancel', (event) => {
  fingers.delete(event.pointerId)
  if (touch?.id === event.pointerId) {
    endHold()
    touch = null
  }
  cancelDrag()
})

map.svg.addEventListener('dblclick', (event) => {
  // Touch counts its own double taps.
  if (lastPointer === 'touch' || !pressed || !$('popover').hidden || linking || event.shiftKey || event.metaKey || event.ctrlKey) return
  // Pointer capture retargets the event, so go by what the press was on.
  if (pressed.node) {
    if (map.selected) startRename(map.selected)
  } else if (pressed.chosen) renameChosen()
  else {
    const at = toMap(event.clientX, event.clientY)
    addFloating(at.x - 40, at.y - 12)
  }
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
  if (target.closest('.check')) apply((s) => d.edit(s, id, ops.toggleCheck))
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
  localStorage.setItem('source-width', `${share}%`)
})

let sized = stage.clientWidth
new ResizeObserver(() => {
  if (stage.clientWidth) shownSize = { w: stage.clientWidth, h: stage.clientHeight }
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
const savedMode = loadViewState()
setMode(savedMode ?? (localStorage.getItem('mode') as Mode | null) ?? 'split')
draw()
// Math fonts load on first use; measure again with them.
document.fonts.addEventListener('loadingdone', () => {
  map.clearSizes()
  fitted = false
  draw()
  map.settle()
})
