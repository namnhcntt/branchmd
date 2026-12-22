import { bounds, layout, linkPath, type Placed, type ViewNode } from '../core/layout.ts'
import type { Layout } from '../core/options.ts'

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

/** The SVG mind map: draws a tree, and pans and zooms. Shared by the editor and exported HTML. */
export class MindMap {
  readonly svg = el('svg', { class: 'mindmap' })
  private scene = el('g')
  private measure = document.createElement('div')
  private sizes = new Map<string, [number, number]>()
  placed: Placed[] = []
  selected: string | null = null
  view = { x: 0, y: 0, k: 1 }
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
    for (const item of this.placed) {
      const { node, x, y, side } = item
      if (item.parent) {
        links.append(el('path', { class: 'link', d: linkPath(item), stroke: node.color }))
      }
      const group = el('g', { class: `node${side === -1 ? ' left' : side === 0 ? ' root' : ''}`, 'data-id': node.id })
      if (node.id === this.selected) group.classList.add('selected')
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
    }
    this.scene.replaceChildren(links, nodes)
    this.apply()
  }

  private apply(): void {
    this.scene.setAttribute('transform', `translate(${this.view.x},${this.view.y}) scale(${this.view.k})`)
  }

  pan(dx: number, dy: number): void {
    this.view.x += dx
    this.view.y += dy
    this.apply()
  }

  zoom(factor: number, clientX?: number, clientY?: number): void {
    const box = this.svg.getBoundingClientRect()
    const cx = clientX === undefined ? box.width / 2 : clientX - box.left
    const cy = clientY === undefined ? box.height / 2 : clientY - box.top
    const k = Math.min(4, Math.max(0.1, this.view.k * factor))
    this.view.x = cx - ((cx - this.view.x) / this.view.k) * k
    this.view.y = cy - ((cy - this.view.y) / this.view.k) * k
    this.view.k = k
    this.apply()
  }

  /** Returns false while the map has no size to fit into. */
  fit(): boolean {
    const box = this.container.getBoundingClientRect()
    if (!box.width || !box.height || !this.placed.length) return false
    const b = bounds(this.placed)
    const k = Math.min(1.4, (box.width - 24) / b.width, (box.height - 24) / b.height)
    this.view = { k, x: box.width / 2 - (b.x + b.width / 2) * k, y: box.height / 2 - (b.y + b.height / 2) * k }
    this.apply()
    return true
  }

  select(id: string | null): void {
    this.selected = id
    for (const group of this.scene.querySelectorAll('.node')) {
      group.classList.toggle('selected', group.getAttribute('data-id') === id)
    }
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
      this.view.x = box.width / 2 - (item.x + item.node.w / 2) * k
      this.view.y = box.height / 2 - (item.y + item.node.h / 2) * k
      this.apply()
    }
  }
}
