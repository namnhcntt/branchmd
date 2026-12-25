# BranchMD for Orca

BranchMD is a two-way Markdown mind-map editor inside [Orca](https://onorca.dev): edit the text or the map, side by side. Markmap-compatible.

This is an unofficial community plugin. It follows the conventions of [markmap](https://markmap.js.org) and is not made or endorsed by the markmap or Orca projects. It was called Markmap Mind Map (`orca-markmap`) before 0.3.0; if you installed it under that name, remove it and install BranchMD.

![Two-sided layout](docs/screenshots/two-sided.png)

![One-sided layout](docs/screenshots/one-sided.png)

![Flags, icons, numbering, notes and callouts](docs/screenshots/markers.png)

![Relationships, group panels, a standalone node and the selection toolbar](docs/screenshots/diagram.png)

## Install

```sh
orca plugin install namnhcntt/branchmd
```

Files ending in `.mm.md` open in the mind map by default. Orca opens ordinary `.md` and `.markdown` files in Source; switch them with the editor's view toggle. **New mind map** in the `+` menu creates a `.mm.md` file.

## Features

- Split, map-only and Markdown-only views. Clicking a node moves the cursor to its line; moving the cursor highlights the node.
- Headings, bullet and ordered lists, links, bold, italic, strikethrough, inline and fenced code, tables, KaTeX math and `- [ ]` checkboxes.
- Balanced **two-sided** layout or **one-sided** (right), switchable from the toolbar.
- Fold, pan, zoom, fit, colour per branch, and Orca's light or dark theme.
- Right-click a node for numbering, flags, icons and merging. Markers are plain emoji in front of the title, so they stay readable in any Markdown tool.
- Drag a node to reorder it: drop on the top or bottom third of a sibling, or into the space between two, and a line shows where it lands. The middle of a node makes it a child.
- Bold, italic and strikethrough per node (ordinary Markdown), plus text size (S, M, L, XL) and text colour, from the selection toolbar or the right-click menu. The note and callout editor has Bold, Italic, Strikethrough and Code buttons, and a Heading button for callouts.
- Layout, theme, pane mode, folded branches and zoom/pan come back when you switch tabs away and back.
- Drag a node with Alt (Option) to merge it into another: titles join, and children and body text move with them.
- Give a branch its own colour from the right-click menu. It is stored as `<!-- color:#hex -->` after the title and applies to the subtree.
- Seven map themes (Auto follows Orca; Vibrant, Pastel, Ocean, Sunset, Minimal, Neon Dark), saved as `branchmd.theme` (or `markmap.theme` in files that already use `markmap:`) and carried into exports.
- Paragraphs under a node show as a 📝 badge with a preview; click it to edit. GitHub/Obsidian callouts (`> [!NOTE]`, TIP, IMPORTANT, WARNING, CAUTION) show as cards on the map, editable in place.
- Layout changes, folding and zooming are animated (off when the system asks for reduced motion); dragging and scrolling stay immediate.
- Search titles, notes and callouts with Ctrl/Cmd+F; folded branches open around the match.
- Export SVG, PNG or a standalone HTML file that folds and zooms offline.

### Editing on the map

The map works without a mouse.

| Keys | Action |
| --- | --- |
| Arrows | Select |
| Any character | Retype the title (Enter saves, Esc restores) |
| Space / F2 / double-click | Edit the title |
| Ctrl/Cmd+Enter, Insert, Tab | Add child |
| Enter / Shift+Enter | Add sibling below / above |
| Ctrl/Cmd+Shift+Enter or Insert | Add parent |
| Delete / Backspace | Delete node and subtree |
| Ctrl/Cmd+T | Note (Ctrl/Cmd+Enter saves, Esc cancels) |
| Ctrl/Cmd+Shift+K or Ctrl+Alt+C | Callout |
| Shift+F10, Menu key, Ctrl/Cmd+. or Ctrl/Cmd+Shift+M | Node menu (arrows, Enter, Esc) |
| Ctrl/Cmd+F | Search (Enter / Shift+Enter: next / previous, Esc: close) |
| Alt+↑ / Alt+↓ | Move up / down |
| Alt+← / Alt+→ | Outdent / indent (mirrored on the left side) |
| Ctrl/Cmd+/ | Fold / unfold |
| Alt+Shift+0, Alt+Shift+1…5 | Fold to level 1, expand to level 1…5 |
| Ctrl/Cmd+Shift+1…5 | Toggle priority 1️⃣…5️⃣ |
| Ctrl/Cmd+Shift+X | Toggle checkbox |
| Ctrl/Cmd+B / I | Bold / italic |
| Ctrl/Cmd+L, or drag the dot | Add a relationship |
| Shift/Cmd+click, Shift+drag | Pick several nodes |
| Ctrl/Cmd+G | Group picked nodes in a panel |
| Double-click empty space | Add a standalone node |
| Right-click | Menu for a node, panel, relationship or the canvas |
| Drag / Alt+drag | Move / merge |
| Ctrl/Cmd+Z, +Shift+Z, Ctrl+Y | Undo / redo |
| Ctrl/Cmd+0, Ctrl/Cmd+= / − | Fit, zoom |
| F1 or Ctrl/Cmd+Shift+/ | This help |

Map edits are written back as small changes to the lines involved. Frontmatter, paragraphs, quotes, comments and untouched sections are kept as written. After each edit the document is parsed again and compared with the expected tree; an edit that Markdown cannot express (a heading inside a list item, a seventh heading level) is refused instead of guessed. Paragraphs, quotes and comments are not nodes; they travel with the heading or list item that contains them.

## Diagram features

- **Relationships** between any two nodes or panels: drag the dot that appears on a node or panel, or use **Link** / `Ctrl/Cmd+L`. Select one and press `F2` to label it; right-click for direction, line style and colour.
- **Standalone nodes**: double-click empty canvas or use **+ Floating**, then drag them anywhere. They take children, notes, flags and colours like any node.
- **Group panels**: pick nodes with `Shift/Cmd+click` or `Shift+drag`, then **Group** / `Ctrl/Cmd+G`, or right-click a node for **Group subtree in panel**. Ungrouping never deletes nodes.
- **Selection toolbar**: select a node, panel or relationship for its actions, colours and line style at the top of the map.
- **Highlight and zoom**: hovering or selecting a relationship highlights it and its ends; zoom follows the pointer.
- **Touch**: tap to select, double-tap to edit or add a standalone node, drag to pan or move, pinch to zoom, long-press for the menu.

Everything stays in the same Markdown file. Nodes that a relationship or panel points at get an invisible `<!-- id:n1 -->`; standalone nodes and the diagram sit in two comment-delimited blocks at the end of the file. A file that uses none of this is left exactly as it was.

## Text colour and size

They are kept in the comment after the title, with the branch colour: `- **Title** <!-- color:#1e90ff fg:#e6194b size:lg -->`. `size` is `sm`, `lg` or `xl`; no size is the normal one.

## Frontmatter options

Options go under `branchmd:` or, for markmap files, `markmap:`. With both, `branchmd:` wins.

```yaml
---
title: Used for exports and for the centre of a map with several top headings
markmap:
  colorFreezeLevel: 2     # branches at this depth and below inherit their colour; 0 colours every node
  initialExpandLevel: -1  # -1 expands everything
  maxWidth: 320           # node width in px; 0 for no limit
  layout: two-sided       # or right
  theme: ocean            # auto, vibrant, pastel, ocean, sunset, minimal or neon
---
```

## Limits

- A file that mixes CRLF and LF line endings is saved with one style after the first edit.
- Desktop app only (the editor needs an isolated frame).
- How a file looks (layout, folds, zoom and so on) is kept on this computer, not in the file. The editor is not told the file's path, so it recognises a file by its content: files with the same or very similar content can share these settings.
- A title of several lines is styled in the Markdown pane.
- The frame has no network, so images in nodes show as their alt text and raw HTML is not rendered.
- Merging keeps the target's checkbox, flag and priority; where both have one, the source's is dropped. A heading with sub-headings cannot merge into a list item.
- Underlined (`===`) headings can be flagged but not numbered.
- The host app may claim some Ctrl/Cmd shortcuts before the map sees them; the toolbar and the node menu offer the same actions.
- Code, table and math block nodes can be moved and deleted on the map; edit their content in the Markdown pane. They cannot be linked or grouped.
- Standalone nodes and main-map nodes cannot yet be dragged into each other.
- Relationship curves are not routed around nodes, so a long one can cross others.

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
