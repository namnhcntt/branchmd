/** The floating search bar. The page decides what matches and how a match is shown. */
export function searchBar(box: HTMLElement, hooks: {
  find: (query: string) => string[]
  /** Highlight every match; `reveal` also unfolds, selects and centres the active one. */
  show: (ids: string[], active: string | null, reveal: boolean) => void
  done: () => void
}) {
  const input = box.querySelector('input')!
  const count = box.querySelector('output')!
  let ids: string[] = []
  let at = 0

  const paint = (reveal: boolean) => {
    count.textContent = input.value ? `${ids.length ? at + 1 : 0} / ${ids.length}` : ''
    hooks.show(ids, ids[at] ?? null, reveal)
  }
  const step = (by: number) => {
    if (!ids.length) return
    at = (at + by + ids.length) % ids.length
    paint(true)
  }
  const close = () => {
    if (box.hidden) return
    box.hidden = true
    ids = []
    hooks.show([], null, false)
    hooks.done()
  }
  input.addEventListener('input', () => {
    ids = hooks.find(input.value)
    at = 0
    paint(true)
  })
  box.addEventListener('keydown', (event) => {
    event.stopPropagation()
    if (event.isComposing) return
    const again = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f'
    if (event.key === 'Escape') close()
    else if (event.key === 'Enter' && event.target === input) step(event.shiftKey ? -1 : 1)
    else if (again) input.select()
    else return
    event.preventDefault()
  })
  box.addEventListener('click', (event) => {
    const action = (event.target as Element).closest<HTMLElement>('[data-search]')?.dataset.search
    if (action === 'close') close()
    else if (action) step(action === 'next' ? 1 : -1)
  })
  return {
    close,
    open(): void {
      const was = box.hidden
      box.hidden = false
      input.focus()
      input.select()
      if (was && input.value) {
        ids = hooks.find(input.value)
        at = 0
        paint(true)
      }
    },
    /** After the document changes, keep the highlights true without moving the view. */
    refresh(): void {
      if (box.hidden) return
      ids = hooks.find(input.value)
      at = Math.min(at, Math.max(0, ids.length - 1))
      paint(false)
    }
  }
}
