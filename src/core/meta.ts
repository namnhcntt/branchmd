export const TEXT_SIZES = ['sm', 'lg', 'xl'] as const
export type TextSize = (typeof TEXT_SIZES)[number]

/** What BranchMD keeps about one node, as HTML comments at the end of its label: invisible in rendered Markdown. */
export interface Meta {
  color: string | null
  /** The title's own colour and size; the branch keeps `color`. */
  fg: string | null
  size: TextSize | null
  /** Set only on nodes a relationship or group points at. */
  uid: string | null
  /** Where a standalone node sits, in map coordinates. */
  pos: [number, number] | null
}

const TOKEN = '(?:(?:color|fg):[ \\t]*#[0-9a-fA-F]{3,8}|size:[ \\t]*(?:sm|md|lg|xl)|id:[ \\t]*[A-Za-z0-9_-]+|floating:[ \\t]*-?\\d+,-?\\d+)'
/** Only comments made entirely of our own tokens; anyone else's comment stays part of the label. */
const COMMENT = `[ \\t]*<!--[ \\t]*${TOKEN}(?:[ \\t]+${TOKEN})*[ \\t]*-->`

export const META_AT_END = new RegExp(`(?:${COMMENT})+(?=[ \\t]*$)`)
export const META_ANYWHERE = new RegExp(COMMENT, 'g')

export function splitMeta(text: string): Meta & { text: string } {
  const found = META_AT_END.exec(text)
  const tail = found?.[0] ?? ''
  const pos = /floating:[ \t]*(-?\d+),(-?\d+)/.exec(tail)
  return {
    text: found ? text.slice(0, found.index).trimEnd() : text,
    color: /color:[ \t]*(#[0-9a-fA-F]{3,8})/.exec(tail)?.[1] ?? null,
    fg: /fg:[ \t]*(#[0-9a-fA-F]{3,8})/.exec(tail)?.[1] ?? null,
    size: (/size:[ \t]*(sm|lg|xl)/.exec(tail)?.[1] as TextSize | undefined) ?? null,
    uid: /id:[ \t]*([A-Za-z0-9_-]+)/.exec(tail)?.[1] ?? null,
    pos: pos ? [Number(pos[1]), Number(pos[2])] : null
  }
}

export function metaComment({ color, fg, size, uid, pos }: Meta): string {
  const look = [color && `color:${color}`, fg && `fg:${fg}`, size && `size:${size}`].filter(Boolean).join(' ')
  const own = [pos && `floating:${pos[0]},${pos[1]}`, uid && `id:${uid}`].filter(Boolean).join(' ')
  return (look ? ` <!-- ${look} -->` : '') + (own ? ` <!-- ${own} -->` : '')
}
