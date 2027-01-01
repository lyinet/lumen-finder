// Offline preview with synthetic paths, in-memory history and a clipboard spy.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { collectFiles, emptyFacets, largeBytes, megabyte, sizeFacets } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const boundarySizes = [megabyte - 1, megabyte, 10 * megabyte, 10 * megabyte + 1, largeBytes, largeBytes + 1]
const boundaryRows = boundarySizes.map((size, i) => ({ path: '/boundary/' + i, size }))
const expectedSizeRows = {
  under_1mb: [0], one_to_10mb: [1, 2], ten_to_100mb: [3, 4], over_100mb: [5],
}
for (const key of sizeFacets) {
  const result = collectFiles(boundaryRows, new Map(boundaryRows.map(row => [row.path, row])),
    { ...emptyFacets, size: key })
  assert.deepEqual(result.matches, expectedSizeRows[key].map(i => boundaryRows[i]), key)
  assert.equal(result.counts[key], expectedSizeRows[key].length, key + ' count')
}
const unfilteredBoundary = collectFiles(boundaryRows, new Map(boundaryRows.map(row => [row.path, row])), emptyFacets)
for (const key of sizeFacets) assert.equal(unfilteredBoundary.counts[key], expectedSizeRows[key].length, key + ' total')
assert.equal(unfilteredBoundary.counts.kind, 6)
assert.equal(unfilteredBoundary.counts.modified, 6)
assert.equal(unfilteredBoundary.counts.size, 6)
assert.equal(unfilteredBoundary.counts.other, 6)
assert.equal(unfilteredBoundary.counts.large, 2)
const storage = new Map(), writes = [], copies = []
const key = 'lumen.preview.recent_files'
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => storage.get(k) ?? null,
  setItem: (k, value) => { writes.push(k); storage.set(k, String(value)) },
}
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: {
  writeText: async text => copies.push(text),
} } })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const paths = [
  '/demo/A/Brief.PDF', '/demo/A/Brief.md', '/demo/B/Brief.pdf', '/demo/A/small.png',
  '/demo.dir/README', '/demo/.profile', '/demo/empty.', '/demo/.notes.MD', '/demo/archive.tar.GZ',
  '/demo/name.all', '/demo/a.É', '/demo/b.e\u0301', '/demo/c.<b>&"', '/demo/d.a\rb',
]
const rows = paths.map((path, i) => ({ path, lastOpened: Date.now() - i * 1000, openCount: i + 1 }))
const metadata = paths.map((path, i) => ({ path, size: i === 0 ? 1 : largeBytes + 1, mtime: 1 }))
const click = button => button.onclick({ stopPropagation() {} })
const labels = {
  en: ['File extension', 'All extensions', 'No extension', 'Clear filters'],
  zh: ['文件扩展名', '全部扩展名', '无扩展名', '清除筛选'],
  'zh-TW': ['檔案副檔名', '全部副檔名', '無副檔名', '清除篩選'],
}

