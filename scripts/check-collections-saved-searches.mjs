// Deterministic browser-bridge checks for saved searches and dynamic
// collections. No app data, network or native build is needed.
import assert from 'node:assert/strict'
import { collectionCards, presetInput, presetLists, presetRequest, updateSavedRows } from '../app/ui/presets.js'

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

// Renaming into another ID's name must not write or broadcast. A search
// can still keep its own name or differ only in case.
const eventCount = events.length
assert.deepEqual(await api.saveSavedSearch({ ...changed, name: ' Contracts ' }), {
  status: 'duplicate', searches: [changed, external],
})
assert.equal(events.length, eventCount)
assert.deepEqual(await reopened.savedSearches(), [changed, external])
const lower = { ...changed, name: 'contracts' }
assert.deepEqual(await api.saveSavedSearch(lower), { status: 'saved', searches: [lower, external] })
const latest = { ...lower, query: 'edited' }
assert.equal((await api.saveSavedSearch(latest)).status, 'saved')

// An ID alone cannot tell us which version the user confirmed. Even a
// single field changing must invalidate the confirmation without publishing.
const beforeConflicts = events.length
for (const expected of [
  undefined, null, external, lower, { ...latest, name: 'Old' },
  { ...latest, kinds: ['image'] }, { ...latest, sort: 'oldest' },
  { ...latest, semantic: true }, { ...latest, pinned: true },
]) {
  await assert.rejects(api.deleteSavedSearch(latest.id, expected), /saved_search_changed/)
  assert.deepEqual(await reopened.savedSearches(), [latest, external])
  assert.equal(events.length, beforeConflicts)
}
await api.deleteSavedSearch(latest.id, latest)
assert.equal(events.length, beforeConflicts + 1)
await assert.rejects(api.deleteSavedSearch(latest.id, latest), /saved_search_changed/)
assert.equal(events.length, beforeConflicts + 1)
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
await lists.saved(api.deleteSavedSearch(changed.id, changed))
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
const lateConflict = lists.saved(new Promise(resolve => { resolveOld = resolve }))
await lists.saved([saved, external])
resolveOld({ status: 'duplicate', searches: [external] })
assert.equal(await lateConflict, 'duplicate', 'a stale list must not hide the save outcome')
assert.deepEqual(state.savedSearches, [saved, external])
const boot = lists.initialize(Promise.resolve({ config: { saved_searches: [], user_collections: [empty] } }))
await lists.saved([changed])
await boot
assert.deepEqual(state, { savedSearches: [changed], userCollections: [empty] })
await assert.rejects(lists.saved(Promise.reject(new Error('write failed'))), /write failed/)
assert.deepEqual(state.savedSearches, [changed])

// A notification arriving during a conditional delete must not replace the
// committed list with an older read or make its undo disappear.
{
  let stored = [editedCollection], count = 0
  const pending = Promise.withResolvers()
  const view = { userCollections: stored }
  const collections = presetLists({
    userCollections: async () => { count++; return stored },
  }, view, () => {})
  const deleting = collections.collections(pending.promise)
  const notification = collections.refresh({ kind: 'user_collections' })
  await Promise.resolve()
  assert.equal(count, 0, 'wait for the pending collection write before refreshing')
  stored = []
  pending.resolve(stored)
  await deleting
  await notification
  assert.equal(count, 1)
  assert.deepEqual(view.userCollections, [])
}

// A Quick Search pin can commit while the main window is still waiting
// for its own rename or deletion. The notification must not bring back the
// old name or a deleted rule, even if the pending write started first.
for (const change of ['rename', 'delete', 'failed']) {
  const view = { savedSearches: [external] }
  const pending = Promise.withResolvers()
  let stored = view.savedSearches
  const main = presetLists({ savedSearches: async () => stored }, view, () => {})
  const writing = main.saved(pending.promise)
  stored = [{ ...external, pinned: true }]
  const updating = main.refresh({ kind: 'saved_searches' })
  if (change === 'failed') {
    pending.reject(new Error('simulated failure'))
    await assert.rejects(writing, /simulated failure/)
  } else {
    stored = change === 'delete' ? [] : [{ ...stored[0], name: 'Renamed' }]
    pending.resolve(change === 'delete' ? stored : { status: 'saved', searches: stored })
    await writing
  }
  await updating
  assert.deepEqual(view.savedSearches, stored, 'pin notification during ' + change)
}

