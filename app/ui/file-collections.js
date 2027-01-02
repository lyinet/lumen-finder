import { favoriteGroupFor } from './favorites.js'
import { copyName } from './named-transfer.js'
import { fileExtension, fileType, fileTypes } from './file-types.js'
import {
  recentFileFolder, recentNameInitial, recentNameLengthBand,
  recentOpenCountMatches, recentOpenCountPeriods, recentOpenedMatches, recentOpenedPeriods,
} from './recent-files.js'

export { fileTypes }
export const availabilityStates = ['present', 'missing', 'offline', 'unknown']
export const modifiedPeriods = ['today', 'week', 'month', 'earlier']
export const megabyte = 1024 ** 2
export const largeBytes = 100 * megabyte
export const sizeFacets = ['under_1mb', 'one_to_10mb', 'ten_to_100mb', 'over_100mb']

// Keep `large` in the accepted values for saved collections created before
// the size ranges were added. It retains its old >= 100 MiB meaning and is
// only rendered when such a legacy collection is open.
export const facets = { kind: fileTypes, modified: modifiedPeriods, size: [...sizeFacets, 'large'] }
export const emptyFacets = { kind: 'all', modified: 'all', size: 'all' }
export const needsMetadata = rule => rule.modified !== 'all' || rule.size !== 'all'

function sizeMatches(size) {
  if (!Number.isFinite(size) || size < 0) return {}
  return {
    under_1mb: size < megabyte,
    one_to_10mb: size >= megabyte && size <= 10 * megabyte,
    ten_to_100mb: size > 10 * megabyte && size <= largeBytes,
    over_100mb: size > largeBytes,
    // Compatibility for collections saved before the four ranges existed.
    large: size >= largeBytes,
  }
}

