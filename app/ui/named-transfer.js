export function transferNameKey(name) {
  return name.trim().normalize('NFC')
}

// Reject a foreign or unsupported file before accepting any rows. Only valid
// entries reserve a name, so an invalid row cannot mask a later valid one.
export function parseNamedImport(text, existing, { format, version, key }, parseItem) {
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
  const names = new Set(existing.filter(item => typeof item?.name === 'string').map(item => transferNameKey(item.name)))
  for (const value of data[key]) {
    const item = parseItem(value)
    if (!item) { result.invalid++; continue }
    const name = transferNameKey(item.name)
    if (names.has(name)) { result.duplicate++; continue }
    names.add(name)
    result[key].push(item)
  }
  return result
}
