// Synthetic preview data, in-memory storage and a virtual dialog only.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'
import {
  RECENT_FILES_LIMIT, normalizeRecentFiles, recordRecentFile, removeRecentFile, sortRecentFiles,
} from '../app/ui/recent-files.js'

assert.equal(LANG, 'en')
assert.equal(RECENT_FILES_LIMIT, 50)
const entry = (path, openCount, lastOpened) => ({ path, openCount, lastOpened })
const a = '/virtual/one/report.pdf', b = '/virtual/two/report.pdf', c = '/virtual/資料 & notes '
const newest = entry(c, 1, 300), older = entry(a, 3, 100), middle = entry(b, 3, 200)
const invalid = [
  null, 7, 'x', {}, [], [a, 1, 50],
  ...[false, 0, null, '', ' ', '/', 'file', '/x/', '/./x', '/x/../y', '/x//y', '/x\0a'].map(path => entry(path, 1, 1)),
  ...[-1, 0, 0.1, NaN, '1', null, true, Infinity, 2 ** 32].map(n => entry('/bad', n, 2)),
  ...[-1, 0, 0.1, NaN, '2', null, true, Infinity, 8640000000000001].map(n => entry('/bad', 1, n)),
]
const raw = Object.freeze([older, ...invalid, entry(a, 20, 50), { ...newest, extra: true }, middle])
assert.deepEqual(normalizeRecentFiles(raw), [newest, middle, older])
assert.deepEqual(normalizeRecentFiles({ files: raw }), [])
assert.deepEqual(normalizeRecentFiles([{ ...older, pinned: 'true' }, { ...newest, pinned: false }]), [newest, older])
assert.deepEqual(sortRecentFiles([{ ...older, pinned: true }, newest], 'recent'), [newest, { ...older, pinned: true, pinOrder: 0 }])
assert.deepEqual(sortRecentFiles(raw, 'frequent'), [middle, older, newest])
assert.deepEqual(sortRecentFiles(raw, 'recent'), [newest, middle, older])
const reopened = recordRecentFile(raw, a, 300)
assert.deepEqual(reopened, [entry(a, 4, 300), newest, middle])
assert.deepEqual(removeRecentFile(reopened, a), [newest, middle])
assert.deepEqual(recordRecentFile(reopened, '/x/../y', 500), reopened)
assert.deepEqual(recordRecentFile(reopened, a, 0), reopened)
assert.equal(recordRecentFile([entry(a, 0xffffffff, 1)], a, 2)[0].openCount, 0xffffffff)
let many = [entry(a, 999, 1)]
for (let i = 2; i <= 65; i++) many = recordRecentFile(many, '/virtual/' + i, i)
assert.deepEqual(many.map(f => f.lastOpened), Array.from({ length: 50 }, (_, i) => 65 - i))
assert.equal(sortRecentFiles([older, ...many, entry(a, 999, 1)], 'recent').length, 50)
assert.equal(sortRecentFiles([...many, entry(a, 999, 1)], 'frequent')[0].path, '/virtual/65')

// Removing a pin cannot bring an already evicted record back into history.
const overflow = [...many, { ...entry(a, 3, 1), pinned: true }]
assert.deepEqual(normalizeRecentFiles(overflow), many)
assert.deepEqual(removeRecentFile(overflow, many[0].path), many.slice(1))
const tiedPins = [newest, middle, older].map((f, i) => ({ ...f, pinned: true, pinOrder: [2, 0, 0][i] }))
assert.deepEqual(normalizeRecentFiles(tiedPins).map(f => f.pinOrder), [2, 0, 1])
assert.deepEqual(removeRecentFile(tiedPins, b).map(f => f.pinOrder), [1, 0])
assert.deepEqual(normalizeRecentFiles([{ ...older, pinOrder: 0 }]), [older])

