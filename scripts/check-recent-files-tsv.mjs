// Offline full-list regression. Only synthetic history, metadata, storage and clipboard.
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { mock } from 'node:test'
import { megabyte } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { recentFileTsv } from '../app/ui/recent-file-transfer.js'

assert.equal(LANG, 'en')
const header = 'name\tpath\topenCount\tlastOpenedUtc'
assert.equal(recentFileTsv([]), '')
const special = {
  path: '/virtual/a\tb/資料\t"file"\r\nx\\t\u0085\u2028\u2029.txt',
  openCount: 4294967295, lastOpened: Date.parse('2027-01-02T00:30:15.123+08:00'),
}
const escaped = '資料\\t\\"file\\"\\r\\nx\\\\t\\u0085\\u2028\\u2029.txt'
const specialLine = escaped + '\t/virtual/a\\tb/' + escaped + '\t4294967295\t2027-01-01T16:30:15.123Z'
assert.equal(recentFileTsv([special]), header + '\n' + specialLine + '\n')
for (const name of ['=1+1', ' +42', '-1', '@test', '＝2', '＋1', '－2', '＠test']) {
  const fields = recentFileTsv([{ ...special, path: '/virtual/' + name }]).split('\n')[1].split('\t')
  assert.deepEqual(fields.slice(0, 2), ["'" + name, '/virtual/' + name])
}

const now = new Date(2027, 2, 14, 12).getTime()
const at = (days, hour) => new Date(2027, 2, 14 - days, hour, 15, 0, 321).getTime()
// Each extra row rules out skipping one of the active filters.
const paths = [
  '/virtual/Inbox/Report10.PDF', '/virtual/Inbox/Report2.pdf', '/virtual/Inbox/Report1.pdf',
  '/virtual/Report/Memo.pdf', '/virtual/Inbox/Report3.md', '/virtual/Inbox/Report4.pdf',
  '/virtual/Inbox/Report5.pdf', '/virtual/Inbox/Report6.pdf',
]
const rows = Object.freeze(paths.map((path, i) => Object.freeze({
  path, openCount: [2, 8, 5, 1, 3, 4, 7, 6][i], lastOpened: at([0, 0, 1, 2, 3, 4, 7, 6][i], 11 - i),
})))
const metadata = paths.map((path, i) => ({
  path, size: [9, 1, 4, 3, 2, 12, 5, 3][i] * megabyte, mtime: at(i === 7 ? 1 : 0, 7) / 1000,
})).reverse()
const labels = {
  en: ['Copy TSV list', 'No recent files to copy or download.', 'TSV list copied (3 files).', 'Could not copy the TSV list. Check clipboard access.'],
  zh: ['复制 TSV 清单', '暂无可复制或下载的最近文件。', '已复制 TSV 清单（3 个文件）。', '无法复制 TSV 清单，请检查剪贴板权限。'],
  'zh-TW': ['複製 TSV 清單', '目前沒有可複製或下載的最近檔案。', '已複製 TSV 清單（3 個檔案）。', '無法複製 TSV 清單，請檢查剪貼簿權限。'],
}

const storage = new Map(), writes = [], copies = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: key => writes.push(key) }
let pending
const clipboard = { writeText(text) { copies.push(text); return pending?.promise ?? Promise.resolve() } }
let accesses = 0, availableClipboard = clipboard
Object.defineProperty(globalThis, 'navigator', { value: { get clipboard() { accesses++; return availableClipboard } } })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const browser = fixture.captureFileDownloads()
const names = new Set()
const click = button => button.onclick({ stopPropagation() {} })
const choose = (field, value) => { field.value = value; field.onchange() }
const settle = () => new Promise(resolve => setImmediate(resolve))

async function checkDownload(count) {
  const download = fixture.modal.querySelector('#recent-files-download-tsv')
  const status = fixture.modal.querySelector('#recent-files-copy-status')
  const reads = accesses, before = browser.downloads.length
  assert.equal(download.disabled, false)
  await click(download)
  assert.equal(accesses, reads)
  assert.equal(browser.links.size, 0)
  assert.equal(browser.downloads.length, before + 1)
  const { name, blob } = browser.downloads.at(-1)
  assert.match(name, /^lumen-recent-files-\d+-\d+\.tsv$/)
  assert.ok(!names.has(name))
  names.add(name)
  assert.equal(blob.type, 'text/tab-separated-values;charset=utf-8')
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), Buffer.from(copies.at(-1)))
  assert.equal(status.textContent, T.recent_files_tsv_download_started(count))
  assert.deepEqual(writes, [])
}

