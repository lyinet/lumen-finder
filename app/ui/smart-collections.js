import { copyName, transferNameKey } from './named-transfer.js'
import { freshPresetId, sameSearchRule } from './presets.js'

// Compare ordered snapshots, including the whole rule. Reusing an id after
// a delete must never authorize an edit to the replacement.
export function sameSmartCollections(rows, expected) {
  return rows.length === expected.length && rows.every((row, i) => !!row.pinned === !!expected[i].pinned && sameSearchRule(row, expected[i]))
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

// Pinning changes display order only. Keep the underlying array stable for
// concurrent edits, export, unpin and undo at the original position.
export function orderedCollections(rows) {
  return [...rows.filter(row => row.pinned), ...rows.filter(row => !row.pinned)]
}

export function toggleCollectionPin(rows, row) {
  const matches = rows.filter(item => item.id === row.id)
  if (!sameSmartCollections(matches, [row])) throw new Error('user_collections_changed')
  const { pinned, ...rest } = row
  return pinned ? rest : { ...rest, pinned: true }
}
