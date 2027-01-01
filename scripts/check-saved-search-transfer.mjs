// Synthetic UTF-8 files, in-memory storage and a mock native IPC endpoint.
import assert from 'node:assert/strict'
import { SAVED_SEARCH_LIMIT, presetLists, savedSearchUsage } from '../app/ui/presets.js'
import {
  SAVED_SEARCH_FORMAT, SAVED_SEARCH_VERSION, parseSavedSearchImport,
  savedSearchExport,
} from '../app/ui/saved-search-transfer.js'
import { parseSmartCollectionImport, smartCollectionExport } from '../app/ui/smart-collection-transfer.js'

const keyword = { name: 'Contracts', query: '"sample" after:2025', kinds: ['pdf', 'document'], sort: 'recent', semantic: false }
const typeOnly = { name: '相片', query: '', kinds: ['image'], sort: 'name', semantic: false }
const meaning = { name: 'Café', query: 'a cup of coffee', kinds: [], sort: 'relevance', semantic: true }
const searches = [keyword, typeOnly, meaning]

const passed = new Set()
async function check(name, run) {
  assert.ok(!passed.has(name))
  await run()
  passed.add(name)
  console.log('ok', name)
}
const source = searches.map((fields, i) => ({
  ...fields, id: 'local-' + i, pinned: i === 1, pinOrder: 4, useCount: 17, lastUsedAt: 500,
  results: ['/virtual/example'], history: ['private'], extra: { local: true },
}))
const original = structuredClone(source)
const text = savedSearchExport(source)
const backup = JSON.parse(text)
const decode = rows => parseSavedSearchImport(JSON.stringify({ ...backup, searches: rows }))
const parsed = searches => ({ searches, invalid: 0, error: null })

await check('export_only_shareable_fields', () => {
  assert.equal(SAVED_SEARCH_FORMAT, 'lumen-finder.saved-searches')
  assert.equal(SAVED_SEARCH_VERSION, 1)
  assert.deepEqual(backup, {
    format: SAVED_SEARCH_FORMAT, version: SAVED_SEARCH_VERSION,
    searches: searches.map((row, i) => ({ ...row, pinned: i === 1 })),
  })
  assert.ok(text.endsWith('\n'))
  assert.deepEqual(source, original)
  assert.deepEqual(parseSavedSearchImport('\uFEFF' + text), parsed(searches))
  assert.deepEqual(parseSavedSearchImport(savedSearchExport([])), parsed([]))
  assert.equal(parseSmartCollectionImport(text).error, 'invalid_format')
  assert.equal(parseSavedSearchImport(smartCollectionExport([keyword])).error, 'invalid_format')
})
await check('legacy_v1_v0_unversioned_and_arrays', () => {
  assert.deepEqual(decode(searches), parsed(searches))
  const older = [{ name: 'Old', query: 'paper' }, { name: 'Type', kinds: ['pdf'] }]
  for (const data of [
    older, { searches: older }, { saved_searches: older }, { savedSearches: older },
    { format: SAVED_SEARCH_FORMAT, searches: older }, { ...backup, version: 0, searches: older },
  ]) {
    assert.deepEqual(parseSavedSearchImport(JSON.stringify(data)), parsed([
      { name: 'Old', query: 'paper', kinds: [], sort: 'relevance', semantic: false },
      { name: 'Type', query: '', kinds: ['pdf'], sort: 'relevance', semantic: false },
    ]))
  }
})
await check('reject_foreign_future_and_damaged_envelopes', () => {
  for (const value of [null, 1, 'file', {}, { ...backup, format: 'other' },
    { ...backup, version: 2 }, { ...backup, version: -1 }, { ...backup, version: '1' },
    { ...backup, version: null }, { ...backup, format: undefined }, { ...backup, savedSearches: [] },
    { ...backup, searches: {} }, { ...backup, searches: null }, { ...backup, searches: undefined }]) {
    assert.deepEqual(parseSavedSearchImport(JSON.stringify(value)), { ...parsed([]), error: 'invalid_format' })
  }
  for (const broken of ['', '{', text + '{}']) {
    assert.deepEqual(parseSavedSearchImport(broken), { ...parsed([]), error: 'invalid_json' })
  }
})
const invalid = [
  null, 3, [], {}, 'word',
  ...[{ name: null }, { name: '  ' }, { name: '🗂'.repeat(121) }, { name: '\ud800' },
    { query: false }, { query: '\udfff' }, { query: 'a'.repeat(2001) },
    { kinds: 'pdf' }, { kinds: ['pdf', 'unknown'] }, { kinds: [1] }, { kinds: undefined },
    { sort: 'invalid' }, { sort: null }, { semantic: 'false' }, { semantic: 0 }, { semantic: undefined },
    { query: ' ', kinds: [] }, { query: ' ', semantic: true, kinds: ['pdf'] },
  ].map(fields => ({ ...keyword, ...fields })),
]
const fullLength = { ...keyword, name: '🗂'.repeat(120), query: '📄'.repeat(2000) }
await check('validate_each_rule_and_unicode_lengths', () => {
  const bad = [...invalid, { ...keyword, pinned: 'true' }]
  assert.deepEqual(decode([...bad, keyword, fullLength]), { ...parsed([keyword, fullLength]), invalid: bad.length })
  assert.deepEqual(decode([{ ...keyword, name: ' Contracts ', query: ' ' + keyword.query + ' ',
    kinds: ['pdf', 'pdf', 'document'], id: 'forged' }]), parsed([keyword]))
})

