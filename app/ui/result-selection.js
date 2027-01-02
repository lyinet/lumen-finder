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
  return addRangeByIndex(paths, hits, start, end)
}

// Keyboard selection knows the exact row even when a path occurs twice.
export function addRangeByIndex(paths, hits, start, end) {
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
export function selectionKey({ query, kinds, sort, semantic, snapshot, group, resultType = 'all', resultParent = null, resultTag = '', resultTime = null, matchMode, matchCase, wholeWord }) {
  return JSON.stringify([query, [...kinds].sort(), sort, semantic, group, resultType, resultParent, resultTag, resultTime?.range, snapshot?.config?.content_search, matchMode, matchCase, wholeWord])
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
    ...(hit.duplicateGroup != null ? { group: hit.duplicateGroup } : {}),
    name: String(hit.name ?? hit.path?.split('/').pop() ?? ''),
    path: String(hit.path ?? ''),
    size: hit.size != null && hit.size !== '' && Number.isFinite(Number(hit.size)) ? String(Number(hit.size)) : '',
    modified: exportTime(hit.mtime),
  }))
}

function spreadsheetText(value) {
  const text = String(value ?? '')
  // Quoting a field alone does not prevent spreadsheet formula evaluation.
  return /^\s*[=+\-@＝＋－＠]/u.test(text) ? "'" + text : text
}

export function csvCell(value) {
  return `"${spreadsheetText(value).replaceAll('"', '""')}"`
}

export function tsvCell(value) {
  // Use visible escapes so even a plain split on tabs/newlines keeps the grid.
  // Escape literal backslashes too, to distinguish a tab from the text "\t".
  return JSON.stringify(spreadsheetText(value)).slice(1, -1)
    .replaceAll('\u0085', '\\u0085').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
}

const defaultLabels = { group: 'Group', name: 'File name', path: 'Path', size: 'Size (bytes)', modified: 'Modified' }

function manifestColumns(rows) {
  const columns = ['name', 'path', 'size', 'modified']
  if (rows[0]?.group != null) columns.unshift('group')
  return columns
}

export function csvManifest(rows, labels = defaultLabels) {
  const columns = manifestColumns(rows)
  const line = row => columns.map(key => csvCell(row[key])).join(',')
  return [labels, ...rows].map(line).join('\r\n') + '\r\n'
}

function markdownText(value, punctuation) {
  return String(value ?? '')
    .replace(punctuation, '\\$&')
    .replaceAll('&', '&amp;')
    .replace(/\r\n|\r|\n/g, '<br>')
}

export function markdownCell(value) {
  return markdownText(value, /[\\|*_`[\]<>#~]/g)
}

// In a list each field is plain text. Escape ASCII punctuation except path
// separators and encode whitespace that could indent a bullet or split a row.
export function markdownListField(value) {
  return markdownText(value, /[!"#$%'()*+,\-.:;<=>?@[\\\]^_`{|}~]/g)
    .replace(/[\v\f\u001c-\u001e\u0085\u2028\u2029]/g, '<br>')
    .replace(/\t/g, '&#9;')
    .replace(/^ +| +$/g, spaces => '&#32;'.repeat(spaces.length))
}

export function markdownFileItem({ path }) {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return `- ${markdownListField(name)} — ${markdownListField(path)}`
}

export function markdownFileList(files) {
  return files.map(markdownFileItem).join('\n')
}

// Encode path components without normalizing the stored Unicode or losing separators.
export function markdownLinks(files) {
  return files.map(({ path }) => {
    const parts = path.split('/')
    const name = markdownCell(parts[parts.length - 1])
    const target = parts.map(encodeURIComponent).join('/')
      .replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    return `- [${name}](file://${target})`
  }).join('\n')
}

export function textPaths(files) {
  // Ordinary absolute paths start with "/". Quote multiline paths so a real
  // line break stays distinguishable from a literal backslash followed by n.
  return files.map(({ path }) => (/[\r\n]/.test(path) ? JSON.stringify(path) : path) + '\n').join('')
}

export function markdownManifest(rows, labels = defaultLabels) {
  const columns = manifestColumns(rows)
  const line = row => '| ' + columns.map(key => markdownCell(row[key])).join(' | ') + ' |'
  const rule = '| ' + columns.map(key => key === 'size' ? '---:' : '---').join(' | ') + ' |'
  return [line(labels), rule, ...rows.map(line)].join('\n') + '\n'
}
