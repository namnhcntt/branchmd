// What the person chose about how one file looks, kept across the editor being torn down and
// made again (Orca does that when its tab is switched away). The frame is not told the file's
// path, so a file is recognised by what is in it.
import type { Layout } from '../core/options.ts'

/** The point of the map in the middle of the view, and the zoom. */
export interface View { cx: number; cy: number; k: number }

export interface ViewState {
  mode?: 'split' | 'map' | 'markdown'
  /** A pick, and what the file itself said when it was made: once the file says otherwise, the file wins. */
  layout?: { value: Layout; over: string } | null
  theme?: { value: string; over: string } | null
  /** The theme of a file that names none. */
  remembered?: string
  folds?: [string, boolean][]
  /** Null while the map is simply fitted to the window. */
  view?: View | null
}

export interface Identity {
  hash: string
  /** The title, and the first branches: enough to know the file again after it changed elsewhere. */
  name: string
  branches: string[]
}

type Entry = Identity & { id: string; state: ViewState }

export const VIEW_KEY = 'view-state'
/** Files remembered; the one used longest ago is forgotten first. */
export const VIEW_LIMIT = 60

export function identity(text: string, name: string, branches: string[]): Identity {
  const source = text.replace(/\r\n?/g, '\n')
  let hash = 0x811c9dc5
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 0x01000193)
  return { hash: `${source.length}:${(hash >>> 0).toString(36)}`, name, branches: branches.slice(0, 20) }
}

/** The same title and at least half of the branches. */
function alike(a: Identity, b: Identity): boolean {
  if (!a.name || a.name !== b.name) return false
  const shared = a.branches.filter((branch) => b.branches.includes(branch)).length
  return shared * 2 >= Math.max(a.branches.length, b.branches.length)
}

export function viewStore(storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const read = (): Entry[] => {
    try {
      const list = JSON.parse(storage.getItem(VIEW_KEY) ?? '[]')
      return Array.isArray(list) ? list.filter((e) => e && typeof e.state === 'object' && Array.isArray(e.branches)) : []
    } catch {
      return []
    }
  }
  return {
    /** `id` is what to save under. A file only recognised by its outline gets its own, so the other keeps its state. */
    load(file: Identity): { id: string; state: ViewState } {
      const entries = read()
      const exact = entries.find((e) => e.hash === file.hash)
      const found = exact ?? entries.find((e) => alike(e, file))
      return { id: exact?.id ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`, state: found?.state ?? {} }
    },
    save(id: string, file: Identity, state: ViewState): void {
      const entries = [{ ...file, id, state }, ...read().filter((e) => e.id !== id)].slice(0, VIEW_LIMIT)
      try {
        storage.setItem(VIEW_KEY, JSON.stringify(entries))
      } catch {
        // Storage full or refused: the view is only forgotten.
      }
    }
  }
}
