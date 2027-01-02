import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { mockColdArchive } from '../app/ui/cold-archive-preview.js'
import { mockTransfers } from '../app/ui/file-transfer.js'

assert.equal(LANG, 'en')
const storage = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) }
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
fixture.ui.state.view = 'fixture'
assert.ok(readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8').includes("$('#cold-archive').onclick = coldArchiveDialog"))
const el = key => fixture.modal.querySelector('#cold-' + key)
const xf = key => fixture.modal.querySelector('#xf-' + key)
const click = key => el(key).onclick()
const calls = [], run = api.coldArchive
api.coldArchive = async req => {
  const report = await run(req)
  calls.push({ req, report })
  return report
}
const latest = () => calls.at(-1).report
const photo = async () => (await api.search({ query: 'IMG_4471', limit: 100 })).hits.find(f => f.size === 5200000)
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.cold_archive
  fixture.ui.coldArchiveDialog()
  assert.ok(fixture.modal.html.includes(t.title))
  assert.equal(el('days').value, '180')
  assert.equal(el('preview').disabled, true)
  await click('source')
  await click('target')
  el('max').value = '2'
  el('min').value = '5200000'
  await click('preview')
  assert.equal(el('error').textContent, t.filtersInvalid)
  el('max').value = '5200000'
  el('kind').value = 'image'
  el('kind').onchange()
  await click('preview')
  assert.equal(el('error').textContent, '')
  assert.equal(latest().rows.length, 2)
  assert.ok(el('summary').textContent.includes(t.files + ' 2'))
  assert.ok(el('summary').textContent.includes(new Intl.NumberFormat(lang).format(10400000)))
  assert.ok(el('path').textContent.includes(latest().target))
  const original = (await photo()).path
  assert.ok(latest().rows.some(r => r.from === original))
  el('days').oninput()
  assert.equal(el('commit').hidden, true)
  await click('preview')
  const plan = latest()
  const writing = click('commit')
  await click('commit')
  await writing
  assert.deepEqual(Object.keys(calls.at(-1).req).sort(), ['action', 'revision'])
  const done = latest()
  assert.equal(done.state, 'archived')
  assert.deepEqual(done.rows.map(r => r.to), plan.rows.map(r => r.to))
  assert.ok(done.rows.every(r => r.status === 'archived'))
  assert.equal((await photo()).path, done.rows.find(r => r.from === original).to)
  const [logged] = await api.transferLog()
  assert.equal(logged.operation, 'coldArchive')
  assert.equal(logged.target, plan.manifest)
  assert.ok(logged.rows.every(r => !r.undoable && r.status === 'done'))
  click('log')
  await settle()
  assert.equal(xf('manifest').hidden, false)
  assert.ok(xf('status').textContent.includes(t.coldArchive))
  await xf('manifest').onclick()
  assert.equal(latest().state, 'review')
  assert.equal(el('restore').hidden, false)
  await click('restore')
  assert.equal(latest().state, 'restored')
  assert.equal((await photo()).path, original)
  assert.equal(el('restore').hidden, true)
  assert.equal((await api.transferLog())[0].operation, 'coldRestore')
  click('new')
  await click('open')
  assert.ok(latest().rows.every(r => r.status === 'restored'))
  click('close')
}

const files = [], bytes = new Map()
const now = Math.floor(Date.now() / 1000)
function add(path, text, days, extra) {
  const f = { id: files.length + 1, path, size: text.length, kind: 'document', mtime: now - days * 86400, ...extra }
  files.push(f)
  bytes.set(path, text)
  return f
}
const first = add('/src/sub/a.txt', 'abcd', 181)
add('/src/b.txt', 'bcde', 180)
add('/src/c.txt', 'cdef', 180)
add('/src/hot.txt', 'text', 1)
add('/src/cloud.txt', 'text', 500, { cloud: true })
add('/src/off.txt', 'text', 500, { offline: true })
add('/src/hidden.txt', 'text', 500, { hidden: true })
add('/src/pic.png', 'text', 500, { kind: 'image' })
const lists = () => ({ conflicts: () => false, follow: () => false })
const log = mockTransfers(files, bytes, lists, () => {})
const disk = mockColdArchive(files, bytes, () => files.filter(f => !f.hidden), lists, log.recordArchive, () => {})
const request = { action: 'preview', source: '/src', target: '/vault',
  filters: { days: 180, minBytes: 4, maxBytes: 4, kind: 'document' } }
const plan = await disk.coldArchive(request)
assert.equal(plan.rows.length, 3)
assert.equal(await disk.pickColdManifest(), null)
first.hidden = true
const done = await disk.coldArchive({ action: 'commit', revision: plan.revision })
assert.equal(done.rows.find(r => r.from === '/src/sub/a.txt').status, 'changed')
const manifest = bytes.get(done.manifest)
assert.deepEqual(JSON.parse(manifest).rows, done.rows)
add('/src/b.txt', 'keep', 1)
const stored = done.rows.find(r => r.from === '/src/c.txt').to
bytes.set(stored, 'edit')
const restored = await disk.coldArchive({ action: 'restore', revision: done.revision })
assert.equal(restored.rows.find(r => r.from === '/src/b.txt').status, 'conflict')
assert.equal(restored.rows.find(r => r.from === '/src/c.txt').status, 'changed')
assert.equal(bytes.get('/src/b.txt'), 'keep')
assert.equal(bytes.get(stored), 'edit')
assert.equal(bytes.get(done.manifest), manifest)
await assert.rejects(disk.coldArchive({ action: 'restore', revision: done.revision }), e => e === 'stale')
bytes.set(done.manifest, '{}')
await assert.rejects(disk.coldArchive({ action: 'open', manifest: done.manifest }), e => e === 'invalidManifest')
console.log('Cold archive OK — indexed selection, size, exact plan, persistent manifest, conflicts, restore, log and three locales')
