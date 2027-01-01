// Synthetic files, preview storage and DOM. No native launcher or user data.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { FAVORITES_LIMIT, normalizeFavorites } from '../app/ui/favorites.js'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
assert.equal(FAVORITES_LIMIT, 100)
const a = '/virtual/one/A', b = '/virtual/two/A', c = '/virtual/one/a', d = '/virtual/資料 '
const bad = [null, false, 0, {}, [a], '', '/', 'relative', '/x/', '/x/.', '/x/../y', '/x//y', '/x\0a']
const mixed = [a, ...bad, b, a, c, d]
assert.deepEqual(normalizeFavorites(mixed), [a, b, c, d])
assert.deepEqual(normalizeFavorites({ path: a }), [])
const many = Array.from({ length: 110 }, (_, i) => '/virtual/' + i)
assert.deepEqual(normalizeFavorites([...bad, many[0], ...many]), many.slice(0, 100))

const key = 'lumen.preview.favorites', storage = new Map(), listeners = []
let failRead = false, failWrite = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem(k) {
    if (k === key && failRead) throw new Error('synthetic read failure')
    return storage.get(k) ?? null
  },
  setItem(k, value) {
    if (k === key && failWrite) throw new Error('synthetic write failure')
    storage.set(k, String(value))
  },
}
globalThis.addEventListener = (type, fn) => { if (type === 'storage') listeners.push(fn) }
const { api } = await import('../app/ui/bridge.js')
let events = 0
await api.on('app://favorites', () => events++)
assert.deepEqual(await api.favorites(), [])
for (const path of bad) await assert.rejects(api.setFavorite(path, true), /invalid_favorite/)
await assert.rejects(api.setFavorite(a, 'true'), /invalid_favorite/)
await api.setFavorite(a, true)
await api.setFavorite(b, true)
await api.setFavorite(a, true)
await api.setFavorite(c, false)
assert.equal(events, 2)
const { api: restarted } = await import('../app/ui/bridge.js?favorites=restart')
assert.deepEqual(await restarted.favorites(), [b, a])
const boot = await restarted.snapshot()
assert.deepEqual(boot.config.favorites, [b, a])
boot.config.favorites.pop()
assert.deepEqual(await restarted.favorites(), [b, a])
for (const view of ['settings', 'quick']) assert.ok(!('favorites' in (await api.snapshot(view)).config))
assert.equal((await api.snapshot('settings', 0)).config, null)
storage.set(key, JSON.stringify(mixed))
assert.deepEqual((await api.snapshot()).config.favorites, [a, b, c, d])
const original = storage.get(key)
for (const mode of ['read', 'write']) {
  failRead = mode === 'read'
  failWrite = mode === 'write'
  if (failRead) assert.deepEqual((await api.snapshot()).config.favorites, [])
  await assert.rejects(api.setFavorite(a, false), /synthetic/)
  await assert.rejects(api.setFavorite('/new', true), /synthetic/)
  await assert.rejects(api.clearFavorites(), /synthetic/)
  assert.equal(storage.get(key), original)
  assert.equal(events, 2)
}
failRead = failWrite = false
storage.set(key, '{broken')
await assert.rejects(api.clearFavorites(), SyntaxError)
assert.equal(storage.get(key), '{broken')
storage.delete(key)
for (const path of many.slice(0, 100)) await api.setFavorite(path, true)
await api.setFavorite(many[0], true)
await assert.rejects(api.setFavorite(many[100], true), /favorites_full/)
assert.deepEqual(await api.favorites(), many.slice(0, 100).reverse())
await api.setFavorite(many[0], false)
await api.setFavorite(many[100], true)
assert.deepEqual(await api.favorites(), many.slice(1, 101).reverse())
await api.clearFavorites()
assert.deepEqual(await restarted.favorites(), [])

