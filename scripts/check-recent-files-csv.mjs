// Offline CSV regression. History, metadata, downloads, storage and clipboard are synthetic.
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { mock } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { megabyte } from '../app/ui/file-collections.js'
import { csvCell } from '../app/ui/result-selection.js'
import { recentFileCsv } from '../app/ui/recent-file-transfer.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
assert.equal(recentFileCsv([]), '')
assert.equal(csvCell('=name'), '"\'=name"')
assert.equal(csvCell(' +path'), '"\' +path"')

function parseCsv(text) {
  const rows = [], row = []
  let field = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (char === '"') quoted = false
      else field += char
    } else if (char === '"' && field === '') quoted = true
    else if (char === ',') { row.push(field); field = '' }
    else if (char === '\r' && text[i + 1] === '\n') { row.push(field); rows.push(row.splice(0)); field = ''; i++ }
    else { field += char }
  }
  assert.equal(quoted, false)
  assert.equal(field, '')
  return rows
}

const special = { path: '/virtual/Folder, "quoted"/\u003d2+2,\r\n.csv', openCount: 4, lastOpened: Date.parse('2027-01-01T16:30:15.123Z') }
const specialRows = parseCsv(recentFileCsv([special]))
assert.deepEqual(specialRows, [
  ['name', 'path', 'openCount', 'lastOpenedUtc'],
  ["'=2+2,\r\n.csv", special.path, '4', '2027-01-01T16:30:15.123Z'],
])
assert.match(recentFileCsv([special]), /"'=2\+2,\r\n\.csv","\/virtual\/Folder, ""quoted""\/=2\+2,\r\n\.csv","4","2027-01-01T16:30:15\.123Z"\r\n$/u)

const now = new Date(2027, 0, 31, 12)
const today = hour => new Date(2027, 0, 31, hour).getTime()
const rows = [
  { path: '/virtual/Target Folder/Alpha-long-name.pdf', openCount: 3, lastOpened: today(11) },
  { path: '/virtual/Target Folder/Alpha-second.pdf', openCount: 4, lastOpened: today(10) },
  { path: '/virtual/Other/Alpha-long-name.pdf', openCount: 1, lastOpened: today(9) },
  { path: '/virtual/Other/Alpha-second.pdf', openCount: 1, lastOpened: today(8) },
  { path: '/virtual/Target Folder/Beta-long-name.pdf', openCount: 6, lastOpened: today(7) },
  { path: '/virtual/Target Folder/Alpha-short.txt', openCount: 2, lastOpened: today(6) },
]
const metadata = rows.map((row, i) => ({
  path: row.path, size: [2, 4, 3, 5, 3, 2][i] * megabyte, mtime: now.getTime() / 1000,
}))
const states = new Map(rows.map(row => [row.path, 'present']))
const storage = new Map(), copies = [], writes = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => { writes.push(key); storage.set(key, String(value)) },
}
const clipboard = { writeText: text => { copies.push(text); return Promise.resolve() } }
let clipboardAccesses = 0
Object.defineProperty(globalThis, 'navigator', { value: {
  get clipboard() { clipboardAccesses++; return clipboard },
} })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const { createElement } = document, { append } = document.body
const links = new Set(), urls = [], downloads = [], names = new Set()
let rejectDownload = false
document.createElement = tag => tag !== 'a' ? createElement(tag) : {
  tag,
  click() {
    assert.ok(links.has(this))
    urls.push(this.href)
    if (rejectDownload) throw new Error('synthetic browser download failure')
    downloads.push({ name: this.download, blob: resolveObjectURL(this.href) })
  },
  remove() { links.delete(this) },
}
document.body.append = node => node.tag === 'a' ? links.add(node) : append(node)
const click = button => button.onclick({ stopPropagation() {} })
const choose = (field, value) => { field.value = value; field.onchange() }
const shown = list => fixture.visibleFilePaths(list)

api.recentFiles = async () => JSON.parse(storage.get('lumen.preview.recent_files') ?? '[]')
api.fileListMetadata = async () => metadata
api.checkRecentPaths = async files => files.map(file => states.get(file.path) ?? 'present')

