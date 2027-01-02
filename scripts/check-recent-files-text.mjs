// Exercise the real dialog with synthetic history, metadata, storage and clipboard.
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { mock } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { recentFileText } from '../app/ui/recent-file-transfer.js'

assert.equal(LANG, 'en')
assert.equal(recentFileText([]), '')
const special = {
  path: '/virtual/Tab\tFolder/=報告 "A" & <b>\\n\r\n\u0085\u2028\u2029.txt',
  openCount: 1, lastOpened: Date.parse('2027-01-01T16:30:15.123Z'),
}
const escaped = '=報告 "A" & <b>\\\\n\\r\\n\\u0085\\u2028\\u2029.txt'
assert.equal(recentFileText([special]),
  escaped + ' — /virtual/Tab\\tFolder/' + escaped + ' · Opened once · 2027-01-01T16:30:15.123Z')

const now = new Date(2027, 0, 31, 12)
const rows = [
  { path: '/virtual/Work/B.pdf', openCount: 2, lastOpened: new Date(2027, 0, 31, 11).getTime() },
  { path: '/virtual/Work/A.pdf', openCount: 7, lastOpened: new Date(2027, 0, 30, 10).getTime() },
  { path: '/virtual/Other/A.pdf', openCount: 4, lastOpened: new Date(2027, 0, 30, 9).getTime() },
  special,
]
const labels = {
  en: ['Copy plain text list', 'Opened once', 'No recent files to copy or download.', 'No files match the current filters.'],
  zh: ['复制纯文本清单', '打开 1 次', '暂无可复制或下载的最近文件。', '没有符合当前筛选条件的文件。'],
  'zh-TW': ['複製純文字清單', '開啟 1 次', '目前沒有可複製或下載的最近檔案。', '沒有符合目前篩選條件的檔案。'],
}
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
const writes = [], copies = []
globalThis.localStorage = { getItem: () => null, setItem: key => writes.push(key) }
let clipboardAccesses = 0, pending
const clipboard = { writeText(text) { copies.push(text); return pending?.promise } }
Object.defineProperty(globalThis, 'navigator', { value: {
  get clipboard() { clipboardAccesses++; return clipboard },
} })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui, visibleFilePaths } = fixture
const browser = fixture.captureFileDownloads()
const { links, urls, downloads } = browser, names = new Set()
api.checkRecentPaths = async files => files.map(() => 'present')
api.fileListMetadata = async () => rows.map(({ path }, i) => ({ path, size: [8, 5, 9, 2][i] }))
const click = button => button.onclick({ stopPropagation() {} })

async function exercise(locale, [label, once, empty, noMatches]) {
  setLanguage(locale)
  const trigger = ui.searchHistoryView().querySelector('.recent-files-trigger')
  const get = id => fixture.modal.querySelector('#' + id)
  api.recentFiles = async () => rows.toReversed()
  click(trigger)
  await wait(0)
  const { modal } = fixture
  const list = modal.querySelector('.recent-files-list')
  const copy = get('recent-files-copy-text'), status = get('recent-files-copy-status')
  const download = get('recent-files-download-text')
  const input = get('file-list-filter')
  const search = value => { input.value = value; input.oninput() }
  const order = key => click(modal.querySelector('[data-order="' + key + '"]'))
  assert.ok(modal.html.includes('id="recent-files-copy-text" aria-describedby="recent-files-copy-status" disabled>' + label))
  assert.ok(modal.html.includes('id="recent-files-download-text" aria-describedby="recent-files-copy-status" disabled>' + T.recent_files_download_text))
  const tabs = modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')
  assert.equal(tabs[tabs.indexOf(get('recent-files-download-csv')) + 1], copy)
  assert.equal(tabs[tabs.indexOf(copy) + 1], download)

  async function check(indices) {
    const visible = visibleFilePaths(list)
    assert.deepEqual(visible, indices.map(i => rows[i].path))
    assert.equal(copy.disabled, false)
    const before = copies.length
    await click(copy)
    assert.equal(copies.length, before + 1)
    const lines = copies.at(-1).split('\n')
    assert.equal(lines.length, visible.length)
    for (const [i, path] of visible.entries()) {
      const row = rows.find(file => file.path === path)
      const prefix = row === special ? escaped + ' — /virtual/Tab\\tFolder/' + escaped + ' · ' + once
        : path.split('/').at(-1) + ' — ' + path + ' · ' + T.recent_files_count(String(row.openCount))
      assert.equal(lines[i], prefix + ' · ' + new Date(row.lastOpened).toISOString())
    }
    assert.equal(status.textContent, T.recent_files_text_copied(visible.length))
    assert.equal(get('file-list-count').textContent, T.file_list_count(String(visible.length), '4'))
    if (locale === 'en' && visible.length === 1) assert.equal(status.textContent, 'Plain text list copied (1 file).')

    const accesses = clipboardAccesses, saved = downloads.length
    assert.equal(download.disabled, false)
    await click(download)
    assert.equal(clipboardAccesses, accesses)
    assert.equal(copies.length, before + 1)
    assert.equal(downloads.length, saved + 1)
    const { name, blob } = downloads.at(-1)
    assert.match(name, /^lumen-recent-files-\d+-\d+\.txt$/)
    assert.ok(!names.has(name), 'unique filenames even within the same millisecond')
    names.add(name)
    assert.equal(blob.type, 'text/plain;charset=utf-8')
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), Buffer.from(copies.at(-1), 'utf8'))
    assert.equal(links.size, 0)
    assert.equal(status.textContent, T.recent_files_text_download_started(visible.length))
  }
  async function checkDisabled(message, total) {
    const accesses = clipboardAccesses, before = copies.length, saved = urls.length
    assert.equal(get('file-list-count').textContent, T.file_list_count('0', total))
    assert.equal(get('recent-files-copy-text').disabled, true)
    assert.equal(get('recent-files-download-text').disabled, true)
    await click(get('recent-files-copy-text'))
    await click(get('recent-files-download-text'))
    assert.equal(get('recent-files-copy-status').textContent, message)
    assert.equal(urls.length, saved)
    assert.equal(clipboardAccesses, accesses)
    assert.equal(copies.length, before)
  }

  await check([0, 1, 2, 3])
  order('frequent')
  await check([1, 2, 0, 3])
  search('Work')
  await check([1, 0])
  order('name')
  await check([1, 0])
  click(get('recent-files-group-date'))
  assert.match(list.innerHTML, /class="recent-file-group"/)
  await check([0, 1])
  click(get('recent-files-group-date'))
  order('size')
  await check([0, 1])

  const countFilter = get('recent-files-open-count')
  const filterCount = value => { countFilter.value = value; countFilter.onchange() }
  filterCount('five_plus')
  await check([1])
  filterCount('once')
  await checkDisabled(noMatches, '4')
  filterCount('all')
  await check([0, 1])

  pending = Promise.withResolvers()
  const previous = click(copy)
  copy.focus()
  search('no-result')
  assert.equal(document.activeElement, input)
  assert.deepEqual(visibleFilePaths(list), [])
  await checkDisabled(noMatches, '4')
  pending.resolve()
  await previous
  assert.equal(status.textContent, noMatches)

  search('B.pdf')
  pending = Promise.withResolvers()
  const denied = click(copy)
  pending.reject(new Error('synthetic clipboard failure'))
  await denied
  assert.equal(status.textContent, T.recent_files_text_copy_failed)
  pending = null
  await check([0])
  const accesses = clipboardAccesses, saved = downloads.length
  browser.rejectDownload = true
  await click(download)
  browser.rejectDownload = false
  assert.equal(status.textContent, T.recent_files_text_download_failed)
  assert.equal(clipboardAccesses, accesses)
  assert.equal(downloads.length, saved)
  assert.equal(links.size, 0)
  ui.fileListDialog.close()

  api.recentFiles = async () => []
  click(trigger)
  await wait(0)
  await checkDisabled(empty, '0')
  ui.fileListDialog.close()
  assert.deepEqual(writes, [])
}

