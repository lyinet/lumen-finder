// Drive the actual result action and shared log on the offline preview disk.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { mockArchiveBatches } from '../app/ui/archive-preview.js'
import { generatedZips } from '../app/ui/zip-preview.js'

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
ui.state.view = 'fixture'
assert.ok(readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8').includes("$('#batch-archive').onclick = archiveDialog"))
const el = key => fixture.modal.querySelector('#ab-' + key)
const xf = key => fixture.modal.querySelector('#xf-' + key)
const click = key => el(key).onclick()
const open = (...files) => {
  ui.state.hits = files
  ui.state.selectedPaths = new Set(files.map(f => f.path))
  return ui.archiveDialog()
}
const search = async query => (await api.search({ query, sort: 'name', limit: 100 })).hits
const folder = await api.pickFolder()
const originals = await search('Lumen-sample')
const [a, b] = originals
const sample = (await search('ext:zip')).find(f => !f.offline && !f.cloud)
const archiveName = 'Reviewed-<&>.zip'
const loadArchive = async () => (await search('Reviewed-')).find(f => f.path === folder + '/' + archiveName)
const changed = async () => (await search('Lumen-sample')).filter(f => f.parent === folder)
const undo = async () => {
  assert.equal(xf('undo').hidden, false)
  await xf('undo').onclick()
  assert.equal(xf('status').textContent, T.archives.undoHint)
  await xf('undo').onclick()
  assert.equal(xf('undo').hidden, true)
  xf('close').onclick()
}
const archive = api.archiveBatch
const calls = []
api.archiveBatch = async request => {
  const reply = await archive(request)
  calls.push({ request, reply })
  return reply
}
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.archives
  open(a, b)
  assert.ok(fixture.modal.html.includes(t.title))
  assert.equal(el('operation').value, 'pack')
  assert.equal(el('commit').hidden, true)
  await click('pick')
  el('name').value = archiveName
  el('name').oninput()
  await click('preview')
  const preview = calls.at(-1).reply.batch
  assert.deepEqual(preview.rows.map(r => r.name), [a.name, b.name])
  assert.ok(el('status').textContent.includes(t.estimate))
  assert.ok(el('list').innerHTML.includes(a.path))
  assert.equal(await loadArchive(), undefined)
  el('name').oninput()
  assert.ok(el('commit').hidden)
  await click('preview')
  const committing = click('commit')
  await click('commit')
  await committing
  assert.deepEqual(Object.keys(calls.at(-1).request).sort(), ['action', 'revision'])
  const zip = await loadArchive()
  assert.equal(zip.size, preview.bytes)
  const list = await api.browseZip({ id: zip.id, path: zip.path })
  assert.deepEqual(list.entries.map(({ name, size }) => [name, size]), preview.rows.map(r => [r.name, r.size]))
  const [packed] = await api.transferLog()
  assert.equal(packed.operation, 'pack')
  assert.equal(packed.fileCount, 2)
  assert.equal(packed.rows.length, 1, 'only one output ZIP can be undone')
  await click('preview')
  assert.equal(el('error').textContent, t.exists)
  assert.ok(el('commit').hidden)
  click('close')
  open(sample)
  await click('pick')
  await click('preview')
  assert.equal(el('error').textContent, T.zip_browser.unsafe)
  assert.ok(el('commit').hidden)
  click('close')
  open(zip)
  assert.equal(el('operation').value, 'extract')
  await click('pick')
  await click('preview')
  assert.ok(el('list').innerHTML.includes('Reviewed-&lt;&amp;&gt;.zip'))
  await click('commit')
  assert.equal((await changed()).length, 2)
  await click('preview')
  assert.ok(el('commit').disabled)
  assert.ok(el('list').innerHTML.includes(t.skipped))
  el('policy').value = 'rename'
  el('policy').onchange()
  await click('preview')
  assert.ok(el('list').innerHTML.includes('Lumen-sample-a (2).txt'))
  await click('commit')
  assert.equal((await changed()).length, 4)
  click('undo')
  assert.ok(xf('status').textContent.includes(t.extract))
  await undo()
  const copies = await changed()
  assert.equal(copies.length, 2)
  open(a, copies.find(f => f.name === a.name))
  await click('pick')
  await click('preview')
  assert.equal(el('error').textContent, t.exists)
  await click('log')
  await settle()
  assert.ok(xf('history').innerHTML.includes(t.pack))
  xf('history').value = '1'
  xf('history').onchange()
  await undo()
  assert.deepEqual(await search('Lumen-sample'), originals)
  open()
  await settle()
  xf('history').value = '2'
  xf('history').onchange()
  await undo()
  assert.equal(await loadArchive(), undefined)
}

// Two safe entries followed by an unsafe one, with no precomputed issue flag.
const disk = [{ path: '/fixture/x.zip', id: 1, name: 'x.zip', size: 77 }]
const run = mockArchiveBatches(disk, new Map(), () => disk, () => {}, () => assert.fail('unexpected write'))
for (const name of ['../evil.txt', 'dir/../x', '/absolute.txt', 'c:\\file', 'dir//file']) {
  generatedZips.set(disk[0], ['dir/a', 'b', name].map(name => ({ name, size: 2, compressed: 2 })))
  await assert.rejects(run({ action: 'preview', items: [[1, disk[0].path]], target: '/out', operation: 'extract',
    policy: 'rename' }), error => error === 'unsafe')
  assert.equal(disk.length, 1)
}
const ipc = []
window.__TAURI__ = { core: { invoke: async (...args) => ipc.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-archive')
const requests = [calls[0].request, { action: 'commit', revision: 4 }]
for (const request of requests) await native.archiveBatch(request)
await native.transferLog()
await native.commitTransfer(8, true)
assert.deepEqual(ipc, [...requests.map(request => ['archive_batch', { request }]),
  ['transfer_log'], ['commit_transfer', { revision: 8, undo: true }]])
console.log('Archive workbench OK · en default, three locales, ZIP listing, conflicts, traversal, shared log and full undo')
