// Browser preview only. The desktop owns paths, identities and undo records
// in Rust. Never return mutable references to the virtual disk or its log.
import { previewJournal } from './operation-log.js'
import { applyAnnotations, previewAnnotations } from './file-tags-preview.js'

const key = path => path.normalize('NFC').toLowerCase()
const valid = path => typeof path === 'string' && path.startsWith('/') && !path.includes('\0') &&
  path.slice(1).split('/').every(part => part && part !== '.' && part !== '..')
const numbered = (name, n) => {
  const dot = name.lastIndexOf('.')
  const cut = dot > 0 ? dot : name.length
  return name.slice(0, cut) + ' (' + n + ')' + name.slice(cut)
}
const view = batch => ({
  ...(batch.recovery ? { recovery: batch.recovery } : {}),
  ...(batch.collection ? { collection: { ...batch.collection } } : {}),
  ...(batch.operation === 'rename' ? { renameRevision: batch.renameRevision, unrestored: batch.unrestored } : {}),
  fileCount: batch.fileCount ?? batch.rows.length,
  revision: batch.revision, at: batch.at, operation: batch.operation, target: batch.target,
  undoAttempted: batch.undoAttempted, listsFailed: batch.listsFailed, delayed: false,
  rows: batch.rows.map(({ from, to, status, undoable }) => ({ from, to, status, undoable })),
})

