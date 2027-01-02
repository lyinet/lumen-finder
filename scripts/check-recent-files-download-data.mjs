// Use the real desktop bridge with synthetic history and an in-memory command receiver.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const rows = [
  { path: '/virtual/Work/A.md', openCount: 1, lastOpened: 3123 },
  { path: '/virtual/Work/=報告"\\\t&\r\n.MD', openCount: 9, lastOpened: 2000 },
  { path: '/virtual/Home/A.md', openCount: 3, lastOpened: 1000 },
]
const calls = [], unexpected = [], copies = []
let history, pending, pendingCopy, accesses = 0
async function invoke(command, args) {
  switch (command) {
    case 'recent_files': return history
    case 'file_list_metadata': return []
    case 'check_recent_paths': return args.expected.map(() => 'present')
    case 'download_recent_json':
    case 'download_recent_tsv':
      calls.push({ command, args })
      return pending?.promise ?? 'lumen-recent-files-2.' + command.slice('download_recent_'.length)
    default:
      unexpected.push(command)
      throw new Error(command)
  }
}
globalThis.window = { __TAURI__: { core: { invoke }, event: {} } }
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
Object.defineProperty(globalThis, 'navigator', { value: {
  get clipboard() {
    accesses++
    return { writeText(text) { copies.push(text); return pendingCopy?.promise } }
  },
} })
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const capture = fixture.captureFileDownloads()
const get = id => fixture.modal.querySelector('#' + id)
const click = button => button.onclick({ stopPropagation() {} })
const open = () => click(ui.searchHistoryView().querySelector('.recent-files-trigger'))

// Both visible names and timestamps stay the same. Only the first full path changes.
function expectedPair(format, folder) {
  const first = '/virtual/' + folder + '/A.md'
  if (format === 'json') return JSON.stringify([
    { name: 'A.md', path: first, extension: '.md', lastUsed: '1970-01-01T00:00:01.000Z' },
    { name: 'A.md', path: '/virtual/Work/A.md', extension: '.md', lastUsed: '1970-01-01T00:00:03.123Z' },
  ], null, 2) + '\n'
  return 'name\tpath\topenCount\tlastOpenedUtc\n' +
    'A.md\t' + first + '\t3\t1970-01-01T00:00:01.000Z\n' +
    'A.md\t/virtual/Work/A.md\t1\t1970-01-01T00:00:03.123Z\n'
}

