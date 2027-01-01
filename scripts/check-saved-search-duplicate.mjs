// In-memory windows share storage but receive no storage events. Each caller
// must use the list at lock acquisition, even with an outdated local snapshot.
import assert from 'node:assert/strict'
import { setLanguage } from '../app/ui/i18n.js'
import { presetLists } from '../app/ui/presets.js'

const key = 'lumen.preview.saved_searches'
const source = {
  id: 'source', name: 'Café', query: 'summer', kinds: ['image', 'pdf'],
  sort: 'largest', semantic: true, pinned: true, pinOrder: 1,
}
const first = { ...source, id: 'first', name: 'First', pinOrder: 0 }
const filter = { id: 'filter', name: 'PDF', query: '', kinds: ['pdf'], sort: 'name', semantic: false }
let bytes = JSON.stringify([source, first, filter])
let writes = 0, events = 0
globalThis.window = {}
globalThis.document = { documentElement: {} }
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => k === key ? bytes : null,
  setItem(k, value) {
    assert.equal(k, key)
    writes++
    bytes = String(value)
  },
}
const { api } = await import('../app/ui/bridge.js?duplicate-main')
const { api: peer } = await import('../app/ui/bridge.js?duplicate-peer')
await api.on('app://presets', payload => {
  assert.deepEqual(payload, { kind: 'saved_searches', local: true })
  events++
})
const [original] = await api.savedSearches()
const checkCopy = async (row, name) => {
  const before = await peer.savedSearches()
  const counts = [writes, events]
  const result = await api.duplicateSavedSearch(row)
  assert.equal(result.status, 'saved')
  assert.deepEqual([writes, events], counts.map(n => n + 1))
  const copy = result.searches.at(-1)
  assert.ok(copy.id && before.every(item => item.id !== copy.id))
  const { query, kinds, sort, semantic } = row
  assert.deepEqual(copy, { id: copy.id, name, query, kinds, sort, semantic })
  const original = result.searches.find(item => item.id === row.id)
  assert.notStrictEqual(copy.kinds, original.kinds, 'editing a copy must not change the original file types')
  assert.deepEqual(result.searches, [...before, copy])
  assert.deepEqual(await peer.savedSearches(), result.searches)
  return copy
}
const checkStale = async row => {
  const before = [bytes, writes, events]
  const result = await api.duplicateSavedSearch(row)
  assert.deepEqual(result, { status: 'stale', searches: await peer.savedSearches() })
  assert.deepEqual([bytes, writes, events], before)
}

const copy = await checkCopy(original, 'Café copy')
await checkCopy(original, 'Café copy 2')
await checkCopy(filter, 'PDF copy')
await peer.deleteSavedSearch(copy.id, copy)
const differentCase = { ...filter, id: 'case', name: 'café copy' }
await peer.saveSavedSearch(differentCase)
await checkCopy(original, 'Café copy') // first free name, case-sensitive

// Interleave another window's changes before the lock callback runs.
let beforeLock
Object.defineProperty(navigator, 'locks', { configurable: true, value: {
  async request(k, run) {
    assert.equal(k, key)
    const edit = beforeLock
    beforeLock = null
    if (edit) await edit()
    return run()
  },
} })
const reserved = { ...filter, id: 'reserved', name: 'Cafe\u0301 copy 3' }
const renamed = { ...filter, name: 'Changed elsewhere' }
let latest
beforeLock = async () => {
  await peer.saveSavedSearch(reserved)
  await peer.saveSavedSearch(renamed)
  await peer.deleteSavedSearch(differentCase.id, differentCase)
  latest = await peer.savedSearches()
}
const interleaved = await api.duplicateSavedSearch(original)
assert.equal(interleaved.status, 'saved')
assert.deepEqual(interleaved.searches.slice(0, -1), latest)
assert.equal(interleaved.searches.at(-1).name, 'Café copy 4')
assert.deepEqual(await peer.savedSearches(), interleaved.searches)
// The second window duplicates the same pinned source before our lock grant.
beforeLock = async () => {
  const result = await peer.duplicateSavedSearch(original)
  assert.equal(result.status, 'saved')
  latest = result.searches
}
const competing = await api.duplicateSavedSearch(original)
assert.equal(competing.status, 'saved')
assert.deepEqual(competing.searches.slice(0, -1), latest)
assert.deepEqual(competing.searches.slice(-2).map(row => row.name), ['Café copy 5', 'Café copy 6'])
assert.equal(new Set(competing.searches.map(row => row.id)).size, competing.searches.length)
assert.deepEqual(await peer.savedSearches(), competing.searches)
await checkStale(filter)
await peer.deleteSavedSearch(renamed.id, renamed)
await checkStale(filter)
const altered = { ...original, kinds: [...original.kinds, 'video'] }
beforeLock = () => { altered.kinds.pop() }
await checkStale(altered) // caller mutation while waiting must not change the captured rule
assert.deepEqual(altered, original)
for (const patch of [{ name: 'Old' }, { query: 'Old' }, { sort: 'recent' }, { semantic: false },
  { pinned: false }, { pinOrder: 0 }]) await checkStale({ ...original, ...patch })
for (const id of [' ', 'reused']) {
  const row = { ...filter, id }
  bytes = JSON.stringify(id === ' ' ? [row] : [row, { ...row, name: 'Other' }])
  await checkStale(row)
}

const long = { ...filter, name: '🔍'.repeat(120) }
bytes = JSON.stringify([long])
await checkCopy(long, '🔍'.repeat(115) + ' copy')
await checkCopy(long, '🔍'.repeat(113) + ' copy 2')

