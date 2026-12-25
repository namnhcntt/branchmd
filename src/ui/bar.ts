/** The toolbar over the map for whatever is selected: a relationship, a panel or nodes. */
import type { Group, Link } from '../core/diagram.ts'
import { splitLabel } from '../core/markers.ts'
import type { MapNode } from '../core/parse.ts'
import { BRANCH_COLORS } from '../core/themes.ts'
import { SIZES, STYLES, titleStyles, type MenuEntry } from './menu.ts'

/** A list is a segmented control; `null` is a divider. */
export type BarItem = MenuEntry | MenuEntry[] | null

const entry = (command: string, label: string, disabled: boolean, extra: Partial<MenuEntry> = {}): MenuEntry =>
  ({ command, label, disabled, ...extra })

const swatches = (command: string, current: string | null, disabled: boolean): MenuEntry[] => [
  ...BRANCH_COLORS.map((c) => entry(`${command}:${c.color}`, '', disabled, { title: c.name, swatch: c.color, pressed: current === c.color })),
  entry(`${command}:`, '∅', disabled, { title: 'Default color', pressed: !current })
]

export function linkItems(link: Link, readOnly: boolean): BarItem[] {
  const dir = (value: Link['dir'], label: string, title: string) =>
    entry(`dir:${value}`, label, readOnly, { title, pressed: link.dir === value })
  return [
    entry('rename-item', 'Label', readOnly, { title: 'Edit label (F2)' }),
    [dir('forward', '→', 'One way'), dir('both', '↔', 'Both ways'), dir('none', '—', 'No arrow')],
    [entry('style:solid', 'Solid', readOnly, { pressed: !link.dashed }), entry('style:dashed', 'Dashed', readOnly, { pressed: link.dashed })],
    null, ...swatches('tint', link.color, readOnly), null,
    entry('delete-item', 'Delete', readOnly, { title: 'Delete relationship (Del)' })
  ]
}

export function groupItems(group: Group, readOnly: boolean): BarItem[] {
  return [
    entry('rename-item', 'Rename', readOnly, { title: 'Rename panel (F2)' }),
    null, ...swatches('tint', group.color, readOnly), null,
    entry('link', 'Link', readOnly, { title: 'Add a relationship from this panel' }),
    entry('delete-item', 'Ungroup', readOnly, { title: 'Remove the panel; the nodes stay (Del)' })
  ]
}

/** `marked`: how many nodes are picked together. A standalone node and the centre of the map have no siblings to add. */
export function nodeItems(node: MapNode, marked: number, floatingRoot: boolean, centre: boolean, readOnly: boolean): BarItem[] {
  if (marked > 1) {
    return [
      entry('group', `Group ${marked} nodes`, readOnly, { title: 'Group in panel (Ctrl/Cmd+G)' }),
      entry('delete', 'Delete', readOnly)
    ]
  }
  const labelled = node.type === 'heading' || node.type === 'item'
  const synthetic = node.type === 'root'
  const off = readOnly || !labelled
  const flag = splitLabel(labelled ? node.text : '', node.type === 'heading')
  return [
    entry('child', '+ Child', readOnly || !(labelled || synthetic), { title: 'Add child (Ctrl+Enter)' }),
    ...(floatingRoot || centre ? [] : [entry('sibling', '+ Sibling', off, { title: 'Add sibling (Enter)' })]),
    entry('edit', 'Edit', off, { title: 'Edit title (Space)' }),
    entry('note', 'Note', off),
    entry('callout', 'Callout', off),
    entry('link', 'Link', off, { title: 'Add a relationship (Ctrl/Cmd+L)' }),
    null,
    STYLES.map((s) => entry(`type:${s.style}`, s.label, off || !node.text, { title: s.title, pressed: !off && titleStyles(node)[s.style] })),
    entry('text-size', `${SIZES.find((s) => s.size === (node.size ?? 'md'))!.label} ▾`, off || !node.text, { title: 'Text size' }),
    entry('text-color', 'A', off || !node.text, { title: 'Text color', tint: node.fg }),
    null, ...swatches('color', node.color || null, off || !node.text), null,
    entry('markers', flag.flag || '⚑', off, { title: 'Flag and icons' }),
    entry('group-branch', 'Group', off, { title: 'Group this subtree in a panel' }),
    entry('delete', 'Delete', readOnly || synthetic)
  ]
}

function button(item: MenuEntry): HTMLButtonElement {
  const made = document.createElement('button')
  made.type = 'button'
  made.dataset.command = item.command
  made.disabled = !!item.disabled
  if (item.swatch) {
    made.className = 'dot'
    made.appendChild(document.createElement('span')).style.background = item.swatch
  } else made.textContent = item.label
  if (item.tint !== undefined) made.style.borderBottom = `3px solid ${item.tint ?? 'currentColor'}`
  if (item.title) made.title = made.ariaLabel = item.title
  if (item.pressed !== undefined) made.setAttribute('aria-pressed', String(item.pressed))
  return made
}

export function drawBar(bar: HTMLElement, items: BarItem[] | null): void {
  bar.hidden = !items
  bar.replaceChildren(...(items ?? []).map((item) => {
    if (!item) {
      const sep = document.createElement('span')
      sep.className = 'sep'
      return sep
    }
    if (!Array.isArray(item)) return button(item)
    const segment = document.createElement('span')
    segment.className = 'segment'
    segment.append(...item.map(button))
    return segment
  }))
}
