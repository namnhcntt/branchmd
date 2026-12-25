import type { Group, Link } from '../core/diagram.ts'
import { FLAGS, ICONS, PRIORITIES, splitLabel } from '../core/markers.ts'
import { TEXT_SIZES } from '../core/meta.ts'
import type { MapNode } from '../core/parse.ts'
import { textStyles, type TextStyle } from '../core/typography.ts'
import { BRANCH_COLORS } from '../core/themes.ts'

export interface MenuEntry {
  command: string
  label: string
  hint?: string
  title?: string
  disabled?: boolean
  pressed?: boolean
  /** A line of this colour under the label; null is the text's own. */
  tint?: string | null
  /** Shown as a colour dot instead of a label. */
  swatch?: string
}

export type Section = { heading?: string; grid?: boolean; entries: MenuEntry[] }

export const STYLES: { style: TextStyle; label: string; title: string }[] = [
  { style: 'bold', label: 'B', title: 'Bold (Ctrl/Cmd+B)' },
  { style: 'italic', label: 'I', title: 'Italic (Ctrl/Cmd+I)' },
  { style: 'strike', label: 'S', title: 'Strikethrough' }
]
export const SIZES = [
  { size: 'sm', label: 'S', title: 'Small text' },
  { size: 'md', label: 'M', title: 'Normal text' },
  { size: TEXT_SIZES[1], label: 'L', title: 'Large text' },
  { size: TEXT_SIZES[2], label: 'XL', title: 'Extra large text' }
]

/** The toggle states of a node's title, past its flag, icons and number. */
export const titleStyles = (node: MapNode) => textStyles(splitLabel(node.text, node.type === 'heading').rest.trim())

/** What the node's right-click menu offers. */
export function menuSections(node: MapNode, folded: boolean, readOnly: boolean): Section[] {
  const labelled = node.type === 'heading' || node.type === 'item'
  const synthetic = node.type === 'root'
  const siblings = node.parent?.children ?? []
  const previous = siblings[siblings.indexOf(node) - 1]
  const numberable = node.children.some((c) => c.type === 'heading' || c.type === 'item')
  const label = splitLabel(labelled ? node.text : '', node.type === 'heading')
  const edit = (entry: MenuEntry, allowed = labelled): MenuEntry => ({ ...entry, disabled: readOnly || !allowed })
  const icon = (command: string, value: string, title: string, pressed: boolean): MenuEntry =>
    edit({ command: `${command}:${value}`, label: value, title, pressed })
  return [
    { entries: [
      edit({ command: 'rename', label: 'Rename', hint: 'Space' }),
      edit({ command: 'child', label: 'Add child', hint: 'Ctrl+Enter' }, labelled || synthetic),
      edit({ command: 'sibling', label: 'Add sibling below', hint: 'Enter' }),
      edit({ command: 'sibling-above', label: 'Add sibling above', hint: 'Shift+Enter' }),
      edit({ command: 'parent', label: 'Add parent', hint: 'Ctrl+Shift+Enter' }),
      edit({ command: 'note', label: node.notes.length ? 'Edit note' : 'Add note', hint: 'Ctrl+T' }),
      edit({ command: 'callout', label: node.callouts.length ? 'Edit callout' : 'Add callout', hint: 'Ctrl+Shift+K' }),
      edit({ command: 'merge-parent', label: 'Merge into parent' },
        labelled && !!node.parent && node.parent.type !== 'root'),
      edit({ command: 'merge-previous', label: 'Merge with previous sibling' },
        labelled && !!previous && (previous.type === 'heading' || previous.type === 'item')),
      ...(node.checked === null ? [] : [edit({ command: 'check', label: 'Toggle checkbox', hint: 'Ctrl+Shift+X' })]),
      { command: 'fold', label: folded ? 'Expand' : 'Fold', hint: 'Ctrl+/', disabled: !node.children.length },
      edit({ command: 'delete', label: 'Delete', hint: 'Del' }, !synthetic)
    ] },
    { heading: 'Diagram', entries: [
      edit({ command: 'link', label: 'Add relationship…', hint: 'Ctrl+L' }),
      edit({ command: 'group', label: 'Group in panel', hint: 'Ctrl+G' }),
      edit({ command: 'group-branch', label: 'Group subtree in panel' })
    ] },
    { heading: 'Numbering', entries: [
      edit({ command: 'number', label: 'Number children (1, 2, 3)' }, numberable),
      edit({ command: 'unnumber', label: 'Unnumber children' }, numberable)
    ] },
    { heading: 'Text', grid: true, entries: [
      ...STYLES.map((s) => edit({ command: `type:${s.style}`, label: s.label, title: s.title, pressed: labelled && titleStyles(node)[s.style] }, labelled && !!node.text))
    ] },
    ...textSizeSections(node, readOnly),
    ...textColorSections(node, readOnly),
    { heading: 'Branch color', grid: true, entries: BRANCH_COLORS.map((c) => edit(
      { command: `color:${c.color}`, label: '', title: c.name, swatch: c.color, pressed: node.color === c.color },
      labelled && !!node.text)) },
    { entries: [edit({ command: 'color:', label: 'Reset to theme default' }, labelled && !!node.color)] },
    { heading: 'Flag', grid: true, entries: FLAGS.map((f) => icon('flag', f.icon, `${f.name} flag`, label.flag === f.icon)) },
    { entries: [edit({ command: 'flag:', label: 'Clear flag' }, labelled && !!label.flag)] },
    { heading: 'Icons', grid: true, entries: [
      ...PRIORITIES.map((p, i) => icon('icon', p, `Priority ${i + 1}`, label.priority === p)),
      ...ICONS.map((i) => icon('icon', i.icon, i.name, label.icons.includes(i.icon)))
    ] },
    { entries: [edit({ command: 'clear-icons', label: 'Clear icons' }, labelled && (!!label.priority || label.icons.length > 0))] }
  ]
}

