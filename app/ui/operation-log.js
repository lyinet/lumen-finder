// Dates in the log and the two calendar controls use the same local day.
// Compare calendar labels so daylight-saving transitions need no 24 h offset.
export function filterBatches(entries, type, since, until) {
  return entries.filter(batch => {
    if (type && batch.operation !== type) return false
    if (!since && !until) return true
    const at = new Date(batch.at * 1000)
    const day = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(n => String(n).padStart(2, '0')).join('-')
    return (!since || day >= since) && (!until || day <= until)
  })
}

// Local browser demo only. The desktop journal lives in the native app.
// Persist display fields, never files, file contents, callbacks or undo tickets.
const limit = 20
function snapshot(batch) {
  const { at, operation, target, fileCount, collection, recovery, rows, undoAttempted, listsFailed } = batch
  if (typeof operation !== 'string' || typeof target !== 'string' || !Array.isArray(rows) ||
      !Number.isSafeInteger(at) || !Number.isFinite(new Date(at * 1000).getTime())) throw new Error('logStorage')
  const details = rows.map(({ from, to, status }) => {
    if (![from, to, status].every(v => typeof v === 'string')) throw new Error('logStorage')
    return { from, to, status }
  })
  const record = { at, operation, target, rows: details, fileCount: Number.isSafeInteger(fileCount) ? fileCount : rows.length,
    unrestored: Number.isSafeInteger(batch.unrestored) ? batch.unrestored : rows.filter(row => row.undoable).length,
    historical: true, undoAttempted: !!undoAttempted, listsFailed: !!listsFailed }
  if (typeof recovery === 'string') record.recovery = recovery
  if (collection) {
    const { id, name, automatic, policy } = collection
    record.collection = { id, name, automatic, policy }
  }
  return record
}

export function previewJournal(key, view) {
  const history = []
  let previous = [], failed = false
  if (key) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]')
      if (!Array.isArray(saved)) throw new Error('logStorage')
      for (const entry of saved.slice(0, limit)) {
        try { previous.push(snapshot(entry)) } catch { failed = true }
      }
    } catch { failed = true }
  }
  function publish(batch) {
    if (!history.includes(batch)) history.unshift(batch)
    if (history.length > limit) history.pop()
    previous = previous.slice(0, limit - history.length)
    if (key) {
      try { localStorage.setItem(key, JSON.stringify([...history.map(snapshot), ...previous])) }
      catch { failed = true }
    }
    const result = view(batch)
    if (failed) result.storageFailed = true
    return result
  }
  async function transferLog() {
    const entries = [...history.map(view), ...structuredClone(previous)]
    if (failed && entries.length) entries[0].storageFailed = true
    if (failed && !entries.length) throw 'logStorage'
    return entries
  }
  return { history, publish, transferLog }
}
