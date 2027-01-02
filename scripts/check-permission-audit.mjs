// Synthetic metadata only. No access to the host's files or accounts.
import assert from 'node:assert/strict'
import { auditEntry, auditIssues, auditLimit, auditScope, auditSession, displayMode, symbolicMode } from '../app/ui/permission-audit.js'
import { previewPermissionAudit } from '../app/ui/permission-audit-preview.js'
import { LANG, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const owner = 501
const file = (mode, patch) => ({ path: '/fixture/a', kind: 'file', mode, uid: owner, gid: 20, links: 1, ...patch })
const inspect = (mode, patch) => auditEntry(file(mode, patch), owner)
const empty = inspect(0)
assert.deepEqual(empty.issues, ['empty'])
assert.equal(empty.proposed, 0o600)
assert.deepEqual([empty.readable, empty.writable, empty.executable], [false, false, false])
assert.equal(displayMode(empty.mode), '0000  ---------')
assert.equal(displayMode(null), '—')
for (const mode of [null, undefined, -1, NaN, Infinity, 1.5, '0777', false, 65536, 2 ** 32 + 0o777, Number.MAX_SAFE_INTEGER]) {
  const row = inspect(mode)
  assert.deepEqual(row.issues, ['unknownMode'])
  assert.equal(row.mode, null)
  assert.equal(row.proposed, null)
  assert.deepEqual([row.readable, row.writable, row.executable], [null, null, null])
}
for (const uid of [null, undefined, -1, '501', 1.5, 0xffffffff]) {
  const row = inspect(0o444, { uid })
  assert.ok(row.issues.includes('unknownOwner'))
  assert.equal(row.proposed, null)
}
assert.equal(auditEntry(file(0, { uid: 0 }), 0).proposed, 0o600)
assert.equal(auditEntry(file(0o444), undefined).proposed, null)
assert.deepEqual(inspect(0o666, { uid: 0 }).issues, ['otherOwner', 'worldWritable'])
assert.equal(inspect(0o666, { uid: 0 }).proposed, null)
assert.equal(inspect(0o444).proposed, 0o644)
assert.equal(inspect(0o666).proposed, 0o664)
assert.equal(inspect(0o100755).mode, 0o755)
assert.deepEqual(inspect(0o100755).issues, [])
assert.equal(inspect(0o100777).proposed, 0o775)
assert.equal(inspect(0o444, { links: 2 }).proposed, null)
assert.equal(inspect(0o444, { links: undefined }).proposed, null)
assert.equal(inspect(0o444, { kind: 'directory' }).proposed, null)
assert.equal(inspect(0o777, { kind: 'symlink' }).proposed, null)
assert.deepEqual(inspect(0o120777).issues, ['symlink'])
assert.deepEqual(inspect(null, { kind: 'symlink' }).issues, ['symlink'])
assert.deepEqual(inspect(0o040777).issues, ['unsupported'])
assert.deepEqual(inspect(0xffff).issues, ['unsupported'])
assert.deepEqual(inspect(0o7777).issues, ['worldWritable', 'special'])
assert.deepEqual(inspect(0o7000).issues, ['empty', 'special'])
assert.equal(symbolicMode(0o7777), 'rwsrwsrwt')
assert.equal(symbolicMode(0o7000), '--S--S--T')
assert.equal(symbolicMode(0o640), 'rw-r-----')
for (let mode = 0; mode <= 0o7777; mode++) {
  const row = inspect(mode)
  assert.equal(row.readable, Boolean(mode & 0o400))
  assert.equal(row.writable, Boolean(mode & 0o200))
  assert.equal(row.executable, Boolean(mode & 0o100))
  assert.equal(row.issues.includes('worldWritable'), Boolean(mode & 2))
  assert.equal(row.issues.includes('empty'), !(mode & 0o777))
  assert.equal(row.issues.includes('readOnly'), row.readable && !row.writable)
  assert.equal(symbolicMode(mode).length, 9)
  if (row.proposed != null) {
    assert.equal(mode & 0o7000, 0)
    assert.equal(row.proposed & 0o111, mode & 0o111)
    assert.equal(row.proposed & 0o077 & ~mode, 0)
    assert.equal(row.proposed & 2, 0)
    assert.equal(inspect(row.proposed).proposed, null)
  }
}

const hits = [
  { id: 1, path: '/fixture/a', permission: file(0o444) },
  { id: 2, path: '/fixture/nested/b', permission: file(0o666) },
  { id: 3, path: '/fixture/c', permission: file(0) },
  { id: 4, path: '/fixture/d', permission: file(null) },
  { id: 5, path: '/fixture/link', permission: file(0o777, { kind: 'symlink' }) },
  { id: 6, path: '/fixture/link/outside', permission: file(0o777) },
  { id: 7, path: '/fixture-other/e', permission: file(0o777) },
  { id: 8, path: '/fixture/f', offline: true },
]
const source = structuredClone(hits)
const selected = auditScope([...hits, hits[1]], new Set([hits[1].path, hits[2].path]))
assert.equal(selected.selected, true)
assert.deepEqual(selected.items, [{ id: 2, path: hits[1].path }, { id: 3, path: hits[2].path }])
assert.deepEqual(auditScope(hits, new Set(['/gone'])).items, [])
const report = previewPermissionAudit(hits, { root: '/fixture' })
assert.equal(report.entries.length, 8)
assert.ok(!report.entries.some(row => row.path.includes('outside') || row.path.includes('fixture-other')))
assert.throws(() => previewPermissionAudit(hits, { root: '/fixture/link' }))
assert.throws(() => previewPermissionAudit(hits, { root: '/fixture/../bad' }))
const stale = previewPermissionAudit(hits, { items: [{ id: 1, path: hits[2].path }] })
assert.equal(stale.entries[0].kind, 'unavailable')
const session = auditSession(report)
const before = structuredClone(session.rows)
assert.equal(session.plan.length, 3)
assert.equal(session.flagged, 6)
session.preview()
assert.ok(session.applied)
assert.deepEqual(session.rows.filter(row => row.issues.length).map(row => row.issues[0]), ['unknownMode', 'symlink', 'unavailable'])
session.preview()
session.undo()
assert.deepEqual(session.rows, before)
assert.deepEqual(hits, source)
const many = Array.from({ length: auditLimit + 1 }, (_, i) => ({ path: '/many/' + i, id: i + 1 }))
assert.equal(auditScope(many.slice(1), new Set()).truncated, false)
assert.equal(auditScope(many, new Set()).truncated, true)
const large = previewPermissionAudit(many, { root: '/many' })
assert.equal(large.truncated, true)
assert.equal(large.entries.length, auditLimit)
for (const { permission_audit: t } of Object.values(translations)) {
  for (const issue of auditIssues) assert.ok(t[issue])
}
console.log('Permission audit OK — 4096 permission combinations, missing/invalid metadata, st_mode, UID 0, symlinks, hard links, scope, truncation, plan and complete batch undo')
