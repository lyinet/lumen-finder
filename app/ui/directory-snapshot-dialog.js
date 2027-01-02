import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'

const kinds = ['added', 'deleted', 'modified']
const pageSize = 50

export function showDirectorySnapshots(onClose) {
  const t = T.directory_snapshots
  const date = new Intl.DateTimeFormat(LANG, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
  const number = new Intl.NumberFormat(LANG).format
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="ds-title">
    <div class="modal-card matches-card transfer-card snapshot-card">
      <div class="matches-head"><h3 id="ds-title">${esc(t.title)}</h3>
        <button class="btn small" id="ds-close">${esc(T.share_close)}</button></div>
      <div id="ds-controls" class="xf-controls">
        <label>${esc(t.saved)}<select id="ds-saved"></select></label>
        <button class="btn primary" id="ds-compare">${esc(t.compare)}</button>
        <button class="btn" id="ds-pick">${esc(t.pick)}</button>
      </div>
      <div id="ds-info">
        <bdi id="ds-root"></bdi>
        <p>${esc(t.help)}</p>
      </div>
      <div id="ds-editor" hidden>
        <label id="ds-label">${esc(t.name)}<input id="ds-name" maxlength="100" autocomplete="off"></label>
        <p id="ds-warning" hidden></p>
        <div class="modal-acts">
          <button class="btn" id="ds-cancel">${esc(T.file_transfer.cancel)}</button>
          <button class="btn primary" id="ds-save">${esc(t.save)}</button>
          <button class="btn danger" id="ds-confirm" hidden>${esc(t.confirm)}</button>
        </div>
      </div>
      <div id="ds-status" role="status" aria-atomic="true"></div>
      <div id="ds-error" role="alert"></div>
      <div class="modal-acts" id="ds-filters" role="group" aria-label="${esc(t.filter)}" hidden>
        ${['all', ...kinds].map(k => `<button class="btn small" id="ds-${k}" aria-pressed="false"></button>`).join('')}
      </div>
      <div id="ds-list" tabindex="0" aria-label="${esc(t.results)}" hidden></div>
      <div class="modal-acts" id="ds-actions">
        <button class="btn small" id="ds-rename">${esc(t.rename)}</button>
        <button class="btn small danger" id="ds-delete">${esc(t.remove)}</button>
        <span class="grow"></span>
        <div id="ds-pages" hidden>
          <button class="btn small" id="ds-prev">${esc(T.folder_summary.previous)}</button>
          <span id="ds-page" aria-live="polite"></span>
          <button class="btn small" id="ds-next">${esc(T.folder_summary.next)}</button>
        </div>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = id => modal.querySelector('#ds-' + id)
  const select = el('saved'), list = el('list'), name = el('name')
  const status = el('status'), error = el('error')
  let snapshots = [], current, changes = null, visible = [], page = 0, filter = 'all'
  let busy = false, closed = false, edit = null

  function close() {
    if (closed || (busy && edit)) return
    closed = true
    release()
    modal.remove()
    onClose()
  }
  const release = trapFocus(modal, close, '#ds-close')
  el('close').onclick = close

  function controls() {
    el('close').disabled = !!edit && busy
    el('controls').hidden = !!edit
    el('actions').hidden = !!edit || !current
    el('editor').hidden = !edit
    select.disabled = busy || !current
    el('pick').disabled = busy
    for (const key of ['compare', 'rename', 'delete']) el(key).disabled = busy || !current
    for (const key of ['save', 'cancel', 'name', 'confirm']) el(key).disabled = busy
    const deleting = edit?.kind === 'delete'
    el('warning').hidden = el('confirm').hidden = !deleting
    el('label').hidden = el('save').hidden = deleting
    el('root').textContent = edit?.root ?? current?.root ?? ''
  }

  function metadata(stamp) {
    const fraction = stamp.nanos ? '.' + String(stamp.nanos).padStart(9, '0').replace(/0+$/, '') : ''
    return number(stamp.size) + ' ' + t.bytes + ' · ' + date.format(stamp.seconds * 1000) + fraction
  }

  function row(change, i) {
    const { path, kind, before, after, parent } = change
    const line = (label, value) => `<span>${esc(label)} · ${esc(metadata(value))}</span>`
    const action = parent ? t.parent : T.menu_reveal
    return `<div class="ds-row">
      <div class="ds-meta">
        <bdi>${esc(path)}</bdi>
        ${before ? line(t.before, before) : ''}
        ${after ? line(t.after, after) : ''}
      </div>
      <div class="ds-kind">
        <strong class="ds-${kind}">${esc(t[kind])}</strong>
        <button class="btn small" data-reveal="${i}" title="${esc(parent || path)}"
          aria-label="${esc(action + ' · ' + path)}">${esc(action)}</button>
      </div>
    </div>`
  }

  function renderResults() {
    const show = !edit && !!changes?.length
    el('filters').hidden = list.hidden = !show
    el('pages').hidden = true
    if (!show) {
      visible = []
      list.innerHTML = ''
      return
    }
    const groups = { all: changes, added: [], deleted: [], modified: [] }
    for (const change of changes) groups[change.kind].push(change)
    for (const [key, rows] of Object.entries(groups)) {
      const button = el(key)
      button.textContent = t[key] + ' ' + number(rows.length)
      button.setAttribute('aria-pressed', String(key === filter))
      button.disabled = !rows.length
    }
    const rows = groups[filter]
    const pages = Math.ceil(rows.length / pageSize)
    visible = rows.slice(page * pageSize, (page + 1) * pageSize)
    list.innerHTML = visible.map(row).join('')
    list.scrollTop = 0
    el('pages').hidden = pages <= 1
    el('page').textContent = (page + 1) + ' / ' + pages
    el('prev').disabled = page === 0
    el('next').disabled = page + 1 >= pages
  }

  function summary() {
    return !current ? t.empty : !changes ? t.ready : !changes.length ? t.same : t.changed(changes.length)
  }

  function begin(kind, root = current.root) {
    edit = { kind, root }
    name.value = kind === 'capture' ? [...root.split('/').pop()].slice(0, 100).join('') : current.name
    el('warning').textContent = kind === 'delete' ? t.deleteHint(current.name) : ''
    error.textContent = status.textContent = ''
    controls()
    renderResults()
    if (kind === 'delete') el('cancel').focus()
    else { name.focus(); name.select?.() }
  }

  el('pick').onclick = async () => {
    if (busy || closed || edit) return
    busy = true
    controls()
    error.textContent = ''
    let path
    try { path = await api.pickFolder() }
    catch { error.textContent = T.folder_error }
    finally { busy = false; controls() }
    if (closed) return
    if (path) begin('capture', path)
    else el('pick').focus()
  }
  el('rename').onclick = () => begin('rename')
  el('delete').onclick = () => begin('delete')
  el('cancel').onclick = () => {
    const opener = edit.kind === 'capture' ? 'pick' : edit.kind
    edit = null
    error.textContent = ''
    status.textContent = summary()
    controls()
    renderResults()
    el(opener).focus()
  }

  async function submit(request) {
    if (busy || closed) return
    busy = true
    controls()
    error.textContent = ''
    status.textContent = t.working
    if (request.kind === 'compare') {
      changes = null
      renderResults()
    }
    try {
      const result = await api.directorySnapshot(request)
      if (closed) return
      snapshots = result.snapshots
      current = snapshots.find(s => s.id === result.selected) ?? snapshots[0]
      select.innerHTML = snapshots.map(s =>
        `<option value="${s.id}">${esc(s.name)} · ${esc(date.format(s.created))} · ${esc(T.files(s.count))}</option>`
      ).join('')
      select.value = current ? String(current.id) : ''
      edit = null
      if (request.kind !== 'rename') {
        changes = result.changes
        filter = 'all'
        page = 0
      }
      renderResults()
      status.textContent = request.kind === 'capture' ? t.captured(current.count)
        : request.kind === 'delete' ? t.deletedSnapshot : summary()
    } catch (e) {
      status.textContent = ''
      error.textContent = ['busy', 'unavailable', 'invalidName', 'storage', 'stale'].includes(e) ? t[e] : t.failed
    } finally {
      busy = false
      controls()
      if (!closed && request.kind !== 'list') {
        el(edit ? (edit.kind === 'delete' ? 'cancel' : 'name') : current ? 'compare' : 'pick').focus()
      }
    }
  }

  select.onchange = () => {
    current = snapshots.find(s => String(s.id) === select.value)
    changes = null
    error.textContent = ''
    status.textContent = summary()
    controls()
    renderResults()
  }
  el('save').onclick = () => submit(edit.kind === 'capture'
    ? { kind: 'capture', root: edit.root, name: name.value }
    : { kind: 'rename', id: current.id, name: name.value })
  name.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing && !event.repeat) {
      event.preventDefault()
      return el('save').onclick()
    }
  }
  el('confirm').onclick = () => submit({ kind: 'delete', id: current.id })
  el('compare').onclick = () => submit({ kind: 'compare', id: current.id })
  for (const key of ['all', ...kinds]) el(key).onclick = () => {
    filter = key
    page = 0
    renderResults()
  }
  el('prev').onclick = () => { page--; renderResults() }
  el('next').onclick = () => { page++; renderResults() }
  list.onclick = async event => {
    const button = event.target.closest('button[data-reveal]')
    const entry = visible[button?.dataset.reveal]
    if (!entry || busy || closed || button.disabled) return
    button.disabled = true
    error.textContent = ''
    try { await api.reveal(entry.parent || entry.path) }
    catch {
      if (!closed && visible.includes(entry)) error.textContent = t.revealFailed
    } finally { button.disabled = false }
  }
  return submit({ kind: 'list' })
}
