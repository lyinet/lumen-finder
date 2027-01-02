// Synthetic search results, a transient localStorage and the real dialog handlers.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { selectionKey } from '../app/ui/result-selection.js'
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
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const source = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
for (const binding of ["$('#file-tags').onclick = () => fileTagsDialog()", "if (what === 'tags') return fileTagsDialog(path)",
  "$('#tag-filter').onchange", 'state.resultType, state.resultParent, state.resultTag']) assert.ok(source.includes(binding))
const filter = fixture.element()
document.querySelector = selector => selector === '#tag-filter' ? filter : null
const el = key => fixture.modal.querySelector('#ft-' + key)
const click = key => el(key).onclick()
const remove = index => el('tags').onclick({ target: { closest: () => ({ dataset: { tag: String(index) }, setAttribute() {} }) } })
const req = { query: '', sort: 'name', limit: 500 }
const { hits } = await api.search(req, 'all')
assert.ok(hits.length > 2)
const pair = [hits.at(-2), hits.at(-1)]
const paths = pair.map(hit => hit.path)
const read = path => api.fileTags({ kind: 'read', paths: [path] })
Object.assign(ui.state, { hits: [...hits, pair[0]], selectedPaths: new Set(paths) })
assert.notEqual(selectionKey(ui.state), selectionKey({ ...ui.state, resultTag: 'Review' }))

for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.file_tags
  store.delete('lumen.preview.fileTags')
  const offline = '/Volumes/Virtual/未连接.txt'
  await ui.act('tags', offline, true)
  assert.ok(fixture.modal.html.includes(t.note))
  el('add').value = ' Offline，Offline '
  el('note').value = 'keep\n& <text>'
  await click('save')
  await ui.act('tags', offline, true)
  assert.equal(el('note').value, 'keep\n& <text>')
  click('cancel')
  await ui.act('tags', paths[0])
  el('add').value = 'Only one'
  el('note').value = 'private to one'
  await click('save')
  await ui.fileTagsDialog()
  assert.ok(el('note').disabled)
  el('add').value = 'Review, Review，<Tag>'
  await click('save')
  assert.equal((await read(paths[0])).note, 'private to one')
  assert.equal((await read(paths[1])).note, null)
  assert.deepEqual((await read(paths[0])).tags, ['<Tag>', 'Only one', 'Review'])
  await ui.refreshTagFilter()
  assert.ok(filter.innerHTML.includes('&lt;Tag&gt;') && !filter.innerHTML.includes('<Tag>'))
  assert.ok(filter.innerHTML.includes(t.all))
  const page = await api.search({ ...req, limit: 1 }, 'all', null, 'Review')
  assert.equal(page.total, 2)
  assert.equal(page.hits[0].path, paths[0])
  assert.equal((await api.search({ ...req, offset: 1 }, 'all', null, 'Review')).hits[0].path, paths[1])
  assert.equal((await api.search(req, 'all', null, 'Offline')).total, 0)
  assert.equal((await api.searchFolders(req, 'all', 'Review')).reduce((n, g) => n + g.count, 0), 2)
  await ui.fileTagsDialog()
  assert.ok(el('tags').innerHTML.includes('&lt;Tag&gt;'))
  remove(2)
  el('add').value = 'Review'
  await click('save')
  assert.equal(el('error').textContent, t.invalid)
  assert.equal((await read(paths[1])).note, null)
  el('add').value = ''
  el('replace').checked = true
  el('replace').onchange()
  el('note').value = 'both'
  await click('save')
  assert.equal((await api.search(req, 'all', null, 'Review')).total, 0)
  for (const path of paths) assert.equal((await read(path)).note, 'both')
  assert.equal((await read(offline)).note, 'keep\n& <text>')
  await ui.fileTagsDialog()
  el('replace').checked = true
  el('replace').onchange()
  await click('save')
  for (const path of paths) assert.equal((await read(path)).note, null)
  const reloaded = await import('../app/ui/file-tags-preview.js?reload=' + locale)
  assert.deepEqual([...reloaded.taggedPaths('Only one')], [paths[0]])
  assert.deepEqual([...reloaded.taggedPaths('Offline')], [offline])
}

const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-tags')
const request = { kind: 'edit', paths, add: ['Review'], remove: [], note: 'both' }
await native.fileTags(request)
await native.search(req, 'all', null, 'Review')
await native.searchFolders(req, 'all', 'Review')
await native.semantic(req, 'Review')
assert.deepEqual(calls, [
  ['file_tags', { request }], ['search', { req, resultType: 'all', tag: 'Review' }],
  ['search_folders', { req, resultType: 'all', tag: 'Review' }], ['semantic', { req, tag: 'Review' }],
])
console.log('File tags OK — en/zh/zh-TW, single and bulk edits, note preservation and clearing, offline, reload, filtering, paging, IPC')
