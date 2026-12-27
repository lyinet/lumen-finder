// Search-backed user data. Keeping the shape in one place makes the native
// bridge and browser preview agree on what survives a restart or window handoff.

const SORTS = new Set(['relevance', 'recent', 'oldest', 'largest', 'name'])
const KINDS = new Set(['document', 'pdf', 'spreadsheet', 'presentation', 'image', 'video', 'audio', 'ebook', 'design', 'archive'])

export function presetInput({ id = '', name = '', query = '', kinds = [], sort = 'relevance', semantic = false } = {}, prefix = 'preset') {
  const cleanName = String(name).trim()
  const cleanQuery = String(query).trim()
  if (!cleanName || !cleanQuery) throw new Error('invalid_preset')
  return {
    id: String(id || `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`}`),
    name: cleanName.slice(0, 120),
    query: cleanQuery.slice(0, 2000),
    kinds: [...new Set((Array.isArray(kinds) ? kinds : []).filter(kind => KINDS.has(kind)))],
    sort: SORTS.has(sort) ? sort : 'relevance',
    semantic: semantic === true,
  }
}

export function presetRequest(preset, limit = 300, offset = 0) {
  return {
    query: String(preset.query || '').trim(),
    kinds: Array.isArray(preset.kinds) ? [...preset.kinds] : [],
    sort: SORTS.has(preset.sort) ? preset.sort : 'relevance',
    limit,
    offset,
  }
}

