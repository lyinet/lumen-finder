// Offline regression for Recent & Frequent open-count ranges. All paths,
// history, metadata and clipboard writes are synthetic.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mock } from 'node:test'
import { collectFiles, emptyFacets, megabyte } from '../app/ui/file-collections.js'
import { recentOpenCountMatches, recentOpenCountPeriods } from '../app/ui/recent-files.js'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const readmes = [
  readFileSync(new URL('../README.md', import.meta.url), 'utf8'),
  readFileSync(new URL('../README.zh-CN.md', import.meta.url), 'utf8'),
]
for (const term of ['Open count', '1 time', '2–4 times', '5+ times', 'open-count range']) {
  assert.ok(readmes[0].includes(term), 'English README missing ' + term)
}
for (const term of ['打开次数', '1 次', '2–4 次', '5 次以上', '打开次数范围']) {
  assert.ok(readmes[1].includes(term), 'Chinese README missing ' + term)
}

const now = new Date(2027, 0, 31, 12)
const rows = [
  { path: '/virtual/Alpha/report-1.pdf', openCount: 1, lastOpened: new Date(2027, 0, 31, 11).getTime() },
  { path: '/virtual/Zeta/z-report.md', openCount: 2, lastOpened: new Date(2027, 0, 29, 11).getTime() },
  { path: '/virtual/Alpha/a-report.pdf', openCount: 4, lastOpened: new Date(2027, 0, 23, 11).getTime() },
  { path: '/virtual/Delta/report-5.txt', openCount: 5, lastOpened: new Date(2027, 0, 19, 11).getTime() },
  { path: '/virtual/Epsilon/report-8.pdf', openCount: 8, lastOpened: new Date(2026, 11, 31, 11).getTime() },
  { path: '/virtual/Zeta/other-1.pdf', openCount: 1, lastOpened: new Date(2026, 11, 20, 11).getTime() },
]
const metadata = rows.map((row, i) => ({
  path: row.path, size: [400 * 1024, 2 * megabyte, 12 * megabyte, 3 * megabyte, 4 * megabyte, 500 * 1024][i],
  mtime: now.getTime() / 1000,
}))
const attributes = new Map(metadata.map(row => [row.path, row]))
const expected = { all: 6, once: 2, two_to_four: 2, five_plus: 2 }
assert.deepEqual(collectFiles(rows, attributes, emptyFacets, now, 'all').openCounts, expected)
for (const period of ['all', ...recentOpenCountPeriods]) {
  assert.deepEqual(
    collectFiles(rows, attributes, emptyFacets, now, 'all', 'all', period).matches.map(row => row.path),
    rows.filter(row => recentOpenCountMatches(row.openCount, period)).map(row => row.path),
  )
}
const combined = collectFiles(rows, attributes, emptyFacets, now, '.pdf', 'last_30_days', 'once')
assert.deepEqual(combined.matches.map(row => row.path), ['/virtual/Alpha/report-1.pdf'])
assert.deepEqual(combined.openCounts, { all: 2, once: 1, two_to_four: 1, five_plus: 0 })
assert.deepEqual(combined.recentCounts, { all: 2, today: 1, last_7_days: 1, last_30_days: 1, older: 1 })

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
const choose = (field, value) => { field.value = value; field.onchange() }
const input = (field, value) => { field.value = value; field.oninput() }
const visiblePaths = list => [...list.innerHTML.matchAll(/<code>([^<]+)<\/code>/g)].map(match => match[1])
let history = rows
api.recentFiles = async () => history
api.fileListMetadata = async () => metadata
api.checkRecentPaths = async files => files.map(() => 'present')

async function openList() {
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await new Promise(resolve => setImmediate(resolve))
  return fixture.modal
}

