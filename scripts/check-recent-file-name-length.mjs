// Offline dialog regression. No real files, preferences or system clipboard.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { megabyte } from '../app/ui/file-collections.js'
import { recentNameLengthBand } from '../app/ui/recent-files.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
for (const [band, names] of Object.entries({
  short: ['a', '.profile', '📷123.jpg', 'café.txt', '文'.repeat(8)],
  medium: ['📷1234.jpg', 'cafe\u0301.txt', ' 12345678', '文'.repeat(9), '😀'.repeat(20)],
  long: ['😀'.repeat(21), 'archive.tar.gz'.repeat(2)],
})) {
  for (const name of names) assert.equal(recentNameLengthBand('/virtual/long/folder/' + name), band, name)
}

const now = new Date(2027, 0, 31, 12).getTime()
const work = '/virtual/Qwork', archive = '/virtual/Archive'
// The first five rows meet every combined condition. Subsequent rows miss
// one condition each. Backup copies establish duplicates outside the search.
const samples = [
  ['Q📷12.pdf'], ['Qz123.pdf'], ['Qm123456789abcde.pdf', { opens: 4, size: 4 }],
  ['Qa123.pdf', { opens: 3, size: 6, days: 1 }], ['Q123456789abcdefg.pdf'],
  ['Qsolo.pdf', { unique: true }], ['Qother.md'], ['Qimage.jpg'],
  ['Qtiny.pdf', { size: 0.5 }], ['Qstale.pdf', { modified: 40 }], ['Qolder.pdf', { days: 40 }],
  ['Qonce.pdf', { opens: 1 }], ['Qmissing.pdf', { state: 'missing' }],
  ['Qarchive.pdf', { dir: archive }], ['None1.pdf'],
]
for (const [name, options] of [...samples]) {
  if (!options?.unique) samples.push([name.toLowerCase(), { dir: '/virtual/Backup', state: 'unknown' }])
}
const rows = samples.map(([name, { dir = work, opens = 2, days = 0 } = {}], i) =>
  Object.freeze({ path: dir + '/' + name, openCount: opens, lastOpened: now - days * 86400000 - i * 1000 }))
const metadata = samples.map(([, { size = 2, modified = 0 } = {}], i) =>
  ({ path: rows[i].path, size: size * megabyte, mtime: now / 1000 - modified * 86400 }))
