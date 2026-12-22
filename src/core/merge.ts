import { diff3Merge } from 'node-diff3'
import { splitLines } from './parse.ts'

/** Line-based three-way merge. Where both sides changed the same lines, the outside write wins. */
export function mergeText(base: string, outside: string, mine: string): string {
  if (mine === base || mine === outside) return outside
  if (outside === base) return mine
  return diff3Merge(splitLines(outside), splitLines(base), splitLines(mine), { excludeFalseConflicts: true })
    .flatMap((part) => part.ok ?? part.conflict!.a)
    .join('')
}

/** The one replacement that turns `before` into `after`. */
export function textChange(before: string, after: string): { from: number; to: number; insert: string } {
  let from = 0
  const max = Math.min(before.length, after.length)
  while (from < max && before[from] === after[from]) from++
  let tail = 0
  while (tail < max - from && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  return { from, to: before.length - tail, insert: after.slice(from, after.length - tail) }
}
