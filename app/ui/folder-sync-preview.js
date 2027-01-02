// Keep browser previews on the same virtual disk and transfer history as Copy.
export function mockFolderSync(files, bytes, record, changed) {
  const key = path => path.normalize('NFC').toLowerCase()
  const info = file => file && ({ size: file.size, mtime: file.mtime, nanos: 0 })
  const version = file => file && JSON.stringify([file.id, file.path, info(file), bytes.get(file.path)])
  const usable = f => !f.offline && !f.cloud && !f.missing
  function tree(root) {
    const map = new Map(), dirs = new Set()
    for (const f of files) {
      if (!f.path.startsWith(root + '/')) continue
      const rel = f.path.slice(root.length + 1)
      const id = key(rel)
      for (let i = id.indexOf('/'); i > 0; i = id.indexOf('/', i + 1)) dirs.add(id.slice(0, i))
      map.set(id, { rel, file: f, ambiguous: map.has(id) || !usable(f) })
    }
    return { map, dirs }
  }
  let revision = 0, pending
  return async request => {
    if (request.action === 'preview') {
      pending = null
      const { source, target } = request
      if ([source, target].some(p => !p?.startsWith('/') || p.split('/').slice(1).some(s => ['', '.', '..'].includes(s)))) throw 'invalidFolder'
      if (key(source + '/').startsWith(key(target + '/')) ||
        key(target + '/').startsWith(key(source + '/'))) throw 'overlap'
      const left = tree(source), right = tree(target)
      const rows = [...new Set([...left.map.keys(), ...right.map.keys()])].sort().map(id => {
        const a = left.map.get(id), b = right.map.get(id)
        const relative = a?.rel ?? b.rel
        const file = a?.file, old = b?.file
        const kind = a?.ambiguous || b?.ambiguous || left.dirs.has(id) || right.dirs.has(id) ||
          (a && b && a.rel !== b.rel) ? 'conflict'
          : !file ? 'targetOnly' : !old ? 'sourceOnly'
          : file.mtime > old.mtime ? 'newer' : file.mtime < old.mtime ? 'targetNewer'
          : file.size === old.size ? 'same' : 'conflict'
        return { relative, kind, source: info(file), target: info(old), file, old,
          src: version(file), dst: version(old) }
      })
      pending = { revision: ++revision, rows, source, target }
      return { revision, source, target, rows: rows.map(({ relative, kind, source, target }) =>
        ({ relative, kind, source, target })) }
    }
    if (request.action !== 'commit' || !pending || request.revision !== pending.revision ||
      !pending.rows.some(r => ['sourceOnly', 'newer'].includes(r.kind))) throw 'stale'
    const { source, target, rows } = pending
    pending = null
    const recovery = target.slice(0, target.lastIndexOf('/')) + '/.lumen-sync-preview-' + revision
    let next = files.reduce((n, f) => Math.max(n, f.id), 0)
    const outputs = rows.map(({ relative, kind, file, old, src, dst }) => {
      const from = source + '/' + relative, to = target + '/' + relative
      if (!['sourceOnly', 'newer'].includes(kind)) return { from, to, status: kind }
      const existing = files.filter(f => key(f.path) === key(to))
      if (!files.includes(file) || !usable(file) || version(file) !== src ||
        existing.length !== Number(!!old) || existing[0] !== old || version(old) !== dst ||
        (old && !usable(old))) return { from, to, status: 'changed' }
      const saved = old && { file: old, data: bytes.get(to) }
      const copy = { ...file, id: ++next, path: to, parent: to.slice(0, to.lastIndexOf('/')) }
      if (old) files[files.indexOf(old)] = copy
      else files.push(copy)
      if (bytes.has(from)) bytes.set(to, bytes.get(from))
      else bytes.delete(to)
      return { from, to, status: 'done', file: copy, saved }
    })
    changed()
    return record('sync', target, outputs, recovery)
  }
}
