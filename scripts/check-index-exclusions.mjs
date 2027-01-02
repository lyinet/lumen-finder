// Synthetic index, isolated preview storage and settings controls only.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { prepareExclusions, indexExcluded, previewExclusionStore } from '../app/ui/index-exclusions.js'
import { exclusionField } from '../app/ui/index-exclusion-editor.js'

assert.equal(LANG, 'en')
const storage = new Map()
let fail = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) {
    if (fail) throw new Error('quota')
    storage.set(key, value)
  },
}
const { api } = await import('../app/ui/bridge.js')
await import('./file-list-fixture.mjs')
const rule = (kind, value) => ({ kind, value })
const path = rule('path', '/virtual/docs'), folder = rule('folder', 'Build'), ext = rule('extension', 'pdf')
const rules = [path, folder, ext]
for (const bad of [rule('extension', '*.'), rule('extension', 'a.b'), rule('folder', '../x'),
  rule('folder', '  '), rule('path', 'a/b'), rule('path', '//'), rule('path', '/a/../b')]) {
  assert.throws(() => prepareExclusions([bad]), /invalid_exclusion/)
}
for (const pair of [[path, rule('path', path.value + '/')], [ext, rule('extension', '*.PDF')],
  [rule('folder', 'Café'), rule('folder', 'Cafe\u0301')]]) {
  assert.throws(() => prepareExclusions(pair), /duplicate_exclusion/)
}
assert.ok(indexExcluded(rules, '/cloud/.a.PDF.icloud'))
assert.ok(!indexExcluded(rules, '/virtual/docs-old/Build2/a.txt'))
assert.ok(!indexExcluded(rules, '/virtual/Build'))
const files = ['/virtual/docs/Build/1.pdf', '/virtual/docs/2.txt', '/virtual/Build/3.txt',
  '/other/4.PDF', '/virtual/docs-old/a.txt'].map(path => ({ path }))
const key = 'test.rules'
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  storage.clear()
  let patch, reloaded = 0
  const bridge = previewExclusionStore(key, () => files, index_exclusions => ({ index_exclusions }))
  const root = exclusionField(bridge, undefined, p => { patch = p }, () => reloaded++)
  const el = name => root.querySelector('#ex-' + name)
  const click = name => {
    if (!el(name).hidden) el(name).focus()
    return el(name).onclick()
  }
  const input = el('input'), kind = el('kind'), list = el('list'), status = el('status')
  const t = T.exclusions
  assert.ok(root.html.includes(t.title) && root.html.includes(t.preview) && root.html.includes(t.apply))
  assert.ok(list.innerHTML.includes(t.empty))
  const enter = ({ kind: k, value }) => {
    kind.value = k
    kind.onchange()
    input.value = value
    input.oninput()
    click('add')
  }
  const row = (action, i) => {
    assert.ok(list.innerHTML.includes(`data-${action}="${i}"`))
    const button = { dataset: { [action]: String(i) }, closest: () => button }
    list.contains = el => el === button
    list.onclick({ target: button })
  }
  await click('preview')
  assert.equal(status.textContent, t.impact('0'))
  assert.ok(el('apply').hidden)
  click('add')
  assert.equal(status.textContent, t.invalid)
  enter(path)
  enter(rule('folder', '<unsafe>'))
  assert.ok(list.innerHTML.includes('&lt;unsafe&gt;'))
  row('edit', 1)
  assert.equal(el('add').textContent, t.update)
  enter(folder)
  enter(rule('extension', '*.PDF'))
  enter(ext)
  assert.equal(status.textContent, t.duplicate)
  await click('preview')
  assert.equal(status.textContent, t.unfinished)
  input.value = ''
  input.oninput()
  await click('preview')
  assert.ok(document.activeElement === el('preview'), 'held Enter must not confirm the preview')
  assert.equal(status.textContent, t.impact('4'))
  assert.equal(storage.size, 0)
  assert.equal(patch, undefined)
  row('remove', 2)
  assert.ok(el('apply').hidden)
  await click('apply')
  assert.equal(storage.size, 0)
  enter(ext)
  await click('preview')
  files.push({ path: '/new/5.pdf' })
  await click('apply')
  assert.equal(status.textContent, t.stale)
  assert.equal(document.activeElement, el('preview'))
  files.pop()
  await click('preview')
  fail = true
  await click('apply')
  assert.equal(status.textContent, t.failed)
  assert.equal(storage.size, 0)
  fail = false
  await click('preview')
  await click('apply')
  assert.equal(status.textContent, t.applied)
  assert.deepEqual(patch.index_exclusions, rules)
  assert.deepEqual(bridge.read(), rules)
  row('remove', 0)
  click('reset')
  assert.ok(list.innerHTML.includes(path.value))
  row('remove', 0)
  await click('preview')
  storage.set(key, '[]')
  await click('apply')
  assert.equal(status.textContent, t.conflict)
  assert.equal(el('reload').hidden, false)
  click('reload')
  assert.equal(reloaded, 1)
  assert.deepEqual(bridge.read(), [])
}
storage.clear()
mock.timers.enable({ apis: ['Date', 'setInterval'], now: 123456789 })
const req = { query: 'Lumen-sample', sort: 'name' }
const originals = (await api.search(req)).hits
assert.equal(originals.length, 5)
const example = rule('path', originals[0].path)
const impact = await api.previewExclusions([], [example])
assert.equal(impact.count, 1)
assert.equal(storage.size, 0)
await assert.rejects(api.applyExclusions(impact.ticket + 1), /exclusion_preview_changed/)
const patch = await api.applyExclusions(impact.ticket)
assert.deepEqual(patch.index_exclusions, [example])
assert.equal((await api.search(req)).total, 5, 'existing matches remain until the next scan')
mock.timers.tick(6700)
assert.equal((await api.search(req)).total, 4)
const restarted = (await import('../app/ui/bridge.js?exclusions-restart')).api
assert.deepEqual((await restarted.snapshot('settings')).config.index_exclusions, [example])
assert.equal((await restarted.search(req)).total, 4)
await assert.rejects(restarted.previewExclusions([], []), /exclusions_changed/)
const clear = await restarted.previewExclusions([example], [])
assert.equal(clear.count, 0)
await restarted.applyExclusions(clear.ticket)
mock.timers.tick(6700)
assert.equal((await restarted.search(req)).total, 5)
mock.timers.reset()
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: { listen() {} } }
const { api: native } = await import('../app/ui/bridge.js?native-exclusions')
await native.previewExclusions([], rules)
await native.applyExclusions(11)
assert.deepEqual(calls, [['preview_index_exclusions', { expected: [], rules }], ['apply_index_exclusions', { ticket: 11 }]])
console.log('Index exclusions OK — editor × 3, validation, overlap, stale review, quota, confirmed scan, restart and IPC')
