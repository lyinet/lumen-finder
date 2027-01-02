import { compareMetadataText, metadataColors } from './metadata.js'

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

function selection(paths) {
  const files = [...new Set(paths)].sort(compareMetadataText)
  if (!files.length || files.some(path => typeof path !== 'string' || !path.startsWith('/') || path.includes('\0'))) throw 'invalid'
  return files
}

function annotation(item) {
  return { tags: [...new Set(item?.tags)].sort(compareMetadataText), note: item?.note ?? null, color: item?.color ?? null }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function previewAnnotations({ paths, add, remove, note, append = false, color }, state = loadAnnotations()) {
  const added = add.map(cleanTag), removed = remove.map(cleanTag)
  if (added.some(tag => removed.includes(tag)) || (append && !note) ||
      (color != null && color !== '' && !metadataColors.includes(color))) throw 'invalid'
  return selection(paths).map(path => {
    const before = annotation(state.files.get(path))
    const tags = new Set(before.tags)
    for (const tag of removed) tags.delete(tag)
    for (const tag of added) tags.add(tag)
    const next = append && before.note ? before.note + '\n' + note : note ?? before.note
    if (next && (next.includes('\0') || [...next].length > 4000)) throw 'invalid'
    const after = annotation({ tags, note: next || null, color: (color ?? before.color) || null })
    return { path, before, after, changed: !same(before, after) }
  })
}

// Work on a fresh copy and publish once. An obsolete row or a failed write
// cannot leave part of the batch applied, including tag-rule ownership.
export function applyAnnotations(rows, undo, state = loadAnnotations()) {
  const touched = new Set()
  for (const { path, before, after, changed } of rows) {
    if (undo && !changed) continue
    if (!same(annotation(state.files.get(path)), undo ? after : before)) throw 'stale'
    if (!changed) continue
    const item = undo ? before : after
    touched.add(path)
    if (item.tags.length || item.note || item.color) state.files.set(path, item)
    else state.files.delete(path)
  }
  for (const batch of state.history) {
    batch.changes = batch.changes.filter(([path, tag]) => !touched.has(path) || state.files.get(path)?.tags.includes(tag))
  }
  saveAnnotations(state)
}

export async function mockFileTags({ kind, paths, add, remove, note }) {
  const state = loadAnnotations()
  const data = state.files
  const allTags = rows => [...new Set(rows.flatMap(item => item?.tags || []))].sort(compareMetadataText)
  if (kind === 'list') return { tags: allTags([...data.values()]) }
  if (kind === 'colors') {
    const colors = selection(paths).filter(path => data.get(path)?.color).map(path => [path, data.get(path).color])
    return { tags: [], note: null, ...(colors.length && { colors }) }
  }
  if (kind === 'read') {
    const files = selection(paths)
    return { tags: allTags(files.map(path => data.get(path))), note: files.length === 1 ? data.get(files[0])?.note ?? null : null }
  }
  if (kind !== 'edit') throw 'invalid'
  applyAnnotations(previewAnnotations({ paths, add, remove, note }, state), false, state)
  return { tags: [], note: null }
}