const key = 'lumen.preview.recent_files'
const storage = new Map(), listeners = []
let failWrite = false, failRead = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: k => {
    if (k === key && failRead) throw new Error('synthetic read failed')
    return storage.get(k) ?? null
  },
  setItem(k, value) {
    if (k === key && failWrite) throw new Error('synthetic write failed')
    storage.set(k, String(value))
  },
}
globalThis.addEventListener = (type, fn) => { if (type === 'storage') listeners.push(fn) }
const { api } = await import('../app/ui/bridge.js')
const bridge = async id => (await import(`../app/ui/bridge.js?recent-files=${id}`)).api
const files = await api.recent(10000)
const paths = [...new Set(files.filter(file => !file.offline).map(file => file.path))]
const [first, second] = paths
const missing = '/virtual/<gone>&.pdf'
const events = []
await api.on('app://recent-files', () => events.push('changed'))
assert.deepEqual(await api.recentFiles(), [])
await api.recordSearchResult(first)
await api.reveal(first)
await api.quickLook(first)
await assert.rejects(api.open(missing), e => e === 'moved')
const offline = files.find(file => file.offline)
assert.ok(offline, 'preview must include a disconnected external drive')
await assert.rejects(api.open(offline.path), e => e === 'offline')
assert.deepEqual(await api.recentFiles(), [])
assert.deepEqual(events, [])
for (const path of [first, second, first]) assert.equal(await api.open(path), true)
assert.equal(events.length, 3)
const restarted = await bridge('restart')
const stored = await restarted.recentFiles()
assert.deepEqual(stored.map(f => [f.path, f.openCount]), [[first, 2], [second, 1]])
assert.ok(stored[0].lastOpened >= stored[1].lastOpened && stored[1].lastOpened > 0)
assert.ok(!('recent_files' in (await api.snapshot('settings')).config))
assert.ok(!('recent_files' in (await api.snapshot('quick')).config))
assert.equal((await api.snapshot()).settingsRevision, 0)
failWrite = true
assert.equal(await api.open(first), false)
await assert.rejects(api.deleteRecentFile(second), /synthetic write failed/)
await assert.rejects(api.clearRecentFiles(), /synthetic write failed/)
assert.deepEqual(await restarted.recentFiles(), stored)
assert.equal(events.length, 3)
failWrite = false
// Seed the existing store directly to exercise a cold read before any UI write.
storage.set(key, JSON.stringify([stored[0], { ...stored[1], pinned: true }]))
const cold = await bridge('pinned')
assert.equal((await cold.recentFiles())[1].pinned, true, 'lost pin on restart')
await cold.setRecentFilePinned(second, false)
assert.deepEqual(await api.recentFiles(), stored)
await api.setRecentFilePinned(second, true)
assert.deepEqual(await restarted.recentFiles(), [stored[0], { ...stored[1], pinned: true, pinOrder: 0 }])
failWrite = true
await assert.rejects(cold.setRecentFilePinned(second, false), /synthetic write failed/)
await assert.rejects(cold.setRecentFilePinned(first, true), /synthetic write failed/)
assert.deepEqual(await api.recentFiles(), [stored[0], { ...stored[1], pinned: true, pinOrder: 0 }])
failWrite = false
await cold.open(second)
const [reopenedPin] = await restarted.recentFiles()
assert.equal(reopenedPin.path, second)
assert.equal(reopenedPin.pinned, true)
assert.equal(reopenedPin.openCount, 2)
await restarted.deleteRecentFile(second)
await cold.setRecentFilePinned(second, true) // stale menu must never recreate a removed path
assert.deepEqual(await api.recentFiles(), [stored[0]])
await api.open(second)
assert.ok(!(await restarted.recentFiles())[0].pinned)
// Missing and offline have distinct meanings. Clearing a stale pin keeps history.
const gonePin = { ...entry(missing, 1, 3), pinned: true }
const offlinePin = { ...entry(offline.path, 1, 2), pinned: true }
storage.set(key, JSON.stringify([gonePin, offlinePin]))
assert.deepEqual(await api.recentFiles(), [entry(missing, 1, 3), { ...offlinePin, pinOrder: 0 }])
assert.deepEqual(JSON.parse(storage.get(key)), [entry(missing, 1, 3), { ...offlinePin, pinOrder: 0 }])
await assert.rejects(cold.setRecentFilePinned(missing, true), e => e === 'moved')
await api.clearRecentFiles()
assert.deepEqual(await restarted.recentFiles(), [])
storage.set(key, JSON.stringify(stored))
const activityBeforeRemoval = await api.fileActivity()
const indexedBeforeRemoval = await api.recentlyOpened(8)
await restarted.deleteRecentFile(first)
assert.deepEqual(await api.recentFiles(), [stored[1]])
assert.deepEqual(await api.fileActivity(), activityBeforeRemoval)
assert.deepEqual(await api.recentlyOpened(8), indexedBeforeRemoval)
await api.clearRecentFiles()
assert.deepEqual(await restarted.recentFiles(), [])
assert.ok((await api.fileActivity()).recent.length)
await api.open(paths[0])
await api.setRecentFilePinned(paths[0], true)
for (const path of paths.slice(1, 55)) await api.open(path)
assert.ok(!(await restarted.recentFiles()).some(file => file.pinned))
assert.deepEqual((await restarted.recentFiles()).map(f => f.path), paths.slice(5, 55).reverse())
storage.set(key, JSON.stringify(raw))
assert.deepEqual(await api.recentFiles(), [newest, middle, older])
const before = events.length
listeners[0]({ key })
assert.equal(events.length, before + 1)

