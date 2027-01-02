// Offline full-list regression. History, metadata, path checks and clipboard are synthetic.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { megabyte } from '../app/ui/file-collections.js'
import { repeatedRecentPaths } from '../app/ui/recent-files.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const names = [
  '/a/Café.PDF', '/b/CAFE\u0301.pdf', '/c/café.pdf', '/c/café.txt', '/d/ café.pdf',
  '/a/.Profile', '/b/.profile', '/a/README', '/b/readme', '/x/a', '/x/a', '/README/item',
]
assert.deepEqual(repeatedRecentPaths(names.map(path => ({ path }))),
  new Set([0, 1, 2, 5, 6, 7, 8].map(i => names[i])))

const repeatedSpellings = ['/a/ΟΣ.pdf', '/b/ος.PDF', '/c/οσ.pdf', '/a/Straße.txt', '/b/STRASSE.TXT', '/c/STRAẞE.txt']
const caseSamples = [...repeatedSpellings, '/a/I.pdf', '/b/ı.pdf', '/a/İ.txt', '/b/i.txt', '/a/Cafe.pdf', '/b/Café.pdf']
assert.deepEqual(repeatedRecentPaths(caseSamples.map(path => ({ path }))), new Set(repeatedSpellings))

const now = new Date(2027, 0, 31, 12).getTime()
const work = '/virtual/Work', other = '/virtual/Other'
// Rows 7–19 each have a second path outside Work. Each row differs from
// the combined filter by one facet so its counter can be checked in isolation.
const samples = [
  ['ZReport.PDF'], ['MReport.pdf', 'present', 4, 0, 4], ['AReport.pdf', 'present', 3, 1, 6],
  ['SoloReport.pdf'],
  ['zreport.pdf', 'present', 2, 0, 2, 0, other], ['MReport.PDF', 'missing', 2, 0, 2, 0, other],
  ['areport.pdf', 'offline', 2, 0, 2, 0, other],
  ['HiddenReport.pdf', 'missing'], ['OnceReport.pdf', 'present', 1],
  ['TinyReport.pdf', 'present', 2, 0, 0.5], ['OldReport.pdf', 'present', 2, 40],
  ['StaleReport.pdf', 'present', 2, 0, 2, 40], ['ZReport.md'], ['PictureReport.JPG'],
  ['CaféReport.mp3'], ['ClipReport.MOV'], ['ScriptReport.TS'], ['OddReport.xyz'],
  ['PackReport.tar.gz'], ['ArtReport.psd'], ['other.pdf'],
]
for (const [name] of samples.slice(7, 20)) {
  samples.push([name.normalize('NFD'), 'unknown', 2, 0, 2, 0, '/virtual/Backup'])
}
const ago = (days, i) => new Date(2027, 0, 31 - days, 11, 59 - i).getTime()
const rows = samples.map(([name, , openCount = 2, days = 0, , , dir = work], i) =>
  Object.freeze({ path: dir + '/' + name, openCount, lastOpened: ago(days, i) }))
const metadata = samples.map(([, , , , size = 2, days = 0], i) =>
  ({ path: rows[i].path, size: size * megabyte, mtime: ago(days, i) / 1000 }))
const states = new Map(samples.map(([, state = 'present'], i) => [rows[i].path, state]))
const history = Object.freeze([...rows].reverse())
const writes = [], clipboard = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = { getItem: () => null, setItem: key => writes.push(key) }
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async text => clipboard.push(text) } } })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const click = button => button.onclick({ stopPropagation() {} })
const choose = (field, value) => { field.value = value; field.onchange() }
const counts = field => Object.fromEntries(Array.from(
  field.innerHTML.matchAll(/<option value="([^"]*)"[^>]*>.*? · (\d+|…|—)<\/option>/g),
  ([, value, total]) => [value, Number.isNaN(Number(total)) ? total : Number(total)],
))

