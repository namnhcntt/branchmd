/** Geometry of standalone trees, group panels and relationship curves. Pure, so it can be tested. */
import type { Group, Link } from './diagram.ts'
import { layout, type Placed, type Space, type ViewNode } from './layout.ts'
import type { Layout } from './options.ts'

export interface Rect { x: number; y: number; w: number; h: number }
type Point = [number, number]

export interface Float { tree: ViewNode; x: number; y: number }

/** Room for each panel: above the first and below the last of its nodes among their siblings. */
export function panelSpace(groups: Group[], ids: Record<string, string>): Space {
  const space: Space = new Map()
  const room = (id: string) => space.get(id) ?? space.set(id, { top: 0, bottom: 0 }).get(id)!
  for (const group of groups) {
    const families = new Map<string, string[]>()
    for (const uid of [...group.members, ...group.branches]) {
      const id = ids[uid]
      if (!id) continue
      const parent = id.slice(0, id.lastIndexOf('.'))
      families.set(parent, [...(families.get(parent) ?? []), id])
    }
    for (const family of families.values()) {
      family.sort((a, b) => Number(a.slice(a.lastIndexOf('.') + 1)) - Number(b.slice(b.lastIndexOf('.') + 1)))
      room(family[0]!).top += PANEL_PAD + PANEL_TITLE
      room(family[family.length - 1]!).bottom += PANEL_PAD
    }
  }
  return space
}

/** The main map, then each standalone tree with its top-left corner where it was put. */
export function layoutAll(root: ViewNode, floats: Float[], mode: Layout, space: Space = new Map()): Placed[] {
  const placed = layout(root, mode, space)
  for (const { tree, x, y } of floats) {
    const own = layout(tree, 'right', space)
    const dx = x - own[0]!.x
    const dy = y - own[0]!.y
    for (const item of own) {
      item.x += dx
      item.y += dy
      placed.push(item)
    }
  }
  return placed
}

export const union = (rects: Rect[]): Rect => {
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y }
}

export const PANEL_PAD = 10
export const PANEL_TITLE = 20

export interface Panel { group: Group; rect: Rect }

export interface Curve {
  link: Link
  d: string
  /** Where the label sits. */
  mid: Point
  /** Triangles at the ends that have an arrow. */
  arrows: string[]
  points: Point[]
}

/**
 * Where panels and curves go. `at` gives a node's current position (it may be animating);
 * `ids` maps stable ids to tree ids. A node folded away is stood in for by its nearest drawn
 * ancestor, and a relationship whose ends then coincide is not drawn.
 */
export function shapes(
  placed: Placed[], ids: Record<string, string>, groups: Group[], links: Link[],
  at: (item: Placed) => { x: number; y: number } = (item) => item
): { panels: Panel[]; curves: Curve[] } {
  const byId = new Map(placed.map((p) => [p.node.id, p]))
  const rect = (item: Placed): Rect => ({ ...at(item), w: item.node.w, h: item.node.h })
  const drawn = (uid: string): Placed | undefined => {
    let id: string | undefined = ids[uid]
    while (id) {
      const item = byId.get(id)
      if (item) return item
      id = id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : undefined
    }
    return undefined
  }
  const panels: Panel[] = []
  for (const group of groups) {
    const rects: Rect[] = []
    for (const uid of group.members) {
      const item = drawn(uid)
      if (item) rects.push(rect(item))
    }
    for (const uid of group.branches) {
      const head = drawn(uid)
      if (!head) continue
      const own = head.node.id
      // A branch folded away entirely is stood in for by the ancestor alone, not by all of it.
      if (own !== ids[uid]) rects.push(rect(head))
      else rects.push(...placed.filter((p) => p.node.id === own || p.node.id.startsWith(`${own}.`)).map(rect))
    }
    if (!rects.length) continue
    const box = union(rects)
    panels.push({
      group,
      rect: { x: box.x - PANEL_PAD, y: box.y - PANEL_PAD - PANEL_TITLE, w: box.w + PANEL_PAD * 2, h: box.h + PANEL_PAD * 2 + PANEL_TITLE }
    })
  }
  // Big panels first, so a panel inside another stays clickable.
  panels.sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h)

  const end = (value: string): { key: string; rect: Rect } | null => {
    const panel = panels.find((p) => p.group.id === value)
    if (panel) return { key: value, rect: panel.rect }
    const item = drawn(value)
    return item ? { key: item.node.id, rect: rect(item) } : null
  }
  const found = links.flatMap((link) => {
    const from = end(link.from)
    const to = end(link.to)
    return from && to && from.key !== to.key ? [{ link, from, to, pair: [from.key, to.key].sort().join(' ') }] : []
  })
  const curves = found.map((item) => {
    const same = found.filter((f) => f.pair === item.pair)
    const offset = (same.indexOf(item) - (same.length - 1) / 2) * 34
    return curve(item.link, item.from.rect, item.to.rect, offset, item.from.key > item.to.key)
  })
  // Slide each label along its curve until it covers no node.
  const boxes = placed.map(rect)
  for (const curve of curves) {
    if (!curve.link.label) continue
    const w = curve.link.label.length * 7 + 14
    const clear = [0.5, 0.38, 0.62, 0.28, 0.72, 0.18, 0.82]
      .map((t) => bezierAt(curve.points, t))
      .find(([x, y]) => !boxes.some((b) => x + w / 2 > b.x && x - w / 2 < b.x + b.w && y + 10 > b.y && y - 10 < b.y + b.h))
    if (clear) curve.mid = clear
  }
  return { panels, curves }
}