// A second edit may start while the notification is waiting for the first.
// Neither write's return value includes the final pin from the other window.
{
  const view = { savedSearches: [saved] }
  const first = Promise.withResolvers(), second = Promise.withResolvers()
  const renamed = { ...saved, name: changed.name }
  const pinned = { ...changed, pinned: true }
  let stored = [renamed], reads = 0
  const main = presetLists({ savedSearches: async () => { reads++; return stored } }, view, () => {})
  const renaming = main.saved(first.promise)
  const updating = main.refresh({ kind: 'saved_searches' })
  const editing = main.saved(second.promise)
  first.resolve({ status: 'saved', searches: stored })
  await renaming
  assert.equal(reads, 0, 'wait for the second edit before reading the pin')
  assert.deepEqual(view.savedSearches, [renamed])
  stored = [pinned]
  second.resolve({ status: 'saved', searches: [changed] })
  assert.equal(await editing, 'saved')
  await updating
  assert.equal(reads, 1)
  assert.deepEqual(view.savedSearches, [pinned])
}

// Model the direct children and count work, including a fresh native object
// for each unchanged preset. Every update must match a complete render.
const rows = {
  children: [], writes: 0, binds: 0,
  item(id) {
    const button = { id }
    const row = {
      id, button,
      querySelector: () => button,
      remove: () => this.children.splice(this.children.indexOf(row), 1),
      insertAdjacentHTML: (where, value) => {
        assert.equal(where, 'beforebegin')
        this.children.splice(this.children.indexOf(row), 0, this.item(value))
      },
    }
    return row
  },
  set innerHTML(value) {
    this.writes++
    this.children = value === 'empty' ? [] : value.match(/./gu).map(id => this.item(id))
  },
  insertAdjacentHTML(where, value) {
    assert.equal(where, 'beforeend')
    this.children.push(this.item(value))
  },
  querySelectorAll() { return this.children.map(row => row.button) },
}
const model = { savedSearches: [] }
const view = presetLists({}, model, (_, __, previous) => {
  updateSavedRows(rows, previous, model.savedSearches, s => s.id, (b, index) => {
    assert.equal(b.bound, undefined)
    b.bound = model.savedSearches[index]
    rows.binds++
  }, 'empty')
})
const [one, two, three] = ['1', '二', '參'].map(id => ({ ...saved, id, kinds: ['pdf'] }))
async function display(next, writes, binds) {
  rows.writes = rows.binds = 0
  await view.saved(structuredClone(next))
  assert.deepEqual(rows.children.map(row => row.id), next.map(s => s.id))
  assert.deepEqual(rows.children.map(row => row.button.bound), next)
  assert.deepEqual([rows.writes, rows.binds], [writes, binds])
}
await display([one, three], 1, 2)
const [firstRow, lastRow] = rows.children
// A pin alone invalidates a pending confirmation even at the same index.
await display([{ ...one, pinned: true }, three], 0, 1)
assert.notEqual(rows.children[0], firstRow)
await display([one, three], 0, 1)
const unpinnedRow = rows.children[0]
await display([one, two, three], 0, 1)
await display([one, two, three], 0, 0)
const edited = { ...two, query: '發票 <新>', name: '简体 & 繁體' }
await display([one, edited, three], 0, 1)
await display([one, { ...edited, kinds: ['image'] }, three], 0, 1)
await display([one, three], 0, 0)
assert.equal(rows.children[0], unpinnedRow)
assert.equal(rows.children[1], lastRow)
await display([one, three, two], 0, 1)
await display([three, two], 0, 0)
await display([two, three], 1, 2)
await display([], 1, 0)
await display([one], 1, 1)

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
await native.deleteSavedSearch(external.id, external)
await native.collectionSummaries(requests)
assert.deepEqual(calls, [
  ['user_collections', undefined], ['saved_searches', undefined],
  ['delete_saved_search', { id: external.id, expected: external }],
  ['collection_summaries', { requests }],
])
console.log('Collection create/edit/delete, empty result, saved-search round trip and shared-window persistence OK')