// A read failure must stop every modifying path before it can write an empty
// replacement. The valid serialized record remains byte-for-byte unchanged.
const preservedRaw = storage.get(key)
failRead = true
await assert.rejects(api.setRecentFilePinned(first, true), /recent_files_read_failed/)
await assert.rejects(api.recentFiles(), /recent_files_read_failed/)
await assert.rejects(api.deleteRecentFile(first), /recent_files_read_failed/)
await assert.rejects(api.clearRecentFiles(), /recent_files_read_failed/)
assert.equal(await api.open(first), false)
assert.equal(storage.get(key), preservedRaw)
failRead = false
storage.set(key, 'invalid json')
await assert.rejects(api.recentFiles(), /recent_files_read_failed/)
storage.set(key, JSON.stringify(raw))
assert.deepEqual(await api.recentFiles(), [newest, middle, older])

// Run the actual search-page trigger, sort buttons, row handlers and
// confirmation against the preview bridge, without booting a real window.
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
let deliverRecentEvents = true
await api.on('app://recent-files', () => { if (deliverRecentEvents) ui.fileListDialog?.recentChanged() })
const click = button => button.onclick({ stopPropagation() {} })
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  storage.set(key, JSON.stringify([entry(missing, 1, 3), entry(offline.path, 1, 2), entry(first, 3, 1)]))
  const section = ui.searchHistoryView()
  assert.ok(section.html.includes(T.recent_files_title))
  const trigger = section.querySelector('.recent-files-trigger')
  click(trigger)
  await wait(0)
  const { modal } = fixture
  const list = modal.querySelector('.recent-files-list')
  const status = modal.querySelector('[role="status"]')
  const [recent, frequent] = modal.querySelectorAll('[data-order]')
  assert.equal(document.activeElement, modal.querySelector('#file-list-filter'))
  assert.ok(modal.html.includes(T.recent_files_hint(50)))
  assert.ok(list.innerHTML.includes('&lt;gone&gt;&amp;.pdf') && !list.innerHTML.includes('<gone>'))
  const action = (a, i) => {
    const button = { dataset: { a }, closest: () => ({ dataset: { i } }) }
    return list.onclick({ target: { closest: () => button } })
  }
  // A late read from before a change must not overwrite the fresh list.
  const read = api.recentFiles
  let finish
  api.recentFiles = () => new Promise(resolve => { finish = resolve })
  const stale = ui.fileListDialog.recentChanged()
  api.recentFiles = read
  await ui.fileListDialog.recentChanged()
  finish([])
  await stale
  await action('open', 0)
  assert.equal(status.textContent, T.recent_files_missing('<gone>&.pdf'))
  assert.equal((await api.recentFiles())[0].openCount, 1)
  await action('open', 1)
  assert.equal(status.textContent, T.offline_action)
  assert.deepEqual((await api.recentFiles())[1], entry(offline.path, 1, 2))
  click(frequent)
  assert.equal(frequent['aria-pressed'], 'true')
  assert.ok(list.innerHTML.includes(T.recent_files_count('3')))
  assert.ok(list.innerHTML.indexOf(T.recent_files_count('3')) < list.innerHTML.indexOf('&lt;gone&gt;'))
  // The dialog must refresh after a successful reopen even when the native
  // change event is unavailable to this window.
  deliverRecentEvents = false
  await action('open', 0)
  assert.ok(list.innerHTML.includes(T.recent_files_count('4')))
  click(recent)
  failWrite = true
  await action('open', 0)
  assert.equal(status.textContent, T.recent_files_unsaved)
  await action('remove', 1)
  assert.equal(status.textContent, T.recent_files_error)
  failWrite = false
  await action('remove', 1)
  assert.ok(!list.innerHTML.includes('&lt;gone&gt;'))
  const clear = modal.querySelector('#recent-files-clear')
  await click(clear)
  assert.deepEqual((await api.recentFiles()).map(f => f.path), [first, offline.path])
  await click(clear)
  assert.ok(clear.hidden && list.innerHTML.includes(T.recent_files_empty))
  assert.deepEqual(await api.recentFiles(), [])
  modal.handlers.keydown({ key: 'Escape', stopPropagation() {}, preventDefault() {} })
  assert.equal(fixture.modal, null)
  assert.equal(document.activeElement, trigger)
}

