// Settings entry, real repair dialog, shared operation log and desktop arguments.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { showIndexRepair } from '../app/ui/index-repair.js'
import { mockTransfers } from '../app/ui/file-transfer.js'

assert.equal(LANG, 'en')
globalThis.window = {}
globalThis.location = { hash: '#repair' }
globalThis.addEventListener = () => {}
const store = new Map()
globalThis.localStorage = {
  getItem: k => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui, element } = fixture
const capture = fixture.captureFileDownloads()
const chrome = element()
document.querySelector = selector => {
  const item = chrome.querySelector(selector)
  item.classList.toggle = () => {}
  return item
}
ui.state.view = 'settings'
const el = id => fixture.modal.querySelector('#' + id)
const click = id => el(id).onclick()
const toggle = (key, checked = true) => el('ir-list').onchange({ target: { checked, dataset: { key: String(key) } } })
const count = async () => (await api.indexHealth()).files
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.index_repair, log = T.file_transfer
  const fields = []
  await ui.viewSettings({
    dataset: { r: '1' },
    append(node) {
      if (!node.html.includes('class="scroll"')) return
      const form = node.querySelector('.form')
      form.append = item => fields.push(item)
      form.insertBefore = form.prepend = item => fields.unshift(item)
    },
  })
  await settle()
  const panel = fields.find(item => item.html.includes('id="ih-repair"'))
  assert.ok(panel.html.includes(t.title) && panel.html.includes(log.log))
  const opener = panel.querySelector('#ih-repair')
  const before = await count()
  const report = await api.scanIndexRepair()
  assert.equal(report.files, before)
  assert.equal(report.missing.length, 2)
  assert.ok(report.skipped && report.orphans.length && report.duplicates.length)
  opener.onclick()
  assert.ok(fixture.modal.html.includes(t.help) && fixture.modal.html.includes(t.scan))
  assert.ok(el('ir-apply').disabled)
  await click('ir-scan')
  await click('ir-export')
  const exported = capture.downloads.at(-1)
  assert.equal(exported.name, 'lumen-index-health.json')
  const summary = JSON.parse(await exported.blob.text())
  assert.deepEqual(summary, {
    files: before, skipped: report.skipped, missing: 2, outdated: 1, unreadable: 1,
    orphans: report.orphans.length, duplicates: report.duplicates.length,
  })
  assert.equal(el('ir-outcome').textContent, t.exportStarted)
  for (const group of ['missing', 'orphans', 'duplicates', 'outdated', 'unreadable']) {
    assert.ok(el('ir-' + group).textContent.includes(t[group]))
    click('ir-' + group)
    assert.equal(el('ir-list').innerHTML.includes('checkbox'), group === 'missing')
    if (group !== 'missing') {
      toggle(0)
      assert.ok(el('ir-apply').disabled)
    }
  }
  click('ir-missing')
  toggle(0)
  toggle(1)
  toggle(1, false)
  assert.equal(el('ir-count').textContent, t.selected('1'))
  await click('ir-apply')
  assert.equal(el('ir-status').textContent, t.warning)
  assert.equal(el('ir-apply').textContent, t.confirm)
  assert.ok(el('ir-list').innerHTML.includes(report.missing[0]))
  assert.ok(!el('ir-list').innerHTML.includes(report.missing[1]))
  await el('ir-apply').onclick({ detail: 2 })
  assert.equal(await count(), before)
  click('ir-cancel')
  await click('ir-apply')
  // Another native scan has invalidated this review.
  await api.scanIndexRepair()
  await click('ir-apply')
  assert.equal(el('ir-error').textContent, t.stale)
  assert.ok(el('ir-apply').disabled)
  assert.equal(await count(), before)
  await click('ir-scan')
  toggle(0)
  await click('ir-apply')
  await click('ir-apply')
  assert.equal(await count(), before - 1)
  assert.ok(ui.notices.at(-1).includes(t.rechecked))
  assert.equal((await api.scanIndexRepair()).missing.length, 1)
  assert.ok(el('xf-folder').hidden)
  assert.ok(el('xf-list').innerHTML.includes(log.repaired))
  assert.ok(!el('xf-undo').hidden)
  click('xf-close')
  panel.querySelector('#ih-log').onclick()
  await settle()
  assert.ok(el('xf-history').innerHTML.includes(log.repair))
  await click('xf-undo')
  assert.equal(el('xf-status').textContent, log.undoRepair)
  assert.equal(await count(), before - 1)
  await click('xf-undo')
  assert.ok(el('xf-list').innerHTML.includes(log.repairRestored))
  assert.ok(el('xf-undo').hidden)
  assert.equal(await count(), before)
  assert.equal((await api.transferLog())[0].rows[0].status, 'restored')
  click('xf-close')
}

setLanguage('en')
const files = [{ id: 1, path: '/synthetic/<entry>.txt', missing: true },
  { id: 2, path: '/synthetic/safe', missing: true, cloud: true }]
const bytes = new Map()
const ops = mockTransfers(files, bytes, () => assert.fail(), () => {})
const r = await ops.scanIndexRepair()
for (const keys of [[], [0, 0], [1], [-1], [0.5]]) {
  await assert.rejects(ops.cleanIndexEntries(r.revision, keys), e => e === 'invalidSelection')
}
bytes.set(files[0].path, 'returned')
await assert.rejects(ops.cleanIndexEntries(r.revision, [0]), e => e === 'staleRepair')
assert.equal(files.length, 2)
assert.equal(bytes.get(files[0].path), 'returned')
bytes.clear()
const batch = await ops.cleanIndexEntries((await ops.scanIndexRepair()).revision, [0])
files.push({ id: 1, path: '/synthetic/new' })
assert.equal((await ops.commitTransfer(batch.revision, true)).rows[0].status, 'repairConflict')
files.pop()
assert.equal((await ops.commitTransfer(batch.revision, true)).rows[0].status, 'restored')
await assert.rejects(ops.commitTransfer(batch.revision, true), e => e === 'staleTransfer')

const empty = { revision: 1, files: 0, skipped: 0, missing: [], duplicates: [], orphans: [] }
let result = empty
showIndexRepair({ scanIndexRepair: async () => result }, () => {}, () => assert.fail())
await click('ir-scan')
assert.equal(el('ir-status').textContent, T.index_repair.empty)
result = { ...empty, files: 101, missing: Array.from({ length: 101 }, (_, i) => '/synthetic/<entry>' + i) }
await click('ir-scan')
assert.ok(el('ir-list').innerHTML.includes('&lt;entry&gt;0'))
assert.ok(!el('ir-list').innerHTML.includes('<entry>'))
toggle(0)
click('ir-next')
toggle(100)
await click('ir-apply')
assert.ok(el('ir-list').innerHTML.includes('&lt;entry&gt;100'))
assert.equal(el('ir-count').textContent, T.index_repair.selected('2'))
click('ir-cancel')
result = { ...empty, missing: ['unexpected'] }
await click('ir-scan')
assert.equal(el('ir-error').textContent, T.index_repair.failed)
assert.ok(el('ir-apply').disabled)
click('ir-close')

const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-repair')
await native.scanIndexRepair()
await native.cleanIndexEntries(4, [0, 2])
await native.transferLog()
await native.commitTransfer(8, true)
assert.deepEqual(calls, [
  ['scan_index_repair'], ['clean_index_entries', { revision: 4, keys: [0, 2] }],
  ['transfer_log'], ['commit_transfer', { revision: 8, undo: true }],
])
console.log('Index repair OK — settings, three locales, report, paging, review, stale selections, log, undo, IPC')
