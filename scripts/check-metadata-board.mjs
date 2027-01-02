// Synthetic files, local in-memory storage and the real Collections entry.
import assert from 'node:assert/strict'
import { setImmediate as settle, setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { previewBoard } from '../app/ui/metadata-board-preview.js'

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
const { showMetadataBoard } = await import('../app/ui/metadata-board.js')
const node = html => {
  const item = fixture.element(html)
  item.children = []
  item.append = (...children) => item.children.push(...children)
  return item
}
document.createElement = () => ({ set innerHTML(html) { this.content = { firstElementChild: node(html) } } })
const view = node('')
document.querySelector = key => key === '#view' ? view : null
const { ui } = fixture
const board = key => fixture.modal.querySelector('#mb-' + key)
const editor = key => fixture.modal.querySelector('#md-' + key)
const change = (id, value) => {
  board(id).value = value
  return board(id).onchange()
}
const pick = index => board('groups').onclick({
  target: { closest: () => ({ dataset: { groupIndex: String(index) } }) },
})
const check = (index, checked = true) => board('files').onchange({
  target: { dataset: { file: String(index) }, checked },
})
const seed = async (paths, fields) => {
  const plan = await api.previewMetadata({ paths, add: [], remove: [], ...fields })
  return api.commitMetadata(plan.ticket)
}
const [first, second] = (await api.search({ query: 'Lumen-sample', sort: 'name' })).hits
await seed([first.path, second.path], { add: ['none'], color: 'blue', note: 'synthetic note body' })
await seed(['/Virtual/Detached'], { add: ['offline'], color: 'green' })
const bridge = await api.metadataBoard({ groupBy: 'color', tag: 'none', hasNote: true })
assert.deepEqual(bridge.groups, [{ key: 'blue', count: 2, bytes: first.size + second.size }])
assert.deepEqual(bridge.tags, ['none'])
assert.doesNotMatch(JSON.stringify(bridge), /offline|synthetic note body|Detached/)
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.board
  Object.assign(ui.state, { view: 'collections', userCollections: [], collection: null, customCollection: null })
  view.children = []
  await ui.viewCollections(view)
  const links = view.children.at(-1).children.find(child => child.html.includes('id="collection-board"'))
  assert.ok(links.html.includes(t.title.replaceAll('&', '&amp;')))
  const opener = links.querySelector('#collection-board')
  await opener.onclick()
  await wait(5)
  assert.equal(document.activeElement, board('axis'))
  assert.ok(board('edit').disabled)
  await change('axis', 'note')
  await change('tag', '#none')
  await change('color', 'blue')
  await change('note', 'with')
  assert.ok(board('groups').innerHTML.includes(t.with))
  assert.ok(board('files').innerHTML.includes(T.metadata.colors.blue))
  assert.doesNotMatch(board('files').innerHTML, /synthetic note body/)
  check(0)
  assert.equal(board('page-all').indeterminate, true)
  assert.equal(board('count').textContent, T.selection_count(1))
  await change('note', 'without')
  assert.equal(board('empty').textContent, t.noMatches)
  assert.ok(board('edit').disabled)
  await board('reset').onclick()
  assert.equal(board('empty').textContent, '')
  assert.equal(board('tag').value, '')
  board('close').onclick()
  assert.equal(document.activeElement, opener)
}

setLanguage('en')
store.delete('lumen.preview.fileTags')
const files = Array.from({ length: 103 }, (_, i) => ({
  path: '/Synthetic/' + String(i).padStart(3, '0') + ' <test>.pdf', size: 10,
}))
const [a, b, c] = files.map(file => file.path)
await seed([a, b], { add: ['A'], color: 'purple' })
await seed([a, c], { add: ['B<&>'], note: 'hidden body' })
const read = request => previewBoard([...files, files[0]], request)
// An emoji sorts after the private-use BMP character in SQLite's UTF-8 order.
const unicodePaths = ['/Synthetic/📎', '/Synthetic/\ue000']
await seed(unicodePaths, { add: ['📎', '\ue000'] })
const unicodeBoard = previewBoard(unicodePaths.map(path => ({ path, size: 1 })), { groupBy: 'tag' })
assert.deepEqual(unicodeBoard.rows.map(row => row.path), unicodePaths.slice().reverse())
assert.deepEqual(unicodeBoard.tags, ['\ue000', '📎'])
assert.deepEqual(unicodeBoard.groups.map(item => item.key), unicodeBoard.tags)
assert.deepEqual(unicodeBoard.rows[0].tags, unicodeBoard.tags)
const unicodeReview = await api.previewMetadata({ paths: unicodePaths, add: [], remove: [] })
assert.deepEqual(unicodeReview.rows.map(item => item.path), unicodePaths.slice().reverse())
const all = read({ groupBy: 'tag' })
assert.equal(all.indexed, 103)
assert.equal(all.bytes, 1030)
assert.deepEqual(all.groups, [
  { key: '', count: 100, bytes: 1000 },
  { key: 'A', count: 2, bytes: 20 },
  { key: 'B<&>', count: 2, bytes: 20 },
])
assert.equal(all.rows.length, 50)
assert.equal(read({ groupBy: 'color', group: '', page: 99 }).page, 2)
assert.deepEqual(read({ groupBy: 'tag', group: 'A', tag: 'B<&>' }).rows.map(r => r.path), [a])
assert.deepEqual(read({ groupBy: 'note', group: 'without', color: 'purple' }).rows.map(r => r.path), [b])
assert.equal(read({ groupBy: 'color', tag: '', color: '', hasNote: false }).matched, 100)
assert.throws(() => read({ groupBy: 'note', group: 'bad' }), reason => reason === 'invalid')
assert.throws(() => read({ groupBy: 'tag', page: -1 }), reason => reason === 'invalid')