export function textSizeSections(node: MapNode, readOnly: boolean): Section[] {
  const off = readOnly || (node.type !== 'heading' && node.type !== 'item') || !node.text
  return [{ heading: 'Text size', grid: true, entries: SIZES.map((s) => (
    { command: `size:${s.size}`, label: s.label, title: s.title, pressed: (node.size ?? 'md') === s.size, disabled: off })) }]
}

export function textColorSections(node: MapNode, readOnly: boolean): Section[] {
  const off = readOnly || (node.type !== 'heading' && node.type !== 'item') || !node.text
  return [
    { heading: 'Text color', grid: true, entries: BRANCH_COLORS.map((c) => (
      { command: `fg:${c.color}`, label: '', title: c.name, swatch: c.color, pressed: node.fg === c.color, disabled: off })) },
    { entries: [{ command: 'fg:', label: 'Reset text color', disabled: off || !node.fg }] }
  ]
}

/** Just the flag and icon choices, for the toolbar above the map. */
export function markerSections(node: MapNode, readOnly: boolean): Section[] {
  const all = menuSections(node, false, readOnly)
  return all.slice(all.findIndex((s) => s.heading === 'Flag'))
}

/** Draw the menu at the pointer, kept inside the window. */
export function openMenu(menu: HTMLElement, sections: Section[], x: number, y: number): void {
  menu.replaceChildren(...sections.map((section) => {
    const group = document.createElement('div')
    group.setAttribute('role', 'group')
    if (section.heading) {
      const heading = document.createElement('h2')
      heading.textContent = section.heading
      group.append(heading)
    }
    const list = document.createElement('div')
    list.className = section.grid ? 'grid' : 'list'
    for (const entry of section.entries) {
      const button = document.createElement('button')
      button.setAttribute('role', 'menuitem')
      button.dataset.command = entry.command
      button.disabled = !!entry.disabled
      button.textContent = entry.label
      if (entry.swatch) {
        const dot = button.appendChild(document.createElement('span'))
        dot.className = 'swatch'
        dot.style.background = entry.swatch
      }
      if (entry.title) button.title = button.ariaLabel = entry.title
      if (entry.pressed) button.setAttribute('aria-pressed', 'true')
      if (entry.hint) {
        const hint = document.createElement('kbd')
        hint.textContent = entry.hint
        button.append(hint)
      }
      list.append(button)
    }
    group.append(list)
    return group
  }))
  menu.hidden = false
  menu.scrollTop = 0
  // Layout size: the opening animation scales what getBoundingClientRect would report.
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4))}px`
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4))}px`
  menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
}

const tints = (current: string, readOnly: boolean): Section => ({
  heading: 'Color', grid: true,
  entries: [{ command: 'tint:', label: '∅', title: 'Default', disabled: readOnly, pressed: !current },
    ...BRANCH_COLORS.map((c) => ({ command: `tint:${c.color}`, label: '', title: c.name, swatch: c.color, pressed: current === c.color, disabled: readOnly }))]
})

export function groupSections(group: Group, picked: number, readOnly: boolean): Section[] {
  const entry = (command: string, label: string, hint?: string, disabled = false): MenuEntry =>
    ({ command, label, hint, disabled: readOnly || disabled })
  return [
    { entries: [
      entry('rename-item', 'Rename panel', 'F2'),
      entry('link', 'Add relationship from panel…', 'Ctrl+L'),
      entry('group-add', 'Add selected nodes', undefined, !picked),
      entry('group-remove', 'Remove selected nodes', undefined, !picked)
    ] },
    tints(group.color, readOnly),
    { entries: [entry('delete-item', 'Ungroup (keeps the nodes)', 'Del')] }
  ]
}

export function linkSections(link: Link, readOnly: boolean): Section[] {
  const entry = (command: string, label: string, pressed = false, hint?: string): MenuEntry =>
    ({ command, label, pressed, hint, disabled: readOnly })
  return [
    { entries: [entry('rename-item', 'Edit label', false, 'F2')] },
    { heading: 'Direction', grid: true, entries: [
      { ...entry('dir:forward', '→', link.dir === 'forward'), title: 'One way' },
      { ...entry('dir:both', '↔', link.dir === 'both'), title: 'Both ways' },
      { ...entry('dir:none', '—', link.dir === 'none'), title: 'No arrow' }
    ] },
    { entries: [entry('style:solid', 'Solid line', !link.dashed), entry('style:dashed', 'Dashed line', link.dashed)] },
    tints(link.color, readOnly),
    { entries: [entry('delete-item', 'Delete relationship', false, 'Del')] }
  ]
}

export const canvasSections = (readOnly: boolean): Section[] =>
  [{ entries: [{ command: 'floating-here', label: 'Add standalone node', disabled: readOnly }] }]
