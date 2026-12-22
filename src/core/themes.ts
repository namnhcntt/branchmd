/** Map themes. `auto` follows Orca; the others set their own colours (see map.css). */
export const PALETTE = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#17a2b8', '#bcbd22']

export const THEMES = [
  { id: 'auto', name: 'Auto (Orca)', palette: PALETTE },
  { id: 'vibrant', name: 'Vibrant', palette: ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#009bc2', '#f032e6', '#7a9e00'] },
  { id: 'pastel', name: 'Pastel', palette: ['#e58c8a', '#7fb8a4', '#8aa6e0', '#e3a86b', '#b595d6', '#6fbcd1', '#d99ac0', '#a3b86c'] },
  { id: 'ocean', name: 'Ocean', palette: ['#0077b6', '#00a6a6', '#023e8a', '#2a9d8f', '#4895ef', '#006d77', '#5e60ce', '#0096c7'] },
  { id: 'sunset', name: 'Sunset', palette: ['#d00000', '#e85d04', '#9d0208', '#f48c06', '#7b2cbf', '#c9184a', '#b5651d', '#ff4d6d'] },
  { id: 'minimal', name: 'Minimal', palette: ['#6b7280'] },
  { id: 'neon', name: 'Neon Dark', palette: ['#00f5d4', '#f15bb5', '#fee440', '#00bbf9', '#9b5de5', '#39ff14', '#ff6d00', '#ff206e'] }
]

export const themeById = (id: string) => THEMES.find((t) => t.id === id) ?? THEMES[0]!

/** Swatches offered for a branch's own colour. */
export const BRANCH_COLORS = [
  { color: '#e6194b', name: 'Red' }, { color: '#f58231', name: 'Orange' }, { color: '#ffb000', name: 'Amber' },
  { color: '#3cb44b', name: 'Green' }, { color: '#00b8a9', name: 'Teal' }, { color: '#1e90ff', name: 'Blue' },
  { color: '#7b4dff', name: 'Violet' }, { color: '#f032e6', name: 'Magenta' }
]

/** A branch colour, stored as an HTML comment at the end of the node's label. */
export const COLOR_COMMENT = /[ \t]*<!--[ \t]*color:[ \t]*(#[0-9a-fA-F]{3,8})[ \t]*-->/
export const colorComment = (color: string | null): string => (color ? ` <!-- color:${color} -->` : '')
