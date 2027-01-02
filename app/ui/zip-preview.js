// Browser preview only. Both the source and extracted file live on the
// synthetic disk shared with search, transfers and integrity checks.
const samples = [
  { name: 'docs/', size: 0, compressed: 0, issue: 'folder' },
  { name: 'docs/Readme.txt', size: 12, compressed: 6 },
  { name: 'docs/资料.txt', size: 12, compressed: 6 },
  { name: '../outside.txt', size: 8, compressed: 8, issue: 'unsafe' },
  { name: 'large.bin', size: 80 * 1024 * 1024, compressed: 2048, issue: 'limit' },
  ...Array.from({ length: 48 }, (_, i) => ({ name: `notes/Note-${i + 1}.txt`, size: 12, compressed: 8 })),
]
export const generatedZips = new WeakMap()
export function previewZipEntries(file) {
  return generatedZips.get(file) ?? samples
}

export function mockZip(files, content, picker, refresh) {
  return async ({ id, path, extract }) => {
    const source = files.find(file => file.id === id && file.path === path)
    if (!source || source.offline || source.cloud) throw 'unavailable'
    if (!/\.zip$/i.test(path)) throw 'unsupported'
    const revision = [id, source.size, source.mtime].join('-')
    const entries = previewZipEntries(source)
    if (!extract) return { revision, entries: entries.map(({ data, ...row }) => row) }
    const { index, directory } = extract
    const entry = entries[index]
    if (!Number.isInteger(index) || !entry || extract.revision !== revision) throw 'changed'
    if (entry.issue) throw entry.issue
    if (directory !== picker) throw 'write'
    const name = entry.name.split('/').at(-1)
    const target = directory + '/' + name
    if (files.some(f => f.path === target)) throw 'exists'
    const next = files.reduce((max, file) => Math.max(file.id, max), 0) + 1
    files.push({ id: next, name, path: target, parent: directory, size: entry.size, ext: 'txt', kind: 'document',
      mtime: Math.floor(Date.now() / 1000) })
    content.set(target, entry.data ?? 'Preview text')
    refresh()
    return { path: target }
  }
}
