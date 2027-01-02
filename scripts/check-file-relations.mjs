// In-memory records and dialog doubles. No system apps or user files.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { mockRename, renameItems } from '../app/ui/batch-rename.js'
import { previewRelations } from '../app/ui/file-relations-preview.js'
assert.equal(LANG, 'en')

const anchor = '/draft/Report.docx'
const paths = [
  anchor, '/draft/report.PDF', '/draft/notes.md', '/cloud/Report-v2_final-export.png',
  '/other/REPORT.txt', '/other/report.DOCX', '/other/reporter.pdf', '/other/Report-old.pdf',
  '/draft/nested/child.docx', anchor, '/draft/report.PDF',
]
const files = paths.map((path, i) => ({ path, cloud: i === 3, offline: i === 4 }))
const graph = (path = anchor, filter = 'all', page = 0) => previewRelations(files, { path, filter, page })
const all = graph()
assert.deepEqual(all.counts, { all: 4, format: 2, derived: 2, folder: 2 })
assert.deepEqual(all.rows[0], { path: paths[1], format: true, folder: true, derived: 'output', cloud: false, offline: false })
assert.deepEqual(graph(anchor, 'format').rows.map(r => r.path), [paths[1], paths[4]])
assert.deepEqual(graph(anchor, 'derived').rows.map(r => r.path), [paths[1], paths[3]])
assert.deepEqual(graph(anchor, 'folder').rows.map(r => r.path), [paths[1], paths[2]])
assert.equal(graph(paths[1], 'derived').rows[0].derived, 'source')
assert.equal(graph(anchor, 'derived').rows[1].cloud, true)
assert.equal(graph(anchor, 'format').rows[1].offline, true)
assert.throws(() => graph('/lost'), e => e === 'missing')
for (const request of [{ page: -1 }, { filter: 'bad' }, { filter: 'constructor' }, { extra: false }]) {
  assert.throws(() => previewRelations(files, { path: anchor, ...request }), e => e === 'invalid')
}
const unicode = [
  '/a/图.psd', '/b/图_導出.png', '/c/图-v1.jpg', '/d/图@2x.png', '/e/图（2）.png',
  '/f/图片.jpg', '/g/图_导出.jpg', '/h/图.PNG', '/i/图', '/j/图.img.jpg',
  '/k/Cafe\u0301.svg', '/l/CAFÉ.png', '/m/.draft', '/n/.draft.txt',
].map(path => ({ path }))
const links = (i, filter = 'all') => previewRelations(unicode, { path: unicode[i].path, filter })
assert.deepEqual(links(0).counts, { all: 6, format: 1, derived: 6, folder: 0 })
assert.equal(links(1, 'derived').rows[0].derived, 'source')
assert.equal(links(1, 'derived').rows[1].derived, 'version')
assert.equal(links(11, 'format').rows.length, 1)
assert.equal(links(12).counts.all, 0)

// The G1 fixture spans folders. The PDF contributes to all three filters.
const orbit = ['/Orbit/Orbit brief.docx', '/Orbit/Orbit brief.pdf', '/Orbit/Agenda.md',
  '/Exports/Orbit brief-export.png'].map(path => ({ path }))
for (const [filter, expected] of Object.entries({ all: [1, 3, 2], format: [1], derived: [1, 3], folder: [1, 2] })) {
  const result = previewRelations(orbit, { path: orbit[0].path, filter })
  assert.deepEqual(result.counts, { all: 3, format: 1, derived: 2, folder: 2 })
  assert.deepEqual(result.rows.map(row => row.path), expected.map(i => orbit[i].path))
}
assert.equal(previewRelations(orbit, { path: orbit[1].path }).rows[0].derived, 'source')

// Renaming an export of a version must preserve the intermediate source.
const versions = ['src/Plan-v2.docx', 'out/Proof.pdf', 'out/Proof (1).pdf', 'v/Plan-v20.pdf',
  'v/Plan-v2.1.pdf', 'v/Plan-v3-export.pdf', 'v/Plan-v2_導出（2）.png'].map((path, id) =>
  ({ id, path: '/' + path, name: path.split('/').pop() }))