async function exercise(locale) {
  setLanguage(locale)
  const modal = await openList()
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list')
  const openCount = get('recent-files-open-count')
  const time = get('recent-files-time'), ext = get('recent-files-extension')
  const size = get('file-list-size'), reset = get('recent-files-reset')
  assert.equal(openCount.value, 'all')
  for (const [value, label] of Object.entries({ all: T.recent_files_all_open_counts, ...T.recent_files_open_counts })) {
    assert.ok(openCount.innerHTML.includes(label + ' · '), value)
  }
  assert.ok(openCount.innerHTML.includes(T.recent_files_all_open_counts + ' · 6'))
  assert.ok(openCount.innerHTML.includes(T.recent_files_open_counts.once + ' · 2'))
  assert.ok(openCount.innerHTML.includes(T.recent_files_open_counts.two_to_four + ' · 2'))
  assert.ok(openCount.innerHTML.includes(T.recent_files_open_counts.five_plus + ' · 2'))

  choose(openCount, 'two_to_four')
  assert.deepEqual(visiblePaths(list), [rows[1].path, rows[2].path])
  assert.equal(reset.hidden, false)
  const unchanged = list.innerHTML
  choose(openCount, 'two_to_four')
  assert.equal(list.innerHTML, unchanged, 'repeated open-count selection must not redraw')
  click(modal.querySelector('[data-order="name"]'))
  assert.deepEqual(visiblePaths(list), [rows[2].path, rows[1].path])
  click(get('recent-files-group-date'))
  assert.deepEqual(visiblePaths(list), [rows[1].path, rows[2].path])
  assert.equal((list.innerHTML.match(/class="recent-file-group"/g) ?? []).length, 2)
  click(modal.querySelector('[data-order="recent"]'))

  choose(ext, '.pdf')
  choose(size, 'under_1mb')
  choose(time, 'today')
  input(get('file-list-filter'), 'report')
  choose(openCount, 'once')
  assert.deepEqual(visiblePaths(list), [rows[0].path])
  assert.ok(openCount.innerHTML.includes(T.recent_files_all_open_counts + ' · 1'))
  assert.equal(get('recent-files-copy-markdown').disabled, false)
  assert.equal(get('recent-files-copy-json').disabled, false)
  assert.equal(get('recent-files-copy-tsv').disabled, false)
  await Promise.all(['recent-files-copy-markdown', 'recent-files-copy-json', 'recent-files-copy-tsv']
    .map(id => get(id).onclick({ stopPropagation() {} })))
  assert.equal(clipboard.length, (Object.keys(translations).indexOf(locale) + 1) * 3)
  assert.ok(clipboard.at(-3).includes('/virtual/Alpha/'))
  assert.ok(JSON.parse(clipboard.at(-2))[0].path === rows[0].path)
  assert.ok(clipboard.at(-1).split('\n')[1].includes(rows[0].path))

  choose(openCount, 'five_plus')
  assert.ok(list.innerHTML.includes(T.recent_files_open_count_empty(T.recent_files_open_counts.five_plus)))
  assert.equal(get('recent-files-copy-json').disabled, true)
  click(reset)
  assert.equal(openCount.value, 'all')
  assert.equal(time.value, 'all')
  assert.equal(ext.value, 'all')
  assert.equal(size.value, 'all')
  assert.deepEqual(visiblePaths(list), rows.map(row => row.path))
  assert.equal(writes.length, 0)
  ui.fileListDialog.close()
}

for (const locale of Object.keys(translations)) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now.getTime() })
  try { await exercise(locale) }
  finally { ui.fileListDialog?.close(); mock.timers.reset() }
}

history = []
const emptyModal = await openList()
const emptyList = emptyModal.querySelector('.recent-files-list')
assert.ok(emptyList.innerHTML.includes(T.recent_files_empty))
assert.ok(!emptyList.innerHTML.includes(T.recent_files_open_count_empty('')))
assert.equal(emptyModal.querySelector('#recent-files-copy-json').disabled, true)
ui.fileListDialog.close()

console.log('Recent open-count ranges OK — boundaries, counts, stacked filters, sorting-compatible visible copies, empty states, clear recovery, no writes and 3 locales')
