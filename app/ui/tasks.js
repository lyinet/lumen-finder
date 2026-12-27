// Task snapshots are complete and revisioned. A slow command response must
// never put the UI back in a state superseded by a newer event.
import { LANG, T } from './i18n.js'

const fmt = n => Number(n).toLocaleString(LANG)
export const newer = (before, next) => !!next && (!before || next.revision > before.revision)
export const active = task => task?.status === 'running' || task?.status === 'stopping'
export const canBrowse = task => task?.status === 'running' && task.progress?.phase !== 'cancelled' && task.progress?.files_indexed > 0
export const ended = (before, next) => !!next && !active(next) &&
  (active(before) || (before?.id !== next.id && next.id > 0))

export function scanLabel(p) {
  if (!p) return T.scan_title
  if (p.phase === 'waiting') return T.scan_wait
  const count = T.scan_counts(fmt(p.files_found), fmt(p.files_indexed))
  return ['finishing', 'done'].includes(p.phase) ? T.scan_finishing + ' · ' + count : count
}

export function taskView(tasks, hold, config = {}) {
  const { scan, content, semantic, stopped, watch_failed } = tasks || {}
  const scanning = active(scan)
  const reading = active(content) && config.content_search !== false
  const learning = active(semantic) && config.semantic !== false
  const busy = scanning || reading || learning
  const stopping = [scan, content, semantic].some(t => t?.status === 'stopping')
  const details = [], errors = []
  if (scanning) details.push(scanLabel(scan.progress))
  if (reading) {
    const p = content.progress
    details.push(p?.total ? T.bg_reading(fmt(p.done), fmt(p.total)) : T.bg_preparing)
    if (p?.images_total) details.push(T.bg_ocr(fmt(p.images_done), fmt(p.images_total)))
  }
  if (learning) {
    const p = semantic.progress
    details.push(p?.total ? T.bg_learning(fmt(p.done), fmt(p.total)) : T.bg_model)
  }
  if (hold && (reading || learning || hold === 'user')) details.unshift(T.hold[hold])
  if (scan?.status === 'failed') errors.push(T.scan_err)
  if (content?.status === 'failed' && config.content_search !== false) errors.push(T.bg_read_error)
  if (semantic?.status === 'failed' && config.semantic !== false) errors.push(T.bg_model_error)
  if (watch_failed) errors.push(T.bg_watch_error)
  const contentFailed = Math.max(0, (content?.report?.failed || 0) - (content?.report?.ocr_failed || 0))
  if (contentFailed && !content.report.cancelled && config.content_search !== false)
    errors.push(T.bg_read_failed(fmt(contentFailed)))
  if (content?.report?.ocr_failed && !content.report.cancelled && config.content_search !== false)
    errors.push(T.bg_ocr_failed(fmt(content.report.ocr_failed)))
  if (semantic?.report?.failed && !semantic.report.cancelled && config.semantic !== false)
    errors.push(T.bg_model_failed(fmt(semantic.report.failed)))
  const interrupted = stopped || scan?.report?.cancelled
  const contentError = config.content_search !== false && (content?.status === 'failed' || content?.report?.failed)
  const semanticError = config.semantic !== false && (semantic?.status === 'failed' || semantic?.report?.failed)
  const retryJob = scan?.status === 'failed' || interrupted ? 'scan' : contentError ? 'content' : semanticError ? 'semantic' : null
  if (stopping) details.unshift(T.bg_stopping)
  else if (interrupted) details.unshift(T.bg_stopped)
  const line = [...errors, ...details].join(' · ')
  return { scanning, reading, learning, busy, stopping, line, error: !!errors.length,
    retry: !busy && (interrupted || !!errors.length), retryJob, background: reading || learning }
}
