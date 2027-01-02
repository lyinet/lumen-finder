import { collectionOptions } from './collection-scope.js'
import { groupIssue, portableGroup } from './collection-conditions.js'
import { hasPresetConditions, KINDS, SORTS } from './presets.js'
import { parseNamedImport } from './named-transfer.js'

export { transferNameKey as presetNameKey } from './named-transfer.js'

// Match presetInput and the native validator's character limits, including
// supplementary characters. Unpaired surrogates cannot cross the native bridge.
function validText(value, limit) {
  return typeof value === 'string' && value.length <= limit * 2 &&
    !/[\uD800-\uDFFF]/u.test(value) && [...value].length <= limit
}

export function importedPreset(value, isSearch) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { name, query, kinds, sort } = value
  const semantic = isSearch ? value.semantic : false
  if (!validText(name, 120) || !validText(query, 2000) || typeof semantic !== 'boolean' ||
      !Array.isArray(kinds) || !kinds.every(kind => typeof kind === 'string' && KINDS.has(kind)) ||
      typeof sort !== 'string' || !SORTS.has(sort)) return
  const fields = { name: name.trim(), query: query.trim(), kinds: [...new Set(kinds)], sort, semantic }
  if (!isSearch) {
    if (value.pinned !== undefined && typeof value.pinned !== 'boolean') return
    try { Object.assign(fields, collectionOptions(value)) }
    catch { return }
  }
  if (!isSearch && value.group !== undefined) {
    if (groupIssue(value.group)) return
    fields.group = portableGroup(value.group)
  }
  if (!fields.name || !hasPresetConditions(fields)) return
  return fields
}

export function parsePresetImport(text, existing, schema) {
  return parseNamedImport(text, existing, schema, value => importedPreset(value, schema.key === 'searches'))
}