// Cleanup checks the whole history, never the displayed order or the index.
// Simulate missing metadata even for a file that still exists.
const history = [entry(missing, 1, 4), { ...offlinePin, pinOrder: 0 }, entry(first, 9, 1), entry(b, 3, 3)]
const expected = normalizeRecentFiles(history)
const targets = [missing, b]
const kept = expected.slice(2)
const metadata = api.fileListMetadata
api.fileListMetadata = async () => []
const unlistedDrive = { ...entry('/Volumes/OfflineFixture/unlisted.pdf', 1, 1), pinned: true, pinOrder: 0 }
storage.set(key, JSON.stringify([unlistedDrive]))
assert.deepEqual(await api.recentFiles(), [unlistedDrive])
assert.deepEqual(await api.checkRecentPaths([unlistedDrive]), ['offline'])
storage.set(key, JSON.stringify(expected))
assert.deepEqual(await api.checkRecentPaths(expected), expected.map(({ path }) =>
  targets.includes(path) ? 'missing' : path === offline.path ? 'offline' : 'present'))
for (const wrong of [[], [missing], [first, b], [missing, missing], [offline.path, b]]) {
  await assert.rejects(api.removeMissingRecentFiles(expected, wrong), /recent_files_changed/)
}
assert.deepEqual(await restarted.recentFiles(), expected)
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  storage.set(key, JSON.stringify(expected))
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const cleanup = get('recent-files-cleanup'), clear = get('recent-files-clear')
  const list = modal.querySelector('.recent-files-list'), status = modal.querySelector('[role="status"]')
  const filter = get('file-list-filter')
  const armed = button => button.classList.contains('armed')
  assert.match(modal.html, /id="recent-files-cleanup"[^>]*aria-live="polite"/)
  assert.equal(cleanup.hidden, false)
  assert.equal(cleanup.disabled, false)
  assert.equal(cleanup.textContent, T.recent_files_cleanup(2))
  assert.equal(list.innerHTML.match(/class="favorite-missing"/g)?.length, 2)

  // The reverse direction matters too. A pending clear must not leave
  // cleanup armed if saving the clear fails.
  const clearHistory = api.clearRecentFiles
  let rejectClear
  api.clearRecentFiles = () => new Promise((_, reject) => { rejectClear = reject })
  await click(clear)
  const clearing = click(clear)
  const blockedDuringClear = cleanup.disabled
  await click(cleanup)
  rejectClear(new Error('synthetic clear failure'))
  await clearing
  api.clearRecentFiles = clearHistory
  assert.ok(blockedDuringClear && !armed(cleanup), 'cleanup must stay blocked during clear')
  assert.ok(!cleanup.disabled && !clear.disabled)
  assert.deepEqual(await api.recentFiles(), expected)
  await click(clear)
  await click(cleanup)
  assert.ok(!armed(clear) && armed(cleanup))
  assert.equal(cleanup.innerHTML, T.recent_files_cleanup_confirm(2))
  assert.deepEqual(await api.recentFiles(), expected)
  let blocked = false
  cleanup.onkeydown({ key: 'Enter', repeat: true, preventDefault() { blocked = true } })
  assert.ok(blocked)
  const now = Date.now
  Date.now = () => now() + 3000
  try { await click(cleanup) } finally { Date.now = now }
  assert.deepEqual(await api.recentFiles(), expected, 'a delayed timer cannot extend confirmation')
  await click(cleanup)
  await click(clear)
  assert.ok(!armed(cleanup) && armed(clear))
  await click(cleanup)
  filter.value = 'pdf'
  filter.oninput()
  assert.ok(cleanup.hidden && !armed(cleanup))
  filter.value = ''
  filter.oninput()
  await click(cleanup)
  click(modal.querySelectorAll('[data-order]')[1])
  assert.ok(!armed(cleanup))
  assert.equal(cleanup.textContent, T.recent_files_cleanup(2))

  // Simulate an edit in another window without delivering the change event.
  await click(cleanup)
  const reopened = recordRecentFile(expected, missing, 10)
  storage.set(key, JSON.stringify(reopened))
  await click(cleanup)
  assert.equal(status.textContent, T.recent_files_recheck)
  assert.deepEqual(await api.recentFiles(), reopened)
  const before = events.length
  failWrite = true
  await click(cleanup)
  await click(cleanup)
  failWrite = false
  assert.equal(status.textContent, T.recent_files_error)
  assert.equal(events.length, before)
  assert.deepEqual(await api.recentFiles(), reopened)
  deliverRecentEvents = locale !== 'en'
  await click(cleanup)
  await click(cleanup)
  assert.equal(status.textContent, T.recent_files_cleaned(2))
  assert.equal(events.length, before + 1)
  assert.deepEqual(await restarted.recentFiles(), kept, 'keep offline pins and unindexed files')
  assert.equal(document.activeElement, filter)
  assert.ok(cleanup.disabled && !armed(cleanup) && !clear.hidden)
  assert.equal(cleanup.textContent, T.recent_files_cleanup(0))
  assert.ok(!list.innerHTML.includes('favorite-missing'))
  click(get('recent-files-close'))
}
api.fileListMetadata = metadata

