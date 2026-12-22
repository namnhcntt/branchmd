# Markmap Mind Map for Orca

Edit Markdown and an interactive mind map side by side, in both directions, inside [Orca](https://onorca.dev).

This is an unofficial community plugin. It follows the conventions of [markmap](https://markmap.js.org) and is not made or endorsed by the markmap or Orca projects.

![Two-sided layout](docs/screenshots/two-sided.png)

![One-sided layout](docs/screenshots/one-sided.png)

## Install

```sh
orca plugin install namnhcntt/orca-markmap
```

Files ending in `.mm.md` open in the mind map by default. Orca opens ordinary `.md` and `.markdown` files in Source; switch them with the editor's view toggle. **New mind map** in the `+` menu creates a `.mm.md` file.

## Features

- Split, map-only and Markdown-only views. Clicking a node moves the cursor to its line; moving the cursor highlights the node.
- Headings, bullet and ordered lists, links, bold, italic, strikethrough, inline and fenced code, tables, KaTeX math and `- [ ]` checkboxes.
- Balanced **two-sided** layout or **one-sided** (right), switchable from the toolbar.
- Fold, pan, zoom, fit, colour per branch, and Orca's light or dark theme.
- Export SVG, PNG or a standalone HTML file that folds and zooms offline.

### Editing on the map

| Keys | Action |
| --- | --- |
| Tab / Enter | Add child / sibling |
| F2 or double-click | Rename |
| Delete or Backspace | Delete node and subtree |
| Space / X | Fold / toggle checkbox |
| Alt+↑ ↓ | Move up / down |
| Alt+← → | Outdent / indent |
| Drag | Re-parent (drop on a node) or reorder (drop on its top or bottom edge) |
| Cmd/Ctrl+Z, Shift+Z, Ctrl+Y | Undo / redo |

Map edits are written back as small changes to the lines involved. Frontmatter, paragraphs, quotes, comments and untouched sections are kept as written. After each edit the document is parsed again and compared with the expected tree; an edit that Markdown cannot express (a heading inside a list item, a seventh heading level) is refused instead of guessed. Paragraphs, quotes and comments are not shown as nodes; they travel with the heading or list item that contains them.

## Frontmatter options

```yaml
---
title: Used for exports and for the centre of a map with several top headings
markmap:
  colorFreezeLevel: 2     # branches at this depth and below inherit their colour; 0 colours every node
  initialExpandLevel: -1  # -1 expands everything
  maxWidth: 320           # node width in px; 0 for no limit
  layout: two-sided       # or right
---
```

## Limits

- A file that mixes CRLF and LF line endings is saved with one style after the first edit.
- Desktop app only (the editor needs an isolated frame).
- The frame has no network, so images in nodes show as their alt text and raw HTML is not rendered.
- Code, table and math block nodes can be moved and deleted on the map; edit their content in the Markdown pane.

## Develop

```sh
npm ci
npm test              # builds editor/ and runs the unit and round-trip tests
npm run typecheck
orca plugin test . && orca plugin check .
orca plugin dev watch .
```

`editor/` is generated from `src/` by `npm run build` and committed, because Orca runs no build on install. It is not minified.

## Licence

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
