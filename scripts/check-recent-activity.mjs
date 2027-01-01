// In-memory storage, synthetic preview files and a native IPC double only.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { resultHistory } from '../app/ui/activity.js'
import { LANG, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
for (const t of Object.values(translations)) {
  assert.ok(t.activity_count(2).includes('2'))
  assert.ok(t.activity_clear && t.activity_confirm && t.activity_recent && t.activity_frequent)
}
globalThis.window = {}
globalThis.location = { hash: '' }
const storage = new Map(), listeners = []
globalThis.localStorage = {
  getItem: k => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, String(v)),
}
globalThis.addEventListener = (event, fn) => { if (event === 'storage') listeners.push(fn) }
const bridge = async id => (await import(`../app/ui/bridge.js?activity=${id}`)).api
const api = await bridge('first')
const files = await api.recent(10000)
const unique = [...new Map(files.filter(f => !f.offline).map(f => [f.path, f])).values()]
const [a, b] = unique
const empty = { recent: [], frequent: [] }
assert.deepEqual(await api.fileActivity(), empty)
const events = []
await api.on('app://activity', value => events.push(value))
const history = resultHistory(api, assert.fail, 5)
const regressionCalls = []
const regression = resultHistory({ recordSearchResult: async path => regressionCalls.push(path) }, assert.fail, 5)
// A filter can refresh without calling begin(). An empty result must cancel
// the row that was selected from the previous result set.
regression.select('old-filter', { path: '/virtual/old-filter.pdf' })
regression.results('filtered-empty', null)
await wait(15)
assert.deepEqual(regressionCalls, [], 'empty filtered results must not record the old row')
// A new search remains armed after an early row selection, so its returned
// first hit replaces the provisional old row before the timer fires.
regression.begin()
regression.select('new-search', { path: '/virtual/old-row.pdf' })
regression.results('new-search', { path: '/virtual/new-result.pdf' })
await wait(15)
assert.deepEqual(regressionCalls, ['/virtual/new-result.pdf'], 'new results must replace an old provisional selection')

// Cancellation also applies after the timer has handed a write to the bridge.
// Re-selecting the very same path must still supersede the previous attempt.
const errors = []
let write
const delayed = resultHistory({ recordSearchResult: () => write.promise }, error => errors.push(error))
for (const supersede of [delayed.cancel, delayed.begin, () => delayed.select('again', a), () => delayed.results('filter', null)]) {
  write = Promise.withResolvers()
  delayed.select('old', a)
  const stale = delayed.flush()
  supersede()
  write.reject('cancelled write')
  await stale
  assert.deepEqual(errors, [])
}
write = Promise.withResolvers()
delayed.select('current', a)
const current = delayed.flush()
await delayed.flush()
write.reject('current write')
await current
assert.deepEqual(errors, ['current write'])

history.results('background', a)
history.begin()
history.results('  ', a)
history.begin()
history.results('nothing', null)
await history.flush()
assert.deepEqual(events, [])
history.begin()
history.results('partial', a)
history.begin()
history.results('never-store-this-query', b)
await wait(15)
assert.deepEqual(events, ['changed'])
const [found] = (await api.fileActivity()).recent
assert.equal(found.path, b.path)
assert.equal(found.opened, false)
assert.ok(!('text' in found) && !('snippet' in found))
assert.ok(![...storage.values()].join('').includes('never-store-this-query'))
assert.deepEqual(await api.recentlyOpened(10), [])
history.select('selected', a)
history.select('selected', b)
await history.flush()
assert.equal((await api.fileActivity()).recent.length, 1)
await api.open(a.path)
assert.equal((await api.fileActivity()).frequent.length, 0)
await api.reveal(a.path)
await api.open(b.path)
await api.open(b.path)
await api.open(b.path)
await assert.rejects(api.open('/synthetic/no-file'), e => e === 'moved')
const offline = files.find(f => f.offline)
if (offline) await assert.rejects(api.open(offline.path), e => e === 'offline')
const second = await bridge('restart')
const activity = await second.fileActivity()
assert.deepEqual(activity.recent.map(f => f.path), [b.path, a.path])
assert.deepEqual(activity.frequent.map(f => f.count), [3, 2])
assert.ok(activity.recent.every(f => f.opened))
for (const f of unique.slice(2, 68)) await second.recordSearchResult(f.path)
assert.equal((await api.fileActivity()).recent.length, 60)
assert.equal((await api.fileActivity()).frequent.length, 2)
for (const f of unique.slice(2, 9)) { await api.open(f.path); await api.open(f.path) }
assert.equal((await second.fileActivity()).frequent.length, 6)
history.select('pending', a)
await api.on('app://activity', action => { if (action === 'cleared') history.cancel() })
await second.clearFileActivity()
for (const notify of listeners) notify({ key: 'lumen.preview.activity', newValue: '[]' })
await wait(15)
assert.equal(events.at(-1), 'cleared')
assert.deepEqual(await (await bridge('after-clear')).fileActivity(), empty)
assert.equal((await api.recent(10000)).length, files.length)
assert.deepEqual(await api.recentlyOpened(10), [])
const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => calls.push([cmd, args]) }, event: {} }
const native = await bridge('native')
await native.recordSearchResult('/synthetic/file.pdf')
await native.fileActivity()
await native.clearFileActivity()
assert.deepEqual(calls, [
  ['record_search_result', { path: '/synthetic/file.pdf' }],
  ['file_activity', undefined], ['clear_file_activity', undefined],
])
console.log('Recent activity, search selection, frequency, persistence, clearing and native bridge passed')
