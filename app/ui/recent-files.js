// File opens only. Use exact paths, including spaces and case, and Unix ms.
export const RECENT_FILES_LIMIT = 50
export const recentOpenedPeriods = ['today', 'last_7_days', 'last_30_days', 'older']
export const recentOpenCountPeriods = ['once', 'two_to_four', 'five_plus']
const MAX_COUNT = 0xffffffff

export function validFilePath(path) {
  return typeof path === 'string' && path.startsWith('/') && !path.includes('\0')
    && path.slice(1).split('/').every(part => part && part !== '.' && part !== '..')
}

// Keep the exact parent, including case, whitespace and Unicode spelling.
export function recentFileFolder(path) {
  return path.slice(0, path.lastIndexOf('/')) || '/'
}

export function recentNameLengthBand(path) {
  // Iterate the original basename by Unicode code point, including the extension.
  // Case folding and normalization for duplicate detection can change its length.
  const length = [...path.slice(path.lastIndexOf('/') + 1)].length
  return length <= 8 ? 'short' : length <= 20 ? 'medium' : 'long'
}

export function recentNameInitial(path) {
  // Test the original basename before folding. Characters like ſ and ı
  // would otherwise become ASCII letters when uppercased.
  const first = path.charAt(path.lastIndexOf('/') + 1)
  if (/[A-Fa-f]/.test(first)) return 'a_f'
  if (/[G-Lg-l]/.test(first)) return 'g_l'
  if (/[M-Rm-r]/.test(first)) return 'm_r'
  if (/[S-Zs-z]/.test(first)) return 's_z'
  return /[0-9]/.test(first) ? 'digit' : 'other'
}

function recentNameKey(path) {
  // Lowercase first so ẞ and ß agree, then uppercase to unify ß/SS and ς/σ.
  // Keep dotless ı distinct from i. Decompose before casing and recompose the key.
  const name = path.slice(path.lastIndexOf('/') + 1).normalize('NFD').toLowerCase()
  return name.replace(/[^\u0131]+/gu, part => part.toUpperCase()).normalize('NFC')
}

// Classify before search so a folder filter can reveal just one member of a
// same-name pair. Fold only the filename, never the path used for actions.
export function repeatedRecentPaths(history) {
  const first = new Map(), repeated = new Set()
  for (const { path } of history) {
    const name = recentNameKey(path)
    const original = first.get(name)
    if (original === undefined) first.set(name, path)
    else if (original !== path) {
      repeated.add(original)
      repeated.add(path)
    }
  }
  return repeated
}

function valid({ path, openCount, lastOpened }) {
  return validFilePath(path)
    && Number.isInteger(openCount) && openCount > 0 && openCount <= MAX_COUNT
    && Number.isInteger(lastOpened) && lastOpened > 0 && lastOpened <= 8_640_000_000_000_000
}

// Keep the history array chronological. Stable ties retain the order of
// legacy pins and a new pin without a position joins the end.
export function orderedRecentPins(files) {
  return files.filter(f => f.pinned).sort((a, b) =>
    (a.pinOrder ?? RECENT_FILES_LIMIT) - (b.pinOrder ?? RECENT_FILES_LIMIT))
}

// Keep pinned rows ahead of the current sort. The caller still owns the
// visible filter snapshot, so this function never mutates the input array.
export function recentPinsFirst(files) {
  return [...orderedRecentPins(files), ...files.filter(file => !file.pinned)]
}

// Renumber the full history in place, preserving any display metadata.
export function reindexRecentPins(files) {
  orderedRecentPins(files).forEach((file, index) => { file.pinOrder = index })
  return files
}

export function normalizeRecentFiles(values) {
  if (!Array.isArray(values)) return []
  const sorted = values.filter(item => item && !Array.isArray(item) && valid(item))
    .sort((a, b) => b.lastOpened - a.lastOpened)
  const unique = new Map()
  for (const { path, openCount, lastOpened, pinned, pinOrder } of sorted) {
    if (unique.has(path)) continue
    const file = { path, openCount, lastOpened }
    if (pinned === true) {
      file.pinned = true
      if (Number.isInteger(pinOrder) && pinOrder >= 0 && pinOrder < RECENT_FILES_LIMIT) file.pinOrder = pinOrder
    }
    unique.set(path, file)
    if (unique.size === RECENT_FILES_LIMIT) break
  }
  return reindexRecentPins([...unique.values()])
}

