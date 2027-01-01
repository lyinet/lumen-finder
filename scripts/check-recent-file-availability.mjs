// Synthetic full-list dialog. Neither the history nor the clipboard touches the host.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { megabyte } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const now = new Date(2027, 0, 31, 12)
const ago = (days, minute = 0) => new Date(2027, 0, 31 - days, 11, minute).getTime()
const folder = '/virtual/Team', sub = folder + '/Sub'
const samples = [
  // Deliberately allow metadata for non-present paths and omit it for a present one.
  ['zReport.pdf', 'present', 2, 0, 2],
  ['mReport.PDF', 'present', 4, 0, 4],
  ['aReport.pdf', 'present', 3, 1, 6],
  ['gReport.pdf', 'missing'],
  ['dReport.pdf', 'offline'],
  ['fReport.pdf', 'unknown'],
  ['Sub/hReport.pdf', 'present'],
  ['qReport.md', 'present'],
  ['tinyReport.pdf', 'present', 2, 0, 0.5],
  ['unchangedReport.pdf', 'present', 2, 0, 2, 40],
  ['oldReport.pdf', 'present', 2, 40],
  ['onceReport.pdf', 'present', 1],
  ['other.pdf', 'present'],
  ['ghost.jpg', 'missing', 2, 0, null],
  ['paper.jpg', 'present', 2, 0, null],
  ['unreadable.jpg', 'unknown', 2, 0, null],
  ['offline.jpg', 'offline', 2, 0, null],
  ['imgReport.jpg', 'present'],
]
const rows = samples.map(([name, , openCount = 2, days = 0], i) =>
  Object.freeze({ path: folder + '/' + name, openCount, lastOpened: ago(days, 59 - i) }))
const metadata = samples.flatMap(([, , , , size = 2, days = 0], i) => size === null ? []
  : [{ path: rows[i].path, size: size * megabyte, mtime: ago(days) / 1000 }])
// The probe order differs from the display order.
const history = Object.freeze([...rows].reverse())
const states = samples.map(([, state]) => state).reverse()
const writes = [], clipboard = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = { getItem: () => null, setItem: key => writes.push(key) }
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async text => clipboard.push(text) } } })
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const click = button => button.onclick({ stopPropagation() {} })
const choose = (field, value) => { field.value = value; field.onchange() }
const settle = () => new Promise(resolve => setImmediate(resolve))
const options = field => Object.fromEntries(Array.from(
  field.innerHTML.matchAll(/<option value="([^"]*)"[^>]*>[^<]* · (\d+|…|—)<\/option>/g),
  ([, value, n]) => [value, Number.isNaN(Number(n)) ? n : Number(n)],
))

