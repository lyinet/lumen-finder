import { auditLimit } from './permission-audit.js'

// Browser fixtures never consult the user's filesystem. An explicit mode
// (including null) takes precedence over the built-in preview distribution.
const sampleModes = [0o444, 0o666, 0, 0o644, 0o755, 0o640, 0o644, 0o600]
function describe(file) {
  const { id, path, offline, cloud, permission } = file
  if (offline || cloud) return { path, kind: 'unavailable' }
  if (permission) return { ...permission, path }
  return { path, kind: 'file', mode: sampleModes[id % sampleModes.length], uid: id % 17 ? 501 : 502, gid: 20, links: 1 }
}

export function previewPermissionAudit(files, { root, items = [] }) {
  const entries = [], seen = new Set()
  let truncated = false
  function add(row) {
    if (seen.has(row.path)) return true
    if (entries.length >= auditLimit) {
      truncated = true
      return false
    }
    seen.add(row.path)
    entries.push(row)
    return true
  }
  if (root != null) {
    if (!root.startsWith('/') || root.includes('\0') || root.slice(1).split('/').some(part =>
      !part || part === '.' || part === '..') || items.length) throw 'unavailable'
    const folder = path => ({ path, kind: 'directory', uid: 501, gid: 20, links: 2, mode: 0o755 })
    const links = new Set(files.filter(file => file.permission?.kind === 'symlink').map(file => file.path))
    if ([...links].some(path => root === path || root.startsWith(path + '/'))) throw 'unavailable'
    add(folder(root))
    for (const file of files) {
      if (!file.path.startsWith(root + '/')) continue
      let parent = root, skip = false
      for (const part of file.path.slice(root.length + 1).split('/').slice(0, -1)) {
        parent += '/' + part
        if (links.has(parent) || !add(folder(parent))) { skip = true; break }
      }
      if (truncated || (!skip && !add(describe(file)))) break
    }
  } else {
    const byId = new Map(files.map(file => [file.id, file]))
    for (const { id, path } of items) {
      const file = byId.get(id)
      if (!add(file?.path === path ? describe(file) : { path, kind: 'unavailable' })) break
    }
  }
  return { entries, truncated, incomplete: false, viewerUid: 501 }
}
