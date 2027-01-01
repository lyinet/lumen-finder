// In-memory preview storage, synthetic dialog and virtual paths only.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { FAVORITES_LIMIT } from '../app/ui/favorites.js'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const key = 'lumen.preview.favorites'
const recent = 'lumen.preview.recent_files'
const history = JSON.stringify([{ path: '/virtual/recent', openCount: 2, lastOpened: 123 }])
const storage = new Map([[recent, history]])
const paths = ['/virtual/Z', '/virtual/a', '/virtual/A', '/virtual/資料\r\n ', '/virtual/Cafe\u0301']
const full = [...paths, ...Array.from({ length: FAVORITES_LIMIT - paths.length }, (_, i) => '/virtual/' + i)]
let writes = 0, events = 0, failWrite = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => storage.get(k) ?? null,
  setItem(k, value) {
    assert.equal(k, key)
    if (failWrite) throw new Error('synthetic write failure')
    writes++
    storage.set(k, value)
  },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const click = button => button.onclick({ stopPropagation() {} })
const saved = () => JSON.parse(storage.get(key))
let deliver = false
await api.on('app://favorites', () => {
  events++
  if (deliver) return ui.refreshFavorites()
})
async function open() {
  click(ui.searchHistoryView().querySelector('.favorites-trigger'))
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const clear = get('recent-files-clear')
  const undo = get('favorites-undo')
  assert.ok(modal.html.includes(T.favorites_clear))
  assert.ok(modal.html.includes('id="favorites-undo" hidden>' + T.favorites_undo))
  assert.ok(undo.hidden)
  return {
    clear, undo, modal, filter: get('file-list-filter'), close: get('recent-files-close'),
    status: modal.querySelector('[role="status"]'), list: modal.querySelector('.recent-files-list'),
    async confirm() {
      assert.ok(!clear.hidden)
      await click(clear)
      assert.equal(clear.innerHTML, T.favorites_clear_confirm)
      assert.notEqual(clear.innerHTML, T.activity_confirm)
      await click(clear)
    },
  }
}

for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  deliver = locale !== 'en'
  storage.set(key, '[]')
  const before = writes
  const empty = await open()
  assert.ok(empty.clear.hidden && empty.list.innerHTML.includes(T.favorites_empty))
  await click(empty.undo)
  assert.deepEqual(await api.clearFavorites(), [])
  click(empty.close)

  storage.set(key, JSON.stringify(paths))
  const first = await open()
  await click(first.clear)
  assert.ok(first.clear.classList.contains('armed'))
  first.filter.value = 'virtual'
  first.filter.oninput()
  assert.ok(first.clear.hidden && !first.clear.classList.contains('armed'))
  first.filter.value = ''
  first.filter.oninput()
  await click(first.clear)
  click(first.close)
  assert.deepEqual(saved(), paths)
  assert.equal(writes, before)

  const dialog = await open()
  const { clear, undo, filter, list, status, modal, close } = dialog
  failWrite = true
  await dialog.confirm()
  assert.ok(undo.hidden && !clear.hidden)
  assert.equal(status.textContent, T.favorites_error)
  assert.deepEqual(saved(), paths)
  failWrite = false
  // An unseen change before confirmation must be part of the cleared snapshot.
  storage.set(key, JSON.stringify(full))
  await dialog.confirm()
  assert.equal(writes, before + 1)
  assert.deepEqual(saved(), [])
  assert.ok(clear.hidden && !undo.hidden && list.innerHTML.includes(T.favorites_empty))
  assert.equal(status.textContent, T.favorites_cleared)
  assert.equal(document.activeElement, filter)
  close.focus()
  modal.handlers.keydown({ key: 'Tab', shiftKey: true, stopPropagation() {}, preventDefault() {} })
  assert.equal(document.activeElement, undo)

  failWrite = true
  await click(undo)
  assert.equal(status.textContent, T.favorites_error)
  assert.ok(!undo.hidden && !undo.disabled)
  assert.deepEqual(saved(), [])
  failWrite = false
  const restoring = click(undo)
  await click(undo)
  await restoring
  assert.equal(writes, before + 2)
  assert.equal(events, writes)
  assert.deepEqual(saved(), full)
  assert.deepEqual([...ui.state.favorites], full)
  assert.deepEqual([...list.innerHTML.matchAll(/<code>(.*?)<\/code>/gs)].map(m => m[1]), full)
  assert.ok(undo.hidden && !clear.hidden)
  assert.equal(status.textContent, T.favorites_restored)
  assert.equal(document.activeElement, filter)
  await click(undo)
  assert.equal(writes, before + 2)
  click(close)

  const reopened = await open()
  assert.deepEqual([...ui.state.favorites], full)
  await reopened.confirm()
  click(reopened.close)
  const closed = await open()
  assert.ok(closed.clear.hidden && closed.undo.hidden)
  click(closed.close)
  assert.equal(storage.get(recent), history)
}

