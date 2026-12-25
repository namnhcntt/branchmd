import type { Placed, ViewNode } from './layout.ts'

export interface KeyInput {
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export const SHORTCUTS: [string, string][] = [
  ['Arrows', 'Select'],
  ['Any character', 'Retype the title (Enter saves, Esc restores)'],
  ['Space / F2 / double-click', 'Edit the title'],
  ['Ctrl/Cmd+Enter, Insert, Tab', 'Add child'],
  ['Enter / Shift+Enter', 'Add sibling below / above'],
  ['Ctrl/Cmd+Shift+Enter or Insert', 'Add parent'],
  ['Delete / Backspace', 'Delete node and subtree'],
  ['Ctrl/Cmd+T', 'Note (Ctrl/Cmd+Enter saves, Esc cancels)'],
  ['Ctrl/Cmd+Shift+K or Ctrl+Alt+C', 'Callout'],
  ['Shift+F10, Menu key, Ctrl/Cmd+. or Ctrl/Cmd+Shift+M', 'Node menu (arrows, Enter, Esc)'],
  ['Ctrl/Cmd+F', 'Search (Enter / Shift+Enter: next / previous, Esc: close)'],
  ['Alt+↑ / Alt+↓', 'Move up / down'],
  ['Alt+← / Alt+→', 'Outdent / indent (mirrored on the left side)'],
  ['Ctrl/Cmd+/', 'Fold / unfold'],
  ['Alt+Shift+0, Alt+Shift+1…5', 'Fold to level 1, expand to level 1…5'],
  ['Ctrl/Cmd+Shift+1…5', 'Toggle priority 1️⃣…5️⃣'],
  ['Ctrl/Cmd+Shift+X', 'Toggle checkbox'],
  ['Ctrl/Cmd+B / I', 'Bold / italic'],
  ['Right-click', 'Menu for a node, panel, relationship or the canvas'],
  ['Ctrl/Cmd+L, or drag the dot', 'Add a relationship'],
  ['Shift/Cmd+click, Shift+drag', 'Pick several nodes'],
  ['Ctrl/Cmd+G', 'Group picked nodes in a panel'],
  ['Double-click empty space', 'Add a standalone node'],
  ['Drag / Alt+drag', 'Move / merge'],
  ['Ctrl/Cmd+Z, +Shift+Z, Ctrl+Y', 'Undo / redo'],
  ['Ctrl/Cmd+0, Ctrl/Cmd+= / −', 'Fit, zoom'],
  ['F1 or Ctrl/Cmd+Shift+/', 'This help']
]

/** The map action a key press asks for. `left`: the selected node is left of the root. */
export function keyAction(event: KeyInput, left = false): string | undefined {
  const mod = event.ctrlKey || event.metaKey
  const { key, code, altKey, shiftKey } = event
  // Modifiers change `key` ("!" or an Option glyph), so digits are read from the physical key.
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code)?.[1]
  if (altKey && shiftKey && !mod) {
    return digit !== undefined && Number(digit) <= 5 ? `level-${Math.max(1, Number(digit))}` : undefined
  }
  if (mod) {
    if (altKey) return event.ctrlKey && code === 'KeyC' ? 'callout' : undefined
    if (key === 'Enter' || key === 'Insert') return shiftKey ? 'parent' : key === 'Enter' ? 'child' : undefined
    if (shiftKey && digit !== undefined && Number(digit) >= 1 && Number(digit) <= 5) return `priority-${digit}`
    // By physical key, so that layouts which move or shift these letters still work.
    const letter = /^Key([A-Z])$/.exec(code)?.[1]?.toLowerCase() ?? key.toLowerCase()
    if (key.toLowerCase() === 'z') return shiftKey ? 'redo' : 'undo'
    if (key.toLowerCase() === 'y') return 'redo'
    if (key === '/' || code === 'Slash') return shiftKey ? 'help' : 'fold'
    if (shiftKey && letter === 'k') return 'callout'
    if (shiftKey && letter === 'm') return 'menu'
    if (shiftKey && letter === 'x') return 'check'
    if (!shiftKey && letter === 't') return 'note'
    if (!shiftKey && letter === 'b') return 'bold'
    if (!shiftKey && letter === 'i') return 'italic'
    if (!shiftKey && letter === 'l') return 'link'
    if (!shiftKey && letter === 'g') return 'group'
    if (!shiftKey && letter === 'f') return 'search'
    if (!shiftKey && key === '.') return 'menu'
    if (digit === '0' && !shiftKey) return 'fit'
    if (key === '=' || key === '+') return 'zoom-in'
    if (key === '-') return 'zoom-out'
    return undefined
  }
  if (altKey) {
    // "Deeper" points away from the centre, so it flips on the left side.
    if (key === 'ArrowUp') return 'up'
    if (key === 'ArrowDown') return 'down'
    if (key === 'ArrowRight') return left ? 'outdent' : 'indent'
    if (key === 'ArrowLeft') return left ? 'indent' : 'outdent'
    return undefined
  }
  if (key.startsWith('Arrow')) return `nav-${key}`
  if (key === 'Enter') return shiftKey ? 'sibling-above' : 'sibling'
  if (key === 'Tab') return shiftKey ? undefined : 'child'
  if (key === 'F10') return shiftKey ? 'menu' : undefined
  const named = ({
    Insert: 'child', F2: 'rename', F1: 'help', ContextMenu: 'menu', Delete: 'delete', Backspace: 'delete',
    ' ': 'edit', Escape: 'escape'
  } as Record<string, string>)[key]
  // Every other printable character starts retyping the title.
  return named ?? ([...key].length === 1 ? 'type' : undefined)
}

