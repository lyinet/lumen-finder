// Drive the real entry point against only synthetic index rows and in-memory storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { esc } from '../app/ui/common.js'
import { mockTagRules } from '../app/ui/tag-rules-preview.js'

assert.equal(LANG, 'en')
const store = new Map()
let failWrite = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem(key, value) {
    if (failWrite) throw new Error('virtual quota')
    store.set(key, String(value))
  },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const source = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
assert.ok(source.includes("$('#tag-rules').onclick = tagRulesDialog"))
const filter = fixture.element(), opener = fixture.element()
document.querySelector = selector => ({ '#tag-filter': filter, '#tag-rules': opener })[selector] ?? null
const el = key => fixture.modal.querySelector('#tr-' + key)
const click = key => el(key).onclick()
const row = (rule, id) => el(rule === 'undo' ? 'log' : 'list').onclick({
  target: { closest: () => ({ dataset: { rule, id: String(id) } }) },
})
const submit = () => el('form').onsubmit({ preventDefault() {} })
const read = path => api.fileTags({ kind: 'read', paths: [path] })
const tagged = tag => api.search({ query: '', sort: 'name', limit: 10000 }, 'all', null, tag)
const list = () => api.tagRules({ kind: 'list' })
const { hits } = await api.search({ query: 'Lumen-sample ext:txt', sort: 'name', limit: 100 })
assert.equal(hits.length, 5)
const paths = hits.map(h => h.path).sort()
const old = paths[0]
const key = 'lumen.preview.fileTags'
const title = 'Review <archive> & "资料"'
const fields = { title, tags: 'Focus，Review,Review', name: 'LUMEN-Sample', path: '/DOCUMENTS/lumen/', min: '6', max: '6', extensions: '.TXT, pdf' }
const put = data => { for (const [field, value] of Object.entries(data)) el(field).value = value }
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.tag_rules
  store.set(key, JSON.stringify([[old, { tags: ['Review', 'Keep'], note: 'old note' }]]))
  await ui.tagRulesDialog()
  assert.ok(fixture.modal.html.includes(t.heading))
  assert.ok(el('list').innerHTML.includes(t.empty))
  assert.ok(el('log').innerHTML.includes(t.noHistory))
  await click('new')
  put(fields)
  await click('cancel')
  await click('new')
  for (const key of Object.keys(fields)) assert.equal(el(key).value, '', 'cancelled field ' + key)
  put({ title, tags: 'x' })
  await submit()
  assert.equal(el('error').textContent, t.invalid)
  for (const invalid of [{ min: '-1' }, { min: '12', max: '11' }, { max: '0.2' }, { extensions: 'a/b' },
    { title: '' }, { tags: 'x'.repeat(65) }]) {
    put({ ...fields, ...invalid })
    await submit()
    assert.equal(el('error').textContent, t.invalid)
  }
  assert.deepEqual((await list()).rules, [])
  put(fields)
  await submit()
  assert.ok(el('list').innerHTML.includes(esc(title)))
  assert.ok(!el('list').innerHTML.includes('<archive>'))
  assert.deepEqual((await list()).rules[0].rule.extensions, ['pdf', 'txt'])
  await row('enable', 1)
  assert.equal((await list()).rules[0].enabled, false)
  const { api: reopened } = await import('../app/ui/bridge.js?disabled-' + locale)
  assert.equal((await reopened.tagRules({ kind: 'list' })).rules[0].enabled, false)
  await assert.rejects(api.tagRules({ kind: 'preview', id: 1 }), e => e === 'stale')
  await row('enable', 1)
  // Another view can disable the rule between this preview and confirmation.
  await row('preview', 1)
  await reopened.tagRules({ kind: 'enable', id: 1, enabled: false })
  await click('apply')
  assert.equal(el('error').textContent, t.stale)
  assert.ok(el('preview').hidden)
  assert.deepEqual((await list()).history, [])
  await click('reload')
  await row('enable', 1)
  await row('preview', 1)
  assert.equal(el('preview').hidden, false)
  for (const path of paths) assert.ok(el('paths').innerHTML.includes(esc(path)))
  assert.equal((await tagged('Focus')).total, 0)
  await click('back')
  await click('apply')
  assert.deepEqual((await list()).history, [])
  await row('preview', 1)
  failWrite = true
  await click('apply')
  failWrite = false
  assert.equal(el('error').textContent, t.storage)
  assert.equal((await tagged('Focus')).total, 0)
  assert.deepEqual((await list()).history, [])
  await row('preview', 1)
  const pending = click('apply')
  await click('apply')
  await pending
  const history = (await list()).history
  assert.equal(history.length, 1)
  assert.equal(history[0].matched, 5)
  assert.equal(history[0].added, 9)
  assert.deepEqual((await tagged('Focus')).hits.map(h => h.path).sort(), paths)
  assert.equal((await read(old)).note, 'old note')
  assert.ok(el('log').innerHTML.includes(t.undo))
  await click('close')
  assert.equal(document.activeElement, opener)
  assert.ok(filter.innerHTML.includes('Focus'))
  const { api: reloaded } = await import('../app/ui/bridge.js?rules-reload-' + locale)
  assert.deepEqual(await reloaded.tagRules({ kind: 'list' }), await list())
  await ui.tagRulesDialog()
  await row('ask', 1)
  assert.ok(el('list').innerHTML.includes(t.confirm))
  await row('cancel', 1)
  assert.equal((await list()).rules.length, 1)
  await row('ask', 1)
  await row('delete', 1)
  assert.equal((await list()).rules.length, 0)
  assert.equal((await tagged('Focus')).total, 5)
  await row('undo', 1)
  assert.equal((await list()).history[0].undone, true)
  assert.equal((await tagged('Focus')).total, 0)
  assert.deepEqual(await read(old), { tags: ['Keep', 'Review'], note: 'old note' })
  for (const path of paths.slice(1)) assert.deepEqual(await read(path), { tags: [], note: null })
  await click('new')
  put({ title, tags: 'Zero', name: 'no-such-indexed-file' })
  await submit()
  await row('preview', 2)
  assert.equal(el('apply').disabled, true)
  assert.ok(el('summary').textContent.includes(t.noMatches))
  await click('new')
  put({ title: 'Everything', tags: 'All', min: '0' })
  await submit()
  await row('preview', 3)
  assert.equal(el('pages').hidden, false)
  const first = el('paths').innerHTML
  assert.equal(first.match(/<bdi>/g).length, 30)
  await click('next')
  assert.notEqual(first, el('paths').innerHTML)
  await click('prev')
  assert.equal(el('paths').innerHTML, first)
  await click('close')
}

