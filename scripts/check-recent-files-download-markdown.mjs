// Exercise the actual desktop bridge using only synthetic history and an in-memory receiver.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const rows = [
  { path: '/virtual/Work/A.md', openCount: 1, lastOpened: 3123 },
  { path: '/virtual/Work/資料 [B]&\r\n.md', openCount: 9, lastOpened: 2000 },
  { path: '/virtual/Home/A.md', openCount: 3, lastOpened: 1000 },
]
const a = '- A\\.md — /virtual/Work/A\\.md'
const b = '- 資料 \\[B\\]&amp;<br>\\.md — /virtual/Work/資料 \\[B\\]&amp;<br>\\.md'
const saved = 'lumen-recent-files-2.md'
const calls = [], unexpected = []
let history, pending, clipboardAccesses = 0
async function invoke(command, args) {
  switch (command) {
    case 'recent_files': return history
    case 'file_list_metadata': return []
    case 'check_recent_paths': return args.expected.map(() => 'present')
    case 'download_recent_markdown':
      calls.push(args)
      return pending?.promise ?? saved
    default:
      unexpected.push(command)
      throw new Error(command)
  }
}
globalThis.window = { __TAURI__: { core: { invoke }, event: {} } }
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
Object.defineProperty(globalThis, 'navigator', { value: {
  get clipboard() { clipboardAccesses++; throw new Error('no clipboard') },
} })
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const get = id => fixture.modal.querySelector('#' + id)
const click = button => button.onclick({ stopPropagation() {} })
const open = () => click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
const order = name => click(fixture.modal.querySelector('[data-order="' + name + '"]'))
function detailed(checked) {
  const box = get('recent-files-markdown-details')
  box.checked = checked
  box.onchange()
}
async function disabled() {
  const download = get('recent-files-download-markdown')
  assert.equal(download.disabled, true)
  const count = calls.length
  await click(download)
  assert.equal(calls.length, count)
}

async function exercise(locale, label, once, nine, singular, noMatches) {
  setLanguage(locale)
  history = rows
  open()
  const download = get('recent-files-download-markdown'), status = get('recent-files-copy-status')
  const input = get('file-list-filter'), list = fixture.modal.querySelector('.recent-files-list')
  const search = value => { input.value = value; input.oninput() }
  assert.ok(fixture.modal.html.includes('id="recent-files-download-markdown" aria-describedby="recent-files-copy-status" disabled>' + label))
  await disabled()
  await settle()
  order('frequent')
  search('Work')
  assert.deepEqual(fixture.visibleFilePaths(list), [rows[1].path, rows[0].path])
  assert.equal(download.disabled, false)
  await click(download)
  assert.deepEqual(calls.at(-1), { markdown: b + '\n' + a })
  assert.equal(status.textContent, T.recent_files_markdown_downloaded(2, saved))
  assert.ok(status.textContent.includes(saved))

  const detailedA = a + ' · ' + once + ' · `1970-01-01T00:00:03.123Z`'
  const detailedB = b + ' · ' + nine + ' · `1970-01-01T00:00:02.000Z`'
  detailed(true)
  pending = Promise.withResolvers()
  const failed = click(download)
  assert.deepEqual(calls.at(-1), { markdown: detailedB + '\n' + detailedA })
  pending.reject(new Error('synthetic disk error'))
  await failed
  assert.equal(status.textContent, T.recent_files_markdown_download_failed)

  // Changing the option or the set of rows invalidates an older download's feedback.
  pending = Promise.withResolvers()
  const changed = click(download)
  detailed(false)
  pending.resolve(saved)
  await changed
  assert.equal(status.textContent, '')
  pending = Promise.withResolvers()
  const late = click(download)
  search('nothing-here')
  await disabled()
  assert.equal(status.textContent, noMatches)
  pending.reject(new Error('superseded download'))
  await late
  assert.equal(status.textContent, noMatches)
  pending = null
  search('Work/A.md')
  detailed(true)
  assert.equal(get('file-list-count').textContent, T.file_list_count('1', '3'))
  await click(download)
  assert.deepEqual(calls.at(-1), { markdown: detailedA })
  assert.ok(status.textContent.includes(singular))
  assert.equal(status.textContent, T.recent_files_markdown_downloaded(1, saved))
  ui.fileListDialog.close()

  history = []
  open()
  await settle()
  await disabled()
  assert.equal(get('recent-files-copy-status').textContent, T.recent_files_copy_empty)
  ui.fileListDialog.close()
}

try {
  await exercise('en', 'Download Markdown file', 'Opened once', 'Opened 9 times', '(1 file)', 'No files match the current filters.')
  await exercise('zh', '下载 Markdown 文件', '打开 1 次', '打开 9 次', '1 个文件', '没有符合当前筛选条件的文件。')
  await exercise('zh-TW', '下載 Markdown 檔案', '開啟 1 次', '開啟 9 次', '1 個檔案', '沒有符合目前篩選條件的檔案。')
  assert.equal(calls.length, 15)
  assert.equal(clipboardAccesses, 0)
  assert.deepEqual(unexpected, [])
} finally {
  ui.fileListDialog?.close()
}
console.log('Recent Markdown desktop OK — exact payloads, no clipboard, loading, failures, late completions, empty lists and 3 locales')