const fixture = await import('./file-list-fixture.mjs')
const { element, ui } = fixture
const files = await api.recent(10000)
const hit = files.find(file => !file.offline)
const offline = files.find(file => file.offline).path
const missing = '/virtual/<gone>&".pdf'
const row = element(), star = element(), results = element()
row.dataset = { path: hit.path, i: '0' }
row.closest = selector => selector === '.row' ? row : null
star.closest = selector => selector === '.row' ? row : selector === '.file-star' ? star : null
results.classList.add('results')
globalThis.innerWidth = 960
globalThis.innerHeight = 600
globalThis.removeEventListener = () => {}
document.querySelector = selector => selector === '#rows' ? { querySelectorAll: () => [star] }
  : selector === '#menu' ? fixture.modal : null
ui.bindRows(results, () => [hit])
const clickStar = (detail = 1) => {
  results.handlers.focusin({ target: star })
  return results.handlers.click({ target: star, detail })
}
async function keyboardMenu(action, label) {
  results.handlers.keydown({ key: 'F10', shiftKey: true, target: row, preventDefault() {}, stopPropagation() {} })
  assert.ok(fixture.modal.html.includes(`data-a="${action}">${label}</button>`))
  const button = { dataset: { a: action } }
  fixture.modal.onclick({ target: { closest: () => button } })
  await wait(0)
  assert.equal(fixture.modal, null)
}
const click = button => button.onclick({ stopPropagation() {} })
const close = opener => {
  fixture.modal.handlers.keydown({ key: 'Escape', stopPropagation() {}, preventDefault() {} })
  assert.equal(fixture.modal, null)
  assert.equal(document.activeElement, opener)
}
async function openList(trigger) {
  click(trigger)
  await wait(0)
  const { modal } = fixture
  const list = modal.querySelector('.recent-files-list')
  const action = (a, i) => {
    const button = { dataset: { a }, closest: () => ({ dataset: { i } }) }
    return list.onclick({ target: { closest: () => button } })
  }
  return { modal, list, action, status: modal.querySelector('[role="status"]'), clear: modal.querySelector('#recent-files-clear') }
}

// Deliver one external change, then test local writes without notifications.
let deliver = true
await api.on('app://favorites', () => { if (deliver) return ui.refreshFavorites() })
storage.set(key, JSON.stringify([hit.path]))
listeners[0]({ key })
await wait(0)
assert.equal(star['aria-pressed'], 'true')
deliver = false
const read = api.favorites
let finish
api.favorites = () => new Promise(resolve => { finish = resolve })
const stale = ui.refreshFavorites()
api.favorites = read
await clickStar()
finish([hit.path])
await stale
assert.equal(star['aria-pressed'], 'false')
let rejectRead
api.favorites = () => new Promise((resolve, reject) => { rejectRead = reject })
const failedRead = ui.refreshFavorites()
api.favorites = read
await ui.refreshFavorites()
rejectRead(new Error('superseded read'))
await failedRead