const bytes = new Map(versions.map(f => [f.path, 'synthetic-' + f.id]))
const original = structuredClone({ versions, bytes })
const renamer = mockRename(versions, bytes)
const direction = (from, to) => previewRelations(versions, { path: versions[from].path, filter: 'derived' })
  .rows.find(row => row.path === versions[to].path)?.derived
const reviewed = await renamer.previewRename(renameItems(versions.slice(1, 3), {
  regex: true, find: '^Proof(.*)$', replacement: 'Plan-v2-export$1', template: '{name}',
}))
assert.deepEqual(reviewed.statuses, ['ready', 'ready'])
assert.equal(direction(0, 1), undefined)
assert.deepEqual((await renamer.commitRename(reviewed.revision, false)).statuses, ['done', 'done'])
assert.deepEqual(versions.slice(1, 3).map(f => f.name), ['Plan-v2-export.pdf', 'Plan-v2-export (1).pdf'])
assert.deepEqual([direction(0, 1), direction(0, 2), direction(1, 0), direction(2, 0), direction(0, 3)],
  ['output', 'output', 'source', 'source', 'version'])
assert.deepEqual([direction(0, 4), direction(0, 5), direction(0, 6), direction(6, 0)],
  ['version', 'version', 'output', 'source'])
assert.deepEqual((await renamer.commitRename(reviewed.revision, true)).statuses, ['restored', 'restored'])
assert.deepEqual({ versions, bytes }, original)
assert.equal(direction(0, 1), undefined)
assert.equal(direction(2, 0), undefined)