const contains = (a: Rect, b: Rect) => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h
const centre = (r: Rect): Point => [r.x + r.w / 2, r.y + r.h / 2]

export function bezierAt(points: Point[], t: number): Point {
  const [a, b, c, d] = points as [Point, Point, Point, Point]
  const u = 1 - t
  return [0, 1].map((i) => u ** 3 * a[i]! + 3 * u * u * t * b[i]! + 3 * u * t * t * c[i]! + t ** 3 * d[i]!) as Point
}

function arrow(tip: Point, from: Point): string {
  const length = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1
  const [x, y] = [(tip[0] - from[0]) / length, (tip[1] - from[1]) / length]
  const back: Point = [tip[0] - x * 9, tip[1] - y * 9]
  return `M${tip[0]},${tip[1]}L${back[0] - y * 4.5},${back[1] + x * 4.5}L${back[0] + y * 4.5},${back[1] - x * 4.5}Z`
}

/** A cubic Bézier that leaves and arrives square to the facing borders, bent aside by `offset`. */
function curve(link: Link, a: Rect, b: Rect, offset: number, flipped: boolean): Curve {
  const ca = centre(a)
  const cb = centre(b)
  let p0: Point, p3: Point, n0: Point, n3: Point
  if (contains(a, b) || contains(b, a)) {
    // One end is inside the other: loop out to the right of both.
    p0 = [a.x + a.w, ca[1]]
    p3 = [b.x + b.w, cb[1]]
    n0 = n3 = [1, 0]
  } else {
    const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w))
    const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h))
    if (gapX >= gapY) {
      const s = cb[0] >= ca[0] ? 1 : -1
      p0 = [ca[0] + s * a.w / 2, ca[1]]
      p3 = [cb[0] - s * b.w / 2, cb[1]]
      n0 = [s, 0]
      n3 = [-s, 0]
    } else {
      const s = cb[1] >= ca[1] ? 1 : -1
      p0 = [ca[0], ca[1] + s * a.h / 2]
      p3 = [cb[0], cb[1] - s * b.h / 2]
      n0 = [0, s]
      n3 = [0, -s]
    }
  }
  const length = Math.hypot(cb[0] - ca[0], cb[1] - ca[1]) || 1
  // Perpendicular to the line between the ends, the same way round whichever end is "from".
  const side = flipped ? -1 : 1
  const bend: Point = [-(cb[1] - ca[1]) / length * side * offset, (cb[0] - ca[0]) / length * side * offset]
  const reach = Math.min(140, Math.max(36, Math.hypot(p3[0] - p0[0], p3[1] - p0[1]) / 2))
  const c1: Point = [p0[0] + n0[0] * reach + bend[0], p0[1] + n0[1] * reach + bend[1]]
  const c2: Point = [p3[0] + n3[0] * reach + bend[0], p3[1] + n3[1] * reach + bend[1]]
  const points = [p0, c1, c2, p3]
  const arrows: string[] = []
  if (link.dir !== 'none') arrows.push(arrow(p3, c2))
  if (link.dir === 'both') arrows.push(arrow(p0, c1))
  return { link, points, arrows, mid: bezierAt(points, 0.5), d: `M${p0}C${c1} ${c2} ${p3}` }
}
