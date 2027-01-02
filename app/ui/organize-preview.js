// Browser fixture. Native plans and regex matching live in Rust.
const storageKey = 'lumen.organize.rules.v1'
const key = path => path.normalize('NFC').toLowerCase()
function compile(rules) {
  if (!Array.isArray(rules) || rules.length > 100) throw 'ruleInvalid'
  return rules.map(r => {
    const ext = r.extensions.split(/[,，]/).map(x => x.trim().replace(/^\.+/, '').toLowerCase()).filter(Boolean)
    if (!r.name.trim() || !r.target.trim() || ['.', '..'].includes(r.target) || /[\\/\0]/.test(r.target) ||
      r.target.startsWith('.lumen-sync-') || r.pattern.length > 512 || (r.extensions.trim() && !ext.length) ||
      (r.min != null && r.max != null && r.min > r.max) || (r.since != null && r.until != null && r.since > r.until)) throw 'ruleInvalid'
    let pattern
    try { if (r.regex) pattern = new RegExp(r.pattern, 'iu') } catch { throw 'patternInvalid' }
    return { rule: r, matches: f => r.enabled && (!ext.length || ext.includes(f.ext.toLowerCase())) &&
      (!r.kind || r.kind === f.kind) && (r.min == null || f.size >= r.min) && (r.max == null || f.size <= r.max) &&
      (r.since == null || f.mtime >= r.since) && (r.until == null || f.mtime <= r.until) &&
      (pattern ? pattern.test(f.name) : f.name.toLowerCase().includes(r.pattern.toLowerCase())) }
  })
}

export function mockOrganize(files, bytes, lists, record) {
  let pending, next = 0
  const version = f => JSON.stringify([f.path, f.size, f.mtime, f.offline, f.cloud, f.missing, bytes.get(f.path)])
  return async ({ action, rules, source, revision }) => {
    if (action === 'load') {
      try { return JSON.parse(localStorage.getItem(storageKey) ?? '[]') } catch { throw 'storage' }
    }
    if (action === 'save') {
      compile(rules)
      try { localStorage.setItem(storageKey, JSON.stringify(rules)) } catch { throw 'storage' }
      pending = null
      return
    }
    const tracked = lists()
    const occupied = new Set(files.map(f => key(f.path)))
    const conflict = (from, to) => occupied.has(key(to)) || occupied.has(key(to.slice(0, to.lastIndexOf('/')))) || tracked.conflicts(from, to)
    if (action === 'preview') {
      pending = null
      const compiled = compile(rules)
      const seen = new Set(), duplicates = new Set()
      const input = files.filter(f => f.parent === source && !f.missing && !f.cloud && !f.offline)
      for (const f of input) {
        if (seen.has(key(f.path))) duplicates.add(key(f.path))
        seen.add(key(f.path))
      }
      const rows = input.sort((a, b) => a.path.localeCompare(b.path)).map(f => {
        const rule = compiled.find(m => m.matches(f))?.rule
        const from = f.path, to = rule ? source + '/' + rule.target + '/' + f.name : ''
        const status = !rule ? 'unmatched' : duplicates.has(key(from)) || conflict(from, to) ? 'conflict' : 'ready'
        return { from, to, rule: rule?.name ?? null, status, file: f, version: version(f) }
      })
      pending = { revision: ++next, source, rows }
      return { revision: next, source, rows: rows.map(({ from, to, rule, status }) => ({ from, to, rule, status })) }
    }
    if (action !== 'commit' || !pending || revision !== pending.revision || !pending.rows.some(r => r.status === 'ready')) throw 'staleTransfer'
    const plan = pending, moves = new Map()
    pending = null
    const outputs = plan.rows.map(({ from, to, status, file, version: before }) => {
      if (status !== 'ready') return { from, to, status }
      if (!files.includes(file) || version(file) !== before) return { from, to, status: 'changed' }
      if (conflict(from, to)) return { from, to, status: 'conflict' }
      moves.set(from, to)
      occupied.add(key(to))
      Object.assign(file, { path: to, parent: to.slice(0, to.lastIndexOf('/')) })
      if (bytes.has(from)) { bytes.set(to, bytes.get(from)); bytes.delete(from) }
      return { from, to, status: 'done', file }
    })
    const batch = record('organize', plan.source, outputs)
    if (moves.size) batch.listsFailed = tracked.follow(moves)
    return batch
  }
}
