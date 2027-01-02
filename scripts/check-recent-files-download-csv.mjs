// Exercise the desktop UI and real bridge with synthetic IPC. No system downloads or clipboard.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { recentFileCsv } from '../app/ui/recent-file-transfer.js'

assert.equal(LANG, 'en')
const now = new Date(2027, 0, 31, 12).getTime()
const rows = [
  { path: '/virtual/0.csv', openCount: 3, lastOpened: now - 86400000 },
  { path: '/virtual/資料/A,"測試"\r\n.csv', openCount: 2, lastOpened: now - 5000 },
  { path: '/virtual/B.csv', openCount: 1, lastOpened: now - 1000 },
  { path: '/virtual/hidden.txt', openCount: 4, lastOpened: now },
]
const copies = [], downloads = [], unexpected = []
const filename = 'lumen-recent-files-2.csv'
let history, pending
async function invoke(command, args) {
  switch (command) {
    case 'recent_files': return history
    case 'file_list_metadata': return []
    case 'check_recent_paths': return args.expected.map(() => 'present')
    case 'download_recent_csv':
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
const clipboard = { async writeText(text) { copies.push(text) } }
let clipboardAccesses = 0
Object.defineProperty(globalThis, 'navigator', { value: {
  get clipboard() { clipboardAccesses++; return clipboard },
} })
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const click = button => button.onclick({ stopPropagation() {} })
const get = id => fixture.modal.querySelector('#' + id)
const trigger = () => click(ui.searchHistoryView().querySelector('.recent-files-trigger'))

async function exercise(locale, noMatches) {
  setLanguage(locale)
  history = rows
  trigger()
  const download = get('recent-files-download-csv'), status = get('recent-files-copy-status')
  const copy = get('recent-files-copy-csv'), input = get('file-list-filter')
  const before = downloads.length, copied = copies.length, beforeAccess = clipboardAccesses
  assert.ok(download.disabled)
  assert.equal(status.textContent, '')
  await click(download)
  await settle()
  assert.equal(downloads.length, before)

  input.value = '.csv'
  input.oninput()
  click(fixture.modal.querySelector('[data-order="name"]'))
  click(get('recent-files-group-date'))
  const visible = [rows[1], rows[2], rows[0]]
  assert.deepEqual(fixture.visibleFilePaths(fixture.modal.querySelector('.recent-files-list')), visible.map(row => row.path))
  assert.equal(download.disabled, false)
  assert.equal(clipboardAccesses, beforeAccess, 'Loading or filtering accessed the clipboard')
  await click(copy)
  assert.equal(copies.at(-1), recentFileCsv(visible))
  const afterCopy = clipboardAccesses
  await click(download)
  assert.equal(clipboardAccesses, afterCopy, 'CSV download accessed the clipboard')
  assert.equal(downloads.length, before + 1)
  assert.deepEqual(downloads.at(-1), { csv: copies.at(-1) })
  assert.equal(status.textContent, T.recent_files_csv_downloaded(3, filename))
  assert.ok(status.textContent.includes(filename))

  pending = Promise.withResolvers()
  const failed = click(download)
  pending.reject(new Error('synthetic write failure'))
  await failed
  assert.equal(status.textContent, T.recent_files_csv_download_failed)
  assert.notEqual(status.textContent, T.recent_files_csv_copy_failed)

  // An older disk write must not replace feedback for a newer filter.
  pending = Promise.withResolvers()
  const earlier = click(download)
  input.value = 'zero-matches'
  input.oninput()
  assert.ok(download.disabled)
  await click(download)
  pending.resolve(filename)
  await earlier
  pending = null
  assert.deepEqual(downloads.at(-1), { csv: copies.at(-1) })
  assert.equal(status.textContent, noMatches)

  // Recover to one match and finish that download before the old three-row write.
  input.value = '.csv'
  input.oninput()
  const slow = Promise.withResolvers()
  pending = slow
  const threeRows = click(download)
  pending = null
  assert.deepEqual(downloads.at(-1), { csv: copies.at(-1) })
  input.value = 'zero-matches'
  input.oninput()
  assert.ok(download.disabled)
  assert.equal(status.textContent, noMatches)
  await click(download)
  assert.equal(downloads.length, before + 4)

  input.value = 'B.csv'
  input.oninput()
  assert.equal(download.disabled, false)
  assert.equal(get('file-list-count').textContent, T.file_list_count('1', '4'))
  assert.deepEqual(fixture.visibleFilePaths(fixture.modal.querySelector('.recent-files-list')), [rows[2].path])
  await click(download)
  assert.equal(downloads.length, before + 5)
  assert.deepEqual(downloads.at(-1), { csv: recentFileCsv([rows[2]]) })
  const recovered = status.textContent
  assert.equal(recovered, T.recent_files_csv_downloaded(1, filename))
  assert.ok(recovered.includes({ en: '(1 file)', zh: '1 个文件', 'zh-TW': '1 個檔案' }[locale]))
  slow.resolve('lumen-recent-files.csv')
  await threeRows
  assert.equal(status.textContent, recovered, 'Late three-row download replaced the one-row result')
  assert.equal(clipboardAccesses, afterCopy)
  ui.fileListDialog.close()

  history = []
  trigger()
  await settle()
  assert.ok(get('recent-files-download-csv').disabled)
  await click(get('recent-files-download-csv'))
  assert.equal(get('recent-files-copy-status').textContent, T.recent_files_copy_empty)
  assert.notEqual(T.recent_files_copy_empty, noMatches)
  assert.equal(downloads.length, before + 5)
  assert.equal(copies.length, copied + 1)
  assert.equal(clipboardAccesses, afterCopy, 'Pending, failed or disabled CSV downloads accessed the clipboard')
  ui.fileListDialog.close()
}

try {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  await exercise('en', 'No files match the current filters.')
  await exercise('zh', '没有符合当前筛选条件的文件。')
  await exercise('zh-TW', '沒有符合目前篩選條件的檔案。')
  assert.deepEqual(unexpected, [])
} finally {
  ui.fileListDialog?.close()
  mock.timers.reset()
}
console.log('Recent CSV desktop OK — date groups, exact IPC text, no clipboard access, 3 → 0 → 1 recovery with late completion, failures and empty states in 3 locales')
