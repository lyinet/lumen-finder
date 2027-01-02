// Localized search dialog and transfer log with the in-memory browser catalog.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'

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
const load = async () => (await api.search({ query: 'Lumen-sample', sort: 'name' })).hits
const files = await load()
assert.equal(files.length, 5)
const [a, b, c] = files
const target = await api.pickFolder()
const el = key => fixture.modal.querySelector('#xf-' + key)
const click = key => el(key).onclick()
const select = (key, value) => {
  el(key).value = value
  return el(key).onchange()
}
function open(...selected) {
  ui.state.hits = files
  ui.state.selectedPaths = new Set(selected.map(file => file.path))
  ui.transferDialog()
}
async function log() {
  ui.state.selectedPaths.clear()
  ui.transferDialog(true)
  await settle()
  assert.ok(fixture.modal.html.includes(T.file_transfer.log))
}

for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.file_transfer
  open()
  assert.equal(ui.notices.at(-1), T.selection_empty)
  if (locale === 'en') {
    await log()
    assert.equal(el('status').textContent, t.emptyLog)
    assert.ok(el('undo').hidden)
    click('close')
  }
  open(a, b)
  for (const label of [t.title, t.copy, t.move, t.skip, t.keepBoth, t.choose, t.help]) {
    assert.ok(fixture.modal.html.includes(label), label)
  }
  assert.equal(el('status').textContent, t.chooseHint)
  assert.ok(el('apply').disabled)
  await click('pick')
  assert.equal(el('target').textContent, target)
  assert.equal(el('status').textContent, t.preview(2, 0))
  assert.equal(el('apply').textContent, t.applyCopy)
  assert.ok(el('list').innerHTML.includes(t.ready))
  assert.deepEqual(await load(), files)
  await click('apply')
  assert.equal(el('status').textContent, t.result(2, 0))
  assert.ok(el('list').innerHTML.includes(t.copied))
  assert.equal((await load()).length, 7)
  click('close')

  open(a, b, c)
  await click('pick')
  assert.equal(el('status').textContent, t.preview(1, 2))
  assert.ok(el('list').innerHTML.includes(t.conflict))
  await select('policy', 'keepBoth')
  assert.equal(el('status').textContent, t.preview(3, 0))
  assert.ok(el('list').innerHTML.includes('Lumen-sample-a (2).txt'))
  click('close')
  await log()
  assert.ok(el('history').innerHTML.includes(t.copy))
  assert.equal(el('undo').textContent, t.undo)
  await click('undo')
  assert.equal(el('status').textContent, t.undoCopy)
  assert.equal(el('undo').textContent, t.confirm)
  click('cancel')
  assert.equal((await load()).length, 7)
  await click('undo')
  await click('undo')
  assert.equal(el('status').textContent, t.undone(2, 0))
  assert.deepEqual(await load(), files)
  click('close')

  open(a, b)
  await select('operation', 'move')
  await click('pick')
  assert.equal(el('apply').textContent, t.applyMove)
  assert.deepEqual(await load(), files)
  // A separate virtual edit between review and apply leaves one row stale.
  const rename = await api.previewRename([{ ...a, name: 'changed-' + a.name }])
  await api.commitRename(rename.revision, false)
  await click('apply')
  assert.equal(el('status').textContent, t.result(1, 1))
  assert.ok(el('list').innerHTML.includes(t.changed))
  assert.ok(el('list').innerHTML.includes(t.moved))
  assert.ok((await load()).some(file => file.path === target + '/' + b.name))
  click('close')
  await log()
  assert.ok(el('history').innerHTML.includes(t.move))
  await click('undo')
  assert.equal(el('status').textContent, t.undoMove)
  await click('undo')
  assert.equal(el('status').textContent, t.undone(1, 0))
  assert.ok(el('list').innerHTML.includes(t.restored))
  assert.ok(el('list').innerHTML.includes(t.changed))
  assert.ok(el('undo').hidden)
  assert.deepEqual((await api.transferLog()).slice(0, 3).map(b => b.operation), ['move', 'rename', 'copy'])
  await select('history', '1')
  assert.ok(el('list').innerHTML.includes('changed-' + a.name))
  assert.ok(!el('undo').hidden)
  await select('type', 'copy')
  assert.equal(el('status').textContent, t.undone(2, 0))
  click('close')
  await api.commitRename(rename.revision, true)
  assert.deepEqual(await load(), files)
}

const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-transfer')
await native.previewTransfer([a], target, 'copy', 'keepBoth')
await native.commitTransfer(7, false)
await native.transferLog()
await native.commitTransfer(7, true)
assert.deepEqual(calls, [
  ['preview_transfer', { items: [[a.id, a.path]], target, operation: 'copy', policy: 'keepBoth' }],
  ['commit_transfer', { revision: 7, undo: false }], ['transfer_log'],
  ['commit_transfer', { revision: 7, undo: true }],
])
console.log('Transfer dialog OK — three locales, dry runs, conflicts, partial failure, log, copy and move undo, IPC')
