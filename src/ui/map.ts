import { bounds, layout, linkPath, type Placed, type ViewNode } from '../core/layout.ts'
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
  private matches = new Set<string>()
  private activeMatch: string | null = null
  private container: HTMLElement
  onFold: (node: ViewNode) => void = () => {}

  constructor(container: HTMLElement) {
    this.container = container
    this.svg.append(this.scene)
    this.measure.className = 'measure'
    container.append(this.svg, this.measure)
    this.svg.addEventListener('wheel', (event) => {
      event.preventDefault()
      if (event.ctrlKey || event.metaKey) this.zoom(Math.exp(-event.deltaY * 0.01), event.clientX, event.clientY)
      else this.pan(-event.deltaX, -event.deltaY)
    }, { passive: false })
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

  render(root: ViewNode, mode: Layout, maxWidth: number): void {
    this.size(root, maxWidth)
    this.placed = layout(root, mode)
    const links = el('g')
    const nodes = el('g')
    this.nodeMotion.cancel()
    const before = this.frames
    const frames = new Map<string, Frame>()
    for (const item of this.placed) {
      const { node, x, y, side } = item
      const link = item.parent ? el('path', { class: 'link', d: linkPath(item), stroke: node.color }) : null
      if (link) links.append(link)
      const group = el('g', { class: `node${side === -1 ? ' left' : side === 0 ? ' root' : ''}`, 'data-id': node.id })
      if (node.id === this.selected) group.classList.add('selected')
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
          circle.addEventListener('click', (event) => {
            event.stopPropagation()
            this.onFold(node)
          })
          group.append(circle)
        }
      }
      nodes.append(group)
      frames.set(node.key, { x, y, color: node.color, html: node.html, group, link })
    }
    this.scene.replaceChildren(links, nodes)
    this.frames = frames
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
    })
  }

  /** Jump to the final geometry, for exports and measurements. */
  settle(): void {
    this.nodeMotion.finish()
    this.viewMotion.finish()
  }

  private apply(): void {
    this.scene.setAttribute('transform', `translate(${this.shown.x},${this.shown.y}) scale(${this.shown.k})`)
  }

  private moveView(next: { x: number; y: number; k: number }, smooth: boolean): void {
    this.view = next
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

  /** Dragging and scrolling follow the pointer with no delay. */
  pan(dx: number, dy: number): void {
    this.moveView({ x: this.view.x + dx, y: this.view.y + dy, k: this.view.k }, false)
  }

  zoom(factor: number, clientX?: number, clientY?: number): void {
    const box = this.svg.getBoundingClientRect()
    const cx = clientX === undefined ? box.width / 2 : clientX - box.left
    const cy = clientY === undefined ? box.height / 2 : clientY - box.top
    const k = Math.min(4, Math.max(0.1, this.view.k * factor))
    const next = { x: cx - ((cx - this.view.x) / this.view.k) * k, y: cy - ((cy - this.view.y) / this.view.k) * k, k }
    // Buttons and keys glide; a wheel or pinch carries its pointer position and is immediate.
    this.moveView(next, clientX === undefined)
  }

  /** Returns false while the map has no size to fit into. */
  fit(smooth = true): boolean {
    const box = this.container.getBoundingClientRect()
    if (!box.width || !box.height || !this.placed.length) return false
    const b = bounds(this.placed)
    const k = Math.min(1.4, (box.width - 24) / b.width, (box.height - 24) / b.height)
    this.moveView({ k, x: box.width / 2 - (b.x + b.width / 2) * k, y: box.height / 2 - (b.y + b.height / 2) * k }, smooth)
    return true
  }

  select(id: string | null): void {
    this.selected = id
    for (const group of this.scene.querySelectorAll('.node')) {
      group.classList.toggle('selected', group.getAttribute('data-id') === id)
    }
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
    this.moveView({ k, x: box.width / 2 - (item.x + item.node.w / 2) * k, y: box.height / 2 - (item.y + item.node.h / 2) * k }, true)
  }

  /** Centre a node if it is off screen. */
  reveal(id: string): void {
    const item = this.placed.find((p) => p.node.id === id)
    const box = this.container.getBoundingClientRect()
    if (!item || !box.width) return
    const { x, y, k } = this.view
    const left = item.x * k + x
    const top = item.y * k + y
    if (left < 0 || top < 0 || left + item.node.w * k > box.width || top + item.node.h * k > box.height) {
      this.moveView({ k, x: box.width / 2 - (item.x + item.node.w / 2) * k, y: box.height / 2 - (item.y + item.node.h / 2) * k }, true)
    }
  }
}
