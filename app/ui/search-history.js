// Pure search-history rules shared by the UI and offline regression scripts.
// The native side applies the same validation before writing the config.

export const SEARCH_HISTORY_LIMIT = 20
const KINDS = ['document', 'pdf', 'spreadsheet', 'presentation', 'image', 'video', 'audio', 'ebook', 'design', 'archive']
const SORTS = new Set(['relevance', 'recent', 'oldest', 'largest', 'name'])

export function searchHistoryName(input) {
  const name = typeof input === 'string' ? input.trim().normalize('NFC') : ''
  if (!name || [...name].length > 120 || /[\r\n\0\uD800-\uDFFF]/u.test(name)) throw new Error('invalid_history_name')
  return name
}

export function normalizeSearchHistoryEntry(value) {
  if (!value || typeof value.query !== 'string' || (value.kinds !== undefined && !Array.isArray(value.kinds)) || typeof value.sort !== 'string') return null
  const query = value.query.trim()
  if ([...query].length > 2000 || !SORTS.has(value.sort)) return null
  const wanted = new Set((value.kinds || []).filter(kind => typeof kind === 'string'))
  const kinds = KINDS.filter(kind => wanted.has(kind))
  const semantic = value.semantic === true
  if (!query && (!kinds.length || semantic)) return null
  const entry = { query, kinds, sort: value.sort, semantic }
  if (value.pinned === true) entry.pinned = true
  if (value.name) {
    try { entry.name = searchHistoryName(value.name) }
    catch { /* An invalid label must not discard a valid rule. */ }
  }
  return entry
}

export function searchHistoryKey(value) {
  const entry = normalizeSearchHistoryEntry(value)
  return entry && JSON.stringify([entry.query, entry.kinds, entry.sort, entry.semantic])
}

export function normalizeSearchHistory(values) {
  const out = []
  const seen = new Set()
  for (const value of Array.isArray(values) ? values : []) {
    const entry = normalizeSearchHistoryEntry(value)
    const key = entry && searchHistoryKey(entry)
    if (!key || seen.has(key)) continue
    seen.add(key)
    if (out.length === SEARCH_HISTORY_LIMIT) {
      if (!entry.pinned) continue
      const oldest = out.findLastIndex(item => !item.pinned)
      if (oldest < 0) break
      out.splice(oldest, 1)
    }
    out.push(entry)
  }
  return out
}

export function rememberSearchHistory(values, value) {
  const current = normalizeSearchHistory(values)
  const entry = normalizeSearchHistoryEntry(value)
  if (!entry) return current
  const key = searchHistoryKey(entry)
  const previous = current.find(old => searchHistoryKey(old) === key)
  return normalizeSearchHistory([previous ?? entry, ...current.filter(old => old !== previous)])
}

// The stored array is the recency order. Pinning and filtering only affect
// presentation, so an unpin never needs a guessed timestamp or old index.
export function visibleSearchHistory(rows, filter = '') {
  const text = filter.trim().normalize('NFC').toLowerCase()
  const matches = rows.filter(row => !text || [row.name, row.query].some(value =>
    value?.normalize('NFC').toLowerCase().includes(text)))
  return [...matches.filter(row => row.pinned), ...matches.filter(row => !row.pinned)]
}

export function editSearchHistory(values, expected, change) {
  const current = normalizeSearchHistory(values)
  const target = normalizeSearchHistoryEntry(expected)
  const key = searchHistoryKey(target)
  const index = current.findIndex(row => searchHistoryKey(row) === key)
  const row = current[index]
  if (!row || row.name !== target.name || row.pinned !== target.pinned) throw new Error('search_history_changed')
  if (change === null) return current.toSpliced(index, 1)
  if (typeof change.pinned === 'boolean') {
    if (change.pinned) row.pinned = true
    else delete row.pinned
  } else row.name = searchHistoryName(change.name)
  return current
}

export function removeSearchHistory(values, value) {
  return editSearchHistory(values, value, null)
}
