// Run offline with Node 24. The preview, dialogs and native calls use synthetic data.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { collectFiles, emptyFacets, fileTypes, modifiedPeriods, largeBytes, megabyte, sizeFacets } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const types = {
  document: ['Notes.PDF', '表格.xlsx', 'Book.EPUB', 'notes.md', 'deck.pptx'],
  image: ['a.HEIC', 'b.svg'], audio: ['Voice.m4a', 'C.MP3'], video: ['intro.mov', 'end.MKV'],
  archive: ['pack.TAR.GZ', 'z.7z'], code: ['main.rs', 'app.ts', 'UI.JSX', 'Dockerfile', '工具.py'],
  design: ['poster.psd'], other: ['no suffix', '.png', 'odd.', 'a.unknown'],
}
assert.deepEqual(fileTypes, Object.keys(types))
const named = name => ({ path: '/virtual/archive.zip/' + name })
const inputs = Object.values(types).flat().map(named)
for (const [key, names] of Object.entries(types)) {
  const { matches, counts, unavailable } = collectFiles(inputs, new Map(), { ...emptyFacets, kind: key })
  assert.deepEqual(matches, names.map(named))
  assert.equal(unavailable, inputs.length)
  assert.equal(counts[key], names.length)
  assert.equal(fileTypes.reduce((sum, id) => sum + counts[id], 0), inputs.length)
}

const seconds = (...args) => new Date(...args).getTime() / 1000
const now = new Date(2026, 2, 11, 15) // Wednesday after the US spring clock change.
const today = seconds(2026, 2, 11), monday = seconds(2026, 2, 9), month = seconds(2026, 2, 1)
const dates = [today, today - 1, monday, monday - 1, month, month - 1, 0, now / 1000 + 1, null, NaN]
const samples = dates.map((_, i) => ({ path: '/test/' + i, lastOpened: now.getTime() }))
const sizes = [0, megabyte - 1, megabyte, 10 * megabyte, 10 * megabyte + 1,
  largeBytes, largeBytes + 1, 2, null, NaN]
const attributes = new Map(samples.map(({ path }, i) => [path, { mtime: dates[i], size: sizes[i] }]))
const expected = {
  today: [0], week: [0, 1, 2], month: [0, 1, 2, 3, 4], earlier: [5, 6],
  under_1mb: [0, 1, 7], one_to_10mb: [2, 3], ten_to_100mb: [4, 5], over_100mb: [6], large: [5, 6],
}
assert.equal(largeBytes, 104857600)
const facet = key => [...sizeFacets, 'large'].includes(key) ? 'size' : modifiedPeriods.includes(key) ? 'modified' : 'kind'
const unfiltered = collectFiles(samples, attributes, emptyFacets, now)
for (const key of [...modifiedPeriods, ...sizeFacets, 'large']) {
  const { matches, counts } = collectFiles(samples, attributes, { ...emptyFacets, [facet(key)]: key }, now)
  assert.deepEqual(matches, expected[key].map(i => samples[i]), key)
  for (const [sibling, members] of Object.entries(expected)) {
    assert.equal(unfiltered.counts[sibling], members.length)
    const visible = facet(key) === facet(sibling) ? members : members.filter(i => expected[key].includes(i))
    assert.equal(counts[sibling], visible.length)
  }
}
const year = collectFiles([samples[0]], new Map([[samples[0].path, { mtime: seconds(2025, 11, 31) }]]),
  { ...emptyFacets, modified: 'week' }, new Date(2026, 0, 1))
assert.equal(year.counts.week, 1)
assert.equal(year.counts.month, 0)
assert.equal(year.counts.earlier, 1)
assert.equal(year.counts.large, 0)
assert.equal(year.unavailable, 1)

const pins = 'lumen.preview.favorites', recent = 'lumen.preview.recent_files'
const storage = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const a = '/test/Cafe\u0301/Report.PDF', b = '/test/Report.png', c = '/test/other/Report.pdf', d = '/test/code.TS'
const paths = [a, b, c, d]
const history = paths.map((path, i) => ({ path, lastOpened: Date.now() - i * 1000, openCount: i + 1 }))
const saved = { paths, groups: [{ name: 'all', paths: [a, b] }] }
const [preview] = (await api.recent(30)).filter(file => !file.offline)
storage.set(pins, JSON.stringify([preview.path, d]))
storage.set(recent, JSON.stringify([history[0]]))
assert.deepEqual(await api.fileListMetadata(true), [{ path: preview.path, size: preview.size, mtime: preview.mtime }])
assert.deepEqual(await api.fileListMetadata(false), [])

