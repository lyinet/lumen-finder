// Pure search-history rules shared by the UI and offline regression scripts.
// The native side applies the same validation before writing the config.

export const SEARCH_HISTORY_LIMIT = 20
const KINDS = ['document', 'pdf', 'spreadsheet', 'presentation', 'image', 'video', 'audio', 'ebook', 'design', 'archive']
const SORTS = new Set(['relevance', 'recent', 'oldest', 'largest', 'name'])

export function normalizeSearchHistoryEntry(value) {
  if (!value || typeof value.query !== 'string' || (value.kinds !== undefined && !Array.isArray(value.kinds)) || typeof value.sort !== 'string') return null
  const query = value.query.trim()
  if ([...query].length > 2000 || !SORTS.has(value.sort)) return null
  const wanted = new Set((value.kinds || []).filter(kind => typeof kind === 'string'))
  const kinds = KINDS.filter(kind => wanted.has(kind))
  const semantic = value.semantic === true
  if (!query && (!kinds.length || semantic)) return null
  return { query, kinds, sort: value.sort, semantic }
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
    out.push(entry)
    if (out.length === SEARCH_HISTORY_LIMIT) break
  }
  return out
}

export function rememberSearchHistory(values, value) {
  const current = normalizeSearchHistory(values)
  const entry = normalizeSearchHistoryEntry(value)
  if (!entry) return current
  const key = searchHistoryKey(entry)
  return [entry, ...current.filter(old => searchHistoryKey(old) !== key)].slice(0, SEARCH_HISTORY_LIMIT)
}

export function removeSearchHistory(values, value) {
  const key = searchHistoryKey(value)
  return key ? normalizeSearchHistory(values).filter(entry => searchHistoryKey(entry) !== key) : normalizeSearchHistory(values)
}
