// Pure selection and manifest formatting helpers shared by the result view
// and its offline regression check. Selection is keyed by the full path so a
// page append cannot invalidate choices made on an earlier page.

export function togglePath(paths, path) {
  const next = new Set(paths)
  if (next.has(path)) next.delete(path)
  else next.add(path)
  return next
}

export function addRange(paths, hits, anchorPath, targetPath) {
  const start = hits.findIndex(hit => hit.path === anchorPath)
  const end = hits.findIndex(hit => hit.path === targetPath)
  if (end < 0) return new Set(paths)
  if (start < 0) return togglePath(paths, targetPath)
  const next = new Set(paths)
  const lo = Math.min(start, end), hi = Math.max(start, end)
  for (let i = lo; i <= hi; i++) next.add(hits[i].path)
  return next
}

export function selectedHits(hits, paths) {
  // A live index can return the same path on two adjacent pages.
  const remaining = new Set(paths)
  return hits.filter(hit => remaining.delete(hit.path))
}

// Offset and page size are deliberately absent. A new search can return the
// same files, so comparing the paths alone cannot detect a criteria change.
export function selectionKey({ query, kinds, sort, semantic, snapshot }) {
  return JSON.stringify([query, [...kinds].sort(), sort, semantic, snapshot?.config?.content_search])
}

export function exportTime(value) {
  if (value == null || value === '') return ''
  const seconds = Number(value)
  if (!Number.isFinite(seconds)) return ''
  const milliseconds = seconds > 1e12 ? seconds : seconds * 1000
  const date = new Date(milliseconds)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

export function exportRows(hits, paths) {
  return selectedHits(hits, paths).map(hit => ({
    name: String(hit.name ?? hit.path?.split('/').pop() ?? ''),
    path: String(hit.path ?? ''),
    size: hit.size != null && hit.size !== '' && Number.isFinite(Number(hit.size)) ? String(Number(hit.size)) : '',
    modified: exportTime(hit.mtime),
  }))
}

export function csvCell(value) {
  const text = String(value ?? '')
  // Quoting a CSV field alone does not prevent spreadsheet formula evaluation.
  const prefix = /^\s*[=+\-@＝＋－＠]/u.test(text) ? "'" : ''
  return `"${prefix}${text.replaceAll('"', '""')}"`
}

export function csvManifest(rows, labels = { name: 'File name', path: 'Path', size: 'Size (bytes)', modified: 'Modified' }) {
  const header = [labels.name, labels.path, labels.size, labels.modified].map(csvCell).join(',')
  const body = rows.map(row => [row.name, row.path, row.size, row.modified].map(csvCell).join(','))
  return [header, ...body].join('\r\n') + '\r\n'
}

export function markdownCell(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replace(/[\\|*_`[\]<>#~]/g, '\\$&')
    .replace(/\r\n|\r|\n/g, '<br>')
}

export function markdownManifest(rows, labels = { name: 'File name', path: 'Path', size: 'Size (bytes)', modified: 'Modified' }) {
  const lines = [
    `| ${markdownCell(labels.name)} | ${markdownCell(labels.path)} | ${markdownCell(labels.size)} | ${markdownCell(labels.modified)} |`,
    '| --- | --- | ---: | --- |',
  ]
  for (const row of rows) {
    lines.push(`| ${markdownCell(row.name)} | ${markdownCell(row.path)} | ${markdownCell(row.size)} | ${markdownCell(row.modified)} |`)
  }
  return lines.join('\n') + '\n'
}
