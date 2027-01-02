// The real dialog and preview bridge on a synthetic disconnected volume.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'
import {
  normalizeRecentFiles, recentCleanupFolders, recentCleanupPlan, recentOpenedStart,
} from '../app/ui/recent-files.js'

assert.equal(LANG, 'en')
const now = new Date(2027, 2, 15, 12)
const week = recentOpenedStart('last_7_days', now), month = recentOpenedStart('last_30_days', now)
assert.equal(week, new Date(2027, 2, 9).getTime())
assert.equal(month, new Date(2027, 1, 14).getTime())
const root = '/Volumes/Batch', team = root + '/Team'
const row = (name, lastOpened, openCount, rank) => ({
  path: root + '/' + name, openCount, lastOpened,
  ...(rank == null ? {} : { pinned: true, pinOrder: rank }),
})
const original = [
  row('Team/active.pdf', +now, 4, 2),
  row('Teamwork/other.pdf', +now, 9),
  row('team/case.pdf', week, 6, 0),
  row('Team/Sub/hidden.pdf', week - 1, 1, 1),
  row('A & <B>/boundary.pdf', month, 7),
  row('Team/old.pdf', month - 1, 12, 3),
]
const byWeek = recentCleanupPlan(original, 'before7', now)
assert.deepEqual(byWeek, { count: 3, pins: 2, kept: normalizeRecentFiles(original.slice(0, 3)) })
assert.equal(recentCleanupPlan(original, 'before30', now).count, 1)
assert.deepEqual(recentCleanupPlan(original, team, now).kept, [original[1], original[2], original[4]])
assert.equal(recentCleanupPlan(original, root, now).count, 6)
assert.equal(recentCleanupPlan(original, 'bad', now).count, 0)
assert.equal(recentCleanupPlan(original, team + '/', now).count, 0)
assert.ok(recentCleanupFolders(original).includes(root))
assert.equal(original[0].pinOrder, 2)

let bytes, writes = 0, rejectWrite = false
const storageKey = 'lumen.preview.recent_files'
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => key === storageKey ? bytes : null,
  setItem(key, value) {
    assert.equal(key, storageKey)
    if (rejectWrite) throw new Error('synthetic write failure')
    writes++
    bytes = String(value)
  },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
