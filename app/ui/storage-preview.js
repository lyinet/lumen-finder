// Browser preview. Match the native index's path uniqueness and sort order.
// Only metadata crosses the bridge, never text or the virtual disk's bytes.
import { KINDS } from './preview-stats.js'

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
const inside = (path, root) => path.startsWith(root === '/' ? root : root + '/')
const limit = 100
const yieldToSearch = () => new Promise(resolve => setTimeout(resolve, 0))

function add(groups, key, size) {
  const group = groups.get(key) ?? { key, files: 0, bytes: 0 }
  group.files++
  group.bytes += size
  groups.set(key, group)
}
const ranked = groups => [...groups.values()].sort((a, b) => b.bytes - a.bytes || compare(a.key, b.key))

export async function previewStorage(files, roots, root, minimumMib, activity, now = Math.floor(Date.now() / 1000)) {
  if (!Number.isInteger(minimumMib) || minimumMib < 1 || minimumMib > 0xffffffff ||
      (root !== null && !roots.includes(root))) throw 'scope'
  const scope = root === null ? roots : [root]
  const opened = new Map(activity.filter(e => e.count > 0).map(e => [e.id, e.last]))
  const folders = new Map(), kinds = new Map(), rows = [], seen = new Set()
  let bytes = 0
  for (let i = 0; i < files.length; i++) {
    if (i % 512 === 0) await yieldToSearch()
    const { id, path, size, mtime, kind, cloud, offline, atime } = files[i]
    if (cloud || offline || !Number.isSafeInteger(size) || size < 0 || !KINDS.includes(kind) ||
        !scope.some(dir => inside(path, dir)) || seen.has(path) ||
        path.slice(1).split('/').some(part => !part || part === '.' || part === '..')) continue
    seen.add(path)
    const access = [atime, opened.get(id)].filter(t => Number.isSafeInteger(t) && t > 0 && t <= now)
    rows.push({ id, path, size, kind, mtime, accessed: access.length ? Math.max(...access) : null })
    bytes += size
    add(folders, path.slice(0, path.lastIndexOf('/')) || '/', size)
    add(kinds, kind, size)
  }
  rows.sort((a, b) => b.size - a.size || compare(a.path, b.path))
  const large = rows.filter(row => row.size >= minimumMib * 1024 ** 2)
  const dated = large.filter(row => row.accessed !== null).sort((a, b) => a.accessed - b.accessed)
  return {
    roots: [...roots], files: rows.length, bytes, folders: ranked(folders), kinds: ranked(kinds),
    largest: rows.slice(0, limit), oldest: dated.slice(0, limit),
    largeFiles: large.length, unknownAccess: large.length - dated.length,
  }
}