async function exercise(locale, [label, any, none, clear]) {
  setLanguage(locale)
  storage.set(key, JSON.stringify(rows))
  const before = new Map(storage)
  api.fileListMetadata = async () => metadata
  api.checkRecentPaths = async files => files.map(row => row.path === paths[0] ? 'missing' : 'present')
  const trigger = ui.searchHistoryView().querySelector('.recent-files-trigger')
  click(trigger)
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const ext = get('recent-files-extension'), reset = get('recent-files-reset')
  const input = get('file-list-filter'), list = modal.querySelector('.recent-files-list')
  const kind = get('file-list-collection'), size = get('file-list-size'), modified = get('file-list-modified')
  const removeAll = get('recent-files-clear'), cleanup = get('recent-files-cleanup')
  const save = get('file-rule-save'), copy = get('recent-files-copy-markdown')
  const [recent, frequent] = modal.querySelectorAll('[data-order]')
  const tabs = () => modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')
  function choose(field, value) { field.value = value; field.onchange() }
  function search(value) { input.value = value; input.oninput() }
  function count(name, n) { assert.ok(ext.innerHTML.includes(name + ' · ' + n + '</option>'), name + ' · ' + n) }
  const decodeHtml = value => value.replaceAll(/&(amp|lt|gt|quot|#39);/g, (_, entity) => ({
    amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'",
  }[entity]))
  function expect(indices, total = rows.length) {
    assert.deepEqual([...list.innerHTML.matchAll(/<code>([^<]*)<\/code>/g)].map(m => decodeHtml(m[1])), indices.map(i => paths[i]))
    assert.equal(get('file-list-count').textContent, T.file_list_count(String(indices.length), String(total)))
  }
  assert.ok(modal.html.includes('id="recent-files-extension"'), 'missing extension filter in Recent & Frequent')
  assert.ok(modal.html.includes('aria-label="' + label + '" aria-controls="file-list-results"'))
  assert.ok(modal.html.includes('>' + clear + '</button>'))
  assert.ok(tabs().includes(ext) && !tabs().includes(reset))
  assert.equal(ext.value, 'all')
  count(any, rows.length)
  count('.pdf', 2)
  count('.md', 2)
  count('.gz', 1)
  count('.all', 1)
  count('.é', 2)
  count(none, 3)
  count('.&lt;b&gt;&amp;&quot;', 1)
  assert.ok(ext.innerHTML.includes('value=".a&#13;b"'))
  assert.doesNotMatch(ext.innerHTML, /<b>|\.profile|\.dir|\.PDF/)
  assert.equal(ext.innerHTML.match(/<option /g).length, 10)

  await click(cleanup)
  assert.ok(cleanup.classList.contains('armed'))
  choose(ext, '.pdf')
  expect([0, 2])
  assert.ok(!cleanup.classList.contains('armed') && cleanup.hidden && removeAll.hidden)
  assert.ok(save.disabled && tabs().includes(reset))
  assert.ok(!get('recent-files-extension-note').hidden)
  click(save)
  assert.ok(get('file-rule-editor').hidden)
  assert.equal(ext.value, '.pdf')
  count('.md', 2)
  assert.ok(kind.innerHTML.includes(T.file_collections.document + ' · 2'))
  assert.ok(kind.innerHTML.includes(T.file_collections.image + ' · 0'))
  assert.ok(size.innerHTML.includes('&gt;100 MB · 1'))
  assert.ok(modified.innerHTML.includes(T.file_collections.earlier + ' · 2'))
  click(frequent)
  expect([2, 0])
  assert.doesNotMatch(list.innerHTML, /recent-file-group/)
  await click(copy)
  assert.equal(copies.at(-1), '- Brief\\.pdf — /demo/B/Brief\\.pdf\n- Brief\\.PDF — /demo/A/Brief\\.PDF')
  let opened
  api.open = async path => { opened = path; return true }
  const target = list.querySelector('[data-i="0"] [data-a="open"]')
  target.dataset.a = 'open'
  target.closest = selector => selector === '[data-a]' ? target : { dataset: { i: '0' } }
  await list.onclick({ target })
  assert.equal(opened, paths[2])
  expect([2, 0])
  click(recent)
  choose(kind, 'document')
  choose(size, 'over_100mb')
  choose(modified, 'earlier')
  expect([2])
  await click(copy)
  assert.equal(copies.at(-1), '- Brief\\.pdf — /demo/B/Brief\\.pdf')
  await click(get('recent-files-copy-json'))
  assert.deepEqual(JSON.parse(copies.at(-1)), [{ name: 'Brief.pdf', path: paths[2], extension: '.pdf',
    lastUsed: new Date(rows[2].lastOpened).toISOString() }])
  count('.pdf', 1)
  count('.md', 2)
  count(any, 3)
  search('/A/')
  expect([])
  count('.pdf', 0)
  count('.md', 1)
  count(any, 1)
  assert.equal(ext.value, '.pdf')
  assert.ok(list.innerHTML.includes(T.recent_files_extension_empty))
  assert.ok(copy.disabled)
  const copied = copies.length
  await click(copy)
  assert.equal(copies.length, copied)
  // Clearing only the extension preserves the rule and the text query.
  choose(ext, 'all')
  expect([1])
  assert.ok(!save.disabled && get('recent-files-extension-note').hidden)
  assert.equal(input.value, '/A/')
  assert.deepEqual([kind.value, size.value, modified.value], ['document', 'over_100mb', 'earlier'])
  choose(ext, '.pdf')
  reset.focus()
  click(reset)
  assert.equal(document.activeElement, input)
  assert.equal(input.value, '')
  for (const field of [ext, kind, modified, size]) assert.equal(field.value, 'all')
  assert.ok(reset.hidden && !save.disabled && !removeAll.hidden && !cleanup.hidden)
  choose(size, 'ten_to_100mb')
  expect([])
  assert.ok(list.innerHTML.includes(T.file_collections_empty(T.file_collections.ten_to_100mb)))
  click(reset)
  expect(paths.map((_, i) => i))
  assert.equal(size.value, 'all')
  count(any, rows.length)
  assert.equal(list.innerHTML.match(/class="recent-file"/g).length, rows.length)
  choose(ext, '')
  expect([4, 5, 6])
  choose(ext, '.all')
  expect([9])
  choose(ext, '.é')
  expect([10, 11])
  choose(ext, '.a\rb')
  expect([13])
  modal.handlers.keydown({ key: 'Escape', stopPropagation() {}, preventDefault() {} })
  assert.equal(ext.value, 'all')
  assert.equal(fixture.modal, modal)
  assert.deepEqual(storage, before)
  assert.deepEqual(writes, [])

  // A slow metadata reply must not block extension-only filtering or report a false zero.
  const batch = Promise.withResolvers()
  api.fileListMetadata = () => batch.promise
  const pending = ui.fileListDialog.refreshMetadata(true)
  choose(ext, '.md')
  expect([1, 7])
  choose(size, 'over_100mb')
  count('.md', '…')
  assert.ok(list.innerHTML.includes(T.file_collections_loading) && copy.disabled)
  batch.resolve(metadata)
  await pending
  expect([1, 7])
  count('.md', 2)
  // The selected group stays visible at zero after a peer removes its last file.
  choose(size, 'all')
  storage.set(key, JSON.stringify([rows[0]]))
  await ui.fileListDialog.recentChanged()
  expect([], 1)
  count('.md', 0)
  assert.equal(ext.value, '.md')
  click(reset)
  expect([0], 1)
  assert.ok(!ext.innerHTML.includes('.md'))
  choose(ext, '.pdf')
  storage.set(key, '[]')
  await ui.fileListDialog.recentChanged()
  expect([], 0)
  count('.pdf', 0)
  assert.ok(list.innerHTML.includes(T.recent_files_empty))
  click(reset)
  count(any, 0)
  assert.ok(copy.disabled && removeAll.hidden && cleanup.hidden && reset.hidden)
  storage.set(key, JSON.stringify(rows))
  await ui.fileListDialog.recentChanged()
  choose(ext, '.pdf')
  ui.fileListDialog.close()
  click(trigger)
  await wait(0)
  assert.equal(fixture.modal.querySelector('#recent-files-extension').value, 'all')
  ui.fileListDialog.close()
  click(ui.searchHistoryView().querySelector('.favorites-trigger'))
  await wait(0)
  assert.doesNotMatch(fixture.modal.html, /recent-files-(extension|reset)/)
  assert.deepEqual(writes, [])
}

