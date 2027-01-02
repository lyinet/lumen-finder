// Synthetic browser disk only. Drive the search toolbar's real dialog and
// exercise calendar boundaries, restart isolation and native ticket routing.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as settle, setTimeout as wait } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { mockTransfers } from '../app/ui/file-transfer.js'
import { mockRename } from '../app/ui/batch-rename.js'
import { filterBatches } from '../app/ui/operation-log.js'

assert.equal(LANG, 'en')
assert.equal(T.file_transfer.log, 'Operation log')
const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
assert.match(app, /id="transfer-log" aria-haspopup="dialog">\$\{T\.file_transfer\.log\}/)
assert.ok(app.includes("$('#transfer-log').onclick = () => transferDialog(true)"))
const key = 'lumen.preview.operation_log'
const at = (d, h, m, s) => new Date(2026, 2, d, h, m, s).getTime() / 1000
const historical = [at(9, 0, 0, 0), at(8, 23, 59, 59), at(8, 0, 0, 0), at(7, 23, 59, 59)]
  .map((time, i) => ({
    at: time, operation: i === 2 ? 'move' : 'copy', target: '/out', revision: 1, renameRevision: 1,
    rows: [{ from: '/src/<file-' + i + '>', to: '/out/<file-' + i + '>', status: 'done', undoable: true }],
  }))
assert.deepEqual(filterBatches(historical, '', '2026-03-08', '2026-03-08'), historical.slice(1, 3))
assert.deepEqual(filterBatches(historical, 'copy', '', '2026-03-08'), [historical[1], historical[3]])
const store = new Map([[key, JSON.stringify(historical)]])
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => store.get(k) ?? null,
  setItem: (k, value) => store.set(k, String(value)),
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const renameDialog = await import('../app/ui/rename-dialog.js')
const { ui } = fixture
ui.state.view = 'fixture'
const el = k => fixture.modal.querySelector('#xf-' + k)
const change = (k, value) => { el(k).value = value; el(k).onchange() }
const click = k => el(k).onclick()
const open = async () => {
  ui.state.selectedPaths = new Set()
  ui.transferDialog(true)
  await settle()
  assert.ok(fixture.modal.html.includes(T.file_transfer.log))
  assert.equal(el('error').textContent, '')
}
const load = async () => (await api.search({ query: 'Lumen-sample', sort: 'name' })).hits
const files = await load()
const [a, b] = files
for (const row of await api.transferLog()) {
  assert.ok(row.historical && !row.revision && !row.renameRevision && !row.rows[0].undoable)
}

for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.file_transfer
  ui.state.hits = files
  ui.state.selectedPaths = new Set([a.path, b.path])
  ui.renameDialog()
  const rename = k => fixture.modal.querySelector('#rename-' + k)
  rename('prefix').value = 'renamed-'
  rename('fields').oninput()
  await wait(225)
  const before = await api.transferLog()
  assert.equal(before.filter(r => r.operation === 'rename').length, ['en', 'zh', 'zh-TW'].indexOf(lang))
  await rename('apply').onclick()
  rename('close').onclick()
  assert.ok(renameDialog.lastRename)
  const [batch] = await api.transferLog()
  assert.equal(batch.operation, 'rename')
  assert.equal(batch.fileCount, 2)
  assert.equal(batch.rows[0].from, a.path)
  assert.ok(batch.rows[0].to.endsWith('/renamed-' + a.name))
  await assert.rejects(api.commitTransfer(batch.revision, true), e => e === 'staleTransfer')
  await open()
  for (const label of [t.since, t.until, t.clearLogFilters, t.paths]) assert.ok(fixture.modal.html.includes(label))
  assert.ok(el('type').innerHTML.includes(T.rename.title))
  assert.ok(el('history').innerHTML.includes(t.available))
  assert.ok(el('list').innerHTML.includes(batch.rows[0].from))
  assert.ok(el('list').innerHTML.includes(batch.rows[0].to))
  assert.equal(el('count').textContent, t.fileCount(2))
  await click('undo')
  assert.equal(el('status').textContent, t.undoRename)
  change('type', 'copy')
  change('since', '2026-03-08')
  change('until', '2026-03-08')
  assert.equal(el('history').innerHTML.match(/<option /g).length, 1)
  assert.ok(el('list').innerHTML.includes('/src/&lt;file-1&gt;'))
  assert.ok(el('list').innerHTML.includes('/out/&lt;file-1&gt;'))
  assert.ok(el('count').textContent.includes(t.historical))
  assert.ok(el('undo').hidden && el('cancel').hidden)
  await click('undo')
  change('since', '2026-03-09')
  assert.equal(el('error').textContent, t.badDates)
  assert.ok(el('history').hidden && el('undo').hidden)
  change('until', '2026-03-10')
  change('type', 'move')
  assert.equal(el('status').textContent, t.noBatches)
  assert.equal(el('list').innerHTML, '')
  click('clear')
  assert.equal(el('undo').textContent, t.undo)
  await click('undo')
  assert.equal((await load()).filter(f => f.name.startsWith('renamed-')).length, 2)
  await click('undo')
  assert.equal(el('status').textContent, t.undone(2, 0))
  assert.ok(el('undo').hidden)
  assert.equal(renameDialog.lastRename, null)
  assert.deepEqual(await load(), files)
  assert.equal((await api.transferLog()).length, before.length + 1)
  assert.ok((await api.transferLog())[0].rows.every(row => row.status === 'restored'))
  click('close')
}

