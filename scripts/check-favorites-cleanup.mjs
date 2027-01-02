// Synthetic dialog, storage, and disk responses. No host filesystem checks.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const pins = 'lumen.preview.favorites', preference = 'lumen.favorites.order'
const storage = new Map()
let writes = 0, failWrite = false, denyPreference = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
let copied
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: {
  async writeText(text) { copied = text },
} } })
globalThis.localStorage = {
  getItem(key) {
    if (denyPreference && key === preference) throw new Error('storage unavailable')
    return storage.get(key) ?? null
  },
  setItem(key, value) {
    if (key === preference && denyPreference) throw new Error('storage unavailable')
    if (key === pins) {
      if (failWrite) throw new Error('synthetic write failed')
      writes++
    }
    storage.set(key, value)
  },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const paths = ['/v/a/Z.txt', '/v/z/a.txt', '/v/y/A.txt', '/v/c/file10', '/v/b/file2']
const byName = [paths[1], paths[2], paths[4], paths[3], paths[0]]
const kept = [paths[1], paths[2], paths[4]]
const states = ['missing', 'present', 'offline', 'missing', 'present']
const save = values => storage.set(pins, JSON.stringify(values))
const saved = () => JSON.parse(storage.get(pins))
const click = button => button.onclick({ stopPropagation() {} })
const checks = []
const inspect = async batch => {
  checks.push([...batch])
  return batch.map(path => states[paths.indexOf(path)] ?? 'present')
}
let deliver = false
await api.on('app://favorites', () => { if (deliver) return ui.refreshFavorites() })
async function open() {
  click(ui.searchHistoryView().querySelector('.favorites-trigger'))
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list')
  const [added, name] = modal.querySelectorAll('[data-order]')
  const cleanup = get('favorites-cleanup'), filter = get('file-list-filter')
  return {
    added, name, cleanup, filter, list, modal, undo: get('favorites-undo'),
    check: get('favorites-check-status'), status: modal.querySelector('[role="status"]'),
    close: () => click(get('recent-files-close')),
    displayed: () => Array.from(list.innerHTML.matchAll(/<code>(.*?)<\/code>/gs), m => m[1]),
    search(value) { filter.value = value; filter.oninput() },
    async confirm() {
      assert.equal(cleanup.hidden, false)
      const before = writes
      await click(cleanup)
      assert.equal(cleanup.innerHTML, T.favorites_cleanup_confirm)
      assert.equal(writes, before)
      await click(cleanup)
    },
  }
}

// Unindexed imports cannot be classified as missing by browser preview.
save(paths)
const preview = await open()
assert.ok(preview.cleanup.hidden)
assert.equal(preview.check.textContent, T.favorites_check_failed)
preview.close()
api.checkFavoritePaths = inspect
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  deliver = locale !== 'en'
  storage.delete(preference)
  save(paths)
  checks.length = 0
  const before = writes
  const first = await open()
  assert.deepEqual(checks, [paths])
  assert.equal(first.added['aria-pressed'], 'true')
  assert.ok(first.modal.html.includes('aria-label="' + T.favorites_sort + '"'))
  assert.deepEqual(first.displayed(), paths)
  for (const label of [T.favorites_added_order, T.favorites_name_order, T.favorites_cleanup]) {
    assert.ok(first.modal.html.includes('>' + label + '</button>'))
  }
  assert.equal(first.check.textContent, T.favorites_missing_count(2))
  assert.equal(first.cleanup.textContent, T.favorites_cleanup_count(2))
  assert.equal(first.list.innerHTML.match(/class="favorite-missing"/g).length, 2)
  assert.ok(first.list.innerHTML.includes('aria-label="' + T.menu_open + ' · ' + paths[0] + ' · ' + T.favorites_missing + '"'))
  assert.ok(first.list.innerHTML.includes(T.favorites_offline))
  const clear = first.modal.querySelector('#recent-files-clear')
  await click(clear)
  await click(first.cleanup)
  assert.ok(!clear.classList.contains('armed'))
  await click(clear)
  assert.ok(!first.cleanup.classList.contains('armed'))
  await click(first.name)
  assert.ok(!clear.classList.contains('armed'))
  assert.deepEqual(first.displayed(), byName)
  assert.equal(storage.get(preference), 'name')
  assert.deepEqual(saved(), paths)
  await click(first.modal.querySelector('#favorites-copy-markdown'))
  assert.deepEqual(Array.from(copied.matchAll(/file:\/\/(\/[^)]+)/g), m => m[1]), byName)
  await click(first.cleanup)
  first.search('file')
  assert.ok(first.cleanup.hidden && first.check.hidden && !first.cleanup.classList.contains('armed'))
  assert.deepEqual(first.displayed(), [paths[4], paths[3]])
  assert.equal(first.list.innerHTML.match(/class="favorite-missing"/g).length, 1)
  first.search('')
  assert.deepEqual(checks, [paths])
  await click(first.cleanup)
  first.close()
  assert.equal(writes, before)

  const dialog = await open()
  assert.equal(dialog.name['aria-pressed'], 'true')
  assert.deepEqual(dialog.displayed(), byName)
  await dialog.confirm()
  assert.deepEqual(checks[2], paths)
  assert.deepEqual(saved(), kept)
  assert.deepEqual([...ui.state.favorites], kept)
  assert.equal(writes, before + 1)
  assert.ok(dialog.cleanup.hidden && !dialog.undo.hidden)
  assert.equal(dialog.undo.textContent, T.favorites_undo_cleanup)
  assert.equal(dialog.status.textContent, T.favorites_cleaned_partial(2, 1))
  assert.equal(document.activeElement, dialog.filter)
  dialog.search('Z.txt')
  await click(dialog.added)
  await click(dialog.undo)
  assert.equal(writes, before + 2)
  assert.deepEqual(saved(), paths)
  assert.deepEqual(dialog.displayed(), [paths[0]])
  assert.equal(dialog.status.textContent, T.favorites_restored)
  assert.ok(dialog.undo.hidden)
  dialog.search('')
  assert.deepEqual(dialog.displayed(), paths)
  assert.ok(!dialog.cleanup.hidden)
  dialog.close()
  const restored = await open()
  assert.equal(restored.added['aria-pressed'], 'true')
  assert.deepEqual(restored.displayed(), paths)
  restored.close()
}

