// Two in-memory preview windows, deterministic clocks, no storage events.
import assert from 'node:assert/strict'
import { orderedSavedSearches, presetLists, savedSearchUsage, updateSavedRows } from '../app/ui/presets.js'
import { savedSearchExport } from '../app/ui/saved-search-transfer.js'

const key = 'lumen.preview.saved_searches'
const a = { id: 'a', name: 'Glacier', query: 'ice', kinds: ['pdf', 'image'], sort: 'recent', semantic: false }
const b = { ...a, id: 'b', name: 'Moraine', query: 'rock' }
const c = { ...a, id: 'c', name: 'Lagoon', query: 'water' }
const zero = { useCount: 0, lastUsedAt: 0 }
let bytes, writes, events, now, beforeLock, beforeCompare, failWrite
const seed = rows => { bytes = JSON.stringify(rows) }
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => k === key ? bytes : null,
  setItem(k, value) {
    assert.equal(k, key)
    if (failWrite) throw new Error('storage full')
    writes++
    bytes = value
  },
}
const { api } = await import('../app/ui/bridge.js?usage-main')
const { api: peer } = await import('../app/ui/bridge.js?usage-quick')
await api.on('app://presets', event => {
  assert.deepEqual(event, { kind: 'saved_searches', local: true })
  events++
})
const clock = Date.now
Date.now = () => {
  const competing = beforeCompare
  beforeCompare = null
  competing?.()
  return now
}
const locks = {
  async request(k, fn) {
    assert.equal(k, key)
    const prior = beforeLock
    beforeLock = null
    await prior?.()
    return fn()
  },
}
const passed = new Set()
async function check(name, run) {
  assert.ok(!passed.has(name), name)
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  now = 1_900_000_000_000
  events = writes = 0
  beforeLock = beforeCompare = null
  failWrite = false
  seed([a, b])
  await run()
  passed.add(name)
  console.log('ok', name)
}
async function stale(expected) {
  const before = [bytes, writes, events]
  assert.deepEqual(await api.recordSavedSearchUse(expected), { status: 'stale', searches: await peer.savedSearches() })
  assert.deepEqual([bytes, writes, events], before)
}

