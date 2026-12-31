// Pure grouping rules for the search result view. The native index keeps its
// detailed kinds, while this view offers a small set of stable buckets.

const GROUP_ORDER = ['documents', 'images', 'audio', 'video', 'code', 'other']
const GROUP_KINDS = {
  documents: new Set(['document', 'spreadsheet', 'presentation', 'pdf', 'ebook']),
  images: new Set(['image']),
  audio: new Set(['audio']),
  video: new Set(['video']),
  code: new Set(['code']),
}

export function resultGroupKey(kind) {
  for (const key of GROUP_ORDER) if (GROUP_KINDS[key]?.has(kind)) return key
  return 'other'
}

// Keep the original result order inside each group and retain each hit's
// global index so row IDs, keyboard movement, and selection ranges remain
// shared with the ungrouped result list.
export function groupResults(hits) {
  const groups = new Map()
  hits.forEach((hit, index) => {
    const key = resultGroupKey(hit?.kind)
    if (!groups.has(key)) groups.set(key, { key, items: [] })
    groups.get(key).items.push({ hit, index })
  })
  return GROUP_ORDER.filter(key => groups.has(key)).map(key => groups.get(key))
}

export { GROUP_ORDER }
