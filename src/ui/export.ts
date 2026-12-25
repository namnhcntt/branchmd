import type { ViewNode } from '../core/layout.ts'
import type { Layout } from '../core/options.ts'
import { SVG, type Extra, type MindMap } from './map.ts'
import { exportCss, viewerScript } from '../generated/assets.ts'

const VARIABLES = ['background', 'foreground', 'card', 'muted', 'border', 'primary', 'primary-foreground', 'ring', 'font-sans', 'font-mono']
const MAP_VARIABLES = ['root-bg', 'root-fg', 'root-border', 'node-bg', 'node-radius']

/** The colours in force where the map is drawn, which includes its theme. */
function themeCss(selector: string, map: MindMap): string {
  const style = getComputedStyle(map.svg)
  const body = [...VARIABLES.map((n) => `--orca-${n}`), ...MAP_VARIABLES.map((n) => `--map-${n}`)]
    .map((name) => [name, style.getPropertyValue(name).trim()])
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}:${value};`)
    .join('')
  return `${selector}{${body}}`
}

/** Math fonts are large, so only maps with math carry them. */
const css = (map: MindMap) => exportCss(map.placed.some((p) => p.node.html.includes('katex')))

export function toSvg(map: MindMap): { svg: string; width: number; height: number } {
  map.settle()
  const box = map.extent()
  const svg = map.svg.cloneNode(true) as SVGSVGElement
  svg.setAttribute('xmlns', SVG)
  svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`)
  svg.setAttribute('width', String(Math.ceil(box.width)))
  svg.setAttribute('height', String(Math.ceil(box.height)))
  svg.classList.toggle('map-dark', map.svg.parentElement!.classList.contains('map-dark'))
  svg.querySelector('g')!.removeAttribute('transform')
  svg.querySelectorAll('.handle, .handle-hit, .fold-hit, .preview, .relation-hit, .relation-halo, .relation-anchor, .pill.empty, .insert-mark').forEach((n) => n.remove())
  svg.classList.remove('moving')
  svg.querySelectorAll('.hover').forEach((n) => n.classList.remove('hover'))
  svg.querySelectorAll('.selected, .marked, .match, .match-active, .drop-link').forEach((n) => n.classList.remove('selected', 'marked', 'match', 'match-active', 'drop-link'))
  const style = document.createElementNS(SVG, 'style')
  style.textContent = `${themeCss(':root', map)}svg{background:var(--orca-background,#fff)}${css(map)}`
  svg.prepend(style)
  return { svg: new XMLSerializer().serializeToString(svg), width: box.width, height: box.height }
}

export async function toPng(map: MindMap): Promise<ArrayBuffer> {
  const { svg, width, height } = toSvg(map)
  // Stay inside Chromium's canvas limits.
  const scale = Math.min(2, 16000 / width, 16000 / height, Math.sqrt(64e6 / (width * height)))
  const image = new Image()
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * scale)
  canvas.height = Math.ceil(height * scale)
  const context = canvas.getContext('2d')!
  context.fillStyle = getComputedStyle(map.svg.parentElement!).backgroundColor
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('The map is too large for a PNG; export SVG instead')
  return blob.arrayBuffer()
}

export function toHtml(map: MindMap, root: ViewNode, mode: Layout, maxWidth: number, title: string, extra: Extra): string {
  const data = JSON.stringify({ root, layout: mode, maxWidth, extra }).replaceAll('<', '\\u003c')
  const dark = map.svg.parentElement!.classList.contains('map-dark') ? ' class="map-dark"' : ''
  const escaped = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  return `<!doctype html>
<html${dark}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">
<title>${escaped}</title>
<style>${themeCss(':root', map)}html,body,#stage{margin:0;height:100%;overflow:hidden}body{background:var(--orca-background,#fff);color:var(--orca-foreground,#111)}#tools{position:fixed;right:8px;top:8px;display:flex;gap:6px}${css(map)}</style>
</head><body><div id="stage"></div><div id="tools"><button id="layout">Layout</button><button id="fit">Fit</button></div>
<script type="application/json" id="data">${data}</script>
<script>${viewerScript.replaceAll('</script', '<\\/script')}</script>
</body></html>
`
}
