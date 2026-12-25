import { bounds, linkPath, type Placed, type ViewNode } from '../core/layout.ts'
import { layoutAll, panelSpace, shapes, union, type Float, type Rect } from '../core/shapes.ts'
import type { Group, Link } from '../core/diagram.ts'
import type { Layout } from '../core/options.ts'
import { canAnimate, Tween } from './motion.ts'

export const SVG = 'http://www.w3.org/2000/svg'

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) {
  const node = document.createElementNS(SVG, tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}

export function nodeContent(node: ViewNode, isRoot: boolean): HTMLDivElement {
  const div = document.createElement('div')
  div.className = `content content-${node.type}${isRoot ? ' is-root' : ''}`
  div.innerHTML = node.html
  return div
}

/** What is drawn besides the main tree. */
export interface Extra {
  floats: Float[]
  groups: Group[]
  links: Link[]
  /** Stable id to tree id. */
  ids: Record<string, string>
}

export const NO_EXTRA: Extra = { floats: [], groups: [], links: [], ids: {} }

/** A node (by tree id) or a panel: what a relationship can start or end at. */
export type Target = { node: string } | { group: string }

/** A selected panel or relationship. */
export interface Chosen { kind: 'group' | 'link'; id: string }

export const MIN_ZOOM = 0.15
export const MAX_ZOOM = 3.5
/** A wheel step this large is a mouse notch, not a trackpad pinch. */
const NOTCH = 50

const PILL_FONT = '12px system-ui, sans-serif'
let ruler: CanvasRenderingContext2D | null = null
const textWidth = (text: string) => {
  ruler ??= document.createElement('canvas').getContext('2d')!
  ruler.font = PILL_FONT
  return ruler.measureText(text).width
}

/** Where a node is on screen right now, which during an animation is between two layouts. */
interface Frame {
  x: number
  y: number
  color: string
  html: string
  group: SVGGElement
  link: SVGPathElement | null
}

/** The SVG mind map: draws a tree, and pans and zooms. Shared by the editor and exported HTML. */
export class MindMap {
  readonly svg = el('svg', { class: 'mindmap' })
  private scene = el('g')
  private measure = document.createElement('div')
  private sizes = new Map<string, [number, number]>()
  placed: Placed[] = []
  selected: string | null = null
  /** Where the view is heading; `shown` is what is painted while it gets there. */
  view = { x: 0, y: 0, k: 1 }
  private shown = { x: 0, y: 0, k: 1 }
  private frames = new Map<string, Frame>()
  private nodeMotion = new Tween()
  private viewMotion = new Tween()
  private extra: Extra = NO_EXTRA
  private panelLayer = el('g')
  private relationLayer = el('g')
  private overlay = el('g')
  private handle = el('circle', { class: 'handle', r: 5.5, visibility: 'hidden' })
  private ghost = el('path', { class: 'preview', d: '' })
  private handleAt: Target | null = null
  private insertMark = el('g', { class: 'insert-mark' })
  private drawn: ReturnType<typeof shapes> = { panels: [], curves: [] }
  chosen: Chosen | null = null
  /** Nodes picked together, for grouping. */
  marked = new Set<string>()
  private matches = new Set<string>()
  private activeMatch: string | null = null
  private container: HTMLElement
  onFold: (node: ViewNode) => void = () => {}
  /** Told when the map is panned, zoomed or fitted. */
  onView: () => void = () => {}
  /** Room kept free at the top when fitting or revealing, for a toolbar drawn over the map. */
  topInset = 0
  /** Told when what is selected or picked changes. */
  onSelection: () => void = () => {}
  /** A larger target for the connector on touch screens. */
  private handleHit = el('circle', { class: 'handle-hit', r: 5.5, visibility: 'hidden' })
  /** The relationship under the mouse. */
  private hovered: string | null = null
  /** The pending repaint of a pan or zoom gesture. */
  private painting = 0
  private settling = 0
  private area: DOMRect | null = null

  constructor(container: HTMLElement) {
    this.container = container
    this.svg.append(this.scene)
    this.measure.className = 'measure'
    container.append(this.svg, this.measure)
    this.svg.addEventListener('wheel', (event) => {
      event.preventDefault()
      if (!event.ctrlKey && !event.metaKey) return this.pan(-event.deltaX, -event.deltaY)
      // A trackpad pinch is followed exactly; a mouse notch is one gentle, eased step.
      if (Math.abs(event.deltaY) >= NOTCH) this.zoom(event.deltaY < 0 ? 1.2 : 1 / 1.2, event.clientX, event.clientY, true)
      else this.zoom(Math.exp(-event.deltaY * 0.01), event.clientX, event.clientY)
    }, { passive: false })
    new ResizeObserver(() => (this.area = null)).observe(container)
    // A relationship's curve and label are drawn apart, and light up together.
    this.svg.addEventListener('pointerover', (event) => {
      if (event.pointerType === 'touch') return
      const id = (event.target as Element).closest('[data-link]')?.getAttribute('data-link') ?? null
      if (id === this.hovered) return
      this.hovered = id
      for (const g of this.scene.querySelectorAll('.relation')) g.classList.toggle('hover', g.getAttribute('data-link') === id)
    })
  }

  private size(root: ViewNode, maxWidth: number): void {
    this.measure.style.setProperty('--max-width', `${maxWidth}px`)
    const visit = (node: ViewNode) => {
      const cacheKey = `${maxWidth}|${node === root}|${node.type}|${node.html}`
      let size = this.sizes.get(cacheKey)
      if (!size) {
        const div = nodeContent(node, node === root)
        this.measure.append(div)
        const box = div.getBoundingClientRect()
        size = [Math.ceil(box.width) + 2, Math.ceil(box.height) + 2]
        div.remove()
        // Zero means the map is hidden; measure again once it shows.
        if (box.width) this.sizes.set(cacheKey, size)
      }
      ;[node.w, node.h] = size
      node.children.forEach(visit)
    }
    visit(root)
  }

  clearSizes(): void {
    this.sizes.clear()
  }

  render(root: ViewNode, mode: Layout, maxWidth: number, extra: Extra = NO_EXTRA, instant = false): void {
    this.extra = extra
    this.size(root, maxWidth)
    for (const float of extra.floats) this.size(float.tree, maxWidth)
    this.placed = layoutAll(root, extra.floats, mode, panelSpace(extra.groups, extra.ids))
    const links = el('g')
    const nodes = el('g')
    this.nodeMotion.cancel()
    const before = instant ? new Map<string, Frame>() : this.frames
    const frames = new Map<string, Frame>()
    for (const item of this.placed) {
      const { node, x, y, side } = item
      const link = item.parent ? el('path', { class: 'link', d: linkPath(item), stroke: node.color }) : null
      if (link) links.append(link)
      const group = el('g', { class: `node${side === -1 ? ' left' : side === 0 ? (item.node.key.startsWith('~') ? ' floating' : ' root') : ''}`, 'data-id': node.id })
      if (node.id === this.selected) group.classList.add('selected')
      if (this.marked.has(node.id)) group.classList.add('marked')
      if (this.matches.has(node.id)) group.classList.add('match')
      if (node.id === this.activeMatch) group.classList.add('match-active')
      group.append(el('rect', { class: 'hit', x: x - 2, y: y - 1, width: node.w + 4, height: node.h + 2, rx: 6 }))
      if (side !== 0) {
        group.append(el('line', { x1: x, y1: y + node.h, x2: x + node.w, y2: y + node.h, stroke: node.color, class: 'underline' }))
      }
      const holder = el('foreignObject', { x, y, width: node.w, height: node.h })
      holder.append(nodeContent(node, side === 0))
      group.append(holder)
      if (node.children.length) {
        const sides = side !== 0 ? [side] : []
        for (const s of sides) {
          const circle = el('circle', {
            class: 'fold', cx: s === 1 ? x + node.w : x, cy: y + node.h, r: 5,
            stroke: node.color, fill: node.folded ? node.color : 'var(--orca-background, #fff)'
          })
          // Set outward from the dot, away from the connector above it.
          const hit = el('circle', { class: 'fold-hit', cx: s === 1 ? x + node.w + 3 : x - 3, cy: y + node.h + 6, r: 5 })
          for (const target of [hit, circle]) {
            target.addEventListener('click', (event) => {
              event.stopPropagation()
              this.onFold(node)
            })
          }
          group.append(hit, circle)
        }
      }
      nodes.append(group)
      frames.set(node.key, { x, y, color: node.color, html: node.html, group, link })
    }
    this.scene.replaceChildren(this.panelLayer, links, this.relationLayer, nodes, this.overlay, this.ghost, this.insertMark, this.handleHit, this.handle)
    this.frames = frames
    this.decorate()
    this.animate(before, links, nodes)
    this.apply()
  }

  /** Glide from the previous layout: moved nodes travel, new ones unfold from their parent, gone ones fold into it. */
  private animate(before: Map<string, Frame>, links: SVGGElement, nodes: SVGGElement): void {
    if (!before.size || !canAnimate()) return
    // A renamed or re-parented node has a new key; identical content says it is the same one.
    const spare = new Map([...before].filter(([key]) => !this.frames.has(key)))
    const paths = this.placed.map((item) => {
      const frame = this.frames.get(item.node.key)!
      let from = before.get(item.node.key)
      if (!from) {
        const match = [...spare].find(([, old]) => old.html === frame.html)
        if (match) {
          spare.delete(match[0])
          from = match[1]
        }
      }
      return { item, frame, from }
    })
    const starts = new Map<Placed, { x: number; y: number; seen: boolean }>()
    for (const { item, from } of paths) {
      // Parents come first in `placed`, so a new node can start at its parent's fold dot.
      const parent = item.parent && starts.get(item.parent)
      starts.set(item, from ? { x: from.x, y: from.y, seen: true }
        : parent ? {
            x: item.side === 1 ? parent.x + item.parent!.node.w : parent.x - item.node.w,
            y: parent.y + item.parent!.node.h - item.node.h,
            seen: false
          }
        : { x: item.x, y: item.y, seen: false })
    }
    const gone = [...spare.values()].map((old) => {
      const key = [...before].find(([, f]) => f === old)![0]
      // The nearest ancestor still drawn is where the branch folds away to.
      let up = key
      while (up.includes('/') && !this.frames.has(up)) up = up.slice(0, up.lastIndexOf('/'))
      const target = this.placed.find((p) => p.node.key === up)
      old.group.removeAttribute('data-id')
      old.group.classList.remove('selected')
      old.group.classList.add('ghost')
      nodes.prepend(old.group)
      if (old.link) {
        old.link.classList.add('ghost')
        links.prepend(old.link)
      }
      const hit = old.group.querySelector('.hit')!
      const at = { x: Number(hit.getAttribute('x')) + 2, y: Number(hit.getAttribute('y')) + 1 }
      const [dx, dy] = [old.x - at.x, old.y - at.y]
      return { old, dx, dy, tx: (target?.x ?? old.x) - old.x, ty: (target?.y ?? old.y) - old.y }
    })
    for (const { item, frame, from } of paths) {
      if (from && from.color !== frame.color) {
        frame.link?.animate([{ stroke: from.color }, { stroke: item.node.color }], 240)
        frame.group.querySelector('.underline')?.animate([{ stroke: from.color }, { stroke: item.node.color }], 240)
      }
    }
    this.nodeMotion.run((p) => {
      const mix = (a: number, b: number) => a + (b - a) * p
      const now = new Map<Placed, { x: number; y: number }>()
      for (const { item, frame } of paths) {
        const start = starts.get(item)!
        const at = { x: mix(start.x, item.x), y: mix(start.y, item.y) }
        now.set(item, at)
        Object.assign(frame, at)
        frame.group.setAttribute('transform', `translate(${at.x - item.x},${at.y - item.y})`)
        frame.group.style.opacity = start.seen || p >= 1 ? '' : String(p)
        if (frame.link) {
          const parent = { ...item.parent!, ...now.get(item.parent!)! }
          frame.link.setAttribute('d', linkPath({ ...item, ...at, parent }))
          frame.link.style.opacity = frame.group.style.opacity
        }
      }
      for (const { old, dx, dy, tx, ty } of gone) {
        if (p >= 1) {
          old.group.remove()
          old.link?.remove()
          continue
        }
        old.group.setAttribute('transform', `translate(${dx + tx * p},${dy + ty * p})`)
        old.group.style.opacity = String(1 - p)
        if (old.link) old.link.style.opacity = String((1 - p) ** 2)
      }
      this.decorate()
    })
  }

  /** Draw panels and relationships around wherever the nodes are right now. */
  private decorate(): void {
    const { ids, groups, links } = this.extra
    this.drawn = shapes(this.placed, ids, groups, links, (item) => this.frames.get(item.node.key) ?? item)
    const picked = (kind: Chosen['kind'], id: string) => (this.chosen?.kind === kind && this.chosen.id === id ? ' selected' : '')
    this.panelLayer.replaceChildren(...this.drawn.panels.map(({ group, rect }) => {
      const g = el('g', { class: `panel${picked('group', group.id)}`, 'data-group': group.id })
      if (group.color) g.style.setProperty('--tint', group.color)
      g.append(el('rect', { x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 12 }))
      const title = el('text', { class: 'panel-title', x: rect.x + 10, y: rect.y + 17 })
      title.textContent = group.title
      g.append(title)
      return g
    }))
    this.relationLayer.replaceChildren(...this.drawn.curves.map((curve) => {
      const selected = picked('link', curve.link.id)
      const g = this.relation(curve.link, selected)
      g.append(el('path', { class: 'relation-hit', d: curve.d }), el('path', { class: 'relation-halo', d: curve.d }),
        el('path', { class: 'relation-line', d: curve.d }))
      for (const d of curve.arrows) g.append(el('path', { class: 'relation-arrow', d }))
      if (selected) {
        for (const [cx, cy] of [curve.points[0]!, curve.points[3]!]) g.append(el('circle', { class: 'relation-anchor', cx, cy, r: 4 }))
      }
      return g
    }))
    // Labels sit above the nodes, so a long one is never hidden.
    // A selected relationship without a label shows an empty pill, so it cannot be missed.
    this.overlay.replaceChildren(...this.drawn.curves.filter((c) => c.link.label || picked('link', c.link.id)).map((curve) => {
      const g = this.relation(curve.link, picked('link', curve.link.id))
      if (!curve.link.label) {
        const [x, y] = curve.mid
        g.append(el('rect', { class: 'pill empty', x: x - 11, y: y - 6, width: 22, height: 12, rx: 6 }))
        return g
      }
      const width = textWidth(curve.link.label) + 14
      const [x, y] = curve.mid
      g.append(el('rect', { class: 'pill', x: x - width / 2, y: y - 10, width, height: 20, rx: 10 }))
      const text = el('text', { class: 'pill-text', x, y: y + 4 })
      text.textContent = curve.link.label
      g.append(text)
      return g
    }))
    this.showHandle(this.handleAt)
  }

  private relation(link: Link, selected: string): SVGGElement {
    const hover = this.hovered === link.id ? ' hover' : ''
    const g = el('g', { class: `relation${link.dashed ? ' dashed' : ''}${selected}${hover}`, 'data-link': link.id })
    if (link.color) g.style.setProperty('--tint', link.color)
    return g
  }

  /** A node's or panel's box in map coordinates. */
  rectOf(target: Target): Rect | null {
    if ('group' in target) return this.drawn.panels.find((p) => p.group.id === target.group)?.rect ?? null
    const item = this.placed.find((p) => p.node.id === target.node)
    return item ? { x: item.x, y: item.y, w: item.node.w, h: item.node.h } : null
  }

  /** Where a relationship's label is, in map coordinates. */
  midOf(link: string): [number, number] | null {
    return this.drawn.curves.find((c) => c.link.id === link)?.mid ?? null
  }

  /** The dot to drag a relationship out of: the outer top corner of a node, the right edge of a panel. */
  showHandle(target: Target | null): void {
    this.handleAt = target
    const rect = target && this.rectOf(target)
    if (!rect) {
      this.handle.setAttribute('visibility', 'hidden')
      this.handleHit.setAttribute('visibility', 'hidden')
      return
    }
    const left = 'node' in target! && this.placed.find((p) => p.node.id === target.node)?.side === -1
    this.handle.setAttribute('cx', String(left ? rect.x - 8 : rect.x + rect.w + 8))
    this.handle.setAttribute('cy', String('group' in target! ? rect.y + rect.h / 2 : rect.y - 1))
    this.handle.setAttribute('visibility', 'visible')
    this.handleHit.setAttribute('visibility', 'visible')
    this.handleHit.setAttribute('cx', this.handle.getAttribute('cx')!)
    this.handleHit.setAttribute('cy', String(Number(this.handle.getAttribute('cy')) - ('group' in target! ? 0 : 7)))
  }

  get handleTarget(): Target | null {
    return this.handleAt
  }

  /** The curve being dragged out, to a point or snapped onto a target. */
  preview(from: Target | null, to?: Target | [number, number]): void {
    const a = from && this.rectOf(from)
    const b = to && (Array.isArray(to) ? { x: to[0], y: to[1], w: 0, h: 0 } : this.rectOf(to))
    for (const node of this.scene.querySelectorAll('.drop-link')) node.classList.remove('drop-link')
    if (to && !Array.isArray(to)) {
      const selector = 'node' in to ? `.node[data-id="${to.node}"]` : `.panel[data-group="${to.group}"]`
      this.scene.querySelector(selector)?.classList.add('drop-link')
    }
    if (!a || !b) return this.ghost.setAttribute('d', '')
    const [x1, y1] = [a.x + (b.x + b.w / 2 >= a.x + a.w / 2 ? a.w : 0), a.y + a.h / 2]
    const [x2, y2] = [b.x + (Array.isArray(to) || b.x >= x1 ? 0 : b.w), b.y + b.h / 2]
    const mid = (x1 + x2) / 2
    this.ghost.setAttribute('d', `M${x1},${y1}C${mid},${y1} ${mid},${y2} ${x2},${y2}`)
  }

  /** The line showing where a dropped node lands among its siblings; null takes it away. */
  insertion(at: { id: string; position: 'before' | 'after' } | null): void {
    const item = at && this.placed.find((p) => p.node.id === at.id)
    if (!item) return this.insertMark.replaceChildren()
    const y = at!.position === 'before' ? item.y - 5 : item.y + item.node.h + 5
    const [from, to] = [item.x - 4, item.x + item.node.w + 4]
    // The dot sits at the end the branch comes from.
    this.insertMark.replaceChildren(el('line', { x1: from, y1: y, x2: to, y2: y }), el('circle', { cx: item.side === -1 ? to : from, cy: y, r: 4 }))
  }

  choose(chosen: Chosen | null): void {
    this.chosen = chosen
    if (chosen) {
      this.marked.clear()
      this.select(null)
      for (const g of this.scene.querySelectorAll('.node.marked')) g.classList.remove('marked')
    }
    this.decorate()
    this.onSelection()
  }

  mark(ids: Iterable<string>): void {
    this.marked = new Set(ids)
    for (const group of this.scene.querySelectorAll('.node')) {
      group.classList.toggle('marked', this.marked.has(group.getAttribute('data-id') ?? ''))
    }
    this.onSelection()
  }

  /** Everything drawn, with room around it. */
  extent(): { x: number; y: number; width: number; height: number } {
    const base = bounds(this.placed)
    const rects: Rect[] = [{ x: base.x, y: base.y, w: base.width, h: base.height }]
    const pad = (x: number, y: number, w: number, h: number) => rects.push({ x: x - 12, y: y - 12, w: w + 24, h: h + 24 })
    for (const { rect } of this.drawn.panels) pad(rect.x, rect.y, rect.w, rect.h)
    for (const { points, mid, link } of this.drawn.curves) {
      for (let t = 0; t <= 1; t += 0.125) {
        const [a, b, c, d] = points as [number, number][]
        const at = (i: 0 | 1) => (1 - t) ** 3 * a![i] + 3 * (1 - t) ** 2 * t * b![i] + 3 * (1 - t) * t * t * c![i] + t ** 3 * d![i]
        pad(at(0), at(1), 0, 0)
      }
      const width = link.label ? textWidth(link.label) + 14 : 0
      pad(mid[0] - width / 2, mid[1] - 10, width, 20)
    }
    const all = union(rects)
    return { x: all.x, y: all.y, width: all.w, height: all.h }
  }

  /** Jump to the final geometry, for exports and measurements. */
  settle(): void {
    this.nodeMotion.finish()
    this.viewMotion.finish()
    if (this.painting) this.paintNow()
  }

  private apply(): void {
    this.scene.setAttribute('transform', `translate(${this.shown.x},${this.shown.y}) scale(${this.shown.k})`)
  }

  private moveView(next: { x: number; y: number; k: number }, smooth: boolean): void {
    this.view = next
    this.onView()
    cancelAnimationFrame(this.painting)
    this.painting = 0
    const from = { ...this.shown }
    const paint = (p: number) => {
      this.shown = {
        x: from.x + (next.x - from.x) * p,
        y: from.y + (next.y - from.y) * p,
        k: from.k + (next.k - from.k) * p
      }
      this.apply()
    }
    this.viewMotion.cancel()
    if (smooth) this.viewMotion.run(paint)
    else paint(1)
  }

  /** Stop a glide where it is, so that a hand on the map starts from what is on screen. */
  hold(): void {
    if (!this.viewMotion.running) return
    this.viewMotion.cancel()
    this.view = { ...this.shown }
  }

  /** Follow a gesture: only the transform changes, at most once per frame. */
  private follow(next: { x: number; y: number; k: number }): void {
    this.view = next
    this.onView()
    // CSS transitions would lag behind a moving map.
    if (!this.settling) this.svg.classList.add('moving')
    clearTimeout(this.settling)
    this.settling = window.setTimeout(() => {
      this.settling = 0
      this.svg.classList.remove('moving')
    }, 160)
    // A hidden page gets no animation frames.
    if (document.visibilityState !== 'visible') return this.paintNow()
    this.painting ||= requestAnimationFrame(() => this.paintNow())
  }

  private paintNow(): void {
    cancelAnimationFrame(this.painting)
    this.painting = 0
    this.shown = { ...this.view }
    this.apply()
  }

  /** The map's place in the window, read once per gesture: reading it after a repaint forces a layout. */
  private bounds(): DOMRect {
    if (!this.area || !this.settling) this.area = this.svg.getBoundingClientRect()
    return this.area
  }

  /** `view` scaled by `factor` around a point of the map's box. */
  private scaled(factor: number, cx: number, cy: number): { x: number; y: number; k: number } {
    const { x, y, k: old } = this.view
    // A very large map may have been fitted below the minimum: zooming out must not jump in.
    const k = Math.min(Math.max(MAX_ZOOM, old), Math.max(Math.min(MIN_ZOOM, old), old * factor))
    return { x: cx - ((cx - x) / old) * k, y: cy - ((cy - y) / old) * k, k }
  }

  /** Dragging and scrolling follow the pointer with no delay. */
  pan(dx: number, dy: number): void {
    this.hold()
    this.follow({ x: this.view.x + dx, y: this.view.y + dy, k: this.view.k })
  }

  /** Buttons, keys (no point) and mouse notches (`smooth`) glide; a pinch is immediate. */
  zoom(factor: number, clientX?: number, clientY?: number, smooth = clientX === undefined): void {
    const box = this.bounds()
    const cx = clientX === undefined ? box.width / 2 : clientX - box.left
    const cy = clientY === undefined ? box.height / 2 : clientY - box.top
    if (!smooth) {
      this.hold()
      return this.follow(this.scaled(factor, cx, cy))
    }
    this.moveView(this.scaled(factor, cx, cy), true)
  }

  /** Two fingers: scale by how far they spread, around their midpoint, and move with it. */
  pinch(factor: number, clientX: number, clientY: number, dx: number, dy: number): void {
    this.hold()
    const box = this.bounds()
    // Anchor where the midpoint was, then carry it to where it is now.
    const next = this.scaled(factor, clientX - dx - box.left, clientY - dy - box.top)
    this.follow({ x: next.x + dx, y: next.y + dy, k: next.k })
  }

  /** Returns false while the map has no size to fit into. */
  fit(smooth = true): boolean {
    const box = this.container.getBoundingClientRect()
    if (!box.width || !box.height || !this.placed.length) return false
    const b = this.extent()
    const height = box.height - this.topInset
    const k = Math.min(1.4, (box.width - 24) / b.width, (height - 24) / b.height)
    this.moveView({ k, x: box.width / 2 - (b.x + b.width / 2) * k, y: this.topInset + height / 2 - (b.y + b.height / 2) * k }, smooth)
    return true
  }

  /** Show the map point `cx, cy` in the middle at zoom `k`. False while the map has no size. */
  place({ cx, cy, k }: { cx: number; cy: number; k: number }): boolean {
    const box = this.container.getBoundingClientRect()
    if (!box.width || !box.height || !this.placed.length) return false
    this.moveView({ k, x: box.width / 2 - cx * k, y: box.height / 2 - cy * k }, false)
    return true
  }

  select(id: string | null): void {
    this.selected = id
    if (id && this.chosen) {
      this.chosen = null
      this.decorate()
    }
    for (const group of this.scene.querySelectorAll('.node')) {
      group.classList.toggle('selected', group.getAttribute('data-id') === id)
    }
    this.onSelection()
  }

  /** Mark search results, now and after later renders. */
  highlight(ids: string[], active: string | null): void {
    this.matches = new Set(ids)
    this.activeMatch = active
    for (const group of this.scene.querySelectorAll('.node')) {
      const id = group.getAttribute('data-id')
      group.classList.toggle('match', !!id && this.matches.has(id))
      group.classList.toggle('match-active', !!id && id === active)
    }
  }

  /** Bring a node to the middle of the view. */
  center(id: string): void {
    const item = this.placed.find((p) => p.node.id === id)
    const box = this.container.getBoundingClientRect()
    if (!item || !box.width) return
    const { k } = this.view
    this.moveView({ k, x: box.width / 2 - (item.x + item.node.w / 2) * k, y: (box.height + this.topInset) / 2 - (item.y + item.node.h / 2) * k }, true)
  }

  /** Centre a node if it is off screen. */
  reveal(id: string): void {
    const item = this.placed.find((p) => p.node.id === id)
    const box = this.container.getBoundingClientRect()
    if (!item || !box.width) return
    const { x, y, k } = this.view
    const left = item.x * k + x
    const top = item.y * k + y
    if (left < 0 || top < this.topInset || left + item.node.w * k > box.width || top + item.node.h * k > box.height) {
      this.moveView({ k, x: box.width / 2 - (item.x + item.node.w / 2) * k, y: (box.height + this.topInset) / 2 - (item.y + item.node.h / 2) * k }, true)
    }
  }
}
