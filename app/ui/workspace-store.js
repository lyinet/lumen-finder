import { collectionStore, encodeCollections } from './collection-history.js'

// localStorage has no multi-key transactions. On first workspace import,
// publish all four stores in a single setItem. Subsequent single-item edits
// update that same record. Existing previews remain readable without migration.
export function workspaceStore(key, keys) {
  function current() {
    const raw = localStorage.getItem(key)
    if (raw == null) return null
    const data = JSON.parse(raw)
    if (!keys.every(k => typeof data?.[k] === 'string')) throw new Error('workspace_invalid')
    return data
  }
  function lock(names, run) {
    if (!names.length || !globalThis.navigator?.locks?.request) return run()
    return navigator.locks.request(names[0], async () => lock(names.slice(1), run))
  }
  return {
    getItem(k) { return current()?.[k] ?? localStorage.getItem(k) },
    setItem(k, value) {
      const data = current()
      if (data) localStorage.setItem(key, JSON.stringify({ ...data, [k]: value }))
      else localStorage.setItem(k, value)
    },
    // Acquire legacy locks first. A writer queued during migration rechecks
    // the backing key once it owns its lock.
    edit(k, run) {
      return lock([k], () => current() ? lock([key], run) : run())
    },
    async commit(expected, next, read) {
      const previous = JSON.stringify(expected)
      const data = {
        [keys[0]]: structuredClone(next.collections),
        [keys[1]]: JSON.stringify(next.searches),
        [keys[2]]: JSON.stringify(next.history),
        [keys[3]]: JSON.stringify({ paths: next.favorites, groups: next.groups }),
      }
      await lock([...keys, key], () => {
        if (JSON.stringify(read()) !== previous) throw new Error('workspace_changed')
        const { history, actions } = collectionStore(current()?.[keys[0]] ?? localStorage.getItem(keys[0]))
        data[keys[0]] = encodeCollections(data[keys[0]], history, actions)
        localStorage.setItem(key, JSON.stringify(data))
      })
    },
  }
}