// Apply the history cap before ranking by open count. The two oldest retained
// files tie for first place, so their relative order must still follow recency.
async function checkHistoryLimit() {
  setLanguage('en')
  const history = Array.from({ length: 51 }, (_, i) => ({
    path: `/virtual/Limit/${i}.txt`,
    openCount: i === 50 ? 999 : i >= 48 ? 7 : 1,
    lastOpened: now.getTime() - i * 1000,
  }))
  api.recentFiles = async () => history.toReversed()
  api.fileListMetadata = async () => []
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list')
  const status = get('recent-files-copy-status')
  async function verify(expected) {
    assert.deepEqual(visibleFilePaths(list), expected.map(row => row.path))
    assert.equal(get('file-list-count').textContent, T.file_list_count('50', '50'))
    const text = expected.map(({ path, openCount, lastOpened }) => {
      const count = openCount === 7 ? 'Opened 7 times' : 'Opened once'
      return `${path.split('/').at(-1)} — ${path} · ${count} · ${new Date(lastOpened).toISOString()}`
    }).join('\n')
    const before = copies.length, saved = downloads.length
    await click(get('recent-files-copy-text'))
    assert.equal(copies.length, before + 1)
    assert.equal(copies.at(-1), text)
    assert.equal(status.textContent, 'Plain text list copied (50 files).')
    const accesses = clipboardAccesses
    await click(get('recent-files-download-text'))
    assert.equal(clipboardAccesses, accesses)
    assert.equal(downloads.length, saved + 1)
    assert.deepEqual(Buffer.from(await downloads.at(-1).blob.arrayBuffer()), Buffer.from(text))
    assert.equal(status.textContent, 'TXT download started (50 files).')
  }
  await verify(history.slice(0, 50))
  click(modal.querySelector('[data-order="frequent"]'))
  await verify([history[48], history[49], ...history.slice(0, 48)])
  assert.deepEqual(writes, [])
  ui.fileListDialog.close()
  console.log('Recent TXT limit OK — 51 inputs, 50 visible, highest count excluded, ties retain recency in both exports')
}

try {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now.getTime() })
  for (const [locale, terms] of Object.entries(labels)) await exercise(locale, terms)
  await checkHistoryLimit()
  mock.timers.tick(1000)
  for (const url of urls) assert.equal(resolveObjectURL(url), undefined)
} finally {
  ui.fileListDialog?.close()
  mock.timers.reset()
}
console.log('Recent plain text OK — 3 locales, 4 orders, grouping, filters, single lines, exact TXT bytes, unique names, failure and empty states, no clipboard access during downloads')
