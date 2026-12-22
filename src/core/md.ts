import MarkdownIt from 'markdown-it'
import katexPlugin from '@vscode/markdown-it-katex'

const plugin = (katexPlugin as unknown as { default?: typeof katexPlugin }).default ?? katexPlugin

const math = { throwOnError: false, trust: false }

/** Renders node labels. `html: false` keeps documents inert. */
export const md = new MarkdownIt({ html: false, linkify: true }).use(plugin, math)

/** Reads block structure. It must see HTML blocks, or the insides of `<!-- -->` would become nodes. */
export const blockMd = new MarkdownIt({ html: true }).use(plugin, math)
