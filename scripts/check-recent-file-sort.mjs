// Offline full-list checks. All records, metadata and clipboard writes are synthetic.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mock } from 'node:test'
import { megabyte } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { sortRecentFiles } from '../app/ui/recent-files.js'

assert.equal(LANG, 'en')
const paths = ['/Z/work10.PDF', '/B/Work2.pdf', '/A/work2.pdf', '/A/alpha.pdf',
  '/A/skip.png', '/A/huge.pdf', '/U/unknown.pdf', '/A/zero.pdf']
const at = (days, hour) => new Date(2027, 0, 11 - days, hour).getTime()
const rows = Object.freeze(paths.map((path, i) => Object.freeze({
  path, openCount: i + 1, lastOpened: at([0, 0, 1, 2, 3, 4, 7, 7][i], 18 - i),
})))
const metadata = [3, 5, 9, 5, 8, 101, undefined, 0].flatMap((size, i) =>
  size === undefined ? [] : [{ path: paths[i], size: size * megabyte, mtime: at(0, 8) / 1000 }]).reverse()
const selected = indices => indices.map(i => paths[i])
const bySize = [5, 2, 4, 1, 3, 0, 7, 6]
const sizes = new Map(metadata.map(file => [file.path, file]))
for (const invalid of [undefined, null, -1, NaN, Infinity, '500']) {
  sizes.set(paths[6], { size: invalid })
  assert.deepEqual(sortRecentFiles(rows, 'size', { metadata: sizes }).map(f => f.path), selected(bySize))
}
const more = Array.from({ length: 51 }, (_, i) => ({ path: '/demo/' + i, openCount: 1, lastOpened: i + 1 }))
assert.equal(sortRecentFiles(more, 'name', { locale: 'en' })[0].path, '/demo/1')
// A duplicate must not consume a slot, nor can the largest file displace a newer path.
const capped = sortRecentFiles([...more, { ...more[50], lastOpened: 48 }], 'size', {
  metadata: new Map([['/demo/0', { size: 1024 }], ['/demo/1', { size: 1 }]]),
})
assert.deepEqual(capped, [more[1], ...more.slice(2).reverse()])
assert.deepEqual(sortRecentFiles([], 'size'), [])

const writes = [], copies = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = { getItem: () => null, setItem: key => writes.push(key) }
let pendingCopy
const clipboard = { writeText(text) { copies.push(text); return pendingCopy?.promise } }
Object.defineProperty(globalThis, 'navigator', { value: { clipboard } })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
api.checkRecentPaths = async files => files.map(() => 'present')
const labels = {
  en: ['Recently used', 'Most opened', 'Name A–Z', 'Size (largest first)', 'Group by date', 'Size unknown'],
  zh: ['最近使用', '常用文件', '名称 A–Z', '大小从大到小', '按日期分组', '大小未知'],
  'zh-TW': ['最近使用', '常用檔案', '名稱 A–Z', '大小由大到小', '依日期分組', '大小未知'],
}
const click = button => button.onclick({ stopPropagation() {} })
const choose = (field, value) => { field.value = value; field.onchange() }
async function open() {
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await new Promise(resolve => setImmediate(resolve))
  mock.timers.tick(0)
  return fixture.modal
}

