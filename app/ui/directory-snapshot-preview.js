// Browser-only counterpart of the native metadata store. Use the virtual disk,
// including paths that are outside the current search or not yet indexed.
const storageKey = 'lumen.preview.directory-snapshots.v1'
const validRoot = p => typeof p === 'string' && !p.includes('\0') && p.startsWith('/') &&
  p.slice(1).split('/').every(part => part && part !== '.' && part !== '..')

function read() {
  try {
    const store = JSON.parse(localStorage.getItem(storageKey) ?? '{"next":1,"items":[]}')
    if (!Number.isSafeInteger(store.next) || !store.items.every(item =>
      validRoot(item.root) && Number.isSafeInteger(item.id) && item.id < store.next &&
      Number.isFinite(item.created) && typeof item.name === 'string' && Array.isArray(item.entries) &&
      item.entries.every(([path, stamp]) => validRoot(path) && path.startsWith(item.root + '/') &&
        [stamp.size, stamp.seconds, stamp.nanos].every(Number.isFinite)))) throw 'storage'
    return store
  } catch { throw 'storage' }
}

function checkedName(value) {
  const name = value.trim()
  if (!name || [...name].length > 100 || /\p{Cc}/u.test(name)) throw 'invalidName'
  return name
}

function compare(snapshot, live) {
  const previous = new Map(snapshot.entries)
  const changes = []
  for (const [path, after] of live) {
    const before = previous.get(path) ?? null
    previous.delete(path)
    if (!before || before.size !== after.size || before.seconds !== after.seconds || before.nanos !== after.nanos) {
      changes.push({ path, before, after, kind: before ? 'modified' : 'added', parent: null })
    }
  }
  const dirs = new Set([snapshot.root])
  for (const path of live.keys()) {
    let dir = path.slice(0, path.lastIndexOf('/'))
    while (!dirs.has(dir)) {
      dirs.add(dir)
      dir = dir.slice(0, dir.lastIndexOf('/'))
    }
  }
  for (const [path, before] of previous) {
    let parent = path.slice(0, path.lastIndexOf('/'))
    while (!dirs.has(parent)) parent = parent.slice(0, parent.lastIndexOf('/'))
    changes.push({ path, before, after: null, kind: 'deleted', parent })
  }
  return changes.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}

export function mockDirectorySnapshots(files, pickerFolder) {
  function scan(root) {
    if (!validRoot(root)) throw 'unavailable'
    const live = new Map()
    for (const f of files) {
      if (!f.path.startsWith(root + '/')) continue
      if (f.offline) throw 'unavailable'
      const seconds = Math.floor(f.mtime)
      live.set(f.path, { size: f.size, seconds, nanos: Math.floor((f.mtime - seconds) * 1e9) })
    }
    if (!live.size && root !== pickerFolder) throw 'unavailable'
    return live
  }

  return async ({ kind, id, root, name }) => {
    const store = read()
    let selected = null, changes = null
    if (kind === 'capture') {
      name = checkedName(name)
      const entries = [...scan(root)]
      selected = store.next++
      store.items.unshift({ id: selected, root, name, created: Date.now(), count: entries.length, entries })
    } else if (kind !== 'list') {
      const item = store.items.find(s => s.id === id)
      if (!item) throw 'stale'
      if (kind === 'delete') store.items.splice(store.items.indexOf(item), 1)
      else if (kind === 'rename') item.name = checkedName(name)
      else if (kind === 'compare') changes = compare(item, scan(item.root))
      else throw 'stale'
      if (kind !== 'delete') selected = id
    }
    if (['capture', 'rename', 'delete'].includes(kind)) {
      try { localStorage.setItem(storageKey, JSON.stringify(store)) } catch { throw 'storage' }
    }
    const snapshots = store.items.map(({ entries, ...summary }) => summary)
    return { snapshots, selected, changes }
  }
}