const validText = value => typeof value === 'string' && !/[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(value)
const validName = value => validText(value) && !!value && value.trim() === value

// Preserve null (all pins) vs '' (ungrouped). Do not discard a group when
// it disappears: a missing group must match zero pins, never every pin.
export function normalizeFileCollections(values) {
  const rules = [], ids = new Set(), names = new Set()
  if (!Array.isArray(values)) return rules
  for (const value of values) {
    const { id, name, kind, modified, size, query, group, favorites } = value ?? {}
    if (!validName(id) || !validName(name) || name !== name.normalize('NFC') ||
        ids.has(id) || names.has(name) || typeof favorites !== 'boolean' ||
        typeof query !== 'string' || /[\r\n\0\uD800-\uDFFF]/u.test(query) ||
        !(group === null || group === '' || validName(group)) ||
        !Object.entries(facets).every(([key, options]) => value[key] === 'all' || options.includes(value[key]))) continue
    ids.add(id)
    names.add(name)
    rules.push({ id, name, kind, modified, size, query, group, favorites })
  }
  return rules
}

export function sameFileCollections(a, b) {
  return a.length === b.length && a.every((rule, i) =>
    ['id', 'name', 'kind', 'modified', 'size', 'query', 'group', 'favorites'].every(key => rule[key] === b[i][key]))
}

export function saveFileCollection(rules, rule, input) {
  const name = validText(input) ? input.trim().normalize('NFC') : ''
  if (!name) throw new Error('invalid_collection_name')
  if (rules.some(item => item.id !== rule.id && item.name === name)) throw new Error('duplicate_collection')
  if (rule.id) {
    if (!rules.some(item => item.id === rule.id)) throw new Error('file_collections_changed')
    return rules.map(item => item.id === rule.id ? { ...item, name } : item)
  }
  const seed = globalThis.crypto?.randomUUID?.() ?? `files-${Date.now()}-${Math.random().toString(36).slice(2)}`
  let id = seed
  for (let n = 2; rules.some(item => item.id === id); n++) id = `${seed}-${n}`
  return [...rules, { ...rule, id, name }]
}

export function duplicateFileCollection(rules, rule, suffix) {
  const source = rules.find(item => item.id === rule.id)
  if (!source) throw new Error('file_collections_changed')
  const name = copyName(rules, source.name, suffix, Infinity)
  return saveFileCollection(rules, { ...structuredClone(source), id: undefined }, name)
}

// Saved rules always search the full path. The recent dialog can narrow the
// search to the last component or its directory, including the final slash.
export function filterFileList(files, rule, groups, scope = 'all') {
  const query = rule.query.normalize('NFC').toLowerCase()
  return files.filter(({ path }) => {
    if (groups && rule.group !== null && favoriteGroupFor(groups, path) !== rule.group) return false
    if (!query) return true
    const text = scope === 'name' ? path.slice(path.lastIndexOf('/') + 1)
      : scope === 'folder' ? path.slice(0, path.lastIndexOf('/') + 1) : path
    return text.normalize('NFC').toLowerCase().includes(query)
  })
}

// Only these options can still gain rows when sizes and dates arrive.
function countNameOption(counts, candidates, option, matchesRule) {
  candidates.add('all')
  candidates.add(option)
  if (matchesRule) {
    counts.all++
    counts[option]++
  }
}

// Count each option with the other facets applied. The filters after `now`
// belong to the open recent-files dialog, never to a saved collection rule.
export function collectFiles(
  files, metadata, rule, now = new Date(), extension, recentPeriod = 'all', openCountPeriod = 'all', folder,
  availability = 'all', pathStates, nameFilter,
) {
  const counts = Object.fromEntries([...fileTypes, ...modifiedPeriods, ...sizeFacets, 'large'].map(key => [key, 0]))
  const recentCounts = Object.fromEntries(['all', ...recentOpenedPeriods].map(key => [key, 0]))
  const openCounts = Object.fromEntries(['all', ...recentOpenCountPeriods].map(key => [key, 0]))
  const availabilityCounts = Object.fromEntries(['all', ...availabilityStates].map(key => [key, 0]))
  const nameCounts = { all: 0, repeated: 0, unique: 0 }
  const lengthCounts = { all: 0, short: 0, medium: 0, long: 0 }
  const initialCounts = { all: 0, a_f: 0, g_l: 0, m_r: 0, s_z: 0, digit: 0, other: 0 }
  const nameCandidates = new Set(), lengthCandidates = new Set(), initialCandidates = new Set()
  const extensions = new Map(), folderCounts = new Map()
  counts.kind = counts.modified = counts.size = 0
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const week = new Date(today)
  week.setDate(week.getDate() - (today.getDay() + 6) % 7)
  const month = new Date(now.getFullYear(), now.getMonth(), 1)
  let unavailable = 0
  const matches = files.filter(({ path, lastOpened, openCount }) => {
    const kind = fileType(path), periods = []
    const { size, mtime } = metadata.get(path) ?? {}
    const recentMatch = recentOpenedMatches(lastOpened, recentPeriod, now)
    const openCountMatch = recentOpenCountMatches(openCount, openCountPeriod)
    const extensionMatch = extension === undefined || extension === 'all' || fileExtension(path) === extension
    const dated = Number.isFinite(mtime) && Math.abs(mtime) <= 8.64e12
    const sized = Number.isFinite(size) && size >= 0
    const sizeMatchesForFile = sizeMatches(size)
    // Both bridges report modification time in Unix seconds. Recent-file
    // lastOpened is an unrelated timestamp in milliseconds.
    const time = mtime * 1000
    if (dated && time <= now) {
      if (time >= today) periods.push('today')
      if (time >= week) periods.push('week')
      periods.push(time >= month ? 'month' : 'earlier')
    }
    const typeMatch = rule.kind === 'all' || rule.kind === kind
    const dateMatch = rule.modified === 'all' || periods.includes(rule.modified)
    const sizeMatch = rule.size === 'all' || sizeMatchesForFile[rule.size] === true
    const matchesWithoutMetadata = typeMatch && recentMatch && openCountMatch && extensionMatch
    const matchesRule = matchesWithoutMetadata && dateMatch && sizeMatch
    const parent = folder === undefined ? null : recentFileFolder(path)
    const folderMatch = folder === undefined || folder === 'all' || folder === parent
    const state = pathStates?.get(path)
    const availabilityMatch = availability === 'all' || availability === state
    if (nameFilter) {
      const { lengthBand = 'all', initial = 'all' } = nameFilter
      const frequency = nameFilter.repeated.has(path) ? 'repeated' : 'unique'
      const band = recentNameLengthBand(path)
      const first = recentNameInitial(path)
      const frequencyMatch = nameFilter.value === 'all' || nameFilter.value === frequency
      const lengthMatch = lengthBand === 'all' || lengthBand === band
      const initialMatch = initial === 'all' || initial === first
      // Each filename facet ignores only its own selection when counting.
      if (matchesWithoutMetadata && folderMatch && availabilityMatch) {
        if (lengthMatch && initialMatch) countNameOption(nameCounts, nameCandidates, frequency, matchesRule)
        if (frequencyMatch && initialMatch) countNameOption(lengthCounts, lengthCandidates, band, matchesRule)
        if (frequencyMatch && lengthMatch) countNameOption(initialCounts, initialCandidates, first, matchesRule)
      }
      if (!frequencyMatch || !lengthMatch || !initialMatch) return false
    }
    // Count each state across the selected folder, then constrain every other
    // facet (including folder counts) to the selected state.
    if (matchesRule && folderMatch) {
      availabilityCounts.all++
      if (state) availabilityCounts[state]++
    }
    if (!availabilityMatch) return false
    if (folder !== undefined) {
      // Count before restricting the other facets to the selected folder.
      // A key with zero matches can still be waiting for size or date metadata.
      if (matchesWithoutMetadata) {
        const n = matchesRule ? 1 : 0
        folderCounts.set('all', (folderCounts.get('all') ?? 0) + n)
        folderCounts.set(parent, (folderCounts.get(parent) ?? 0) + n)
      }
      if (!folderMatch) return false
    }
    if (extension !== undefined) {
      const ext = fileExtension(path)
      if (typeMatch) {
        // A key means a candidate exists before the date and size checks.
        // While metadata loads, absent keys are already known to have zero matches.
        const n = typeMatch && dateMatch && sizeMatch && recentMatch && openCountMatch ? 1 : 0
        extensions.set('all', (extensions.get('all') ?? 0) + n)
        extensions.set(ext, (extensions.get(ext) ?? 0) + n)
      }
      if (!extensionMatch) return false
    }
    // In Recent & Frequent, only warn about paths eligible for the selected type and extension.
    if ((extension === undefined || typeMatch) && (!dated || !sized)) unavailable++
    if (dateMatch && sizeMatch && recentMatch && openCountMatch) {
      counts.kind++
      counts[kind]++
    }
    if (typeMatch && sizeMatch && recentMatch && openCountMatch) {
      counts.modified++
      for (const period of periods) counts[period]++
    }
    if (typeMatch && dateMatch && recentMatch && openCountMatch) {
      counts.size++
      for (const key of [...sizeFacets, 'large']) {
        if (sizeMatchesForFile[key]) counts[key]++
      }
    }
    if (typeMatch && dateMatch && sizeMatch && extensionMatch && openCountMatch) {
      recentCounts.all++
      for (const period of recentOpenedPeriods) {
        if (recentOpenedMatches(lastOpened, period, now)) recentCounts[period]++
      }
    }
    if (typeMatch && dateMatch && sizeMatch && extensionMatch && recentMatch) {
      openCounts.all++
      for (const range of recentOpenCountPeriods) {
        if (recentOpenCountMatches(openCount, range)) openCounts[range]++
      }
    }
    return matchesRule
  })
  return {
    counts, extensions, recentCounts, openCounts, folderCounts, availabilityCounts,
    nameCounts, nameCandidates, lengthCounts, lengthCandidates, initialCounts, initialCandidates, matches, unavailable,
  }
}
