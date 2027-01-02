import assert from 'node:assert/strict'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { showIndexRepair } from '../app/ui/index-repair.js'
import { mockTransfers } from '../app/ui/file-transfer.js'

assert.equal(LANG, 'en')
globalThis.window = {}
globalThis.location = { hash: '#repair' }
globalThis.addEventListener = () => {}
const storage = new Map()
globalThis.localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) }
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const el = k => fixture.modal.querySelector('#ir-' + k)
const click = k => el(k).onclick()
const fail = () => assert.fail('Unexpected callback')
const setup = () => {
  const files = [
    { path: '/tree/one/missing.txt', missing: true },
    { path: '/tree/one/<old>.txt', outdated: true },
    { path: '/tree/one/denied.txt', unreadable: true },
    { path: '/tree/one/file.txt' }, { path: '/tree/one/file.txt' },
    { path: '/tree/one-other/old.txt', outdated: true },
    { path: '/tree/one/cloud.txt', cloud: true },
  ].map((r, id) => ({ id, size: 3, mtime: 11, ...r }))
  const bytes = new Map(files.filter(f => !f.missing && !f.cloud).map(f => [f.path, 'abc']))
  const original = new Map(bytes)
  const ops = mockTransfers(files, bytes, fail, () => {})
  let scans = 0
  const service = {
    ...ops,
    scanIndexRepair() { scans++; return ops.scanIndexRepair() },
    pickFolder: async () => '/tree/one',
  }
  return { files, service, bytes, original, scans: () => scans }
}

for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.index_repair
  const { service, files, scans, bytes, original } = setup()
  let downloaded, refreshed = 0
  showIndexRepair(service, () => {}, fail, (json, mime, name) => {
    assert.ok(mime.startsWith('application/json'))
    assert.equal(name, 'lumen-index-health.json')
    assert.ok(!json.includes('/tree'))
    downloaded = JSON.parse(json)
  }, () => refreshed++)
  for (const key of ['rebuild', 'cleanup', 'exportSummary']) assert.ok(fixture.modal.html.includes(t[key]))
  await click('scan')
  for (const [key, n] of Object.entries({ missing: 1, outdated: 2, unreadable: 1, duplicates: 1, orphans: 0 })) {
    assert.equal(el(key).textContent, t[key] + ' · ' + n)
    click(key)
    if (key !== 'missing') assert.ok(!el('list').innerHTML.includes('checkbox'))
  }
  click('outdated')
  assert.ok(el('list').innerHTML.includes('&lt;old&gt;'))
  await click('export')
  assert.deepEqual(downloaded, { files: 7, skipped: 1, missing: 1, outdated: 2, unreadable: 1, duplicates: 1, orphans: 0 })
  assert.equal(el('outcome').textContent, t.exportStarted)
  await click('cleanup')
  assert.ok(el('status').textContent.includes(t.planHint))
  assert.ok(el('list').innerHTML.includes(t.remove) && el('list').innerHTML.includes(t.refresh))
  assert.ok(!el('list').innerHTML.includes('denied'))
  assert.equal(files.length, 7)
  click('cancel')
  assert.equal(files.length, 7)
  await click('rebuild')
  assert.ok(el('list').innerHTML.includes(t.alias))
  assert.ok(!el('list').innerHTML.includes('one-other'))
  assert.equal(el('apply').textContent, t.confirmPlan)
  await el('apply').onclick({ detail: 2 })
  assert.equal(files.length, 7)
  await click('apply')
  assert.equal(scans(), 2)
  assert.equal(files.length, 5)
  assert.equal(el('duplicates').textContent, t.duplicates + ' · 0')
  assert.equal(el('outdated').textContent, t.outdated + ' · 1')
  assert.ok(el('outcome').textContent.includes(t.rechecked))
  await click('cleanup')
  await click('apply')
  assert.equal(scans(), 3)
  assert.equal(refreshed, 2)
  assert.ok(el('cleanup').disabled)
  assert.equal(el('outdated').textContent, t.outdated + ' · 0')
  assert.equal(el('unreadable').textContent, t.unreadable + ' · 1')
  assert.deepEqual(bytes, original)
  click('close')
}

setLanguage('en')
// Repeated virtual records for one missing file must all appear before confirmation.
{
  const paths = ['/tree/absent.txt', '/tree/./absent.txt', '/tree//absent.txt']
  const records = paths.map((path, id) => ({ id, path, missing: true }))
  const ops = mockTransfers(records, new Map(), fail, () => {})
  showIndexRepair(ops, () => {}, fail)
  await click('scan')
  assert.equal(el('duplicates').textContent, T.index_repair.duplicates + ' · 2')
  await click('cleanup')
  const preview = el('list').innerHTML
  assert.equal(records.length, 3)
  await click('apply')
  assert.equal(el('missing').textContent, T.index_repair.missing + ' · 0')
  for (const path of paths) assert.ok(preview.includes(path))
  assert.equal(records.length, 0)
  click('close')
}
const { service, files } = setup()
showIndexRepair(service, () => {}, fail)
await click('scan')
await click('cleanup')
files[1].mtime++
await click('apply')
assert.equal(el('error').textContent, T.index_repair.stale)
assert.equal(files.length, 7)
await click('scan')
await click('cleanup')
service.scanIndexRepair = async () => { throw 'synthetic' }
await click('apply')
assert.equal(el('error').textContent, T.index_repair.recheckFailed)
assert.equal(files.length, 6)
assert.equal(el('tools').hidden, true)
click('close')

// Real browser bridge fixture and stale summary rejection.
const fixtureReport = await api.scanIndexRepair()
assert.equal(fixtureReport.unreadable.length, 1)
assert.equal(fixtureReport.outdated.length, 1)
const preview = await api.previewIndexMaintenance(fixtureReport.revision, await api.pickFolder('source'))
assert.ok(preview.rows.some(r => r.path.endsWith('/stale.txt')))
assert.ok(preview.rows.every(r => !r.path.endsWith('/denied.txt')))
await api.applyIndexMaintenance(preview.ticket)
assert.equal((await api.scanIndexRepair()).outdated.length, 0)
await assert.rejects(api.exportIndexSummary(fixtureReport.revision), e => e === 'staleRepair')
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-maintenance')
await native.previewIndexMaintenance(2, null)
await native.previewIndexMaintenance(2, '/tree')
await native.applyIndexMaintenance(5)
await native.exportIndexSummary(3)
assert.deepEqual(calls, [
  ['preview_index_maintenance', { revision: 2, scope: null }],
  ['preview_index_maintenance', { revision: 2, scope: '/tree' }],
  ['apply_index_maintenance', { ticket: 5 }],
  ['export_index_summary', { revision: 3 }],
])
console.log('Index maintenance passed · counts, scope, preview, stale data, recheck, private export, IPC · en/zh/zh-TW')