const key = 'lumen.preview.saved_searches'
let bytes, writes, events, beforeLock, failWrite
function seed(rows) {
  bytes = JSON.stringify(rows)
  writes = events = 0
}
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => k === key ? bytes : null,
  setItem(k, value) {
    assert.equal(k, key)
    if (failWrite) throw new Error('simulated write failure')
    writes++
    bytes = value
  },
}
const { api } = await import('../app/ui/bridge.js?transfer-preview')
await api.on('app://presets', event => {
  assert.deepEqual(event, { kind: 'saved_searches', local: true })
  events++
})
Object.defineProperty(navigator, 'locks', { configurable: true, value: {
  async request(k, run) {
    assert.equal(k, key)
    beforeLock?.()
    beforeLock = null
    return run()
  },
} })
await check('fresh_ids_zero_usage_unpinned_single_write', async () => {
  seed([])
  const result = await api.importSavedSearches(source)
  assert.deepEqual([result.added, result.invalid, result.overLimit, writes, events], [3, 0, 0, 1, 1])
  assert.deepEqual(result.searches, await api.savedSearches())
  assert.equal(new Set(result.searches.map(row => row.id)).size, 3)
  for (const [i, row] of result.searches.entries()) {
    assert.match(row.id, /^search-/)
    assert.deepEqual(row, { id: row.id, ...searches[i] })
    assert.deepEqual(savedSearchUsage(row), { useCount: 0, lastUsedAt: 0 })
  }
})
await check('locked_validation_matches_file_rules', async () => {
  seed([])
  const rows = [
    ['Array', 'q', [], 'name', false], { ...keyword, pinned: 'yes' },
    { ...typeOnly, pinned: null }, { ...meaning, pinned: true },
  ]
  const parsedFile = decode(rows)
  assert.deepEqual(parsedFile, { ...parsed([meaning]), invalid: 3 })
  const result = await api.importSavedSearches(rows)
  assert.deepEqual([result.added, result.invalid, result.overLimit, writes, events], [1, 3, 0, 1, 1])
  assert.deepEqual(result.searches[0], { id: result.searches[0].id, ...meaning })
})
await check('nfc_numbering_with_gaps_and_repeated_names', async () => {
  const existing = [{ ...source[2], name: ' Café ' }, { ...source[1], name: 'Café (3)' }]
  seed(existing)
  const result = await api.importSavedSearches([meaning, { ...meaning, name: 'Cafe\u0301' },
    { ...meaning, name: 'café' }, meaning])
  assert.deepEqual(result.searches.slice(2).map(row => row.name), ['Café (2)', 'Cafe\u0301 (4)', 'café', 'Café (5)'])
  assert.deepEqual(JSON.parse(bytes).slice(0, 2), existing)
  assert.deepEqual([writes, events], [1, 1])
})
await check('truncate_unicode_stem_for_suffix', async () => {
  seed([])
  const result = await api.importSavedSearches(Array(10).fill(fullLength))
  assert.equal(result.searches[9].name, '🗂'.repeat(115) + ' (10)')
})
await check('peer_rename_delete_and_locked_input_snapshot', async () => {
  seed(source)
  const latest = [{ ...source[0], name: 'Photos', useCount: 99 }, { id: 'legacy-hidden' }]
  const pending = [{ ...typeOnly, name: 'Photos', kinds: ['image'] }, keyword]
  beforeLock = () => {
    bytes = JSON.stringify(latest)
    pending[0].kinds.pop()
  }
  const result = await api.importSavedSearches(pending)
  assert.deepEqual(JSON.parse(bytes).slice(0, 2), latest)
  assert.deepEqual(result.searches.map(row => row.name), ['Photos', 'Photos (2)', 'Contracts'])
  assert.deepEqual(result.searches[1].kinds, ['image'])
  assert.deepEqual([writes, events], [1, 1])
})
await check('separate_invalid_overflow_and_shared_capacity', async () => {
  const existing = Array.from({ length: SAVED_SEARCH_LIMIT - 1 }, (_, i) => ({ ...keyword, id: 's' + i, name: 'A' + i }))
  seed(existing)
  const result = await api.importSavedSearches([keyword, null, typeOnly, { ...keyword, sort: '?' }, meaning])
  assert.deepEqual([result.added, result.invalid, result.overLimit, writes, events], [1, 2, 2, 1, 1])
  assert.equal(result.searches.length, SAVED_SEARCH_LIMIT)
  const full = bytes
  assert.equal((await api.importSavedSearches([keyword])).overLimit, 1)
  await assert.rejects(api.saveSavedSearch(meaning), /saved_search_limit/)
  await assert.rejects(api.duplicateSavedSearch(existing[0]), /saved_search_limit/)
  assert.equal(bytes, full)
  assert.deepEqual([writes, events], [1, 1])
  const edit = await api.saveSavedSearch({ ...existing[0], name: 'Rename at capacity' })
  assert.equal(edit.searches[0].name, 'Rename at capacity')
  seed([...edit.searches, source[1]])
  const oversized = bytes
  assert.equal((await api.importSavedSearches([keyword])).overLimit, 1)
  assert.equal(bytes, oversized)
})
await check('no_write_or_notification_on_failure_or_empty_batch', async () => {
  seed(source)
  const old = bytes
  failWrite = true
  await assert.rejects(api.importSavedSearches(searches), /simulated write failure/)
  assert.equal((await api.importSavedSearches([null, {}])).invalid, 2)
  assert.equal((await api.importSavedSearches([])).added, 0)
  failWrite = false
  assert.equal(bytes, old)
  assert.deepEqual([writes, events], [0, 0])
})
// Local IPC can grant the config lock in a different order from dispatch.
// A delayed response can be either the newest commit or an obsolete snapshot.
for (const earlier of ['import', 'delete']) {
  await check('overlap_' + earlier + '_dispatched_first', async () => {
    seed([source[0]])
    const state = { savedSearches: await api.savedSearches() }
    const original = state.savedSearches[0]
    const lists = presetLists(api, state, () => {})
    const held = Promise.withResolvers()
    let importing
    if (earlier === 'import') {
      importing = lists.savedBatch(held.promise)
      await lists.saved(api.saveSavedSearch({ ...source[0], name: 'Renamed' }))
      held.resolve(await api.importSavedSearches([keyword]))
    } else {
      const deleting = lists.saved(held.promise)
      const result = await api.importSavedSearches([keyword])
      importing = lists.savedBatch(Promise.resolve(result))
      held.resolve(await api.deleteSavedSearch(original.id, original))
      await deleting
    }
    assert.equal((await importing).added, 1)
    assert.deepEqual(state.savedSearches, await api.savedSearches())
    assert.deepEqual(state.savedSearches.map(row => row.name),
      earlier === 'import' ? ['Renamed', 'Contracts'] : ['Contracts (2)'])
  })
}
await check('late_import_reply_preserves_peer_changes', async () => {
  seed([])
  const state = { savedSearches: [] }
  const lists = presetLists(api, state, () => {})
  const held = Promise.withResolvers()
  const importing = lists.savedBatch(held.promise)
  const committed = await api.importSavedSearches([keyword])
  await lists.saved(api.deleteSavedSearch(committed.searches[0].id, committed.searches[0]))
  held.resolve(committed)
  assert.equal((await importing).added, 1)
  assert.deepEqual(state.savedSearches, [])
  assert.deepEqual(await api.savedSearches(), [])
})
await check('fallback_retry_recomputes_names_and_counts', async () => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
  seed([])
  const get = localStorage.getItem
  let reads = 0
  localStorage.getItem = k => {
    if (k === key && ++reads === 2) bytes = JSON.stringify([source[0]])
    return get(k)
  }
  const result = await api.importSavedSearches([keyword, null])
  localStorage.getItem = get
  assert.deepEqual([result.added, result.invalid, writes, events], [1, 1, 1, 1])
  assert.deepEqual(result.searches.map(row => row.name), ['Contracts', 'Contracts (2)'])
})
await check('single_batch_native_ipc', async () => {
  window.__TAURI__ = { core: { invoke: (command, args) => ({ command, args }) }, event: {} }
  const { api: native } = await import('../app/ui/bridge.js?transfer-native')
  assert.deepEqual(await native.importSavedSearches(parseSavedSearchImport(text).searches), {
    command: 'import_saved_searches', args: { searches },
  })
})
console.log('Saved-search transfer OK: ' + passed.size + ' unique cases')
