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

console.log('Saved-search pin order OK — adjacent-only moves, stale two-window snapshots, late replies and stale deletes')
