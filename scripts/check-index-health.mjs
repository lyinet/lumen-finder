// Real settings component, task transitions and browser index with synthetic data.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { indexHealthPanel } from '../app/ui/index-health.js'
import { previewExclusionHits } from '../app/ui/index-exclusions.js'

assert.equal(LANG, 'en')
globalThis.window = {}
globalThis.location = { hash: '#first' }
globalThis.addEventListener = () => {}
const store = new Map()
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
}
mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1700000000000 })
const { api } = await import('../app/ui/bridge.js')
const { ui, element } = await import('./file-list-fixture.mjs')
const idle = { id: 0, status: 'idle' }
const clean = { files: 0, last_scan_at: null, exclusion_hits: null, errors: [] }
const controls = panel => id => panel.root.querySelector('#' + (id === 'rescan' ? 'set-rescan' : 'ih-' + id))
const files = ['/v/Build/x.pdf', '/v/Build/y.pdf', '/v/Build/Nested/extra.txt', '/v/lone.pdf', '/v/other.png'].map(path => ({ path }))
assert.equal(previewExclusionHits([
  { kind: 'folder', value: 'Build' }, { kind: 'path', value: '/v/Build' },
  { kind: 'extension', value: 'pdf' },
], files), 2)
const broken = { files: 1245, last_scan_at: 1700000000, exclusion_hits: 39,
  errors: Array.from({ length: 12 }, (_, i) => ({ at: 1700000000 + i,
    kind: i === 11 ? 'disk_full' : i === 10 ? '<unsafe>' : 'metadata', count: i + 1 })) }
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const copy = T.index_health
  let reply = clean, starts = 0
  const backend = { indexHealth: async () => reply, startScan: async () => { starts++ } }
  const panel = indexHealthPanel(backend, { scan: idle, sync: async () => ({}) })
  const el = controls(panel)
  const html = panel.root.html
  for (const text of [copy.title, copy.last, copy.files, copy.hits, copy.errors, T.set_rescan]) {
    assert.ok(html.includes(text), text)
  }
  assert.match(html, /role="alert"/)
  assert.match(html, /role="status"/)
  await panel.refresh()
  assert.equal(el('files').textContent, '0')
  assert.equal(el('last').textContent, copy.never)
  assert.equal(el('hits').textContent, copy.unknown)
  assert.equal(el('status').textContent, T.index_empty_title)
  assert.ok(el('errors').innerHTML.includes(copy.clean))
  reply = broken
  await el('refresh').onclick()
  assert.equal(el('files').textContent, (1245).toLocaleString(locale))
  assert.equal(el('hits').textContent, '39')
  assert.equal(el('last').textContent, new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(1700000000000))
  const list = el('errors').innerHTML
  assert.equal(list.match(/<li>/g).length, 10)
  assert.ok(list.indexOf(copy.issues.disk_full) < list.indexOf(copy.issues.failed))
  assert.ok(list.includes(copy.issues.metadata) && list.includes('× 12'))
  assert.doesNotMatch(list, /unsafe|undefined/)
  // Invalid or failed reads must not leave diagnostics from a different scan.
  reply = { ...broken, errors: null }
  await panel.refresh()
  assert.equal(el('error').textContent, T.status_error)
  assert.equal(el('refresh').textContent, T.retry)
  assert.equal(el('files').textContent, '—')
  assert.equal(el('errors').innerHTML, '')
  const read = backend.indexHealth
  backend.indexHealth = async () => { throw new Error('invalid metadata') }
  await el('refresh').onclick()
  assert.equal(el('error').textContent, T.status_error)
  assert.equal(el('errors').innerHTML, '')
  assert.equal(el('rescan').disabled, false)
  backend.indexHealth = read
  reply = { ...clean, files: 2, last_scan_at: 1700000000 }
  await el('refresh').onclick()
  assert.equal(el('hits').textContent, copy.unknown)
  assert.equal(el('error').textContent, '')
  const done = { ...broken, exclusion_hits: 0, errors: [] }
  let release
  backend.indexHealth = () => new Promise(resolve => { release = resolve })
  const pending = panel.refresh()
  assert.ok(el('refresh').disabled)
  panel.update({ id: 1, status: 'running' })
  assert.equal(el('rescan').disabled, true)
  await el('rescan').onclick()
  assert.equal(starts, 0)
  panel.update({ id: 1, status: 'stopping' })
  assert.equal(el('status').textContent, T.bg_stopping)
  backend.indexHealth = async () => done
  await panel.update({ id: 1, status: 'done' })
  release(clean)
  await pending
  assert.equal(el('hits').textContent, '0')
  assert.equal(el('rescan').disabled, false)
  assert.equal(el('refresh').disabled, false)
  // A late failure from the previous generation cannot erase a fresh read.
  let rejectOld
  backend.indexHealth = () => new Promise((_, reject) => { rejectOld = reject })
  const late = panel.refresh()
  backend.indexHealth = async () => done
  await panel.refresh()
  rejectOld(new Error('late rejection'))
  await late
  assert.equal(el('error').textContent, '')
  assert.equal(el('hits').textContent, '0')
  assert.equal(panel.root.getAttribute('aria-busy'), 'false')
  await panel.update({ id: 2, status: 'failed' })
  assert.ok(el('error').textContent.includes(T.scan_err))
  await panel.update({ id: 3, status: 'idle', report: { cancelled: true } })
  assert.equal(el('status').textContent, T.bg_stopped)
  await el('rescan').onclick()
  assert.equal(el('error').textContent, copy.notStarted)
  backend.startScan = async () => { throw new Error('virtual') }
  await el('rescan').onclick()
  assert.equal(el('error').textContent, copy.notStarted)
  assert.equal(el('rescan').disabled, false)
  const guarded = indexHealthPanel(backend, { scan: idle, review: true })
  assert.ok(controls(guarded)('rescan').disabled)
  assert.equal(controls(guarded)('status').textContent, T.scope_warning)
}
setLanguage('en')
assert.deepEqual(await api.indexHealth(), clean)
// Mount the real settings view. Keep unrelated window chrome virtual.
const fields = [], chrome = element()
document.querySelector = selector => {
  const item = chrome.querySelector(selector)
  item.classList.toggle = () => {}
  return item
}
ui.state.view = 'settings'
await api.on('tasks://changed', ui.receiveTasks)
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
const sections = fields.filter(field => field.html.includes('id="set-rescan"'))
assert.equal(sections.length, 1)
assert.ok(sections[0].html.includes(T.index_health.title))
const el = controls({ root: sections[0] })
assert.equal(el('last').textContent, T.index_health.never)
const editor = fields.find(field => field.html.includes('id="ex-title"'))
const draft = editor.querySelector('#ex-input')
draft.value = 'unsaved-rule'
await el('rescan').onclick()
assert.ok(el('rescan').disabled)
assert.ok(!el('error').textContent)
mock.timers.tick(6800)
await settle()
const first = await api.indexHealth()
assert.ok(first.files > 80 && first.last_scan_at > 0)
assert.equal(first.exclusion_hits, 0)
assert.equal(el('rescan').disabled, false)
assert.equal(el('files').textContent, first.files.toLocaleString('en'))
assert.equal(first.last_scan_at, (await api.snapshot()).status.last_scan_at)
const example = (await api.search({ query: 'Lumen-sample', limit: 1 })).hits[0]
const rule = [{ kind: 'path', value: example.path }]
const preview = await api.previewExclusions([], rule)
await api.applyExclusions(preview.ticket)
await api.cancelScan()
await settle()
assert.deepEqual(await api.indexHealth(), first)
await el('rescan').onclick()
mock.timers.tick(6900)
await settle()
const second = await api.indexHealth()
assert.equal(second.files, first.files - 1)
assert.equal(second.exclusion_hits, 1)
assert.ok(second.last_scan_at > first.last_scan_at)
assert.equal(el('hits').textContent, '1')
assert.equal(draft.value, 'unsaved-rule')
assert.equal((await api.previewExclusions(rule, rule)).count, 0, 'preview impact differs from actual skips')
location.hash = '#scan-issues'
const { api: withIssues } = await import('../app/ui/bridge.js?with-issues')
assert.equal((await withIssues.indexHealth()).errors.length, 2)
mock.timers.reset()
const calls = []
window.__TAURI__ = { core: { invoke: async command => calls.push(command) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-health')
await native.indexHealth()
await native.startScan()
assert.deepEqual(calls, ['index_health', 'start_scan'])
console.log('Index health OK — three locales, errors, stale reads, rescan, cancellation, scope, real preview and IPC')