// A successful check with no missing paths keeps the preview quiet and does
// not expose a destructive cleanup action.
api.checkFavoritePaths = async batch => batch.map(() => 'present')
save(paths)
const noMissing = await open()
assert.equal(noMissing.check.textContent, '')
assert.ok(noMissing.cleanup.hidden)
assert.equal(noMissing.cleanup.textContent, T.favorites_cleanup)
assert.doesNotMatch(noMissing.list.innerHTML, /class="favorite-missing"/)
noMissing.close()
api.checkFavoritePaths = inspect

deliver = false
storage.set(preference, 'corrupt')
const before = writes
const fail = async () => { throw new Error('synthetic I/O failure') }
for (const check of [fail, async () => null, async () => ['missing'],
  async () => [...states, 'present'], async () => ['missing', null, ...states.slice(2)], async () => Array(5)]) {
  api.checkFavoritePaths = check
  const dialog = await open()
  assert.equal(dialog.added['aria-pressed'], 'true')
  assert.ok(dialog.cleanup.hidden && !dialog.list.innerHTML.includes(T.favorites_missing))
  assert.equal(dialog.check.textContent, T.favorites_check_failed)
  await click(dialog.cleanup)
  await click(dialog.cleanup)
  dialog.close()
}
// Recheck at confirmation. Do not remove recovered paths or newly missing ones.
for (const check of [fail, async () => ['present', 'missing', ...states.slice(2)]]) {
  api.checkFavoritePaths = inspect
  const dialog = await open()
  api.checkFavoritePaths = check
  await dialog.confirm()
  if (check === fail) {
    assert.equal(dialog.check.textContent, T.favorites_check_failed)
    assert.ok(dialog.cleanup.hidden)
  } else assert.equal(dialog.status.textContent, T.favorites_recheck)
  assert.ok(dialog.undo.hidden)
  dialog.close()
}
assert.equal(writes, before)
assert.deepEqual(saved(), paths)

