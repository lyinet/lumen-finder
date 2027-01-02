// No host files, Finder or Trash calls. Exercise the virtual data source,
// the Large Files entry and the same analysis view used by desktop IPC.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { bytes } from '../app/ui/common.js'
import { previewStorage } from '../app/ui/storage-preview.js'

assert.equal(LANG, 'en')
assert.equal(T.storage_analysis.title, 'Storage analysis')
const mib = 1024 ** 2
const roots = ['/disk', '/disk-other']
const files = [
  [1, '/disk/<set>/a.pdf', 90, 'pdf', 50],
  [2, '/disk/video.mp4', 60, 'video', 10],
  [3, '/disk/<set>/c.pdf', 50, 'pdf', null],
  [4, '/disk-other/b.pdf', 4, 'pdf', 1],
  [5, '/outside/file.pdf', 500, 'pdf', 5],
  [6, '/disk/cloud.pdf', 800, 'pdf', 6],
  [7, '/disk/../elsewhere/file.pdf', 900, 'pdf', 7],
].map(([id, path, size, kind, atime]) => ({ id, path, size: size * mib, kind, atime, mtime: 100 - id, cloud: id === 6 }))
const activity = [{ id: 1, last: 70, count: 1 }, { id: 2, at: 99, count: 0 }]
const analyze = (root, min) => previewStorage(files, roots, root, min, activity, 100)
const base = await analyze(null, 50)
assert.deepEqual([base.files, base.bytes, base.largeFiles, base.unknownAccess], [4, 204 * mib, 3, 1])
assert.deepEqual(base.folders.map(g => [g.key, g.files, g.bytes / mib]),
  [['/disk/<set>', 2, 140], ['/disk', 1, 60], ['/disk-other', 1, 4]])
assert.deepEqual(base.kinds.map(g => [g.key, g.files, g.bytes / mib]), [['pdf', 3, 144], ['video', 1, 60]])
assert.deepEqual(base.largest.map(f => f.id), [1, 2, 3, 4])
assert.deepEqual(base.oldest.map(f => [f.id, f.accessed]), [[2, 10], [1, 70]])
assert.equal((await analyze('/disk', 50)).files, 3)
await assert.rejects(analyze('/outside', 50), e => e === 'scope')
const many = Array.from({ length: 105 }, (_, id) => ({ ...files[0], id, path: '/disk/' + id + '/a.pdf',
  size: (id + 1) * mib, atime: id + 1 }))