const midnight = new Date().setHours(0, 0, 0, 0) / 1000
const rows = [{ path: c, size: largeBytes + 1, mtime: 1 }, { path: a, size: largeBytes, mtime: midnight },
  { path: b, size: largeBytes - 1, mtime: 1 }]
api.checkFavoritePaths = async batch => batch.map(path => path === d ? 'missing' : 'present')
const click = button => button.onclick({ stopPropagation() {} })
async function open(favorites, sidebar = false) {
  const trigger = favorites ? '.favorites-trigger' : '.recent-files-trigger'
  if (sidebar) {
    const stage = fixture.element()
    let links
    stage.append = node => { node.append = child => { links = child } }
    await ui.viewCollections(stage)
    assert.ok(links.html.includes(T.file_collections_browse))
    click(links.querySelector(trigger))
  } else click(ui.searchHistoryView().querySelector(trigger))
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const select = get('file-list-collection'), group = get('favorites-group'), input = get('file-list-filter')
  const controls = { kind: select, modified: get('file-list-modified'), size: get('file-list-size') }
  const list = modal.querySelector('.recent-files-list')
  assert.ok(modal.html.includes('for="file-list-collection">' + T.col_title))
  assert.equal(document.activeElement, input)
  const htmlLabel = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  for (const key of [...fileTypes, ...modifiedPeriods, ...sizeFacets]) {
    assert.ok(T.file_collections[key] && controls[facet(key)].innerHTML.includes(htmlLabel(T.file_collections[key])), key)
  }
  return {
    modal, list, get, select, input, clear: get('recent-files-clear'),
    controls,
    choose(key) { const field = controls[facet(key)]; field.value = key; field.onchange() },
    reset(field) { controls[field].value = 'all'; controls[field].onchange() },
    group(value) { group.value = value; group.onchange() },
    search(text) { input.value = text; input.oninput() },
    count(key, value) { assert.ok(controls[facet(key)].innerHTML.includes('value="' + key + '">' +
      (key === 'all' ? T.file_any.kind : T.file_collections[key]) + ' · ' + value + '</option>'), key + ' ' + value) },
    expect(files, total = paths.length) {
      assert.deepEqual([...list.innerHTML.matchAll(/<code>(.*?)<\/code>/g)].map(m => m[1]), files)
      assert.equal(get('file-list-count').textContent, T.file_list_count(String(files.length), String(total)))
    },
    escape() { modal.handlers.keydown({ key: 'Escape', stopPropagation() {}, preventDefault() {} }) },
    close() { click(get('recent-files-close')) },
  }
}

for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  storage.set(pins, JSON.stringify(saved))
  storage.set(recent, JSON.stringify(history))
  const before = new Map(storage)
  let clipboard
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async value => { clipboard = value },
  } })
  let scope
  api.fileListMetadata = async favorites => { scope = favorites; return rows }
  const f = await open(true, true)
  assert.equal(scope, true)
  f.expect(paths)
  f.count('all', 4)
  f.count('today', 1)
  f.count('ten_to_100mb', 2)
  assert.equal(f.get('file-collection-status').textContent, T.file_collections_unknown('1'))
  click(f.clear)
  f.choose('document')
  assert.ok(f.clear.hidden && !f.clear.classList.contains('armed') && f.get('favorites-cleanup').hidden)
  f.expect([a, c])
  f.count('image', 1)
  f.group('g:all')
  f.expect([a])
  f.count('document', 1)
  f.count('ten_to_100mb', 1)
  f.search('CAFÉ')
  f.count('all', 1)
  f.count('image', 0)
  await click(f.get('favorites-copy-markdown'))
  assert.equal(clipboard.split('\n').length, 1)
  assert.equal(decodeURIComponent(new URL(clipboard.match(/\((file:.*)\)$/)[1]).pathname), a)
  f.choose('image')
  f.expect([])
  assert.ok(f.get('favorites-copy-markdown').disabled && f.get('favorites-export-text').disabled)
  assert.ok(f.list.innerHTML.includes(T.file_collections_empty(T.file_collections.image)))
  f.escape()
  f.expect([b])
  f.escape()
  f.expect([a, b])
  assert.equal(f.select.value, 'all')
  f.escape()
  f.expect(paths)
  assert.ok(!f.clear.hidden && !f.get('favorites-cleanup').hidden)
  f.escape()
  assert.equal(fixture.modal, null)

  const r = await open(false, true)
  assert.equal(scope, false)
  r.choose('earlier')
  r.expect([b, c]) // Both opened today. Neither was modified today.
  click(r.modal.querySelectorAll('[data-order]')[1])
  r.expect([c, b])
  r.reset('modified')
  r.choose('over_100mb')
  r.expect([c])
  r.search('other')
  r.expect([c])
  r.count('today', 0)
  r.search('')
  r.reset('size')
  r.choose('code')
  r.expect([d])
  assert.deepEqual(storage, before)
  storage.set(recent, JSON.stringify(history.slice(0, 3)))
  await ui.fileListDialog.recentChanged()
  r.expect([], 3)
  r.count('code', 0)
  assert.ok(r.list.innerHTML.includes(T.file_collections_empty(T.file_collections.code)))
  r.close()
}