const depth = (p: Placed): number => (p.parent ? depth(p.parent) + 1 : 0)

/** The node an arrow key selects. */
export function navigate(placed: Placed[], selected: string | null, key: string): Placed | undefined {
  const item = placed.find((p) => p.node.id === selected)
  if (!item) return placed[0]
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const peers = placed
      .filter((p) => p.side === item.side && p.parent && item.parent && depth(p) === depth(item))
      .sort((a, b) => a.y - b.y)
    return peers[peers.indexOf(item) + (key === 'ArrowUp' ? -1 : 1)]
  }
  const direction = key === 'ArrowRight' ? 1 : -1
  return item.side === direction || item.side === 0
    ? placed.find((p) => p.parent === item && p.side === direction)
    : item.parent ?? undefined
}

/** Fold choices that show the tree down to `level` below the centre. */
export function foldToLevel(root: ViewNode, level: number): Map<string, boolean> {
  const folds = new Map<string, boolean>()
  const visit = (node: ViewNode, depth: number) => {
    folds.set(node.key, depth >= level && node.children.length > 0)
    node.children.forEach((child) => visit(child, depth + 1))
  }
  visit(root, 0)
  return folds
}

export type DropMode = 'before' | 'child' | 'after' | 'merge'

/** What dropping does: `at` is the pointer's height within the target, 0 to 1. */
export function dropMode(at: number, alt: boolean, centre: boolean): DropMode {
  if (alt) return 'merge'
  return centre ? 'child' : at < 0.33 ? 'before' : at > 0.67 ? 'after' : 'child'
}

/** A node that can be dropped on or beside, in map coordinates. */
export interface DropBox {
  id: string
  parent: string | null
  side: number
  x: number
  y: number
  w: number
  h: number
  /** Whether what is dragged may become its sibling; the centre takes children only. */
  sibling: boolean
}

/** How far above the first or below the last sibling still counts, and how far beside the column. */
const EDGE = 16
const BESIDE = 24

/** Where a drop at `x, y` goes: on a node, or else into the space between two siblings. */
export function dropTarget(boxes: DropBox[], x: number, y: number, alt: boolean): { id: string; position: DropMode } | null {
  const on = boxes.find((b) => x >= b.x - 2 && x <= b.x + b.w + 2 && y >= b.y - 1 && y <= b.y + b.h + 1)
  if (on) return { id: on.id, position: dropMode((y - on.y) / on.h, alt, !on.sibling) }
  if (alt) return null
  const families = new Map<string, DropBox[]>()
  for (const box of boxes) {
    if (!box.sibling) continue
    const key = `${box.parent}|${box.side}`
    families.set(key, [...(families.get(key) ?? []), box])
  }
  let best: { id: string; position: DropMode } | null = null
  let nearest = Infinity
  for (const family of families.values()) {
    family.sort((a, b) => a.y - b.y)
    for (let i = 0; i <= family.length; i++) {
      const above = family[i - 1]
      const below = family[i]
      const top = above ? above.y + above.h : below!.y - EDGE
      const bottom = below ? below.y : above!.y + above!.h + EDGE
      if (y < top || y > bottom) continue
      const near = [above, below].filter((b) => !!b)
      const left = Math.min(...near.map((b) => b.x))
      const right = Math.max(...near.map((b) => b.x + b.w))
      const beside = Math.max(0, left - x, x - right)
      if (beside > BESIDE) continue
      const off = beside + Math.min(y - top, bottom - y)
      if (off >= nearest) continue
      nearest = off
      best = above && (!below || y - top < bottom - y) ? { id: above.id, position: 'after' } : { id: below!.id, position: 'before' }
    }
  }
  return best
}
