import { presetInput } from './presets.js'
import { parsePresetImport } from './preset-transfer.js'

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

export function parseSmartCollectionImport(text, existing = []) {
  return parsePresetImport(text, existing, {
    format: SMART_COLLECTION_FORMAT, version: SMART_COLLECTION_VERSION, key: 'collections',
  })
}

export function smartCollectionInput(fields) {
  return presetInput({ ...fields, semantic: false }, 'collection')
}
