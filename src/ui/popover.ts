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
  // Keep the text on screen when saving was refused.
  const save = () => {
    if (request && request.onSave(area.value, select.value as CalloutType)) close()
  }
  box.addEventListener('click', (event) => {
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
      select.value = next.type ?? 'NOTE'
      area.value = next.text
      remove.hidden = !next.onRemove
      box.hidden = false
      area.focus()
    }
  }
}
