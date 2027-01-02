// Browser preview only. The desktop owns paths, identities and undo records
// in Rust. Never return mutable references to the virtual disk or its log.
const key = path => path.normalize('NFC').toLowerCase()
const valid = path => typeof path === 'string' && path.startsWith('/') && !path.includes('\0') &&
  path.slice(1).split('/').every(part => part && part !== '.' && part !== '..')
const numbered = (name, n) => {
  const dot = name.lastIndexOf('.')
  const cut = dot > 0 ? dot : name.length
  return name.slice(0, cut) + ' (' + n + ')' + name.slice(cut)
}
const view = batch => ({
  revision: batch.revision, at: batch.at, operation: batch.operation, target: batch.target,
  undoAttempted: batch.undoAttempted, listsFailed: batch.listsFailed, delayed: false,
  rows: batch.rows.map(({ from, to, status, undoable }) => ({ from, to, status, undoable })),
})

export function mockTransfers(files, bytes, fileLists, changed) {
  const history = []
  let pending, revision = 0, nextId = files.reduce((max, file) => Math.max(max, file.id), 0)
  const version = file => JSON.stringify([file.id, file.path, file.size, file.mtime, bytes.get(file.path)])
  const available = file => file && !file.offline && !file.cloud

  async function previewTransfer(items, target, operation, policy) {
    pending = null
    if (!items.length || !['copy', 'move'].includes(operation) || !['keepBoth', 'skip'].includes(policy)) throw 'invalidTransfer'
    if (target !== '/' && !valid(target)) throw 'invalidFolder'
    const reserved = new Set(files.map(file => key(file.path)))
    const seen = new Set(), moving = operation === 'move'
    const lists = moving ? fileLists() : null
    const rows = items.map(({ id, path: from }) => {
      const name = from.slice(from.lastIndexOf('/') + 1)
      const base = target === '/' ? '/' : target + '/'
      const file = files.find(f => f.id === id && f.path === from)
      const row = { from, to: base + name, status: 'invalid', undoable: false, file }
      if (!valid(from) || seen.has(from)) return row
      seen.add(from)
      if (!available(file)) row.status = 'missing'
      else if (moving && file.parent === target) row.status = 'same'
      else {
        row.status = 'conflict'
        for (let n = 1; n <= 10000; n++) {
          const next = n === 1 ? name : numbered(name, n)
          row.to = base + next
          if (new TextEncoder().encode(next).length > 255) { row.status = 'invalid'; break }
          if (!reserved.has(key(row.to)) && !lists?.conflicts(from, row.to)) {
            reserved.add(key(row.to))
            row.status = 'ready'
            row.version = version(file)
            break
          }
          if (policy === 'skip') break
        }
      }
      return row
    })
    pending = { revision: ++revision, target, operation, rows, at: 0, listsFailed: false, undoAttempted: false }
    return view(pending)
  }

  async function commitTransfer(ticket, undo) {
    const batch = undo ? history.find(entry => entry.revision === ticket) : pending
    if (!batch || batch.revision !== ticket ||
        !batch.rows.some(row => undo ? row.undoable : row.status === 'ready')) throw 'staleTransfer'
    const moving = batch.operation === 'move'
    const lists = moving ? fileLists() : null
    pending = null
    if (!undo) {
      batch.at = Math.floor(Date.now() / 1000)
      history.unshift(batch)
      if (history.length > 20) history.pop()
    }
    batch.undoAttempted = undo
    const moves = new Map()
    for (const row of batch.rows) {
      if (undo ? !row.undoable : row.status !== 'ready') continue
      const from = undo ? row.to : row.from, to = undo ? row.from : row.to
      const file = row.file
      if (!available(file) || !files.includes(file) || version(file) !== row.version) {
        row.status = 'changed'
        continue
      }
      if (!moving && undo) {
        files.splice(files.indexOf(file), 1)
        bytes.delete(from)
      } else {
        if (files.some(f => key(f.path) === key(to)) || lists?.conflicts(from, to)) {
          row.status = 'conflict'
          continue
        }
        if (!moving) {
          row.file = { ...file, id: ++nextId }
          files.push(row.file)
        } else moves.set(from, to)
        const cut = to.lastIndexOf('/')
        Object.assign(row.file, { path: to, name: to.slice(cut + 1), parent: to.slice(0, cut) || '/' })
        if (bytes.has(from)) {
          bytes.set(to, bytes.get(from))
          if (moving) bytes.delete(from)
        }
        row.version = version(row.file)
      }
      row.status = undo ? 'restored' : 'done'
      row.undoable = !undo
    }
    if (moves.size && lists.follow(moves)) batch.listsFailed = true
    changed()
    return view(batch)
  }

  return { previewTransfer, commitTransfer, transferLog: async () => history.map(view) }
}