export function recordRecentFile(values, path, lastOpened = Date.now()) {
  const files = normalizeRecentFiles(values)
  const previous = files.find(file => file.path === path)
  const openCount = Math.min(MAX_COUNT, (previous?.openCount ?? 0) + 1)
  const entry = { path, openCount, lastOpened }
  if (previous?.pinned) {
    entry.pinned = true
    entry.pinOrder = previous.pinOrder
  }
  if (!valid(entry)) return files
  return normalizeRecentFiles([entry, ...files.filter(file => file.path !== path)])
}

export function removeRecentFile(values, path) {
  return reindexRecentPins(normalizeRecentFiles(values).filter(file => file.path !== path))
}

export function sortRecentFiles(values, order, options) {
  return sortRecentMatches(normalizeRecentFiles(values), order, options)
}

// Use local calendar boundaries so the ranges remain meaningful across DST
// changes and match the date headings in the full list. Each recent range
// includes today and the preceding local calendar dates.
export function recentOpenedStart(period, now = new Date()) {
  const days = period === 'today' ? 0 : period === 'last_7_days' ? 6 : period === 'last_30_days' ? 29 : null
  return days === null ? null : new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime()
}

export function recentOpenedMatches(lastOpened, period, now = new Date()) {
  if (period === 'all') return true
  const time = Number(lastOpened)
  const start = recentOpenedStart(period === 'older' ? 'last_30_days' : period, now)
  if (!Number.isFinite(time) || start === null) return false
  return period === 'older' ? time < recentOpenedStart('last_30_days', now) : time >= start
}

// Cleanup covers the entire history, independently of the visible filters.
// A directory boundary keeps /Team separate from /Teamwork and /team.
export function recentCleanupFolders(rows) {
  const folders = new Set()
  for (const { path } of rows) {
    let folder = recentFileFolder(path)
    if (folder === '/') folders.add(folder)
    while (folder !== '/') {
      folders.add(folder)
      folder = recentFileFolder(folder)
    }
  }
  return [...folders].sort()
}

export function recentCleanupPlan(rows, scope, now = new Date()) {
  const cutoff = scope === 'before7' ? recentOpenedStart('last_7_days', now)
    : scope === 'before30' ? recentOpenedStart('last_30_days', now) : null
  const prefix = scope === '/' ? '/' : validFilePath(scope) ? scope + '/' : null
  let count = 0, pins = 0
  const kept = rows.filter(row => {
    const remove = scope === 'all' || (prefix ? row.path.startsWith(prefix) : cutoff !== null && row.lastOpened < cutoff)
    if (!remove) return true
    count++
    if (row.pinned) pins++
    return false
  })
  return { count, pins, kept: normalizeRecentFiles(kept) }
}

export function sameRecentFiles(rows, expected) {
  return rows.length === expected.length && rows.every((row, i) => {
    const other = expected[i]
    return row.path === other.path && row.openCount === other.openCount && row.lastOpened === other.lastOpened &&
      !!row.pinned === !!other.pinned && (row.pinOrder ?? null) === (other.pinOrder ?? null)
  })
}

export function recentOpenCountMatches(openCount, period) {
  if (period === 'all') return true
  const count = Number(openCount)
  if (!Number.isInteger(count) || count < 1) return false
  return period === 'once' ? count === 1
    : period === 'two_to_four' ? count >= 2 && count <= 4
      : period === 'five_plus' ? count >= 5 : false
}

// Unknown sizes sort below zero-byte files.
export function recentFileSize(metadata, path) {
  const size = metadata?.get(path)?.size
  return Number.isFinite(size) && size >= 0 ? size : -1
}

// Filter the capped, chronological history first. Stable ties then retain
// recency, and optional section boundaries stay attached to the visible rows.
export function sortRecentMatches(files, order, { locale, metadata, headings, pinnedFirst = false } = {}) {
  let compare
  if (order === 'name') {
    const names = new Intl.Collator(locale, { sensitivity: 'base', numeric: true })
    const name = path => path.slice(path.lastIndexOf('/') + 1)
    compare = (a, b) => names.compare(name(a.path), name(b.path))
  } else if (order === 'size') {
    compare = (a, b) => recentFileSize(metadata, b.path) - recentFileSize(metadata, a.path)
  } else if (order === 'frequent') {
    compare = (a, b) => b.openCount - a.openCount
  } else return pinnedFirst ? recentPinsFirst(files) : files

  const sort = values => [...values].sort(compare)
  const sortWithPins = values => {
    if (!pinnedFirst) return sort(values)
    return [...values.filter(file => file.pinned), ...sort(values.filter(file => !file.pinned))]
  }
  if (!headings) return sortWithPins(files)
  const sorted = []
  for (const [start, { count }] of headings) {
    sorted.push(...sortWithPins(files.slice(start, start + count)))
  }
  return sorted
}

// Pass chronological rows. Key headings by the first row's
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
