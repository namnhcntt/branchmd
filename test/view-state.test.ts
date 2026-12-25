import assert from 'node:assert/strict'
import { test } from 'node:test'
import { namedLayout } from '../src/core/options.ts'
import { identity, KEY, LIMIT, viewStore, type ViewState } from '../src/ui/view-state.ts'

function memory() {
  const items = new Map<string, string>()
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) }
}
const file = identity('# Plan\n\n## A\n\n## B\n', 'Plan', ['A', 'B'])
const state: ViewState = {
  mode: 'map', layout: { value: 'right', over: '' }, theme: { value: 'neon', over: '' }, folds: [['/A#0', true]], view: { cx: 10, cy: -4, k: 1.7 }
}

test('view state comes back to the same file, whatever its newlines', () => {
  const storage = memory()
  const first = viewStore(storage).load(file)
  assert.deepEqual(first.state, {})
  viewStore(storage).save(first.id, file, state)
  const again = viewStore(storage).load(identity('# Plan\r\n\r\n## A\r\n\r\n## B\r\n', 'Plan', ['A', 'B']))
  assert.equal(again.id, first.id)
  assert.deepEqual(again.state, state)
})

test('a file changed elsewhere is known by its title and branches, without taking over the entry', () => {
  const storage = memory()
  const store = viewStore(storage)
  store.save('one', file, state)
  const changed = store.load(identity('# Plan\n\n## A\n\n## B\n\n## C\n', 'Plan', ['A', 'B', 'C']))
  assert.deepEqual(changed.state, state)
  assert.notEqual(changed.id, 'one')
  assert.deepEqual(store.load(identity('# Plan\n\n## X\n', 'Plan', ['X'])).state, {})
  assert.deepEqual(store.load(identity('# Else\n\n## A\n\n## B\n', 'Else', ['A', 'B'])).state, {})
})

test('only the most recently used files are kept, and damaged or full storage is harmless', () => {
  const storage = memory()
  const store = viewStore(storage)
  for (let i = 0; i <= LIMIT; i++) store.save(`id${i}`, identity(`# ${i}`, `${i}`, []), { mode: 'map' })
  assert.equal(JSON.parse(storage.getItem(KEY)!).length, LIMIT)
  assert.deepEqual(store.load(identity('# 0', '0', [])).state, {})
  storage.setItem(KEY, '{nonsense')
  assert.deepEqual(store.load(file).state, {})
  const full = viewStore({ getItem: () => null, setItem: () => { throw new Error('quota') } })
  assert.doesNotThrow(() => full.save('one', file, state))
})

test('the layout a file names is told apart from the default', () => {
  assert.equal(namedLayout(''), '')
  assert.equal(namedLayout('---\nbranchmd:\n  theme: neon\n---\n'), '')
  assert.equal(namedLayout('---\nbranchmd:\n  layout: two-sided\n---\n'), 'two-sided')
  assert.equal(namedLayout('---\nmarkmap:\n  layout: one-sided\n---\n'), 'right')
})