await ui.bindFileListEvents()
const click = button => button.onclick({ stopPropagation() {} })
const open = async rows => {
  bytes = JSON.stringify(rows)
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await settle()
}
const get = id => fixture.modal.querySelector('#' + id)
const close = () => click(get('recent-files-close'))
const choose = value => {
  const scope = get('recent-prune-scope')
  scope.value = value
  scope.onchange()
}
const status = () => fixture.modal.querySelector('[role="status"]').textContent
const read = () => JSON.parse(bytes)
mock.timers.enable({ apis: ['Date'], now: +now })
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  await open(original)
  const apply = get('recent-prune-apply'), undo = get('recent-prune-undo')
  const preview = get('recent-prune-preview'), scope = get('recent-prune-scope')
  assert.ok(fixture.modal.html.includes(T.recent_prune_title))
  assert.ok(fixture.modal.html.includes(T.recent_prune_undo))
  assert.ok(scope.innerHTML.includes('A &amp; &lt;B&gt;'))
  assert.ok(scope.innerHTML.includes(T.recent_prune_folders))
  assert.equal(preview.textContent, T.recent_prune_preview(T.recent_prune_ranges.before7, 3, 2))
  assert.ok(!apply.disabled && undo.hidden)
  const count = writes
  await click(apply)
  assert.equal(writes, count)
  assert.equal(apply.innerHTML, T.recent_prune_confirm(3, 2))
  choose('before30')
  assert.ok(!apply.classList.contains('armed'))
  assert.equal(apply.textContent, T.recent_prune_remove(1))
  await click(apply)
  assert.equal(apply.innerHTML, T.recent_prune_confirm(1, 1))
  await click(apply)
  assert.deepEqual(read(), original.slice(0, 5))
  assert.ok(apply.disabled && !undo.hidden)
  assert.equal(preview.textContent, T.recent_prune_none(T.recent_prune_ranges.before30))
  await click(undo)
  assert.deepEqual(read(), original)
  assert.equal(status(), T.recent_prune_restored(1))
  assert.ok(undo.hidden)
  choose('before7')
  await click(apply)
  await click(apply)
  assert.deepEqual(read(), byWeek.kept)
  assert.equal(status(), T.recent_prune_done(3))
  rejectWrite = true
  await click(undo)
  assert.equal(status(), T.recent_files_error)
  assert.deepEqual(read(), byWeek.kept)
  assert.ok(!undo.disabled && !undo.hidden)
  rejectWrite = false
  await click(undo)
  assert.deepEqual(read(), original)

  // The popular view, a keyword and hidden matches do not narrow folder cleanup.
  await click(fixture.modal.querySelectorAll('[data-order]')[1])
  const filter = get('file-list-filter')
  filter.value = 'active.pdf'
  filter.oninput()
  choose(team)
  assert.equal(preview.textContent, T.recent_prune_preview(team, 3, 3))
  await click(apply)
  await click(apply)
  assert.deepEqual(read(), [original[1], original[2], original[4]])
  assert.equal(preview.textContent, T.recent_prune_none(team))
  assert.equal(filter.value, 'active.pdf')
  await click(undo)
  assert.deepEqual(read(), original)
  assert.equal(filter.value, 'active.pdf')
  choose('all')
  await click(apply)
  assert.equal(apply.innerHTML, T.recent_prune_confirm(6, 4))
  await click(apply)
  assert.deepEqual(read(), [])
  assert.ok(scope.disabled && apply.disabled && !undo.hidden)
  assert.equal(preview.textContent, T.recent_files_empty)
  await click(undo)
  assert.deepEqual(read(), original)
  filter.value = ''
  filter.oninput()
  const clear = get('recent-files-clear')
  await click(clear)
  assert.equal(clear.innerHTML, T.recent_prune_confirm(6, 4))
  await click(clear)
  assert.deepEqual(read(), [])
  await click(undo)
  assert.deepEqual(read(), original)
  const other = (await import('../app/ui/bridge.js?reopen-batch-' + locale)).api
  assert.deepEqual(await other.recentFiles(), original)
  close()
  await open([])
  assert.ok(get('recent-prune-apply').disabled && get('recent-prune-undo').hidden)
  assert.equal(get('recent-prune-preview').textContent, T.recent_files_empty)
  close()
}

await open(original)
const apply = get('recent-prune-apply'), undo = get('recent-prune-undo')
await click(apply)
const peer = original.with(1, { ...original[1], openCount: 10 })
bytes = JSON.stringify(peer)
await click(apply)
assert.equal(status(), T.recent_prune_changed)
assert.deepEqual(read(), peer)
assert.ok(undo.hidden)
await click(apply)
await click(apply)
const external = read().map(row => ({ ...row, openCount: row.openCount + 1 }))
bytes = JSON.stringify(external)
await click(undo)
assert.deepEqual(read(), external)
assert.equal(status(), T.recent_prune_changed)
assert.ok(undo.hidden)
await assert.rejects(api.replaceRecentFilesIfUnchanged(external, [original[0], original[0]]), /invalid_recent_files/)
close()
mock.timers.reset()
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const native = (await import('../app/ui/bridge.js?batch-cleanup-native')).api
await native.replaceRecentFilesIfUnchanged(original, byWeek.kept)
await native.clearRecentFiles(original)
assert.deepEqual(calls, [
  ['replace_recent_files_if_unchanged', { expected: original, next: byWeek.kept }],
  ['replace_recent_files_if_unchanged', { expected: original, next: [] }],
])
console.log('Recent batch cleanup OK — local boundaries, folders, hidden rows, pins, confirmation, undo, stale lists, failures, 3 locales and IPC')
