// Offline regression for Recent & Frequent open-time ranges. Every path,
// timestamp, metadata row and clipboard operation is synthetic.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mock } from 'node:test'
import { collectFiles, emptyFacets, megabyte } from '../app/ui/file-collections.js'
import { recentOpenedMatches, recentOpenedPeriods, recentOpenedStart } from '../app/ui/recent-files.js'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const readmes = [
  readFileSync(new URL('../README.md', import.meta.url), 'utf8'),
  readFileSync(new URL('../README.zh-CN.md', import.meta.url), 'utf8'),
]
for (const term of ['Recent open time', 'All time', 'Last 7 days', 'Last 30 days', 'local calendar boundaries']) {
  assert.ok(readmes[0].includes(term), 'English README missing ' + term)
}
for (const term of ['最近打开时间', '全部时间', '最近 7 天', '最近 30 天', '本地日历边界']) {
  assert.ok(readmes[1].includes(term), 'Chinese README missing ' + term)
}
const now = new Date(2027, 0, 31, 12)
const paths = [
  '/synthetic/Today.pdf', '/synthetic/Week.md', '/synthetic/Seven.txt',
  '/synthetic/Thirty.png', '/synthetic/Older.pdf', '/synthetic/Today-2.pdf',
]
const at = (days, hour = 10) => new Date(2027, 0, 31 - days, hour).getTime()
const rows = paths.map((path, i) => ({
  path, openCount: i + 1, lastOpened: [at(0, 11), at(6), at(7, 23), at(29), at(30, 23), at(0, 9)][i],
}))
const metadata = rows.map((row, i) => ({
  path: row.path, size: [500 * 1024, 2 * megabyte, 3 * megabyte, 4 * megabyte, 5 * megabyte, 700 * 1024][i],
  mtime: now.getTime() / 1000,
}))
const attributes = new Map(metadata.map(row => [row.path, row]))

// Calendar boundaries are local and inclusive at midnight. This also runs in
// DST and non-DST zones when the shell invokes the script with TZ set.
const boundaryNow = new Date(2027, 2, 14, 12)
assert.equal(new Date(recentOpenedStart('today', boundaryNow)).getHours(), 0)
assert.equal(new Date(recentOpenedStart('today', boundaryNow)).getDate(), 14)
assert.equal(new Date(recentOpenedStart('last_7_days', boundaryNow)).getDate(), 8)
assert.equal(new Date(recentOpenedStart('last_30_days', boundaryNow)).getDate(), 13)
assert.equal(recentOpenedMatches(recentOpenedStart('last_7_days', boundaryNow), 'last_7_days', boundaryNow), true)
assert.equal(recentOpenedMatches(recentOpenedStart('last_7_days', boundaryNow) - 1, 'last_7_days', boundaryNow), false)
assert.equal(recentOpenedMatches(recentOpenedStart('last_30_days', boundaryNow) - 1, 'older', boundaryNow), true)
assert.equal(recentOpenedMatches(recentOpenedStart('last_30_days', boundaryNow), 'older', boundaryNow), false)

const all = collectFiles(rows, attributes, emptyFacets, now, 'all', 'all')
assert.deepEqual(all.recentCounts, { all: 6, today: 2, last_7_days: 3, last_30_days: 5, older: 1 })
for (const period of recentOpenedPeriods) {
  const result = collectFiles(rows, attributes, emptyFacets, now, 'all', period)
  assert.deepEqual(result.matches.map(row => row.path), rows.filter(row => recentOpenedMatches(row.lastOpened, period, now)).map(row => row.path))
}
const narrowed = collectFiles(rows, attributes, { ...emptyFacets, size: 'under_1mb' }, now, '.pdf', 'last_7_days')
assert.deepEqual(narrowed.matches.map(row => row.path), [paths[0], paths[5]])
assert.deepEqual(narrowed.recentCounts, { all: 2, today: 2, last_7_days: 2, last_30_days: 2, older: 0 })
assert.equal(narrowed.extensions.get('.pdf'), 2)
assert.equal(narrowed.extensions.get('.md'), 0)
assert.equal(narrowed.counts.under_1mb, 2)

const storage = new Map(), writes = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => { writes.push(key); storage.set(key, String(value)) },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const clipboard = []
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async text => clipboard.push(text) } } })
const click = button => button.onclick({ stopPropagation() {} })
const waitForOpen = async () => {
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await new Promise(resolve => setImmediate(resolve))
  mock.timers.tick(0)
  return fixture.modal
}
const choose = (field, value) => { field.value = value; field.onchange() }
const visiblePaths = list => [...list.innerHTML.matchAll(/<code>([^<]+)<\/code>/g)].map(match => match[1])
const indexPaths = list => visiblePaths(list).map(path => paths.indexOf(path))

