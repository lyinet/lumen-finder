// POSIX metadata only. Owner access is derived from mode bits, independent
// of the running process's privileges, ACLs and mount restrictions.
export const auditLimit = 5000
export const auditIssues = [
  'worldWritable', 'empty', 'readOnly', 'special', 'otherOwner', 'unknownOwner',
  'unknownMode', 'symlink', 'unavailable', 'unsupported', 'hardLink',
]
const types = { [0o100000]: 'file', [0o040000]: 'directory', [0o120000]: 'symlink' }
const validId = value => Number.isInteger(value) && value >= 0 && value < 0xffffffff
const validMode = value => Number.isInteger(value) && value >= 0 && value <= 0xffff
const octal = value => value.toString(8).padStart(4, '0')

export function symbolicMode(mode) {
  return [6, 3, 0].map((shift, i) => {
    const bits = mode >> shift
    const special = mode & (0o4000 >> i)
    const exec = special ? (i === 2 ? 't' : 's') : 'x'
    return (bits & 4 ? 'r' : '-') + (bits & 2 ? 'w' : '-') +
      (bits & 1 ? exec : special ? exec.toUpperCase() : '-')
  }).join('')
}

export function auditEntry(entry, viewerUid) {
  const { path, mode, uid, gid, links } = entry
  const type = validMode(mode) ? mode & 0o170000 : 0
  const inferred = type ? (types[type] || 'unsupported') : null
  const kind = entry.kind ?? inferred ?? 'file'
  const row = {
    path, kind, uid: validId(uid) ? uid : null, gid: validId(gid) ? gid : null,
    mode: null, readable: null, writable: null, executable: null, issues: [], proposed: null,
  }
  const { issues } = row
  // Never use link permissions (often 0777) to describe a target.
  if (kind === 'symlink' || inferred === 'symlink') {
    row.kind = 'symlink'
    issues.push('symlink')
    return row
  }
  if (kind === 'unavailable' || !['file', 'directory'].includes(kind) || (inferred && inferred !== kind)) {
    row.kind = kind === 'unavailable' ? kind : 'unsupported'
    issues.push(row.kind)
    return row
  }
  if (!validId(uid) || !validId(viewerUid)) issues.push('unknownOwner')
  else if (uid !== viewerUid) issues.push('otherOwner')
  if (kind === 'file' && links > 1) issues.push('hardLink')
  if (!validMode(mode)) {
    issues.push('unknownMode')
    return row
  }
  const bits = mode & 0o7777
  row.mode = bits
  row.readable = Boolean(bits & 0o400)
  row.writable = Boolean(bits & 0o200)
  row.executable = Boolean(bits & 0o100)
  if (bits & 0o002) issues.push('worldWritable')
  if (!(bits & 0o777)) issues.push('empty')
  else if (row.readable && !row.writable) issues.push('readOnly')
  if (bits & 0o7000) issues.push('special')
  // Advice is restricted to ordinary single-link files owned by this user.
  // Never propose new group/other rights, ownership or executable bits.
  if (kind === 'file' && links === 1 && validId(uid) && uid === viewerUid &&
      !(bits & 0o7000) && (row.readable || bits === 0)) {
    let next = bits & ~0o002
    if (bits === 0 || !row.writable) next |= 0o600
    if (next !== bits) row.proposed = next
  }
  return row
}

export function displayMode(mode) {
  return mode == null ? '—' : octal(mode) + '  ' + symbolicMode(mode)
}

export function auditScope(hits, selectedPaths) {
  const selected = selectedPaths.size > 0
  const seen = new Set(), items = []
  for (const { id, path } of hits) {
    if ((selected && !selectedPaths.has(path)) || seen.has(path)) continue
    seen.add(path)
    if (items.length === auditLimit) return { items, selected, truncated: true }
    items.push({ id, path })
  }
  return { items, selected, truncated: false }
}

// A plan belongs to exactly one scan. Rehearse on copies so one undo
// restores the entire reviewed batch without touching files or search hits.
export function auditSession(report) {
  const { entries, viewerUid } = report
  const original = entries.map(entry => auditEntry(entry, viewerUid))
  const plan = original.filter(row => row.proposed !== null)
  const flagged = original.filter(row => row.issues.length).length
  let rows = original
  return {
    original, plan, flagged,
    get rows() { return rows },
    get applied() { return rows !== original },
    preview() {
      if (!plan.length || rows !== original) return
      rows = original.map((row, i) => row.proposed === null ? row :
        auditEntry({ ...entries[i], mode: row.proposed }, viewerUid))
    },
    undo() { rows = original },
  }
}
