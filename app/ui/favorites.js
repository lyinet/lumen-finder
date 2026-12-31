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
