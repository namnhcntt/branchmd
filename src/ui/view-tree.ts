import hljs from 'highlight.js/lib/common'
import { md } from '../core/md.ts'
import { splitLabel } from '../core/markers.ts'
import { textStyles } from '../core/typography.ts'
import { noteText, viewRoot, type CalloutType, type Doc, type MapNode } from '../core/parse.ts'
import type { MapOptions } from '../core/options.ts'
import type { ViewNode } from '../core/layout.ts'
import type { DiagramDoc } from '../core/diagram.ts'
import type { Extra } from './map.ts'
import { themeById } from '../core/themes.ts'

md.options.highlight = (code, language) =>
  language && hljs.getLanguage(language) ? hljs.highlight(code, { language }).value : ''
// The frame has no network and no path to the document, so an image shows as its description.
md.renderer.rules.image = (tokens, i) => `<span class="image">🖼 ${md.utils.escapeHtml(tokens[i]!.content || 'image')}</span>`

export const CALLOUT_ICONS: Record<CalloutType, string> = {
  NOTE: 'ℹ️', TIP: '💡', IMPORTANT: '❗', WARNING: '⚠️', CAUTION: '🛑'
}

/** Callouts sit above the label inside the node's own box, so the layout never overlaps them. */
function callouts(node: MapNode): string {
  if (!node.callouts.length) return ''
  const cards = node.callouts.map((c, i) => {
    const kind = c.type.toLowerCase()
    const title = c.header.replace(/^[+-]/, '').trim() || c.type[0] + kind.slice(1)
    return `<div class="callout callout-${kind}" data-callout="${i}"><div class="callout-title">${CALLOUT_ICONS[c.type]} ` +
      `${md.utils.escapeHtml(title)}</div>${md.render(c.text)}</div>`
  })
  return `<div class="callouts">${cards.join('')}</div>`
}

function html(node: MapNode, doc: Doc, title: string): string {
  if (node.type === 'root') return md.utils.escapeHtml(title)
  if (node.type === 'code' || node.type === 'table' || node.type === 'math') {
    // Strip the block's indentation so a fence nested in a list still renders as a fence.
    const indent = new RegExp(`^[ \\t]{0,${node.indent}}`, 'gm')
    return md.render(node.text.replace(indent, ''))
  }
  const box = node.checked === null ? '' : `<span class="check${node.checked ? ' on' : ''}"></span>`
  const note = node.notes.length
    ? ` <span class="note-badge" title="${md.utils.escapeHtml(noteText(doc, node))}">📝</span>` : ''
  let label = box + (md.renderInline(node.text) || '&nbsp;') + note
  if (node.fg || node.size) {
    label = `<div class="label${node.size ? ` size-${node.size}` : ''}"${node.fg ? ` style="color:${node.fg}"` : ''}>${label}</div>`
  }
  return callouts(node) + label
}

/** Turn a parsed document into what the map draws. `folds` holds the person's fold choices. */
export function viewTree(
  doc: Doc, options: MapOptions, folds: Map<string, boolean>, theme: string,
  top: MapNode = viewRoot(doc), prefix = '', hue = 0
): ViewNode {
  const palette = themeById(theme).palette
  let colors = 0
  // `inherited` is the colour an ancestor set for its whole branch.
  const visit = (node: MapNode, depth: number, key: string, color: string, inherited: string | null): ViewNode => {
    const seen = new Map<string, number>()
    const folded = folds.get(key) ??
      (options.initialExpandLevel >= 0 && depth >= options.initialExpandLevel && node.children.length > 0)
    return {
      id: node.id,
      key,
      type: node.type,
      html: html(node, doc, options.title || 'Mind map'),
      color,
      checked: node.checked,
      folded,
      w: 0,
      h: 0,
      children: node.children.map((child) => {
        // Flags, icons and numbers do not identify a node, so changing them keeps it folded.
        const name = child.type === 'heading' || child.type === 'item'
          // Formatting a title does not make it another node.
          ? textStyles(splitLabel(child.text, child.type === 'heading').rest).inner
          : child.text
        const n = seen.get(name) ?? 0
        seen.set(name, n + 1)
        const freeze = options.colorFreezeLevel
        const own = freeze <= 0 || depth + 1 < freeze
        const automatic = own ? palette[colors++ % palette.length]! : color
        const chosen = child.color ?? inherited
        return visit(child, depth + 1, `${key}/${name}#${n}`, chosen ?? automatic, chosen)
      })
    }
  }
  colors = hue
  return visit(top, 0, prefix, top.color ?? palette[hue % palette.length]!, top.color)
}

/** The standalone trees, panels and relationships of a file. */
export function viewExtra(model: DiagramDoc, options: MapOptions, folds: Map<string, boolean>, theme: string): Extra {
  const floats = model.float.root.children.map((node, n) => {
    // The `~` marks a standalone tree's fold keys, and tells the map how to draw its head.
    const tree = viewTree(model.float, options, folds, theme, node, `~${n}`, n)
    const [x, y] = node.pos ?? [-40, 160 + n * 50]
    return { tree, x, y }
  })
  return { floats, groups: model.data.groups, links: model.data.links, ids: Object.fromEntries(model.byUid) }
}
