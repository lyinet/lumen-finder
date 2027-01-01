import { hasPresetConditions, KINDS, SORTS } from './presets.js'

export function presetNameKey(name) {
  return name.trim().normalize('NFC')
}

// Match presetInput and the native validator's character limits, including
// supplementary characters. Unpaired surrogates cannot cross the native bridge.
function validText(value, limit) {
  return typeof value === 'string' && value.length <= limit * 2 &&
    !/[\uD800-\uDFFF]/u.test(value) && [...value].length <= limit
}

function importedPreset(value, isSearch) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { name, query, kinds, sort } = value
  const semantic = isSearch ? value.semantic : false
  if (!validText(name, 120) || !validText(query, 2000) || typeof semantic !== 'boolean' ||
      !Array.isArray(kinds) || !kinds.every(kind => typeof kind === 'string' && KINDS.has(kind)) ||
      typeof sort !== 'string' || !SORTS.has(sort)) return
  const fields = { name: name.trim(), query: query.trim(), kinds: [...new Set(kinds)], sort, semantic }
  if (!fields.name || !hasPresetConditions(fields)) return
  return fields
}

// Reject a foreign or unsupported file before accepting any rows. Only valid
// entries reserve a name, so an invalid row cannot mask a later valid one.
export function parsePresetImport(text, existing, { format, version, key }) {
  const result = { [key]: [], invalid: 0, duplicate: 0, error: null }
  let data
  try {
    data = JSON.parse(String(text).replace(/^\uFEFF/, ''))
  } catch {
    return { ...result, error: 'invalid_json' }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      data.format !== format || data.version !== version || !Array.isArray(data[key])) {
    return { ...result, error: 'invalid_format' }
  }
  const names = new Set(existing.filter(item => typeof item?.name === 'string').map(item => presetNameKey(item.name)))
  for (const value of data[key]) {
    const item = importedPreset(value, key === 'searches')
    if (!item) { result.invalid++; continue }
    const name = presetNameKey(item.name)
    if (names.has(name)) { result.duplicate++; continue }
    names.add(name)
    result[key].push(item)
  }
  return result
}