async function exercise(locale, label, choices) {
  setLanguage(locale)
  let current = history
  const calls = { read: 0, metadata: 0, check: 0 }
  api.recentFiles = async () => { calls.read++; return current }
  api.fileListMetadata = async () => { calls.metadata++; return metadata }
  api.checkRecentPaths = async snapshot => {
    calls.check++
    return snapshot.map(({ path }) => states.get(path))
  }
  const open = () => click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  open()
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list'), input = get('file-list-filter')
  const frequency = get('recent-files-name-frequency'), reset = get('recent-files-reset')
  const scope = get('recent-files-scope'), ext = get('recent-files-extension'), folder = get('recent-files-folder')
  const kind = get('file-list-collection'), size = get('file-list-size'), modified = get('file-list-modified')
  const time = get('recent-files-time'), opens = get('recent-files-open-count'), status = get('recent-files-availability')
  const [recent, frequent, name, bySize] = modal.querySelectorAll('[data-order]')
  const copies = ['json', 'tsv', 'markdown'].map(format => get('recent-files-copy-' + format))
  const search = value => { input.value = value; input.oninput() }
  const visible = () => fixture.visibleFilePaths(list)
  const expectRows = (...indices) => assert.deepEqual(visible(), indices.map(i => rows[i].path))
  function checkOptions(field, expected) {
    const initial = field.value
    for (const [value, count] of Object.entries(expected)) {
      assert.deepEqual(counts(field), expected)
      choose(field, value)
      assert.equal(visible().length, count, value)
      assert.equal(get('file-list-count').textContent, T.file_list_count(String(count), String(current.length)))
    }
    choose(field, initial)
  }
  async function checkCopy(markdownLines) {
    const expected = visible()
    assert.ok(expected.length)
    for (const button of copies) await click(button)
    assert.deepEqual(JSON.parse(clipboard.at(-3)).map(file => file.path), expected)
    const tsv = clipboard.at(-2).split('\n')
    assert.equal(tsv.shift(), 'name\tpath\topenCount\tlastOpenedUtc')
    assert.equal(tsv.pop(), '')
    assert.deepEqual(tsv.map(line => {
      const fields = line.split('\t')
      assert.equal(fields.length, 4)
      return JSON.parse('"' + fields[1] + '"')
    }), expected)
    const plain = value => value.replaceAll('.', '\\.')
    assert.deepEqual(clipboard.at(-1).split('\n'), markdownLines ?? expected.map(path =>
      '- ' + plain(path.split('/').at(-1)) + ' — ' + plain(path)))
  }
  async function noCopy() {
    const before = clipboard.length
    for (const button of copies) {
      assert.ok(button.disabled)
      await click(button)
    }
    assert.equal(clipboard.length, before)
  }
  assert.ok(modal.html.includes('id="recent-files-name-frequency" class="tagin" aria-label="' + label + '"'))
  assert.ok(modal.html.includes(T.recent_files_name_frequency_hint))
  assert.ok(T.recent_files_extension_hint.includes(choices[0]))
  assert.equal(counts(frequency).all, '…')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(Array.from(frequency.innerHTML.matchAll(/<option [^>]+>([^<]+) · /g), m => m[1]), choices)
  const tabs = modal.querySelectorAll('input:not(:disabled), select:not(:disabled)')
  assert.equal(tabs[tabs.indexOf(status) + 1], frequency)
  assert.equal(frequency.value, 'all')
  checkOptions(frequency, { all: 34, repeated: 32, unique: 2 })
  choose(frequency, 'repeated')
  assert.ok(!reset.hidden && get('file-rule-save').disabled && !get('recent-files-extension-note').hidden)
  assert.ok(get('recent-files-clear').hidden && get('recent-files-cleanup').hidden)
  choose(scope, 'folder')
  search('/WORK')
  checkOptions(frequency, { all: 18, repeated: 16, unique: 2 })
  choose(scope, 'name')
  search('REPORT')
  choose(folder, work)
  choose(ext, '.pdf')
  choose(kind, 'document')
  choose(modified, 'today')
  choose(size, 'one_to_10mb')
  choose(time, 'last_7_days')
  choose(opens, 'two_to_four')
  choose(status, 'present')
  checkOptions(frequency, { all: 4, repeated: 3, unique: 1 })
  expectRows(0, 1, 2)
  for (const [field, alternative] of [[ext, '.md'], [size, 'under_1mb'], [modified, 'earlier'],
    [time, 'older'], [opens, 'once'], [folder, other], [status, 'missing']]) {
    assert.equal(counts(field).all, 4)
    assert.equal(counts(field)[alternative], 1)
    const original = field.value
    choose(field, alternative)
    assert.equal(visible().length, 1)
    choose(field, original)
  }
  click(frequent)
  expectRows(1, 2, 0)
  await checkCopy()
  click(name)
  expectRows(2, 1, 0)
  click(get('recent-files-group-date'))
  expectRows(1, 0, 2)
  click(bySize)
  expectRows(1, 0, 2)
  assert.equal((list.innerHTML.match(/class="recent-file-group"/g) ?? []).length, 2)
  await checkCopy()
  click(recent)
  choose(ext, 'all')
  checkOptions(kind, { all: 11, document: 4, image: 1, audio: 1, video: 1, code: 1, archive: 1, design: 1, other: 1 })
  for (const [i, type] of ['image', 'audio', 'video', 'code', 'other', 'archive', 'design'].entries()) {
    choose(kind, type)
    expectRows(13 + i)
  }
  choose(frequency, 'unique')
  assert.deepEqual(counts(frequency), { all: 1, repeated: 1, unique: 0 })
  const empty = T.recent_files_name_frequency_empty(choices[2])
  assert.ok(empty.includes(choices[0]) && list.innerHTML.includes(empty))
  await noCopy()
  choose(frequency, 'all')
  expectRows(19)
  assert.equal(input.value, 'REPORT')
  choose(frequency, 'unique')
  click(reset)
  assert.ok([frequency, scope, kind, size, modified, folder, ext, time, opens, status].every(f => f.value === 'all'))
  assert.ok(reset.hidden && !get('file-rule-save').disabled && !input.value)
  assert.deepEqual(calls, { read: 1, metadata: 1, check: 1 })

  // A missing answer is different from a confirmed zero. Never widen a copy
  // to include files outside an active size or availability filter.
  choose(frequency, 'repeated')
  click(bySize)
  const batch = Promise.withResolvers()
  const readMetadata = api.fileListMetadata
  api.fileListMetadata = () => batch.promise
  const loading = ui.fileListDialog.refreshMetadata(true)
  assert.deepEqual(counts(frequency), { all: '…', repeated: '…', unique: '…' })
  await noCopy()
  choose(kind, 'image')
  assert.deepEqual(counts(frequency), { all: '…', repeated: '…', unique: 0 })
  choose(kind, 'all')
  click(recent)
  assert.deepEqual(counts(frequency), { all: 34, repeated: 32, unique: 2 })
  assert.equal(visible().length, 32)
  choose(size, 'one_to_10mb')
  assert.ok(Object.values(counts(frequency)).every(n => n === '…'))
  await noCopy()
  // Both images have the same name. No size or date can make either unique.
  choose(kind, 'image')
  choose(frequency, 'unique')
  assert.deepEqual(counts(frequency), { all: '…', repeated: '…', unique: 0 })
  assert.equal(get('file-list-count').textContent, T.file_list_count('0', '34'))
  assert.ok(list.innerHTML.includes(T.recent_files_name_frequency_empty(choices[2])))
  await noCopy()
  choose(frequency, 'repeated')
  assert.equal(list.getAttribute('aria-busy'), 'true')
  choose(opens, 'five_plus')
  assert.deepEqual(counts(frequency), { all: 0, repeated: 0, unique: 0 })
  assert.equal(list.getAttribute('aria-busy'), 'false')
  choose(opens, 'all')
  choose(kind, 'all')
  batch.resolve(metadata)
  await loading
  api.fileListMetadata = readMetadata
  assert.deepEqual(counts(frequency), { all: 33, repeated: 31, unique: 2 })
  choose(status, 'present')
  const checkPaths = api.checkRecentPaths
  api.checkRecentPaths = async () => { throw new Error('synthetic check failure') }
  await ui.fileListDialog.recentChanged()
  assert.ok(Object.values(counts(frequency)).every(n => n === '—'))
  assert.ok(list.innerHTML.includes(T.recent_files_availability_pending))
  await noCopy()
  choose(status, 'all')
  assert.equal(visible().length, 31)
  api.checkRecentPaths = checkPaths
  click(reset)

  // Keep original Unicode spellings in the clipboard, even for equivalent names.
  choose(frequency, 'repeated')
  search('café')
  expectRows(14, 28)
  await checkCopy()
  const escape = () => modal.handlers.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  escape()
  assert.equal(frequency.value, 'repeated')
  assert.equal(visible().length, 32)
  escape()
  assert.equal(frequency.value, 'all')

  // Folding is for the comparison only. Preserve the spelling in each row and export.
  api.checkRecentPaths = async snapshot => snapshot.map(() => 'present')
  current = caseSamples.map((path, i) => ({ path, openCount: 1, lastOpened: ago(0, i) }))
  await ui.fileListDialog.recentChanged()
  checkOptions(frequency, { all: 12, repeated: 6, unique: 6 })
  choose(frequency, 'repeated')
  assert.deepEqual(visible(), repeatedSpellings)
  await checkCopy()
  choose(frequency, 'all')

  // CRLF and LF are distinct names. A raw CR in HTML would silently collapse
  // them. Also check the list separator, entities, TSV escapes and formula guard.
  const special = '=A&B<"Q"> — [x]\\\tY\r\nZ.PDF'
  const folders = ['/virtual/First/', '/virtual/Second/']
  current = [...folders.map(dir => dir + special), folders[0] + special.replace('\r\n', '\n')]
    .map((path, i) => ({ path, openCount: i + 1, lastOpened: ago(0, i) }))
  await ui.fileListDialog.recentChanged()
  checkOptions(frequency, { all: 3, repeated: 2, unique: 1 })
  choose(frequency, 'repeated')
  click(frequent)
  assert.deepEqual(visible(), [current[1].path, current[0].path])
  const htmlName = '=A&amp;B&lt;&quot;Q&quot;&gt; — [x]\\\tY&#13;\nZ.PDF'
  assert.ok(list.innerHTML.includes('<b>' + htmlName + '</b>'))
  assert.ok(list.innerHTML.includes('title="' + folders[0] + htmlName + '"'))
  assert.ok(!list.innerHTML.includes('\r'))
  const md = '\\=A&amp;B\\<\\"Q\\"\\> — \\[x\\]\\\\&#9;Y<br>Z\\.PDF'
  await checkCopy([folders[1], folders[0]].map(dir => '- ' + md + ' — ' + dir + md))
  assert.equal(JSON.parse('"' + clipboard.at(-2).split('\n')[1].split('\t')[0] + '"'), "'" + special)
  choose(frequency, 'unique')
  assert.deepEqual(visible(), [current[2].path])
  api.checkRecentPaths = checkPaths
  click(recent)
  choose(frequency, 'repeated')
  current = [rows[0]]
  await ui.fileListDialog.recentChanged()
  assert.deepEqual(counts(frequency), { all: 1, repeated: 0, unique: 1 })
  assert.ok(list.innerHTML.includes(T.recent_files_name_frequency_empty(choices[1])))
  await noCopy()
  choose(frequency, 'unique')
  expectRows(0)
  // A confirmed last removal retires both temporary filters even if the next read fails.
  choose(status, 'present')
  const readHistory = api.recentFiles, removeFile = api.deleteRecentFile
  api.deleteRecentFile = async path => { assert.equal(path, rows[0].path); current = [] }
  api.recentFiles = async () => { throw new Error('synthetic reread failure') }
  const remove = { dataset: { a: 'remove' }, closest: () => ({ dataset: { i: '0' } }) }
  await list.onclick({ target: { closest: () => remove } })
  api.recentFiles = readHistory
  api.deleteRecentFile = removeFile
  assert.equal(modal.querySelector('[role="status"]').textContent, T.recent_files_removed + ' ' + T.recent_files_refresh_failed)
  assert.equal(frequency.value, 'all')
  assert.equal(status.value, 'all')
  assert.deepEqual(counts(frequency), { all: 0, repeated: 0, unique: 0 })
  assert.ok(list.innerHTML.includes(T.recent_files_empty))
  await noCopy()
  current = [rows[0], rows[4]]
  await ui.fileListDialog.recentChanged()
  expectRows(0, 4)
  assert.equal(modal.querySelector('[role="status"]').textContent, T.recent_files_removed)
  choose(frequency, 'repeated')
  current = []
  await ui.fileListDialog.recentChanged()
  assert.equal(frequency.value, 'all')
  assert.deepEqual(counts(frequency), { all: 0, repeated: 0, unique: 0 })
  assert.ok(list.innerHTML.includes(T.recent_files_empty))
  await noCopy()
  current = history
  await ui.fileListDialog.recentChanged()
  choose(frequency, 'unique')
  ui.fileListDialog.close()
  open()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fixture.modal.querySelector('#recent-files-name-frequency').value, 'all')
  ui.fileListDialog.close()
  api.checkFavoritePaths = async () => []
  click(ui.searchHistoryView().querySelector('.favorites-trigger'))
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(!fixture.modal.html.includes('recent-files-name-frequency'))
  assert.ok(!fixture.modal.html.includes('recent-files-name-note'))
  assert.deepEqual(writes, [])
}

for (const args of [
  ['en', 'Filename frequency', ['All filenames', 'Repeated names', 'Unique names']],
  ['zh', '文件名重复情况', ['全部文件名', '同名文件', '文件名唯一']],
  ['zh-TW', '檔名重複情形', ['全部檔名', '同名檔案', '檔名唯一']],
]) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  try { await exercise(...args) }
  finally { ui.fileListDialog?.close(); mock.timers.reset() }
}
console.log('Recent filename frequency OK — 3 locales, types, cross-counts, grouped copies, reset and refresh')