const states = new Map(samples.map(([, { state = 'present' } = {}], i) => [rows[i].path, state]))
const clipboard = [], writes = []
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
  let current = rows, reads = 0, checks = 0, batches = 0
  api.recentFiles = async () => { reads++; return current }
  api.fileListMetadata = async () => { batches++; return metadata }
  api.checkRecentPaths = async files => { checks++; return files.map(({ path }) => states.get(path) ?? 'present') }
  const open = () => click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  open()
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const length = get('recent-files-name-length'), frequency = get('recent-files-name-frequency')
  const scope = get('recent-files-scope'), input = get('file-list-filter'), reset = get('recent-files-reset')
  const kind = get('file-list-collection'), modified = get('file-list-modified'), size = get('file-list-size')
  const folder = get('recent-files-folder'), status = get('recent-files-availability')
  const time = get('recent-files-time'), opens = get('recent-files-open-count'), ext = get('recent-files-extension')
  const [recent, frequent, name, bySize] = modal.querySelectorAll('[data-order]')
  const list = modal.querySelector('.recent-files-list')
  const visible = () => fixture.visibleFilePaths(list)
  const search = value => { input.value = value; input.oninput() }
  const escape = () => modal.handlers.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  const copies = ['json', 'tsv', 'markdown'].map(format => get('recent-files-copy-' + format))
  function checkBands(all, short, medium, long) {
    const original = length.value
    const expected = { all, short, medium, long }
    for (const [band, total] of Object.entries(expected)) {
      assert.deepEqual(counts(length), expected)
      choose(length, band)
      assert.equal(visible().length, total, band)
      assert.equal(get('file-list-count').textContent, T.file_list_count(String(total), String(current.length)))
    }
    choose(length, original)
  }
  async function checkCopies(paths, markdown) {
    assert.deepEqual(visible(), paths)
    const before = clipboard.length
    for (const button of copies) {
      assert.equal(button.disabled, !paths.length)
      await click(button)
    }
    assert.equal(clipboard.length, before + (paths.length ? 3 : 0))
    if (!paths.length) return
    assert.deepEqual(JSON.parse(clipboard.at(-3)).map(file => file.path), paths)
    assert.deepEqual(clipboard.at(-2).split('\n').slice(1, -1).map(line => {
      const fields = line.split('\t')
      assert.equal(fields.length, 4)
      return JSON.parse('"' + fields[1] + '"')
    }), paths)
    assert.deepEqual(clipboard.at(-1).split('\n'), markdown ?? paths.map(path =>
      ('- ' + path.split('/').at(-1) + ' — ' + path).replaceAll('.', '\\.')))
  }

  assert.ok(modal.html.includes('id="recent-files-name-length" class="tagin" aria-label="' + label + '"'))
  assert.ok(modal.html.includes('aria-describedby="recent-files-length-note recent-files-extension-note"'))
  assert.ok(T.recent_files_name_length_hint.includes('Unicode') && modal.html.includes(T.recent_files_name_length_hint))
  assert.ok(T.recent_files_extension_hint.includes(choices[0]))
  assert.equal(counts(length).all, '…')
  await new Promise(resolve => setImmediate(resolve))
  const tabs = modal.querySelectorAll('input:not(:disabled), select:not(:disabled)')
  assert.equal(tabs[tabs.indexOf(frequency) + 1], length)
  assert.deepEqual(Array.from(length.innerHTML.matchAll(/<option [^>]+>([^<]+) · /g), m => m[1]), choices)
  assert.equal(length.value, 'all')
  checkBands(29, 2, 25, 2)
  choose(length, 'medium')
  assert.ok(!reset.hidden && get('file-rule-save').disabled && !get('recent-files-extension-note').hidden)
  assert.ok(get('recent-files-clear').hidden && get('recent-files-cleanup').hidden)
  search('q')
  choose(scope, 'name')
  choose(kind, 'document')
  choose(ext, '.pdf')
  choose(size, 'one_to_10mb')
  choose(modified, 'today')
  choose(time, 'last_7_days')
  choose(opens, 'two_to_four')
  choose(folder, work)
  choose(status, 'present')
  choose(frequency, 'repeated')
  checkBands(5, 1, 3, 1)
  for (const [field, alternative] of [[frequency, 'unique'], [ext, '.md'], [size, 'under_1mb'],
    [modified, 'earlier'], [time, 'older'], [opens, 'once'], [folder, archive], [status, 'missing']]) {
    const selected = field.value
    assert.equal(counts(field).all, 4, alternative)
    assert.equal(counts(field)[alternative], 1, alternative)
    choose(field, alternative)
    checkBands(1, 0, 1, 0)
    choose(field, selected)
  }
  choose(ext, 'all')
  assert.equal(counts(kind).image, 1)
  choose(kind, 'image')
  checkBands(1, 0, 1, 0)
  choose(kind, 'document')
  choose(ext, '.pdf')
  assert.deepEqual([reads, checks, batches], [1, 1, 1])
  click(frequent)
  await checkCopies([rows[2].path, rows[3].path, rows[1].path])
  click(name)
  assert.deepEqual(visible(), [rows[3].path, rows[2].path, rows[1].path])
  // Include Qsolo so name and size produce different orders. Qz and Qsolo
  // tie on size, so recency decides their order within today's group.
  choose(frequency, 'all')
  assert.deepEqual(visible(), [rows[3].path, rows[2].path, rows[5].path, rows[1].path])
  click(bySize)
  assert.deepEqual(visible(), [rows[3].path, rows[2].path, rows[1].path, rows[5].path])
  click(get('recent-files-group-date'))
  for (const [order, indices] of [[name, [2, 5, 1, 3]], [bySize, [2, 1, 5, 3]]]) {
    click(order)
    checkBands(6, 1, 4, 1)
    assert.equal(get('recent-files-group-date').getAttribute('aria-pressed'), 'true')
    assert.equal(list.innerHTML.match(/class="recent-file-group"/g).length, 2)
    await checkCopies(indices.map(i => rows[i].path))
  }
  click(recent)
  choose(frequency, 'repeated')
  choose(status, 'missing')
  choose(length, 'short')
  assert.ok(list.innerHTML.includes(T.recent_files_name_length_empty(choices[1])))
  await checkCopies([])
  choose(length, 'all')
  assert.deepEqual(visible(), [rows[12].path])
  assert.equal(input.value, 'q')
  choose(length, 'long')
  click(reset)
  assert.ok(reset.hidden && !get('file-rule-save').disabled && !input.value)
  assert.equal(length.value, 'all')
  assert.equal(visible().length, rows.length)

  // Only medium names can match the image filter, even before sizes arrive.
  choose(kind, 'image')
  choose(length, 'short')
  click(bySize)
  const batch = Promise.withResolvers()
  const readMetadata = api.fileListMetadata
  api.fileListMetadata = () => batch.promise
  const loading = ui.fileListDialog.refreshMetadata(true)
  assert.deepEqual(counts(length), { all: '…', short: 0, medium: '…', long: 0 })
  choose(size, 'one_to_10mb')
  assert.equal(list.getAttribute('aria-busy'), 'false')
  assert.equal(get('file-list-count').textContent, T.file_list_count('0', '29'))
  assert.ok(list.innerHTML.includes(T.recent_files_name_length_empty(choices[1])))
  choose(length, 'medium')
  assert.equal(list.getAttribute('aria-busy'), 'true')
  await checkCopies([])
  choose(frequency, 'unique')
  assert.deepEqual(counts(length), { all: 0, short: 0, medium: 0, long: 0 })
  assert.equal(list.getAttribute('aria-busy'), 'false')
  choose(frequency, 'all')
  batch.resolve(metadata)
  await loading
  api.fileListMetadata = readMetadata
  checkBands(2, 0, 2, 0)
  choose(status, 'present')
  const checkPaths = api.checkRecentPaths
  api.checkRecentPaths = async () => { throw new Error('synthetic check failure') }
  await ui.fileListDialog.recentChanged()
  assert.ok(Object.values(counts(length)).every(total => total === '—'))
  assert.ok(list.innerHTML.includes(T.recent_files_availability_pending))
  await checkCopies([])
  api.checkRecentPaths = checkPaths
  choose(status, 'all')
  assert.equal(visible().length, 2)
  click(reset)
  click(recent)

  // Equivalent names can have different original lengths. Keep both spellings.
  const special = '=A&B<"Q"> — [x]\\\tY\r\nZ.PDF'
  current = ['/virtual/A/café.txt', '/virtual/B/cafe\u0301.txt', '/virtual/A/' + special]
    .map((path, i) => ({ path, lastOpened: now - i, openCount: 1 }))
  await ui.fileListDialog.recentChanged()
  choose(frequency, 'repeated')
  checkBands(2, 1, 1, 0)
  choose(length, 'short')
  await checkCopies([current[0].path])
  choose(length, 'medium')
  await checkCopies([current[1].path])
  choose(length, 'long')
  assert.deepEqual(counts(frequency), { all: 1, repeated: 0, unique: 1 })
  choose(frequency, 'all')
  const escaped = '=A&amp;B&lt;&quot;Q&quot;&gt; — [x]\\\tY&#13;\nZ.PDF'
  assert.ok(list.innerHTML.includes('<b>' + escaped + '</b>'))
  assert.ok(list.innerHTML.includes('title="/virtual/A/' + escaped + '"'))
  assert.ok(!list.innerHTML.includes('\r'))
  const md = '\\=A&amp;B\\<\\"Q\\"\\> — \\[x\\]\\\\&#9;Y<br>Z\\.PDF'
  await checkCopies([current[2].path], ['- ' + md + ' — /virtual/A/' + md])
  assert.equal(JSON.parse('"' + clipboard.at(-2).split('\n')[1].split('\t')[0] + '"'), "'" + special)
  search('absent')
  escape()
  assert.equal(length.value, 'long')
  assert.deepEqual(visible(), [current[2].path])
  escape()
  assert.equal(length.value, 'all')
  choose(length, 'long')
  current = current.slice(0, 2)
  await ui.fileListDialog.recentChanged()
  assert.equal(length.value, 'long')
  assert.ok(list.innerHTML.includes(T.recent_files_name_length_empty(choices[3])))
  await checkCopies([])
  current = []
  await ui.fileListDialog.recentChanged()
  assert.equal(length.value, 'all')
  assert.ok(list.innerHTML.includes(T.recent_files_empty))
  checkBands(0, 0, 0, 0)
  await checkCopies([])
  current = rows
  await ui.fileListDialog.recentChanged()
  choose(length, 'short')
  ui.fileListDialog.close()
  open()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fixture.modal.querySelector('#recent-files-name-length').value, 'all')
  ui.fileListDialog.close()
  api.checkFavoritePaths = async () => []
  click(ui.searchHistoryView().querySelector('.favorites-trigger'))
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(!fixture.modal.html.includes('recent-files-name-length'))
  assert.ok(!fixture.modal.html.includes('recent-files-length-note'))
  assert.deepEqual(writes, [])
}

for (const args of [
  ['en', 'Filename length', ['All name lengths', 'Short (1–8)', 'Medium (9–20)', 'Long (21+)']],
  ['zh', '文件名长度', ['全部长度', '短名（1–8）', '中名（9–20）', '长名（21+）']],
  ['zh-TW', '檔名長度', ['全部長度', '短名（1–8）', '中名（9–20）', '長名（21+）']],
]) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  try { await exercise(...args) }
  finally { ui.fileListDialog?.close(); mock.timers.reset() }
}
console.log('Recent filename length OK — 3 locales, Unicode, cross-counts, grouped copies, escaping, reset and refresh')