// Ignore late responses and fail closed on an incomplete or failed check.
storage.set(key, JSON.stringify([entry(missing, 1, 1)]))
click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
await wait(0)
const cleanup = fixture.modal.querySelector('#recent-files-cleanup')
const probe = api.checkRecentPaths
const reload = () => ui.fileListDialog.recentChanged()
// A read failure invalidates all badges from the previous check.
failRead = true
await reload()
failRead = false
assert.ok(cleanup.disabled)
assert.ok(!fixture.modal.querySelector('.recent-files-list').innerHTML.includes('favorite-missing'),
  'failed read must retire the old missing markers')

// A missed change between reading the history and probing it needs one
// fresh snapshot. Continuous changes must not cause a reload loop.
let probes = 0
api.checkRecentPaths = async snapshot => {
  if (++probes === 1) storage.set(key, JSON.stringify(kept))
  return probe(snapshot)
}
await reload()
assert.equal(probes, 2)
assert.equal(fixture.modal.querySelector('[role="status"]').textContent, T.recent_files_recheck)
assert.equal(cleanup.textContent, T.recent_files_cleanup(0))
assert.ok(cleanup.disabled)
probes = 0
api.checkRecentPaths = async () => {
  if (++probes > 2) throw new Error('excessive retries')
  throw new Error('recent_files_changed')
}
await reload()
assert.equal(probes, 2)
assert.ok(cleanup.disabled)
assert.equal(cleanup.textContent, T.recent_files_check_failed)
storage.set(key, JSON.stringify([entry(missing, 1, 1)]))
let finishProbe
api.checkRecentPaths = () => new Promise(resolve => { finishProbe = resolve })
const staleProbe = reload()
await wait(0)
assert.ok(cleanup.disabled)
api.checkRecentPaths = async () => [first]
await reload()
assert.equal(cleanup.textContent, T.recent_files_check_failed)
api.checkRecentPaths = async () => { throw new Error('synthetic probe failure') }
await reload()
finishProbe(['missing'])
await staleProbe
assert.ok(cleanup.disabled)
assert.equal(cleanup.textContent, T.recent_files_check_failed)
api.checkRecentPaths = probe
await reload()
await click(cleanup)
await reload()
assert.ok(!cleanup.classList.contains('armed'))
await click(cleanup)
await click(cleanup)
assert.equal(fixture.modal.querySelector('[role="status"]').textContent, T.recent_files_cleaned(1))
assert.ok(cleanup.hidden && cleanup.disabled && fixture.modal.querySelector('#recent-files-clear').hidden)
assert.equal(cleanup.textContent, T.recent_files_cleanup(0))
assert.deepEqual(await api.recentFiles(), [])
click(fixture.modal.querySelector('#recent-files-close'))