// Missed notifications must not allow a partial restore or overwrite newer pins.
deliver = false
storage.set(key, JSON.stringify(paths))
const dialog = await open()
await dialog.confirm()
await assert.rejects(api.importFavorites([paths[0], 'relative'], { onlyIfEmpty: true }), /invalid_favorite/)
assert.deepEqual(saved(), [])
await api.setFavorite('/virtual/new', true)
const before = writes
await click(dialog.undo)
assert.equal(dialog.status.textContent, T.favorites_changed)
assert.ok(dialog.undo.hidden && !dialog.clear.hidden)
assert.deepEqual(saved(), ['/virtual/new'])
assert.equal(writes, before)
await dialog.confirm()
await api.importFavorites(paths)
await ui.refreshFavorites()
assert.ok(dialog.undo.hidden)
await api.clearFavorites()
await ui.refreshFavorites()
assert.ok(dialog.undo.hidden)
click(dialog.close)

// Filtering during the reload must not invalidate Undo based on stale rows.
storage.set(key, JSON.stringify(paths))
const pending = await open()
const read = api.favorites
let completeRead
api.favorites = () => new Promise(resolve => { completeRead = resolve })
await click(pending.clear)
const clearing = click(pending.clear)
await wait(0)
assert.deepEqual(saved(), [])
pending.filter.value = 'virtual'
pending.filter.oninput()
api.favorites = read
completeRead([])
await clearing
assert.ok(!pending.undo.hidden, 'filtering during refresh must preserve Undo')
await click(pending.undo)
assert.deepEqual(saved(), paths)
assert.equal(pending.filter.value, 'virtual')
assert.ok(pending.clear.hidden && pending.undo.hidden)
click(pending.close)

// A failed read after either confirmed write must still leave a usable dialog.
storage.set(key, JSON.stringify(paths))
const retry = await open()
api.favorites = async () => { throw new Error('synthetic refresh failure') }
await retry.confirm()
assert.ok(!retry.undo.hidden && retry.clear.hidden)
await click(retry.undo)
assert.ok(retry.undo.hidden && !retry.clear.hidden)
assert.deepEqual([...ui.state.favorites], paths)
api.favorites = read
click(retry.close)
assert.equal(events, writes)
assert.equal(storage.get(recent), history)

click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
await wait(0)
assert.doesNotMatch(fixture.modal.html, /id="favorites-undo"/)
click(fixture.modal.querySelector('#recent-files-close'))
const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => { calls.push([cmd, args]); return paths } }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?favorites=undo')
await native.importFavorites(await native.clearFavorites(), { onlyIfEmpty: true })
assert.deepEqual(calls, [['clear_favorites', undefined], ['import_favorites', { paths, onlyIfEmpty: true }]])
console.log('Favorites undo OK — cancellation, empty state, order, persistence, failed writes, newer pins, focus, 3 locales and IPC')
