// Mirror the read-only native query against the current virtual index.
// Annotations for paths outside that index must not enter the filter options.
import { cleanTag, loadAnnotations } from './file-tags-preview.js'
import { compareMetadataText as compare, metadataColors } from './metadata.js'

const pageSize = 50
const validTag = value => value === '' || (typeof value === 'string' && cleanTag(value) === value)
const validColor = value => value === '' || metadataColors.includes(value)

export function previewBoard(files, request) {
  const { groupBy, tag, color, hasNote, group, page = 0, selected = [] } = request
  if (Object.keys(request).some(key => !['groupBy', 'tag', 'color', 'hasNote', 'group', 'page', 'selected'].includes(key)) ||
      !Array.isArray(selected) || selected.some(path => typeof path !== 'string') ||
      !['tag', 'color', 'note'].includes(groupBy) || !Number.isInteger(page) || page < 0 || page > 0xffffffff ||
      (tag != null && !validTag(tag)) || (color != null && !validColor(color)) ||
      (hasNote != null && typeof hasNote !== 'boolean') ||
      (group != null && !(groupBy === 'tag' ? validTag(group) : groupBy === 'color' ? validColor(group)
        : ['with', 'without'].includes(group)))) throw 'invalid'

  const annotations = loadAnnotations().files
  const tags = new Set(), groups = new Map(), seen = new Set(), matches = []
  const picked = new Set(selected), retained = []
  let bytes = 0, matched = 0
  for (const { path, size } of files) {
    if (seen.has(path)) continue
    seen.add(path)
    const item = annotations.get(path)
    const assigned = [...new Set(item?.tags)].sort(compare)
    for (const name of assigned) tags.add(name)
    const keys = assigned.length ? assigned : ['']
    const marker = item?.color || ''
    const noted = !!item?.note
    if ((tag != null && !keys.includes(tag)) || (color != null && marker !== color) ||
        (hasNote != null && noted !== hasNote)) continue
    matched++
    if (picked.has(path)) retained.push(path)
    bytes += size
    const membership = groupBy === 'tag' ? keys : groupBy === 'color' ? [marker] : [noted ? 'with' : 'without']
    for (const key of membership) {
      if (!groups.has(key)) groups.set(key, { key, count: 0, bytes: 0 })
      const summary = groups.get(key)
      summary.count++
      summary.bytes += size
    }
    if (group == null || membership.includes(group)) {
      matches.push({ path, size, tags: assigned, color: marker || null, hasNote: noted })
    }
  }
  matches.sort((a, b) => compare(a.path, b.path))
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1))
  return {
    indexed: seen.size, matched, bytes, tags: [...tags].sort(compare), retained,
    groups: [...groups.values()].sort((a, b) => b.count - a.count || compare(a.key, b.key)),
    page: current, pageSize, rows: matches.slice(current * pageSize, (current + 1) * pageSize),
  }
}
