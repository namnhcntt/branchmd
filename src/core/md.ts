import MarkdownIt from 'markdown-it'
import katexPlugin from '@vscode/markdown-it-katex'

const plugin = (katexPlugin as unknown as { default?: typeof katexPlugin }).default ?? katexPlugin

/** One instance for both block structure and inline rendering. `html: false` keeps documents inert. */
export const md = new MarkdownIt({ html: false, linkify: true }).use(plugin, {
  throwOnError: false,
  trust: false
})
