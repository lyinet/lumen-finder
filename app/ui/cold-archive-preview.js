// The offline preview uses the searchable catalog and its virtual byte store.
export function mockColdArchive(files, bytes, indexed, lists, record, refresh) {
  const receipts = new Map()
  const key = path => path.normalize('NFC').toLowerCase()
  const stamp = f => JSON.stringify([f.id, f.path, f.size, f.mtime, bytes.get(f.path)])
  const local = f => f && !f.cloud && !f.offline && !f.missing
  let pending, revision = 0, latest = null

  function preview({ source, target, filters }) {
    if (![source, target].every(p => p?.startsWith('/') && p.split('/').slice(1).every(s => s && s !== '.' && s !== '..'))) throw 'invalidFolder'
    if (key(source + '/').startsWith(key(target + '/')) || key(target + '/').startsWith(key(source + '/'))) throw 'overlap'
    const { days, minBytes, maxBytes, kind } = filters
    if (![days, minBytes, maxBytes ?? 0].every(n => Number.isSafeInteger(n) && n >= 0) ||
      days > 36500 || (maxBytes != null && minBytes > maxBytes)) throw 'filtersInvalid'
    const created = Math.floor(Date.now() / 1000)
    const dir = target + '/Lumen-Cold-' + created + (revision + 1)
    const counts = new Map()
    for (const f of files) counts.set(key(f.path), (counts.get(key(f.path)) ?? 0) + 1)
    const rows = []
    for (const file of indexed()) {
      if (!local(file) || !file.path.startsWith(source + '/') || counts.get(key(file.path)) !== 1 ||
        file.size < minBytes || (maxBytes != null && file.size > maxBytes) ||
        file.mtime > created - days * 86400 || (kind && file.kind !== kind)) continue
      const relative = file.path.slice(source.length + 1)
      if (relative.split('/').slice(0, -1).some(s => s.startsWith('Lumen-Cold-') || s.startsWith('.lumen-sync-'))) continue
      rows.push({ relative, from: file.path, to: dir + '/files/' + relative, indexId: file.id,
        size: file.size, kind: file.kind, mtime: file.mtime, status: 'ready', original: stamp(file) })
    }
    rows.sort((a, b) => a.relative.localeCompare(b.relative))
    return { version: 1, created, source, target: dir, manifest: dir + '/manifest.json', filters: { ...filters }, rows }
  }

  function load(path) {
    if (!receipts.has(path) || bytes.get(path) !== receipts.get(path)) throw 'invalidManifest'
    return JSON.parse(receipts.get(path))
  }

  function move(plan, restoring, inspect) {
    const current = new Set(indexed()), tracked = lists(), moves = new Map()
    const byId = new Map(files.map(f => [f.id, f]))
    const occupied = new Set(files.map(f => key(f.path)))
    for (const row of plan.rows) {
      if (restoring && !row.stored) continue
      const from = restoring ? row.to : row.from, to = restoring ? row.from : row.to
      const file = byId.get(row.indexId)
      if (restoring && file?.path === to && stamp(file) === row.original && !occupied.has(key(from))) {
        row.status = inspect ? 'restored' : 'alreadyRestored'
      } else if (!local(file) || (!restoring && !current.has(file)) ||
        stamp(file) !== (restoring ? row.stored : row.original)) {
        row.status = 'changed'
      } else if (occupied.has(key(to)) || tracked.conflicts(from, to)) {
        row.status = 'conflict'
      } else if (!inspect) {
        moves.set(from, to)
        occupied.add(key(to))
        file.path = to
        file.parent = to.slice(0, to.lastIndexOf('/'))
        if (bytes.has(from)) { bytes.set(to, bytes.get(from)); bytes.delete(from) }
        if (!restoring) row.stored = stamp(file)
        row.status = restoring ? 'restored' : 'archived'
      }
    }
    if (inspect) return
    if (!restoring) {
      latest = plan.manifest
      const json = JSON.stringify(plan, null, 2)
      receipts.set(latest, json)
      bytes.set(latest, json)
    }
    if (moves.size) {
      plan.listsFailed = tracked.follow(moves)
      refresh()
    }
    record(restoring ? 'coldRestore' : 'coldArchive', plan.manifest, plan.rows.map(row => ({
      from: restoring ? row.to : row.from, to: restoring ? row.from : row.to,
      status: row.status === (restoring ? 'restored' : 'archived') ? 'done' : row.status,
    })))
  }

  async function run(request) {
    let plan, state
    if (request.action === 'preview') {
      pending = null
      plan = preview(request)
      state = 'preview'
    } else if (request.action === 'open') {
      pending = null
      plan = load(request.manifest)
      move(plan, true, true)
      state = 'review'
    } else {
      const restoring = request.action === 'restore'
      if (!pending || request.revision !== revision ||
        (restoring ? pending.state === 'preview' : request.action !== 'commit' || pending.state !== 'preview')) throw 'stale'
      plan = restoring ? load(pending.plan.manifest) : pending.plan
      pending = null
      if (!restoring && !plan.rows.length) throw 'stale'
      if (!restoring && (bytes.has(plan.manifest) || files.some(f => key(f.path).startsWith(key(plan.target + '/'))))) throw 'conflict'
      move(plan, restoring, false)
      state = restoring ? 'restored' : 'archived'
    }
    pending = { plan, state }
    return { ...structuredClone(plan), state, revision: ++revision }
  }
  return { coldArchive: run, pickColdManifest: async () => latest }
}
