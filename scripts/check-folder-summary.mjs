// Synthetic folder sets and the real preview/IPC adapters.
import assert from 'node:assert/strict'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { folderMarkup, folderPanel, summarizeFolders } from '../app/ui/folder-summary.js'
import { keywordRequest } from '../app/ui/search.js'
import { selectionKey } from '../app/ui/result-selection.js'
import { esc } from '../app/ui/common.js'

assert.equal(LANG, 'en')
const parent = '/virtual/<目录> & "100%_x"'
const nested = parent + '/nested'
const hits = [
  { parent, size: 0, mtime: 40 }, { parent, size: 8, mtime: 10 },
  { parent: nested, size: 4096, mtime: 20 }, { path: '/top.png', size: 1, mtime: 80 },
]
const groups = summarizeFolders(hits)
assert.deepEqual(groups, [
  { parent, count: 2, bytes: 8, latest: 40 },
  { parent: nested, count: 1, bytes: 4096, latest: 20 },
  { parent: '/', count: 1, bytes: 1, latest: 80 },
])
assert.deepEqual(summarizeFolders([]), [])
const criteria = { kinds: new Set(['pdf']), query: 'report size:>1KB ext:pdf', sort: 'largest', semantic: false }
assert.notEqual(selectionKey(criteria), selectionKey({ ...criteria, resultParent: parent }))
assert.deepEqual(keywordRequest(criteria.query, 80, criteria),
  keywordRequest(criteria.query, 80, { ...criteria, resultParent: parent }))

const elements = new Map()
const el = name => elements.get('folders-' + name)
globalThis.document = { documentElement: {}, getElementById: id => elements.get(id) }
const choose = key => el('list').onclick({ target: { closest: () => ({ dataset: { folder: String(key) } }) } })
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.folder_summary
  const html = folderMarkup()
  for (const label of [t.count, t.bytes, t.latest, t.parent, t.clear]) assert.ok(html.includes(esc(label)))
  elements.clear()
  for (const key of ['toggle', ...Array.from(html.matchAll(/id="folders-([^"]+)"/g), m => m[1])]) {
    elements.set('folders-' + key, { setAttribute(k, v) { this[k] = v }, focus() { document.activeElement = this } })
  }
  let current = null, reads = 0, data = groups, semantic = false
  const panel = folderPanel({
    read: async () => { reads++; return data },
    parent: () => current, semantic: () => semantic,
    select(path) { current = path; panel.reset(); return panel.ready() },
  })
  panel.reset()
  await panel.ready()
  assert.equal(reads, 0)
  await el('toggle').onclick()
  assert.equal(el('status').textContent, t.summary('3', '4'))
  assert.equal(el('toggle')['aria-expanded'], 'true')
  const markup = () => el('list').innerHTML
  assert.match(markup(), /max="4" value="2"/)
  assert.ok(markup().includes('50%') && markup().includes('4.0 KB'))
  assert.ok(markup().includes(esc(parent)) && !markup().includes('<目录>'))
  for (const [sort, path] of [['bytes', nested], ['latest', '/'], ['parent', '/'], ['count', parent]]) {
    el('sort').value = sort
    el('sort').onchange()
    assert.ok(markup().split('</bdi>')[0].endsWith('>' + esc(path)), sort)
  }
  assert.equal(reads, 1)
  await choose(0)
  assert.equal(current, parent)
  assert.equal(el('active').textContent, parent)
  assert.equal(document.activeElement, el('clear'))
  assert.ok(el('toggle').hidden)
  assert.equal(reads, 1)
  await el('clear').onclick()
  assert.equal(current, null)
  assert.equal(document.activeElement, el('toggle'))
  assert.equal(reads, 2)

  // A failed main search can be followed by a collapse and reopen before
  // the user retries it. No summary request is pending at that point.
  panel.reset(true)
  await el('toggle').onclick()
  await el('toggle').onclick()
  assert.equal(el('status').textContent, t.failed)
  assert.equal(reads, 2)

  let finish
  data = new Promise(resolve => { finish = resolve })
  panel.reset()
  const pending = panel.ready()
  data = []
  panel.reset()
  await panel.ready()
  finish(groups)
  await pending
  assert.equal(markup(), '')
  assert.equal(el('status').textContent, t.empty)
  data = [groups[0], groups[0]]
  panel.reset()
  await panel.ready()
  assert.equal(el('status').textContent, t.failed)
  assert.equal(el('retry').hidden, false)
  semantic = true
  data = Array.from({ length: 51 }, (_, i) => ({ parent: '/folder-' + i, count: 51 - i, latest: -i, bytes: 0 }))
  await el('retry').onclick()
  assert.ok(el('status').textContent.includes(t.semantic))
  assert.equal(markup().match(/data-folder=/g).length, 50)
  el('next').onclick()
  assert.match(markup(), /data-folder="50"/)
  assert.ok(el('next').disabled)
  await choose(50)
  assert.equal(current, '/folder-50')
  panel.dispose()
}

setLanguage('en')
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: () => null }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js?folder-preview')
const req = { query: '', kinds: [], offset: 24, limit: 1, sort: 'largest' }
const full = await api.search({ ...req, offset: 0, limit: 100000 }, 'all')
const summary = await api.searchFolders(req, 'all')
assert.ok(full.total > 80 && summary.length > 1)
const sorted = rows => rows.slice().sort((a, b) => a.parent.localeCompare(b.parent))
assert.deepEqual(sorted(summary), sorted(summarizeFolders(full.hits)))
const first = summary.find(item => item.count > 1)
const drill = await api.search({ ...req, offset: 1 }, 'all', first.parent)
assert.equal(drill.total, first.count)
assert.equal(drill.hits[0].parent, first.parent)
assert.deepEqual(drill.hits[0], full.hits.filter(f => f.parent === first.parent)[1])
assert.equal((await api.search(req, 'all', first.parent + '/%')).total, 0)
const saved = { ...req, query: 'Lumen-sample ext:txt size:>=1B', offset: 0,
  group: { mode: 'and', conditions: [{ field: 'name', value: 'Lumen-sample' }] } }
const copy = structuredClone(saved)
const filtered = await api.searchFolders(saved, 'documents')
assert.equal(filtered.reduce((n, g) => n + g.count, 0), 5)
assert.deepEqual(await api.searchFolders(saved, 'images'), [])
assert.deepEqual(saved, copy)

const calls = []
window.__TAURI__ = { core: { invoke: (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-folders')
await native.searchFolders(saved, 'documents')
await native.search(saved, 'documents', parent)
await native.search(saved, 'documents', null)
await native.search(req)
assert.deepEqual(calls, [
  ['search_folders', { req: saved, resultType: 'documents' }],
  ['search', { req: saved, resultType: 'documents', parent }],
  ['search', { req: saved, resultType: 'documents' }], ['search', { req }],
])
console.log('Folder summary OK — three locales, full hits, metrics, sorting, shares, paging, exact filter, stale replies, saved rules and IPC')
