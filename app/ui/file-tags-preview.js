// Preview uses its own virtual paths. Never consult the current file list when
// loading annotations, since that list can shrink while a volume is offline.
const key = 'lumen.preview.fileTags'
export function loadAnnotations() {
  const saved = JSON.parse(localStorage.getItem(key) || '[]')
  // Earlier previews stored only the array of [path, annotation] pairs.
  const state = Array.isArray(saved) ? { files: saved, rules: [], history: [], lastRule: 0, lastBatch: 0 } : saved
  return { ...state, files: new Map(state.files) }
}

export function saveAnnotations(state) {
  // One write for the annotations and undo records, including on quota errors.
  localStorage.setItem(key, JSON.stringify({ ...state, files: [...state.files] }))
}

export function cleanTag(value) {
  const tag = value.trim()
  if (!tag || [...tag].length > 64 || /[,，\p{Cc}]/u.test(tag)) throw 'invalid'
  return tag
}

export function taggedPaths(tag) {
  if (!tag) return null
  return new Set([...loadAnnotations().files].filter(([, item]) => item.tags.includes(tag)).map(([path]) => path))
}

export async function mockFileTags({ kind, paths, add, remove, note }) {
  const state = loadAnnotations()
  const data = state.files
  const allTags = rows => [...new Set(rows.flatMap(item => item?.tags || []))].sort()
  if (kind === 'list') return { tags: allTags([...data.values()]) }
  const files = [...new Set(paths)]
  if (!files.length || files.some(path => !path.startsWith('/') || path.includes('\0'))) throw 'invalid'
  if (kind === 'read') return {
    tags: allTags(files.map(path => data.get(path))),
    note: files.length === 1 ? data.get(files[0])?.note ?? null : null,
  }
  if (kind !== 'edit') throw 'invalid'
  const added = add.map(cleanTag), removed = remove.map(cleanTag)
  if (added.some(tag => removed.includes(tag)) || (note != null && (note.includes('\0') || [...note].length > 4000))) throw 'invalid'
  for (const path of files) {
    const item = data.get(path)
    const tags = new Set(item?.tags)
    for (const tag of removed) tags.delete(tag)
    for (const tag of added) tags.add(tag)
    const next = note ?? item?.note
    if (tags.size || next) data.set(path, { tags: [...tags], note: next || null })
    else data.delete(path)
  }
  if (removed.length) {
    const touched = new Set(files)
    for (const batch of state.history) {
      batch.changes = batch.changes.filter(([path, tag]) => !touched.has(path) || !removed.includes(tag))
    }
  }
  saveAnnotations(state)
  return { tags: [], note: null }
}