store.clear()
const virtual = Array.from({ length: 83 }, (_, i) => ({ path: '/Volumes/Fake/' + i, size: i, ext: 'pdf', name: 'Report.pdf' }))
const run = request => mockTagRules(request, () => virtual)
const rule = { title, tags: ['Keep'], extensions: ['pdf'], min: 0, max: 82, name: 'Report', path: '/Volumes/' }
await run({ kind: 'create', rule })
const expected = (await run({ kind: 'preview', id: 1 })).paths
assert.equal(expected.length, 83)
const apply = { kind: 'apply', id: 1, paths: expected }
const original = virtual[0].path
virtual[0].path = '/Volumes/Fake/changed'
await assert.rejects(run(apply), e => e === 'stale')
assert.deepEqual((await list()).history, [])
virtual[0].path = original
await run(apply)
virtual.length = 0
await api.fileTags({ kind: 'edit', paths: [original], add: [], remove: ['Keep'] })
await api.fileTags({ kind: 'edit', paths: [original], add: ['Keep'], remove: [], note: 'independent' })
const { mockTagRules: offline } = await import('../app/ui/tag-rules-preview.js?offline')
await offline({ kind: 'undo', id: 1 }, () => { throw new Error('offline') })
assert.deepEqual(await read(original), { tags: ['Keep'], note: 'independent' })
for (const path of expected.slice(1)) assert.deepEqual(await read(path), { tags: [], note: null })
await assert.rejects(run({ kind: 'undo', id: 1 }), e => e === 'stale')

// Preserve the original path as the annotation key across NFC/NFD spellings.
store.clear()
const display = '/Volumes/Café/Résumé.téx'
const disk = display.normalize('NFD')
const accented = request => mockTagRules(request, () => [{ path: disk, name: 'Résumé.téx', size: 2, ext: 'téx' }])
await accented({ kind: 'create', rule: { ...rule, extensions: ['.TÉX'.normalize('NFD')],
  path: 'CAFÉ/', name: 'RÉSUMÉ'.normalize('NFD') } })
const preview = await accented({ kind: 'preview', id: 1 })
assert.deepEqual(preview.paths, [disk])
await accented({ kind: 'apply', id: 1, paths: preview.paths })
assert.deepEqual((await read(disk)).tags, ['Keep'])
assert.deepEqual((await read(display)).tags, [])
await accented({ kind: 'undo', id: 1 })
assert.deepEqual((await read(disk)).tags, [])

const calls = []
window.__TAURI__ = { core: { invoke: (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-rules')
for (const request of [{ kind: 'create', rule }, { kind: 'preview', id: 1 }, apply, { kind: 'undo', id: 1 }]) {
  await native.tagRules(request)
  assert.deepEqual(calls.pop(), ['tag_rules', { request }])
}
console.log('Tag rules OK — 3 locales, AND, bounds, preview, reload, removal, undo, stale sets, rollback, paging and IPC')
