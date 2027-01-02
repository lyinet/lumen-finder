import { copyName, transferNameKey } from './named-transfer.js'
import { freshPresetId, sameSearchRule } from './presets.js'

// Compare ordered snapshots, including the whole rule. Reusing an id after
// a delete must never authorize an edit to the replacement.
export function sameSmartCollections(rows, expected) {
  return rows.length === expected.length && rows.every((row, i) => sameSearchRule(row, expected[i]))
}

export function smartCollectionName(rows, input, id) {
  const name = transferNameKey(input)
  if (!name || [...name].length > 120 || /[\r\n\0\uD800-\uDFFF]/u.test(name)) throw new Error('invalid_collection_name')
  if (rows.some(row => row.id !== id && transferNameKey(row.name) === name)) throw new Error('duplicate_collection')
  return name
}

export function duplicateSmartCollection(rows, source, suffix) {
  const matches = rows.filter(row => row.id === source.id)
  if (matches.length !== 1 || !sameSearchRule(matches[0], source)) throw new Error('user_collections_changed')
  return {
    ...structuredClone(source),
    id: freshPresetId(rows, 'collection'),
    name: copyName(rows, transferNameKey(source.name), suffix),
  }
}
