/** Bold, italic and strikethrough around a whole title, as ordinary Markdown. */
export type TextStyle = 'bold' | 'italic' | 'strike'

const inside = (text: string, mark: string): string | null => {
  if (text.length <= mark.length * 2 || !text.startsWith(mark) || !text.endsWith(mark)) return null
  const inner = text.slice(mark.length, -mark.length)
  if (/^\s|\s$|\\$/.test(inner)) return null
  // `**a** and **b**` starts and ends with the mark without being one span.
  const rest = mark.length === 1 ? inner.replaceAll(mark + mark, '') : inner
  return rest.includes(mark) ? null : inner
}

const MARKS: [TextStyle, string[]][] = [['strike', ['~~']], ['bold', ['**', '__']], ['italic', ['*', '_']]]

export function textStyles(text: string): Record<TextStyle, boolean> & { inner: string } {
  const found = { bold: false, italic: false, strike: false, inner: text }
  for (let again = true; again;) {
    again = false
    for (const [style, marks] of MARKS) {
      for (const mark of marks) {
        const inner = found[style] ? null : inside(found.inner, mark)
        if (inner === null) continue
        found[style] = again = true
        found.inner = inner
      }
    }
  }
  return found
}

/** The same span inside the text would cut the outer one short. */
const PAIRS: Record<TextStyle, RegExp> = {
  bold: /\*\*(?!\s)([^*]+?)(?<![\s\\])\*\*/g,
  italic: /(?<![*\\])\*(?![*\s])([^*]+?)(?<![\s\\*])\*(?!\*)/g,
  strike: /~~(?!\s)([^~]+?)(?<![\s\\])~~/g
}

export function toggleStyle(text: string, style: TextStyle): string {
  const { inner, ...on } = textStyles(text)
  on[style] = !on[style]
  let next = on[style] && !inner.includes('`') ? inner.replace(PAIRS[style], '$1') : inner
  if (on.italic) next = `*${next}*`
  if (on.bold) next = `**${next}**`
  if (on.strike) next = `~~${next}~~`
  return next
}
