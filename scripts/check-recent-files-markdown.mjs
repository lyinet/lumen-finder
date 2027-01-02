// Synthetic preview only. No real paths, system clipboard or desktop window.
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { mock } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { largeBytes } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { recentFileMarkdown } from '../app/ui/recent-file-transfer.js'
import { markdownFileList } from '../app/ui/result-selection.js'

assert.equal(LANG, 'en')
assert.equal(markdownFileList([]), '')
assert.equal(recentFileMarkdown([]), '')
assert.equal(recentFileMarkdown([], true), '')
const once = { openCount: 1, lastOpened: Date.parse('2027-01-01T00:00:00.123Z') }
const suffix = ' · Opened once · `2027-01-01T00:00:00.123Z`'
// Cover every ASCII punctuation mark in both fields, including a trailing backslash.
for (let code = 33; code <= 126; code++) {
  const c = String.fromCharCode(code)
  if (/[a-zA-Z0-9/]/.test(c)) continue
  const escaped = c === '&' ? '&amp;' : '\\' + c
  const files = [{ ...once, path: `/v${c}/x${c}` }]
  const item = `- x${escaped} — /v${escaped}/x${escaped}`
  assert.equal(markdownFileList(files), item)
  assert.equal(recentFileMarkdown(files), item)
  assert.equal(recentFileMarkdown(files, true), item + suffix)
}
const tricky = '    ![a](b) <em> &lt; \\`x`\t\r\n- a\rb\nc\u0085d\u2028e\u2029f\v\f\u001c\u001d\u001e '
const safe = '\\!\\[a\\]\\(b\\) \\<em\\> &amp;lt\\; \\\\\\`x\\`&#9;<br>\\- a<br>b<br>c<br>d<br>e<br>f<br><br><br><br><br>&#32;'
assert.equal(markdownFileList([{ path: '/virtual/' + tricky }, { path: '/virtual/a\\nb' }]),
  '- ' + '&#32;'.repeat(4) + safe + ' — /virtual/    ' + safe + '\n- a\\\\nb — /virtual/a\\\\nb')

assert.equal(recentFileMarkdown([{ ...once, path: '/virtual/' + tricky }], true),
  '- ' + '&#32;'.repeat(4) + safe + ' — /virtual/    ' + safe + suffix)

const storage = new Map(), recent = 'lumen.preview.recent_files', copies = [], writes = []
let pending, opened
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) { writes.push(key); storage.set(key, String(value)) },
}
let clipboardAccesses = 0
const clipboard = { writeText(text) { copies.push(text); return pending } }
Object.defineProperty(globalThis, 'navigator', { value: {
  get clipboard() { clipboardAccesses++; return clipboard },
} })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const browser = fixture.captureFileDownloads()
const names = new Set()
const now = new Date(2026, 5, 30, 12).getTime()
const paths = [
  '/virtual/Work/A/Report.md', '/virtual/Work/B/Report.md', '/virtual/Home/Report.md',
  '/virtual/Work/icon.png', '/virtual/Work/small.txt', '/virtual/Work/old.pdf',
  '/virtual/Work/資料 [x]/Cafe\u0301 & A_1.md',
]
const records = paths.map((path, i) => ({ path, lastOpened: now - i * 86400000, openCount: [2, 5, 8, 3, 1, 4, 5][i] }))
const metadata = paths.map((path, i) => ({
  path, size: i === 4 ? largeBytes - 1 : largeBytes + 1, mtime: now / 1000 - (i === 5 ? 86400 : 0),
}))
api.fileListMetadata = async () => metadata
api.open = async path => { opened = path; return true }
const a = '- Report\\.md — /virtual/Work/A/Report\\.md'
const b = '- Report\\.md — /virtual/Work/B/Report\\.md'
const c = '- Cafe\u0301 &amp; A\\_1\\.md — /virtual/Work/資料 \\[x\\]/Cafe\u0301 &amp; A\\_1\\.md'
const click = button => button.onclick({ stopPropagation() {} })
const labels = {
  en: ['Copy Markdown list', 'No recent files to copy or download.', 'Markdown list copied (3 files).', 'Could not copy the list. Check clipboard access.'],
  zh: ['复制 Markdown 清单', '暂无可复制或下载的最近文件。', '已复制 Markdown 清单（3 个文件）。', '无法复制清单，请检查剪贴板权限。'],
  'zh-TW': ['複製 Markdown 清單', '目前沒有可複製或下載的最近檔案。', '已複製 Markdown 清單（3 個檔案）。', '無法複製清單，請檢查剪貼簿權限。'],
}

