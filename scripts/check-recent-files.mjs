// Synthetic preview data, in-memory storage and a virtual dialog only.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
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
await restarted.deleteRecentFile(first)
assert.deepEqual(await api.recentFiles(), [stored[1]])
await api.clearRecentFiles()
assert.deepEqual(await restarted.recentFiles(), [])
assert.ok((await api.fileActivity()).recent.length)
for (const path of paths.slice(0, 55)) await api.open(path)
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
let modal
let deliverRecentEvents = true
function element(html = '') {
  const nodes = new Map(), classes = new Set()
  const item = {
    html, dataset: {}, handlers: {}, innerHTML: '', parentElement: null,
    classList: { add: k => classes.add(k), remove: k => classes.delete(k), contains: k => classes.has(k) },
    setAttribute(k, v) { this[k] = v },
    querySelector(k) {
      if (!nodes.has(k)) nodes.set(k, element())
      nodes.get(k).parentElement = this
      return nodes.get(k)
    },
    querySelectorAll(k) {
      if (k !== '[data-order]') return []
      return ['recent', 'frequent'].map(order => {
        const btn = item.querySelector(`[data-order="${order}"]`)
        btn.dataset.order = order
        return btn
      })
    },
    closest: () => null,
    addEventListener(k, listener) { this.handlers[k] = listener },
    removeEventListener(k) { delete this.handlers[k] },
    remove() { modal = null },
    focus() { document.activeElement = this },
  }
  return item
}
globalThis.document = {
  body: { classList: { add() {} }, append(node) { modal = node } }, documentElement: {},
  querySelector: () => null, getElementById: () => null,
  createElement: () => ({ set innerHTML(html) { this.content = { firstElementChild: element(html) } } }),
}
const app = new URL('../app/ui/app.js', import.meta.url)
const hooks = registerHooks({
  load(url, context, next) {
    if (url !== app.href) return next(url, context)
    const source = readFileSync(app, 'utf8')
    const end = source.indexOf('\nstartupFrame()')
    assert.ok(end > 0)
    return { format: 'module', shortCircuit: true, source: source.slice(0, end) + '\nexport { searchHistoryView, recentFilesDialog }' }
  },
})
const ui = await import(app).finally(() => hooks.deregister())
await api.on('app://recent-files', () => { if (deliverRecentEvents) ui.recentFilesDialog?.refresh() })
const click = button => button.onclick({ stopPropagation() {} })
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  storage.set(key, JSON.stringify([entry(missing, 1, 3), entry(offline.path, 1, 2), entry(first, 3, 1)]))
  const section = ui.searchHistoryView()
  assert.ok(section.html.includes(T.recent_files_title))
  const trigger = section.querySelector('.recent-files-trigger')
  click(trigger)
  await wait(0)
  const list = modal.querySelector('.recent-files-list')
  const status = modal.querySelector('[role="status"]')
  const [recent, frequent] = modal.querySelectorAll('[data-order]')
  assert.equal(document.activeElement, recent)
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
  const stale = ui.recentFilesDialog.refresh()
  api.recentFiles = read
  await ui.recentFilesDialog.refresh()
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
  assert.equal(modal, null)
  assert.equal(document.activeElement, trigger)
}

const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => calls.push([cmd, args]) }, event: {} }
const native = await bridge('native')
await native.open(a)
await native.recentFiles()
await native.deleteRecentFile(a)
await native.clearRecentFiles()
assert.deepEqual(calls, [
  ['open_path', { path: a }], ['recent_files', undefined],
  ['delete_recent_file', { path: a }], ['clear_recent_files', undefined],
])
console.log('Recent files OK — successful opens, counts, 50-file cap, both orders, restart, invalid entries, rollback, 3 locales, missing and offline files, remove, clear and IPC')