async function exercise(locale, terms) {
  setLanguage(locale)
  let history = rows, reads = 0, batches = 0
  api.recentFiles = async () => { reads++; return history }
  api.fileListMetadata = async () => { batches++; return metadata }
  const dialog = await open()
  const get = id => dialog.querySelector('#' + id)
  const list = dialog.querySelector('.recent-files-list')
  const orders = dialog.querySelectorAll('[data-order]')
  const [recent, frequent, name, size] = orders
  const group = get('recent-files-group-date'), ext = get('recent-files-extension'), range = get('file-list-size')
  const json = get('recent-files-copy-json'), markdown = get('recent-files-copy-markdown')
  const status = get('recent-files-copy-status')
  const tabs = () => dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')
  const shown = () => Array.from(list.innerHTML.matchAll(/<code>([^<]*)<\/code>/g), m => m[1])
  function expect(order, indices, groups = []) {
    assert.deepEqual(orders.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.order), [order])
    assert.deepEqual(shown(), selected(indices))
    assert.equal(get('file-list-count').textContent, T.file_list_count(String(indices.length), String(history.length)))
    assert.deepEqual(Array.from(list.innerHTML.matchAll(/<h4 class="recent-file-group">([^<]+)/g), m => m[1].trim()),
      groups.map(([key, n]) => T.recent_files_groups[key] + ' · ' + n))
  }
  async function checkCopies() {
    const visible = shown()
    assert.ok(visible.length && !json.disabled && !markdown.disabled)
    await click(json)
    assert.deepEqual(JSON.parse(copies.at(-1)).map(row => row.path), visible)
    assert.equal(status.textContent, T.recent_files_json_copied(visible.length))
    await click(markdown)
    assert.deepEqual(copies.at(-1).split('\n').map(line => line.split(' — ')[1].replaceAll('\\.', '.')), visible)
    assert.equal(status.textContent, T.file_list_copied(visible.length))
  }
  async function noCopy(message) {
    assert.ok(list.innerHTML.includes(message))
    assert.ok(json.disabled && markdown.disabled)
    assert.equal(status.textContent, message === T.file_collections_loading ? ''
      : message === T.recent_files_empty ? T.recent_files_copy_empty : T.recent_files_copy_no_matches)
    const n = copies.length
    await click(json)
    await click(markdown)
    assert.equal(copies.length, n)
  }

  for (const term of terms.slice(0, 5)) assert.ok(dialog.html.includes('>' + term + '</button>'), term)
  if (locale !== 'zh-TW') {
    const readme = readFileSync(new URL(locale === 'en' ? '../README.md' : '../README.zh-CN.md', import.meta.url), 'utf8')
    for (const term of [...terms.slice(0, 5), T.file_list_copy_markdown, T.recent_files_copy_json]) {
      assert.ok(readme.includes(term), 'Missing README label ' + term)
    }
  }
  const allGroups = [['today', 2], ['yesterday', 1], ['week', 3], ['earlier', 2]]
  expect('recent', [0, 1, 2, 3, 4, 5, 6, 7], allGroups)
  assert.ok(group.hidden && !tabs().includes(group))
  click(size)
  expect('size', bySize)
  assert.ok(list.innerHTML.includes(terms[5]) && list.innerHTML.includes('0 B') && list.innerHTML.includes('101 MB'))
  assert.equal(tabs()[tabs().indexOf(size) + 1], group)
  await checkCopies()
  list.scrollTop = 48
  click(size)
  assert.equal(list.scrollTop, 48)
  assert.equal(status.textContent, T.file_list_copied(8))

  // Exercise different within-group orders, including zero vs unknown size.
  click(group)
  expect('size', [1, 0, 2, 5, 4, 3, 7, 6], allGroups)
  await checkCopies()
  click(name)
  expect('name', [1, 0, 2, 3, 5, 4, 6, 7], allGroups)
  await checkCopies()
  click(group)
  click(size)
  choose(ext, '.pdf')
  choose(range, 'one_to_10mb')
  expect('size', [2, 1, 3, 0])
  assert.ok(ext.innerHTML.includes('.pdf · 4') && ext.innerHTML.includes('.png · 1'))
  assert.ok(range.innerHTML.includes('1–10 MB · 4') && range.innerHTML.includes('10–100 MB · 0'))
  await checkCopies()
  const counts = [ext.innerHTML, range.innerHTML]
  const stale = Promise.withResolvers()
  pendingCopy = stale
  const copying = click(json)
  pendingCopy = undefined
  click(name)
  expect('name', [3, 1, 2, 0])
  assert.deepEqual([ext.innerHTML, range.innerHTML], counts)
  await checkCopies()
  stale.reject(new Error('old order'))
  await copying
  assert.equal(status.textContent, T.file_list_copied(4))

  click(group)
  assert.equal(group.getAttribute('aria-pressed'), 'true')
  const groups = [['today', 2], ['yesterday', 1], ['week', 1]]
  expect('name', [1, 0, 2, 3], groups)
  await checkCopies()
  click(size)
  expect('size', [1, 0, 2, 3], groups)
  await checkCopies()
  click(name)
  await checkCopies()
  mock.timers.tick(1000)
  assert.equal(status.textContent, '')
  expect('name', [1, 0, 3, 2], [['yesterday', 2], ['week', 2]])
  await checkCopies()
  click(frequent)
  expect('frequent', [3, 2, 1, 0])
  await checkCopies()
  click(recent)
  expect('recent', [0, 1, 2, 3], [['yesterday', 2], ['week', 2]])
  click(size)
  click(group)
  expect('size', [2, 1, 3, 0])
  assert.deepEqual([reads, batches], [1, 1])
  let opened
  api.open = async path => { opened = path; return true }
  const target = list.querySelector('[data-i="0"] [data-a="open"]')
  target.dataset.a = 'open'
  target.closest = selector => selector === '[data-a]' ? target : { dataset: { i: '0' } }
  await list.onclick({ target })
  assert.equal(opened, paths[2])
  expect('size', [2, 1, 3, 0])

  // An index notification can refresh sizes without changing the sorted, filtered export.
  const input = get('file-list-filter'), modified = get('file-list-modified')
  input.value = 'wOrK'
  input.oninput()
  choose(modified, 'week')
  expect('size', [2, 1, 0])
  await checkCopies()
  await ui.fileListDialog.refreshMetadata()
  assert.equal(status.textContent, T.file_list_copied(3), 'same filtered rows should keep copy feedback')
  mock.timers.tick(24 * 60 * 60 * 1000)
  expect('size', [2, 1, 0])
  assert.equal(status.textContent, T.file_list_copied(3), 'same rows after midnight should keep copy feedback')
  pendingCopy = Promise.withResolvers()
  const filteredCopy = click(json)
  api.fileListMetadata = async () => metadata.filter(row => row.path !== paths[2])
  await ui.fileListDialog.refreshMetadata()
  expect('size', [1, 0])
  pendingCopy.resolve()
  await filteredCopy
  pendingCopy = undefined
  assert.equal(status.textContent, '')
  await checkCopies()
  input.value = ''
  input.oninput()
  choose(modified, 'all')
  choose(range, 'ten_to_100mb')
  expect('size', [])
  assert.ok(ext.innerHTML.includes('.pdf · 0'))
  await noCopy(T.recent_files_extension_empty)
  choose(ext, 'all')
  await noCopy(T.file_collections_empty(T.file_collections.ten_to_100mb))
  // A failed batch must not reuse old sizes or hide files outside a size filter.
  api.fileListMetadata = async () => { throw new Error('synthetic metadata failure') }
  await ui.fileListDialog.refreshMetadata(true)
  await noCopy(T.file_collections_empty(T.file_collections.ten_to_100mb))
  choose(range, 'all')
  expect('size', [0, 1, 2, 3, 4, 5, 6, 7])
  assert.equal(get('file-collection-status').textContent, T.file_collections_unknown('8'))
  assert.ok(list.innerHTML.includes(terms[5]) && !list.innerHTML.includes('101 MB'))
  await checkCopies()
  choose(range, 'one_to_10mb')
  await noCopy(T.file_collections_empty(T.file_collections.one_to_10mb))
  api.fileListMetadata = async () => metadata
  history = []
  await ui.fileListDialog.recentChanged()
  expect('size', [])
  await noCopy(T.recent_files_empty)
  click(get('recent-files-reset'))
  history = rows
  await ui.fileListDialog.recentChanged()
  expect('size', bySize)

  // Size order alone needs metadata. Switching to name can render immediately.
  const slow = Promise.withResolvers()
  api.fileListMetadata = () => slow.promise
  const pending = ui.fileListDialog.refreshMetadata(true)
  assert.equal(list.getAttribute('aria-busy'), 'true')
  click(size)
  await noCopy(T.file_collections_loading)
  click(name)
  assert.equal(list.getAttribute('aria-busy'), 'false')
  await checkCopies()
  click(size)
  await noCopy(T.file_collections_loading)
  api.fileListMetadata = async () => metadata
  await ui.fileListDialog.refreshMetadata()
  expect('size', bySize)
  await checkCopies()
  slow.resolve([{ path: paths[7], size: 456 }])
  await pending
  expect('size', bySize)
  assert.equal(status.textContent, T.file_list_copied(8))

  // A background refresh with identical order preserves feedback. Moving
  // a row invalidates an in-flight copy and keeps keyboard focus on its path.
  await ui.fileListDialog.refreshMetadata()
  assert.equal(status.textContent, T.file_list_copied(8))
  const first = list.querySelector('[data-i="0"] [data-a="open"]')
  first.dataset.a = 'open'
  first.closest = () => ({ dataset: { i: '0' } })
  first.focus()
  pendingCopy = Promise.withResolvers()
  const oldCopy = click(json)
  api.fileListMetadata = async () => metadata.map(row => row.path === paths[7] ? { ...row, size: 200 * megabyte } : row)
  await ui.fileListDialog.refreshMetadata()
  expect('size', [7, 5, 2, 4, 1, 3, 0, 6])
  assert.equal(document.activeElement, list.querySelector('[data-i="1"] [data-a="open"]'))
  pendingCopy.resolve()
  await oldCopy
  pendingCopy = undefined
  assert.equal(status.textContent, '')
  await checkCopies()

  const late = Promise.withResolvers()
  api.fileListMetadata = () => late.promise
  const closing = ui.fileListDialog.refreshMetadata()
  ui.fileListDialog.close()
  api.fileListMetadata = async () => metadata
  const fresh = await open()
  late.resolve([])
  await closing
  assert.equal(fresh.querySelector('[data-order="recent"]').getAttribute('aria-pressed'), 'true')
  assert.equal(fresh.querySelector('#recent-files-group-date').hidden, true)
  assert.deepEqual(shown(), selected([7, 5, 2, 4, 1, 3, 0, 6]))
  assert.deepEqual(writes, [])
}

for (const [locale, terms] of Object.entries(labels)) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at(0, 24) - 1000 })
  try { await exercise(locale, terms) }
  finally { ui.fileListDialog?.close(); mock.timers.reset() }
}
console.log('Recent sorting OK — visible rows, groups, exports, no writes, empty states, stale replies, 3 locales and both READMEs')
