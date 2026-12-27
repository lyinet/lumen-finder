// Deterministic summary and pagination checks, including the actual preview bridge.
import assert from 'node:assert/strict'
import { previewMonth, previewOverview, previewTimeline } from '../app/ui/preview-stats.js'
import { monthPage, PAGE_SIZE, timelineScale } from '../app/ui/timeline.js'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'

const day = 86400, week = 7 * day, age = 730 * day, big = 50 * 1024 * 1024
const at = new Date(2026, 6, 15, 12).getTime() / 1000
const file = (id, mtime, extra = {}) => ({ id, mtime, size: 0, parent: '/a', kind: 'pdf', ...extra })
const sum = (list, key) => list.reduce((s, x) => s + x[key], 0)

const rows = [
  file(1, at - week, { ctime: at }),
  file(2, at - week - 1, { ctime: at, parent: '/b' }),
  file(3, at, { ctime: at - week - 1 }),
  file(4, at + 1),
  file(5, at - age, { size: big }),
  file(6, at - age - 1, { size: big, offline: true }),
  file(7, at - age - 1, { size: big, cloud: true, kind: 'video' }),
  file(8, at - age - 1, { size: big - 1 }),
]
const ov = previewOverview(rows, at)
assert.deepEqual([ov.added_7d, ov.changed_7d, ov.active_7d], [2, 2, 3])
assert.deepEqual([ov.forgotten_files, ov.forgotten_bytes], [1, big])
assert.equal(previewOverview(rows, at + 1).forgotten_files, 2)
assert.deepEqual(ov.kinds[0], { kind: 'pdf', files: 7, bytes: 3 * big - 1, folders: 2 })
assert.deepEqual(ov.top_folders.map(f => [f.path, f.files]), [['/a', 7], ['/b', 1]])
assert.equal(sum(ov.kinds, 'bytes'), sum(rows, 'size'))
assert.equal(previewOverview([file(1, at)], at).kinds[0].bytes, 0)
assert.deepEqual(previewOverview([], at).kinds, [])

const midnight = new Date(2024, 2, 1).getTime() / 1000
const boundary = [file(1, midnight - 1), file(2, midnight), file(3, 631152000), file(4, at + day)]
assert.deepEqual(previewTimeline(boundary, at).map(m => m.month), ['2024-03', '2024-02'])
assert.equal(previewMonth(boundary, '2024-02', null, 10, 0, at)[0].id, 1)
assert.equal(previewMonth(boundary, '2026-07', null, 10, 0, at).length, 0)
assert.deepEqual(previewMonth(boundary, '2024-13', null, 10, 0, at), [])
const history = Array.from({ length: 300 }, (_, i) => file(i, new Date(2000, i, 15).getTime() / 1000))
const months = previewTimeline(history, at)
assert.equal(months.length, 300)
const scale = timelineScale(months)
assert.equal(scale.years.get('2000'), 12)
assert.equal(scale.max, 1)

// The oldest six kinds cannot be inferred from the first 1,000 files.
// Deliberately reverse tied ids to catch unstable pagination.
const large = Array.from({ length: 1100 }, (_, i) => file(1100 - i, at))
for (const kind of ['image', 'video', 'archive', 'document', 'audio', 'design']) {
  large.push(file(large.length + 1, at - 1, { kind }))
}
const month = '2026-07'
const calls = []
const mock = {
  timeline: async () => previewTimeline(large, at),
  month: async (...args) => {
    calls.push(args)
    return previewMonth(large, ...args, at)
  },
}
let stat
const ids = []
for (let i = 0; i < large.length; i += PAGE_SIZE) {
  const page = await monthPage(mock, month, null, i, stat)
  stat = page.stat
  assert.equal(page.total, large.length)
  assert.equal(page.offset, i)
  ids.push(...page.items.map(f => f.id))
}
assert.equal(stat.kinds.length, 7)
assert.deepEqual(ids, large.map((_, i) => i + 1))
const rare = await monthPage(mock, month, 'design', 0, stat)
assert.equal(rare.total, 1)
assert.equal(rare.items[0].kind, 'design')
assert.deepEqual(calls.at(-1), [month, 'design', PAGE_SIZE, 0])
assert.ok(calls.every(c => c[2] === 100))
assert.equal((await monthPage(mock, month, 'pdf', 1100, stat)).offset, 1000)
assert.equal((await monthPage(mock, '2000-01', null, 0)).stat, null)
large.splice(6)
const shrunk = await monthPage(mock, month, null, 1100, stat)
assert.equal(shrunk.offset, 0)
assert.equal(shrunk.total, 6)
await assert.rejects(monthPage({ ...mock, month: async () => [] }, month, null, 0), /Month changed/)
await assert.rejects(monthPage({ timeline: async () => { throw Error('read') } }, month, null, 0), /read/)

globalThis.window = {}
globalThis.location = { hash: '#first' }
globalThis.document = { documentElement: {} }
globalThis.addEventListener = () => {}
globalThis.localStorage = { getItem: () => null, setItem: () => {} }
let clock = at * 1000
const timers = new Set()
Date.now = () => clock
globalThis.setInterval = fn => { timers.add(fn); return fn }
globalThis.clearInterval = fn => timers.delete(fn)
const { api } = await import('../app/ui/bridge.js')
async function checkSnapshot() {
  const { status } = await api.snapshot()
  const overview = await api.overview(), timeline = await api.timeline()
  for (const key of ['files', 'bytes']) {
    assert.equal(sum(overview.kinds, key), status[key])
    assert.equal(sum(timeline, key), status[key])
  }
  const forgotten = await api.forgotten(status.files)
  assert.equal(overview.forgotten_files, forgotten.length)
  assert.equal(overview.forgotten_bytes, sum(forgotten, 'size'))
  return status.files
}
assert.equal(await checkSnapshot(), 0)
assert.deepEqual(await api.month(month, null, 100), [])
await api.startScan()
clock += 1000
for (const tick of [...timers]) tick()
const partial = await checkSnapshot()
clock += 6000
for (const tick of [...timers]) tick()
const total = await checkSnapshot()
assert.ok(partial > 0 && total > partial)
const timeline = await api.timeline()
const sample = timeline.find(m => m.files > 10)
const first = await api.month(sample.month, null, 10)
assert.deepEqual((await api.month(sample.month, null, 5, 5)), first.slice(5))
assert.ok(first.every(f => !('text' in f) && !('snippet' in f)))
assert.equal((await api.overview()).top_folders.length, 8)

window.__TAURI__ = { core: { invoke: (command, args) => ({ command, args }) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native')
assert.deepEqual(native.month(month, 'pdf', 100, 300), { command: 'month', args: { month, kind: 'pdf', limit: 100, offset: 300 } })
assert.equal(LANG, 'en')
for (const language of ['en', 'zh', 'zh-TW']) {
  setLanguage(language)
  for (const key of ['tl_empty', 'tl_month_empty', 'tl_prev', 'tl_next', 'ins_empty', 'summary_loading', 'summary_error']) {
    assert.ok(T[key], language + '.' + key)
  }
  assert.match(T.tl_range('101', '200', '1,106'), /101.*200.*1,106/)
  assert.match(T.ins_week('3'), /<b>3<\/b>/)
}
console.log('Timeline and Insights OK — empty/partial/full scan, 300 months, 1,106 files, activity, cloud, paging, retry, locales')
