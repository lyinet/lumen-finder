// File opens only. Use exact paths, including spaces and case, and Unix ms.
export const RECENT_FILES_LIMIT = 50
const MAX_COUNT = 0xffffffff

export function validFilePath(path) {
  return typeof path === 'string' && path.startsWith('/') && !path.includes('\0')
    && path.slice(1).split('/').every(part => part && part !== '.' && part !== '..')
}

function valid({ path, openCount, lastOpened }) {
  return validFilePath(path)
    && Number.isInteger(openCount) && openCount > 0 && openCount <= MAX_COUNT
    && Number.isInteger(lastOpened) && lastOpened > 0 && lastOpened <= 8_640_000_000_000_000
}

export function normalizeRecentFiles(values) {
  if (!Array.isArray(values)) return []
  const sorted = values.filter(item => item && !Array.isArray(item) && valid(item))
    .sort((a, b) => b.lastOpened - a.lastOpened)
  const unique = new Map()
  for (const { path, openCount, lastOpened, pinned } of sorted) {
    if (unique.has(path)) continue
    const file = { path, openCount, lastOpened }
    if (pinned === true) file.pinned = true
    unique.set(path, file)
    if (unique.size === RECENT_FILES_LIMIT) break
  }
  return [...unique.values()]
}

export function recordRecentFile(values, path, lastOpened = Date.now()) {
  const files = normalizeRecentFiles(values)
  const previous = files.find(file => file.path === path)
  const openCount = Math.min(MAX_COUNT, (previous?.openCount ?? 0) + 1)
  const entry = { path, openCount, lastOpened }
  if (previous?.pinned) entry.pinned = true
  if (!valid(entry)) return files
  return normalizeRecentFiles([entry, ...files.filter(file => file.path !== path)])
}

export function removeRecentFile(values, path) {
  return normalizeRecentFiles(values).filter(file => file.path !== path)
}

export function sortRecentFiles(values, order) {
  const files = normalizeRecentFiles(values)
  // Stable ties use the more recent open first. Always cap by recency.
  return order === 'frequent' ? files.sort((a, b) => b.openCount - a.openCount) : files
}

// Each section is newest first. Key headings by the first row's
// index so open, favorite, remove and focus still use the original row indices.
export function recentFileHeadings(files, now = new Date(), { includeWeek = true, pinnedFirst = false } = {}) {
  // Count local calendar days, including today, even across 23/25-hour days.
  const midnight = daysAgo => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime()
  const today = midnight(0), yesterday = midnight(1), week = midnight(6)
  const headings = new Map()
  let heading
  for (const [i, { lastOpened, pinned }] of files.entries()) {
    const period = pinnedFirst && pinned ? 'pinned'
      : lastOpened >= today ? 'today' : lastOpened >= yesterday ? 'yesterday'
      : includeWeek && lastOpened >= week ? 'week' : 'earlier'
    if (heading?.period !== period) {
      heading = { period, count: 0 }
      headings.set(i, heading)
    }
    heading.count++
  }
  return headings
}