const store = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { showFileRelations } = await import('../app/ui/file-relations.js')
const el = key => fixture.modal.querySelector('#fr-' + key)
const opener = fixture.element()
const calls = []
const act = async (...args) => { calls.push(args) }
const open = (path = anchor) => showFileRelations(path, opener, act)
const click = button => el('list').onclick({ target: { closest: () => button } })
function edge(index, action) {
  const tags = [...el('list').innerHTML.matchAll(/<button\b[^>]+>/g)].map(match => match[0])
  const tag = tags.find(t => t.includes('data-edge="' + index + '"') && t.includes('data-action="' + action + '"'))
  assert.ok(tag, action + ' at ' + index)
  return { disabled: tag.includes('disabled'), dataset: { edge: String(index), action, generation: tag.match(/data-generation="(\d+)"/)[1] } }
}
api.fileRelations = async request => previewRelations(files, request)
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.relations
  await open()
  await wait(5)
  assert.equal(document.activeElement, el('all'))
  assert.ok(fixture.modal.html.includes(t.title))
  assert.equal(el('all').textContent, t.count(t.all, '4'))
  assert.equal(el('list').innerHTML.match(/role="listitem"/g).length, 4)
  assert.ok(el('list').innerHTML.includes(t.output))
  assert.ok(el('list').innerHTML.includes(T.cloud))
  await el('format').onclick()
  assert.equal(el('format').getAttribute('aria-pressed'), 'true')
  assert.ok(el('list').innerHTML.includes(t.offline))
  assert.ok(edge(1, 'open').disabled && edge(1, 'reveal').disabled)
  calls.length = 0
  await click(edge(1, 'open'))
  assert.equal(calls.length, 0)
  await click(edge(0, 'open'))
  await click(edge(0, 'reveal'))
  assert.deepEqual(calls, [['open', paths[1]], ['reveal', paths[1]]])
  const stale = edge(0, 'open')
  await click(edge(0, 'explore'))
  assert.ok(el('root').innerHTML.includes(paths[1]))
  assert.ok(el('list').innerHTML.includes(t.source))
  assert.equal(el('all').getAttribute('aria-pressed'), 'true')
  await click(stale)
  assert.equal(calls.length, 2)
  await el('back').onclick()
  assert.equal(el('format').getAttribute('aria-pressed'), 'true')
  assert.ok(el('back').disabled)
  await el('derived').onclick()
  assert.ok(el('list').innerHTML.includes(paths[3]))
  await el('folder').onclick()
  assert.ok(!el('list').innerHTML.includes(paths[3]))
  await click(edge(1, 'explore'))
  await el('format').onclick()
  assert.equal(el('status').textContent, t.noMatches)
  el('close').onclick()
  assert.equal(document.activeElement, opener)

  // A nested export links back to the version, in every display language.
  const pair = [versions[0], { path: '/out/Plan-v2-export (1).pdf' }]
  api.fileRelations = async request => previewRelations(pair, request)
  await open(pair[0].path)
  await wait(5)
  await el('derived').onclick()
  assert.ok(el('list').innerHTML.includes(t.output))
  assert.ok(!el('list').innerHTML.includes(t.version))
  await click(edge(0, 'explore'))
  assert.ok(el('root').innerHTML.includes(pair[1].path))
  assert.ok(el('list').innerHTML.includes(t.source))
  await el('back').onclick()
  assert.equal(el('derived').getAttribute('aria-pressed'), 'true')
  assert.ok(el('list').innerHTML.includes(t.output))
  el('close').onclick()
  api.fileRelations = async request => previewRelations(files, request)
}
setLanguage('en')
const many = [{ path: anchor }, ...Array.from({ length: 81 }, (_, i) => ({ path: '/draft/' + String(i).padStart(2, '0') }))]
api.fileRelations = async request => previewRelations(many, request)
await open()
await wait(5)
await el('folder').onclick()
el('next').focus()
await el('next').onclick()
assert.equal(document.activeElement, el('next'))
await el('next').onclick()
assert.equal(document.activeElement, el('prev'))
assert.equal(el('page').textContent, 'Page 3 of 3')
assert.ok(el('list').innerHTML.includes('/draft/80'))
await click(edge(0, 'explore'))
await el('back').onclick()
assert.equal(el('page').textContent, 'Page 3 of 3')
many.pop()
await el('refresh').onclick()
assert.equal(el('page').textContent, 'Page 2 of 2')
assert.equal(el('next').disabled, true)
many.shift()
await el('refresh').onclick()
assert.equal(el('list').innerHTML, '')
assert.equal(el('status').textContent, T.relations.missing)
api.fileRelations = async () => { throw 'storage' }
await el('refresh').onclick()
assert.equal(el('status').textContent, T.relations.error)
api.fileRelations = async request => previewRelations([{ path: anchor }], request)
await el('refresh').onclick()
assert.equal(el('status').textContent, T.relations.empty)
el('close').onclick()

const strange = '/draft/<svg>&"\r.txt'
api.fileRelations = async request => previewRelations([{ path: anchor }, { path: strange }], request)
await open()
assert.match(el('list').innerHTML, /&lt;svg&gt;&amp;&quot;&#13;/)
assert.doesNotMatch(el('list').innerHTML, /<svg>/)
await click(edge(0, 'open'))
assert.deepEqual(calls.at(-1), ['open', strange])
let finish
api.fileRelations = () => new Promise(resolve => { finish = resolve })
const pending = el('refresh').onclick()
api.fileRelations = async request => previewRelations(files, request)
await el('derived').onclick()
const latest = el('list').innerHTML
finish(all)
await pending
assert.equal(el('list').innerHTML, latest)
api.fileRelations = () => new Promise(resolve => { finish = resolve })
const closing = el('refresh').onclick()
el('close').onclick()
finish(all)
await closing
assert.equal(fixture.modal, null)
assert.equal(document.activeElement, opener)

const nativeCalls = []
window.__TAURI__ = { core: { invoke: async (...args) => nativeCalls.push(args) }, event: {} }
const native = (await import('../app/ui/bridge.js?relations-native')).api
const request = { path: anchor, filter: 'derived', page: 2 }
await native.fileRelations(request)
assert.deepEqual(nativeCalls, [['file_relations', { request }]])
console.log('Related files OK · directions, overlapping filters, Unicode, graph traversal, open/reveal, pagination, stale responses, IPC and three locales')