api.metadataBoard = async request => read(request)
const opener = node('')
let saved
await showMetadataBoard(opener, batch => { saved = batch })
await wait(5)
assert.match(board('groups').innerHTML, /#B&lt;&amp;&gt;/)
assert.match(board('files').innerHTML, /&lt;test&gt;/)
assert.doesNotMatch(board('files').innerHTML, /hidden body|<test>/)
assert.equal(board('page').textContent, 'Page 1 of 3')
check(0)
board('next').focus()
await board('next').onclick()
assert.equal(document.activeElement, board('next'))
await board('next').onclick()
assert.equal(document.activeElement, board('page-all'))
assert.equal(board('page').textContent, 'Page 3 of 3')
assert.ok(board('next').disabled)
check(2)
assert.equal(board('count').textContent, '2 selected')
board('prev').focus()
await board('prev').onclick()
assert.equal(document.activeElement, board('prev'))
await board('prev').onclick()
assert.equal(document.activeElement, board('page-all'))
assert.equal(board('page-all').indeterminate, true)
board('clear').onclick()
await pick(2)
check(0)
await pick(3)
assert.equal(board('page-all').indeterminate, true)
check(0)
check(1)
assert.equal(board('count').textContent, '2 selected')
await board('edit').onclick()
editor('cancel').onclick()
assert.equal(document.activeElement, board('edit'))
assert.equal(board('count').textContent, '2 selected')
await board('edit').onclick()
editor('remove').value = 'B<&>'
editor('mode').value = 'clear'
await editor('preview').onclick()
assert.equal(editor('status').textContent, T.metadata.summary(2, 0))
assert.equal(read({ groupBy: 'note', hasNote: true }).matched, 2)
await editor('apply').onclick()
await settle()
assert.equal(saved.fileCount, 2)
assert.ok(board('edit').disabled)
assert.equal(board('empty').textContent, T.board.noMembers)
assert.equal(board('files').innerHTML, '')
await pick(0)
assert.equal(board('empty').textContent, '')
assert.ok(!board('tag').innerHTML.includes('B&lt;'))
await api.undoMetadata(saved.revision)
await board('refresh').onclick()
assert.match(board('tag').innerHTML, /B&lt;/)

// The index can shrink independently of the annotation database. A group
// change must drop stale paths, but retain a matching path in another group.
check(0)
check(1)
let visible = files.slice(1)
api.metadataBoard = async request => previewBoard(visible, request)
await change('axis', 'note')
assert.equal(board('count').textContent, '1 selected')
assert.ok(board('summary').textContent.includes(T.board.selectionChanged))
await pick(2)
assert.equal(board('count').textContent, '1 selected')
assert.ok(!board('edit').disabled)
visible = files.slice(2)
await board('edit').onclick()
assert.ok(board('edit').disabled)
assert.equal(board('count').textContent, '0 selected')
assert.ok(board('summary').textContent.includes(T.board.selectionChanged))
assert.ok(fixture.modal.html.includes('id="mb-title"'))

// A file can stop matching a filter even when it stays indexed.
visible = files
await change('color', 'purple')
check(0)
check(1)
const recolored = await seed([b], { color: 'blue' })
await board('edit').onclick()
assert.equal(board('count').textContent, '1 selected')
assert.ok(fixture.modal.html.includes('id="mb-title"'))
await board('edit').onclick()
editor('add').value = 'selected'
await editor('preview').onclick()
assert.equal(editor('status').textContent, T.metadata.summary(1, 0))
assert.match(editor('review').innerHTML, /000 &lt;test&gt;/)
editor('cancel').onclick()
await api.undoMetadata(recolored.revision)
await board('reset').onclick()

// Delayed page loads must not steal focus or reopen an editor after a reset.
let resume
api.metadataBoard = request => new Promise(resolve => { resume = () => resolve(read(request)) })
board('next').focus()
const turning = board('next').onclick()
board('tag').focus()
resume()
await turning
assert.equal(document.activeElement, board('tag'))
check(0)
const opening = board('edit').onclick()
api.metadataBoard = async request => read(request)
await board('reset').onclick()
resume()
await opening
assert.ok(fixture.modal.html.includes('id="mb-title"'))
assert.ok(board('edit').disabled)

// Old requests must not repaint an empty, failed, newer or closed board.
let resolveFirst
api.metadataBoard = () => new Promise(resolve => { resolveFirst = resolve })
const pending = change('color', 'red')
api.metadataBoard = async request => read(request)
await change('color', 'purple')
const current = board('files').innerHTML
resolveFirst(all)
await pending
assert.equal(board('files').innerHTML, current)
api.metadataBoard = async () => { throw 'storage' }
await board('refresh').onclick()
assert.equal(board('refresh').textContent, T.retry)
assert.equal(board('summary').textContent, T.board.error)
assert.ok(board('edit').disabled)
api.metadataBoard = async request => previewBoard([], request)
await board('refresh').onclick()
assert.equal(board('empty').textContent, T.board.empty)
api.metadataBoard = () => new Promise(resolve => { resolveFirst = resolve })
const closing = board('refresh').onclick()
const detached = board('files')
board('close').onclick()
resolveFirst(all)
await closing
assert.equal(detached.innerHTML, '')
assert.equal(document.activeElement, opener)

const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?board-ipc')
const request = { groupBy: 'tag', tag: '', hasNote: false, group: '', page: 0 }
await native.metadataBoard(request)
assert.deepEqual(calls, [['metadata_board', { request }]])
console.log('Tag & color board OK — Collections, 3 languages, combined filters, totals, paging, cross-group selection, edit and undo, races, errors and IPC')
