// Search-backed user data. Keeping the shape in one place makes the native
// bridge and browser preview agree on what survives a restart or window handoff.

import { groupIssue, KINDS } from './collection-conditions.js'
import { collectionOptions, hasResultFilters, searchCollection } from './collection-scope.js'
import { keywordRequest } from './search.js'
import { copyName } from './named-transfer.js'

// Keep in sync with SAVED_SEARCH_LIMIT in the native settings writer.
export const SAVED_SEARCH_LIMIT = 1000
export const SORTS = new Set(['relevance', 'recent', 'oldest', 'largest', 'name'])
export { KINDS }

// Old snapshots and storage events bypass the write validator. Read just the
// rule fields without generating an ID or modifying the stored preset.
export function presetFields(row, type = 'search') {
  const { query, kinds, sort, semantic, group } = row
  return {
    query: typeof query === 'string' ? query.trim() : '',
    kinds: [...new Set((Array.isArray(kinds) ? kinds : []).filter(kind => KINDS.has(kind)))],
    sort: SORTS.has(sort) ? sort : 'relevance',
    ...(type === 'collection' && group !== undefined ? { group: structuredClone(group) } : {}),
    ...(type === 'collection' && collectionOptions(row)),
    semantic: type !== 'collection' && semantic === true,
  }
}

// Check after normalization so removing the last obsolete filter never
// turns a keyword rule into a search over the entire index.
export function hasPresetConditions({ query, kinds, semantic, group, scope }) {
  return !!query || (!semantic && (kinds.length > 0 || !!group?.conditions?.length || hasResultFilters(scope)))
}

