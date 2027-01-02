import { fileType } from './file-types.js'

// Matches the wire order of lumen_core::search::ResultType.
export const resultTypes = ['documents', 'images', 'audio', 'video', 'code', 'other']

export function resultTypeOf(hit) {
  const type = fileType(hit.name || hit.path || '', hit.ext)
  if (type === 'code' || hit.kind === 'code') return 'code'
  switch (hit.kind || type) {
    case 'document': case 'spreadsheet': case 'presentation': case 'pdf': case 'ebook': return 'documents'
    case 'image': return 'images'
    case 'audio': return 'audio'
    case 'video': return 'video'
    default: return 'other'
  }
}

// The semantic window and preview have the complete candidate list in memory.
// Keep the counts independent of the toggle and preserve the incoming order.
export function selectResultType(files, active) {
  const counts = resultTypes.map(() => 0)
  const hits = []
  for (const file of files) {
    const type = resultTypeOf(file)
    counts[resultTypes.indexOf(type)]++
    if (active === 'all' || active === type) hits.push(file)
  }
  return { hits, counts }
}
