// Synthetic two-window bridge checks. No desktop runtime, network or user data.
import assert from 'node:assert/strict'
import { orderedSavedSearches, presetLists } from '../app/ui/presets.js'

globalThis.window = {}
globalThis.location = { hash: '' }
const storage = new Map([
  ['lumen.preview.saved_searches', JSON.stringify([
    { id: 'a', name: 'Alpha', query: 'alpha', kinds: [], sort: 'relevance', semantic: false, pinned: true, pinOrder: 0 },
    { id: 'b', name: 'Beta', query: 'beta', kinds: [], sort: 'relevance', semantic: false, pinned: true, pinOrder: 1 },
    { id: 'c', name: 'Gamma', query: 'gamma', kinds: [], sort: 'relevance', semantic: false, pinned: true, pinOrder: 2 },
    { id: 'u', name: 'Unpinned', query: 'unpin', kinds: [], sort: 'relevance', semantic: false },
  ])],
])
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
globalThis.addEventListener = () => {}
globalThis.removeEventListener = () => {}

const { api } = await import('../app/ui/bridge.js?saved-pin-order-main')
const { api: other } = await import('../app/ui/bridge.js?saved-pin-order-other')
let rows = await api.savedSearches()
assert.deepEqual(rows.map(row => row.id), ['a', 'b', 'c', 'u'])
const oldA = structuredClone(rows[0])
const oldB = structuredClone(rows[1])
const oldC = structuredClone(rows[2])

const moved = await other.moveSavedSearchPin(oldB, oldA)
assert.equal(moved.status, 'moved')
rows = await api.savedSearches()
assert.deepEqual(orderedSavedSearches(rows).filter(row => row.pinned).map(row => [row.id, row.pinOrder]), [['b', 0], ['a', 1], ['c', 2]])

const bytes = storage.get('lumen.preview.saved_searches')
assert.equal((await api.moveSavedSearchPin(oldA, oldB)).status, 'stale', 'expired order must be rejected')
assert.equal(storage.get('lumen.preview.saved_searches'), bytes, 'stale move must not write')
assert.equal((await api.moveSavedSearchPin(rows[1], rows[2])).status, 'stale', 'non-adjacent move must be a no-op')
assert.equal(storage.get('lumen.preview.saved_searches'), bytes)
await assert.rejects(api.deleteSavedSearch(oldB.id, oldB), /saved_search_changed/, 'stale delete must be rejected')
assert.equal(storage.get('lumen.preview.saved_searches'), bytes)

const latest = await other.savedSearches()
assert.deepEqual(orderedSavedSearches(latest).filter(row => row.pinned).map(row => row.id), ['b', 'a', 'c'])
const state = { savedSearches: latest }
const late = Promise.withResolvers()
let reads = 0
const lists = presetLists({ savedSearches: async () => { reads++; return latest } }, state, () => {})
const oldResponse = lists.saved(late.promise)
await lists.saved([{ ...latest[0], pinOrder: 2 }, { ...latest[1], pinOrder: 0 }, { ...latest[2], pinOrder: 1 }, latest[3]])
late.resolve([{ ...latest[0], pinOrder: 0 }, { ...latest[1], pinOrder: 1 }, { ...latest[2], pinOrder: 2 }, latest[3]])
await oldResponse
assert.deepEqual(state.savedSearches.slice(0, 3).map(row => row.pinOrder), [2, 0, 1], 'late response must not replace newer order')
assert.equal(reads, 0)

// Pin and unpin several rows against one snapshot. A stale last target
// must leave earlier targets untouched, including on a fallback retry.
const key = 'lumen.preview.saved_searches'
const seed = rules => storage.set(key, JSON.stringify(rules))
const rule = id => ({ ...latest[3], id, name: id, query: 'term ' + id })
const a = rule('one'), b = rule('two'), c = rule('three')
const hidden = { ...rule('hidden'), pinned: true, pinOrder: 0 }
const legacy = { legacy: 'unrecognized' }
let writes = 0, events = 0
localStorage.setItem = (k, value) => { writes++; storage.set(k, value) }
await api.on('app://presets', event => {
  assert.deepEqual(event, { kind: 'saved_searches', local: true })
  events++
})
for (const [stored, targets] of [
  [[a, b], []], [[a, b], [a, a]], [[a, b], [a, c]],
  [[a, b], [a, { ...b, name: 'Old' }]],
  [[a, b, b], [a, b]], [[a, { ...b, id: ' ' }], [a, { ...b, id: ' ' }]],
  [[a, hidden], [a, b]], [[a, hidden], [a, hidden]],
]) {
  seed(stored)
  const stale = await api.setSavedSearchPins(targets, true)
  assert.equal(stale.status, 'stale')
  assert.deepEqual(stale.searches, stored)
  assert.deepEqual(JSON.parse(storage.get(key)), stored)
}
seed([a, b, c])
const get = localStorage.getItem
let attempts = 0
Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
localStorage.getItem = k => {
  if (k === key && ++attempts === 2) seed([a, b, { ...c, pinned: true }])
  return get(k)
}
assert.equal((await api.setSavedSearchPins([a, c], true)).status, 'stale')
localStorage.getItem = get
assert.deepEqual([writes, events], [0, 0])