// A slow write cannot overlap a second cleanup or a clear. If the read
// after commit fails, keep the actual count and retire the removed rows.
deliverRecentEvents = false
storage.set(key, JSON.stringify(expected))
click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
await wait(0)
const pendingModal = fixture.modal
const pendingCleanup = pendingModal.querySelector('#recent-files-cleanup')
const pendingClear = pendingModal.querySelector('#recent-files-clear')
const removeMissing = api.removeMissingRecentFiles
let finishWrite, attempts = 0
api.removeMissingRecentFiles = async (...args) => {
  attempts++
  await new Promise(resolve => { finishWrite = resolve })
  const count = await removeMissing(...args)
  failRead = true
  return count
}
await click(pendingCleanup)
const saving = click(pendingCleanup)
assert.ok(pendingCleanup.disabled && pendingClear.disabled)
await click(pendingCleanup)
await click(pendingClear)
assert.equal(attempts, 1)
assert.ok(!pendingClear.classList.contains('armed'))
finishWrite()
await saving
failRead = false
api.removeMissingRecentFiles = removeMissing
assert.deepEqual(await api.recentFiles(), kept)
assert.equal(pendingModal.querySelector('[role="status"]').textContent,
  T.recent_files_cleaned(2) + ' ' + T.recent_files_refresh_failed,
  'a failed reload must preserve the successful removal count')
assert.ok(!pendingModal.querySelector('.recent-files-list').innerHTML.includes('&lt;gone&gt;'))
assert.ok(pendingCleanup.disabled && !pendingClear.disabled)
click(pendingModal.querySelector('#recent-files-close'))

