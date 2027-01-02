import { fileExtension } from './file-types.js'
import { T } from './i18n.js'
import { csvCell, markdownFileItem, markdownFileList, markdownListField, tsvCell } from './result-selection.js'

function textField(value) {
  // Preserve ordinary punctuation. Escape literal backslashes as well as
  // controls so a newline and the two characters "\n" stay distinguishable.
  return value.replace(/[\\\u0000-\u001f]/g, char => JSON.stringify(char).slice(1, -1))
    .replaceAll('\u0085', '\\u0085').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
}

// Keep export formats independent from the stored history shape. The
// display order is supplied by the caller, so filtered and sorted views export
// exactly the rows the user can see.
export function recentFileMarkdown(files, includeDetails = false) {
  if (!includeDetails) return markdownFileList(files)
  return files.map(file => {
    const count = T.recent_files_count(String(file.openCount))
    const utc = new Date(file.lastOpened).toISOString()
    return `${markdownFileItem(file)} · ${markdownListField(count)} · \`${utc}\``
  }).join('\n')
}

export function recentFileText(files) {
  return files.map(({ path, openCount, lastOpened }) => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const count = T.recent_files_count(String(openCount))
    return `${textField(name)} — ${textField(path)} · ${count} · ${new Date(lastOpened).toISOString()}`
  }).join('\n')
}

export function recentFileJson(files) {
  if (!files.length) return ''
  return JSON.stringify(files.map(({ path, lastOpened }) => ({
    name: path.slice(path.lastIndexOf('/') + 1),
    path,
    extension: fileExtension(path),
    lastUsed: new Date(lastOpened).toISOString(),
  })), null, 2) + '\n'
}

export function recentFileTsv(files) {
  if (!files.length) return ''
  const lines = ['name\tpath\topenCount\tlastOpenedUtc']
  for (const { path, openCount, lastOpened } of files) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    lines.push([tsvCell(name), tsvCell(path), openCount, new Date(lastOpened).toISOString()].join('\t'))
  }
  return lines.join('\n') + '\n'
}

export function recentFileCsv(files) {
  if (!files.length) return ''
  const lines = [['name', 'path', 'openCount', 'lastOpenedUtc'].map(csvCell).join(',')]
  for (const { path, openCount, lastOpened } of files) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    lines.push([name, path, openCount, new Date(lastOpened).toISOString()].map(csvCell).join(','))
  }
  return lines.join('\r\n') + '\r\n'
}