await check('legacy_zero_no_read_write', async () => {
  const before = bytes
  assert.deepEqual((await api.savedSearches()).map(savedSearchUsage), [zero, zero])
  assert.deepEqual([bytes, writes, events], [before, 0, 0])
})
await check('legacy_run_preserves_raw_rows_and_pins', async () => {
  const old = { ...a, pinned: true, pinOrder: 16, extra: { legacy: true }, kinds: ['retired', 'image'] }
  const rows = [b, null, old, { id: 'hidden' }]
  seed(rows)
  const original = (await api.savedSearches())[1]
  assert.equal(original.pinOrder, 0)
  const result = await api.recordSavedSearchUse(original)
  assert.equal(result.status, 'saved')
  assert.deepEqual(JSON.parse(bytes), rows.with(2, { ...old, useCount: 1, lastUsedAt: now }))
  assert.deepEqual(result.searches, await peer.savedSearches())
  assert.deepEqual([writes, events], [1, 1])
})
await check('increment_twice_from_original_snapshot', async () => {
  const first = await api.recordSavedSearchUse(a)
  now += 333
  await api.recordSavedSearchUse(a)
  assert.deepEqual(first.searches, [{ ...a, useCount: 1, lastUsedAt: now - 333 }, b])
  const reopened = (await import('../app/ui/bridge.js?usage-reopen')).api
  assert.deepEqual(await reopened.savedSearches(), [{ ...a, useCount: 2, lastUsedAt: now }, b])
  assert.deepEqual([writes, events], [2, 2])
})
const view = Object.freeze([
  { ...a, lastUsedAt: 10, useCount: 6 },
  { ...b, pinned: true, pinOrder: 1, lastUsedAt: 10, useCount: 6 },
  { ...c, lastUsedAt: 30, useCount: 1 },
  { ...b, id: 'd', pinned: true, pinOrder: 0 },
  { ...c, id: 'e', lastUsedAt: 20, useCount: 6 },
  { ...a, id: 'f' },
].map(Object.freeze))
for (const [order, ids] of [['original', 'dbacef'], ['recent', 'ceabdf'], ['most', 'eabcdf']]) {
  await check('order_' + order, async () => {
    seed(view)
    const original = bytes
    const exported = savedSearchExport(view)
    assert.equal(orderedSavedSearches(view, order).map(s => s.id).join(''), ids)
    assert.equal(view.map(s => s.id).join(''), 'abcdef')
    assert.equal(savedSearchExport(view), exported)
    assert.doesNotMatch(exported, /lastUsedAt|useCount/)
    assert.deepEqual([bytes, writes, events], [original, 0, 0])
  })
}
await check('usage_only_rerenders_incremental_row', async () => {
  const drawn = []
  const list = {
    children: [{}, { remove() { list.children.pop() } }],
    insertAdjacentHTML(where, html) {
      assert.equal(where, 'beforeend')
      drawn.push(html)
      this.children.push({ querySelector: () => ({}) })
    },
  }
  updateSavedRows(list, [a, b], [a, { ...b, useCount: 3 }], (row, i) => [row.useCount, i], () => {})
  assert.deepEqual(drawn, [[3, 1]])
})
for (const [field, value] of Object.entries({
  name: 'Replaced', query: 'melt', kinds: ['image', 'pdf'], sort: 'oldest', semantic: true, pinned: true,
})) {
  await check('stale_' + field, async () => {
    seed([{ ...a, [field]: value }, b])
    await stale(a)
  })
}
await check('stale_pin_rank', async () => {
  seed([{ ...a, pinned: true, pinOrder: 1 }, { ...b, pinned: true, pinOrder: 0 }])
  await stale({ ...a, pinned: true, pinOrder: 0 })
})
for (const [name, rows] of [
  ['deleted', [b]], ['duplicate_id', [a, { ...b, id: a.id }]], ['hidden_twin', [a, { id: a.id }]],
]) {
  await check('stale_' + name, async () => { seed(rows); await stale(a) })
}
await check('stale_blank_id', async () => {
  const blank = { ...a, id: ' ' }
  seed([blank])
  await stale(blank)
})
await check('locked_peer_run_add_rename', async () => {
  const original = structuredClone(a)
  beforeLock = async () => {
    original.query = 'mutated after click'
    await peer.recordSavedSearchUse(a)
    await peer.saveSavedSearch(c)
    await peer.saveSavedSearch({ ...b, name: 'Changed' })
    now -= 100
  }
  const result = await api.recordSavedSearchUse(original)
  assert.deepEqual(result.searches, [{ ...a, useCount: 2, lastUsedAt: now + 100 }, { ...b, name: 'Changed' }, c])
  assert.deepEqual(result.searches, await peer.savedSearches())
  assert.deepEqual([writes, events], [4, 1])
})
for (const action of ['rename', 'delete']) {
  await check('locked_peer_' + action, async () => {
    let committed
    beforeLock = async () => {
      if (action === 'rename') await peer.saveSavedSearch({ ...a, name: 'Changed' })
      else await peer.deleteSavedSearch(a.id, a)
      committed = bytes
    }
    const result = await api.recordSavedSearchUse(a)
    assert.equal(result.status, 'stale')
    assert.deepEqual([bytes, writes, events], [committed, 1, 0])
    assert.deepEqual(result.searches, await peer.savedSearches())
  })
}
await check('old_edit_pin_copy_keep_latest_usage', async () => {
  await peer.recordSavedSearchUse(a)
  await api.setSavedSearchPinned(a, true)
  const changed = { ...a, name: 'New' }
  await api.saveSavedSearch({ ...changed, useCount: 50, lastUsedAt: 999 })
  const original = { ...changed, pinned: true, pinOrder: 0, useCount: 1, lastUsedAt: now }
  const { searches } = await api.duplicateSavedSearch(original)
  assert.deepEqual(searches.slice(0, 2), [original, b])
  assert.deepEqual(savedSearchUsage(searches[2]), zero)
})
for (const action of ['run', 'rename', 'delete']) {
  await check('no_lock_peer_' + action, async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
    const winner = action === 'delete' ? [b, c] : [
      action === 'run' ? { ...a, useCount: 8, lastUsedAt: now - 1 } : { ...a, name: 'Changed' }, b, c,
    ]
    beforeCompare = () => seed(winner)
    const result = await api.recordSavedSearchUse(a)
    const saved = action === 'run'
    assert.equal(result.status, saved ? 'saved' : 'stale')
    assert.deepEqual([writes, events], saved ? [1, 1] : [0, 0])
    assert.deepEqual(JSON.parse(bytes), saved ? [{ ...a, useCount: 9, lastUsedAt: now }, b, c] : winner)
    assert.deepEqual(result.searches, await peer.savedSearches())
  })
}
await check('late_read_cannot_regress_view', async () => {
  const old = await api.savedSearches()
  const state = { savedSearches: old }
  const held = Promise.withResolvers()
  const lists = presetLists({ savedSearches: () => held.promise }, state, () => {})
  const read = lists.refresh({ kind: 'saved_searches' })
  await peer.saveSavedSearch(c)
  await lists.saved(api.recordSavedSearchUse(a))
  held.resolve(old)
  await read
  assert.deepEqual(state.savedSearches, [{ ...a, useCount: 1, lastUsedAt: now }, b, c])
})
await check('peer_event_while_local_run_pending', async () => {
  const state = { savedSearches: [a, b] }
  const lists = presetLists(api, state, () => {})
  const pending = Promise.withResolvers()
  const local = lists.saved(pending.promise)
  const refresh = lists.refresh({ kind: 'saved_searches' })
  const delayed = await api.recordSavedSearchUse(a)
  await peer.recordSavedSearchUse(a)
  await peer.saveSavedSearch({ ...b, name: 'Peer rename' })
  await peer.saveSavedSearch(c)
  pending.resolve(delayed)
  await local
  await refresh
  assert.deepEqual(state.savedSearches, [{ ...a, useCount: 2, lastUsedAt: now }, { ...b, name: 'Peer rename' }, c])
})
await check('late_reply_cannot_regress_view', async () => {
  const state = { savedSearches: [a, b] }
  const lists = presetLists(api, state, () => {})
  const held = Promise.withResolvers()
  const old = lists.saved(held.promise)
  const first = await api.recordSavedSearchUse(a)
  await peer.recordSavedSearchUse(a)
  await peer.saveSavedSearch(c)
  await peer.saveSavedSearch({ ...b, name: 'Renamed' })
  await lists.saved(api.recordSavedSearchUse(a))
  held.resolve(first)
  await old
  assert.deepEqual(state.savedSearches, await peer.savedSearches())
  assert.equal(state.savedSearches[0].useCount, 3)
  assert.deepEqual(state.savedSearches.map(s => s.name), [a.name, 'Renamed', c.name])
})
await check('failed_write_no_notification', async () => {
  failWrite = true
  const before = bytes
  await assert.rejects(api.recordSavedSearchUse(a), /storage full/)
  assert.deepEqual([bytes, writes, events], [before, 0, 0])
})
await check('native_ipc_original_only', async () => {
  window.__TAURI__ = { core: { invoke: (cmd, args) => ({ cmd, args }) }, event: {} }
  const { api: native } = await import('../app/ui/bridge.js?usage-native')
  assert.deepEqual(await native.recordSavedSearchUse(a), { cmd: 'record_saved_search_use', args: { expected: a } })
})
Date.now = clock
console.log('Saved-search usage OK:', passed.size, 'unique cases')