// Exercise the preview bridge before substituting deferred reads. The most
// recent copy of a path wins and one older path falls outside the 50-row cap.
async function checkPreview() {
  const key = 'lumen.preview.recent_files'
  const older = Array.from({ length: 50 }, (_, i) => ({
    path: '/virtual/file' + i, openCount: 1, lastOpened: special.lastOpened - i - 1,
  }))
  storage.set(key, JSON.stringify([...older, { ...special, openCount: 1, lastOpened: 1 }, special]))
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await settle()
  const button = fixture.modal.querySelector('#recent-files-copy-tsv')
  await click(button)
  const lines = copies.at(-1).split('\n')
  assert.deepEqual(lines.slice(0, 2), [header, specialLine])
  assert.deepEqual(lines.slice(2, -1).map(line => line.split('\t')[1]), older.slice(0, 49).map(row => row.path))
  assert.equal(fixture.modal.querySelector('#recent-files-copy-status').textContent, T.recent_files_tsv_copied(50))
  await checkDownload(50)
  assert.deepEqual(writes, [])
  ui.fileListDialog.close()
  storage.clear()
}

function delayedCopy(button) {
  const gate = Promise.withResolvers()
  pending = gate
  const done = click(button)
  pending = undefined
  return { ...gate, done }
}

async function exercise(locale, [label, empty, copied, failure]) {
  setLanguage(locale)
  if (locale !== 'zh-TW') {
    const readme = readFileSync(new URL(locale === 'en' ? '../README.md' : '../README.zh-CN.md', import.meta.url), 'utf8')
    for (const term of [label, ...header.split('\t')]) assert.ok(readme.includes(term), term)
  }
  const initial = Promise.withResolvers()
  api.recentFiles = () => initial.promise
  api.fileListMetadata = async () => metadata
  api.checkRecentPaths = async files => files.map(() => 'present')
  const trigger = ui.searchHistoryView().querySelector('.recent-files-trigger')
  click(trigger)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const input = get('file-list-filter'), list = modal.querySelector('.recent-files-list')
  const button = get('recent-files-copy-tsv'), status = get('recent-files-copy-status')
  const download = get('recent-files-download-tsv')
  const json = get('recent-files-copy-json'), markdown = get('recent-files-copy-markdown')
  const tabs = () => modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')
  const query = value => { input.value = value; input.oninput() }
  const sort = order => click(modal.querySelector('[data-order="' + order + '"]'))
  assert.ok(modal.html.includes('id="recent-files-copy-tsv" aria-describedby="recent-files-copy-status" disabled>' + label))
  assert.ok(modal.html.includes('id="recent-files-download-tsv" aria-describedby="recent-files-copy-status" disabled>' + T.recent_files_download_tsv))
  assert.match(modal.html, /id="recent-files-copy-status" aria-live="polite" aria-atomic="true"/)

  async function noExport(reason, feedback = empty) {
    assert.ok(list.innerHTML.includes(reason), reason)
    assert.ok(button.disabled && !tabs().includes(button))
    assert.ok(download.disabled && !tabs().includes(download))
    const count = copies.length, attempts = browser.urls.length, reads = accesses
    await click(button)
    await click(download)
    assert.equal(browser.urls.length, attempts)
    assert.equal(accesses, reads)
    assert.equal(copies.length, count)
    assert.equal(status.textContent, feedback)
  }
  async function check(indices) {
    const shown = Array.from(list.innerHTML.matchAll(/<code>([^<]+)<\/code>/g), match => match[1])
    assert.deepEqual(shown, indices.map(i => paths[i]))
    const count = copies.length, active = document.activeElement
    assert.equal(button.disabled, false)
    await click(button)
    assert.equal(copies.length, count + 1)
    const lines = copies.at(-1).split('\n')
    assert.equal(lines.shift(), header)
    assert.equal(lines.pop(), '')
    assert.deepEqual(lines.map(line => line.split('\t')), indices.map((i, j) => [
      shown[j].split('/').pop(), shown[j], String(rows[i].openCount), new Date(rows[i].lastOpened).toISOString(),
    ]))
    assert.equal(status.textContent, indices.length === 3 ? copied : T.recent_files_tsv_copied(indices.length))
    assert.equal(document.activeElement, active)
  }

  await noExport(T.recent_files_loading, '')
  initial.resolve(rows.toReversed())
  await settle()
  mock.timers.tick(0)
  const downloadJson = get('recent-files-download-json')
  assert.equal(tabs()[tabs().indexOf(json) + 1], downloadJson)
  assert.equal(tabs()[tabs().indexOf(downloadJson) + 1], button)
  assert.equal(tabs()[tabs().indexOf(button) + 1], download)
  assert.equal(tabs()[tabs().indexOf(download) + 1], get('recent-files-copy-csv'))
  button.focus()
  await check([0, 1, 2, 3, 4, 5, 7, 6])
  await checkDownload(8)
  const details = get('recent-files-markdown-details')
  details.checked = true
  details.onchange()
  await checkDownload(8)
  query('REPORT')
  choose(get('recent-files-scope'), 'name')
  choose(get('recent-files-extension'), '.pdf')
  choose(get('file-list-size'), 'one_to_10mb')
  choose(get('file-list-modified'), 'today')
  choose(get('recent-files-time'), 'last_7_days')
  await check([0, 1, 2])
  await checkDownload(3)
  sort('frequent')
  await check([1, 2, 0])
  await checkDownload(3)
  sort('size')
  await check([0, 2, 1])
  await checkDownload(3)
  sort('name')
  await check([2, 1, 0])
  await checkDownload(3)
  click(get('recent-files-group-date'))
  await check([1, 0, 2])
  await checkDownload(3)
  sort('size')
  await check([0, 1, 2])
  await checkDownload(3)

  // A loading size sort cannot export pre-refresh rows. Ignore stale metadata.
  const oldMetadata = Promise.withResolvers()
  api.fileListMetadata = () => oldMetadata.promise
  const loading = ui.fileListDialog.refreshMetadata(true)
  await noExport(T.file_collections_loading, '')
  assert.equal(document.activeElement, input)
  api.fileListMetadata = async () => metadata
  await ui.fileListDialog.refreshMetadata()
  await check([0, 1, 2])
  oldMetadata.resolve([])
  await loading
  assert.equal(status.textContent, copied)

  // Only the latest click may report success or failure, even across formats.
  const first = delayedCopy(button), second = delayedCopy(button)
  assert.equal(status.textContent, '')
  second.reject(new Error('clipboard denied'))
  await second.done
  assert.equal(status.textContent, failure)
  first.resolve()
  await first.done
  assert.equal(status.textContent, failure)
  const retry = delayedCopy(button)
  await check([0, 1, 2])
  retry.reject(new Error('superseded'))
  await retry.done
  assert.equal(status.textContent, copied)
  const oldTsv = delayedCopy(button)
  await click(json)
  oldTsv.resolve()
  await oldTsv.done
  assert.equal(status.textContent, T.recent_files_json_copied(3))
  const oldMarkdown = delayedCopy(markdown)
  await check([0, 1, 2])
  oldMarkdown.reject(new Error('superseded'))
  await oldMarkdown.done
  assert.equal(status.textContent, copied)

  const oldSort = delayedCopy(button)
  sort('name')
  oldSort.resolve()
  await oldSort.done
  assert.equal(status.textContent, '')
  const oldQuery = delayedCopy(button)
  query('absent')
  oldQuery.reject(new Error('old filter'))
  await oldQuery.done
  await noExport(T.recent_files_time_empty(T.recent_files_time.last_7_days), T.recent_files_copy_no_matches)
  query('report2')
  await check([1])
  if (locale === 'en') assert.equal(status.textContent, 'TSV list copied (1 file).')
  availableClipboard = undefined
  try {
    await checkDownload(1)
    browser.rejectDownload = true
    await click(download)
    assert.equal(status.textContent, T.recent_files_tsv_download_failed)
    assert.equal(browser.links.size, 0)
    await click(button)
    assert.equal(status.textContent, failure)
  } finally {
    browser.rejectDownload = false
    availableClipboard = clipboard
  }

  // A fresh history read can change count/time even with the same path.
  const oldHistory = delayedCopy(button)
  api.recentFiles = async () => [{ ...rows[1], openCount: 22, lastOpened: now }]
  await ui.fileListDialog.recentChanged()
  oldHistory.resolve()
  await oldHistory.done
  assert.equal(status.textContent, '')
  await click(button)
  assert.equal(copies.at(-1), header + '\nReport2.pdf\t' + paths[1] + '\t22\t' + new Date(now).toISOString() + '\n')
  await checkDownload(1)

  const closing = delayedCopy(button)
  ui.fileListDialog.close()
  api.recentFiles = async () => []
  click(trigger)
  await settle()
  const fresh = fixture.modal, disabled = fresh.querySelector('#recent-files-copy-tsv')
  assert.ok(disabled.disabled && fresh.querySelector('.recent-files-list').innerHTML.includes(T.recent_files_empty))
  const before = copies.length, attempts = browser.urls.length
  const emptyDownload = fresh.querySelector('#recent-files-download-tsv')
  assert.equal(emptyDownload.disabled, true)
  await click(emptyDownload)
  await click(download)
  assert.equal(browser.urls.length, attempts)
  await click(disabled)
  await click(button)
  closing.resolve()
  await closing.done
  assert.equal(copies.length, before)
  assert.equal(status.textContent, '')
  assert.equal(fresh.querySelector('#recent-files-copy-status').textContent, empty)
  ui.fileListDialog.close()
  assert.deepEqual(writes, [])
}

mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
try {
  await checkPreview()
  for (const [locale, terms] of Object.entries(labels)) await exercise(locale, terms)
  click(ui.searchHistoryView().querySelector('.favorites-trigger'))
  await settle()
  assert.ok(!fixture.modal.html.includes('recent-files-copy-tsv'))
  assert.doesNotMatch(fixture.modal.html, /recent-files-download-(json|tsv)/)
  mock.timers.tick(1000)
  for (const url of browser.urls) assert.equal(resolveObjectURL(url), undefined)
} finally {
  ui.fileListDialog?.close()
  mock.timers.reset()
}
console.log('Recent TSV OK — copy and download bytes, 50-row cap, stacked filters, grouped order, empty guards, cleanup and 3 locales')