// Pin order belongs to the entry, independently of history order or the window.
const [aPin, bPin, cPin] = paths
const base = [aPin, bPin, cPin].map((path, i) => entry(path, 5 - i, 300 - i))
const pinPaths = rows => rows.filter(f => f.pinned).sort((a, b) => a.pinOrder - b.pinOrder).map(f => f.path)
storage.set(key, JSON.stringify(base.map((f, i) => ({ ...f, pinned: true, pinOrder: [null, 'bad', -1][i] }))))
assert.deepEqual((await api.recentFiles()).map(f => f.pinOrder), [0, 1, 2])
storage.set(key, JSON.stringify(base.map(f => ({ ...f, pinned: true }))))
const ordered = await api.moveRecentFilePin(cPin, bPin, 2, 1)
assert.deepEqual(pinPaths(ordered), [aPin, cPin, bPin])
assert.deepEqual(ordered.map(({ path, openCount, lastOpened }) => ({ path, openCount, lastOpened })), base)
const again = await bridge('pin-order')
assert.deepEqual(await again.recentFiles(), ordered)
// The same request from another window must not undo the first one.
let moveNotifications = 0
await again.on('app://recent-files', () => moveNotifications++)
assert.deepEqual(await again.moveRecentFilePin(cPin, bPin, 2, 1), ordered, 'replayed move swapped pins back')
assert.deepEqual(await api.recentFiles(), ordered)
// Reject stale ranks independently, without even attempting a write.
failWrite = true
assert.deepEqual(await again.moveRecentFilePin(cPin, bPin, 0, 2), ordered)
assert.deepEqual(await again.moveRecentFilePin(cPin, bPin, 1, 0), ordered)
assert.deepEqual(await again.moveRecentFilePin(bPin, bPin, 2, 2), ordered)
assert.deepEqual(await again.moveRecentFilePin(cPin, bPin), ordered)
failWrite = false
failRead = true
await assert.rejects(again.moveRecentFilePin(cPin, aPin, 1, 0), /recent_files_read_failed/)
failRead = false
failWrite = true
await assert.rejects(again.moveRecentFilePin(cPin, aPin, 1, 0), /synthetic write failed/)
failWrite = false
assert.equal(moveNotifications, 0)
assert.deepEqual(await api.recentFiles(), ordered)
assert.equal(await again.open(bPin), true)
assert.equal(moveNotifications, 1)
const reopenedPins = await api.recentFiles()
assert.equal(reopenedPins[0].path, bPin)
assert.deepEqual(pinPaths(reopenedPins), [aPin, cPin, bPin])
await api.setRecentFilePinned(aPin, false)
assert.deepEqual(pinPaths(await again.moveRecentFilePin(aPin, bPin, 0, 2)), [cPin, bPin])
assert.deepEqual(pinPaths(await again.setRecentFilePinned(aPin, true)), [cPin, bPin, aPin])
assert.deepEqual(pinPaths(await again.setRecentFilePinned(cPin, true)), [cPin, bPin, aPin])
await api.deleteRecentFile(cPin)
assert.deepEqual(pinPaths(await again.moveRecentFilePin(aPin, cPin, 2, 0)), [bPin, aPin])
await api.clearRecentFiles()
assert.deepEqual(await again.moveRecentFilePin(bPin, aPin, 0, 1), [])

const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => calls.push([cmd, args]) }, event: {} }
const native = await bridge('native')
await native.open(a)
await native.recentFiles()
await native.setRecentFilePinned(a, true)
await native.moveRecentFilePin(a, b, 2, 0)
await native.setRecentFilePinned(a, false)
await native.deleteRecentFile(a)
await native.checkRecentPaths(expected)
await native.removeMissingRecentFiles(expected, targets)
await native.clearRecentFiles()
assert.deepEqual(calls, [
  ['open_path', { path: a }], ['recent_files', undefined],
  ['set_recent_file_pinned', { path: a, pinned: true }],
  ['move_recent_file_pin', { path: a, neighbor: b, expectedOrder: 2, expectedNeighborOrder: 0 }],
  ['set_recent_file_pinned', { path: a, pinned: false }],
  ['delete_recent_file', { path: a }],
  ['check_recent_paths', { expected }], ['remove_missing_recent_files', { expected, missing: targets }],
  ['clear_recent_files', undefined],
])
console.log('Recent files OK — pins, opens, counts, 50-file cap, sorting, restart, rollback, 3 locales, missing cleanup, stale checks, offline files, remove, clear and IPC')
