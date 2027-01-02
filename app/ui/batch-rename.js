// Work on the last path component, preserving the final extension and the
// spelling of the parent directory, including decomposed Unicode on disk.
export function renameItems(files, { prefix, suffix, find, replacement }) {
  return files.map(({ id, path }) => {
    const original = path.slice(path.lastIndexOf('/') + 1)
    const dot = original.lastIndexOf('.')
    const end = dot > 0 ? dot : original.length
    const stem = original.slice(0, end)
    const base = find ? stem.split(find).join(replacement) : stem
    const next = prefix + base + suffix
    return { id, path, name: next.trim() ? next + original.slice(end) : '' }
  })
}

const key = path => path.normalize('NFC').toLowerCase()
const valid = name => name.trim() && !['.', '..'].includes(name.trim()) &&
  !/[\p{Cc}/\\:*?"<>|]/u.test(name) && new TextEncoder().encode(name).length <= 255

// The preview bridge only moves synthetic records. Keep an independent
// revision for undo so canceling another preview leaves it intact.
export function mockRename(files, bytes, fileLists = () => ({})) {
  let revision = 0, pending, last
  return {
    async previewRename(items) {
      const { conflicts } = fileLists()
      const used = new Set(files.map(f => key(f.path)))
      const targets = new Map()
      const rows = items.map(({ id, path, name }) => {
        const file = files.find(f => f.id === id && f.path === path)
        const to = path.slice(0, path.lastIndexOf('/') + 1) + name
        const status = !valid(name) ? 'invalid' : path === to ? 'same'
          : !file || file.offline || file.cloud ? 'missing' : (used.has(key(to)) || conflicts?.(path, to)) ? 'conflict' : 'ready'
        if (status === 'ready') targets.set(key(to), (targets.get(key(to)) || 0) + 1)
        return { file, path, to, status }
      })
      for (const row of rows) {
        if (row.status === 'ready' && targets.get(key(row.to)) > 1) row.status = 'conflict'
      }
      pending = { rows, revision: ++revision }
      return { revision, statuses: rows.map(row => row.status), undoable: false }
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
        if (row.file.path !== from || row.file.offline || row.file.cloud) return 'missing'
        if (files.some(file => key(file.path) === key(to)) || conflicts?.(from, to)) return 'conflict'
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
      return { revision, statuses, undoable, listsFailed }
    },
  }
}
