// Synthetic browser catalog, in-memory storage, real dialog handlers and IPC names.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { mockTagRules } from '../app/ui/tag-rules-preview.js'

assert.equal(LANG, 'en')
const logKey = 'lumen.preview.operation_log'
const annotationKey = 'lumen.preview.fileTags'
const store = new Map()
let failWrite = ''
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem(key, value) {
    if (key === failWrite) throw new Error('synthetic quota')
    store.set(key, String(value))
  },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { showMetadataEditor } = await import('../app/ui/metadata-dialog.js')
const { showTransferDialog } = await import('../app/ui/transfer-dialog.js')
const a = '/Fixture/one.pdf', b = '/Fixture/two.pdf', paths = [a, b]
const edit = (paths, fields = {}) => ({ paths, add: [], remove: [], ...fields })
const save = async request => api.commitMetadata((await api.previewMetadata(request)).ticket)
const legacy = (path, fields) => api.fileTags({ kind: 'edit', ...edit([path], fields) })
const read = path => api.fileTags({ kind: 'read', paths: [path] })
const colors = async () => (await api.fileTags({ kind: 'colors', paths })).colors ?? []
const field = id => fixture.modal.querySelector('#md-' + id)
const click = id => field(id).onclick()
const log = id => fixture.modal.querySelector('#xf-' + id)
const stale = error => error === 'stale'
const invalid = error => error === 'invalid'
let result
const open = () => showMetadataEditor(paths, batch => { result = batch })

await save(edit([a], { color: 'green', note: 'note-a', add: ['preserve'] }))
await save(edit([b], { color: 'red', note: 'note-b', add: ['delete'] }))
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.metadata
  await legacy(b, { note: 'note-b' })
  const start = store.get(annotationKey)
  open()
  assert.ok(fixture.modal.html.includes(t.title))
  await click('preview')
  assert.equal(field('status').textContent, t.summary(0, 2))
  assert.ok(field('apply').disabled)
  assert.ok(field('review').innerHTML.includes('note-a') && field('review').innerHTML.includes('note-b'))
  click('back')
  field('add').value = field('remove').value = 'overlap'
  await click('preview')
  assert.equal(field('error').textContent, T.file_tags.invalid)
  assert.ok(!field('preview').disabled && !field('fields').hidden)
  field('add').value = field('remove').value = ''
  field('mode').value = 'replace'
  field('mode').onchange()
  await click('preview')
  assert.equal(field('error').textContent, t.needNote)
  field('note').value = 'synthetic replacement'
  field('remove').value = 'delete'
  field('color').value = 'clear'
  await click('preview')
  assert.ok(field('review').innerHTML.includes(t.colors.green))
  assert.ok(field('review').innerHTML.includes(t.colors.red))
  assert.equal(store.get(annotationKey), start)
  click('cancel')
  assert.equal(result, undefined)
  assert.equal(store.get(annotationKey), start)

  open()
  field('color').value = 'green'
  field('mode').value = 'clear'
  await click('preview')
  await legacy(b, { note: 'intervening' })
  await click('apply')
  assert.equal(field('error').textContent, t.stale)
  assert.equal((await read(a)).note, 'note-a')
  assert.ok(!field('fields').hidden)
  await click('preview')
  await click('apply')
  assert.equal(result.fileCount, 2)
  assert.equal((await read(a)).note, null)
  assert.deepEqual(await colors(), [[a, 'green'], [b, 'green']])
  await legacy(b, { add: ['conflict'] })
  showTransferDialog([], true, () => {}, () => {})
  await settle()
  await log('undo').onclick()
  await log('undo').onclick()
  assert.equal(log('error').textContent, t.undoConflict)
  assert.equal((await read(a)).note, null)
  assert.equal((await api.transferLog())[0].undoAttempted, false)
  await legacy(b, { remove: ['conflict'] })
  await log('refresh').onclick()
  await log('undo').onclick()
  await log('undo').onclick()
  assert.deepEqual(await colors(), [[a, 'green'], [b, 'red']])
  assert.equal((await read(b)).note, 'intervening')
  log('close').onclick()
  await assert.rejects(api.undoMetadata(result.revision), stale)
  result = undefined
}

