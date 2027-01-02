// Exercise the search dialog with synthetic paths and in-memory preview storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { mockDirectorySnapshots } from '../app/ui/directory-snapshot-preview.js'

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
assert.ok(source.includes("$('#directory-snapshots').onclick = directorySnapshotDialog"))
const el = key => fixture.modal.querySelector('#ds-' + key)
const click = key => el(key).onclick()
const reveal = index => el('list').onclick({
  target: { closest: () => ({ dataset: { reveal: String(index) } }) },
})
const root = await api.pickFolder()
const file = (name, size = 2, mtime = 1700000000) => ({ path: root + '/' + name, size, mtime })
const original = api.directorySnapshot
const targets = []
api.reveal = async path => targets.push(path)

// Start with the real bridge's empty picker folder. Copy a file into it and undo.
await ui.directorySnapshotDialog()
await click('pick')
await click('save')
const [sample] = (await api.search({ query: 'Lumen-sample', sort: 'name' })).hits
const batch = await api.previewTransfer([sample], root, 'copy', 'skip')
await api.commitTransfer(batch.revision, false)
await click('compare')
assert.equal(el('added').textContent, T.directory_snapshots.added + ' 1')
await reveal(0)
assert.equal(targets.at(-1), root + '/' + sample.name)
await api.commitTransfer(batch.revision, true)
await click('compare')
assert.equal(el('status').textContent, T.directory_snapshots.same)
click('delete')
await click('confirm')
click('close')

for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.directory_snapshots
  const disk = [file('keep'), file('dir/gone'), file('dir/time'), file('size'),
    { path: root + '-sibling/outside', size: 1, mtime: 1700000000 }]
  api.directorySnapshot = mockDirectorySnapshots(disk, root)
  await ui.directorySnapshotDialog()
  assert.ok(fixture.modal.html.includes(t.title))
  assert.equal(el('status').textContent, t.empty)
  assert.ok(el('compare').disabled)
  await click('pick')
  assert.equal(el('root').textContent, root)
  el('name').value = '   '
  await click('save')
  assert.equal(el('error').textContent, t.invalidName)
  el('name').value = 'First <&>'
  const save = click('save')
  await click('save')
  await save
  assert.equal(el('status').textContent, t.captured(4))
  assert.ok(el('saved').innerHTML.includes('First &lt;&amp;&gt;'))
  const id = el('saved').value
  click('close')
  disk[2].mtime += 0.5
  disk[3].size++
  disk.splice(1, 1)
  disk.push(file('new/<file>'))
  await ui.directorySnapshotDialog()
  assert.equal(el('saved').value, id)
  await click('compare')
  assert.equal(el('status').textContent, t.changed(4))
  for (const [kind, count] of [['added', 1], ['deleted', 1], ['modified', 2]]) {
    assert.equal(el(kind).textContent, t[kind] + ' ' + count)
  }
  click('added')
  assert.ok(el('list').innerHTML.includes('new/&lt;file&gt;'))
  await reveal(0)
  assert.equal(targets.at(-1), root + '/new/<file>')
  click('deleted')
  assert.ok(el('list').innerHTML.includes(t.parent))
  await reveal(0)
  assert.equal(targets.at(-1), root + '/dir')
  click('modified')
  const rows = el('list').innerHTML
  assert.ok(rows.includes('dir/time') && rows.includes('.5') && rows.includes(t.before) && rows.includes(t.after))
  assert.ok(!rows.includes('dir/gone'))
  await reveal(1)
  assert.equal(targets.at(-1), root + '/size')
  click('rename')
  el('name').value = 'Second name'
  await click('save')
  assert.ok(el('saved').innerHTML.includes('Second name'))
  assert.equal(el('list').innerHTML, rows)
  await click('pick')
  await click('save')
  await click('compare')
  assert.equal(el('status').textContent, t.same)
  el('saved').value = id
  el('saved').onchange()
  for (let i = 0; i < 50; i++) disk.push(file('page-' + i))
  await click('compare')
  assert.equal(el('page').textContent, '1 / 2')
  click('next')
  assert.equal(el('page').textContent, '2 / 2')
  assert.equal((el('list').innerHTML.match(/data-reveal=/g) ?? []).length, 4)
  disk[0].offline = true
  await click('compare')
  assert.equal(el('error').textContent, t.unavailable)
  assert.ok(el('list').hidden && !el('list').innerHTML)
  click('delete')
  click('cancel')
  assert.equal(el('saved').value, id)
  const before = structuredClone(disk)
  for (let i = 0; i < 2; i++) {
    click('delete')
    await click('confirm')
  }
  assert.ok(el('compare').disabled)
  assert.deepEqual(disk, before)
  click('close')
}
api.directorySnapshot = original
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-snapshots')
const requests = [{ kind: 'list' }, { kind: 'capture', root, name: 'First' }, { kind: 'compare', id: 1 },
  { kind: 'rename', id: 1, name: 'Next' }, { kind: 'delete', id: 1 }]
for (const request of requests) await native.directorySnapshot(request)
assert.deepEqual(calls, requests.map(request => ['directory_snapshot', { request }]))
console.log('Folder snapshots OK — en/zh/zh-TW, capture, three change types, Finder targets, filters, paging, rename, delete, IPC')