for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  await api.clearRecentFiles()
  const section = ui.searchHistoryView()
  const recent = section.querySelector('.recent-files-trigger')
  const trigger = section.querySelector('.favorites-trigger')
  assert.ok(section.html.includes(T.favorites_title))
  const markup = () => ui.rowHTML(hit, 0, { age: () => '' })
  assert.ok(markup().includes(T.favorite_add))
  await clickStar()
  assert.deepEqual(await api.favorites(), [hit.path])
  assert.ok(markup().includes(T.favorite_remove))
  assert.equal(star.title, T.favorite_remove)
  assert.equal(star['aria-pressed'], 'true')
  assert.equal(ui.notices.at(-1), T.favorite_added)
  await clickStar(2)
  results.handlers.dblclick({ target: star })
  assert.deepEqual(await api.favorites(), [hit.path])
  assert.deepEqual(await api.recentFiles(), [])
  assert.equal(ui.state.selectedPaths.size, 0)
  await clickStar()
  assert.equal(ui.notices.at(-1), T.favorite_removed)
  assert.deepEqual(await api.favorites(), [])
  await keyboardMenu('pin', T.favorite_add)
  assert.deepEqual(await api.favorites(), [hit.path])
  await keyboardMenu('unpin', T.favorite_remove)
  assert.deepEqual(await api.favorites(), [])
  await api.open(hit.path)
  const history = await openList(recent)
  assert.ok(history.list.innerHTML.includes(T.favorite_add))
  await history.action('favorite', 0)
  assert.equal(history.status.textContent, T.favorite_added)
  assert.equal(star.title, T.favorite_remove)
  assert.ok(history.list.innerHTML.includes(T.favorite_remove))
  await history.action('favorite', 0)
  assert.equal(history.status.textContent, T.favorite_removed)
  assert.deepEqual(await api.favorites(), [])
  await history.action('favorite', 0)
  assert.equal((await api.recentFiles())[0].openCount, 1)
  await history.action('remove', 0)
  await api.clearRecentFiles()
  await api.clearSearchHistory()
  assert.deepEqual(await api.favorites(), [hit.path])
  close(recent)

  await ui.act('pin', offline, true)
  await ui.act('pin', missing)
  const pins = await openList(trigger)
  assert.equal(document.activeElement, pins.modal.querySelector('#file-list-filter'))
  assert.ok(pins.modal.html.includes(T.favorites_hint(100)))
  assert.deepEqual(pins.modal.querySelectorAll('[data-order]').map(b => b.dataset.order), ['added', 'name'])
  assert.ok(pins.list.innerHTML.includes('&lt;gone&gt;&amp;&quot;.pdf'))
  assert.ok(!pins.list.innerHTML.includes('<gone>'))
  await pins.action('open', 0)
  assert.equal(pins.status.textContent, T.recent_files_missing('<gone>&".pdf'))
  await pins.action('open', 1)
  assert.equal(pins.status.textContent, T.offline_action)
  assert.deepEqual(await api.recentFiles(), [])
  await pins.action('open', 2)
  assert.equal((await api.recentFiles())[0].path, hit.path)
  assert.deepEqual(await api.favorites(), [missing, offline, hit.path])
  failWrite = true
  await pins.action('remove', 0)
  assert.equal(pins.status.textContent, T.favorites_error)
  await click(pins.clear)
  await click(pins.clear)
  assert.equal(pins.status.textContent, T.favorites_error)
  assert.deepEqual(await api.favorites(), [missing, offline, hit.path])
  failWrite = false
  await pins.action('remove', 0)
  assert.deepEqual(await api.favorites(), [offline, hit.path])
  assert.ok(!pins.list.innerHTML.includes('&lt;gone&gt;'))
  await click(pins.clear)
  assert.deepEqual(await api.favorites(), [offline, hit.path])
  await click(pins.clear)
  assert.ok(pins.clear.hidden && pins.list.innerHTML.includes(T.favorites_empty))
  assert.equal(pins.status.textContent, T.favorites_cleared)
  assert.equal(star['aria-pressed'], 'false')
  assert.equal((await api.recentFiles())[0].openCount, 1)
  close(trigger)
  storage.set(key, JSON.stringify(many))
  await clickStar()
  assert.equal(ui.notices.at(-1), T.favorites_full(100))
  assert.deepEqual(await api.favorites(), many.slice(0, 100))
  await api.clearFavorites()
}

const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => calls.push([cmd, args]) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?favorites=native')
await native.favorites()
await native.setFavorite(a, true)
await native.setFavorite(a, false)
await native.clearFavorites()
assert.deepEqual(calls, [
  ['favorites', undefined], ['set_favorite', { path: a, pinned: true }],
  ['set_favorite', { path: a, pinned: false }], ['clear_favorites', undefined],
])
console.log('Favorites OK — exact paths, 100 pins, persistence, rollback, snapshots, events, search and recent toggles, dialog, 3 locales and IPC')