// Even a generated ID collision cannot turn an append into an edit.
const randomUUID = crypto.randomUUID
try {
  crypto.randomUUID = () => 'already-used'
  bytes = JSON.stringify([filter, { ...filter, id: 'search-already-used', name: 'Keep me' }])
  await checkCopy(filter, 'PDF copy')
} finally {
  crypto.randomUUID = randomUUID
}

// A legacy row may be hidden by the preview's read filter. Duplicating
// another rule must not erase that row or rewrite a legacy pin rank.
const legacy = [{ ...first, pinOrder: 9 }, filter, { id: 'old', query: 'preserve' }, null]
bytes = JSON.stringify(legacy)
await checkCopy(filter, 'PDF copy')
assert.deepEqual(JSON.parse(bytes).slice(0, -1), legacy)
bytes = JSON.stringify([filter, { id: filter.id, query: 'ambiguous' }])
await checkStale(filter)

// On origins without Web Locks, another window can commit while the new
// ID is being allocated. A post-write check alone cannot detect that loss.
Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
const duringCopy = async (peerRows, status) => {
  bytes = JSON.stringify([filter, first])
  const counts = [writes, events]
  let changed = false
  crypto.randomUUID = () => {
    if (!changed) {
      bytes = JSON.stringify(peerRows)
      changed = true
    }
    return 'synthetic'
  }
  try {
    const result = await api.duplicateSavedSearch(filter)
    assert.equal(changed, true)
    assert.equal(result.status, status)
    assert.deepEqual([writes, events], counts.map(n => n + Number(status === 'saved')))
    assert.deepEqual(JSON.parse(bytes).slice(0, peerRows.length), peerRows)
    assert.deepEqual(result.searches, await peer.savedSearches())
    if (status === 'stale') assert.equal(bytes, JSON.stringify(peerRows))
    else assert.deepEqual(result.searches.at(-1), { ...filter, id: 'search-synthetic', name: 'PDF copy 2' })
  } finally {
    crypto.randomUUID = randomUUID
  }
}
await duringCopy([renamed, first], 'stale')
await duringCopy([first], 'stale')
await duringCopy([filter, { ...filter, id: 'reserved', name: 'PDF copy' }], 'saved')

// Sustained contention must stop without publishing an unconfirmed copy.
{
  bytes = JSON.stringify([filter])
  const counts = [writes, events]
  let edits = 0
  crypto.randomUUID = () => {
    bytes = JSON.stringify([filter, { ...first, name: 'Update ' + ++edits }])
    return 'busy'
  }
  try {
    await assert.rejects(api.duplicateSavedSearch(filter), /preset_write_conflict/)
    assert.equal(edits, 2)
    assert.deepEqual([writes, events], counts)
    assert.deepEqual(JSON.parse(bytes), [filter, { ...first, name: 'Update 2' }])
  } finally {
    crypto.randomUUID = randomUUID
  }
}

// Deliver a real duplicate response after the peer has edited the list.
// Preserve the caller's outcome and never revive an old row in the main view.
for (const status of ['saved', 'stale']) {
  bytes = JSON.stringify([filter, first])
  const view = { savedSearches: await api.savedSearches() }
  const lists = presetLists(api, view, () => {})
  const delayed = Promise.withResolvers()
  const writing = lists.saved(delayed.promise)
  if (status === 'stale') await peer.saveSavedSearch(renamed)
  const response = await api.duplicateSavedSearch(filter)
  assert.equal(response.status, status)
  await peer.deleteSavedSearch(filter.id, status === 'saved' ? filter : renamed)
  const refresh = lists.refresh({ kind: 'saved_searches' })
  assert.equal(await lists.saved(api.duplicateSavedSearch(first)), 'saved')
  const latest = await peer.savedSearches()
  assert.deepEqual(view.savedSearches, latest)
  assert.equal(latest.at(-1).name, 'First copy')
  delayed.resolve(response)
  assert.equal(await writing, status)
  assert.deepEqual(view.savedSearches, latest)
  await refresh
  assert.deepEqual(view.savedSearches, await peer.savedSearches())
  assert.ok(!view.savedSearches.some(row => row.id === filter.id))
}

// The opposite ordering: an older read returns after a successful copy.
{
  bytes = JSON.stringify([filter, first])
  const old = await peer.savedSearches()
  const view = { savedSearches: old }
  const delayed = Promise.withResolvers()
  const lists = presetLists({ savedSearches: () => delayed.promise }, view, () => {})
  const refreshing = lists.refresh({ kind: 'saved_searches' })
  await peer.deleteSavedSearch(first.id, first)
  assert.equal(await lists.saved(api.duplicateSavedSearch(filter)), 'saved')
  delayed.resolve(old)
  await refreshing
  assert.deepEqual(view.savedSearches, await peer.savedSearches())
  assert.deepEqual(view.savedSearches.map(row => row.name), ['PDF', 'PDF copy'])
}

// The native bridge only sends the displayed rule and localized suffix.
window.__TAURI__ = { core: { invoke: (command, args) => ({ command, args }) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?duplicate-native')
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  assert.deepEqual(await native.duplicateSavedSearch(original), {
    command: 'duplicate_saved_search', args: { expected: original, suffix: locale === 'en' ? 'copy' : '副本' },
  })
}
console.log('Saved-search duplication OK — rule fields, pins, names, stale targets, two windows, late replies, storage conflicts, legacy rows, IPC')