async function exercise(locale, [label, empty, copied, failure]) {
  setLanguage(locale)
  storage.set(recent, JSON.stringify(records.toReversed()))
  const before = new Map(storage)
  const trigger = ui.searchHistoryView().querySelector('.recent-files-trigger')
  click(trigger)
  await wait(0)
  mock.timers.tick(0) // Let trapFocus run while keeping the download clock fixed.
  const { modal } = fixture
  const input = modal.querySelector('#file-list-filter'), list = modal.querySelector('.recent-files-list')
  const button = modal.querySelector('#recent-files-copy-markdown'), status = modal.querySelector('#recent-files-copy-status')
  const details = modal.querySelector('#recent-files-markdown-details')
  const download = modal.querySelector('#recent-files-download-markdown')
  const detailed = (line, i) => {
    const { openCount: n, lastOpened } = records[i]
    const count = { en: `Opened ${n} times`, zh: `打开 ${n} 次`, 'zh-TW': `開啟 ${n} 次` }[locale]
    return line + ' · ' + count + ' · `' + new Date(lastOpened).toISOString() + '`'
  }
  function includeDetails(checked) {
    assert.equal(details.disabled, false)
    const count = copies.length
    details.checked = checked
    details.onchange()
    assert.equal(status.textContent, '')
    assert.equal(copies.length, count)
  }
  const [byDate, byCount] = modal.querySelectorAll('[data-order]')
  const tabs = () => modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')
  function filter(value) { input.value = value; input.oninput() }
  function select(key, value) {
    const picker = modal.querySelector('#file-list-' + key)
    picker.value = value
    picker.onchange()
  }
  async function disabled(message) {
    assert.equal(button.disabled, true)
    assert.equal(download.disabled, true)
    assert.ok(!tabs().includes(download))
    assert.equal(details.disabled, true)
    assert.ok(!tabs().includes(details))
    assert.ok(!tabs().includes(button))
    assert.equal(status.textContent, message)
    const count = copies.length, accesses = clipboardAccesses, urls = browser.urls.length
    await click(button)
    await click(download)
    assert.equal(copies.length, count)
    assert.equal(clipboardAccesses, accesses)
    assert.equal(browser.urls.length, urls)
    assert.equal(status.textContent, message)
  }
  async function downloadCopy() {
    const active = document.activeElement, before = browser.downloads.length, accesses = clipboardAccesses
    const html = list.innerHTML, count = fixture.visibleFilePaths(list).length
    assert.equal(download.disabled, false)
    assert.equal(copies.at(-1).split('\n').length, count)
    await click(download)
    assert.equal(clipboardAccesses, accesses)
    assert.equal(browser.downloads.length, before + 1)
    const { name, blob } = browser.downloads.at(-1)
    assert.match(name, /^lumen-recent-files-\d+-\d+\.md$/)
    assert.ok(!names.has(name), 'each download gets a unique name even with a frozen clock')
    names.add(name)
    assert.equal(blob.type, 'text/markdown;charset=utf-8')
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), Buffer.from(copies.at(-1), 'utf8'))
    assert.equal(browser.links.size, 0)
    assert.equal(status.textContent, T.recent_files_markdown_download_started(count))
    assert.equal(document.activeElement, active)
    assert.equal(list.innerHTML, html)
  }
  async function copy(...lines) {
    const html = list.innerHTML, count = copies.length, active = document.activeElement
    assert.equal(button.disabled, false)
    await click(button)
    assert.equal(copies.length, count + 1)
    assert.equal(copies.at(-1), lines.join('\n'))
    assert.equal(status.textContent, details.checked ? T.recent_files_markdown_details_copied(lines.length) : T.file_list_copied(lines.length))
    assert.ok(status.textContent.includes(String(lines.length)))
    assert.equal(list.innerHTML, html)
    assert.equal(document.activeElement, active)
  }
  assert.ok(modal.html.includes('id="recent-files-copy-markdown" aria-describedby="recent-files-copy-status" disabled>' + label))
  assert.ok(modal.html.includes('id="recent-files-download-markdown" aria-describedby="recent-files-copy-status" disabled>' + T.recent_files_download_markdown))
  assert.ok(modal.html.includes('type="checkbox" id="recent-files-markdown-details" aria-describedby="recent-files-copy-status" disabled>' + T.recent_files_markdown_details))
  assert.ok(modal.html.includes('role="group" aria-label="' + T.recent_files_markdown_group + '"'))
  assert.ok(!details.checked)
  assert.match(modal.html, /id="recent-files-copy-status" aria-live="polite" aria-atomic="true"/)
  assert.ok(!modal.html.includes('id="favorites-copy-markdown"'))
  assert.equal(document.activeElement, input)
  const bySize = modal.querySelector('[data-order="size"]')
  assert.equal(tabs()[tabs().indexOf(bySize) + 1], button)
  assert.equal(tabs()[tabs().indexOf(button) + 1], download)
  assert.equal(tabs()[tabs().indexOf(download) + 1], details)
  const clear = modal.querySelector('#recent-files-clear')
  await click(clear)
  assert.ok(clear.classList.contains('armed'))
  await click(button)
  assert.ok(!clear.classList.contains('armed'))
  assert.equal(copies.at(-1).split('\n').length, paths.length)
  await downloadCopy()

  // Each filter excludes a different record. Two matches have identical names.
  filter('wOrK/')
  select('collection', 'document')
  select('size', 'over_100mb')
  select('modified', 'today')
  assert.equal(list.innerHTML.match(/class="recent-file-group"/g).length, 3)
  await copy(a, b, c)
  assert.equal(status.textContent, copied)
  await downloadCopy()
  includeDetails(true)
  assert.deepEqual(fixture.visibleFilePaths(list), [paths[0], paths[1], paths[6]])
  await copy(detailed(a, 0), detailed(b, 1), detailed(c, 6))
  await downloadCopy()
  click(byCount)
  assert.equal(status.textContent, '')
  assert.doesNotMatch(list.innerHTML, /recent-file-group/)
  button.focus()
  assert.deepEqual(fixture.visibleFilePaths(list), [paths[1], paths[6], paths[0]])
  await copy(detailed(b, 1), detailed(c, 6), detailed(a, 0))
  await downloadCopy()
  const slow = Promise.withResolvers()
  pending = slow.promise
  const changing = click(button)
  includeDetails(false)
  slow.reject(new Error('superseded details'))
  await changing
  pending = undefined
  assert.equal(status.textContent, '')
  await copy(b, c, a)
  await downloadCopy()
  // Markdown preferences must not hide a pending or completed plain text copy.
  const textCopy = Promise.withResolvers()
  pending = textCopy.promise
  const copyingText = click(modal.querySelector('#recent-files-copy-text'))
  includeDetails(true)
  textCopy.resolve()
  await copyingText
  pending = undefined
  assert.equal(status.textContent, T.recent_files_text_copied(3))
  details.checked = false
  details.onchange()
  assert.equal(status.textContent, T.recent_files_text_copied(3))
  assert.equal(byCount.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(storage, before)

  // Refreshing required metadata hides all rows temporarily, without a false empty hint.
  const batch = Promise.withResolvers()
  api.fileListMetadata = () => batch.promise
  const refresh = ui.fileListDialog.refreshMetadata(true)
  await disabled('')
  assert.equal(document.activeElement, input)
  batch.resolve(metadata)
  await refresh
  api.fileListMetadata = async () => metadata
  await copy(b, c, a)
  opened = null
  const target = list.querySelector('[data-i="1"] [data-a="open"]')
  target.dataset.a = 'open'
  target.closest = selector => selector === '[data-a]' ? target : { dataset: { i: '1' } }
  await list.onclick({ target })
  assert.equal(opened, paths[6])

  const delayed = Promise.withResolvers()
  pending = delayed.promise
  const copying = click(button)
  assert.equal(copies.at(-1), [b, c, a].join('\n'))
  filter('no such file')
  delayed.resolve()
  await copying
  await disabled(T.recent_files_copy_no_matches)
  assert.ok(list.innerHTML.includes(T.file_collections_empty([T.file_collections.document,
    T.file_collections.today, T.file_collections.over_100mb].join(' · '))))
  filter('CAFÉ')
  click(byDate)
  includeDetails(true)
  await copy(detailed(c, 6))
  if (locale === 'en') assert.equal(status.textContent, 'Detailed Markdown list copied (1 file).')
  await downloadCopy()
  if (locale === 'en') assert.equal(status.textContent, 'Markdown download started (1 file).')
  const accesses = clipboardAccesses, beforeFailure = browser.downloads.length
  browser.rejectDownload = true
  await click(download)
  browser.rejectDownload = false
  assert.equal(status.textContent, T.recent_files_markdown_download_failed)
  assert.equal(browser.downloads.length, beforeFailure)
  assert.equal(browser.links.size, 0)
  assert.equal(clipboardAccesses, accesses)
  pending = Promise.reject(new Error('synthetic clipboard failure'))
  await click(button)
  assert.equal(status.textContent, failure)
  includeDetails(false)
  // A late failure must not replace the success of a newer copy in the same view.
  const retry = Promise.withResolvers()
  pending = retry.promise
  const earlier = click(button)
  pending = undefined
  await copy(c)
  retry.reject(new Error('superseded copy'))
  await earlier
  assert.equal(status.textContent, T.file_list_copied(1))
  if (locale === 'en') assert.equal(status.textContent, 'Markdown list copied (1 file).')
  assert.deepEqual(storage, before)

  const late = Promise.withResolvers()
  pending = late.promise
  const closing = click(button)
  assert.equal(status.textContent, '', 'clear the previous copy receipt while waiting')
  ui.fileListDialog.close()
  assert.equal(document.activeElement, trigger)
  late.reject(new Error('closed dialog'))
  await closing
  pending = undefined
  assert.equal(status.textContent, '', 'a late error must not update a closed dialog')
  storage.set(recent, '[]')
  click(trigger)
  await wait(0)
  mock.timers.tick(0)
  const fresh = fixture.modal
  assert.ok(fresh.querySelector('.recent-files-list').innerHTML.includes(T.recent_files_empty))
  assert.equal(fresh.querySelector('#recent-files-copy-status').textContent, empty)
  assert.equal(fresh.querySelector('#recent-files-copy-markdown').disabled, true)
  assert.equal(fresh.querySelector('#recent-files-markdown-details').disabled, true)
  assert.equal(fresh.querySelector('#recent-files-download-markdown').disabled, true)
  const count = copies.length, emptyAccesses = clipboardAccesses, emptyUrls = browser.urls.length
  await click(fresh.querySelector('#recent-files-copy-markdown'))
  await click(fresh.querySelector('#recent-files-download-markdown'))
  assert.equal(copies.length, count)
  assert.equal(clipboardAccesses, emptyAccesses)
  assert.equal(browser.urls.length, emptyUrls)
  assert.deepEqual(writes, [])
  assert.equal(document.activeElement, fresh.querySelector('#file-list-filter'))
  ui.fileListDialog.close()
}

