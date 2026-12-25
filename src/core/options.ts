import { parse as parseYaml } from 'yaml'
import { THEMES } from './themes.ts'

export type Layout = 'two-sided' | 'right'

export interface MapOptions {
  colorFreezeLevel: number
  initialExpandLevel: number
  maxWidth: number
  layout: Layout
  title: string
  /** `branchmd.theme` or `markmap.theme`; empty when the file names none. */
  theme: string
}

export const DEFAULTS: MapOptions = {
  colorFreezeLevel: 2, initialExpandLevel: -1, maxWidth: 320, layout: 'two-sided', title: '', theme: ''
}

/** The layout the frontmatter itself names; empty when it names none or nothing valid. */
export function namedLayout(frontmatter: string): Layout | '' {
  const options = readOptions(frontmatter, '' as Layout)
  return options.layout
}

/** `markmap:` and `branchmd:` options from the YAML frontmatter, `branchmd:` winning; anything missing or malformed keeps its default. */
export function readOptions(frontmatter: string, layoutDefault: Layout = DEFAULTS.layout): MapOptions {
  const options = { ...DEFAULTS, layout: layoutDefault }
  let data: any
  try {
    data = parseYaml(frontmatter.replace(/^\uFEFF?---[ \t]*/, '').replace(/(---|\.\.\.)\s*$/, ''))
  } catch {
    return options
  }
  if (!data || typeof data !== 'object') return options
  if (typeof data.title === 'string') options.title = data.title
  const block = (value: unknown): any => (value && typeof value === 'object' ? value : {})
  const own = block(data.branchmd)
  const markmap = block(data.markmap)
  const merged = { ...markmap, ...own }
  for (const key of ['colorFreezeLevel', 'initialExpandLevel', 'maxWidth'] as const) {
    // A malformed value under one name does not hide a good one under the other.
    const value = [own[key], markmap[key]].find((v) => Number.isFinite(v))
    if (value !== undefined) options[key] = value
  }
  // markmap uses 0 for "no limit".
  if (options.maxWidth <= 0) options.maxWidth = 2000
  const theme = [own.theme, markmap.theme].find((v) => THEMES.some((t) => t.id === v))
  if (theme) options.theme = theme
  const layout = merged.layout ?? data.layout
  if (layout === 'right' || layout === 'one-sided') options.layout = 'right'
  if (layout === 'two-sided' || layout === 'balanced') options.layout = 'two-sided'
  return options
}