// Delayed replies, changes to the same paths, failures and closing mid-read.
let resolveOld
api.fileListMetadata = () => new Promise(resolve => { resolveOld = resolve })
const f = await open(true)
f.choose('today')
f.count('today', '…')
assert.equal(f.get('file-list-count').textContent, T.file_list_count('…', '4'))
assert.equal(f.list.getAttribute('aria-busy'), 'true')
assert.equal(f.get('favorites-export-status').textContent, '')
assert.ok(f.list.innerHTML.includes(T.file_collections_loading))
api.fileListMetadata = async () => rows
storage.set(pins, JSON.stringify([b, a]))
await ui.refreshFavorites()
await wait(0)
f.expect([a], 2)
assert.equal(f.list.getAttribute('aria-busy'), 'false')
assert.ok(!f.get('favorites-export-text').disabled)
resolveOld([{ path: b, mtime: midnight, size: largeBytes }])
await wait(0)
f.expect([a], 2)
let refreshes = 0
api.fileListMetadata = async () => { refreshes++; return [{ path: b, mtime: midnight, size: 0 }] }
ui.fileListDialog.indexChanged()
ui.fileListDialog.indexChanged()
await wait(330)
assert.equal(refreshes, 1)
f.expect([b], 2)
f.count('ten_to_100mb', 0)
api.fileListMetadata = async () => { throw new Error('unavailable') }
await ui.fileListDialog.refreshMetadata()
f.expect([], 2)
f.count('today', 0)
assert.equal(f.get('file-collection-status').textContent, T.file_collections_unknown('2'))
f.reset('modified')
f.choose('image')
f.expect([b], 2)
api.fileListMetadata = () => new Promise(resolve => { resolveOld = resolve })
const closing = ui.fileListDialog.refreshMetadata()
f.close()
resolveOld(rows)
await closing
f.count('today', 0)

// Losing the last record empties history but preserves the active filter.
api.fileListMetadata = async () => rows
storage.set(recent, JSON.stringify([history[0]]))
const last = await open(false)
last.choose('today')
last.expect([a], 1)
const remove = last.list.querySelector('[data-i="0"] [data-a="remove"]')
remove.dataset.a = 'remove'
remove.closest = selector => selector === '[data-a]' ? remove : { dataset: { i: '0' } }
await last.list.onclick({ target: remove })
last.expect([], 0)
last.count('today', 0)
assert.ok(last.list.innerHTML.includes(T.recent_files_empty))
assert.ok(!last.list.innerHTML.includes(T.file_collections_empty(T.file_collections.today)))
assert.equal(last.controls.modified.value, 'today')
last.close()

// Keep the dialog open over Sunday midnight. In Denver this Sunday is
// only 23 hours long, and Monday must also reset the current week.
const sunday = new Date(2026, 2, 8).getTime(), nextDay = new Date(2026, 2, 9).getTime()
mock.timers.enable({ apis: ['Date', 'setTimeout'], now: sunday })
try {
  storage.set(recent, JSON.stringify([history[0]]))
  api.fileListMetadata = async () => [{ path: a, mtime: sunday / 1000, size: 1 }]
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await new Promise(resolve => setImmediate(resolve))
  mock.timers.tick(0)
  const select = fixture.modal.querySelector('#file-list-modified')
  const list = fixture.modal.querySelector('.recent-files-list')
  select.value = 'today'
  select.onchange()
  mock.timers.tick(nextDay - sunday - 1)
  assert.ok(list.innerHTML.includes(a))
  assert.ok(select.innerHTML.includes(T.file_collections.week + ' · 1'))
  mock.timers.tick(1)
  assert.ok(list.innerHTML.includes(T.file_collections_empty(T.file_collections.today)))
  assert.ok(select.innerHTML.includes(T.file_collections.week + ' · 0'))
  assert.ok(select.innerHTML.includes(T.file_collections.month + ' · 1'))
} finally {
  ui.fileListDialog?.close()
  mock.timers.reset()
}

const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => calls.push([cmd, args]) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?file-collections')
await native.fileListMetadata(true)
await native.fileListMetadata(false)
assert.deepEqual(calls, [['file_list_metadata', { favorites: true }], ['file_list_metadata', { favorites: false }]])
console.log('File collections OK — types, local dates, size, filtered counts, sidebar, dialogs, races, preview, IPC and 3 locales')
