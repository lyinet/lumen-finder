export { renameItems } from './rename-rules.js'
import { nameIssue, previewRegex } from './rename-rules.js'

const key = path => path.normalize('NFC').toLowerCase()

// The preview bridge only moves synthetic records. Keep an independent
// revision for undo so canceling another preview leaves it intact.
export function mockRename(files, bytes, fileLists = () => ({}), recordRename) {
  let revision = 0, pending, last
  return {
    async renameRegex(stems, find, replacement) {
      return previewRegex(stems, find, replacement)
    },
    async previewRename(items) {
      const { conflicts } = fileLists()
      const used = new Map()
      for (const file of files) {
        const target = key(file.path)
        used.set(target, used.has(target) ? null : file)
      }
      const occupied = (source, to) => used.has(key(to)) && used.get(key(to)) !== source
      const sources = new Set(), repeats = new Set()
      for (const { path } of items) {
        if (sources.has(path)) repeats.add(path)
        sources.add(path)
      }
      const targets = new Map(), reasons = {}
      const rows = items.map(({ id, path, name }, index) => {
        const file = files.find(f => f.id === id && f.path === path)
        const to = path.slice(0, path.lastIndexOf('/') + 1) + name
        const conflict = reason => { reasons[index] = reason; return 'conflict' }
        const status = nameIssue(name) ? 'invalid' : repeats.has(path) ? conflict('duplicateSource') : path === to ? 'same'
          : !file || file.offline || file.cloud ? 'missing' : occupied(file, to) ? conflict('occupied')
            : conflicts?.(path, to) ? conflict('listConflict') : 'ready'
        if (status === 'ready') targets.set(key(to), (targets.get(key(to)) || 0) + 1)
        return { file, path, to, status }
      })
      for (const [index, row] of rows.entries()) {
        if (row.status === 'ready' && targets.get(key(row.to)) > 1) {
          row.status = 'conflict'
          reasons[index] = 'duplicateTarget'
        }
      }
      pending = { rows, revision: ++revision }
      return { revision, statuses: rows.map(row => row.status), undoable: false, reasons }
    },
    async commitRename(revision, undo) {
      const batch = undo ? last : pending
      if (!batch || batch.revision !== revision) throw new Error('stale_rename')
      const { conflicts, follow } = fileLists()
      const moves = new Map()
      if (!undo) pending = null
      const statuses = batch.rows.map(row => {
        if (row.status !== (undo ? 'done' : 'ready')) return row.status
        const from = undo ? row.to : row.path, to = undo ? row.path : row.to
        const missing = !files.includes(row.file) || row.file.path !== from || row.file.offline || row.file.cloud
        const blocked = missing || files.some(file => file !== row.file && key(file.path) === key(to)) || conflicts?.(from, to)
        if (blocked) {
          const code = missing ? 'missing' : 'conflict'
          // A failed apply never becomes undoable. Failed undo attempts must
          // retain the successful move so a later retry can restore it.
          if (!undo) row.status = code
          return code
        }
        moves.set(from, to)
        row.file.path = to
        row.file.name = to.slice(to.lastIndexOf('/') + 1)
        if (bytes.has(from)) { bytes.set(to, bytes.get(from)); bytes.delete(from) }
        row.status = undo ? 'restored' : 'done'
        return row.status
      })
      const undoable = batch.rows.some(row => row.status === 'done')
      if (undoable) last = batch
      else if (undo) last = null
      const listsFailed = moves.size > 0 && !!follow?.(moves)
      const report = { revision, statuses, undoable, listsFailed }
      recordRename?.(report, undo, batch.rows)
      return report
    },
  }
}
