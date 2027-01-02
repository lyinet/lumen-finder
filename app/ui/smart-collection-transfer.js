import { collectionOptions } from './collection-scope.js'
import { presetInput } from './presets.js'
import { parsePresetImport } from './preset-transfer.js'

export const SMART_COLLECTION_FORMAT = 'lumen-finder.smart-collections'
export const SMART_COLLECTION_VERSION = 2

function exportFields(collection) {
  return {
    ...collectionOptions(collection),
    name: collection.name,
    query: collection.query,
    kinds: [...collection.kinds],
    sort: collection.sort,
    ...(collection.group ? { group: collection.group } : {}),
  }
}

export function smartCollectionExport(collections) {
  return JSON.stringify({
    format: SMART_COLLECTION_FORMAT,
    version: SMART_COLLECTION_VERSION,
    collections: collections.map(exportFields),
  }, null, 2) + '\n'
}

export function parseSmartCollectionImport(text, existing = []) {
  const parsed = parsePresetImport(text, existing, {
    format: SMART_COLLECTION_FORMAT, version: SMART_COLLECTION_VERSION, key: 'collections',
  })
  if (parsed.error !== 'invalid_format') return parsed
  return parsePresetImport(text, existing, { format: SMART_COLLECTION_FORMAT, version: 1, key: 'collections' })
}

export function smartCollectionInput(fields) {
  return presetInput({ ...fields, semantic: false }, 'collection')
}
