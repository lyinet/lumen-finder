// Synthetic preview only. No real paths, system clipboard or desktop window.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { largeBytes } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { markdownFileList } from '../app/ui/result-selection.js'

assert.equal(LANG, 'en')
assert.equal(markdownFileList([]), '')
// Cover every ASCII punctuation mark in both fields, including a trailing backslash.
for (let code = 33; code <= 126; code++) {
  const c = String.fromCharCode(code)
  if (/[a-zA-Z0-9/]/.test(c)) continue
  const escaped = c === '&' ? '&amp;' : '\\' + c
  assert.equal(markdownFileList([{ path: `/v${c}/x${c}` }]), `- x${escaped} — /v${escaped}/x${escaped}`)
}
const tricky = '    ![a](b) <em> &lt; \\`x`\t\r\n- a\rb\nc\u0085d\u2028e\u2029f\v\f\u001c\u001d\u001e '
const safe = '\\!\\[a\\]\\(b\\) \\<em\\> &amp;lt\\; \\\\\\`x\\`&#9;<br>\\- a<br>b<br>c<br>d<br>e<br>f<br><br><br><br><br>&#32;'
assert.equal(markdownFileList([{ path: '/virtual/' + tricky }, { path: '/virtual/a\\nb' }]),
  '- ' + '&#32;'.repeat(4) + safe + ' — /virtual/    ' + safe + '\n- a\\\\nb — /virtual/a\\\\nb')

const storage = new Map(), recent = 'lumen.preview.recent_files', copies = []
let pending, opened
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: {
  writeText(text) { copies.push(text); return pending },
} } })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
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
  const { modal } = fixture
  const input = modal.querySelector('#file-list-filter'), list = modal.querySelector('.recent-files-list')
  const button = modal.querySelector('#recent-files-copy-markdown'), status = modal.querySelector('#recent-files-copy-status')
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
    assert.ok(!tabs().includes(button))
    assert.equal(status.textContent, message)
    const count = copies.length
    await click(button)
    assert.equal(copies.length, count)
  }
  async function copy(...lines) {
    const html = list.innerHTML, count = copies.length, active = document.activeElement
    assert.equal(button.disabled, false)
    await click(button)
    assert.equal(copies.length, count + 1)
    assert.equal(copies.at(-1), lines.join('\n'))
    assert.equal(status.textContent, T.file_list_copied(lines.length))
    assert.ok(status.textContent.includes(String(lines.length)))
    assert.equal(list.innerHTML, html)
    assert.equal(document.activeElement, active)
  }
  assert.ok(modal.html.includes('id="recent-files-copy-markdown" aria-describedby="recent-files-copy-status" disabled>' + label))
  assert.match(modal.html, /id="recent-files-copy-status" aria-live="polite" aria-atomic="true"/)
  assert.ok(!modal.html.includes('id="favorites-copy-markdown"'))
  assert.equal(document.activeElement, input)
  const bySize = modal.querySelector('[data-order="size"]')
  assert.equal(tabs()[tabs().indexOf(bySize) + 1], button)
  const clear = modal.querySelector('#recent-files-clear')
  await click(clear)
  assert.ok(clear.classList.contains('armed'))
  await click(button)
  assert.ok(!clear.classList.contains('armed'))
  assert.equal(copies.at(-1).split('\n').length, paths.length)

  // Each filter excludes a different record. Two matches have identical names.
  filter('wOrK/')
  select('collection', 'document')
  select('size', 'over_100mb')
  select('modified', 'today')
  assert.equal(list.innerHTML.match(/class="recent-file-group"/g).length, 3)
  await copy(a, b, c)
  assert.equal(status.textContent, copied)
  click(byCount)
  assert.equal(status.textContent, '')
  assert.doesNotMatch(list.innerHTML, /recent-file-group/)
  button.focus()
  await copy(b, c, a)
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
  pending = Promise.reject(new Error('synthetic clipboard failure'))
  await click(button)
  assert.equal(status.textContent, failure)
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
  ui.fileListDialog.close()
  assert.equal(document.activeElement, trigger)
  late.reject(new Error('closed dialog'))
  await closing
  pending = undefined
  assert.equal(status.textContent, T.file_list_copied(1))
  storage.set(recent, '[]')
  click(trigger)
  await wait(0)
  const fresh = fixture.modal
  assert.ok(fresh.querySelector('.recent-files-list').innerHTML.includes(T.recent_files_empty))
  assert.equal(fresh.querySelector('#recent-files-copy-status').textContent, empty)
  assert.equal(fresh.querySelector('#recent-files-copy-markdown').disabled, true)
  assert.equal(document.activeElement, fresh.querySelector('#file-list-filter'))
  ui.fileListDialog.close()
}

mock.timers.enable({ apis: ['Date'], now })
try {
  for (const [locale, messages] of Object.entries(labels)) await exercise(locale, messages)
} finally {
  ui.fileListDialog?.close()
  mock.timers.reset()
}
console.log('Recent Markdown OK — escaping, filtered orders, empty and pending lists, actions, focus, clipboard races and 3 locales')
