import { h } from './dialog.js'
import { esc } from './common.js'
import { LANG, T } from './i18n.js'
import { active, ended, scanLabel } from './tasks.js'
import { indexQueueControls, queueMarkup } from './index-queue.js'

const validCount = n => Number.isSafeInteger(n) && n >= 0
const validTime = n => validCount(n) && n <= 8640000000000

// Keep the status read independent of the settings snapshot and of any
// unsaved changes in the exclusion editor. A retry never rebuilds that form.
export function indexHealthPanel(api, { scan, review, watchFailed, sync }) {
  const t = T.index_health
  const number = new Intl.NumberFormat(LANG)
  const date = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium', timeStyle: 'medium' })
  const time = value => date.format(value * 1000)
  const root = h(`<section class="field index-health" aria-labelledby="ih-title">
    <h3 id="ih-title">${esc(t.title)}</h3>
    <dl id="ih-stats">
      <div><dt>${esc(t.files)}</dt><dd id="ih-files">—</dd></div>
      <div><dt>${esc(t.last)}</dt><dd id="ih-last">—</dd></div>
      <div><dt>${esc(t.hits)}</dt><dd id="ih-hits">—</dd></div>
    </dl>
    <p>${esc(t.scope)}</p>
    ${queueMarkup()}
    <h4 id="ih-errors-title">${esc(t.errors)}</h4>
    <div id="ih-errors" aria-labelledby="ih-errors-title"></div>
    <div class="ih-controls">
      <button type="button" class="btn primary" id="set-rescan">${esc(T.set_rescan)}</button>
      <button type="button" class="btn" id="ih-repair" aria-haspopup="dialog">${esc(T.index_repair.title)}</button>
      <button type="button" class="btn" id="ih-log" aria-haspopup="dialog">${esc(T.file_transfer.log)}</button>
      <button type="button" class="btn" id="ih-refresh">${esc(t.refresh)}</button>
    </div>
    <div id="ih-status" role="status"></div>
    <div id="ih-error" role="alert"></div>
  </section>`)
  const el = id => root.querySelector('#ih-' + id)
  const queue = indexQueueControls(api, root, { review, watchFailed })
  const rescan = root.querySelector('#set-rescan'), reload = el('refresh')
  let revision = 0, starting = false, loading = false, readFailed = false
  let requestError = '', empty = false

  function status() {
    rescan.disabled = review || starting || active(scan)
    el('repair').disabled = rescan.disabled
    reload.disabled = loading
    reload.textContent = readFailed ? T.retry : t.refresh
    root.setAttribute('aria-busy', String(loading))
    el('status').textContent = review ? T.scope_warning
      : active(scan) ? scan.status === 'stopping' ? T.bg_stopping : scanLabel(scan.progress)
      : starting ? t.starting : loading ? T.summary_loading
      : scan?.report?.cancelled ? T.bg_stopped : empty ? T.index_empty_title : ''
    el('error').textContent = [readFailed && T.status_error, requestError,
      scan?.status === 'failed' && T.scan_err].filter(Boolean).join(' ')
  }

  function paint(data) {
    const { files, last_scan_at: last, exclusion_hits: hits, errors } = data
    if (!validCount(files) || (last !== null && !validTime(last)) ||
        (hits !== null && !validCount(hits)) || !Array.isArray(errors)) throw new Error('invalid_health')
    const items = errors.map(({ at, kind, count }) => {
      if (!validTime(at) || !validCount(count) || !count) throw new Error('invalid_issue')
      const label = Object.hasOwn(t.issues, kind) ? t.issues[kind] : t.issues.failed
      return { at, label, count }
    }).sort((a, b) => b.at - a.at).slice(0, 10)
    empty = files === 0
    el('files').textContent = number.format(files)
    el('last').textContent = last === null ? t.never : time(last)
    el('hits').textContent = hits === null ? t.unknown : number.format(hits)
    el('errors').innerHTML = items.length ? `<ol>${items.map(item =>
      `<li><time>${esc(time(item.at))}</time><span>${esc(item.label)}</span><b>× ${number.format(item.count)}</b></li>`
    ).join('')}</ol>` : `<p>${esc(t.clean)}</p>`
  }

  async function refresh() {
    const request = ++revision
    loading = true
    readFailed = false
    status()
    try {
      const data = await api.indexHealth()
      if (revision !== request || root.isConnected === false) return
      paint(data)
    } catch {
      if (revision !== request || root.isConnected === false) return
      readFailed = true
      empty = false
      for (const field of ['files', 'last', 'hits']) el(field).textContent = '—'
      el('errors').innerHTML = ''
    } finally {
      if (revision === request) { loading = false; status() }
    }
  }

  function update(next) {
    // Content and semantic progress events also carry the unchanged scan.
    // Avoid re-announcing its final status on every background update.
    if (!active(next) && scan?.id === next?.id && scan?.status === next?.status) return
    const completed = ended(scan, next)
    scan = next
    if (active(next) || completed) requestError = ''
    status()
    if (completed) return refresh()
  }

  reload.onclick = () => { queue.refresh(); return refresh() }
  rescan.onclick = async () => {
    if (rescan.disabled || root.isConnected === false) return
    const previous = scan?.id
    starting = true
    requestError = ''
    status()
    try {
      await api.startScan()
      const snapshot = await sync()
      // The command can be ignored during an index rebuild. The revisioned
      // task stream, including a fast completion, confirms acceptance.
      if (!active(scan) && previous === scan?.id) requestError = snapshot ? t.notStarted : T.status_error
    } catch {
      requestError = t.notStarted
    } finally {
      starting = false
      status()
    }
  }
  status()
  return { root, refresh, update, queue }
}