// Apply the history limit before sorting, even if the excluded row is the most opened.
async function checkHistoryLimit() {
  setLanguage('en')
  const history = Array.from({ length: 51 }, (_, i) => ({
    path: '/virtual/F' + String(51 - i).padStart(2, '0'),
    lastOpened: now - (i < 25 ? 0 : 86400000) - i * 1000,
    openCount: i === 50 ? 999 : i >= 48 ? 7 : 1,
  }))
  api.recentFiles = async () => history.toReversed()
  api.fileListMetadata = async () => history.map(({ path }, i) => ({ path, size: 51 - i }))
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await wait(0)
  mock.timers.tick(0)
  const get = id => fixture.modal.querySelector('#' + id)
  const details = get('recent-files-markdown-details')
  details.checked = true
  details.onchange()
  const [recent, frequent, name, size] = fixture.modal.querySelectorAll('[data-order]')
  const list = fixture.modal.querySelector('.recent-files-list')
  const status = get('recent-files-copy-status')
  async function verify(order, rows) {
    if (order) click(order)
    assert.deepEqual(fixture.visibleFilePaths(list), rows.map(row => row.path))
    assert.equal(get('file-list-count').textContent, T.file_list_count('50', '50'))
    const expected = rows.map(({ path, openCount, lastOpened }) => {
      const count = openCount === 7 ? 'Opened 7 times' : 'Opened once'
      return '- ' + path.split('/').at(-1) + ' — ' + path + ' · ' + count + ' · `' + new Date(lastOpened).toISOString() + '`'
    }).join('\n')
    await click(get('recent-files-copy-markdown'))
    assert.equal(copies.at(-1), expected)
    assert.equal(status.textContent, 'Detailed Markdown list copied (50 files).')
    const accesses = clipboardAccesses, saved = browser.downloads.length
    await click(get('recent-files-download-markdown'))
    assert.equal(clipboardAccesses, accesses)
    assert.equal(browser.downloads.length, saved + 1)
    assert.deepEqual(Buffer.from(await browser.downloads.at(-1).blob.arrayBuffer()), Buffer.from(expected))
    assert.equal(status.textContent, 'Markdown download started (50 files).')
  }
  const visible = history.slice(0, 50)
  await verify(recent, visible)
  await verify(frequent, [history[48], history[49], ...history.slice(0, 48)])
  await verify(size, visible)

  // A background size refresh changes only the order. Keep ties in recency
  // order, zero bytes ahead of unknown sizes, and ignore a late copy result.
  const slow = Promise.withResolvers()
  pending = slow.promise
  const staleCopy = click(get('recent-files-copy-markdown'))
  pending = undefined
  const original = copies.at(-1)
  api.fileListMetadata = async () => [
    { path: history[49].path, size: 0 },
    { path: history[48].path, size: 100 },
    { path: history[47].path, size: 100 },
  ]
  await ui.fileListDialog.refreshMetadata()
  slow.resolve()
  await staleCopy
  assert.equal(status.textContent, '')
  // No button click here: the refresh itself must update the visible snapshot.
  await verify(null, [...visible.slice(47), ...visible.slice(0, 47)])
  assert.notEqual(copies.at(-1), original)

  await verify(name, visible.toReversed())
  click(get('recent-files-group-date'))
  await verify(name, [...visible.slice(0, 25).reverse(), ...visible.slice(25).reverse()])
  assert.deepEqual(writes, [])
  ui.fileListDialog.close()
}

mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
try {
  for (const [locale, messages] of Object.entries(labels)) await exercise(locale, messages)
  await checkHistoryLimit()
  mock.timers.tick(1000)
  for (const url of browser.urls) assert.equal(resolveObjectURL(url), undefined)
} finally {
  ui.fileListDialog?.close()
  mock.timers.reset()
}
console.log('Recent Markdown OK — compact and detailed lists, escaping, filters, same-count size refresh, empty and pending lists, clipboard races, identical MD bytes, unique names and 3 locales')
