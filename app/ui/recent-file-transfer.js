import { fileExtension } from './file-types.js'
import { tsvCell } from './result-selection.js'

// Keep the clipboard format independent from the stored history shape. The
// display order is supplied by the caller, so filtered and sorted views export
// exactly the rows the user can see.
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
