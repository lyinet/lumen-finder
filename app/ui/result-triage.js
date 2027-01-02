// Only non-default decisions survive a restart. A path never leaves the
// search index when its card moves, including moves to Archive.
export const lanes = ['review', 'keep', 'archive', 'later']
const storageKey = 'lumen.result-triage.v1'
const validPath = path => typeof path === 'string' && path.startsWith('/') && !path.includes('\0')
const status = (rows, path) => rows.get(path) ?? 'review'

function read(storage) {
  const data = JSON.parse(storage.getItem(storageKey) ?? '[]')
  const rows = new Map()
  if (!Array.isArray(data)) throw new Error('storage')
  for (const entry of data) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error('storage')
    const [path, lane] = entry
    if (!validPath(path) || rows.has(path) || !lanes.includes(lane)) throw new Error('storage')
    rows.set(path, lane)
  }
  return rows
}

export function parseTags(text) {
  const tags = [...new Set(text.split(/[,，]/).map(tag => tag.trim()).filter(Boolean))]
  if (!tags.length || tags.some(tag => [...tag].length > 64 || /\p{Cc}/u.test(tag))) throw new Error('invalid')
  return tags
}

export function triageStore(storage = globalThis.localStorage, history = []) {
  let rows = read(storage)
  function record(batch) {
    history.push(batch)
    if (history.length > 20) history.shift()
  }
  // Check every target before one local write. A failed quota check or
  // conflicting decision preserves both the board and the undo record.
  function commit(targets, undo) {
    const fresh = read(storage)
    const changes = []
    for (const item of targets) {
      const { path, before, after } = item
      if (status(fresh, path) !== (undo ? after : before)) throw new Error('conflict')
      // A local no-op still participates in conflict detection. Only
      // changed paths belong in the write and subsequent undo record.
      if (before === after) continue
      changes.push(item)
      const target = undo ? before : after
      if (target === 'review') fresh.delete(path)
      else fresh.set(path, target)
    }
    if (changes.length) storage.setItem(storageKey, JSON.stringify([...fresh]))
    rows = fresh
    return changes
  }
  function move(paths, lane) {
    if (!lanes.includes(lane)) throw new Error('invalid')
    const targets = []
    for (const path of new Set(paths)) {
      if (!validPath(path)) throw new Error('invalid')
      targets.push({ path, before: status(rows, path), after: lane })
    }
    if (!targets.length) return 0
    const changes = commit(targets, false)
    if (changes.length) record({ kind: 'move', changes })
    return changes.length
  }
  // Metadata owns the before/after snapshots. The board holds only a
  // session revision and paths, so undo cannot discard pre-existing tags.
  async function tag(api, paths, text) {
    const targets = [...new Set(paths)]
    if (!targets.length || !targets.every(validPath)) throw new Error('invalid')
    const plan = await api.previewMetadata({ paths: targets, add: parseTags(text), remove: [] })
    const changes = plan.rows.filter(row => row.changed).map(({ path }) => ({ path }))
    if (!changes.length) return { count: 0 }
    const batch = await api.commitMetadata(plan.ticket)
    record({ kind: 'tag', changes, revision: batch.revision })
    return { count: changes.length, storageFailed: batch.storageFailed }
  }
  function last(scope) {
    const batch = history.at(-1)
    if (batch && batch.changes.every(({ path }) => scope.has(path))) return batch
  }
  async function undo(api, scope) {
    const batch = last(scope)
    if (!batch) throw new Error('conflict')
    let result
    if (batch.kind === 'tag') result = await api.undoMetadata(batch.revision)
    else commit(batch.changes, true)
    history.pop()
    return { kind: batch.kind, count: batch.changes.length, storageFailed: result?.storageFailed }
  }
  return {
    lane: path => status(rows, path), move, tag, undo,
    undoKind: scope => last(scope)?.kind,
  }
}

// A live index may repeat the boundary file on consecutive pages. Keep
// distinct paths even when their display names are identical.
export function triageColumns(files, store, filters = {}) {
  const columns = new Map(lanes.map(lane => [lane, {
    total: 0, hits: [], needle: (filters[lane] || '').trim().normalize('NFC').toLowerCase(),
  }]))
  const paths = new Set()
  for (const file of files) {
    if (!validPath(file.path) || paths.has(file.path)) continue
    paths.add(file.path)
    const column = columns.get(store.lane(file.path))
    column.total++
    if (!column.needle || file.path.normalize('NFC').toLowerCase().includes(column.needle)) column.hits.push(file)
  }
  return { columns, paths }
}

// Always page with the original filters and raw offset. Publish the whole
// extension at once. A moving index can repeat a boundary or lose a page.
export async function remainingTriageHits(files, total, readPage, active, progress) {
  const paths = new Set(files.map(file => file.path))
  const next = files.slice()
  if (paths.size !== files.length) throw new Error('changed')
  while (next.length < total) {
    if (!active()) return null
    const page = await readPage(next.length)
    if (!active()) return null
    if (page.total !== total || !page.hits.length || next.length + page.hits.length > total) throw new Error('changed')
    for (const hit of page.hits) {
      if (!validPath(hit.path) || paths.has(hit.path)) throw new Error('changed')
      paths.add(hit.path)
      next.push(hit)
    }
    progress(next.length, total)
  }
  return next
}
