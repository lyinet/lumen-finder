import { validFilePath } from './recent-files.js'

export const FAVORITES_LIMIT = 100
const orderKey = 'lumen.favorites.order'

export function favoriteOrder() {
  try { if (localStorage.getItem(orderKey) === 'name') return 'name' } catch {}
  return 'added'
}

export function saveFavoriteOrder(order) {
  try { localStorage.setItem(orderKey, order); return true }
  catch { return false }
}

export function sortFavorites(paths, order, locale) {
  const files = Array.from(paths, path => ({ path }))
  if (order === 'name') {
    const names = new Intl.Collator(locale, { sensitivity: 'base', numeric: true })
    // Stable ties retain pin order, even for the same filename in different folders.
    files.sort((a, b) => names.compare(a.path.split('/').pop(), b.path.split('/').pop()))
  }
  return files
}

export function sameFavorites(a, b) {
  return a.length === b.length && a.every((path, i) => path === b[i])
}

// The stored order is pin order. Opening a file must never reorder the list.
export function normalizeFavorites(values) {
  const paths = new Set()
  if (Array.isArray(values)) {
    for (const path of values) {
      if (validFilePath(path)) paths.add(path)
      if (paths.size === FAVORITES_LIMIT) break
    }
  }
  return [...paths]
}

export function setFavorite(paths, path, pinned) {
  if (!validFilePath(path) || typeof pinned !== 'boolean') throw new Error('invalid_favorite')
  if (paths.includes(path) === pinned) return paths
  if (!pinned) return paths.filter(item => item !== path)
  if (paths.length >= FAVORITES_LIMIT) throw new Error('favorites_full')
  return [path, ...paths]
}

// Keep group membership separate from the ordered pins. A path can occur
// in only one group, and a group can outlive all its members.
export function favoriteGroupName(name) {
  if (typeof name !== 'string' || /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(name)) return ''
  return name.trim()
}

export function normalizeFavoriteGroups(values, paths) {
  const unassigned = new Set(paths), names = new Set(), groups = []
  if (!Array.isArray(values)) return groups
  for (const value of values) {
    const name = favoriteGroupName(value?.name)
    if (!name || names.has(name)) continue
    names.add(name)
    const members = Array.isArray(value.paths) ? value.paths.filter(path => unassigned.delete(path)) : []
    groups.push({ name, paths: members })
  }
  return groups
}

export function sameFavoriteGroups(a, b) {
  return a.length === b.length && a.every(({ name, paths }, i) =>
    name === b[i].name && sameFavorites(paths, b[i].paths))
}

// null denotes a new group. Names are unique within this local list.
export function saveFavoriteGroup(groups, original, input) {
  const name = favoriteGroupName(input).normalize('NFC')
  if (!name) throw new Error('invalid_group_name')
  if (groups.some(group => group.name !== original && group.name.normalize('NFC') === name)) {
    throw new Error('duplicate_group')
  }
  if (original === null) return [...groups, { name, paths: [] }]
  if (!groups.some(group => group.name === original)) throw new Error('favorites_changed')
  return groups.map(group => group.name === original ? { ...group, name } : group)
}

export function moveFavorite(groups, path, name) {
  if (name && !groups.some(group => group.name === name)) throw new Error('favorites_changed')
  return groups.map(group => {
    if (group.name === name) return group.paths.includes(path) ? group : { ...group, paths: [...group.paths, path] }
    return group.paths.includes(path) ? { ...group, paths: group.paths.filter(p => p !== path) } : group
  })
}

export function favoriteGroupFor(groups, path) {
  return groups.find(group => group.paths.includes(path))?.name ?? ''
}

// Mirror textPaths and markdownLinks. Never resolve a URL first: normalization
// would silently turn dot segments into a different, apparently valid path.
function importPath(line) {
  if (line.startsWith('/')) return line
  try {
    if (line.startsWith('"')) return JSON.parse(line)
    const link = line.match(/^- \[(?:\\.|[^\]\\])*\]\(file:\/\/(\/[^\s()?#\\]+)\)$/s)
    if (link && !/%2f/i.test(link[1])) return decodeURIComponent(link[1])
  } catch {
    // A malformed JSON string or percent escape only invalidates this line.
  }
}

// JSON may contain lone surrogates that can't be sent to Rust or re-exported.
export function validFavoriteImportPath(path) {
  return validFilePath(path) && !/[\uD800-\uDFFF]/u.test(path)
}

export function parseFavoriteImport(text) {
  const paths = []
  let skipped = 0
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    if (!line.trim()) continue
    const path = importPath(line)
    if (validFavoriteImportPath(path)) paths.push(path)
    else skipped++
  }
  return { paths, skipped }
}

// Count each distinct overflow path once, even if it occurs again later.
export function mergeFavorites(current, paths) {
  const next = [...current], seen = new Set(current)
  let skipped = 0, overLimit = 0
  for (const path of paths) {
    if (!validFilePath(path) || seen.has(path)) {
      skipped++
      continue
    }
    seen.add(path)
    if (next.length < FAVORITES_LIMIT) next.push(path)
    else overLimit++
  }
  return { paths: next, added: next.length - current.length, skipped, overLimit }
}