// Web Locks can delay the write. Capture the selected rules immediately and
// merge usage from the latest stored rows without dropping hidden entries.
const lock = Promise.withResolvers()
Object.defineProperty(navigator, 'locks', { configurable: true, value: {
  request: (name, edit) => { assert.equal(name, key); return lock.promise.then(edit) },
} })
const targets = structuredClone([c, a, b])
const writing = api.setSavedSearchPins(targets, true)
targets[0].name = 'Changed while waiting'
const used = { ...a, useCount: 12, lastUsedAt: 1234 }
seed([used, legacy, b, hidden, c])
lock.resolve()
const batch = await writing
assert.equal(batch.status, 'saved')
assert.deepEqual(batch.searches, [
  { ...used, pinned: true, pinOrder: 2 }, { ...b, pinned: true, pinOrder: 3 },
  hidden, { ...c, pinned: true, pinOrder: 1 },
])
assert.deepEqual(batch.searches, await other.savedSearches())
assert.deepEqual(JSON.parse(storage.get(key))[1], legacy)
assert.deepEqual([writes, events], [1, 1])
const [pinnedA, pinnedB, , pinnedC] = batch.searches
const unpin = await api.setSavedSearchPins([hidden, pinnedA], false)
assert.equal(unpin.status, 'saved')
assert.deepEqual(unpin.searches.map(row => row.pinOrder), [undefined, 1, undefined, 0])
assert.deepEqual(orderedSavedSearches(await other.savedSearches()).map(row => row.id), ['three', 'two', 'one', 'hidden'])
assert.equal((await api.setSavedSearchPins([pinnedB, pinnedC], false)).status, 'stale')
assert.deepEqual([writes, events], [2, 2])

// A filtered deletion must validate every row, including usage, before
// changing any pin ranks. Do not discard opaque legacy storage entries.
for (const [stored, targets] of [
  [[a, b], []], [[a, b], [a, a]], [[a, b], [a, c]],
  [[a, b, b], [a, b]], [[a, { ...b, id: ' ' }], [a, { ...b, id: ' ' }]],
  [[a, b], [a, { ...b, query: 'old' }]], [[b, used], [b, a]],
  [[a, hidden], [a, { ...hidden, pinOrder: 1 }]],
]) {
  seed(stored)
  assert.deepEqual(await api.deleteSavedSearches(targets), { deleted: 0, searches: stored })
  assert.deepEqual(JSON.parse(storage.get(key)), stored)
}
assert.deepEqual([writes, events], [2, 2])
const removal = structuredClone([pinnedC, hidden])
const deleting = api.deleteSavedSearches(removal)
removal[0].id = 'changed while waiting'
seed([pinnedA, legacy, pinnedB, hidden, pinnedC, rule('peer')])
const survivors = [{ ...pinnedA, pinOrder: 0 }, { ...pinnedB, pinOrder: 1 }, rule('peer')]
assert.deepEqual(await deleting, { deleted: 2, searches: survivors })
assert.deepEqual(await other.savedSearches(), survivors)
assert.deepEqual(JSON.parse(storage.get(key)), [survivors[0], legacy, ...survivors.slice(1)])
assert.deepEqual([writes, events], [3, 3])

// A retry after a concurrent usage change must report zero, even if the
// first attempt computed a nonempty selection before the write check.
Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
seed([a, b])
attempts = 0
localStorage.getItem = k => {
  if (k === key && ++attempts === 2) seed([used, b])
  return get(k)
}
assert.deepEqual(await api.deleteSavedSearches([b, a]), { deleted: 0, searches: [used, b] })
localStorage.getItem = get
assert.deepEqual([writes, events], [3, 3])

window.__TAURI__ = { core: { invoke: (command, args) => ({ command, args }) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?batch-pin-native')
assert.deepEqual(await native.setSavedSearchPins([c, a], true), {
  command: 'set_saved_search_pins', args: { expected: [c, a], pinned: true },
})
assert.deepEqual(await native.deleteSavedSearches([c, a]), {
  command: 'delete_saved_searches', args: { expected: [c, a] },
})
console.log('Saved-search pin order OK — adjacent moves, stale snapshots, batch pin/unpin/delete, storage, locks and native IPC')
