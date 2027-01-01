// Offline full-list searches. All paths, dates, metadata and clipboard writes are synthetic.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { filterFileList, megabyte } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const literal = [{ path: '/Cafe\u0301/ [DRAFT].txt' }, { path: '/work/CAFÉ.txt' }]
const find = (query, scope) => filterFileList(literal, { query }, null, scope)
assert.deepEqual(find('café'), literal)
assert.deepEqual(find('CAFÉ/', 'folder'), [literal[0]])
assert.deepEqual(find('cafe\u0301', 'name'), [literal[1]])
assert.deepEqual(find(' [draft]', 'name'), [literal[0]])
assert.deepEqual(find('é/ [d'), [literal[0]])
assert.deepEqual(find('é/ [d', 'folder'), [])
assert.deepEqual(find('é/ [d', 'name'), [])
assert.deepEqual(find('.*', 'name'), [])

const paths = ['/Library/Report2.pdf', '/Reports/April.pdf', '/REPORTS/Report10.PDF', '/Notes/report1.pdf',
  '/Reports/June.png', '/Notes/Other.txt', '/reports/May.pdf', '/Other/Untitled.pdf']
const at = (days, hour) => new Date(2027, 0, 11 - days, hour).getTime()
const rows = Object.freeze(paths.map((path, i) => Object.freeze({
  path, openCount: i + 1, lastOpened: at([0, 0, 0, 1, 1, 4, 4, 7][i], 18 - i),
})))
const metadata = [3, 5, 8, 6, 7, 1, 42, 4].map((n, i) => ({ path: paths[i], size: n * megabyte })).reverse()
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
const click = button => button.onclick({ stopPropagation() {} })
const choose = (field, value) => { field.value = value; field.onchange() }
async function open() {
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await new Promise(resolve => setImmediate(resolve))
  mock.timers.tick(0)
  return fixture.modal
}

