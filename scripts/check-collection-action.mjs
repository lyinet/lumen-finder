// The real detail panel and transfer dialog, with a virtual disk and in-memory settings.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { MATCH_LIMIT } from '../app/ui/collection-history.js'

assert.equal(LANG, 'en')
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui, element } = fixture
const rule = { id: 'invoices', name: 'Virtual clips', query: 'Lumen-sample', kinds: [], sort: 'name', semantic: false }
const target = '/Sandbox/Output'
api.pickFolder = async () => target
const rows = async () => (await api.collectionSearch({ query: rule.query, limit: MATCH_LIMIT })).hits
const disk = async () => (await rows()).map(f => f.path).sort()
const before = await disk()
assert.equal(before.length, 5)
await api.saveUserCollection(rule, [])
let sc
async function open() {
  if (sc) sc.isConnected = false
  Object.assign(ui.state, { view: 'collections', userCollections: [rule], collection: null, customCollection: rule.id })
  const view = element()
  view.append = node => { if (node.html.includes('id="ca-settings"')) sc = node }
  await ui.viewCollections(view)
  assert.ok(sc.html.includes(T.collection_action.configure))
}
const panel = name => sc.querySelector('#ca-' + name)
const dialog = name => fixture.modal.querySelector('#xf-' + name)
const click = name => dialog(name).onclick()
function leave() {
  sc.isConnected = false // suppress a navigation refresh, then visit the detail again
  click('close')
}
async function configure(op, policy) {
  panel('edit').onclick()
  panel('operation').value = op
  panel('policy').value = policy
  await panel('pick').onclick()
  await panel('save').onclick()
  assert.equal(panel('status').textContent, T.collection_action.saved)
}
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.collection_action, xf = T.file_transfer
  await open()
  await configure('copy', 'skip')
  const saved = await api.collectionAction(rule.id, rule)
  assert.equal(await api.collectionAction(rule.id, null), null, 'built-in IDs are independent')
  assert.deepEqual(saved, { id: rule.id, builtin: false, operation: 'copy', policy: 'skip', target })
  await open()
  assert.ok(panel('summary').textContent.includes(target))
  const history = await api.transferLog()
  await panel('preview').onclick()
  assert.ok(fixture.modal.html.includes(t.preview) && fixture.modal.html.includes(t.consent))
  assert.equal(dialog('status').textContent, xf.preview(5, 0))
  assert.ok(dialog('source').textContent.includes(rule.name))
  assert.ok(before.every(path => dialog('list').innerHTML.includes(path)))
  assert.deepEqual(await disk(), before)
  assert.deepEqual(await api.transferLog(), history)
  click('close')
  assert.deepEqual(await disk(), before)
  await panel('preview').onclick()
  const pending = click('apply')
  await click('apply')
  await pending
  assert.equal((await disk()).length, 10)
  assert.equal((await api.transferLog()).length, history.length + 1)
  assert.equal(dialog('status').textContent, xf.result(5, 0))
  leave()
  await open()
  const skipped = await api.previewCollectionAction(saved, rule)
  assert.equal(skipped.rows.filter(r => r.status === 'inTarget').length, 5)
  assert.equal(skipped.rows.filter(r => r.status === 'conflict').length, 5)
  await configure('move', 'keepBoth')
  const moving = await api.collectionAction(rule.id, rule)
  await assert.rejects(api.previewCollectionAction(saved, rule), e => e === 'actionChanged')
  await panel('preview').onclick()
  assert.equal(dialog('apply').textContent, xf.applyMove)
  assert.ok(dialog('list').innerHTML.includes(' (2).txt'))
  assert.equal(dialog('status').textContent, xf.preview(5, 5))
  await click('apply')
  assert.ok((await disk()).every(p => p.startsWith(target + '/')))
  await click('undo')
  await click('undo')
  assert.equal(dialog('status').textContent, xf.undone(5, 0))
  leave()
  await open()
  panel('log').onclick()
  await settle()
  assert.ok(dialog('history').innerHTML.includes(rule.name))
  dialog('history').value = '1'
  dialog('history').onchange()
  await click('undo')
  assert.equal(dialog('status').textContent, xf.undoCopy)
  await click('undo')
  assert.deepEqual(await disk(), before)
  leave()
  await open()
  await panel('preview').onclick()
  click('arm')
  assert.deepEqual(await disk(), before)
  assert.equal(panel('stop').hidden, false)
  // A file can arrive while the armed detail is open. The user can run
  // the action manually and undo it before the next automatic observation.
  const incoming = await api.previewTransfer([(await rows())[0]], '/Sandbox/Manual', 'copy', 'skip')
  await api.commitTransfer(incoming.revision, false)
  const restoredPaths = await disk()
  await panel('preview').onclick()
  assert.equal(dialog('status').textContent, xf.preview(6, 0))
  await click('apply')
  assert.equal(dialog('status').textContent, xf.result(6, 0))
  await click('undo')
  await click('undo')
  assert.deepEqual(await disk(), restoredPaths)
  const lastManual = (await api.transferLog())[0]
  assert.equal(lastManual.collection.automatic, false)
  assert.ok(lastManual.undoAttempted)
  leave()
  await open()
  assert.deepEqual(await disk(), restoredPaths, 'refresh must not move a manually restored new path again')
  assert.equal((await api.transferLog())[0].revision, lastManual.revision)
  assert.equal(fixture.modal, null)
  await api.commitTransfer(incoming.revision, true)

  const seed = await api.previewTransfer([(await rows())[0]], '/Sandbox/Input', 'copy', 'skip')
  await api.commitTransfer(seed.revision, false)
  // A canceled dry run must not consume this independently added path.
  await panel('preview').onclick()
  click('close')
  await open()
  const [automatic] = await api.transferLog()
  assert.equal(automatic.collection.automatic, true)
  assert.equal(automatic.rows.length, 1)
  assert.equal(automatic.rows[0].from, seed.rows[0].to)
  assert.ok(dialog('source').textContent.includes(t.automatic))
  await click('undo')
  await click('undo')
  leave()
  await open()
  assert.equal(fixture.modal, null, 'undo must not retrigger a move')
  panel('stop').onclick()
  assert.ok(panel('stop').hidden)
  await api.commitTransfer(seed.revision, true)
  assert.deepEqual(await disk(), before)
  const dry = await api.previewCollectionAction(moving, rule)
  panel('edit').onclick()
  await panel('remove').onclick()
  assert.equal(panel('status').textContent, t.removed)
  await assert.rejects(api.commitTransfer(dry.revision, false), e => e === 'actionChanged')
  assert.deepEqual(await disk(), before)
}
await configure('copy', 'skip')
const saved = await api.collectionAction(rule.id, rule)
const search = api.collectionSearch
api.collectionSearch = async () => ({ hits: [], total: MATCH_LIMIT + 1 })
await panel('preview').onclick()
assert.equal(panel('status').textContent, T.collection_action.limit)
api.collectionSearch = search
assert.deepEqual(await disk(), before)
const calls = []
window.__TAURI__ = { core: { invoke: async (name, args) => calls.push([name, args]) }, event: {} }
const native = (await import('../app/ui/bridge.js?collection-action-test')).api
await native.collectionAction(rule.id, rule)
await native.saveCollectionAction(rule.id, rule, null, saved)
await native.previewCollectionAction(saved, rule, [{ id: 5, path: '/Sandbox/Input/test' }], 'test-stamp')
assert.deepEqual(calls, [
  ['collection_action', { id: rule.id, expected: rule }],
  ['save_collection_action', { id: rule.id, expected: rule, previous: null, next: saved }],
  ['preview_collection_action', { action: saved, expected: rule, added: [[5, '/Sandbox/Input/test']], targetStamp: 'test-stamp' }],
])
console.log('Collection actions OK — real panel in three locales, dry run, skip, keep both, copy, move, log, undo, new paths, stale settings, limit and IPC')
