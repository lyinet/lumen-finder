// Synthetic full-list pin checks. The catalog, storage and DOM are in memory.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'
import { recentFileHeadings, recentPinsFirst, sortRecentFiles } from '../app/ui/recent-files.js'

assert.equal(LANG, 'en')
const key = 'lumen.preview.recent_files'
const storage = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: name => storage.get(name) ?? null,
  setItem: (name, value) => storage.set(name, String(value)),
}
globalThis.addEventListener = () => {}

const { api } = await import('../app/ui/bridge.js')
const catalog = (await api.recent(10000)).filter(file => !file.offline).slice(0, 4)
assert.equal(catalog.length, 4)
const at = (days, hour) => new Date(2027, 0, 12 - days, hour).getTime()
const records = catalog.map((file, index) => ({
  path: file.path, openCount: index + 1, lastOpened: at(index, 18 - index),
}))
const [first, second, third, fourth] = records
const seeded = [
  { ...first, pinned: true, pinOrder: 0 },
  second,
  third,
  fourth,
]

assert.deepEqual(recentPinsFirst([second, { ...first, pinned: true, pinOrder: 0 }]).map(file => file.path),
  [first.path, second.path])
assert.deepEqual(sortRecentFiles([second, { ...first, pinned: true, pinOrder: 0 }], 'frequent', { pinnedFirst: true })
  .map(file => file.path), [first.path, second.path])
assert.deepEqual([...recentFileHeadings(recentPinsFirst(seeded), new Date(at(0, 20)), { pinnedFirst: true }).values()], [
  { period: 'pinned', count: 1 }, { period: 'yesterday', count: 1 }, { period: 'week', count: 2 },
])

const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
api.fileListMetadata = async () => catalog.map(file => ({ path: file.path, size: file.path === second.path ? 900 : 10 }))
api.checkRecentPaths = async files => files.map(() => 'present')
const click = button => button.onclick({ stopPropagation() {} })
const shown = list => Array.from(list.innerHTML.matchAll(/<code>([^<]*)<\/code>/g), match => match[1])
const actionTarget = (action, index) => {
  const button = { dataset: { a: action }, closest: selector =>
    selector === '[data-a]' ? button : { dataset: { i: String(index) } } }
  return button
}
const open = async () => {
  click(ui.searchHistoryView().querySelector('.recent-files-trigger'))
  await settle()
  return fixture.modal
}
const close = () => ui.fileListDialog?.close()

try {
  setLanguage('en')
  storage.set(key, JSON.stringify(seeded))
  let modal = await open()
  let list = modal.querySelector('.recent-files-list')
  assert.deepEqual(shown(list), [first.path, second.path, third.path, fourth.path])
  assert.ok(list.innerHTML.includes('Pinned · 1'))
  assert.ok(list.innerHTML.includes('data-a="pin"'))
  assert.ok(list.innerHTML.includes('>Unpin<'))

  const rowPin = actionTarget('pin', 1)
  await list.onclick({ target: rowPin })
  assert.equal((await api.recentFiles()).find(file => file.path === second.path).pinned, true)
  assert.deepEqual(shown(list), [first.path, second.path, third.path, fourth.path])
  assert.equal(modal.querySelector('[role="status"]').textContent, T.quick_pin_success)
  assert.equal(list.innerHTML.match(/<h4 class="recent-file-group">Pinned/g)?.length, 1)

  const orders = modal.querySelectorAll('[data-order]')
  for (const order of [orders[1], orders[2], orders[3]]) {
    order.onclick({ stopPropagation() {} })
    assert.deepEqual(shown(list).slice(0, 2), [first.path, second.path], order.dataset.order)
  }
  const secondPin = actionTarget('pin', 1)
  await list.onclick({ target: secondPin })
  assert.equal((await api.recentFiles()).find(file => file.path === second.path).pinned, undefined)
  assert.equal(modal.querySelector('[role="status"]').textContent, T.quick_unpin_success)

  storage.set(key, '[]')
  await ui.fileListDialog.refresh()
  assert.ok(list.innerHTML.includes(T.recent_files_empty))
  assert.doesNotMatch(list.innerHTML, /data-a="pin"/)
  close()

  for (const locale of Object.keys(translations)) {
    setLanguage(locale)
    storage.set(key, JSON.stringify([{ ...first, pinned: true, pinOrder: 0 }]))
    modal = await open()
    list = modal.querySelector('.recent-files-list')
    const label = translations[locale].quick_unpin_recent
    assert.ok(list.innerHTML.includes('>' + label + '<'), locale)
    assert.ok(list.innerHTML.includes(translations[locale].quick_pinned + ' · 1'), locale)
    close()
  }
} finally {
  close()
}

console.log('Recent full-list pinning OK — persistent toggle, pinned-first sorting, heading, empty state and 3 locales')