function newPresetId(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}`
}

export function presetInput(row = {}, prefix = 'preset') {
  const { id = '', name = '', query } = row
  const cleanName = String(name ?? '').trim()
  const fields = presetFields({ ...row, query: String(query ?? '') }, prefix)
  if (!cleanName || [...cleanName].length > 120 || [...fields.query].length > 2000 ||
      groupIssue(fields.group) || !hasPresetConditions(fields)) throw new Error('invalid_preset')
  return {
    id: String(id || newPresetId(prefix)),
    name: cleanName,
    ...fields,
  }
}

// Called under the preview's saved-search lock, after checking the original row.
export function savedSearchCopy(stored, source, suffix) {
  const name = copyName(stored, source.name, suffix)
  const { query, kinds, sort, semantic } = source
  return { id: freshSavedSearchId(stored), name, query, kinds: structuredClone(kinds), sort, semantic }
}

export function freshSavedSearchId(stored) {
  return freshPresetId(stored, 'search')
}

export function freshPresetId(stored, prefix) {
  const seed = newPresetId(prefix)
  let id = seed
  for (let n = 2; stored.some(row => row?.id === id); n++) id = `${seed}-${n}`
  return id
}

export function presetRequest(preset, limit = 300, offset = 0) {
  const { query, kinds, sort, group, scope } = presetFields(preset, 'collection')
  return keywordRequest(query, limit, { ...scope, kinds, sort, group, offset })
}

// Never drop an unknown filter and silently search a broader set of files.
export function validCollectionRule(row) {
  try {
    if (row.semantic || (row.kinds != null && (!Array.isArray(row.kinds) ||
        row.kinds.some(kind => !KINDS.has(kind))))) return false
    const fields = presetFields(row, 'collection')
    return hasPresetConditions(fields) && !groupIssue(fields.group)
  } catch { return false }
}

export async function collectionCards(api, presets) {
  const results = presets.map(() => null), batch = [], slots = [], scoped = []
  presets.forEach((row, i) => {
    if (!validCollectionRule(row)) return
    if (hasResultFilters(row.scope)) return scoped.push(i)
    const { sort, limit, offset, ...request } = presetRequest(row)
    slots.push(i)
    batch.push(request)
  })
  // Ordinary rules share a single index snapshot. Result filters are extra
  // search arguments, so ask the search engine for one row and its full total.
  if (batch.length) {
    const summaries = await api.collectionSummaries(batch).catch(() => [])
    slots.forEach((slot, i) => { results[slot] = summaries[i] ?? null })
  }
  for (const i of scoped) {
    const row = presets[i]
    try {
      const page = await searchCollection(api, presetRequest({ ...row, sort: 'recent' }, 1), row.scope)
      results[i] = { total: page.total, latest: page.hits[0]?.mtime ?? 0 }
    } catch { /* Keep unavailable counts distinct from zero. */ }
  }
  return results
}

// Normalize legacy pinned rows without changing the unpinned storage order.
// Stable ties preserve the order used before pinOrder was introduced.
export function normalizeSavedSearches(searches) {
  if (!Array.isArray(searches)) return []
  const pinned = searches.map((search, index) => ({ search, index }))
    .filter(({ search }) => search?.pinned === true)
    .sort((a, b) => (a.search.pinOrder ?? Infinity) - (b.search.pinOrder ?? Infinity) || a.index - b.index)
  const ranks = new Map(pinned.map(({ index }, rank) => [index, rank]))
  return searches.map((search, index) => {
    if (search?.pinned === true) return { ...search, pinOrder: ranks.get(index) }
    if (!Object.hasOwn(search || {}, 'pinOrder')) return search
    const next = { ...search }
    delete next.pinOrder
    return next
  })
}

// Missing usage is zero. Leave legacy storage untouched until a search runs.
export function savedSearchUsage({ lastUsedAt, useCount }) {
  return {
    lastUsedAt: Number.isSafeInteger(lastUsedAt) && lastUsedAt > 0 && lastUsedAt <= 8.64e15 ? lastUsedAt : 0,
    useCount: Number.isSafeInteger(useCount) && useCount > 0 ? useCount : 0,
  }
}

export const SAVED_SEARCH_USAGE_FILTERS = new Set(['all', 'unused', 'light', 'frequent'])

export function savedSearchUsageCounts(searches) {
  const counts = { all: 0, unused: 0, light: 0, frequent: 0 }
  for (const search of searches) {
    const count = savedSearchUsage(search).useCount
    counts.all++
    counts[count === 0 ? 'unused' : count <= 5 ? 'light' : 'frequent']++
  }
  return counts
}

function matchesSavedSearchUsage(search, filter) {
  if (!SAVED_SEARCH_USAGE_FILTERS.has(filter) || filter === 'all') return true
  const count = savedSearchUsage(search).useCount
  return filter === 'unused' ? count === 0 : filter === 'light' ? count >= 1 && count <= 5 : count >= 6
}

// Use local calendar boundaries like file collections. A week can cross into
// the previous month, and a day need not be exactly 24 hours long.
function savedSearchLastUsedRanges(now) {
  const date = new Date(now)
  const year = date.getFullYear(), month = date.getMonth(), day = date.getDate()
  const monday = day - (date.getDay() + 6) % 7
  const since = start => time => time > 0 && time >= start && time <= now
  return new Map([
    ['today', since(new Date(year, month, day).getTime())],
    ['week', since(new Date(year, month, monday).getTime())],
    ['month', since(new Date(year, month, 1).getTime())],
    ['never', time => time === 0],
  ])
}

export function savedSearchLastUsedCounts(searches, now = Date.now()) {
  const ranges = savedSearchLastUsedRanges(now)
  const counts = { all: searches.length, today: 0, week: 0, month: 0, never: 0 }
  for (const search of searches) {
    const { lastUsedAt } = savedSearchUsage(search)
    for (const [key, matches] of ranges) {
      if (matches(lastUsedAt)) counts[key]++
    }
  }
  return counts
}

// Stable sorts leave ties in storage order, independent of pins and previous views.
export function orderedSavedSearches(searches, order = 'original') {
  if (order === 'recent' || order === 'most') {
    return searches.map(row => ({ row, ...savedSearchUsage(row) }))
      .sort((a, b) => (order === 'most' ? b.useCount - a.useCount : 0) || b.lastUsedAt - a.lastUsedAt)
      .map(entry => entry.row)
  }
  if (!searches.some(s => s.pinned === true)) return searches
  const pinned = searches.filter(s => s.pinned === true)
    .sort((a, b) => (a.pinOrder ?? Infinity) - (b.pinOrder ?? Infinity))
  return pinned.concat(searches.filter(s => s.pinned !== true))
}

// Display-only filtering keeps storage order, pin ranks and usage metadata intact.
function savedSearchFilterKey(text) {
  return String(text ?? '').trim().normalize('NFC').toLowerCase()
}
export { savedSearchFilterKey as savedSearchNameKey }

export function filterSavedSearches(searches, {
  name = '', query = '', pinnedOnly = false, usage = 'all', lastUsed = 'all',
} = {}, now = Date.now()) {
  const nameKey = savedSearchFilterKey(name)
  const queryKey = savedSearchFilterKey(query)
  const inRange = lastUsed !== 'all' && savedSearchLastUsedRanges(now).get(lastUsed)
  return searches.filter(search =>
    (!pinnedOnly || search?.pinned === true) &&
    (!nameKey || savedSearchFilterKey(search?.name).includes(nameKey)) &&
    (!queryKey || (typeof search?.query === 'string' && savedSearchFilterKey(search.query).includes(queryKey))) &&
    matchesSavedSearchUsage(search, usage) &&
    (!inRange || inRange(savedSearchUsage(search).lastUsedAt)))
}

// Assign digits before usage sorting so running a search never changes its key.
export function savedSearchShortcuts(pinnedFirst) {
  return pinnedFirst.slice(0, 9).filter(row => row.pinned === true)
}

// Match the rule and pin state like the native config lock. Another
// window running this same rule does not make the caller's snapshot stale.
export function sameSearch(a, b) {
  return (a.pinned === true) === (b.pinned === true) &&
    (a.pinOrder ?? null) === (b.pinOrder ?? null) && sameSearchRule(a, b)
}

export function sameSearchRule(a, b) {
  return a.id === b.id && a.name === b.name && a.query === b.query &&
    a.sort === b.sort && a.semantic === b.semantic && JSON.stringify(a.scope) === JSON.stringify(b.scope) &&
    JSON.stringify(a.group) === JSON.stringify(b.group) &&
    (a.kinds === b.kinds || (Array.isArray(a.kinds) && Array.isArray(b.kinds) &&
      a.kinds.length === b.kinds.length && a.kinds.every((kind, i) => kind === b.kinds[i])))
}

// A usage-only change must still repaint the displayed statistics.
export function sameSavedRow(a, b) {
  return a.useCount === b.useCount && a.lastUsedAt === b.lastUsedAt && sameSearch(a, b)
}

// Single edits keep the other buttons, focus and scroll in place. A bulk
// change or a transition to/from the empty state uses the normal full render.
export function updateSavedRows(list, before, after, html, bind, empty) {
  if (before.length && after.length && list.children.length === before.length) {
    let start = 0, oldEnd = before.length, newEnd = after.length
    while (start < oldEnd && start < newEnd && sameSavedRow(before[start], after[start])) start++
    while (oldEnd > start && newEnd > start && sameSavedRow(before[oldEnd - 1], after[newEnd - 1])) {
      oldEnd--
      newEnd--
    }
    if (oldEnd - start <= 1 && newEnd - start <= 1) {
      if (oldEnd > start) list.children[start].remove()
      if (newEnd > start) {
        const next = list.children[start]
        if (next) next.insertAdjacentHTML('beforebegin', html(after[start], start))
        else list.insertAdjacentHTML('beforeend', html(after[start], start))
        bind(list.children[start].querySelector('[data-a="delete"]'), start)
      }
      return
    }
  }
  list.innerHTML = after.length ? after.map(html).join('') : empty
  list.querySelectorAll('[data-a="delete"]').forEach(bind)
}

// Writes return the normalized list. Only other windows need to fetch it.
// A slow read must never replace a newer response for the same list.
export function presetLists(api, state, changed) {
  const revisions = { savedSearches: 0, userCollections: 0 }
  const applied = { ...revisions }
  async function apply(key, pending, openId) {
    const revision = ++revisions[key]
    const result = await pending
    if (revision >= applied[key]) {
      applied[key] = revision
      const previous = state[key]
      const values = result?.searches ?? result
      state[key] = Array.isArray(values) ? values : []
      changed(key, openId, previous)
    }
    // Even when a newer list won the race, the caller needs its own outcome.
    return result?.status
  }
  const savedWrites = new Set()
  function saved(pending) {
    const write = apply('savedSearches', pending)
    savedWrites.add(write)
    return write.finally(() => savedWrites.delete(write))
  }
  async function savedBatch(pending) {
    // Local IPC calls can acquire the config lock in a different order from
    // dispatch. If writes overlap, neither reply alone proves which ran last.
    const overlapped = savedWrites.size > 0
    const write = saved(pending)
    const revision = revisions.savedSearches
    try {
      await write
      if (overlapped || revisions.savedSearches !== revision) {
        await refresh({ kind: 'saved_searches' })
      }
    } catch {
      // A rejected write still throws. If only the display or refresh failed,
      // preserve the committed outcome so the user won't repeat the action.
      const result = await pending
      return { ...result, refreshFailed: true }
    }
    return pending
  }
  const collectionWrites = new Set()
  function collections(pending, openId) {
    const write = apply('userCollections', pending, openId)
    collectionWrites.add(write)
    return write.finally(() => collectionWrites.delete(write))
  }
  async function refresh(event) {
    if (event?.local) return
    if (event?.kind !== 'user_collections') {
      // A pin notification may arrive before a local rename or delete
      // commits. Reading now would give the old row a newer revision.
      // Iterate the live set so edits started while waiting also finish.
      // The caller handles write failures. Still fetch the remote change.
      for (const write of savedWrites) await write.catch(() => {})
      await apply('savedSearches', api.savedSearches())
    }
    if (event?.kind !== 'saved_searches') {
      // Do not give a pre-delete snapshot a newer revision than the write.
      for (const write of collectionWrites) await write.catch(() => {})
      await apply('userCollections', api.userCollections())
    }
  }
  async function initialize(snapshot) {
    // The initial native snapshot already carries both lists. Ignore fields
    // superseded by notifications received while the snapshot was in flight.
    const before = { ...revisions }
    const snap = await snapshot
    if (before.savedSearches === revisions.savedSearches) {
      await apply('savedSearches', snap.config.saved_searches ?? api.savedSearches())
    }
    if (before.userCollections === revisions.userCollections) {
      await apply('userCollections', snap.config.user_collections ?? api.userCollections())
    }
    return snap
  }
  return { saved, savedBatch, collections, refresh, initialize }
}
