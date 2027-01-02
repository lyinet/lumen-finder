// Browser preview follows the visible index, including queued edits once applied.
export function previewSubscriptions(key, visible, allowed) {
  const snapshot = root => {
    const prefix = root === '/' ? '/' : root + '/'
    return visible().filter(f => f.path.startsWith(prefix)).map(({ path, kind, size, mtime, cloud, stamp }) =>
      ({ path, kind, size, mtime, cloud: !!cloud, stamp }))
  }
  function compare(scope, now) {
    const old = new Map(scope.files.map(f => [f.path, f]))
    const changes = []
    for (const file of now) {
      const { path, kind, size } = file
      const was = old.get(path)
      if (!was || JSON.stringify(was) !== JSON.stringify(file)) {
        changes.push({ path, kind, event: was ? 'modified' : 'added', before: was?.size ?? null, after: size })
      }
      old.delete(path)
    }
    for (const { path, kind, size } of old.values()) changes.push({ path, kind, event: 'deleted', before: size, after: null })
    return changes.sort((a, b) => a.path.localeCompare(b.path))
  }
  return async ({ action, root, id, revision }) => {
    let data
    try {
      data = JSON.parse(localStorage.getItem(key) ?? '{"next":1,"items":[]}')
      if (!Array.isArray(data.items) || !Number.isSafeInteger(data.next)) throw new Error()
    } catch { throw 'storage' }
    const { items } = data
    const time = () => Math.floor(Date.now() / 1000)
    if (action === 'add') {
      if (!allowed(root) || root.split('/').some(s => s === '.' || s === '..')) throw 'scope'
      if (items.some(s => s.root === root)) throw 'duplicate'
      id = data.next++
      items.push({ id, root, since: time(), version: 1, files: snapshot(root) })
    } else if (action === 'remove') {
      const i = items.findIndex(s => s.id === id)
      if (i === -1) throw 'stale'
      items.splice(i, 1)
      id = null
    }
    const scope = id == null ? items[0] : items.find(s => s.id === id)
    if (!scope && id != null) throw 'stale'
    const now = scope && snapshot(scope.root)
    const token = () => scope ? JSON.stringify([scope.id, scope.version, now]) : ''
    if (action === 'seen') {
      if (!scope || revision !== token()) throw 'stale'
      Object.assign(scope, { since: time(), files: now, version: scope.version + 1 })
    }
    if (action !== 'view') {
      try { localStorage.setItem(key, JSON.stringify(data)) } catch { throw 'storage' }
    }
    return {
      subscriptions: items.map(({ id, root, since }) => ({ id, root, since })),
      id: scope?.id ?? null, changes: scope ? compare(scope, now) : [], revision: token(),
    }
  }
}
