import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'

const states = ['damaged', 'missing', 'added', 'intact']

// Both the immediate result and the transfer log use the same status vocabulary.
export function integritySummary(rows) {
  const counts = new Map(states.map(key => [key, 0]))
  for (const [, key] of rows) counts.set(key, counts.get(key) + 1)
  return states.map(key => T.integrity[key] + ' ' + counts.get(key)).join(' · ')
}

export function integrityRows(rows) {
  return rows.map(([path, status]) => `<div class="rename-row${['damaged', 'missing'].includes(status) ? ' rename-issue' : ''}">
    <bdi>${esc(path)}</bdi><strong>${esc(T.integrity[status])}</strong></div>`).join('')
}

export function showIntegrityDialog(files, download, onClose, showLog) {
  const t = T.integrity
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="im-title">
    <div class="modal-card matches-card transfer-card integrity-card">
      <div class="matches-head"><h3 id="im-title">${esc(t.title)}</h3>
        <button class="btn small" id="im-close">${esc(T.share_close)}</button></div>
      <div>
        <div class="xf-controls">
          <label>${esc(t.name)}<input id="im-name" maxlength="100" placeholder="${esc(t.automatic)}"></label>
          <button class="btn" id="im-create">${esc(t.create(files.length))}</button>
          <button class="btn" id="im-folder">${esc(t.folder)}</button>
        </div>
        <p>${esc(t.help)}</p>
      </div>
      <div class="xf-controls">
        <label>${esc(t.saved)}<select id="im-saved"></select></label>
        <button class="btn primary" id="im-verify">${esc(t.verify)}</button>
        <button class="btn" id="im-import">${esc(t.importFile)}</button>
        <input id="im-input" type="file" accept=".json,application/json" aria-label="${esc(t.importFile)}" hidden>
      </div>
      <div id="im-scope" class="xf-folder" dir="auto"></div>
      <div id="im-status" role="status"></div>
      <div id="im-error" role="alert"></div>
      <select id="im-filter" aria-label="${esc(t.filter)}" hidden>
        ${['all', ...states].map(s => `<option value="${s}">${esc(t[s])}</option>`).join('')}
      </select>
      <div id="im-list" tabindex="0"></div>
      <div class="modal-acts">
        <button class="btn small" id="im-log">${esc(T.file_transfer.log)}</button>
        <span class="grow"></span>
        <button class="btn small" id="im-export">${esc(t.exportFile)}</button>
        <button class="btn small danger" id="im-delete">${esc(t.remove)}</button>
        <button class="btn small" id="im-cancel" hidden>${esc(T.file_transfer.cancel)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = id => modal.querySelector('#im-' + id)
  const select = el('saved'), filter = el('filter'), list = el('list')
  const status = el('status'), error = el('error'), input = el('input')
  let current, report, busy = false, closed = false, confirming = false
  function close() {
    if (closed) return
    closed = true
    release()
    modal.remove()
    onClose()
  }
  const release = trapFocus(modal, close, '#im-close')
  el('close').onclick = close
  el('log').onclick = () => { if (!busy && !closed) { close(); showLog() } }

  function controls() {
    for (const key of ['name', 'folder', 'import', 'log', 'filter']) el(key).disabled = busy
    el('create').disabled = busy || !files.length
    for (const key of ['saved', 'verify', 'export', 'delete']) el(key).disabled = busy || !current
    el('cancel').hidden = !confirming
    el('delete').textContent = confirming ? t.confirm : t.remove
  }

  function display() {
    const m = current?.manifest
    el('scope').textContent = m ? m.folder || t.selection : ''
    filter.hidden = !report
    if (report) {
      list.innerHTML = integrityRows(filter.value === 'all' ? report : report.filter(([, s]) => s === filter.value))
    } else {
      list.innerHTML = m?.files.map(f => `<div class="im-file"><bdi>${esc(f.path)}</bdi><code>${esc(f.sha256)}</code></div>`).join('') ?? ''
    }
    list.scrollTop = 0
  }
  filter.onchange = display

  async function submit(build) {
    if (busy || closed) return
    const previous = confirming ? (report ? integritySummary(report) : t.review) : status.textContent
    busy = true
    confirming = false
    controls()
    error.textContent = ''
    status.textContent = t.working
    try {
      const request = await build()
      if (closed || !request) { status.textContent = previous; return }
      if (request.kind === 'verify') {
        // Never leave an old success report visible after a failed recheck.
        report = null
        display()
      }
      const result = await api.fileIntegrity(request)
      if (closed) return
      if (request.kind === 'export') {
        if (result.preview) download(result.preview, 'application/json;charset=utf-8', 'lumen-sha256.json')
        status.textContent = result.download ? t.downloaded(result.download) : t.started
        return
      }
      current = result.current
      report = result.report
      filter.value = 'all'
      select.innerHTML = result.list.map(s =>
        `<option value="${esc(s.id)}">${esc(s.name)} · ${s.count}</option>`).join('')
      select.value = current?.id ?? ''
      display()
      if (request.kind === 'create') el('name').value = ''
      status.textContent = report ? integritySummary(report)
        : request.kind === 'import' ? t.imported
        : request.kind === 'create' ? t.integrityCreate
        : request.kind === 'delete' ? t.integrityDelete
        : current ? t.review : t.empty
    } catch (e) {
      select.value = current?.id ?? ''
      status.textContent = ''
      error.textContent = ['limit', 'unavailable', 'busy', 'invalid', 'storage', 'stale'].includes(e) ? t[e] : t.error
    } finally {
      busy = false
      controls()
    }
  }

  function create(folder) {
    const items = folder ? [] : files.map(({ id, path }) => [id, path])
    const first = (folder || files[0].path).split('/').pop()
    const stamp = new Date().toLocaleString(LANG)
    const name = el('name').value.trim() || [...first].slice(0, 60).join('') + ' · ' + stamp
    return { kind: 'create', name, folder, items }
  }
  el('create').onclick = () => files.length && submit(() => create(null))
  el('folder').onclick = () => submit(async () => {
    const path = await api.pickFolder()
    return path ? create(path) : null
  })
  select.onchange = () => submit(() => ({ kind: 'open', id: select.value }))
  el('verify').onclick = () => submit(() => ({ kind: 'verify', id: current.id }))
  el('export').onclick = () => submit(() => ({ kind: 'export', id: current.id }))
  el('import').onclick = () => { input.value = ''; input.click() }
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file) return
    return submit(async () => {
      if (file.size > 4 * 1024 * 1024) throw 'limit'
      return { kind: 'import', json: await file.text() }
    })
  }
  el('delete').onclick = event => {
    if (busy || closed || !current || event?.detail > 1) return
    if (confirming) return submit(() => ({ kind: 'delete', id: current.id }))
    confirming = true
    status.textContent = t.deleteHint
    controls()
  }
  el('cancel').onclick = () => {
    confirming = false
    status.textContent = report ? integritySummary(report) : t.review
    controls()
  }
  return submit(() => ({ kind: 'open' }))
}
