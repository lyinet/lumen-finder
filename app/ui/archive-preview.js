// A virtual Stored ZIP on the shared preview disk, with the native reply shape.
import { generatedZips, previewZipEntries } from './zip-preview.js'

const key = path => path.normalize('NFC').toLowerCase()
const len = value => new TextEncoder().encode(value).length
const valid = name => name.trim() && !['.', '..'].includes(name) && len(name) <= 255 &&
  !/[\x00-\x1f\x7f-\x9f\\/:\u202a-\u202e\u2066-\u2069\ufffd]/u.test(name)
const memberLimit = 64 * 1024 ** 2
const maxBytes = 2 * 1024 ** 3

export function mockArchiveBatches(files, content, visible, refresh, recordArchive) {
  let serial = 0, pending
  const version = f => JSON.stringify([f.id, f.path, f.mtime, f.size, f.cloud, f.offline, content.get(f.path)])
  function prepare({ items, operation, name, target, policy }) {
    const pack = operation === 'pack'
    if (!items.length || items.length > 10000) throw 'limit'
    const taken = new Set(files.map(f => key(f.path)))
    if (pack && (!valid(name) || !/^.+\.zip$/i.test(name))) throw 'unsafe'
    if (pack && taken.has(key(target + '/' + name))) throw 'exists'
    const members = new Set(), rows = [], inputs = []
    let bytes = pack ? 22 : 0
    const indexed = visible()
    for (const [id, path] of items) {
      const file = indexed.find(f => f.id === id && f.path === path)
      if (!file || file.cloud || file.offline) throw 'unavailable'
      const source = inputs.length
      inputs.push({ file, version: version(file) })
      if (pack) {
        if (!valid(file.name)) throw 'unsafe'
        if (members.has(key(file.name))) throw 'exists'
        if (file.size > memberLimit) throw 'limit'
        members.add(key(file.name))
        bytes += file.size + 76 + 2 * len(file.name)
        rows.push({ source, name: file.name, target: file.name, size: file.size, packed: file.size, status: 'ready' })
        continue
      }
      if (!/\.zip$/i.test(path)) throw 'unsupported'
      for (const entry of previewZipEntries(file)) {
        if (entry.issue === 'folder') continue
        if (entry.issue) throw entry.issue
        if (!entry.name.split('/').every(valid)) throw 'unsafe'
        const leaf = entry.name.split('/').at(-1)
        let output = leaf, n = 2, status = 'ready'
        while (taken.has(key(target + '/' + output))) {
          if (policy === 'skip') { status = 'skipped'; break }
          const i = leaf.lastIndexOf('.') > 0 ? leaf.lastIndexOf('.') : leaf.length
          let stem = leaf.slice(0, i)
          const suffix = ' (' + n++ + ')' + leaf.slice(i)
          if (len(suffix) > 255 || n > 10002) throw 'limit'
          while (len(stem + suffix) > 255) stem = [...stem].slice(0, -1).join('')
          output = stem + suffix
        }
        if (status !== 'skipped') bytes += entry.size
        taken.add(key(target + '/' + output))
        rows.push({ source, name: entry.name, target: output, size: entry.size, packed: entry.compressed, status })
      }
    }
    if (rows.length > 10000 || bytes > maxBytes) throw 'limit'
    const batch = { revision: ++serial, state: 'preview', operation, target, policy, name: pack ? name : '',
      sources: inputs.map(({ file }) => ({ path: file.path })), rows, bytes }
    return { batch, inputs }
  }
  function commit(item) {
    const { batch, inputs } = item
    const created = new Map()
    const { rows, target } = batch
    const pack = batch.operation === 'pack'
    const outputs = pack ? [{ target: batch.name, size: batch.bytes }] : rows.filter(r => r.status === 'ready')
    if (!rows.some(row => row.status === 'ready')) throw 'changed'
    const indexed = visible()
    if (inputs.some(i => !indexed.includes(i.file) || version(i.file) !== i.version)) throw 'changed'
    if (outputs.some(r => files.some(f => key(f.path) === key(target + '/' + r.target)))) throw 'exists'
    let id = files.reduce((n, f) => Math.max(n, f.id), 0)
    const now = Math.floor(Date.now() / 1000)
    for (const row of outputs) {
      const name = row.target, path = target + '/' + name, ext = name.split('.').at(-1).toLowerCase()
      const file = { id: ++id, path, name, ext, parent: target, size: row.size, mtime: now,
        kind: pack ? 'archive' : 'document' }
      if (pack) {
        generatedZips.set(file, rows.map(r => ({ name: r.name, size: r.size, compressed: r.size,
          data: content.get(inputs[r.source].file.path), kind: inputs[r.source].file.kind })))
      } else {
        const entry = previewZipEntries(inputs[row.source].file).find(e => e.name === row.name)
        file.kind = entry.kind || file.kind
        if (entry.data != null) content.set(path, entry.data)
      }
      files.push(file)
      created.set(row, file)
    }
    for (const row of rows) if (row.status === 'ready') row.status = 'done'
    batch.state = 'done'
    refresh()
    return recordArchive(batch.operation, target, pack
      ? [{ from: batch.sources.map(s => s.path).join('\n'), to: target + '/' + batch.name,
          status: 'done', file: created.get(outputs[0]) }]
      : rows.map(r => ({ from: inputs[r.source].file.path + ' › ' + r.name, to: target + '/' + r.target,
          status: r.status, file: created.get(r) })), undefined, pack ? batch.sources.length : rows.length)
  }
  return async request => {
    const { revision, action } = request
    if (action === 'preview') {
      pending = null
      pending = prepare(request)
      return { batch: structuredClone(pending.batch) }
    }
    if (action === 'commit') {
      if (!pending || pending.batch.revision !== revision) throw 'changed'
      const item = pending
      pending = null
      const record = commit(item)
      return { batch: structuredClone(item.batch), record }
    }
    throw 'changed'
  }
}