async function exercise(locale, terms) {
  setLanguage(locale)
  copies.length = 0
  const history = [special, ...rows.toReversed()]
  storage.set('lumen.preview.recent_files', JSON.stringify(history))
  const trigger = ui.searchHistoryView().querySelector('.recent-files-trigger')
  click(trigger)
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list')
  const csv = get('recent-files-copy-csv'), status = get('recent-files-copy-status')
  const download = get('recent-files-download-csv')
  const input = get('file-list-filter')
  assert.ok(modal.html.includes('id="recent-files-copy-csv" aria-describedby="recent-files-copy-status" disabled>' + terms.label))
  assert.equal(csv.disabled, false)
  assert.ok(modal.html.includes('id="recent-files-download-csv" aria-describedby="recent-files-copy-status" disabled>' + terms.download))
  async function compareDownload() {
    const before = downloads.length, accesses = clipboardAccesses, priorCopies = [...copies]
    assert.equal(download.disabled, false)
    await click(download)
    assert.equal(clipboardAccesses, accesses, 'CSV download accessed the clipboard')
    assert.equal(downloads.length, before + 1)
    assert.equal(links.size, 0)
    const { name, blob } = downloads.at(-1)
    assert.match(name, /^lumen-recent-files-[0-9-]+\.csv$/)
    assert.ok(!names.has(name), 'each click suggests a fresh name even with the clock frozen')
    names.add(name)
    assert.equal(blob.type, 'text/csv;charset=utf-8')
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), Buffer.from(priorCopies.at(-1), 'utf8'))
    assert.deepEqual(copies, priorCopies)
    assert.deepEqual(writes, [])
    assert.equal(status.textContent, T.recent_files_csv_download_started(shown(list).length))
  }
  await click(csv)
  assert.deepEqual(parseCsv(copies.at(-1)).at(-1), specialRows[1])
  await compareDownload()

  choose(get('recent-files-scope'), 'name')
  input.value = 'alpha'; input.oninput()
  choose(get('file-list-collection'), 'document')
  choose(get('recent-files-extension'), '.pdf')
  choose(get('file-list-size'), 'one_to_10mb')
  choose(get('file-list-modified'), 'today')
  choose(get('recent-files-time'), 'today')
  choose(get('recent-files-open-count'), 'two_to_four')
  choose(get('recent-files-folder'), '/virtual/Target Folder')
  choose(get('recent-files-availability'), 'present')
  choose(get('recent-files-name-frequency'), 'repeated')
  choose(get('recent-files-name-length'), 'medium')
  choose(get('recent-files-name-initial'), 'a_f')

  const expected = [rows[0], rows[1]]
  assert.deepEqual(shown(list), expected.map(row => row.path))
  await click(csv)
  assert.deepEqual(parseCsv(copies.at(-1)), [
    ['name', 'path', 'openCount', 'lastOpenedUtc'],
    ...expected.map(row => [row.path.split('/').at(-1), row.path, String(row.openCount), new Date(row.lastOpened).toISOString()]),
  ])
  assert.equal(status.textContent, T.recent_files_csv_copied(2))
  assert.deepEqual(writes, [])
  await compareDownload()

  click(modal.querySelector('[data-order="frequent"]'))
  assert.deepEqual(shown(list), [rows[1].path, rows[0].path])
  await click(csv)
  assert.deepEqual(parseCsv(copies.at(-1)).slice(1).map(row => row[1]), [rows[1].path, rows[0].path])
  await compareDownload()
  click(modal.querySelector('[data-order="name"]'))
  assert.deepEqual(shown(list), [rows[0].path, rows[1].path])
  await click(csv)
  await compareDownload()
  click(modal.querySelector('[data-order="size"]'))
  assert.deepEqual(shown(list), [rows[1].path, rows[0].path])
  await click(csv)
  assert.deepEqual(parseCsv(copies.at(-1)).slice(1).map(row => row[1]), [rows[1].path, rows[0].path])
  await compareDownload()

  const before = downloads.length, count = copies.length, accesses = clipboardAccesses
  rejectDownload = true
  await click(download)
  rejectDownload = false
  assert.equal(status.textContent, T.recent_files_csv_download_failed)
  assert.equal(links.size, 0)
  assert.equal(downloads.length, before)
  assert.equal(copies.length, count)

  download.focus()
  input.value = 'does-not-match'; input.oninput()
  assert.ok(get('recent-files-copy-csv').disabled)
  assert.equal(download.disabled, true)
  assert.equal(document.activeElement, input)
  assert.deepEqual(shown(list), [])
  await click(download)
  assert.equal(downloads.length, before)
  await click(csv)
  assert.equal(copies.length, count)
  assert.equal(status.textContent, T.recent_files_copy_no_matches)
  ui.fileListDialog.close()

  storage.set('lumen.preview.recent_files', '[]')
  click(trigger)
  await wait(0)
  const empty = fixture.modal, emptyCsv = empty.querySelector('#recent-files-copy-csv')
  const beforeEmpty = copies.length
  assert.ok(empty.querySelector('.recent-files-list').innerHTML.includes(T.recent_files_empty))
  assert.equal(emptyCsv.disabled, true)
  const emptyDownload = empty.querySelector('#recent-files-download-csv')
  assert.equal(emptyDownload.disabled, true)
  await click(emptyDownload)
  assert.equal(downloads.length, before)
  await click(emptyCsv)
  assert.equal(copies.length, beforeEmpty)
  assert.equal(clipboardAccesses, accesses, 'Failed or disabled CSV actions accessed the clipboard')
  assert.equal(empty.querySelector('#recent-files-copy-status').textContent, T.recent_files_copy_empty)
  ui.fileListDialog.close()
}

const labels = {
  en: { label: 'Copy CSV list', download: 'Download CSV file' },
  zh: { label: '复制 CSV 清单', download: '下载 CSV 文件' },
  'zh-TW': { label: '複製 CSV 清單', download: '下載 CSV 檔案' },
}
try {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now.getTime() })
  for (const [locale, terms] of Object.entries(labels)) await exercise(locale, terms)
  mock.timers.tick(1000)
  for (const url of urls) assert.equal(resolveObjectURL(url), undefined)
} finally {
  ui.fileListDialog?.close()
  mock.timers.reset()
}
console.log('Recent CSV OK — copy and browser download byte parity, no clipboard access on download, escaping, all filters, 4 orders, unique names, failures, empty states and 3 locales')
