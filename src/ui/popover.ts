import { CALLOUT_TYPES, type CalloutType } from '../core/parse.ts'

export interface PopoverRequest {
  title: string
  text: string
  /** Set for callouts: shows the type selector. */
  type?: CalloutType
  /** Null when there is nothing to remove yet. */
  onRemove: (() => void) | null
  onSave: (text: string, type: CalloutType) => boolean
}

/** The small editor for a note or callout. */
export function popover(box: HTMLElement, done: () => void) {
  const heading = box.querySelector('h2')!
  const select = box.querySelector('select')!
  const area = box.querySelector('textarea')!
  const remove = box.querySelector<HTMLButtonElement>('[data-popover="remove"]')!
  let request: PopoverRequest | null = null
  for (const type of CALLOUT_TYPES) select.add(new Option(type[0] + type.slice(1).toLowerCase(), type))

  const close = () => {
    if (box.hidden) return
    box.hidden = true
    request = null
    done()
  }
  const heading3 = box.querySelector<HTMLButtonElement>('[data-format="#"]')!
  /** Wrap the selected text in `mark`, or take it off again; `#` makes its lines a heading. */
  const format = (mark: string) => {
    let { selectionStart: from, selectionEnd: to, value } = area
    let next: string
    if (mark === '#') {
      from = value.lastIndexOf('\n', from - 1) + 1
      const end = value.indexOf('\n', to)
      to = end < 0 ? value.length : end
      const lines = value.slice(from, to).split('\n')
      const on = lines.every((l) => l.startsWith('### '))
      next = lines.map((l) => (on ? l.slice(4) : `### ${l.replace(/^#{1,6} /, '')}`)).join('\n')
      area.setRangeText(next, from, to, 'select')
    } else if (value.slice(from - mark.length, from) === mark && value.slice(to, to + mark.length) === mark &&
      // A lone `*` inside `**bold**` is not italic.
      !(mark === '*' && value[from - 2] === '*' && value[from - 3] !== '*')) {
      area.setRangeText(value.slice(from, to), from - mark.length, to + mark.length, 'select')
    } else {
      area.setRangeText(`${mark}${value.slice(from, to)}${mark}`, from, to, 'end')
      area.setSelectionRange(from + mark.length, to + mark.length)
    }
    area.focus()
  }
  // Keep the text on screen when saving was refused.
  const save = () => {
    if (request && request.onSave(area.value, select.value as CalloutType)) close()
  }
  box.addEventListener('click', (event) => {
    const mark = (event.target as Element).closest<HTMLElement>('[data-format]')?.dataset.format
    if (mark) return format(mark)
    const action = (event.target as Element).closest<HTMLElement>('[data-popover]')?.dataset.popover
    if (action === 'save') save()
    else if (action === 'cancel') close()
    else if (action === 'remove') {
      request?.onRemove?.()
      close()
    }
  })
  box.addEventListener('keydown', (event) => {
    event.stopPropagation()
    if (event.isComposing) return
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (event.key === 'b' || event.key === 'i')) {
      event.preventDefault()
      return format(event.key === 'b' ? '**' : '*')
    }
    if (event.key === 'Escape') close()
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      save()
    }
  })
  return {
    close,
    open(next: PopoverRequest): void {
      request = next
      heading.textContent = next.title
      select.hidden = !next.type
      heading3.hidden = !next.type
      select.value = next.type ?? 'NOTE'
      area.value = next.text
      remove.hidden = !next.onRemove
      box.hidden = false
      area.focus()
    }
  }
}