for (const [locale, names] of Object.entries(labels)) {
  try { await exercise(locale, names) } finally { ui.fileListDialog?.close() }
}

// Simulate native confirmations without a change notification. A successful
// write and a failed follow-up read are independent outcomes.
async function checkRefresh(locale) {
  setLanguage(locale)
  let history = [], reads = 0, failRead = false
  api.recentFiles = async () => {
    reads++
    if (failRead) throw new Error('synthetic reread failure')
    return history.slice()
  }
  api.checkRecentPaths = async files => files.map(() => 'present')
  api.fileListMetadata = async () => [metadata[0]]
  const trigger = ui.searchHistoryView().querySelector('.recent-files-trigger')
  click(trigger)
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const ext = get('recent-files-extension'), reset = get('recent-files-reset')
  const copy = get('recent-files-copy-markdown'), copyStatus = get('recent-files-copy-status')
  const list = modal.querySelector('.recent-files-list'), status = modal.querySelector('[role="status"]')
  const clear = get('recent-files-clear'), size = get('file-list-size'), kind = get('file-list-collection')
  const reload = () => ui.fileListDialog.recentChanged()
  function choose(field, value) { field.value = value; field.onchange() }
  function action(a) {
    const button = { dataset: { a }, closest: () => ({ dataset: { i: '0' } }) }
    return list.onclick({ target: { closest: () => button } })
  }
  function counts(visible, total, pdf) {
    assert.equal(get('file-list-count').textContent, T.file_list_count(String(visible), String(total)))
    assert.equal(copy.disabled, visible === 0)
    if (pdf !== undefined) assert.ok(ext.innerHTML.includes('.pdf · ' + pdf + '</option>'))
  }
  counts(0, 0)
  assert.ok(ext.innerHTML.includes(T.recent_files_all_extensions + ' · 0</option>'))
  assert.ok(reset.hidden && clear.hidden && list.innerHTML.includes(T.recent_files_empty))
  history = rows.slice(0, 2)
  await reload()
  choose(ext, '.pdf')
  counts(1, 2, 1)
  assert.equal(get('file-collection-status').textContent, '', 'missing metadata outside the extension')
  await click(copy)
  choose(ext, '.pdf')
  assert.equal(copyStatus.textContent, T.file_list_copied(1), 'a repeated selection is a no-op')

  // A late clipboard failure belongs to the previous extension.
  const reply = Promise.withResolvers(), write = navigator.clipboard.writeText
  navigator.clipboard.writeText = () => reply.promise
  const earlierCopy = click(copy)
  navigator.clipboard.writeText = write
  choose(ext, '.md')
  assert.equal(get('file-collection-status').textContent, T.file_collections_unknown('1'))
  await click(copy)
  reply.reject(new Error('superseded clipboard write'))
  await earlierCopy
  assert.equal(copyStatus.textContent, T.file_list_copied(1))
  choose(kind, 'image')
  counts(0, 2, 0)
  assert.equal(get('file-collection-status').textContent, '', 'no metadata needed for a type mismatch')
  choose(kind, 'all')
  choose(ext, '.pdf')

  // A type mismatch is final even before file sizes arrive. Only possible
  // matches should wait, and an older reply cannot revive a filtered row.
  const late = Promise.withResolvers()
  api.fileListMetadata = () => late.promise
  const pending = ui.fileListDialog.refreshMetadata(true)
  choose(size, 'over_100mb')
  assert.equal(list.getAttribute('aria-busy'), 'true')
  choose(kind, 'image')
  counts(0, 2, 0)
  assert.equal(list.getAttribute('aria-busy'), 'false')
  assert.ok(list.innerHTML.includes(T.recent_files_extension_empty))
  choose(kind, 'document')
  assert.ok(ext.innerHTML.includes('.pdf · …</option>'))
  api.fileListMetadata = async () => metadata.slice(0, 2)
  await ui.fileListDialog.refreshMetadata(true)
  late.resolve([{ ...metadata[0], size: largeBytes + 1 }])
  await pending
  counts(0, 2, 0)
  assert.ok(ext.innerHTML.includes('.md · 1</option>'))
  click(reset)
  await click(copy)
  click(reset)
  assert.equal(copyStatus.textContent, T.file_list_copied(2))

  choose(ext, '.pdf')
  api.deleteRecentFile = async () => { throw new Error('synthetic write failure') }
  await action('remove')
  counts(1, 2, 1)
  assert.equal(status.textContent, T.recent_files_error)
  const deleting = Promise.withResolvers()
  let attempts = 0
  api.deleteRecentFile = async path => {
    attempts++
    await deleting.promise
    history = history.filter(row => row.path !== path)
  }
  const deletion = action('remove')
  await action('remove')
  assert.equal(attempts, 1)
  failRead = true
  deleting.resolve()
  await deletion
  counts(0, 1, 0)
  assert.equal(status.textContent, T.recent_files_removed + ' ' + T.recent_files_refresh_failed)
  assert.ok(list.innerHTML.includes(T.recent_files_extension_empty))
  const copied = copies.length
  await click(copy)
  assert.equal(copies.length, copied)
  click(reset)
  counts(1, 1)
  assert.ok(!ext.innerHTML.includes('.pdf'))

  // Choose an extension while clear is in flight. The acknowledgement
  // must retire visible rows even if the subsequent read fails.
  const clearing = Promise.withResolvers()
  api.clearRecentFiles = async () => { await clearing.promise; history = [] }
  await click(clear)
  const commit = click(clear)
  choose(ext, '.md')
  clearing.resolve()
  await commit
  counts(0, 0)
  assert.equal(status.textContent, T.recent_files_cleared + ' ' + T.recent_files_refresh_failed)
  assert.ok(ext.innerHTML.includes('.md · 0</option>') && list.innerHTML.includes(T.recent_files_empty))
  click(reset)
  counts(0, 0)

  // A peer reopens the same path before an older removal acknowledgement.
  failRead = false
  history = [rows[0]]
  await reload()
  choose(ext, '.pdf')
  const older = Promise.withResolvers()
  api.deleteRecentFile = () => older.promise
  const removing = action('remove')
  history = [{ ...rows[0], openCount: 9 }]
  await reload()
  failRead = true
  older.resolve()
  await removing
  counts(1, 1, 1)
  assert.ok(list.innerHTML.includes(T.recent_files_count('9')))

  const opening = Promise.withResolvers()
  api.open = () => opening.promise
  const opened = action('open')
  ui.fileListDialog.close()
  const closedAt = reads
  opening.resolve(true)
  await opened
  assert.equal(reads, closedAt, 'a late open must not refresh a closed dialog')
  assert.deepEqual(writes, [])
}
for (const locale of Object.keys(labels)) {
  try { await checkRefresh(locale) } finally { ui.fileListDialog?.close() }
}
console.log('Recent extensions OK — counts, reset, sorting, copy, repeated actions, late replies, failed rereads, no filter writes and 3 locales')