// A later refresh wins over a slow old reply.
let finish
api.checkFavoritePaths = () => new Promise(resolve => { finish = resolve })
const delayed = await open()
assert.ok(delayed.cleanup.hidden)
assert.equal(delayed.check.textContent, T.favorites_checking)
api.checkFavoritePaths = fail
await ui.refreshFavorites()
finish(states)
await wait(0)
assert.ok(delayed.cleanup.hidden)
assert.equal(delayed.check.textContent, T.favorites_check_failed)
delayed.close()
api.checkFavoritePaths = inspect
const closing = await open()
api.checkFavoritePaths = () => new Promise(resolve => { finish = resolve })
await click(closing.cleanup)
const pendingCleanup = click(closing.cleanup)
closing.close()
api.checkFavoritePaths = inspect
const reopened = await open()
finish(states)
await pendingCleanup
assert.deepEqual(reopened.displayed(), paths)
assert.ok(reopened.undo.hidden && !reopened.cleanup.hidden)
assert.equal(writes, before)
reopened.close()

// A missed notification can race either the native check or the guarded write.
const newer = ['/v/other', ...paths]
const changed = await open()
save(newer)
api.checkFavoritePaths = async batch => {
  if (batch.length !== newer.length) throw new Error('favorites_changed')
  return inspect(batch)
}
await changed.confirm()
await wait(0)
assert.deepEqual(changed.displayed(), newer)
assert.equal(changed.status.textContent, T.favorites_changed)
assert.equal(writes, before)
changed.close()
save(paths)
api.checkFavoritePaths = inspect
const stale = await open()
save(newer)
await stale.confirm()
assert.ok(stale.undo.hidden)
assert.deepEqual(saved(), newer)
assert.equal(writes, before)
stale.close()

save(paths)
const retry = await open()
failWrite = true
await retry.confirm()
assert.deepEqual(saved(), paths)
assert.equal(retry.status.textContent, T.favorites_error)
failWrite = false
await retry.confirm()
failWrite = true
await click(retry.undo)
assert.deepEqual(saved(), kept)
assert.ok(!retry.undo.hidden)
failWrite = false
save(newer)
await click(retry.undo)
assert.deepEqual(saved(), newer)
assert.ok(retry.undo.hidden)
assert.equal(retry.status.textContent, T.favorites_changed)
retry.close()

// The guarded write already saved the complete list if a follow-up read fails.
save(paths)
const noRead = await open()
const read = api.favorites
api.favorites = fail
await noRead.confirm()
assert.deepEqual(noRead.displayed(), kept)
assert.ok(!noRead.undo.hidden)
await click(noRead.undo)
assert.deepEqual(noRead.displayed(), paths)
assert.deepEqual(saved(), paths)
api.favorites = read
noRead.close()

// A failed favorites read invalidates the visible snapshot. Sorting and
// filtering must not bring back rows or destructive actions from the old one.
save(paths)
api.checkFavoritePaths = inspect
const failedReadDialog = await open()
assert.deepEqual(failedReadDialog.displayed(), paths)
api.favorites = fail
await assert.rejects(ui.refreshFavorites(), /synthetic I\/O failure/)
await wait(0)
assert.deepEqual(failedReadDialog.displayed(), [])
assert.ok(failedReadDialog.cleanup.hidden && failedReadDialog.modal.querySelector('#recent-files-clear').hidden)
failedReadDialog.search('file')
await click(failedReadDialog.name)
assert.deepEqual(failedReadDialog.displayed(), [])
assert.ok(failedReadDialog.cleanup.hidden && failedReadDialog.modal.querySelector('#recent-files-clear').hidden)
failedReadDialog.close()
api.favorites = read

// A stale path-check reply cannot re-enable cleanup after a newer favorites
// read failed and replaced the snapshot.
save(paths)
let finishExpired
api.checkFavoritePaths = () => new Promise(resolve => { finishExpired = resolve })
const expiredCheck = await open()
assert.equal(expiredCheck.check.textContent, T.favorites_checking)
api.favorites = fail
await assert.rejects(ui.refreshFavorites(), /synthetic I\/O failure/)
await wait(0)
assert.deepEqual(expiredCheck.displayed(), [])
assert.ok(expiredCheck.cleanup.hidden)
finishExpired(states)
await wait(0)
assert.ok(expiredCheck.cleanup.hidden)
assert.ok(!expiredCheck.list.innerHTML.includes(T.favorites_missing))
expiredCheck.close()
api.favorites = read