async function exercise(locale, label, labels) {
  setLanguage(locale)
  const calls = { reads: 0, metadata: 0, checks: 0, favorites: 0 }
  const first = Promise.withResolvers()
  let current = history, answer = first.promise
  api.recentFiles = async () => { calls.reads++; return current }
  api.fileListMetadata = async () => { calls.metadata++; return metadata }
  api.checkFavoritePaths = async () => { calls.favorites++; return [] }
  api.checkRecentPaths = async snapshot => {
    calls.checks++
    assert.deepEqual(snapshot, current)
    return answer
  }
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list'), input = get('file-list-filter')
  const field = get('recent-files-availability'), hint = get('recent-files-availability-status')
  const reset = get('recent-files-reset'), cleanup = get('recent-files-cleanup')
  const scope = get('recent-files-scope'), ext = get('recent-files-extension'), dirs = get('recent-files-folder')
  const kind = get('file-list-collection'), modified = get('file-list-modified'), size = get('file-list-size')
  const time = get('recent-files-time'), opens = get('recent-files-open-count')
  const [recent, frequent, name, bySize] = modal.querySelectorAll('[data-order]')
  const copies = ['json', 'markdown', 'tsv'].map(format => get('recent-files-copy-' + format))
  const search = value => { input.value = value; input.oninput() }
  const escape = () => modal.handlers.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  const visible = () => Array.from(list.innerHTML.matchAll(/<code>([^<]+)<\/code>/g), match => match[1])
  const expectRows = indices => assert.deepEqual(visible(), indices.map(i => rows[i].path))
  function checkCounts(counts) {
    for (const [value, n] of Object.entries(counts)) {
      choose(field, value)
      assert.equal(visible().length, n)
      assert.deepEqual(options(field), counts)
      assert.equal(get('file-list-count').textContent, T.file_list_count(String(n), String(history.length)))
    }
  }
  async function noCopy() {
    const before = clipboard.length
    for (const button of copies) {
      assert.ok(button.disabled)
      await click(button)
    }
    assert.equal(clipboard.length, before)
  }
  assert.ok(modal.html.includes('id="recent-files-availability" class="tagin" aria-label="' + label + '"'))
  assert.deepEqual(Object.values(T.recent_files_availability_options), labels)
  assert.ok(T.recent_files_extension_hint.includes(labels[0]))
  assert.equal(hint.textContent, T.recent_files_unchecked)
  assert.ok(field.disabled && cleanup.disabled)
  await settle()
  mock.timers.tick(0)
  assert.equal(hint.textContent, T.favorites_checking)
  assert.ok(field.disabled && cleanup.disabled)
  assert.equal(options(field).missing, '…')
  assert.equal(visible().length, history.length)
  assert.ok(!list.innerHTML.includes('favorite-missing'))
  first.resolve(states)
  await settle()
  assert.equal(hint.textContent, '')
  assert.ok(!field.disabled && reset.hidden)
  assert.deepEqual(Array.from(field.innerHTML.matchAll(/<option [^>]+>([^<]+) · /g), m => m[1]), labels)
  assert.equal(cleanup.textContent, T.recent_files_cleanup(2))
  const tabs = modal.querySelectorAll('input:not(:disabled), select:not(:disabled)')
  assert.equal(tabs[tabs.indexOf(ext) + 1], field)
  assert.equal((list.innerHTML.match(/class="favorite-missing"/g) ?? []).length, 2)
  await click(cleanup)
  assert.ok(cleanup.classList.contains('armed'))
  checkCounts({ all: 18, present: 12, missing: 2, offline: 2, unknown: 2 })
  assert.ok(!cleanup.classList.contains('armed') && cleanup.hidden && get('recent-files-clear').hidden)
  assert.ok(!reset.hidden && get('file-rule-save').disabled && !get('recent-files-extension-note').hidden)
  expectRows([5, 15])
  assert.ok(list.innerHTML.includes(labels[4]) && !list.innerHTML.includes('favorite-missing'))
  choose(field, 'offline')
  expectRows([4, 16])
  assert.ok(list.innerHTML.includes(labels[3]) && !list.innerHTML.includes('favorite-missing'))
  choose(field, 'missing')
  expectRows([3, 13])
  search('paper')
  assert.equal(options(field).present, 1)
  assert.equal(options(field).missing, 0)
  assert.ok(list.innerHTML.includes(T.recent_files_availability_empty))
  await noCopy()
  choose(field, 'all')
  assert.equal(input.value, 'paper')
  expectRows([14])
  choose(field, 'missing')
  escape()
  assert.equal(field.value, 'missing')
  expectRows([3, 13])
  escape()
  assert.equal(field.value, 'all')
  assert.ok(reset.hidden && !get('file-rule-save').disabled)

  choose(scope, 'name')
  search('REPORT')
  choose(kind, 'document')
  choose(ext, '.pdf')
  choose(size, 'one_to_10mb')
  choose(modified, 'today')
  choose(time, 'last_7_days')
  choose(opens, 'two_to_four')
  choose(dirs, folder)
  checkCounts({ all: 6, present: 3, missing: 1, offline: 1, unknown: 1 })
  choose(field, 'present')
  expectRows([0, 1, 2])
  for (const [peer, alternative] of [[ext, '.md'], [size, 'under_1mb'], [modified, 'earlier'],
    [time, 'older'], [opens, 'once'], [dirs, sub]]) {
    assert.equal(options(peer).all, 4)
    assert.equal(options(peer)[alternative], 1)
  }
  choose(ext, 'all')
  assert.equal(options(kind).image, 1)
  assert.equal(options(kind).document, 4)
  choose(ext, '.pdf')
  click(frequent)
  expectRows([1, 2, 0])
  click(name)
  expectRows([2, 1, 0])
  click(get('recent-files-group-date'))
  expectRows([1, 0, 2])
  click(bySize)
  expectRows([1, 0, 2])
  assert.equal((list.innerHTML.match(/class="recent-file-group"/g) ?? []).length, 2)
  const expected = visible()
  for (const button of copies) await click(button)
  assert.deepEqual(JSON.parse(clipboard.at(-3)).map(file => file.path), expected)
  assert.deepEqual(clipboard.at(-2).split('\n').map(line => line.split(' — ')[1].replaceAll('\\.', '.')), expected)
  assert.deepEqual(clipboard.at(-1).trimEnd().split('\n').slice(1).map(line => line.split('\t')[1]), expected)
  click(recent)
  choose(field, 'offline')
  choose(dirs, sub)
  assert.deepEqual(options(field), { all: 1, present: 1, missing: 0, offline: 0, unknown: 0 })
  await noCopy()
  click(reset)
  assert.equal(visible().length, 18)
  assert.ok([field, scope, ext, kind, modified, size, time, opens, dirs].every(control => control.value === 'all'))
  assert.deepEqual(calls, { reads: 1, metadata: 1, checks: 1, favorites: 0 })

  // A metadata refresh can change counts but must not re-probe paths.
  const batch = Promise.withResolvers()
  const readMetadata = api.fileListMetadata
  api.fileListMetadata = () => batch.promise
  choose(size, 'one_to_10mb')
  choose(field, 'present')
  const loading = ui.fileListDialog.refreshMetadata(true)
  assert.ok(Object.values(options(field)).every(n => n === '…'))
  assert.ok(!field.disabled)
  await noCopy()
  batch.resolve(metadata)
  await loading
  assert.deepEqual(options(field), { all: 13, present: 10, missing: 1, offline: 1, unknown: 1 })
  assert.equal(calls.checks, 1)
  api.fileListMetadata = readMetadata
  click(reset)

  // Invalidate old badges immediately, even with an active filter. Never fall
  // back to copying all rows while a newer check is pending or has failed.
  choose(field, 'missing')
  const late = Promise.withResolvers()
  answer = late.promise
  const stale = ui.fileListDialog.recentChanged()
  assert.equal(hint.textContent, T.recent_files_unchecked)
  assert.equal(visible().length, 0)
  await settle()
  assert.equal(hint.textContent, T.favorites_checking)
  assert.equal(list['aria-busy'], 'true')
  assert.ok(!field.disabled && !field.innerHTML.includes('value="all" disabled'))
  assert.ok(field.innerHTML.includes('value="present" disabled'))
  await noCopy()
  for (answer of [[], [...states, 'missing'], states.with(0, 'invalid'), Array(states.length), null]) {
    await ui.fileListDialog.recentChanged()
    assert.equal(hint.textContent, T.recent_files_check_failed)
    assert.ok(cleanup.disabled && !list.innerHTML.includes('favorite-missing'))
    assert.equal(options(field).missing, '—')
    assert.equal(options(ext).all, '—')
    assert.equal(get('file-list-count').textContent, T.file_list_count('—', '18'))
    assert.ok(list.innerHTML.includes(T.recent_files_availability_pending))
    assert.equal(get('recent-files-copy-status').textContent, '')
    assert.equal(list['aria-busy'], 'false')
    await noCopy()
  }
  answer = states.map(() => 'present')
  await ui.fileListDialog.recentChanged()
  late.resolve(states)
  await stale
  assert.equal(field.value, 'missing')
  assert.equal(options(field).missing, 0)
  assert.equal(visible().length, 0)
  assert.ok(cleanup.disabled && list.innerHTML.includes(T.recent_files_availability_empty))

  // A different snapshot can reassign the same paths to different buckets.
  // The selected status follows the new probe, even with a new display order.
  current = [rows[5], rows[0], rows[4], rows[3]]
  answer = ['offline', 'missing', 'unknown', 'present']
  await ui.fileListDialog.recentChanged()
  assert.equal(field.value, 'missing')
  expectRows([0])
  assert.equal(cleanup.textContent, T.recent_files_cleanup(1))
  choose(field, 'unknown')
  expectRows([4])
  search('dReport')
  api.checkRecentPaths = async () => { throw new Error('synthetic probe failure') }
  await ui.fileListDialog.recentChanged()
  assert.equal(hint.textContent, T.recent_files_check_failed)
  assert.ok(!field.disabled && !field.innerHTML.includes('value="all" disabled'))
  await noCopy()
  choose(field, 'all')
  expectRows([4])
  assert.ok(field.disabled && cleanup.disabled && !list.innerHTML.includes('favorite-missing'))
  click(reset)

  // Empty history retires the active filter without a probe or stale cleanup label.
  api.checkRecentPaths = async () => { calls.checks++; return answer }
  await ui.fileListDialog.recentChanged()
  choose(field, 'offline')
  expectRows([5])
  const beforeEmpty = calls.checks
  current = []
  await ui.fileListDialog.recentChanged()
  assert.equal(calls.checks, beforeEmpty)
  assert.equal(field.value, 'all')
  assert.ok(reset.hidden && cleanup.hidden && cleanup.disabled)
  assert.equal(cleanup.textContent, T.recent_files_cleanup(0))
  assert.ok(list.innerHTML.includes(T.recent_files_empty))
  assert.deepEqual(options(field), { all: 0, present: 0, missing: 0, offline: 0, unknown: 0 })
  await noCopy()

  // Closing with an active filter must not carry it over to the next dialog.
  current = history
  answer = states
  await ui.fileListDialog.recentChanged()
  choose(field, 'offline')
  expectRows([4, 16])
  ui.fileListDialog.close()
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await settle()
  const reopened = fixture.modal.querySelector('#recent-files-availability')
  assert.equal(reopened.value, 'all')
  assert.ok(!reopened.disabled && fixture.modal.querySelector('#recent-files-reset').hidden)
  assert.equal(fixture.modal.querySelector('#file-list-count').textContent, T.file_list_count('18', '18'))
  assert.deepEqual(writes, [])
}

for (const args of [
  ['en', 'File availability', ['All statuses', 'Present', 'Missing', 'Drive offline', 'Unverified']],
  ['zh', '文件可用状态', ['全部状态', '存在', '缺失', '磁盘离线', '无法核实']],
  ['zh-TW', '檔案可用狀態', ['全部狀態', '存在', '缺失', '磁碟離線', '無法確認']],
]) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now.getTime() })
  try { await exercise(...args) }
  finally { ui.fileListDialog?.close(); mock.timers.reset() }
}
console.log('Recent availability OK — 3 locales, snapshot checks, cross-counts, grouped copies, reset, no extra probes or writes')
