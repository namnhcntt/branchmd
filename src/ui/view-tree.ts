import hljs from 'highlight.js/lib/common'
import { md } from '../core/md.ts'
import { viewRoot, type Doc, type MapNode } from '../core/parse.ts'
import type { MapOptions } from '../core/options.ts'
import type { ViewNode } from '../core/layout.ts'

export const PALETTE = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#17a2b8', '#bcbd22']

md.options.highlight = (code, language) =>
  language && hljs.getLanguage(language) ? hljs.highlight(code, { language }).value : ''
// The frame has no network and no path to the document, so an image shows as its description.
md.renderer.rules.image = (tokens, i) => `<span class="image">🖼 ${md.utils.escapeHtml(tokens[i]!.content || 'image')}</span>`

function html(node: MapNode, title: string): string {
  if (node.type === 'root') return md.utils.escapeHtml(title)
  if (node.type === 'code' || node.type === 'table' || node.type === 'math') {
    // Strip the block's indentation so a fence nested in a list still renders as a fence.
    const indent = new RegExp(`^[ \\t]{0,${node.indent}}`, 'gm')
    return md.render(node.text.replace(indent, ''))
  }
  const box = node.checked === null ? '' : `<span class="check${node.checked ? ' on' : ''}"></span>`
  return box + (md.renderInline(node.text) || '&nbsp;')
}

/** Turn a parsed document into what the map draws. `folds` holds the person's fold choices. */
export function viewTree(doc: Doc, options: MapOptions, folds: Map<string, boolean>): ViewNode {
  let colors = 0
  const visit = (node: MapNode, depth: number, key: string, color: string): ViewNode => {
    const seen = new Map<string, number>()
    const folded = folds.get(key) ??
      (options.initialExpandLevel >= 0 && depth >= options.initialExpandLevel && node.children.length > 0)
    return {
      id: node.id,
      key,
      type: node.type,
      html: html(node, options.title || 'Mind map'),
      color,
      checked: node.checked,
      folded,
      w: 0,
      h: 0,
      children: node.children.map((child) => {
        const n = seen.get(child.text) ?? 0
        seen.set(child.text, n + 1)
        const freeze = options.colorFreezeLevel
        const own = freeze <= 0 || depth + 1 < freeze
        const childColor = own ? PALETTE[colors++ % PALETTE.length]! : color
        return visit(child, depth + 1, `${key}/${child.text}#${n}`, childColor)
      })
    }
  }
  return visit(viewRoot(doc), 0, '', PALETTE[0]!)
}
