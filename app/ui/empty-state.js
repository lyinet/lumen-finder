// Keep empty-state decisions independent from the DOM so every surface can
// explain the same indexing condition and offer the same next step.
const active = task => task?.status === 'running' || task?.status === 'stopping'
const count = value => Number.isFinite(Number(value)) ? Number(value) : 0

export function deriveEmptyState({ snapshot, tasks, query = '', hasFilter = false, semantic = false, error = false } = {}) {
  const snap = snapshot || {}
  const config = snap.config || {}
  const currentTasks = tasks || snap.tasks || {}
  const scan = currentTasks.scan || {}
  const content = currentTasks.content || {}
  const meaning = currentTasks.semantic || {}
  const trimmed = String(query).trim()
  const hasQuery = !!trimmed
  const indexed = Math.max(count(snap.status?.files), count(scan.progress?.files_indexed))
  const scanning = !!snap.scanning || active(scan)
  const contentEnabled = config.content_search !== false
  const meaningEnabled = config.semantic !== false
  const contentFiles = snap.status?.content_files
  const contentPending = contentEnabled && indexed > 0 && (
    active(content) || (typeof contentFiles === 'number' && contentFiles < indexed)
  )
  const meaningFiles = count(snap.semanticFiles)
  const meaningPending = meaningEnabled && snap.semanticReady !== false && indexed > 0 && (
    active(meaning) || meaningFiles < indexed
  )

  if (error) return { id: 'search-error', actions: ['retry'] }
  if (config.scope_needs_review) return { id: 'scope', actions: ['choose-folder'] }
  if (!indexed) {
    if (snap.fullDiskAccess === false) return { id: 'permission', actions: ['grant-access'] }
    if (scanning) return { id: 'scanning', actions: ['progress'] }
    if (scan.status === 'failed') return { id: 'scan-error', actions: ['retry'] }
    return { id: 'index-empty', actions: ['start-scan'] }
  }
  if (scanning && (hasQuery || hasFilter)) return { id: 'scanning', actions: ['progress'] }
  if (semantic) {
    if (!meaningEnabled || snap.semanticReady === false) return { id: 'semantic-unavailable', actions: ['settings'] }
    if (meaning.status === 'failed' || meaning.report?.failed) return { id: 'semantic-error', actions: ['retry'] }
    if (meaningPending) return { id: 'semantic-pending', actions: [active(meaning) ? 'progress' : 'retry-index'] }
    if (hasQuery) return { id: 'semantic-no-results', actions: ['keywords'] }
    return null
  }
  if (!hasQuery && !hasFilter) return null
  if (content.status === 'failed' || content.report?.failed) return { id: 'content-error', actions: ['retry'] }
  if (contentPending && hasQuery) return { id: 'content-pending', actions: [active(content) ? 'progress' : 'retry-index'] }
  return {
    id: 'no-results',
    actions: [hasFilter ? 'clear-filters' : null, hasQuery ? 'clear-query' : null].filter(Boolean),
  }
}
