// Synthetic disk, application dialog handlers and native request contract.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { mockIntegrity } from '../app/ui/integrity-preview.js'

const storage = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, val) => storage.set(key, String(val)),
}
assert.equal(LANG, 'en')
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const downloads = fixture.captureFileDownloads().downloads
const files = (await api.search({ query: 'Lumen-sample', sort: 'name' })).hits
assert.equal(files.length, 5)
const [a, b] = files
const im = id => fixture.modal.querySelector('#im-' + id)
const xf = id => fixture.modal.querySelector('#xf-' + id)
const click = id => im(id).onclick()
const load = async (...selected) => {
  ui.state.hits = files
  ui.state.selectedPaths = new Set(selected.map(f => f.path))
  await ui.integrityDialog()
}
function importDoc(doc) {
  im('input').files = [new Blob([JSON.stringify(doc)])]
  return im('input').onchange()
}
const sha = text => createHash('sha256').update(text).digest('hex')
const source = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
assert.match(source, /id="file-integrity" aria-haspopup="dialog"/)
assert.ok(source.includes("$('#file-integrity').onclick = integrityDialog"))
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.integrity
  await load(a, b)
  assert.ok(fixture.modal.html.includes(t.title))
  assert.ok(fixture.modal.html.includes(t.create(2)))
  assert.ok(!im('create').disabled)
  im('name').value = '<Synthetic & 文件>'
  const creating = click('create')
  await click('create')
  await creating
  assert.equal(im('error').textContent, '')
  const id = im('saved').value
  assert.ok(id)
  assert.ok(im('saved').innerHTML.includes('&lt;Synthetic &amp; 文件&gt;'))
  assert.ok(im('list').innerHTML.includes(sha('violet')))
  assert.ok(im('list').innerHTML.includes(sha('indigo')))
  assert.equal((await api.transferLog())[0].operation, 'integrityCreate')
  await click('export')
  assert.equal(downloads.at(-1).name, 'lumen-sha256.json')
  const doc = JSON.parse(await downloads.at(-1).blob.text())
  assert.deepEqual(doc.files, [{ path: a.path, sha256: sha('violet') }, { path: b.path, sha256: sha('indigo') }])
  assert.equal(doc.algorithm, 'SHA-256')
  click('close')
  await load()
  assert.equal(im('saved').value, id)
  assert.ok(im('create').disabled && !im('verify').disabled)
  await click('verify')
  assert.ok(im('status').textContent.includes(t.intact + ' 2'))
  const previous = im('list').innerHTML
  const picker = api.pickFolder
  api.pickFolder = async () => null
  await click('folder')
  api.pickFolder = picker
  assert.equal(im('list').innerHTML, previous)
  assert.ok(im('status').textContent.includes(t.intact + ' 2'))
  await click('export')
  assert.equal(im('list').innerHTML, previous)
  const count = (await api.transferLog()).length
  for (const invalid of [
    { ...doc, files: [...doc.files, doc.files[0]] },
    { ...doc, folder: a.parent + '-elsewhere' },
    { ...doc, files: [{ ...doc.files[0], path: '/sandbox/../other' }] },
    { ...doc, version: 2 },
  ]) {
    await importDoc(invalid)
    assert.equal(im('error').textContent, t.invalid)
    assert.equal(im('saved').value, id)
  }
  assert.equal((await api.transferLog()).length, count)
  click('delete')
  click('cancel')
  assert.equal(im('saved').value, id)
  click('delete')
  await click('delete')
  assert.equal(im('verify').disabled, true)
  await importDoc(doc)
  assert.equal(im('status').textContent, t.imported)
  assert.equal((await api.transferLog())[0].operation, 'integrityImport')
  await click('verify')
  assert.ok(im('status').textContent.includes(t.intact + ' 2'))
  const imported = im('saved').value

  // A real transfer on the virtual disk adds a file below a previously empty root.
  await click('folder')
  const root = await api.pickFolder()
  assert.equal(im('scope').textContent, root)
  const move = await api.previewTransfer([a], root, 'move', 'skip')
  await api.commitTransfer(move.revision, false)
  await click('verify')
  assert.ok(im('status').textContent.includes(t.added + ' 1'))
  assert.ok(im('list').innerHTML.includes(root + '/' + a.name))
  im('saved').value = imported
  await im('saved').onchange()
  await click('verify')
  assert.ok(im('status').textContent.includes(t.missing + ' 1'))
  assert.ok(im('status').textContent.includes(t.added + ' 0'))
  im('filter').value = 'missing'
  im('filter').onchange()
  assert.ok(im('list').innerHTML.includes(a.path) && !im('list').innerHTML.includes(b.path))
  click('log')
  await settle()
  assert.ok(xf('history').innerHTML.includes(t.integrityVerify))
  assert.ok(xf('history').innerHTML.includes(t.integrityExport))
  assert.ok(xf('list').innerHTML.includes(t.missing))
  assert.ok(xf('undo').hidden && xf('apply').hidden)
  xf('history').value = '2'
  xf('history').onchange()
  assert.ok(!xf('undo').hidden)
  xf('history').value = '0'
  xf('history').onchange()
  assert.ok(xf('undo').hidden)
  xf('close').onclick()
  await api.commitTransfer(move.revision, true)
  await load()
  for (let i = 0; i < 2; i++) {
    click('delete')
    await click('delete')
  }
  click('close')
}

const disk = ['a', 'sub/b', 'c'].map((p, id) => ({ id, path: '/Synthetic/' + p }))
const data = new Map(disk.map(f => [f.path, 'abc']))
const preview = mockIntegrity(disk, data, () => {})
const saved = await preview({ kind: 'create', name: 'Test', folder: '/Synthetic', items: [] })
data.set(disk[0].path, 'abd')
disk.pop()
disk.push({ id: 7, path: '/Synthetic/sub/new' }, { id: 8, path: '/Synthetic-sibling/ignored' })
const verify = { kind: 'verify', id: saved.current.id }
assert.deepEqual((await preview(verify)).report, [
  ['/Synthetic/a', 'damaged'], ['/Synthetic/c', 'missing'], ['/Synthetic/sub/b', 'intact'], ['/Synthetic/sub/new', 'added'],
])
assert.deepEqual((await preview({ kind: 'open' })).current, saved.current)
const empty = { ...saved.current.manifest, folder: '/Synthetic-gone', files: [] }
const missingRoot = await preview({ kind: 'import', json: JSON.stringify(empty) })
await assert.rejects(preview({ kind: 'verify', id: missingRoot.current.id }), e => e === 'unavailable')

const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-integrity')
const requests = [{ kind: 'create', name: 'Test', items: [[a.id, a.path]], folder: null }, verify]
for (const request of requests) await native.fileIntegrity(request)
assert.deepEqual(calls, requests.map(request => ['file_integrity', { request }]))
console.log('SHA-256 OK — en/zh/zh-TW, selection, folder, four outcomes, persistence, import/export, filters, log, IPC')
