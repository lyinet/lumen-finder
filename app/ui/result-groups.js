// Pure grouping rules for the search result view. Each group is a complete
// parent folder, and the first result in the current search determines group
// order.

function parentPath(hit) {
  if (typeof hit?.parent === 'string' && hit.parent) return hit.parent
  const path = typeof hit?.path === 'string' ? hit.path : '/'
  const slash = path.lastIndexOf('/')
  return slash > 0 ? path.slice(0, slash) : '/'
}

export function resultGroupKey(hit) {
  return parentPath(hit)
}

// Folder paths can contain any Unicode characters and punctuation. Keep the
// visible key intact while using a deterministic, DOM-safe id for headings.
export function resultGroupId(key) {
  const points = [...String(key)].map(char => char.codePointAt(0).toString(16)).join('-')
  return 'folder-' + (points || 'root')
}

// Keep the original result order inside each group and retain each hit's
// global index so row IDs, keyboard movement, and selection ranges remain
// shared with the ungrouped result list.
export function groupResults(hits) {
  const groups = new Map()
  hits.forEach((hit, index) => {
    const key = resultGroupKey(hit)
    if (!groups.has(key)) groups.set(key, { key, label: key, items: [] })
    groups.get(key).items.push({ hit, index })
  })
  return [...groups.values()]
}
