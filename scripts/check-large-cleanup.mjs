// Exercise the actual Large Files page, its modal and the shared session log.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { bytes, esc } from '../app/ui/common.js'
import { mockTransfers } from '../app/ui/file-transfer.js'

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
const page = fixture.element()
let children = []
page.append = child => children.push(child)
document.querySelector = selector => selector === '#view' ? page : null
const el = id => fixture.modal.querySelector('#' + id)
const click = id => el(id).onclick()
const toggle = (key, checked = true) => el('lc-list').onchange({ target: { dataset: { key: String(key) }, checked } })
const minimum = n => {
  el('lc-min').value = String(n)
  el('lc-min').oninput()
}
const mib = 1024 ** 2
const nativeScan = api.scanLargeFiles
let snapshot
api.scanLargeFiles = async n => (snapshot = await nativeScan(n))
const disk = async () => (await api.largest(10000)).map(f => f.path).sort()
const before = await disk()
ui.state.view = 'forgotten'
await ui.viewList('forgotten')
assert.ok(!children[0].html.includes('large-cleanup'))
ui.state.view = 'large'
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.large_cleanup, log = T.file_transfer
  children = []
  await ui.viewList('large')
  const [head] = children
  assert.ok(head.html.includes(t.title) && head.html.includes(log.log))
  const open = () => head.querySelector('#large-cleanup').onclick()
  open()
  assert.ok(fixture.modal.html.includes(t.threshold) && fixture.modal.html.includes(t.help))
  assert.equal(el('lc-min').value, '100')
  assert.ok(el('lc-apply').disabled)
  for (const n of ['', 0, -1, 1.5, 2 ** 32]) {
    minimum(n)
    await click('lc-scan')
    assert.equal(el('lc-error').textContent, t.invalid)
  }
  minimum(10000)
  await click('lc-scan')
  assert.equal(el('lc-status').textContent, t.empty)
  minimum(100)
  await click('lc-scan')
  const rows = snapshot.groups.flatMap(g => g.files)
  assert.ok(rows.length > 60 && snapshot.groups.length > 1)
  assert.equal(el('lc-status').textContent, t.found(rows.length))
  for (const group of snapshot.groups) {
    assert.ok(el('lc-list').innerHTML.includes(T.kind[group.kind]))
    assert.equal(group.bytes, group.files.reduce((n, f) => n + f.size, 0))
    assert.ok(group.files.every(f => f.size >= 100 * mib && !f.path.startsWith('/Volumes/')))
  }
  const [a, b] = snapshot.groups.map(g => g.files[0])
  const ambiguous = rows.filter(f => before.indexOf(f.path) !== before.lastIndexOf(f.path))
  assert.equal(ambiguous.length, 0, 'a path with multiple synthetic owners cannot be restored unambiguously')
  toggle(a.key)
  toggle(b.key)
  toggle(b.key, false)
  assert.equal(el('lc-estimate').textContent, t.estimate(1, bytes(a.size)))
  toggle(b.key)
  await click('lc-apply')
  assert.equal(el('lc-estimate').textContent, t.estimate(2, bytes(a.size + b.size)))
  // A second click in the same double-click must not count as confirmation.
  await el('lc-apply').onclick({ detail: 2 })
  assert.equal((await disk()).length, before.length, 'review double-click must not move anything')
  assert.equal(el('lc-apply').textContent, t.confirm)
  assert.equal(el('lc-status').textContent, t.warning)
  assert.equal(el('lc-list').innerHTML.match(/data-key=/g).length, 2)
  assert.ok([a, b].every(f => el('lc-list').innerHTML.includes(esc(f.path))))
  assert.ok(el('lc-min').disabled)
  click('lc-cancel')
  assert.equal(el('lc-apply').textContent, t.review)
  assert.deepEqual(await disk(), before)
  await click('lc-apply')
  const committing = click('lc-apply')
  await click('lc-apply') // no double submission
  await committing
  assert.equal(el('xf-target').textContent, log.trash)
  assert.equal(el('xf-status').textContent, log.result(2, 0))
  assert.ok(el('xf-list').innerHTML.includes(log.trashed))
  assert.equal((await disk()).length, before.length - 2)
  click('xf-close')
  head.querySelector('#large-log').onclick()
  await settle()
  assert.ok(el('xf-history').innerHTML.includes(log.trash))
  await click('xf-undo')
  await el('xf-undo').onclick({ detail: 2 })
  assert.equal(el('xf-status').textContent, log.undoTrash)
  await click('xf-undo')
  assert.equal(el('xf-status').textContent, log.undone(2, 0))
  assert.ok(el('xf-undo').hidden)
  assert.deepEqual(await disk(), before)
  click('xf-close')
  open()
  await click('lc-scan')
  toggle(snapshot.groups[0].files[0].key)
  minimum(101)
  assert.ok(el('lc-apply').disabled && !el('lc-list').innerHTML)
  await click('lc-scan')
  toggle(snapshot.groups[0].files[0].key)
  await click('lc-apply')
  await nativeScan(1) // a different window invalidated this confirmation
  await click('lc-apply')
  assert.equal(el('lc-error').textContent, t.stale)
  assert.ok(el('lc-apply').disabled)
  click('lc-close')
}
assert.equal((await api.transferLog()).length, 3)

// Tiny virtual disk to force one stale source and one occupied restore path.
const files = ['a', 'b', 'c', 'd'].map((name, id) => ({
  path: '/virtual/' + name, name, id, size: mib, kind: 'video', offline: id === 2, cloud: id === 3,
}))
const ops = mockTransfers(files, new Map(), () => null, () => {})
const scan = await ops.scanLargeFiles(1)
assert.equal(scan.groups[0].files.length, 2)
for (const keys of [[], [1, 1], [2]]) await assert.rejects(ops.previewLargeCleanup(scan.revision, keys), e => e === 'invalidSelection')
const { ticket } = await ops.previewLargeCleanup(scan.revision, [0, 1])
files[1].size++
const batch = await ops.trashLargeFiles(ticket)
assert.deepEqual(batch.rows.map(r => r.status), ['done', 'changed'])
await assert.rejects(ops.trashLargeFiles(ticket), e => e === 'staleCleanup')
files.push({ path: '/virtual/a' })
assert.equal((await ops.commitTransfer(batch.revision, true)).rows[0].status, 'conflict')
files.pop()
assert.equal((await ops.commitTransfer(batch.revision, true)).rows[0].status, 'restored')

const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-large-cleanup')
await native.scanLargeFiles(128)
await native.previewLargeCleanup(2, [0, 4])
await native.trashLargeFiles(3)
await native.commitTransfer(7, true)
assert.deepEqual(calls, [
  ['scan_large_files', { minimumMib: 128 }], ['preview_large_cleanup', { revision: 2, keys: [0, 4] }],
  ['trash_large_files', { ticket: 3 }], ['commit_transfer', { revision: 7, undo: true }],
])
console.log('Large Files OK — three locales, full index, threshold, groups, estimates, review, stale tickets, log, undo, IPC')
