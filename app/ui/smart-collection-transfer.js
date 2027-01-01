import { hasPresetConditions, KINDS, presetInput, SORTS } from './presets.js'

export const SMART_COLLECTION_FORMAT = 'lumen-finder.smart-collections'
export const SMART_COLLECTION_VERSION = 1

function exportFields(collection) {
  return {
    name: collection.name,
    query: collection.query,
    kinds: [...collection.kinds],
    sort: collection.sort,
  }
}

export function smartCollectionExport(collections) {
  return JSON.stringify({
    format: SMART_COLLECTION_FORMAT,
    version: SMART_COLLECTION_VERSION,
    collections: collections.map(exportFields),
  }, null, 2) + '\n'
}

function validText(value, limit) {
  return typeof value === 'string' && value.length <= limit && !/[\uD800-\uDFFF]/u.test(value)
}

function importedCollection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { name, query, kinds, sort } = value
  if (!validText(name, 120) || !validText(query, 2000) || !Array.isArray(kinds) ||
      !kinds.every(kind => typeof kind === 'string' && KINDS.has(kind)) ||
      typeof sort !== 'string' || !SORTS.has(sort)) return
  const fields = { name: name.trim(), query: query.trim(), kinds: [...new Set(kinds)], sort, semantic: false }
  if (!fields.name || !hasPresetConditions(fields)) return
  return fields
}

// The outer shape is deliberately versioned. A malformed file cannot create
// a partial batch, while malformed entries are counted like favorite-import
// lines and valid entries can still be migrated.
export function parseSmartCollectionImport(text, existing = []) {
  let data
  try {
    data = JSON.parse(String(text).replace(/^\uFEFF/, ''))
  } catch {
    return { collections: [], invalid: 0, duplicate: 0, error: 'invalid_json' }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      data.format !== SMART_COLLECTION_FORMAT || data.version !== SMART_COLLECTION_VERSION ||
      !Array.isArray(data.collections)) {
    return { collections: [], invalid: 0, duplicate: 0, error: 'invalid_format' }
  }
  const names = new Set(existing.filter(item => typeof item?.name === 'string').map(item => item.name.normalize('NFC')))
  const collections = []
  let invalid = 0, duplicate = 0
  for (const value of data.collections) {
    const item = importedCollection(value)
    if (!item) { invalid++; continue }
    const name = item.name.normalize('NFC')
    if (names.has(name)) { duplicate++; continue }
    names.add(name)
    collections.push(item)
  }
  return { collections, invalid, duplicate, error: null }
}

export function smartCollectionInput(fields) {
  return presetInput({ ...fields, semantic: false }, 'collection')
}
