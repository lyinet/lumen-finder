import { groupIssue, portableGroup, previewBuiltins, setModes, validOperand } from './collection-conditions.js'
import { freshPresetId, sameSearchRule } from './presets.js'
import { smartCollectionName } from './smart-collections.js'

// IDs are scoped to their lists. A duplicate within one list is ambiguous,
// even if only one of the rows would otherwise be selectable.
export function setSources({ savedSearches, userCollections }) {
  const sources = []
  for (const [type, rows] of [['saved', savedSearches], ['custom', userCollections]]) {
    const counts = new Map()
    for (const row of rows) counts.set(row?.id, (counts.get(row?.id) || 0) + 1)
    for (const row of rows) {
      if (typeof row?.id !== 'string' || !row.id || counts.get(row.id) !== 1 || row.semantic || row.scope ||
          (type === 'saved' && row.group !== undefined)) continue
      const { name, query, kinds, group } = row
      const operand = { field: 'rule', name, query, kinds, ...(group ? { group } : {}) }
      if (!validOperand(operand)) continue
      sources.push({ type, row: structuredClone(row), operand: structuredClone(operand) })
    }
  }
  for (const id of previewBuiltins.keys()) sources.push({ type: 'builtin', operand: { field: 'builtin', id } })
  return sources
}

export function currentSources(pair, { savedSearches, userCollections }) {
  return pair.every(({ type, row }) => {
    if (type === 'builtin') return true
    const list = type === 'saved' ? savedSearches : userCollections
    const matches = list.filter(item => item?.id === row.id)
    return matches.length === 1 && sameSearchRule(row, matches[0])
  })
}

export function setRule(mode, left, right) {
  if (!left || !right || !setModes.includes(mode)) throw new Error('invalid_set')
  if (left.type === right.type && (left.row?.id ?? left.operand.id) === (right.row?.id ?? right.operand.id)) {
    throw new Error('same_source')
  }
  const group = { mode, conditions: [left.operand, right.operand] }
  if (groupIssue(group)) throw new Error('invalid_set')
  return { query: '', kinds: [], sort: 'recent', semantic: false, group: portableGroup(group) }
}

export function setCollection(rows, input, rule) {
  const name = smartCollectionName(rows, input)
  return { ...rule, id: freshPresetId(rows, 'collection'), name }
}
