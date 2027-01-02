// Synthetic preview only. No real paths, system clipboard or desktop window.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { fileExtension } from '../app/ui/file-types.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { recentFileJson } from '../app/ui/recent-file-transfer.js'

assert.equal(LANG, 'en')
const now = Date.parse('2026-06-30T12:00:00.000Z')
const rows = [
  { path: '/virtual/Work/Report.MD', lastOpened: now, openCount: 4 },
  { path: '/virtual/Home/.profile', lastOpened: now - 1000, openCount: 2 },
  { path: '/virtual/Archive/archive.tar.gz', lastOpened: now - 2000, openCount: 1 },
]
const expected = rows.map(({ path, lastOpened }) => ({
  name: path.slice(path.lastIndexOf('/') + 1), path, extension: fileExtension(path),
  lastUsed: new Date(lastOpened).toISOString(),
}))
assert.equal(recentFileJson([]), '')
assert.deepEqual(JSON.parse(recentFileJson(rows)), expected)
assert.ok(recentFileJson(rows).endsWith('\n'))

const storage = new Map(), recent = 'lumen.preview.recent_files', copies = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
const clipboard = {
  writeText(text) { copies.push(text); return Promise.resolve() },
}
Object.defineProperty(globalThis, 'navigator', { value: { clipboard } })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
api.fileListMetadata = async () => rows.map(({ path }) => ({ path, size: 1, mtime: now / 1000 }))

const click = button => button.onclick({ stopPropagation() {} })
const labels = {
  en: ['Copy JSON list', 'No recent files to copy or download.', 'JSON list copied (3 files).', 'Could not copy the JSON list. Check clipboard access.'],
  zh: ['复制 JSON 清单', '暂无可复制或下载的最近文件。', '已复制 JSON 清单（3 个文件）。', '无法复制 JSON 清单，请检查剪贴板权限。'],
  'zh-TW': ['複製 JSON 清單', '目前沒有可複製或下載的最近檔案。', '已複製 JSON 清單（3 個檔案）。', '無法複製 JSON 清單，請檢查剪貼簿權限。'],
}

async function exercise(locale, [label, empty, copied, failure]) {
  setLanguage(locale)
  copies.length = 0
  storage.set(recent, JSON.stringify(rows.toReversed()))
  const before = new Map(storage)
  const trigger = ui.searchHistoryView().querySelector('.recent-files-trigger')
  click(trigger)
  await wait(0)
  const { modal } = fixture
  const input = modal.querySelector('#file-list-filter')
  const list = modal.querySelector('.recent-files-list')
  const json = modal.querySelector('#recent-files-copy-json')
  const markdown = modal.querySelector('#recent-files-copy-markdown')
  const status = modal.querySelector('#recent-files-copy-status')
  assert.match(modal.html, /id="recent-files-copy-json"[^>]*>/)
  assert.ok(modal.html.includes('id="recent-files-copy-json" aria-describedby="recent-files-copy-status" disabled>' + label))
  assert.equal(json.disabled, false)
  assert.equal(markdown.disabled, false)
  assert.equal(copies.length, 0)
  const controls = modal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')
  const details = modal.querySelector('#recent-files-markdown-details')
  assert.ok(controls.indexOf(details) > controls.indexOf(markdown))
  assert.equal(controls[controls.indexOf(details) + 1], json)

  await click(json)
  assert.deepEqual(JSON.parse(copies.at(-1)), expected)
  assert.equal(status.textContent, copied)
  assert.equal(list.innerHTML.includes('Report.MD'), true)
  assert.deepEqual(storage, before)

  input.value = 'archive'
  input.oninput()
  assert.equal(json.disabled, false)
  await click(json)
  assert.deepEqual(JSON.parse(copies.at(-1)), [expected[2]])
  assert.equal(status.textContent, T.recent_files_json_copied(1))
  assert.deepEqual(storage, before)

  // A second click wins the feedback race, while an older rejected clipboard
  // write cannot replace it.
  const first = Promise.withResolvers(), second = Promise.withResolvers()
  let writeNumber = 0
  clipboard.writeText = () => ++writeNumber === 1 ? first.promise : second.promise
  const earlier = click(json)
  const later = click(json)
  second.resolve()
  await later
  assert.equal(status.textContent, T.recent_files_json_copied(1))
  first.reject(new Error('superseded JSON copy'))
  await earlier
  assert.equal(status.textContent, T.recent_files_json_copied(1))
  clipboard.writeText = text => { copies.push(text); return Promise.resolve() }

  input.value = 'does-not-exist'
  input.oninput()
  assert.equal(json.disabled, true)
  assert.equal(markdown.disabled, true)
  const count = copies.length
  await click(json)
  assert.equal(copies.length, count)
  assert.equal(status.textContent, T.recent_files_copy_no_matches)
  assert.ok(list.innerHTML.includes(T.file_list_no_matches))

  // A delayed success after a filter change must not restore old feedback.
  input.value = 'report'
  input.oninput()
  const delayed = Promise.withResolvers()
  clipboard.writeText = () => delayed.promise
  const pending = click(json)
  input.value = 'does-not-exist'
  input.oninput()
  assert.equal(status.textContent, T.recent_files_copy_no_matches)
  delayed.resolve()
  await pending
  assert.equal(status.textContent, T.recent_files_copy_no_matches)

  input.value = 'report'
  input.oninput()
  let rejectCopy = true
  clipboard.writeText = () => rejectCopy ? Promise.reject(new Error('synthetic clipboard failure')) : Promise.resolve()
  await click(json)
  assert.equal(status.textContent, failure)
  rejectCopy = false
  clipboard.writeText = text => { copies.push(text); return Promise.resolve() }
  assert.deepEqual(storage, before)
  ui.fileListDialog.close()

  storage.set(recent, '[]')
  click(trigger)
  await wait(0)
  const fresh = fixture.modal
  const emptyJson = fresh.querySelector('#recent-files-copy-json')
  const beforeEmpty = copies.length
  assert.equal(emptyJson.disabled, true)
  await click(emptyJson)
  assert.equal(copies.length, beforeEmpty)
  assert.equal(fresh.querySelector('#recent-files-copy-status').textContent, empty)
  ui.fileListDialog.close()
}

try {
  for (const [locale, messages] of Object.entries(labels)) await exercise(locale, messages)
} finally {
  ui.fileListDialog?.close()
}
console.log('Recent JSON OK — fields, extension normalization, filtered rows, empty clipboard guard, failure feedback and 3 locales')
