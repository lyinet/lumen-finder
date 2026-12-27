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

// An unknown kind in an old preset would make the native decoder reject the
// entire batch. Leave that slot empty and keep the other cards in order.
export async function collectionCards(api, presets) {
  const requests = []
  const slots = presets.map(preset => {
    const { query, kinds } = presetRequest(preset)
    if (!kinds.every(kind => KINDS.has(kind))) return -1
    return requests.push({ query, kinds }) - 1
  })
  const summaries = requests.length ? await api.collectionSummaries(requests) : []
  return slots.map(i => summaries[i] ?? null)
}

// Writes return the normalized list. Only other windows need to fetch it.
// A slow read must never replace a newer response for the same list.
export function presetLists(api, state, changed) {
  const revisions = { savedSearches: 0, userCollections: 0 }
  const applied = { ...revisions }
  async function apply(key, pending, openId) {
    const revision = ++revisions[key]
    const values = await pending
    if (revision < applied[key]) return
    applied[key] = revision
    state[key] = Array.isArray(values) ? values : []
    changed(key, openId)
  }
  const saved = pending => apply('savedSearches', pending)
  const collections = (pending, openId) => apply('userCollections', pending, openId)
  async function refresh(event) {
    if (event?.local) return
    if (event?.kind !== 'user_collections') await saved(api.savedSearches())
    if (event?.kind !== 'saved_searches') await collections(api.userCollections())
  }
  async function initialize(snapshot) {
    // The initial native snapshot already carries both lists. Ignore fields
    // superseded by notifications received while the snapshot was in flight.
    const before = { ...revisions }
    const snap = await snapshot
    if (before.savedSearches === revisions.savedSearches) {
      await saved(snap.config.saved_searches ?? api.savedSearches())
    }
    if (before.userCollections === revisions.userCollections) {
      await collections(snap.config.user_collections ?? api.userCollections())
    }
    return snap
  }
  return { saved, collections, refresh, initialize }
}
