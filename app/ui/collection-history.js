// Keep these bounds in sync with lumen-core config/collection_history.rs.
export const MATCH_LIMIT = 2048
const BYTE_LIMIT = 256 * 1024, SNAPSHOT_LIMIT = 16
const encoder = new TextEncoder()
const size = paths => paths.reduce((sum, path) => sum + encoder.encode(path).length, 0)
const valid = paths => Array.isArray(paths) && paths.length <= MATCH_LIMIT &&
  paths.every(path => typeof path === 'string' && path.startsWith('/') && !path.includes('\0') &&
    !path.slice(1).split('/').some(part => !part || part === '.' || part === '..')) &&
  new Set(paths).size === paths.length && size(paths) <= BYTE_LIMIT

function validSnapshot(row) {
  if (!row || typeof row.id !== 'string' || !row.id || encoder.encode(row.id).length > 160 ||
      typeof row.builtin !== 'boolean' || !Number.isSafeInteger(row.revision) || row.revision <= 0 || !valid(row.paths)) return false
  const change = row.latest
  if (change === null) return true
  const paths = new Set(row.paths)
  return Number.isSafeInteger(change?.at) && change.at > 0 && change.at <= 253402300799 &&
    valid(change.added) && valid(change.removed) && change.added.length + change.removed.length > 0 &&
    change.added.every(path => paths.has(path)) && change.removed.every(path => !paths.has(path))
}

// Rules and their local baselines share a single atomic write, including when
// the preview has migrated to the workspace store. Exports receive rules only.
export function collectionStore(raw) {
  const data = JSON.parse(raw ?? '[]')
  if (Array.isArray(data)) return { collections: data, history: [], actions: [] }
  if (!Array.isArray(data?.collections)) throw new Error('workspace_invalid')
  const history = []
  if (Array.isArray(data.history)) {
    for (const row of data.history) {
      if (!validSnapshot(row) || history.some(s => s.id === row.id && s.builtin === row.builtin)) continue
      history.push(row)
      if (history.length === SNAPSHOT_LIMIT) break
    }
  }
  const actions = Array.isArray(data.actions) ? data.actions.filter(validAction) : []
  return { collections: data.collections, history, actions }
}

export function validAction(a) {
  return typeof a?.id === 'string' && a.id && encoder.encode(a.id).length <= 160 && typeof a.builtin === 'boolean' &&
    ['copy', 'move'].includes(a.operation) && ['skip', 'keepBoth'].includes(a.policy) &&
    (a.target === '/' || valid([a.target]))
}

export function sameAction(a, b) {
  return a === b || !!a && !!b && a.id === b.id && a.builtin === b.builtin &&
    a.target === b.target && a.operation === b.operation && a.policy === b.policy
}

export function encodeCollections(collections, stored, localActions = []) {
  const history = stored.filter(s => s.builtin || collections.some(c => c?.id === s.id))
  const actions = localActions.filter(a => a.builtin || collections.some(c => c?.id === a.id))
  return JSON.stringify(actions.length ? { collections, history, actions } : history.length ? { collections, history } : collections)
}

export function observeMatches(history, id, builtin, update) {
  const previous = history.find(s => s.id === id && s.builtin === builtin)
  const revision = previous?.revision ?? 0, latest = previous?.latest ?? null
  if (!update) return { revision, latest }
  if (update.revision !== revision) throw new Error('collection_history_changed')
  const paths = update.paths
  if (paths.length > MATCH_LIMIT || size(paths) > BYTE_LIMIT) throw new Error('collection_history_limit')
  if (!valid(paths) || !id || encoder.encode(id).length > 160) throw new Error('collection_history_incomplete')
  const before = new Set(previous?.paths), after = new Set(paths)
  const added = paths.filter(p => !before.has(p)).sort()
  const removed = [...before].filter(p => !after.has(p)).sort()
  if (previous && !added.length && !removed.length) return { revision, latest }
  const change = previous ? { added, removed, at: Math.floor(Date.now() / 1000) } : null
  const row = { id, builtin, paths: [...paths].sort(), revision: revision + 1, latest: change }
  history.splice(0, history.length, row, ...history.filter(s => s !== previous).slice(0, SNAPSHOT_LIMIT - 1))
  return { revision: row.revision, latest: change }
}