let history = rows
api.recentFiles = async () => history
api.fileListMetadata = async () => metadata
api.checkRecentPaths = async files => files.map(() => 'present')

async function exercise(locale) {
  setLanguage(locale)
  const modal = await waitForOpen()
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list')
  const time = get('recent-files-time'), ext = get('recent-files-extension'), size = get('file-list-size')
  const reset = get('recent-files-reset'), save = get('file-rule-save')
  assert.equal(time.value, 'all')
  for (const [value, label] of Object.entries({ all: T.recent_files_all_time, ...T.recent_files_time })) {
    assert.ok(time.innerHTML.includes(label + ' · '), value)
  }
  assert.ok(time.innerHTML.includes(T.recent_files_all_time + ' · 6'))
  assert.ok(time.innerHTML.includes(T.recent_files_time.today + ' · 2'))
  assert.ok(time.innerHTML.includes(T.recent_files_time.last_7_days + ' · 3'))
  assert.ok(time.innerHTML.includes(T.recent_files_time.last_30_days + ' · 5'))
  assert.ok(time.innerHTML.includes(T.recent_files_time.older + ' · 1'))
  assert.deepEqual(indexPaths(list), [0, 5, 1, 2, 3, 4])
  assert.equal(reset.hidden, true)

  choose(time, 'last_7_days')
  assert.deepEqual(indexPaths(list), [0, 5, 1])
  assert.equal(save.disabled, true)
  assert.ok(!get('recent-files-extension-note').hidden)
  const unchanged = list.innerHTML
  choose(time, 'last_7_days')
  assert.equal(list.innerHTML, unchanged, 'repeated time selection must not redraw')

  choose(ext, '.pdf')
  assert.ok(time.innerHTML.includes(T.recent_files_all_time + ' · 3'))
  assert.ok(time.innerHTML.includes(T.recent_files_time.older + ' · 1'))
  choose(size, 'under_1mb')
  assert.deepEqual(indexPaths(list), [0, 5])
  assert.ok(time.innerHTML.includes(T.recent_files_time.last_30_days + ' · 2'))
  assert.ok(ext.innerHTML.includes('.md · 0'))
  choose(time, 'older')
  assert.deepEqual(indexPaths(list), [])
  assert.ok(list.innerHTML.includes(T.recent_files_time_empty(T.recent_files_time.older)))
  assert.ok(!list.innerHTML.includes(T.recent_files_empty))
  assert.ok(get('recent-files-copy-json').disabled && get('recent-files-copy-markdown').disabled)
  choose(time, 'all')
  click(reset)
  assert.equal(time.value, 'all')
  assert.equal(ext.value, 'all')
  assert.equal(size.value, 'all')
  assert.deepEqual(indexPaths(list), [0, 5, 1, 2, 3, 4])
  assert.equal(writes.length, 0)
  ui.fileListDialog.close()

  history = []
  const emptyModal = await waitForOpen()
  const emptyList = emptyModal.querySelector('.recent-files-list')
  assert.ok(emptyList.innerHTML.includes(T.recent_files_empty))
  assert.ok(!emptyList.innerHTML.includes(T.recent_files_time_empty(T.recent_files_time.older)))
  ui.fileListDialog.close()
  history = rows
}

for (const locale of Object.keys(translations)) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now.getTime() })
  try { await exercise(locale) }
  finally { ui.fileListDialog?.close(); mock.timers.reset() }
}

// A newer history request owns the view. The old reply must not erase its rows
// or its current temporary time selection.
mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now.getTime() })
try {
  setLanguage('en')
  const modal = await waitForOpen(), time = modal.querySelector('#recent-files-time')
  const list = modal.querySelector('.recent-files-list')
  choose(time, 'last_30_days')
  const old = Promise.withResolvers()
  api.recentFiles = () => old.promise
  const stale = ui.fileListDialog.recentChanged()
  api.recentFiles = async () => [rows[0]]
  await ui.fileListDialog.recentChanged()
  assert.deepEqual(indexPaths(list), [0])
  old.resolve([])
  await stale
  assert.deepEqual(indexPaths(list), [0])

  // Metadata from an earlier request is also stale by request id.
  const oldMetadata = Promise.withResolvers()
  api.fileListMetadata = () => oldMetadata.promise
  const loading = ui.fileListDialog.refreshMetadata(true)
  choose(time, 'today')
  api.fileListMetadata = async () => metadata
  await ui.fileListDialog.refreshMetadata()
  assert.deepEqual(indexPaths(list), [0])
  oldMetadata.resolve([])
  await loading
  assert.deepEqual(indexPaths(list), [0])
  ui.fileListDialog.close()
} finally {
  ui.fileListDialog?.close()
  mock.timers.reset()
}

console.log(`Recent open-time ranges OK — ${process.env.TZ ?? 'default zone'}, boundaries, counts, combinations, empty states, repeated selection, stale replies, no writes and 3 locales`)
