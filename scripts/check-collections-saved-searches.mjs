// Deterministic browser-bridge checks for saved searches and dynamic
// collections. No app data, network or native build is needed.
import assert from 'node:assert/strict'
import { presetInput } from '../app/ui/presets.js'

globalThis.window = {}
globalThis.location = { hash: '' }
const storage = new Map()
const listeners = { storage: [] }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
globalThis.addEventListener = (event, callback) => (listeners[event] ||= []).push(callback)
globalThis.removeEventListener = () => {}

const generatedA = presetInput({ name: 'A', query: 'invoice' })
const generatedB = presetInput({ name: 'B', query: 'contract' })
assert.notEqual(generatedA.id, generatedB.id, 'new presets use distinct ids')

const { api } = await import('../app/ui/bridge.js?presets')
assert.deepEqual(await api.savedSearches(), [])
assert.deepEqual(await api.userCollections(), [])

const events = []
await api.on('app://presets', event => events.push(event.kind))
const saved = { id: 'search-1', name: 'Recent invoices', query: 'invoice after:2025', kinds: ['pdf'], sort: 'recent', semantic: false }
await api.saveSavedSearch(saved)
assert.deepEqual(await api.savedSearches(), [saved])
assert.equal(events.at(-1), 'saved_searches')

const changed = { ...saved, name: 'Current invoices', query: 'invoice after:2026' }
await api.saveSavedSearch(changed)
assert.deepEqual(await api.savedSearches(), [changed], 'editing replaces by stable id')

const empty = { id: 'collection-1', name: 'Nothing here', query: 'term-that-does-not-exist-9f2', kinds: [], sort: 'name', semantic: false }
await api.saveUserCollection(empty)
assert.deepEqual(await api.userCollections(), [empty])
const emptyResult = await api.search({ query: empty.query, kinds: [], sort: empty.sort, limit: 300, offset: 0 })
assert.equal(emptyResult.total, 0, 'an empty collection stays empty without a stale file list')
const editedCollection = { ...empty, name: 'Contracts', query: '合同', sort: 'recent' }
await api.saveUserCollection(editedCollection)
assert.deepEqual(await api.userCollections(), [editedCollection], 'editing replaces a collection by stable id')
assert.ok((await api.search({ query: editedCollection.query, kinds: [], sort: editedCollection.sort, limit: 300, offset: 0 })).total > 0)

// A second bridge instance reads the same persisted store, which models a
// relaunch and the quick panel sharing the main window's saved state.
const { api: reopened } = await import('../app/ui/bridge.js?presets-reopen')
assert.deepEqual(await reopened.savedSearches(), [changed])
assert.deepEqual(await reopened.userCollections(), [editedCollection])

// A native-side write delivered through the storage event is visible in the
// other window after it reloads the list.
const external = { id: 'search-2', name: 'Contracts', query: 'contract', kinds: ['pdf'], sort: 'relevance', semantic: false }
storage.set('lumen.preview.saved_searches', JSON.stringify([changed, external]))
for (const callback of listeners.storage) callback({ key: 'lumen.preview.saved_searches', newValue: storage.get('lumen.preview.saved_searches') })
assert.deepEqual(await reopened.savedSearches(), [changed, external])

await api.deleteSavedSearch('search-1')
await api.deleteUserCollection('collection-1')
assert.deepEqual(await api.savedSearches(), [external])
assert.deepEqual(await api.userCollections(), [])
console.log('Collection create/edit/delete, empty result, saved-search round trip and shared-window persistence OK')
