import { validFilePath } from './recent-files.js'

export const FAVORITES_LIMIT = 100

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

export function parseFavoriteImport(text) {
  const paths = []
  let skipped = 0
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    if (!line.trim()) continue
    const path = importPath(line)
    // JSON may contain lone surrogates that can't be sent to Rust or re-exported.
    if (validFilePath(path) && !/[\uD800-\uDFFF]/u.test(path)) paths.push(path)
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
