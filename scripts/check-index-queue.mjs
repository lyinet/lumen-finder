// Settings, watcher events and the native bridge contract. All paths belong
// to the synthetic in-memory catalog. No real desktop file operations.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { indexHealthPanel } from '../app/ui/index-health.js'

assert.equal(LANG, 'en')
const store = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
}
const { api } = await import('../app/ui/bridge.js')
const { ui, element } = await import('./file-list-fixture.mjs')
const idle = { revision: 0, paused: false, processing: false, pending: 0, folders: 0, needs_rescan: false, last: null }
assert.deepEqual(await api.indexQueue(), idle)
const controls = root => key => root.querySelector('#iq-' + key)
const result = { at: 1700000000, paths: 4, upserted: 3, removed: 1, outcome: 'applied' }

for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.index_queue
  let commands = 0
  const backend = {
    indexQueue: async () => idle,
    setQueuePaused: async () => { commands++; throw new Error('synthetic failure') },
  }
  const { root, queue } = indexHealthPanel(backend, {})
  const el = controls(root), toggle = el('toggle')
  for (const label of [t.title, t.pending, t.last, t.pause, t.hint]) assert.ok(root.html.includes(label))
  assert.ok(toggle.disabled)
  await queue.refresh()
  assert.equal(el('state').textContent, t.empty)
  assert.equal(el('last').textContent, t.never)
  assert.equal(toggle.disabled, false)
  await toggle.onclick()
  assert.equal(commands, 1)
  assert.equal(el('error').textContent, t.controlFailed)
  assert.equal(toggle.textContent, t.pause)
  backend.indexQueue = async () => { throw new Error('synthetic read failure') }
  await queue.refresh()
  assert.ok(toggle.disabled)
  assert.equal(el('pending').textContent, '—')
  assert.equal(el('error').textContent, T.status_error)
  assert.equal(el('retry').hidden, false)
  backend.indexQueue = async () => ({ ...idle, folders: 1 })
  await el('retry').onclick()
  assert.equal(el('error').textContent, T.status_error)
  backend.indexQueue = async () => idle
  await el('retry').onclick()
  assert.ok(el('retry').hidden)
  assert.equal(el('error').textContent, '')
  let release, reject
  backend.indexQueue = () => new Promise((_, fail) => { reject = fail })
  const delayed = queue.refresh()
  queue.receive({ ...idle, revision: 1, processing: true })
  reject(new Error('old read'))
  await delayed
  assert.equal(el('state').textContent, t.processing)
  assert.equal(el('error').textContent, '')
  backend.indexQueue = () => new Promise(resolve => { release = resolve })
  const malformed = queue.refresh()
  queue.receive({ ...idle, revision: 2, needs_rescan: true })
  release(null)
  await malformed
  assert.equal(el('state').textContent, t.running + ' ' + t.reconcile)
  assert.equal(el('error').textContent, '')
  backend.setQueuePaused = paused => {
    assert.equal(paused, true)
    commands++
    return new Promise(resolve => { release = resolve })
  }
  const pending = toggle.onclick()
  await toggle.onclick()
  assert.equal(commands, 2, 'only one command in flight')
  const paused = { ...idle, paused: true, revision: 3, processing: true }
  queue.receive(paused)
  assert.equal(el('state').textContent, t.pausing)
  queue.receive({ ...idle, revision: 4, last: result })
  release(paused)
  await pending
  assert.equal(el('error').textContent, t.conflict)
  assert.equal(toggle.textContent, t.pause)
  assert.ok(el('last').textContent.endsWith(t.applied('4', '3', '1')))
  const failure = { ...idle, revision: 5, paused: true, pending: 2, folders: 1,
    needs_rescan: true, last: { ...result, outcome: 'failed' } }
  queue.receive(failure)
  assert.equal(el('pending').textContent, t.count('2', '1'))
  assert.ok(el('state').textContent.includes(t.reconcile))
  assert.ok(el('last').textContent.endsWith(t.failed))
  assert.equal(el('error').textContent, t.retryHint)
  assert.equal(toggle.textContent, t.resume)
  queue.watcher(true)
  assert.ok(toggle.disabled && el('error').textContent.includes(T.bg_watch_error))
  queue.watcher(false)
  backend.setQueuePaused = async paused => {
    assert.equal(paused, false)
    return { ...idle, revision: 6, last: { ...result, outcome: 'rescan' } }
  }
  await toggle.onclick()
  queue.receive(failure)
  assert.equal(el('state').textContent, t.empty)
  assert.ok(el('last').textContent.endsWith(t.rescan))
  assert.equal(el('error').textContent, '')
  queue.receive({ ...idle, revision: 7, last: { ...result, at: -1 } })
  assert.ok(toggle.disabled)
  const review = indexHealthPanel(api, { review: true })
  await review.queue.refresh()
  assert.ok(controls(review.root)('toggle').disabled)
  assert.equal(controls(review.root)('state').textContent, T.scope_warning)
}

// Exercise the actual settings entry, event handler and preview operations.
setLanguage('en')
const fields = [], chrome = element()
document.querySelector = selector => {
  const item = chrome.querySelector(selector)
  item.classList.toggle = () => {}
  return item
}
ui.state.view = 'settings'
await api.on('index://queue', ui.receiveQueue)
await ui.viewSettings({
  dataset: { r: '1' },
  append(node) {
    if (!node.html.includes('class="scroll"')) return
    const form = node.querySelector('.form')
    form.append = item => fields.push(item)
    form.insertBefore = form.prepend = item => fields.unshift(item)
  },
})
await settle()
const panels = fields.filter(field => field.html.includes('id="iq-title"'))
assert.equal(panels.length, 1)
assert.ok(panels[0].html.includes(T.index_health.title))
const el = controls(panels[0]), toggle = el('toggle'), t = T.index_queue
const draft = fields.find(field => field.html.includes('id="ex-title"')).querySelector('#ex-input')
draft.value = 'unfinished-rule'
assert.equal(el('state').textContent, t.empty)
await toggle.onclick()
assert.equal(el('state').textContent, t.paused)
const { hits: [a, b, c] } = await api.search({ query: 'Lumen-sample', sort: 'name' })
const preview = await api.previewRename([{ ...a, name: 'after-' + a.name }, { ...b, name: c.name }])
assert.deepEqual((await api.commitRename(preview.revision, false)).statuses, ['done', 'conflict'])
assert.equal(el('pending').textContent, t.count('2', '1'))
assert.deepEqual((await api.commitRename(preview.revision, true)).statuses, ['restored', 'conflict'])
assert.equal((await api.indexQueue()).pending, 2, 'the same two paths merge on undo')
assert.equal(el('last').textContent, t.never)
assert.ok(!JSON.stringify(await api.indexQueue()).includes(a.name))
await toggle.onclick()
assert.equal(el('pending').textContent, t.count('0', '0'))
assert.ok(el('last').textContent.endsWith(t.applied('2', '1', '1')))
assert.equal(el('state').textContent, t.empty)
assert.equal(draft.value, 'unfinished-rule')
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-queue')
await native.indexQueue()
await native.setQueuePaused(true)
await native.setQueuePaused(false)
assert.deepEqual(calls, [['index_queue'], ['set_queue_paused', { paused: true }], ['set_queue_paused', { paused: false }]])
console.log('Index queue OK — settings, three locales, duplicates, conflicts, retry, stale replies, preview events and IPC')