export function mockTransfers(files, bytes, fileLists, changed, indexed = () => files, logKey) {
  const { history, publish, transferLog } = previewJournal(logKey, view)
  let pending, revision = 0, nextId = files.reduce((max, file) => Math.max(max, file.id), 0)
  const version = file => JSON.stringify([file.id, file.path, file.size, file.mtime, bytes.get(file.path)])
  const available = file => file && !file.offline && !file.cloud && !file.missing

  // The random preview catalog can contain several owners for one path.
  // Such a row could not be put back safely even immediately after Trash.
  function ambiguousPaths() {
    const seen = new Set(), ambiguous = new Set()
    for (const file of files) {
      const path = key(file.path)
      if (seen.has(path)) ambiguous.add(path)
      seen.add(path)
    }
    return ambiguous
  }

  // Match Rust Path components without folding case or resolving "..".
  const spelling = path => path.split('/').filter((part, i) => !i || (part && part !== '.')).join('/')
  let repair
  async function scanIndexRepair() {
    const current = indexed(), owners = new Map(), rows = [], missingAliases = new Set()
    const report = { revision: ++revision, files: current.length, skipped: 0, missing: [], outdated: [], unreadable: [], duplicates: [], orphans: [] }
    for (const file of current) {
      const { path, id } = file
      const normalized = spelling(path)
      const owner = owners.get(normalized)
      if (owner) {
        report.duplicates.push([path, owner.path])
        if (owner.missing && file.missing && !file.offline && !file.cloud && !file.unreadable && !file.orphan) {
          missingAliases.add(file)
        }
        continue
      }
      owners.set(normalized, { path, missing: false })
      if (file.offline || file.cloud || !valid(normalized)) report.skipped++
      else if (file.orphan) report.orphans.push({ table: 'files', id: String(id), path })
      else if (file.unreadable) report.unreadable.push(path)
      else if (file.missing) {
        owners.get(normalized).missing = true
        report.missing.push(path)
        rows.push({ file, version: version(file), from: path, to: '', status: 'done', undoable: true })
      } else if (file.outdated) report.outdated.push(path)
    }
    repair = { revision, rows, missingAliases, report: structuredClone(report) }
    return report
  }

  function reviewed(id) {
    if (!repair || repair.revision !== id) throw 'staleRepair'
    return repair.report
  }

  async function exportIndexSummary(id) {
    const r = reviewed(id)
    return { files: r.files, skipped: r.skipped, missing: r.missing.length, outdated: r.outdated.length,
      unreadable: r.unreadable.length, duplicates: r.duplicates.length, orphans: r.orphans.length }
  }

  const observation = f => JSON.stringify([version(f), f.cloud, f.offline, f.missing, f.outdated, f.unreadable, f.orphan])
  async function previewIndexMaintenance(id, scope) {
    const report = reviewed(id), current = indexed(), rows = [], seen = new Set()
    repair.plan = null
    if (scope && (!valid(scope) || !current.some(f => f.path.startsWith(scope + '/')))) throw 'repairScope'
    const cleanup = new Set([...report.missing, ...report.outdated])
    for (const file of current) {
      const { path } = file
      const normalized = spelling(path)
      const extra = repair.missingAliases.has(file) && file.missing
      if (scope ? !normalized.startsWith(scope + '/') : !extra && !cleanup.has(path)) continue
      if (file.cloud || file.offline || file.unreadable || file.orphan || !valid(normalized)) continue
      if (!scope && seen.has(normalized) && !extra) continue
      const action = file.missing ? 'remove' : seen.has(normalized) ? 'alias' : 'refresh'
      rows.push({ file, path, action, before: observation(file) })
      seen.add(normalized)
    }
    const ticket = ++revision
    repair.plan = { ticket, rows }
    return { ticket, scope, rows: rows.map(({ path, action }) => ({ path, action })) }
  }

  async function applyIndexMaintenance(ticket) {
    const plan = repair?.plan
    if (!plan || ticket !== plan.ticket || !plan.rows.length) throw 'staleRepair'
    const current = new Set(indexed())
    if (plan.rows.some(r => !current.has(r.file) || observation(r.file) !== r.before ||
        (r.action === 'remove' && (bytes.has(r.path) || bytes.has(spelling(r.path)))))) throw 'staleRepair'
    repair = null
    let removed = 0, upserted = 0
    for (const row of plan.rows) {
      if (row.action === 'refresh') { row.file.outdated = false; upserted++ }
      else { files.splice(files.indexOf(row.file), 1); removed++ }
    }
    changed()
    return { removed, upserted }
  }

  async function cleanIndexEntries(id, keys) {
    if (!repair || repair.revision !== id) throw 'staleRepair'
    if (!keys.length || new Set(keys).size !== keys.length ||
        keys.some(k => !Number.isInteger(k) || !repair.rows[k])) throw 'invalidSelection'
    const rows = keys.map(k => repair.rows[k]), current = new Set(indexed())
    repair = pending = null
    if (rows.some(row => !current.has(row.file) || !files.includes(row.file) || !row.file.missing ||
        row.file.offline || row.file.cloud || row.file.orphan || bytes.has(row.from) ||
        version(row.file) !== row.version)) throw 'staleRepair'
    for (const row of rows) files.splice(files.indexOf(row.file), 1)
    const batch = { revision: ++revision, at: Math.floor(Date.now() / 1000), operation: 'repair',
      target: '', listsFailed: false, undoAttempted: false, rows }
    changed()
    return publish(batch)
  }

  let scan, selection
  async function scanLargeFiles(minimumMib) {
    scan = selection = null
    if (!Number.isInteger(minimumMib) || minimumMib < 1 || minimumMib > 0xffffffff) throw 'invalidThreshold'
    const groups = new Map(), ambiguous = ambiguousPaths()
    const rows = indexed().filter(file => available(file) && valid(file.path) && !ambiguous.has(key(file.path)) &&
      !/\/(?:\.Trash|\.Trashes)\//.test(file.path) && file.size >= minimumMib * 1024 * 1024)
      .sort((a, b) => b.size - a.size || a.path.localeCompare(b.path))
      .map((file, key) => {
        const { path, kind, size } = file
        if (!groups.has(kind)) groups.set(kind, { kind, bytes: 0, files: [] })
        const group = groups.get(kind)
        group.files.push({ key, path, size })
        group.bytes += size
        return { file, from: path, size, version: version(file) }
      })
    scan = { revision: ++revision, rows }
    return { revision, groups: [...groups.values()].sort((a, b) => b.bytes - a.bytes) }
  }

  async function previewLargeCleanup(id, keys) {
    selection = null
    if (!scan || id !== scan.revision) throw 'staleCleanup'
    if (!keys.length || new Set(keys).size !== keys.length ||
        keys.some(k => !Number.isInteger(k) || !scan.rows[k])) throw 'invalidSelection'
    const rows = keys.map(k => scan.rows[k])
    selection = { ticket: ++revision, rows }
    return { ticket: revision, count: rows.length, bytes: rows.reduce((n, row) => n + row.size, 0) }
  }

  async function trashLargeFiles(ticket) {
    if (!selection || selection.ticket !== ticket) throw 'staleCleanup'
    const { rows } = selection
    scan = selection = null
    return trashRows(rows, 'trash')
  }

  // The virtual disk uses known fixture contents in place of a native
  // digest. Keep the scan private so callers cannot rewrite the snapshot.
  let duplicates
  function scanDuplicates() {
    const buckets = new Map(), ambiguous = ambiguousPaths()
    for (const file of indexed()) {
      const data = bytes.get(file.path)
      if (!data || file.size < 1024 ** 2 || !available(file) || !valid(file.path) || ambiguous.has(key(file.path))) continue
      const digest = JSON.stringify([file.size, data])
      if (!buckets.has(digest)) buckets.set(digest, [])
      buckets.get(digest).push({ file, from: file.path, version: version(file) })
    }
    const groups = [...buckets.values()].filter(rows => rows.length >= 2).map(rows => {
      rows.sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : 0)
      const size = rows[0].file.size
      return { size, wasted: size * (rows.length - 1), rows }
    }).sort((a, b) => b.wasted - a.wasted).slice(0, 40)
    duplicates = { revision: ++revision, groups }
    return { revision, groups: groups.map(({ size, wasted, rows }) => ({
      size, wasted, files: rows.map(row => structuredClone(row.file)),
    })) }
  }

  function trashDuplicates(id, choices, offline = false) {
    const validScan = duplicates && id === duplicates.revision &&
      new Set(choices.map(c => c.group)).size === choices.length
    const current = new Set(indexed()), ambiguous = ambiguousPaths(), selected = []
    const results = choices.map(({ group, keep }) => {
      const reject = (reason, file = null) => ({ group, moved: [], issue: { reason, file } })
      const bucket = validScan && Number.isInteger(group) && duplicates.groups[group]
      if (!bucket) return reject('stale')
      duplicates.groups[group] = null
      const { rows } = bucket
      if (!Number.isInteger(keep) || !rows[keep]) return reject('stale')
      if (group === 0 && offline) return reject('offline', keep)
      const bad = rows.findIndex(({ file, from, version: stamp }) => !current.has(file) ||
        !available(file) || ambiguous.has(key(from)) || version(file) !== stamp)
      if (bad >= 0) return reject('changed', bad)
      const moved = []
      rows.forEach((row, i) => {
        if (i !== keep) { selected.push(row); moved.push(i) }
      })
      return { group, moved, issue: null }
    })
    return { results, batch: selected.length ? trashRows(selected, 'duplicates') : null }
  }

  function trashRows(rows, operation) {
    const current = new Set(indexed()), ambiguous = ambiguousPaths()
    const batch = { revision: ++revision, at: Math.floor(Date.now() / 1000), operation,
      target: '', listsFailed: false, undoAttempted: false, rows }
    for (const [i, row] of rows.entries()) {
      const { file, from } = row
      Object.assign(row, { status: 'changed', to: '', undoable: false })
      if (!available(file) || !current.has(file) || ambiguous.has(key(from)) || version(file) !== row.version) continue
      row.to = '/.Trash/' + revision + '-' + i + '-' + file.name
      row.contents = bytes.get(from)
      bytes.delete(from)
      files.splice(files.indexOf(file), 1)
      row.status = 'done'
      row.undoable = true
    }
    changed()
    return publish(batch)
  }

  async function previewTransfer(items, target, operation, policy, collection, check) {
    pending = null
    if ((!collection && !items.length) || !['copy', 'move'].includes(operation) || !['keepBoth', 'skip'].includes(policy)) throw 'invalidTransfer'
    if (target !== '/' && !valid(target)) throw 'invalidFolder'
    const reserved = new Set(files.map(file => key(file.path)))
    const seen = new Set(), moving = operation === 'move'
    const lists = moving ? fileLists() : null
    const rows = items.map(({ id, path: from }) => {
      const name = from.slice(from.lastIndexOf('/') + 1)
      const base = target === '/' ? '/' : target + '/'
      const file = files.find(f => f.id === id && f.path === from)
      const row = { from, to: base + name, status: 'invalid', undoable: false, file }
      if (!valid(from) || seen.has(from)) return row
      seen.add(from)
      if (collection && key(from).startsWith(key(base))) row.status = 'inTarget'
      else if (!available(file)) row.status = 'missing'
      else if (moving && file.parent === target) row.status = 'same'
      else {
        row.status = 'conflict'
        for (let n = 1; n <= 10000; n++) {
          const next = n === 1 ? name : numbered(name, n)
          row.to = base + next
          if (new TextEncoder().encode(next).length > 255) { row.status = 'invalid'; break }
          if (!reserved.has(key(row.to)) && !lists?.conflicts(from, row.to)) {
            reserved.add(key(row.to))
            row.status = 'ready'
            row.version = version(file)
            break
          }
          if (policy === 'skip') break
        }
      }
      return row
    })
    pending = { revision: ++revision, target, operation, collection, check, rows, at: 0, listsFailed: false, undoAttempted: false }
    return view(pending)
  }

  let metadataReview
  async function previewMetadata(edit) {
    metadataReview = null
    const rows = previewAnnotations(edit)
    const ticket = ++revision
    if (rows.some(row => row.changed)) metadataReview = { ticket, rows }
    return { ticket, rows: structuredClone(rows) }
  }

  async function discardMetadata(ticket) {
    if (metadataReview?.ticket === ticket) metadataReview = null
  }

  async function commitMetadata(ticket) {
    if (!metadataReview || metadataReview.ticket !== ticket) throw 'stale'
    const plan = metadataReview
    metadataReview = null
    applyAnnotations(plan.rows, false)
    const changes = plan.rows.filter(row => row.changed)
    const rows = changes.map(({ path }) => ({ from: path, to: '', status: 'done', undoable: true }))
    return publish({ revision: ++revision, operation: 'metadata', at: Math.floor(Date.now() / 1000),
      target: '', rows, changes, undoAttempted: false, listsFailed: false })
  }

  async function undoMetadata(id) {
    const batch = history.find(item => item.revision === id && item.operation === 'metadata')
    if (!batch?.changes) throw 'stale'
    applyAnnotations(batch.changes, true)
    delete batch.changes
    batch.undoAttempted = true
    for (const row of batch.rows) {
      row.status = 'restored'
      row.undoable = false
    }
    return publish(batch)
  }

  async function commitTransfer(ticket, undo) {
    const batch = undo ? history.find(entry => entry.revision === ticket) : pending
    if (!batch || batch.operation === 'rename' || batch.operation === 'metadata' || batch.revision !== ticket ||
        !batch.rows.some(row => undo ? row.undoable : row.status === 'ready')) throw 'staleTransfer'
    if (!undo) batch.check?.()
    const moving = ['move', 'organize'].includes(batch.operation)
    const lists = moving ? fileLists() : null
    pending = null
    if (!undo) {
      batch.at = Math.floor(Date.now() / 1000)
    }
    batch.undoAttempted = undo
    const moves = new Map()
    for (const row of batch.rows) {
      if (undo ? !row.undoable : row.status !== 'ready') continue
      const from = undo ? row.to : row.from, to = undo ? row.from : row.to
      const file = row.file
      if (batch.operation === 'repair') {
        if (bytes.has(to) || files.some(f => f.id === file.id || f.path === to)) {
          row.status = 'repairConflict'
          continue
        }
        files.push(file)
        row.status = 'restored'
        row.undoable = false
        continue
      }
      if (batch.operation === 'trash' || batch.operation === 'duplicates') {
        if (files.some(f => key(f.path) === key(to))) { row.status = 'conflict'; continue }
        files.push(file)
        if (row.contents !== undefined) bytes.set(to, row.contents)
        row.status = 'restored'
        row.undoable = false
        continue
      }
      if (!available(file) || !files.includes(file) || version(file) !== row.version) {
        row.status = 'changed'
        continue
      }
      if (batch.operation === 'sync' && row.saved) {
        files[files.indexOf(file)] = row.saved.file
        if (row.saved.data === undefined) bytes.delete(from)
        else bytes.set(from, row.saved.data)
      } else if (!moving && undo) {
        files.splice(files.indexOf(file), 1)
        bytes.delete(from)
      } else {
        if (files.some(f => key(f.path) === key(to)) || lists?.conflicts(from, to)) {
          row.status = 'conflict'
          continue
        }
        if (!moving) {
          row.file = { ...file, id: ++nextId }
          files.push(row.file)
        } else moves.set(from, to)
        const cut = to.lastIndexOf('/')
        Object.assign(row.file, { path: to, name: to.slice(cut + 1), parent: to.slice(0, cut) || '/' })
        if (bytes.has(from)) {
          bytes.set(to, bytes.get(from))
          if (moving) bytes.delete(from)
        }
        row.version = version(row.file)
      }
      row.status = undo ? 'restored' : 'done'
      row.undoable = !undo
    }
    if (moves.size && lists.follow(moves)) batch.listsFailed = true
    changed()
    return publish(batch)
  }

  function recordArchive(operation, target, outputs, recovery, fileCount) {
    const rows = outputs.map(({ from, to, file, status, saved }) => {
      if (file) nextId = Math.max(nextId, file.id)
      return { from, to, status, file, saved, undoable: !!file, version: file && version(file) }
    })
    const batch = { revision: ++revision, at: Math.floor(Date.now() / 1000), operation, target, rows, recovery, fileCount }
    return publish(batch)
  }

  function recordIntegrity(operation, target, results) {
    const rows = results.map(([from, status]) => ({ from, status, to: '', undoable: false }))
    publish({ revision: ++revision, at: Math.floor(Date.now() / 1000), operation, target, rows })
  }

  function recordRename(report, undo, outcomes) {
    const rows = outcomes.map(({ path, to, status }, i) => ({
      from: path, to, status: report.statuses[i], undoable: status === 'done',
    }))
    // Freeze the count before a subsequent rename revokes retry permission.
    const unrestored = rows.filter(row => row.undoable).length
    if (undo) {
      const previous = history.find(b => b.renameRevision === report.revision)
      if (previous) publish(Object.assign(previous, { rows, unrestored, undoAttempted: true, listsFailed: report.listsFailed }))
      return
    }
    if (report.undoable) {
      for (const batch of history) {
        if (batch.operation === 'rename') for (const row of batch.rows) row.undoable = false
      }
    }
    publish({ revision: ++revision, renameRevision: report.revision, at: Math.floor(Date.now() / 1000),
      operation: 'rename', target: '', rows, unrestored, listsFailed: report.listsFailed, undoAttempted: false })
  }

  return { previewTransfer, commitTransfer, transferLog, recordRename, recordIntegrity, recordArchive,
    previewMetadata, discardMetadata, commitMetadata, undoMetadata,
    scanDuplicates, trashDuplicates, scanLargeFiles, previewLargeCleanup, trashLargeFiles, scanIndexRepair, cleanIndexEntries,
    previewIndexMaintenance, applyIndexMaintenance, exportIndexSummary }
}
