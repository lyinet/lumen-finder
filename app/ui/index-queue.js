import { esc } from './common.js'
import { LANG, T } from './i18n.js'

export function queueMarkup() {
  const t = T.index_queue
  return `<section class="index-queue" aria-labelledby="iq-title">
    <div class="iq-heading">
      <h4 id="iq-title">${esc(t.title)}</h4>
      <button type="button" class="btn" id="iq-toggle" disabled>${esc(t.pause)}</button>
    </div>
    <p>${esc(t.hint)}</p>
    <dl>
      <div><dt>${esc(t.pending)}</dt><dd id="iq-pending">—</dd></div>
      <div><dt>${esc(t.last)}</dt><dd id="iq-last">—</dd></div>
    </dl>
    <div id="iq-state" role="status"></div>
    <div id="iq-error" role="alert"></div>
    <button type="button" class="btn" id="iq-retry" hidden>${esc(T.retry)}</button>
  </section>`
}

const count = value => Number.isSafeInteger(value) && value >= 0
function valid(data) {
  if (!data || ![data.revision, data.pending, data.folders].every(count) || data.folders > data.pending ||
      ![data.paused, data.processing, data.needs_rescan].every(value => typeof value === 'boolean')) return false
  const { last } = data
  return last === null || !!last && ['applied', 'rescan', 'failed'].includes(last.outcome) &&
    [last.at, last.paths, last.upserted, last.removed].every(count) && last.at <= 8640000000000
}

export function indexQueueControls(api, root, { review, watchFailed }) {
  const t = T.index_queue
  const number = new Intl.NumberFormat(LANG).format
  const time = new Intl.DateTimeFormat(LANG, { dateStyle: 'short', timeStyle: 'medium' }).format
  const el = id => root.querySelector('#iq-' + id)
  const toggle = el('toggle'), retry = el('retry')
  let current, read = 0, changing = false, readFailed = false, requestError = ''

  function paint() {
    const data = readFailed ? null : current
    const last = data?.last
    toggle.disabled = !data || changing || !!review || !!watchFailed
    toggle.textContent = data?.paused ? t.resume : t.pause
    retry.hidden = !readFailed
    el('pending').textContent = data ? t.count(number(data.pending), number(data.folders)) : '—'
    const result = !last ? t.never : last.outcome === 'failed' ? t.failed
      : last.outcome === 'rescan' ? t.rescan : t.applied(number(last.paths), number(last.upserted), number(last.removed))
    el('last').textContent = !data ? '—' : last ? time(last.at * 1000) + ' · ' + result : result
    const mode = !data ? '' : data.processing ? (data.paused ? t.pausing : t.processing)
      : data.paused ? t.paused : data.pending || data.needs_rescan ? t.running : t.empty
    el('state').textContent = [review ? T.scope_warning : watchFailed ? '' : mode,
      data?.needs_rescan && t.reconcile].filter(Boolean).join(' ')
    el('error').textContent = [watchFailed && T.bg_watch_error, readFailed && T.status_error,
      requestError, data?.paused && last?.outcome === 'failed' && t.retryHint].filter(Boolean).join(' ')
  }

  // Events and command replies may cross. Only a newer snapshot can replace
  // state. A fresh read at the same revision also clears a transient error.
  function receive(data) {
    if (root.isConnected === false || data?.revision < current?.revision) return
    readFailed = !valid(data)
    requestError = ''
    if (!readFailed) current = data
    paint()
  }

  async function refresh() {
    const ticket = ++read, before = current
    retry.disabled = true
    try {
      const data = await api.indexQueue()
      if (ticket === read && (current === before || valid(data))) receive(data)
    } catch {
      if (ticket === read && current === before) receive(null)
    } finally {
      if (ticket === read) retry.disabled = false
    }
  }

  toggle.onclick = async () => {
    if (toggle.disabled || root.isConnected === false) return
    const desired = !current.paused
    changing = true
    requestError = ''
    paint()
    try {
      receive(await api.setQueuePaused(desired))
      if (!readFailed && current.paused !== desired) requestError = t.conflict
    } catch {
      // The command might have applied before the reply was lost.
      await refresh()
      if (!readFailed && current.paused !== desired) requestError = t.controlFailed
    } finally {
      changing = false
      paint()
    }
  }
  retry.onclick = refresh
  paint()
  return { receive, refresh, watcher(failed) {
    if (watchFailed !== failed) { watchFailed = failed; paint() }
  } }
}
