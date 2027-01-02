// Real dialog and bridge, synthetic Tauri commands. Downloads must work with no clipboard.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { recentFileText } from '../app/ui/recent-file-transfer.js'

assert.equal(LANG, 'en')
const rows = [
  { path: '/virtual/Work/A.txt', openCount: 1, lastOpened: 3000 },
  { path: '/virtual/Work/資料\r\nB.txt', openCount: 8, lastOpened: 2000 },
  { path: '/virtual/Other/A.txt', openCount: 3, lastOpened: 1000 },
]
const filename = 'lumen-recent-files-2.txt'
const downloads = [], unexpected = []
let history, pending, clipboardAccesses = 0
async function invoke(command, args) {
  switch (command) {
    case 'recent_files': return history
    case 'file_list_metadata': return []
    case 'check_recent_paths': return args.expected.map(() => 'present')
    case 'download_recent_text':
      downloads.push(args)
      return pending?.promise ?? filename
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
const click = button => button.onclick({ stopPropagation() {} })
const get = id => fixture.modal.querySelector('#' + id)
const open = () => click(ui.searchHistoryView().querySelector('.recent-files-trigger'))

async function exercise(locale, label, oneFile) {
  setLanguage(locale)
  const before = downloads.length
  history = rows
  open()
  const download = get('recent-files-download-text'), status = get('recent-files-copy-status')
  const input = get('file-list-filter')
  const search = value => { input.value = value; input.oninput() }
  const list = fixture.modal.querySelector('.recent-files-list')
  assert.ok(fixture.modal.html.includes('id="recent-files-download-text" aria-describedby="recent-files-copy-status" disabled>' + label))
  assert.ok(download.disabled)
  await click(download)
  await settle()
  assert.equal(downloads.length, before)

  click(fixture.modal.querySelector('[data-order="frequent"]'))
  search('Work')
  const visible = [rows[1], rows[0]]
  assert.deepEqual(fixture.visibleFilePaths(list), visible.map(row => row.path))
  assert.equal(download.disabled, false)
  await click(download)
  assert.deepEqual(downloads.at(-1), { text: recentFileText(visible) })
  assert.equal(status.textContent, T.recent_files_text_downloaded(2, filename))
  assert.ok(status.textContent.includes(filename))

  pending = Promise.withResolvers()
  const failed = click(download)
  pending.reject(new Error('synthetic write failure'))
  await failed
  assert.equal(status.textContent, T.recent_files_text_download_failed)
  assert.notEqual(status.textContent, T.recent_files_text_copy_failed)

  // The old file may finish writing after a newer search and download.
  const slow = Promise.withResolvers()
  pending = slow
  const earlier = click(download)
  pending = null
  search('zero-matches')
  assert.ok(download.disabled)
  await click(download)
  assert.equal(status.textContent, T.recent_files_copy_no_matches)
  assert.equal(downloads.length, before + 3)
  search('B.txt')
  assert.deepEqual(fixture.visibleFilePaths(list), [rows[1].path])
  assert.equal(get('file-list-count').textContent, T.file_list_count('1', '3'))
  await click(download)
  assert.deepEqual(downloads.at(-1), { text: recentFileText([rows[1]]) })
  const recovered = T.recent_files_text_downloaded(1, filename)
  assert.equal(status.textContent, recovered)
  assert.ok(recovered.includes(oneFile))
  slow.resolve('lumen-recent-files.txt')
  await earlier
  assert.equal(status.textContent, recovered)
  ui.fileListDialog.close()

  history = []
  open()
  await settle()
  assert.equal(get('recent-files-download-text').disabled, true)
  await click(get('recent-files-download-text'))
  assert.equal(get('recent-files-copy-status').textContent, T.recent_files_copy_empty)
  assert.equal(downloads.length, before + 4)
  assert.equal(clipboardAccesses, 0)
  assert.deepEqual(unexpected, [])
  ui.fileListDialog.close()
}

try {
  await exercise('en', 'Download TXT file', '(1 file)')
  await exercise('zh', '下载 TXT 文件', '1 个文件')
  await exercise('zh-TW', '下載 TXT 檔案', '1 個檔案')
} finally {
  ui.fileListDialog?.close()
}
console.log('Recent TXT desktop OK — exact text-only IPC, no clipboard, loading, failures, 2 → 0 → 1 recovery, late completion and empty states in 3 locales')