// A failed rename must leave the previous successful slot available. A
// second successful rename must invalidate it. Direct undo updates the log.
const disk = [{ id: 1, path: '/in/a' }, { id: 2, path: '/in/b' }]
const bytes = new Map()
const ops = mockTransfers(disk, bytes, () => ({}), () => {}, undefined, 'synthetic-journal')
const renames = mockRename(disk, bytes, () => ({}), ops.recordRename)
async function run(file, name) {
  const plan = await renames.previewRename([{ ...file, name }])
  return renames.commitRename(plan.revision, false)
}
await run(disk[0], 'first')
await run(disk[1], 'first')
assert.ok((await ops.transferLog())[1].rows[0].undoable)
const latest = await run(disk[1], 'second')
assert.deepEqual((await ops.transferLog()).map(r => r.rows[0].undoable), [true, false, false])
disk.push({ id: 3, path: '/in/b' })
await renames.commitRename(latest.revision, true)
const [retry] = await ops.transferLog()
assert.equal(retry.rows[0].status, 'conflict')
assert.ok(retry.rows[0].undoable)
const partial = await mockTransfers([], new Map(), null, null, undefined, 'synthetic-journal').transferLog()
assert.equal(partial[0].unrestored, 1)
assert.ok(partial[0].historical && !partial[0].rows[0].undoable)
disk.pop()
await renames.commitRename(latest.revision, true)
assert.equal((await ops.transferLog())[0].rows[0].status, 'restored')
// Retiring a partial undo must not turn a failed restore into a success.
// Two identical "conflict" statuses have different origins in this batch.
const originals = ['a', 'b', 'c', 'occupied', 'other'].map((name, id) => ({ id: id + 1, path: '/test/' + name, name }))
const events = mockTransfers(originals, new Map(), () => ({}), () => {}, undefined, 'retired-rename')
const engine = mockRename(originals, new Map(), () => ({}), events.recordRename)
const initial = await engine.previewRename(['a-new', 'b-new', 'occupied'].map((name, i) => ({ ...originals[i], name })))
assert.deepEqual((await engine.commitRename(initial.revision, false)).statuses, ['done', 'done', 'conflict'])
originals.push({ id: 6, path: '/test/b', name: 'b' })
assert.deepEqual((await engine.commitRename(initial.revision, true)).statuses, ['restored', 'conflict', 'conflict'])
const newer = await engine.previewRename([{ ...originals[4], name: 'other-new' }])
await engine.commitRename(newer.revision, false)
const savedLog = api.transferLog
for (const source of [events, mockTransfers([], new Map(), null, null, undefined, 'retired-rename')]) {
  api.transferLog = source.transferLog
  for (const lang of ['en', 'zh', 'zh-TW']) {
    setLanguage(lang)
    await open()
    change('history', '1')
    assert.ok(el('undo').hidden)
    assert.equal(el('status').textContent, T.file_transfer.undone(1, 1))
    click('close')
  }
}
api.transferLog = savedLog
for (let i = 0; i < 21; i++) ops.recordIntegrity('integrityVerify', String(i), [['/in/a', 'intact']])
const restarted = mockTransfers([], new Map(), null, null, undefined, 'synthetic-journal')
const rows = await restarted.transferLog()
assert.equal(rows.length, 20)
assert.deepEqual(rows.map(r => r.target), Array.from({ length: 20 }, (_, i) => String(20 - i)))
assert.ok(rows.every(r => r.historical && !r.revision && !r.rows[0].undoable))
assert.equal(JSON.parse(store.get('synthetic-journal')).length, 20)
assert.doesNotMatch(store.get(key), /"revision"|"renameRevision"|"undoable"/)
console.log('Operation log OK · default English, three locales, inclusive local dates, filters, paths, counts, rename undo, restart and rollover')
