import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { mockFolderSync } from '../app/ui/folder-sync-preview.js'
import { mockTransfers } from '../app/ui/file-transfer.js'

assert.equal(LANG, 'en')
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
const store = new Map()
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
fixture.ui.state.view = 'fixture'
assert.ok(readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8').includes("$('#folder-sync').onclick = folderSyncDialog"))
const el = key => fixture.modal.querySelector('#fs-' + key)
const xf = key => fixture.modal.querySelector('#xf-' + key)
const click = key => el(key).onclick()
const calls = []
const sync = api.folderSync
api.folderSync = async request => {
  const reply = await sync(request)
  calls.push({ request, reply })
  return reply
}
const target = await api.pickFolder()
const copies = async () => (await api.search({ query: 'Lumen-sample', limit: 100 })).hits.filter(f => f.parent === target)
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.folder_sync
  fixture.ui.folderSyncDialog()
  assert.ok(fixture.modal.html.includes(t.title))
  assert.equal(el('preview').disabled, true)
  await click('source')
  await click('target')
  assert.equal(el('commit').hidden, true)
  await click('preview')
  assert.equal((await copies()).length, 0)
  const plan = calls.at(-1).reply
  assert.equal(plan.rows.filter(r => r.kind === 'sourceOnly').length, 5)
  assert.ok(el('status').textContent.includes(t.sourceOnly))
  assert.ok(el('list').innerHTML.includes('Lumen-sample-'))
  await click('source')
  assert.equal(el('commit').hidden, true)
  await click('preview')
  await click('commit')
  await click('commit')
  assert.deepEqual(Object.keys(calls.at(-1).request).sort(), ['action', 'revision'])
  assert.equal((await copies()).length, 5)
  const [batch] = await api.transferLog()
  assert.equal(batch.operation, 'sync')
  assert.equal(batch.rows.filter(r => r.undoable).length, 5)
  assert.ok(el('status').textContent.includes(batch.recovery))
  click('undo')
  await xf('undo').onclick()
  assert.equal(xf('status').textContent, t.undoHint)
  await xf('undo').onclick()
  assert.equal((await copies()).length, 0)
  assert.equal((await api.transferLog())[0].rows.filter(r => r.status === 'restored').length, 5)
  xf('close').onclick()
}

const files = [], bytes = new Map()
for (const [path, data, mtime] of [
  ['/s/a', 'left', 3], ['/d/a', 'prev', 2], ['/s/b', 'unchanged', 1], ['/d/b', 'right', 2],
  ['/s/c', 'same', 1], ['/d/c', 'same', 1], ['/s/d', 'abc', 1], ['/d/d', 'd', 1],
  ['/d/only', 'keep', 1], ['/s/z/文', 'text', 1],
]) {
  files.push({ id: files.length + 1, path, size: data.length, mtime })
  bytes.set(path, data)
}
const transfers = mockTransfers(files, bytes, null, () => {})
const run = mockFolderSync(files, bytes, transfers.recordArchive, () => {})
const preview = () => run({ action: 'preview', source: '/s', target: '/d' })
const commit = revision => run({ action: 'commit', revision })
const stale = await preview()
const { revision, rows } = await preview()
assert.deepEqual(rows.map(r => r.kind), ['newer', 'targetNewer', 'same', 'conflict', 'targetOnly', 'sourceOnly'])
await assert.rejects(commit(stale.revision), e => e === 'stale')
const original = new Map(bytes)
const log = await commit(revision)
assert.deepEqual(bytes, new Map([...original, ['/d/a', 'left'], ['/d/z/文', 'text']]))
await assert.rejects(commit(revision), e => e === 'stale')
await transfers.commitTransfer(log.revision, true)
assert.deepEqual(bytes, original)
const again = await preview()
bytes.set('/d/a', 'edit')
assert.equal((await commit(again.revision)).rows[0].status, 'changed')
assert.equal(bytes.get('/d/a'), 'edit')
await assert.rejects(run({ action: 'preview', source: '/s', target: '/s/sub' }), e => e === 'overlap')
console.log('Folder sync OK — classifications, exact bytes, stale plans, three locales, shared log and undo')
