// Exercise actual dialog + both bridges against in-memory search fixtures.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { renameItems, mockRename } from '../app/ui/batch-rename.js'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
assert.equal(LANG, 'en')
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: () => null, setItem() {} }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const load = async () => (await api.search({ query: 'Lumen-sample', sort: 'name' })).hits
const files = await load()
assert.equal(files.length, 5)
const items = renameItems(files, { prefix: 'α-', suffix: '-2', find: 'sample', replacement: '$&' })
assert.equal(items[0].name, 'α-Lumen-$&-a-2.txt')
const proposal = (i, name) => ({ id: files[i].id, path: files[i].path, name })
const check = await api.previewRename([proposal(0,'é.txt'), proposal(1,'e\u0301.txt'), proposal(2,'../oops'), proposal(3,files[4].name), items[4]])
assert.deepEqual(check.statuses, ['conflict', 'conflict', 'invalid', 'conflict', 'ready'])
const moved = await api.commitRename(check.revision, false)
assert.equal(moved.undoable, true)
assert.equal((await load()).length, 4)
await assert.rejects(api.commitRename(check.revision, false))
assert.equal((await api.commitRename(check.revision, true)).undoable, false)
assert.deepEqual(await load(), files)

const disk = structuredClone(files)
const preview = mockRename(disk, new Map())
const review = await preview.previewRename(items)
disk[0].offline = true
disk[1].path = files[1].parent + '/' + items[2].name
const report = await preview.commitRename(review.revision, false)
assert.deepEqual(report.statuses, ['missing','missing','conflict','done','done'])
disk[1].path = files[3].path
const partial = await preview.commitRename(review.revision, true)
assert.equal(partial.undoable, true)
assert.equal(partial.statuses[3], 'conflict')
disk[1].path = files[1].path
assert.equal((await preview.commitRename(review.revision, true)).undoable, false)
assert.equal(disk[3].path, files[3].path)

ui.state.view = 'fixture'
ui.renameDialog()
assert.equal(ui.notices.at(-1), T.selection_empty)
ui.state.hits = [...files, files[0]]
ui.state.selectedPaths = new Set(files.map(f => f.path))
const el = id => fixture.modal.querySelector('#rename-' + id)
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  ui.renameDialog()
  assert.ok(fixture.modal.html.includes(T.rename.title))
  await wait(205)
  assert.equal(el('status').textContent, T.rename.empty)
  el('prefix').value = '/invalid'
  el('fields').oninput()
  await wait(205)
  assert.equal(el('apply').disabled, true)
  assert.match(el('list').innerHTML, /rename-issue/)
  assert.ok(el('list').innerHTML.includes(T.rename.invalid))
  el('prefix').value = 'new-'
  el('fields').oninput()
  await wait(205)
  assert.equal(el('apply').disabled, false)
  assert.equal(el('status').textContent, T.rename.summary(5, 0))
  await el('apply').onclick()
  assert.equal(el('status').textContent, T.rename.result(5, 0))
  assert.ok((await load()).every(f => f.name.startsWith('new-')))
  await el('undo').onclick()
  assert.equal(el('status').textContent, T.rename.undone(5, false))
  assert.deepEqual(await load(), files)
  el('close').onclick()
}
// Occupy just one target outside the selection. The toolbar action must
// leave it alone, move the other three, then undo only those three.
const occupied = await api.previewRename([proposal(4,'new-'+files[0].name)])
await api.commitRename(occupied.revision,false)
ui.state.hits = files.slice(0,4)
ui.state.selectedPaths = new Set(ui.state.hits.map(file => file.path))
ui.renameDialog()
el('prefix').value = 'new-'
el('fields').oninput()
await wait(205)
assert.equal(el('apply').textContent, T.rename.skip(3))
assert.equal(el('status').textContent, T.rename.summary(3,1))
assert.equal(el('list').innerHTML.match(/rename-issue/g).length,1)
await el('apply').onclick()
assert.equal(el('status').textContent,T.rename.result(3,1))
assert.equal((await load()).filter(f => f.name.startsWith('new-')).length,4)
await el('undo').onclick()
assert.equal(el('status').textContent,T.rename.undone(3,false))
assert.deepEqual((await load()).filter(f => f.name.startsWith('new-')).map(f=>f.id),[files[4].id])
el('close').onclick()
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const native = (await import('../app/ui/bridge.js?rename-native')).api
await native.previewRename(items)
await native.commitRename(8, false)
await native.commitRename(8, true)
assert.deepEqual(calls, [['preview_rename', { items }], ['commit_rename', {revision:8, undo:false}], ['commit_rename', {revision:8, undo:true}]])
console.log('Batch rename OK — dialog × 3 locales, both bridges, conflicts, partial failure and undo retry')
