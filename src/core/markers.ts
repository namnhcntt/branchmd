/** MindManager-style markers, stored as plain emoji in front of a node's title. */
export const FLAGS = [
  { icon: '🚩', name: 'Red' }, { icon: '🟠', name: 'Orange' }, { icon: '🟡', name: 'Yellow' },
  { icon: '🟢', name: 'Green' }, { icon: '🔵', name: 'Blue' }, { icon: '🟣', name: 'Purple' }
]
export const PRIORITIES = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣']
export const ICONS = [
  { icon: '✅', name: 'Done' }, { icon: '⏳', name: 'In progress' }, { icon: '⚠️', name: 'Warning' },
  { icon: '❓', name: 'Question' }, { icon: '🔥', name: 'Urgent' }, { icon: '⭐', name: 'Star' },
  { icon: '💡', name: 'Idea' }, { icon: '📌', name: 'Pin' }, { icon: '🎯', name: 'Goal' },
  { icon: '🐞', name: 'Bug' }, { icon: '📅', name: 'Schedule' }, { icon: '👤', name: 'Owner' }
]

export interface Label {
  /** Sequential number of a heading ("2"), without its dot. List items use their marker instead. */
  number: string | null
  flag: string | null
  priority: string | null
  icons: string[]
  rest: string
}

/** The variation selector is optional when reading: editors often drop it. */
const bare = (icon: string) => icon.replace(/\uFE0F/g, '')
const KNOWN = [...FLAGS.map((f) => f.icon), ...PRIORITIES, ...ICONS.map((i) => i.icon)]
// An alternation, not a character class: keycaps and ⚠️ are several code points.
const MARKER = new RegExp(`^(${KNOWN.map((icon) => [...bare(icon)].join('\\uFE0F?')).join('|')})\\uFE0F?[ \\t]*`, 'u')
const NUMBER = /^(\d{1,3})\.(?:[ \t]+|$)/

export function splitLabel(text: string, heading = false): Label {
  const label: Label = { number: null, flag: null, priority: null, icons: [], rest: text }
  const number = heading ? NUMBER.exec(label.rest) : null
  if (number) {
    label.number = number[1]!
    label.rest = label.rest.slice(number[0].length)
  }
  for (let found = MARKER.exec(label.rest); found; found = MARKER.exec(label.rest)) {
    const icon = KNOWN.find((k) => bare(k) === bare(found![1]!))!
    const isFlag = FLAGS.some((f) => f.icon === icon)
    const isPriority = PRIORITIES.includes(icon)
    // A second flag or priority is someone's text: stop, so it is never dropped.
    if ((isFlag && label.flag) || (isPriority && label.priority)) break
    if (isFlag) label.flag = icon
    else if (isPriority) label.priority = icon
    else label.icons.push(icon)
    label.rest = label.rest.slice(found[0].length)
  }
  return label
}

export function joinLabel(label: Label): string {
  return [label.number && `${label.number}.`, label.flag, label.priority, ...label.icons, label.rest]
    .filter(Boolean).join(' ')
}
