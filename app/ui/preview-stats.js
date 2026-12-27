// Match Kind::ALL and the native summaries, including tie breaks.
export const KINDS = ['document', 'spreadsheet', 'presentation', 'pdf', 'ebook', 'audio', 'video', 'image', 'archive', 'design']
const kindOrder = (a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)
const DAY = 86400
const now = () => Math.floor(Date.now() / 1000)
export const forgotten = (f, at) => !f.cloud && f.size >= 50 * 1024 * 1024 && f.mtime < at - 730 * DAY

export function previewOverview(files, at = now()) {
  const kinds = new Map(), folders = new Map()
  const week = t => t >= at - 7 * DAY && t <= at
  let added_7d = 0, changed_7d = 0, active_7d = 0, forgotten_files = 0, forgotten_bytes = 0
  for (const f of files) {
    if (!kinds.has(f.kind)) kinds.set(f.kind, { kind: f.kind, files: 0, bytes: 0, parents: new Set() })
    const k = kinds.get(f.kind)
    k.files++; k.bytes += f.size; k.parents.add(f.parent)
    if (!folders.has(f.parent)) folders.set(f.parent, { path: f.parent, files: 0, bytes: 0 })
    const folder = folders.get(f.parent)
    folder.files++; folder.bytes += f.size
    const created = week(f.ctime ?? f.mtime), modified = week(f.mtime)
    if (created) added_7d++
    if (modified) changed_7d++
    if (created || modified) active_7d++
    if (forgotten(f, at)) { forgotten_files++; forgotten_bytes += f.size }
  }
  return {
    kinds: [...kinds.values()].map(({ parents, ...k }) => ({ ...k, folders: parents.size }))
      .sort((a, b) => b.bytes - a.bytes || kindOrder(a, b)),
    top_folders: [...folders.values()].sort((a, b) => b.files - a.files || (a.path < b.path ? -1 : 1)).slice(0, 8),
    added_7d, changed_7d, active_7d, forgotten_files, forgotten_bytes,
  }
}

function localMonth(t, at) {
  if (!(t > 631152000 && t < at + DAY)) return null
  const d = new Date(t * 1000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function previewTimeline(files, at = now()) {
  const months = new Map()
  for (const f of files) {
    const month = localMonth(f.mtime, at)
    if (!month) continue
    if (!months.has(month)) months.set(month, { month, files: 0, bytes: 0, counts: new Map() })
    const m = months.get(month)
    m.files++; m.bytes += f.size
    m.counts.set(f.kind, (m.counts.get(f.kind) || 0) + 1)
  }
  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month))
    .map(({ counts, ...m }) => ({
      ...m, kinds: [...counts].map(([kind, files]) => ({ kind, files })).sort((a, b) => b.files - a.files || kindOrder(a, b)),
    }))
}

export function previewMonth(files, month, kind, limit = 300, offset = 0, at = now()) {
  if (!month) return []
  return files.filter(f => (!kind || f.kind === kind) && localMonth(f.mtime, at) === month)
    .sort((a, b) => b.mtime - a.mtime || a.id - b.id).slice(offset, offset + limit)
}
