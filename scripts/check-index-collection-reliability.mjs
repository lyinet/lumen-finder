import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { collectionCards } from '../app/ui/presets.js'
import { parseSmartCollectionImport, smartCollectionExport } from '../app/ui/smart-collection-transfer.js'
import { auditSession } from '../app/ui/permission-audit.js'
import { previewPermissionAudit } from '../app/ui/permission-audit-preview.js'

const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
assert.match(app, /else if \(\$\('#stage'\)\.hidden && state\.view === 'collections'\) render\(\)/)

let files = [
  { path: '/virtual/docs/invoice-a.pdf', query: 'invoice', kind: 'pdf', mtime: 10 },
  { path: '/virtual/docs/notes.txt', query: 'notes', kind: 'document', mtime: 20 },
]
const matches = (request, resultType = 'all', parent = null, tag = '') => files.filter(file =>
  (!request.query || file.query.includes(request.query)) &&
  (!request.kinds.length || request.kinds.includes(file.kind)) &&
  (resultType === 'all' || resultType === 'documents' && file.kind !== 'image') &&
  (!parent || file.path.startsWith(parent + '/')) &&
  (!tag || file.query.includes(tag)))
const summary = request => {
  const rows = matches(request)
  return { total: rows.length, latest: rows.at(-1)?.mtime ?? 0 }
}
const api = {
  collectionSummaries: async requests => requests.map(summary),
  search: async (request, type, parent, tag) => {
    const hits = matches(request, type, parent, tag)
    return { hits: hits.slice(0, request.limit), total: hits.length }
  },
}
const ordinary = { id: 'ordinary', name: 'Invoices', query: 'invoice', kinds: ['pdf'], sort: 'recent' }
const scoped = {
  id: 'scoped', name: 'Docs', query: '', kinds: ['document'], sort: 'recent',
  scope: { resultType: 'documents', resultParent: '/virtual/docs', resultTag: 'notes', matchMode: 'all', matchCase: false, wholeWord: false, resultTime: null },
}
const counts = async () => collectionCards(api, [ordinary, scoped])
assert.deepEqual(await counts(), [{ total: 1, latest: 10 }, { total: 1, latest: 20 }])
files.push({ path: '/virtual/docs/invoice-b.pdf', query: 'invoice', kind: 'pdf', mtime: 30 })
files = files.filter(file => !file.path.endsWith('notes.txt'))
assert.deepEqual(await counts(), [{ total: 2, latest: 30 }, { total: 0, latest: 0 }])

const roundTrip = parseSmartCollectionImport(smartCollectionExport([ordinary, scoped]), [])
assert.ok(!roundTrip.error)
assert.deepEqual(roundTrip.collections.map(row => row.name), ['Invoices', 'Docs'])
assert.deepEqual(roundTrip.collections[1].scope, scoped.scope)

const auditFiles = [
  { id: 1, path: '/virtual/a', permission: { kind: 'file', mode: 0o444, uid: 501, gid: 20, links: 1 } },
  { id: 2, path: '/virtual/link', permission: { kind: 'symlink', mode: 0o777, uid: 501, gid: 20, links: 1 } },
]
const report = previewPermissionAudit(auditFiles, { root: '/virtual' })
const audit = auditSession(report)
const before = structuredClone(audit.rows)
audit.preview()
assert.notDeepEqual(audit.rows, before)
audit.undo()
assert.deepEqual(audit.rows, before)

console.log('Index and collection reliability OK — incremental count refresh, scoped count parity, smart-collection backup round-trip and permission-audit undo')
