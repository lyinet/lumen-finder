import { freshSavedSearchId, presetFields, SAVED_SEARCH_LIMIT } from './presets.js'
import { importedPreset, presetNameKey } from './preset-transfer.js'

export const SAVED_SEARCH_FORMAT = 'lumen-finder.saved-searches'
export const SAVED_SEARCH_VERSION = 1

export function savedSearchExport(searches) {
  return JSON.stringify({
    format: SAVED_SEARCH_FORMAT,
    version: SAVED_SEARCH_VERSION,
    searches: searches.map(search => ({
      name: search.name, ...presetFields(search), pinned: search.pinned === true,
    })),
  }, null, 2) + '\n'
}

function importedSearch(value) {
  if (value?.pinned !== undefined && typeof value.pinned !== 'boolean') return
  return importedPreset(value, true)
}

// Decode the entire envelope before offering any rows to the writer. Older
// backups may be bare arrays or use the config's saved_searches key.
export function parseSavedSearchImport(text) {
  const result = { searches: [], invalid: 0, error: null }
  let data
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')) }
  catch { return { ...result, error: 'invalid_json' } }
  if (Array.isArray(data)) data = { searches: data }
  const legacy = data?.version === undefined || data.version === 0
  if (!data || typeof data !== 'object' ||
      (!legacy && data.version !== SAVED_SEARCH_VERSION) ||
      (data.format !== SAVED_SEARCH_FORMAT && (!legacy || data.format !== undefined))) {
    return { ...result, error: 'invalid_format' }
  }
  const keys = ['searches', 'saved_searches', 'savedSearches'].filter(key => Object.hasOwn(data, key))
  if (keys.length !== 1 || (!legacy && keys[0] !== 'searches') || !Array.isArray(data[keys[0]])) {
    return { ...result, error: 'invalid_format' }
  }
  for (const row of data[keys[0]]) {
    const value = legacy && row && typeof row === 'object' && !Array.isArray(row)
      ? { query: '', kinds: [], sort: 'relevance', semantic: false, ...row } : row
    const fields = importedSearch(value)
    if (!fields) result.invalid++
    else result.searches.push(fields)
  }
  return result
}

// Called inside editSavedSearches. A retry must recompute names, free slots
// and counts from the same raw list, including any hidden legacy records.
export function appendSavedSearches(stored, searches) {
  const next = [...stored]
  const names = new Set(stored.filter(row => typeof row?.name === 'string').map(row => presetNameKey(row.name)))
  let invalid = 0, overLimit = 0
  for (const row of searches) {
    const fields = importedSearch(row)
    if (!fields) { invalid++; continue }
    if (next.length >= SAVED_SEARCH_LIMIT) { overLimit++; continue }
    let name = fields.name
    for (let number = 2; names.has(presetNameKey(name)); number++) {
      const tail = ` (${number})`
      name = [...fields.name].slice(0, 120 - tail.length).join('').trimEnd() + tail
    }
    names.add(presetNameKey(name))
    next.push({ id: freshSavedSearchId(next), ...fields, name })
  }
  return { next, added: next.length - stored.length, invalid, overLimit }
}