const paged = await previewStorage(many, roots, null, 1, [], 200)
assert.equal(paged.largest.length, 100)
assert.equal(paged.oldest.length, 100)
assert.equal(paged.largest[0].id, 104)
assert.equal(paged.oldest[0].id, 0)

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
const store = new Map()
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }
const { api } = await import('../app/ui/bridge.js')
const { ui, element } = await import('./file-list-fixture.mjs')
const view = element(), nav = { querySelectorAll: () => [], querySelector: () => null }
const children = []
view.append = node => children.push(node)
document.querySelector = selector => selector === '#view' ? view : selector === '#nav' ? nav : null
const search = () => api.search({ query: 'Lumen-sample', sort: 'name' })
const sample = await search()
const preview = await api.storageAnalysis(null, 50)
assert.ok(preview.files > 100 && preview.oldest.length && preview.folders.length > 1)
assert.equal(preview.bytes, preview.kinds.reduce((n, g) => n + g.bytes, 0))
assert.equal(preview.bytes, preview.folders.reduce((n, g) => n + g.bytes, 0))
const revealed = [], writes = []
api.reveal = async path => revealed.push(path)
for (const key of ['trashLargeFiles', 'trashDuplicates', 'commitTransfer', 'commitRename', 'cleanIndexEntries']) {
  api[key] = () => writes.push(key)
}
const requests = []
const run = async (root, min) => { requests.push([root, min]); return analyze(root, min) }
const el = id => children.at(-1).querySelector('#sa-' + id)
const click = id => el(id).onclick()
const action = (key, i) => el(key === 'folder' ? 'folders' : 'files').onclick({
  target: { closest: () => ({ dataset: { [key]: String(i) } }) },
})
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.storage_analysis
  ui.state.view = 'large'
  children.length = 0
  await ui.viewList('large')
  assert.ok(children[0].html.includes(t.title))
  let finish
  api.storageAnalysis = (root, min) => new Promise(resolve => {
    assert.deepEqual([root, min], [null, 50])
    finish = () => resolve(base)
  })
  children[0].querySelector('#large-storage').onclick()
  assert.equal(ui.state.view, 'storage')
  assert.equal(el('status').textContent, t.loading)
  assert.ok(el('refresh').disabled)
  assert.deepEqual((await search()).hits, sample.hits)
  finish()
  await settle()
  assert.equal(el('error').textContent, '')
  assert.equal(el('status').textContent, t.total('4', bytes(base.bytes)))
  assert.ok(el('folders').innerHTML.includes('/disk/&lt;set&gt;'))
  assert.ok(el('kinds').innerHTML.includes(T.kind.pdf))
  assert.ok(el('files').innerHTML.includes(t.unknown))
  for (const label of [t.title, t.candidates, t.largest, t.oldest, t.refresh]) assert.ok(children.at(-1).html.includes(label))
  await action('folder', 0)
  await action('reveal', 0)
  assert.deepEqual(revealed.slice(-2), ['/disk/<set>', files[0].path])
  action('pick', 0)
  click('oldest')
  assert.equal(el('hint').textContent, t.ranking('2', '3', '1'))
  assert.ok(el('files').innerHTML.indexOf('video.mp4') < el('files').innerHTML.indexOf('a.pdf'))
  assert.ok(!el('files').innerHTML.includes('c.pdf'))
  assert.ok(el('files').innerHTML.includes(t.remove))
  action('pick', 0)
  click('candidates')
  assert.equal(el('estimate').textContent, t.estimate('2', bytes(150 * mib)))
  assert.equal(el('note').textContent, t.preview)
  api.storageAnalysis = run
  el('root').value = '/disk'
  await el('root').onchange()
  assert.deepEqual(requests.at(-1), ['/disk', 50])
  assert.equal(el('estimate').textContent, t.estimate('2', bytes(150 * mib)))
  files[0].size += mib
  await click('refresh')
  assert.equal(el('estimate').textContent, t.estimate('1', bytes(60 * mib)))
  assert.ok(!el('files').innerHTML.includes('a.pdf'))
  files[0].size -= mib
  click('clear')
  assert.equal(el('hint').textContent, t.noCandidates)
  click('oldest')
  el('min').value = '100'
  await el('min').onchange()
  assert.equal(el('hint').textContent, t.ranking('0', '0', '0'))
  api.storageAnalysis = async () => paged
  await click('refresh')
  click('next')
  assert.equal(el('range').textContent, '9–16 / 105')
  click('prev')
  assert.equal(el('range').textContent, '1–8 / 105')
  api.storageAnalysis = async () => { throw 'scope' }
  await click('refresh')
  assert.equal(el('error').textContent, t.scopeChanged)
  assert.ok(el('report').hidden && !el('refresh').disabled)
  api.storageAnalysis = run
  await click('refresh')
  assert.ok(!el('report').hidden)
}
assert.deepEqual(writes, [])
assert.deepEqual(await api.transferLog(), [])
assert.deepEqual((await search()).hits, sample.hits)
const calls = []
globalThis.window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: desktop } = await import('../app/ui/bridge.js?storage-native')
await desktop.storageAnalysis('/disk', 50)
assert.deepEqual(calls, [['storage_analysis', { root: '/disk', minimumMib: 50 }]])
console.log('Storage analysis OK · three locales, scopes, grouping, both rankings, concurrent search, reveal, preview, refresh, IPC')