async function exercise(format, label, singular) {
  const saved = 'lumen-recent-files-2.' + format
  const statusText = n => T['recent_files_' + format + '_downloaded'](n, saved)
  const download = () => get('recent-files-download-' + format)
  const status = () => get('recent-files-copy-status').textContent
  const search = value => {
    const input = get('file-list-filter')
    input.value = value
    input.oninput()
  }
  async function disabled() {
    const count = calls.length
    assert.equal(download().disabled, true)
    await click(download())
    assert.equal(calls.length, count)
  }
  async function compare(visible) {
    const list = fixture.modal.querySelector('.recent-files-list')
    assert.deepEqual(fixture.visibleFilePaths(list), visible.map(row => row.path))
    assert.equal(get('file-list-count').textContent, T.file_list_count(String(visible.length), '3'))
    assert.equal(download().disabled, false)
    const count = calls.length, priorCopies = copies.length
    await click(get('recent-files-copy-' + format))
    assert.equal(copies.length, priorCopies + 1)
    const reads = accesses
    await click(download())
    assert.equal(accesses, reads)
    assert.equal(calls.length, count + 1)
    assert.deepEqual(calls.at(-1), { command: 'download_recent_' + format, args: { [format]: copies.at(-1) } })
    assert.equal(status(), statusText(visible.length))
    assert.ok(status().includes(saved))
  }

  history = rows
  open()
  assert.ok(fixture.modal.html.includes('id="recent-files-download-' + format + '" aria-describedby="recent-files-copy-status" disabled>' + label))
  await disabled()
  await settle()
  await compare(rows)
  click(fixture.modal.querySelector('[data-order="frequent"]'))
  search('Work')
  await compare([rows[1], rows[0]])

  // Markdown details must neither change the payload nor discard pending feedback.
  const details = get('recent-files-markdown-details')
  pending = Promise.withResolvers()
  const inFlight = click(download())
  assert.equal(status(), '')
  details.checked = true
  details.onchange()
  pending.resolve(saved)
  await inFlight
  assert.equal(status(), statusText(2))
  const original = copies.at(-1)
  pending = null
  await compare([rows[1], rows[0]])
  assert.equal(copies.at(-1), original)

  // A failure for the previous format cannot replace a newer download's receipt.
  const other = format === 'json' ? 'tsv' : 'json'
  const previous = Promise.withResolvers()
  pending = previous
  const superseded = click(get('recent-files-download-' + other))
  pending = null
  await click(download())
  previous.reject(new Error('superseded ' + other))
  await superseded
  assert.equal(status(), statusText(2))

  // Starting a Markdown copy must retire the previous download error immediately.
  for (const detailed of [false, true]) {
    details.checked = detailed
    details.onchange()
    pending = Promise.withResolvers()
    const failed = click(download())
    pending.reject(new Error('synthetic disk error'))
    await failed
    assert.equal(status(), T['recent_files_' + format + '_download_failed'])
    pendingCopy = Promise.withResolvers()
    const copying = click(get('recent-files-copy-markdown'))
    assert.equal(status(), '', 'stale ' + format + ' warning during Markdown copy')
    pendingCopy.resolve()
    await copying
    pendingCopy = null
    assert.equal(status(), detailed ? T.recent_files_markdown_details_copied(2) : T.file_list_copied(2))
  }
  pending = Promise.withResolvers()
  const stale = click(download())
  search('nothing-here')
  await disabled()
  pending.resolve(saved)
  await stale
  assert.equal(status(), T.recent_files_copy_no_matches)
  pending = null
  search('Work/A.md')
  await compare([rows[0]])
  assert.ok(status().includes(singular))

  // Keep the frequent sort and the filter active across a history refresh.
  search('A.md')
  await compare([rows[2], rows[0]])
  assert.equal(copies.at(-1), expectedPair(format, 'Home'))
  const oldSave = Promise.withResolvers()
  pending = oldSave
  const savingHome = click(download())
  pending = null
  const homeCall = calls.at(-1)
  const replacement = { ...rows[2], path: '/virtual/Archive/A.md' }
  history = [rows[0], rows[1], replacement]
  await ui.fileListDialog.recentChanged()
  await compare([replacement, rows[0]])
  assert.equal(copies.at(-1), expectedPair(format, 'Archive'))
  oldSave.resolve('lumen-recent-files-1.' + format)
  await savingHome
  assert.deepEqual(homeCall.args, { [format]: expectedPair(format, 'Home') })
  assert.equal(status(), statusText(2), 'old receipt replaced the refreshed download')
  ui.fileListDialog.close()

  history = []
  open()
  await settle()
  await disabled()
  assert.equal(status(), T.recent_files_copy_empty)
  assert.notEqual(status(), T.recent_files_copy_no_matches)
  ui.fileListDialog.close()
}

try {
  for (const [locale, json, tsv, singular] of [
    ['en', 'Download JSON file', 'Download TSV file', '(1 file)'],
    ['zh', '下载 JSON 文件', '下载 TSV 文件', '1 个文件'],
    ['zh-TW', '下載 JSON 檔案', '下載 TSV 檔案', '1 個檔案'],
  ]) {
    setLanguage(locale)
    await exercise('json', json, singular)
    await exercise('tsv', tsv, singular)
  }
  assert.equal(calls.length, 78)
  assert.equal(accesses, copies.length)
  assert.deepEqual(capture.urls, [])
  assert.deepEqual(unexpected, [])
} finally {
  ui.fileListDialog?.close()
}
console.log('Recent JSON and TSV desktop OK — exact payloads, same-name path replacement, no fallback, stale feedback and 3 locales')
