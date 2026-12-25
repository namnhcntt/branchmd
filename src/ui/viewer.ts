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
/** Pointers down on the map: one pans, two pinch. */
const down = new Map<number, { x: number; y: number }>()
map.svg.addEventListener('pointerdown', (event) => {
  if (event.isPrimary) down.clear()
  if ((event.target as Element).closest('.fold, .fold-hit, a')) return
  down.set(event.pointerId, { x: event.clientX, y: event.clientY })
  map.svg.setPointerCapture(event.pointerId)
})
map.svg.addEventListener('pointermove', (event) => {
  const at = down.get(event.pointerId)
  if (!at) return
  const [a, b] = [...down.values()].map((p) => ({ ...p }))
  const [dx, dy] = [event.clientX - at.x, event.clientY - at.y]
  at.x = event.clientX
  at.y = event.clientY
  if (!b) return map.pan(dx, dy)
  const [c, d] = [...down.values()]
  const spread = Math.hypot(a!.x - b.x, a!.y - b.y)
  const [mx, my] = [(c!.x + d!.x) / 2, (c!.y + d!.y) / 2]
  map.pinch(spread ? Math.hypot(c!.x - d!.x, c!.y - d!.y) / spread : 1, mx, my, mx - (a!.x + b.x) / 2, my - (a!.y + b.y) / 2)
})
for (const type of ['pointerup', 'pointercancel'] as const) map.svg.addEventListener(type, (event) => down.delete(event.pointerId))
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
