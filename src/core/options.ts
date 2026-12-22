import { parse as parseYaml } from 'yaml'
import { THEMES } from './themes.ts'

export type Layout = 'two-sided' | 'right'

export interface MapOptions {
  colorFreezeLevel: number
  initialExpandLevel: number
  maxWidth: number
  layout: Layout
  title: string
  /** `markmap.theme`; empty when the file names none. */
  theme: string
}

export const DEFAULTS: MapOptions = {
  colorFreezeLevel: 2, initialExpandLevel: -1, maxWidth: 320, layout: 'two-sided', title: '', theme: ''
}

/** `markmap:` options from the YAML frontmatter; anything missing or malformed keeps its default. */
export function readOptions(frontmatter: string): MapOptions {
  const options = { ...DEFAULTS }
  let data: any
  try {
    data = parseYaml(frontmatter.replace(/^\uFEFF?---[ \t]*/, '').replace(/(---|\.\.\.)\s*$/, ''))
  } catch {
    return options
  }
  if (!data || typeof data !== 'object') return options
  if (typeof data.title === 'string') options.title = data.title
  const markmap = data.markmap && typeof data.markmap === 'object' ? data.markmap : {}
  for (const key of ['colorFreezeLevel', 'initialExpandLevel', 'maxWidth'] as const) {
    if (Number.isFinite(markmap[key])) options[key] = markmap[key]
  }
  // markmap uses 0 for "no limit".
  if (options.maxWidth <= 0) options.maxWidth = 2000
  if (THEMES.some((t) => t.id === markmap.theme)) options.theme = markmap.theme
  const layout = markmap.layout ?? data.layout
  if (layout === 'right' || layout === 'one-sided') options.layout = 'right'
  if (layout === 'two-sided' || layout === 'balanced') options.layout = 'two-sided'
  return options
}
