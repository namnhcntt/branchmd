// The script inside an exported HTML file: pan, zoom, fold and switch layout, no editing.
import { MindMap, type Extra } from './map.ts'
import type { ViewNode } from '../core/layout.ts'
import type { Layout } from '../core/options.ts'

const data = JSON.parse(document.getElementById('data')!.textContent!) as {
  root: ViewNode
  layout: Layout
  maxWidth: number
  extra: Extra
}
const stage = document.getElementById('stage')!
const map = new MindMap(stage)
let mode = data.layout
const draw = () => map.render(data.root, mode, data.maxWidth, data.extra)
map.onFold = (node) => {
  node.folded = !node.folded
  draw()
}
let last: { x: number; y: number } | null = null
map.svg.addEventListener('pointerdown', (event) => {
  if ((event.target as Element).closest('.fold, a')) return
  last = { x: event.clientX, y: event.clientY }
  map.svg.setPointerCapture(event.pointerId)
})
map.svg.addEventListener('pointermove', (event) => {
  if (!last) return
  map.pan(event.clientX - last.x, event.clientY - last.y)
  last = { x: event.clientX, y: event.clientY }
})
map.svg.addEventListener('pointerup', () => (last = null))
document.getElementById('fit')!.onclick = () => map.fit()
document.getElementById('layout')!.onclick = () => {
  mode = mode === 'right' ? 'two-sided' : 'right'
  draw()
  map.fit()
}
draw()
map.fit()
// Math fonts load on first use; measure again with them.
document.fonts.addEventListener('loadingdone', () => {
  map.clearSizes()
  draw()
  map.fit()
})