const plan = edit(paths, { color: 'green' })
const old = await api.previewMetadata(plan)
const next = await api.previewMetadata(plan)
await api.discardMetadata(old.ticket)
await assert.rejects(api.commitMetadata(old.ticket), stale)
next.rows[1].after.note = 'forged'
const one = await api.commitMetadata(next.ticket)
assert.equal(one.fileCount, 1)
assert.equal((await read(b)).note, 'intervening')
await assert.rejects(api.commitTransfer(one.revision, true), e => e === 'staleTransfer')
await legacy(a, { note: 'separate edit' })
await api.undoMetadata(one.revision)
assert.equal((await read(a)).note, 'separate edit')
const cancelled = await api.previewMetadata(plan)
await api.discardMetadata(cancelled.ticket)
await assert.rejects(api.commitMetadata(cancelled.ticket), stale)
await assert.rejects(api.previewMetadata(edit(paths, { color: 'unknown' })), invalid)
await assert.rejects(api.previewMetadata(edit(paths, { add: ['X'], remove: [' X '] })), invalid)
await assert.rejects(api.previewMetadata(edit(paths, { append: true, note: 'x'.repeat(4000) })), invalid)
const untouched = store.get(annotationKey), entries = store.get(logKey)
failWrite = annotationKey
await assert.rejects(save(edit(paths, { color: '', note: '' })))
assert.equal(store.get(annotationKey), untouched)
assert.equal(store.get(logKey), entries)
failWrite = logKey
const memoryOnly = await save(edit(paths, { color: '', note: '' }))
assert.equal(memoryOnly.storageFailed, true)
assert.deepEqual(await colors(), [])
failWrite = ''
await api.undoMetadata(memoryOnly.revision)
assert.deepEqual(await colors(), [[a, 'green'], [b, 'red']])

// Clearing the last tag and rule undo must retain color-only annotations.
await legacy(a, { remove: ['preserve'], note: '' })
const rule = request => mockTagRules(request, () => [{ name: 'one.pdf', path: a }])
const { rules: [created] } = await rule({ kind: 'create', rule: {
  title: 'Test', tags: ['rule'], name: 'one', path: '', extensions: [],
} })
const applyRule = async () => (await rule({ kind: 'apply', id: created.id, paths: [a] })).history[0].id
await rule({ kind: 'undo', id: await applyRule() })
assert.deepEqual(await colors(), [[a, 'green'], [b, 'red']])
const assigned = await applyRule()
await save(edit([a], { remove: ['rule'] }))
await save(edit([a], { add: ['rule'] }))
await rule({ kind: 'undo', id: assigned })
assert.deepEqual((await read(a)).tags, ['rule'])
assert.doesNotMatch(store.get(logKey), /intervening|separate edit|note-a|note-b|preserve|green|before|after|changes|ticket|revision|undoable/)
const { api: restarted } = await import('../app/ui/bridge.js?reopened-metadata')
const previous = await restarted.transferLog()
assert.ok(previous.length && previous.every(batch => batch.historical && batch.revision == null))
await assert.rejects(restarted.undoMetadata(one.revision), stale)

const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-metadata')
await native.previewMetadata(plan)
await native.discardMetadata(1)
await native.commitMetadata(2)
await native.undoMetadata(3)
assert.deepEqual(calls, [
  ['preview_metadata', { edit: plan }], ['discard_metadata', { ticket: 1 }],
  ['commit_metadata', { ticket: 2 }], ['undo_metadata', { revision: 3 }],
])
console.log('Batch metadata OK — three locales, preview, stale tickets, atomic undo, journal privacy, storage failures, legacy edits, rules and IPC')