// A successful cleanup or clear followed by an external add is completed,
// keeps the newer list, and never exposes an obsolete undo snapshot.
save(paths)
storage.set(preference, 'added')
let exposeNewer = false
api.favorites = async () => exposeNewer ? newer : paths
api.checkFavoritePaths = inspect
const originalReplace = api.replaceFavoritesIfUnchanged
api.replaceFavoritesIfUnchanged = async (expected, next) => {
  const result = await originalReplace(expected, next)
  save(newer)
  exposeNewer = true
  return result
}
const changedAfterCleanup = await open()
await changedAfterCleanup.confirm()
assert.equal(changedAfterCleanup.status.textContent, T.favorites_completed_changed)
assert.ok(changedAfterCleanup.undo.hidden)
assert.deepEqual(changedAfterCleanup.displayed(), newer)
assert.deepEqual(saved(), newer)
changedAfterCleanup.close()
api.replaceFavoritesIfUnchanged = originalReplace

save(paths)
exposeNewer = false
const originalClear = api.clearFavorites
api.clearFavorites = async () => {
  const result = await originalClear()
  save(newer)
  exposeNewer = true
  return result
}
const changedAfterClear = await open()
const changedClearButton = changedAfterClear.modal.querySelector('#recent-files-clear')
await click(changedClearButton)
await click(changedClearButton)
assert.equal(changedAfterClear.status.textContent, T.favorites_completed_changed)
assert.ok(changedAfterClear.undo.hidden)
assert.deepEqual(changedAfterClear.displayed(), newer)
assert.deepEqual(saved(), newer)
changedAfterClear.close()
api.clearFavorites = originalClear
api.favorites = read

// Busy guards make repeated cleanup and undo clicks perform one write each.
save(paths)
const duplicate = await open()
const originalReplaceForDuplicate = api.replaceFavoritesIfUnchanged
let releaseDuplicate
const duplicateGate = new Promise(resolve => { releaseDuplicate = resolve })
api.replaceFavoritesIfUnchanged = (...args) => duplicateGate.then(() => originalReplaceForDuplicate(...args))
const duplicateBefore = writes
await click(duplicate.cleanup)
const duplicateFirst = click(duplicate.cleanup)
const duplicateSecond = click(duplicate.cleanup)
await duplicateSecond
assert.equal(writes, duplicateBefore)
releaseDuplicate()
await duplicateFirst
assert.equal(writes, duplicateBefore + 1)
assert.deepEqual(saved(), kept)

let releaseUndo
const undoGate = new Promise(resolve => { releaseUndo = resolve })
api.replaceFavoritesIfUnchanged = (...args) => undoGate.then(() => originalReplaceForDuplicate(...args))
const undoBefore = writes
const undoFirst = click(duplicate.undo)
const undoSecond = click(duplicate.undo)
await undoSecond
assert.equal(writes, undoBefore)
releaseUndo()
await undoFirst
assert.equal(writes, undoBefore + 1)
assert.deepEqual(saved(), paths)
duplicate.close()
api.replaceFavoritesIfUnchanged = originalReplaceForDuplicate

denyPreference = true
save([paths[3], paths[0]])
const allMissing = await open()
await click(allMissing.name)
assert.equal(allMissing.status.textContent, T.favorites_order_error)
assert.equal(allMissing.name['aria-pressed'], 'true')
await allMissing.confirm()
assert.deepEqual(saved(), [])
assert.ok(!allMissing.undo.hidden && allMissing.cleanup.hidden)
await click(allMissing.undo)
assert.deepEqual(saved(), [paths[3], paths[0]])
allMissing.close()

const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => { calls.push([cmd, args]); return states } }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?favorites=cleanup')
assert.deepEqual(await native.checkFavoritePaths(paths), states)
await native.replaceFavoritesIfUnchanged(paths, kept)
assert.deepEqual(calls, [
  ['check_favorite_paths', { paths }],
  ['replace_favorites_if_unchanged', { expected: paths, paths: kept }],
])
console.log('Favorites cleanup OK — badges, offline drives, recheck, undo, sort persistence, stale and failed batches, conflicts, 3 locales and IPC')
