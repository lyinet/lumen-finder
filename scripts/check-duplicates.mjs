// Run from the repository root with Node.js 22.7+. No dependencies or macOS build.
// The browser bridge mock exercises the duplicate scan and cleanup contract.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { translations } from '../app/ui/i18n.js'

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: () => null, setItem: () => {} }
globalThis.addEventListener = () => {}
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}

const { api } = await import('../app/ui/bridge.js?duplicates')
const scan = await api.duplicates()
assert.equal(typeof scan.revision, 'number')
assert.ok(scan.groups.length >= 3)
for (const group of scan.groups) {
  assert.ok(group.files.length >= 2)
  assert.equal(group.wasted, group.size * (group.files.length - 1))
  const paths = group.files.map(file => file.path)
  assert.deepEqual(paths, [...paths].sort((a, b) => a < b ? -1 : a > b ? 1 : 0), 'the default keeper needs stable path order')
}

const choices = [
  { group: 0, keep: scan.groups[0].files.length - 1 },
  { group: 1, keep: 1 },
]
const { results: cleaned, batch } = await api.trashDuplicates(scan.revision, choices)
for (const choice of choices) {
  const result = cleaned.find(item => item.group === choice.group)
  assert.ok(result)
  assert.equal(result.issue, null)
  assert.deepEqual(result.moved, scan.groups[choice.group].files.map((_, i) => i).filter(i => i !== choice.keep))
}

assert.equal(batch.operation, 'duplicates')
assert.equal(batch.rows.length, cleaned.flatMap(item => item.moved).length)
assert.ok(batch.rows.every(row => row.undoable && row.status === 'done'))
assert.deepEqual((await api.transferLog())[0], batch)
const replay = await api.trashDuplicates(scan.revision, choices)
assert.equal(replay.batch, null)
assert.ok(replay.results.every(item => item.issue.reason === 'stale'))
assert.equal((await api.transferLog()).length, 1)
const restored = await api.commitTransfer(batch.revision, true)
assert.ok(restored.rows.every(row => !row.undoable && row.status === 'restored'))

const { results: staleRevision } = await api.trashDuplicates(scan.revision - 1, [{ group: 2, keep: 0 }])
assert.equal(staleRevision[0].issue.reason, 'stale')
const { results: invalidKeeper } = await api.trashDuplicates(scan.revision, [{ group: 2, keep: 999 }])
assert.equal(invalidKeeper[0].issue.reason, 'stale')

location.hash = '#dupes-offline'
const offlineScan = await api.duplicates()
const { results: offline } = await api.trashDuplicates(offlineScan.revision, [{ group: 0, keep: 0 }])
assert.deepEqual(offline[0].moved, [])
assert.equal(offline[0].issue.reason, 'offline')

location.hash = '#dupes-slow'
const pending = api.duplicates()
await api.cancelDuplicates()
await assert.rejects(pending, error => String(error).includes('cancelled'))

const reasons = ['missing', 'changed', 'offline', 'unavailable', 'symlink', 'alias', 'stale', 'trash_failed', 'unknown']
for (const locale of ['zh', 'en', 'zh-TW']) {
  assert.ok(translations[locale].dupes_policy)
  for (const reason of reasons) assert.ok(translations[locale].dupes_reason[reason], `${locale}.${reason} is missing`)
}
const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
const native = readFileSync(new URL('../app/src-tauri/src/main.rs', import.meta.url), 'utf8')
const cleanup = readFileSync(new URL('../crates/lumen-core/src/cleanup.rs', import.meta.url), 'utf8')
assert.match(app, /const \{ revision, groups \} = scan/)
assert.match(app, /api\.trashDuplicates\(revision, choices\)/)
assert.match(app, /aria-pressed=/)
assert.match(app, /if \(busy\) return/)
assert.match(native, /review\.cleanup\(revision, &choices/)
assert.match(native, /moves\.duplicate\(path, file_ops::move_to_trash\)/)
assert.match(native, /transfers\.record_duplicates\(moves\)/)
assert.match(cleanup, /duplicate_digest\(&mut file, size\)/)
assert.match(cleanup, /Reason::Alias/)
assert.match(cleanup, /Reason::Symlink/)

console.log('Duplicate ordering, selected keepers, batch cleanup, stale choices, offline guard and cancellation OK')
