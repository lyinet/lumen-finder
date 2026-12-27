// Deterministic browser-bridge checks for saved searches and dynamic
// collections. No app data, network or native build is needed.
import assert from 'node:assert/strict'
import { collectionCards, presetInput, presetLists, presetRequest } from '../app/ui/presets.js'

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

// Compare the compact cards with the previous recent-page path, including
// duplicate, empty, filtered and multilingual rules.
const requests = [empty, editedCollection, saved, editedCollection,
  { query: 'kind:pdf' }, { query: '檔名：合同' }, { query: '发票', kinds: ['image'] },
].map(c => presetRequest({ ...c, sort: 'recent' }, 1))
assert.deepEqual(await api.collectionSummaries([]), [])
async function checkCards() {
  const expected = []
  for (const request of requests) {
    const page = await api.search(request)
    expected.push({ total: page.total, latest: page.hits[0]?.mtime || 0 })
  }
  assert.deepEqual(await api.collectionSummaries(requests), expected)
  const mixed = [requests[0], { query: 'report', kinds: ['obsolete'] }, ...requests.slice(1)]
  assert.deepEqual(await collectionCards(api, mixed), [expected[0], null, ...expected.slice(1)])
}
await checkCards()
// A storage notification changes the preference without starting a preview scan.
for (const enabled of [false, true]) {
  for (const callback of listeners.storage) callback({ key: 'lumen.contentSearch', newValue: String(enabled) })
  assert.equal((await api.snapshot()).config.content_search, enabled)
  await checkCards()
}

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
// The window that wrote the list already has the normalized response.
// Cross-window notifications must fetch only the affected list.
const reads = [], redraws = [], state = {}
const lists = presetLists({
  savedSearches: () => { reads.push('saved'); return api.savedSearches() },
  userCollections: () => { reads.push('collections'); return api.userCollections() },
}, state, (key, openId) => redraws.push([key, openId]))
await lists.initialize(api.snapshot())
assert.deepEqual(state, { savedSearches: [external], userCollections: [] })
assert.deepEqual(reads, [], 'startup uses the snapshot')
redraws.length = 0
await api.on('app://presets', event => lists.refresh(event))
await lists.saved(api.saveSavedSearch(changed))
assert.deepEqual(state.savedSearches, [external, changed])
assert.deepEqual(redraws, [['savedSearches', undefined]])
await lists.collections(api.saveUserCollection(editedCollection), editedCollection.id)
assert.deepEqual(redraws.at(-1), ['userCollections', editedCollection.id])
await lists.saved(api.deleteSavedSearch(changed.id))
await lists.collections(api.deleteUserCollection(editedCollection.id))
assert.deepEqual(reads, [], 'local edits never fetch either list again')
assert.equal(redraws.length, 4, 'one notification per write')
await lists.refresh({ kind: 'saved_searches' })
await lists.refresh({ kind: 'user_collections' })
assert.deepEqual(reads, ['saved', 'collections'])

let resolveOld
const old = lists.saved(new Promise(resolve => { resolveOld = resolve }))
await lists.saved([saved])
resolveOld([external])
await old
assert.deepEqual(state.savedSearches, [saved])
const boot = lists.initialize(Promise.resolve({ config: { saved_searches: [], user_collections: [empty] } }))
await lists.saved([changed])
await boot
assert.deepEqual(state, { savedSearches: [changed], userCollections: [empty] })
await assert.rejects(lists.saved(Promise.reject(new Error('write failed'))), /write failed/)
assert.deepEqual(state.savedSearches, [changed])

// Exercise the real bridge contract without a desktop runtime.
let deliver
const calls = []
window.__TAURI__ = {
  core: { invoke: async (command, args) => { calls.push([command, args]); return [] } },
  webviewWindow: { getCurrentWebviewWindow: () => ({ label: 'main' }) },
  event: { listen: async (_, fn) => { deliver = fn } },
}
const { api: native } = await import('../app/ui/bridge.js?native-presets')
const remote = presetLists(native, {}, () => {})
await native.on('app://presets', event => remote.refresh(event))
await deliver({ payload: { kind: 'saved_searches', source: 'main' } })
assert.deepEqual(calls, [])
await deliver({ payload: { kind: 'user_collections', source: 'quick' } })
await deliver({ payload: { kind: 'saved_searches', source: 'quick' } })
await native.collectionSummaries(requests)
assert.deepEqual(calls, [
  ['user_collections', undefined], ['saved_searches', undefined],
  ['collection_summaries', { requests }],
])
console.log('Collection create/edit/delete, empty result, saved-search round trip and shared-window persistence OK')
