// The portable package has no machine-local IDs, usage statistics, recent
// files, index locations, file contents or system preferences.
import { freshPresetId, normalizeSavedSearches, SAVED_SEARCH_LIMIT } from './presets.js'
import { importedPreset, presetNameKey } from './preset-transfer.js'
import { normalizeSearchHistoryEntry, searchHistoryKey, SEARCH_HISTORY_LIMIT } from './search-history.js'
import { normalizeFavoriteGroups, sameFavoriteGroups, FAVORITES_LIMIT } from './favorites.js'
import { validFilePath } from './recent-files.js'
import { rangeField } from './collection-conditions.js'

const format = 'lumen-finder.workspace'
const keys = ['collections', 'searches', 'history', 'favorites', 'groups']
const fail = () => { throw new Error('workspace_invalid') }
const validString = s => typeof s === 'string' && !/[\0\uD800-\uDFFF]/u.test(s)
const optionalBoolean = value => value === undefined || typeof value === 'boolean'

function rule(row, search) {
  const clean = importedPreset(row, search)
  if (!clean || !validString(clean.query) || /[\r\n\0]/u.test(clean.name) ||
      (search && row.group !== undefined) || (!search && row.semantic === true)) fail()
  if (clean.group) {
    const { mode, conditions } = clean.group
    clean.group = { mode, conditions: conditions.map(({ field, min, max, value }) =>
      rangeField(field) ? { field, min, max } : { field, value }) }
  }
  if (search) {
    if (!optionalBoolean(row.pinned) || (row.pinOrder != null &&
        (!row.pinned || !Number.isSafeInteger(row.pinOrder) || row.pinOrder < 0))) fail()
    if (row.pinned) {
      clean.pinned = true
      if (row.pinOrder != null) clean.pinOrder = row.pinOrder
    }
  }
  return clean
}

function cleanWorkspace(data) {
  if (!data || keys.some(k => !Array.isArray(data[k]))) fail()
  const collections = data.collections.map(row => rule(row, false))
  const searches = normalizeSavedSearches(data.searches.map(row => rule(row, true)))
  const history = data.history.map(row => {
    const clean = normalizeSearchHistoryEntry(row)
    if (!clean || !validString(clean.query) || !optionalBoolean(row.pinned) || typeof row.semantic !== 'boolean' ||
        !Array.isArray(row.kinds) || clean.kinds.length !== row.kinds.length ||
        (row.name !== undefined && (!validString(row.name) || (row.name && !clean.name)))) fail()
    return clean
  })
  const favorites = data.favorites.slice()
  if (!favorites.every(path => validString(path) && validFilePath(path))) fail()
  const groups = normalizeFavoriteGroups(data.groups, favorites)
  if (!data.groups.every(g => Array.isArray(g?.paths)) || !sameFavoriteGroups(groups, data.groups)) fail()
  return { collections, searches, history, favorites, groups }
}

export function exportWorkspace(snapshot) {
  return JSON.stringify({ format, version: 1, ...cleanWorkspace(snapshot) }, null, 2) + '\n'
}

export function parseWorkspace(text) {
  let data
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')) } catch { fail() }
  if (data?.format !== format || data.version !== 1) fail()
  return cleanWorkspace(data)
}

export const workspaceSize = data => keys.reduce((n, k) => n + data[k].length, 0)

// Reserve original names before choosing numeric suffixes. An automatic
// rename of "A" must never steal a later, conflict-free "A (2)".
function appendRules(target, source, kind, strategy, conflicts) {
  const used = new Set(target.map(row => presetNameKey(row.name)))
  const reserved = new Set(source.map(row => presetNameKey(row.name)))
  const pinOffset = target.filter(row => row.pinned).length
  const counters = new Map()
  for (const row of source) {
    let name = presetNameKey(row.name)
    if (used.has(name)) {
      const original = name
      if (strategy === 'rename') {
        let n = counters.get(name) || 2
        do {
          const suffix = ' (' + n++ + ')'
          name = [...original].slice(0, 120 - suffix.length).join('').trimEnd() + suffix
        } while (used.has(name) || reserved.has(name))
        counters.set(original, n)
      }
      conflicts.push({ kind, name: original, renamed: strategy === 'rename' ? name : null })
      if (strategy === 'skip') continue
    }
    used.add(name)
    target.push({ ...row, name, id: freshPresetId(target, kind), ...(row.pinned && { pinOrder: pinOffset + row.pinOrder }) })
  }
}

export function workspacePlan(expected, data, strategy) {
  if (!['skip', 'rename'].includes(strategy)) fail()
  const next = structuredClone(expected), conflicts = []
  appendRules(next.collections, data.collections, 'collection', strategy, conflicts)
  appendRules(next.searches, data.searches, 'search', strategy, conflicts)
  next.searches = normalizeSavedSearches(next.searches)
  const history = new Map(next.history.map(row => [searchHistoryKey(row), row]))
  let updated = 0
  for (const entry of data.history) {
    const key = searchHistoryKey(entry), old = history.get(key)
    if (old) {
      // Preserve local names and add missing labels and pins in place.
      if ((!old.name && entry.name) || (!old.pinned && entry.pinned)) updated++
      if (!old.name && entry.name) old.name = entry.name
      if (entry.pinned) old.pinned = true
    } else {
      const row = structuredClone(entry)
      next.history.push(row)
      history.set(key, row)
    }
  }
  const pins = new Set(next.favorites)
  for (const path of data.favorites) {
    if (!pins.has(path)) { next.favorites.push(path); pins.add(path) }
  }
  const assigned = new Set(next.groups.flatMap(g => g.paths))
  for (const { name, paths } of data.groups) {
    let group = next.groups.find(g => presetNameKey(g.name) === presetNameKey(name))
    if (!group) { group = { name, paths: [] }; next.groups.push(group) }
    for (const path of paths) {
      if (!assigned.has(path)) { group.paths.push(path); assigned.add(path); updated++ }
    }
  }
  const limit = next.searches.length > Math.max(SAVED_SEARCH_LIMIT, expected.searches.length) ? 'searches'
    : next.history.length > SEARCH_HISTORY_LIMIT ? 'history' : next.favorites.length > FAVORITES_LIMIT ? 'favorites' : null
  return { expected, next, conflicts, limit, updated, added: workspaceSize(next) - workspaceSize(expected) }
}
