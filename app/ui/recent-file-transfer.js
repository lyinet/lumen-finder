import { fileExtension } from './file-types.js'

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
