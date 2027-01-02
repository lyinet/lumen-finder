// Browser preview only. Use the same virtual contents and paths as file transfers.
const key = 'lumen.preview.integrity.v1'
const bytes = new TextEncoder()
const length = s => bytes.encode(s).length
const validPath = p => typeof p === 'string' && p.startsWith('/') && length(p) <= 4096 &&
  !p.includes('\0') && p.slice(1).split('/').every(part => part && part !== '.' && part !== '..')
const fields = (obj, names) => obj && typeof obj === 'object' && Object.keys(obj).every(k => names.includes(k))

function validate(m) {
  if (!fields(m, ['version', 'algorithm', 'name', 'folder', 'files']) || m.version !== 1 ||
      m.algorithm !== 'SHA-256' || typeof m.name !== 'string' || !m.name.trim() ||
      [...m.name].length > 100 || /\p{Cc}/u.test(m.name) || !Array.isArray(m.files) ||
      (m.folder != null ? !validPath(m.folder) : !m.files.length)) throw 'invalid'
  if (m.files.length > 10000 || length(JSON.stringify(m)) > 4 * 1024 * 1024) throw 'limit'
  const paths = new Set()
  for (const entry of m.files) {
    if (!fields(entry, ['path', 'sha256']) || !validPath(entry.path) || paths.has(entry.path) ||
        (m.folder && !entry.path.startsWith(m.folder + '/')) || typeof entry.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/i.test(entry.sha256)) throw 'invalid'
    paths.add(entry.path)
  }
}

export function mockIntegrity(files, contents, record, pickerFolder) {
  async function hash(file) {
    if (!file || file.cloud || file.offline) throw 'unavailable'
    // Non-fixture files have metadata only in the demo catalog.
    const text = contents.get(file.path) ?? JSON.stringify([file.size, file.mtime, file.ext])
    const bytesOut = await crypto.subtle.digest('SHA-256', bytes.encode(text))
    return Array.from(new Uint8Array(bytesOut), n => n.toString(16).padStart(2, '0')).join('')
  }

  return async request => {
    let saved
    try { saved = JSON.parse(localStorage.getItem(key) ?? '[]') } catch { throw 'storage' }
    if (!Array.isArray(saved)) throw 'storage'
    try {
      for (const entry of saved) validate(entry.manifest)
    } catch { throw 'storage' }
    const { kind, id } = request
    let current = id == null ? saved[0] : saved.find(s => s.id === id)
    if (id != null && !current) throw 'stale'
    const disk = new Map(files.map(f => [f.path, f]))
    const under = root => [...disk.keys()].filter(p => p.startsWith(root + '/')).sort()
    let report = null, preview = null
    if (kind === 'create' || kind === 'import') {
      let manifest
      if (kind === 'import') {
        if (length(request.json) > 4 * 1024 * 1024) throw 'limit'
        try { manifest = JSON.parse(request.json) } catch { throw 'invalid' }
      } else {
        const { name, items, folder } = request
        if (folder && items.length) throw 'invalid'
        const paths = folder ? under(folder) : items.map(([fileId, path]) => {
          if (disk.get(path)?.id !== fileId) throw 'unavailable'
          return path
        }).sort()
        const entries = []
        for (const path of paths) entries.push({ path, sha256: await hash(disk.get(path)) })
        manifest = { version: 1, algorithm: 'SHA-256', name: name.trim(), folder, files: entries }
      }
      validate(manifest)
      current = { id: crypto.randomUUID(), manifest }
      saved.unshift(current)
    } else if (kind === 'verify') {
      const m = current.manifest
      const extra = new Set(m.folder ? under(m.folder) : [])
      if (m.folder && !extra.size && !m.files.length && m.folder !== pickerFolder) throw 'unavailable'
      report = []
      for (const { path, sha256 } of m.files) {
        extra.delete(path)
        const status = !disk.has(path) ? 'missing'
          : await hash(disk.get(path)) === sha256.toLowerCase() ? 'intact' : 'damaged'
        report.push([path, status])
      }
      for (const path of extra) report.push([path, 'added'])
    } else if (kind === 'export') {
      preview = JSON.stringify(current.manifest)
    } else if (kind === 'delete') {
      saved.splice(saved.indexOf(current), 1)
    } else if (kind !== 'open') throw 'invalid'

    if (['create', 'import', 'delete'].includes(kind)) {
      const raw = JSON.stringify(saved)
      if (length(raw) > 16 * 1024 * 1024) throw 'limit'
      try { localStorage.setItem(key, raw) } catch { throw 'storage' }
    }
    if (kind !== 'open') {
      const { name, folder, files } = current.manifest
      record('integrity' + kind[0].toUpperCase() + kind.slice(1), name,
        report ?? (folder ? [[folder, 'done']] : files.map(f => [f.path, 'done'])))
    }
    if (kind === 'delete') current = saved[0]
    const list = saved.map(({ id, manifest: m }) => ({ id, name: m.name, count: m.files.length }))
    return { current: current ?? null, list, report, preview }
  }
}
