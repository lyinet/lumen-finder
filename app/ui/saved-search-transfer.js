import { presetFields, presetInput } from './presets.js'
import { parsePresetImport } from './preset-transfer.js'

export const SAVED_SEARCH_FORMAT = 'lumen-finder.saved-searches'
export const SAVED_SEARCH_VERSION = 1

export function savedSearchExport(searches) {
  return JSON.stringify({
    format: SAVED_SEARCH_FORMAT,
    version: SAVED_SEARCH_VERSION,
    searches: searches.map(search => ({ name: search.name, ...presetFields(search) })),
  }, null, 2) + '\n'
}

export function parseSavedSearchImport(text, existing = []) {
  return parsePresetImport(text, existing, {
    format: SAVED_SEARCH_FORMAT, version: SAVED_SEARCH_VERSION, key: 'searches',
  })
}

export function savedSearchInput(fields) {
  return presetInput({ ...fields, id: '' }, 'search')
}
