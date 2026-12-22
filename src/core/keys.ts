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
  ['Ctrl/Cmd+Enter, Insert, Tab', 'Add child'],
  ['Enter / Shift+Enter', 'Add sibling below / above'],
  ['Ctrl/Cmd+Shift+Enter or Insert', 'Add parent'],
  ['F2 / double-click', 'Rename (Enter saves, Esc cancels)'],
  ['Delete / Backspace', 'Delete node and subtree'],
  ['Arrows', 'Select'],
  ['Alt+↑ / Alt+↓', 'Move up / down'],
  ['Alt+← / Alt+→', 'Outdent / indent (mirrored on the left side)'],
  ['Ctrl/Cmd+/ or Space', 'Fold / unfold'],
  ['Alt+Shift+0, Alt+Shift+1…5', 'Fold to level 1, expand to level 1…5'],
  ['Ctrl/Cmd+Shift+1…5', 'Toggle priority 1️⃣…5️⃣'],
  ['X', 'Toggle checkbox'],
  ['Right-click', 'Numbering, flags, icons, merge'],
  ['Drag a node', 'Re-parent or reorder'],
  ['Alt+drag onto a node', 'Merge into it'],
  ['Ctrl/Cmd+Z, +Shift+Z, Ctrl+Y', 'Undo / redo'],
  ['Ctrl/Cmd+0 or F, Ctrl/Cmd+= / −', 'Fit, zoom']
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
    if (altKey) return undefined
    if (key === 'Enter' || key === 'Insert') return shiftKey ? 'parent' : key === 'Enter' ? 'child' : undefined
    if (shiftKey && digit !== undefined && Number(digit) >= 1 && Number(digit) <= 5) return `priority-${digit}`
    if (key.toLowerCase() === 'z') return shiftKey ? 'redo' : 'undo'
    if (key.toLowerCase() === 'y') return 'redo'
    if (key === '/' || code === 'Slash') return 'fold'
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
  return ({
    Insert: 'child', F2: 'rename', Delete: 'delete', Backspace: 'delete', ' ': 'fold', Escape: 'escape',
    x: 'check', f: 'fit', '?': 'help', '+': 'zoom-in', '=': 'zoom-in', '-': 'zoom-out'
  } as Record<string, string>)[key]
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
  return centre ? 'child' : at < 0.28 ? 'before' : at > 0.72 ? 'after' : 'child'
}