async function exercise(locale, labels) {
  setLanguage(locale)
  let history = rows, reads = 0, batches = 0
  api.recentFiles = async () => { reads++; return history }
  api.fileListMetadata = async () => { batches++; return metadata }
  api.checkRecentPaths = async files => files.map(() => 'present')
  const modal = await open()
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list'), input = get('file-list-filter')
  const scope = get('recent-files-scope'), clear = get('recent-files-clear-search'), reset = get('recent-files-reset')
  const ext = get('recent-files-extension'), range = get('file-list-size'), group = get('recent-files-group-date')
  const save = get('file-rule-save'), note = get('recent-files-extension-note')
  const json = get('recent-files-copy-json'), markdown = get('recent-files-copy-markdown'), status = get('recent-files-copy-status')
  const [recent, frequent, name, size] = modal.querySelectorAll('[data-order]')
  const tabs = () => modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')
  const search = value => { input.value = value; input.oninput() }
  const escape = (repeat = false) => modal.handlers.keydown({ key: 'Escape', repeat, preventDefault() {}, stopPropagation() {} })
  function expect(indices, groups = []) {
    assert.deepEqual(Array.from(list.innerHTML.matchAll(/<code>([^<]*)<\/code>/g), m => m[1]), indices.map(i => paths[i]))
    assert.equal(get('file-list-count').textContent, T.file_list_count(String(indices.length), String(history.length)))
    assert.deepEqual(Array.from(list.innerHTML.matchAll(/<h4 class="recent-file-group">([^<]+)/g), m => m[1].trim()),
      groups.map(([key, n]) => T.recent_files_groups[key] + ' · ' + n))
    assert.equal(json.disabled, !indices.length)
    assert.equal(markdown.disabled, !indices.length)
  }
  async function checkCopies(indices) {
    await click(json)
    assert.deepEqual(JSON.parse(copies.at(-1)).map(row => row.path), indices.map(i => paths[i]))
    await click(markdown)
    assert.deepEqual(copies.at(-1).split('\n').map(line => line.split(' — ')[1].replaceAll('\\.', '.')), indices.map(i => paths[i]))
    assert.equal(status.textContent, T.file_list_copied(indices.length))
  }
  async function empty(message) {
    expect([])
    assert.ok(list.innerHTML.includes(message))
    assert.equal(list.innerHTML.includes(T.recent_files_empty), history.length === 0)
    const n = copies.length
    await click(json)
    await click(markdown)
    assert.equal(copies.length, n)
  }

  assert.deepEqual(Object.values(T.recent_files_scopes), labels)
  for (const label of labels) assert.ok(modal.html.includes('>' + label + '</option>'))
  assert.ok(modal.html.includes('id="recent-files-scope" aria-label="' + T.recent_files_scope + '"'))
  assert.ok(modal.html.includes('id="recent-files-clear-search" aria-label="' + T.aria_clear + '"'))
  assert.equal(scope.value, 'all')
  assert.ok(clear.hidden && !tabs().includes(clear))
  search('rEPOrt')
  assert.deepEqual(tabs().slice(1, 5), [input, clear, scope, ext])
  expect([0, 1, 2, 3, 4, 6], [['today', 3], ['yesterday', 2], ['week', 1]])
  click(frequent)
  choose(scope, 'name')
  expect([3, 2, 0])
  assert.ok(save.disabled && !note.hidden)
  click(save)
  assert.ok(get('file-rule-editor').hidden)
  choose(scope, 'folder')
  expect([6, 4, 2, 1])
  await checkCopies([6, 4, 2, 1])
  choose(ext, '.pdf')
  choose(range, 'one_to_10mb')
  assert.ok(ext.innerHTML.includes('.pdf · 2') && ext.innerHTML.includes('.png · 1'))
  assert.ok(range.innerHTML.includes('10–100 MB · 1'))
  click(name)
  click(group)
  expect([1, 2], [['today', 2]])
  await checkCopies([1, 2])

  pendingCopy = Promise.withResolvers()
  const copying = click(json)
  choose(scope, 'name')
  click(size)
  expect([2, 0, 3], [['today', 2], ['yesterday', 1]])
  const late = pendingCopy
  pendingCopy = undefined
  await checkCopies([2, 0, 3])
  late.reject(new Error('obsolete search'))
  await copying
  list.scrollTop = 31
  input.oninput()
  scope.onchange()
  range.onchange()
  click(size)
  assert.equal(list.scrollTop, 31)
  assert.equal(status.textContent, T.file_list_copied(3))
  search('absent')
  await empty(T.recent_files_extension_empty)
  clear.focus()
  click(clear)
  assert.equal(document.activeElement, input)
  assert.ok(clear.hidden && !tabs().includes(clear))
  assert.deepEqual([input.value, scope.value, ext.value, range.value], ['', 'name', '.pdf', 'one_to_10mb'])
  expect([2, 1, 0, 3, 7], [['today', 3], ['yesterday', 1], ['earlier', 1]])
  await checkCopies([2, 1, 0, 3, 7])
  click(clear)
  assert.equal(status.textContent, T.file_list_copied(5))
  search('report')
  escape()
  escape(true)
  assert.deepEqual([input.value, scope.value, ext.value, range.value], ['', 'name', '.pdf', 'one_to_10mb'])
  assert.equal(group.getAttribute('aria-pressed'), 'true')
  escape()
  assert.deepEqual([scope.value, ext.value, range.value], ['all', 'all', 'all'])
  assert.deepEqual([reads, batches, writes.length], [1, 1, 0])

  choose(scope, 'name')
  choose(ext, '.pdf')
  search('report')
  click(reset)
  assert.deepEqual([input.value, scope.value, ext.value, range.value], ['', 'all', 'all', 'all'])
  assert.ok(reset.hidden && !save.disabled && note.hidden)
  choose(scope, 'folder')
  search('rEPOrt')
  const oldBatch = Promise.withResolvers()
  api.fileListMetadata = () => oldBatch.promise
  const loading = ui.fileListDialog.refreshMetadata(true)
  assert.equal(get('file-list-count').textContent, T.file_list_count('…', '8'))
  assert.ok(markdown.disabled && json.disabled)
  choose(scope, 'name')
  search('REPort1')
  choose(range, 'one_to_10mb')
  api.fileListMetadata = async () => metadata
  await ui.fileListDialog.refreshMetadata()
  expect([2, 3], [['today', 1], ['yesterday', 1]])
  await checkCopies([2, 3])
  oldBatch.resolve([])
  await loading
  expect([2, 3], [['today', 1], ['yesterday', 1]])
  assert.equal(status.textContent, T.file_list_copied(2))
  choose(range, 'all')

  // A successful copy for a different keyword is obsolete even if the rows coincide.
  pendingCopy = Promise.withResolvers()
  const oldCopy = click(markdown)
  search('eport1')
  pendingCopy.resolve()
  await oldCopy
  pendingCopy = undefined
  assert.equal(status.textContent, '')
  expect([2, 3], [['today', 1], ['yesterday', 1]])

  const oldHistory = Promise.withResolvers()
  api.recentFiles = () => oldHistory.promise
  const refreshing = ui.fileListDialog.recentChanged()
  click(recent)
  choose(scope, 'folder')
  await empty(T.file_list_no_matches)
  api.recentFiles = async () => history
  history = []
  await ui.fileListDialog.recentChanged()
  await empty(T.recent_files_empty)
  history = rows
  await ui.fileListDialog.recentChanged()
  await empty(T.file_list_no_matches)
  search('library')
  expect([0], [['today', 1]])
  await checkCopies([0])
  oldHistory.resolve([])
  await refreshing
  expect([0], [['today', 1]])
  assert.equal(status.textContent, T.file_list_copied(1))
  ui.fileListDialog.close()

  // Typing before the first history reply must not report an empty history.
  const firstRead = Promise.withResolvers()
  api.recentFiles = () => firstRead.promise
  const fresh = await open()
  const query = fresh.querySelector('#file-list-filter'), field = fresh.querySelector('#recent-files-scope')
  const results = fresh.querySelector('.recent-files-list'), count = fresh.querySelector('#file-list-count')
  const feedback = fresh.querySelector('[role="status"]')
  assert.equal(query.value, '')
  assert.equal(field.value, 'all')
  assert.ok(fresh.querySelector('#recent-files-clear-search').hidden)
  query.value = 'library'
  query.oninput()
  choose(field, 'folder')
  assert.equal(results.getAttribute('aria-busy'), 'true')
  assert.ok(results.innerHTML.includes(T.recent_files_loading))
  assert.equal(count.textContent, T.file_list_count('…', '…'))
  assert.ok(fresh.querySelector('#recent-files-copy-json').disabled && fresh.querySelector('#recent-files-copy-markdown').disabled)
  firstRead.reject(new Error('synthetic read failure'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(feedback.textContent, T.recent_files_error)
  assert.equal(results.getAttribute('aria-busy'), 'false')
  assert.ok(!results.innerHTML.includes(T.recent_files_empty) && !results.innerHTML.includes(T.file_list_no_matches))
  assert.equal(count.textContent, '')
  api.recentFiles = async () => rows
  await ui.fileListDialog.recentChanged()
  assert.deepEqual([query.value, field.value, feedback.textContent], ['library', 'folder', ''])
  assert.equal(count.textContent, T.file_list_count('1', '8'))
  assert.ok(results.innerHTML.includes(paths[0]))
  assert.deepEqual(writes, [])
}

const labels = {
  en: ['Filename or path', 'Filename only', 'Folder path only'],
  zh: ['文件名或路径', '仅文件名', '仅文件夹路径'],
  'zh-TW': ['檔名或路徑', '僅檔名', '僅資料夾路徑'],
}
for (const [locale, terms] of Object.entries(labels)) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at(0, 19) })
  try { await exercise(locale, terms) }
  finally { ui.fileListDialog?.close(); mock.timers.reset() }
}
console.log('Recent search OK — literal scopes, clear, counts, groups, sorting, both copies, stale replies, no writes and 3 locales')
