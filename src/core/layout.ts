import type { Layout } from './options.ts'

export interface ViewNode {
  /** Tree path, matching the parser's node id. */
  id: string
  /** Survives edits elsewhere, for fold state. */
  key: string
  html: string
  type: string
  color: string
  checked: boolean | null
  folded: boolean
  children: ViewNode[]
  w: number
  h: number
}

export interface Placed {
  node: ViewNode
  parent: Placed | null
  /** -1 left of the root, 1 right of it, 0 the root. */
  side: -1 | 0 | 1
  x: number
  y: number
}

export const GAP_X = 56
export const GAP_Y = 10

const weight = (node: ViewNode): number =>
  node.children.length ? node.children.reduce((sum, c) => sum + weight(c), 0) : 1

/** How many of the first branches go to the right so both sides carry a similar number of leaves. */
export function splitBranches(branches: ViewNode[]): number {
  const weights = branches.map(weight)
  const total = weights.reduce((a, b) => a + b, 0)
  let best = branches.length
  let bestScore = Infinity
  let right = 0
  for (let k = 1; k <= branches.length; k++) {
    right += weights[k - 1]!
    const score = Math.max(right, total - right)
    if (score < bestScore) {
      best = k
      bestScore = score
    }
  }
  return best
}

/** Extra room above and below a node's subtree, for the panels drawn around it. */
export type Space = Map<string, { top: number; bottom: number }>

export function layout(root: ViewNode, mode: Layout, space: Space = new Map()): Placed[] {
  const heights = new Map<ViewNode, number>()
  const stack = (nodes: ViewNode[]) =>
    nodes.reduce((sum, c) => sum + outer(c), 0) + GAP_Y * Math.max(0, nodes.length - 1)
  const outer = (node: ViewNode): number => height(node) + (space.get(node.id)?.top ?? 0) + (space.get(node.id)?.bottom ?? 0)
  const height = (node: ViewNode): number => {
    let value = heights.get(node)
    if (value === undefined) {
      value = Math.max(node.h, node.folded ? 0 : stack(node.children))
      heights.set(node, value)
    }
    return value
  }
  const placed: Placed[] = []
  const centre: Placed = { node: root, parent: null, side: 0, x: -root.w / 2, y: -root.h / 2 }
  placed.push(centre)

  const column = (nodes: ViewNode[], parent: Placed, side: -1 | 1) => {
    let top = parent.y + parent.node.h / 2 - stack(nodes) / 2
    for (const node of nodes) {
      const x = side === 1 ? parent.x + parent.node.w + GAP_X : parent.x - GAP_X - node.w
      const item: Placed = { node, parent, side, x, y: top + (space.get(node.id)?.top ?? 0) + (height(node) - node.h) / 2 }
      placed.push(item)
      if (!node.folded && node.children.length) column(node.children, item, side)
      top += outer(node) + GAP_Y
    }
  }
  if (!root.folded) {
    const k = mode === 'two-sided' ? splitBranches(root.children) : root.children.length
    column(root.children.slice(0, k), centre, 1)
    column(root.children.slice(k), centre, -1)
  }
  return placed
}

/** A cubic Bézier from the parent's outer end to the child's inner end, along their underlines. */
export function linkPath(child: Placed): string {
  const parent = child.parent!
  const x1 = child.side === 1 ? parent.x + parent.node.w : parent.x
  const x2 = child.side === 1 ? child.x : child.x + child.node.w
  const y1 = parent.side === 0 ? parent.y + parent.node.h / 2 : parent.y + parent.node.h
  const y2 = child.y + child.node.h
  const mid = (x1 + x2) / 2
  return `M${x1},${y1}C${mid},${y1} ${mid},${y2} ${x2},${y2}`
}

export function bounds(placed: Placed[]) {
  const pad = 12
  const x = Math.min(...placed.map((p) => p.x)) - pad
  const y = Math.min(...placed.map((p) => p.y)) - pad
  return {
    x,
    y,
    width: Math.max(...placed.map((p) => p.x + p.node.w)) + pad - x,
    height: Math.max(...placed.map((p) => p.y + p.node.h)) + pad - y
  }
}
