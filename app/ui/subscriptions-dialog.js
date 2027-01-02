import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'

const events = ['all', 'added', 'modified', 'deleted']
const pageSize = 50
const parent = path => path.slice(0, path.lastIndexOf('/')) || '/'
let invalidate
export function subscriptionsChanged() { invalidate?.() }

export function showSubscriptions(onClose) {
  const t = T.subscriptions, labels = T.directory_snapshots
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="sub-title">
    <div class="modal-card matches-card transfer-card snapshot-card">
      <div class="matches-head"><h3 id="sub-title">${esc(t.title)}</h3>
        <button class="btn small" id="sub-close">${esc(T.share_close)}</button></div>
      <p>${esc(t.help)}</p>
      <div class="xf-controls">
        <label>${esc(t.scope)}<select id="sub-scope"></select></label>
        <button class="btn" id="sub-add">${esc(t.add)}</button>
        <button class="btn" id="sub-refresh">${esc(t.refresh)}</button>
      </div>
      <bdi id="sub-root"></bdi>
      <div id="sub-status" role="status"></div><div id="sub-error" role="alert"></div>
      <div id="sub-events" class="modal-acts" role="group" aria-label="${esc(labels.filter)}">
        ${events.map(k => `<button class="btn small" id="sub-${k}"></button>`).join('')}
      </div>
      <div id="sub-filters" class="xf-controls">
        <label>${esc(t.kind)}<select id="sub-kind"></select></label>
        <label>${esc(T.folder_summary.parent)}<select id="sub-folder"></select></label>
      </div>
      <div id="sub-list" tabindex="0" aria-label="${esc(labels.results)}"></div>
      <div class="modal-acts">
        <button id="sub-remove" class="btn small danger">${esc(t.remove)}</button>
        <span class="grow"></span>
        <button class="btn small" id="sub-prev">${esc(T.folder_summary.previous)}</button>
        <span id="sub-page" aria-live="polite"></span>
        <button class="btn small" id="sub-next">${esc(T.folder_summary.next)}</button>
        <button class="btn primary" id="sub-seen">${esc(t.seen)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = key => modal.querySelector('#sub-' + key)
  const release = trapFocus(modal, close, '#sub-close')
  let busy = false, dirty = false, removing = false, view, event = 'all', page = 0
  const number = new Intl.NumberFormat(LANG).format
  const date = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium', timeStyle: 'medium' })
  function close() {
    if (busy) return
    invalidate = null
    release()
    modal.remove()
    onClose()
  }
  el('close').onclick = close
  function controls() {
    for (const key of ['add', 'refresh', 'close']) el(key).disabled = busy
    for (const key of ['scope', 'remove']) el(key).disabled = busy || !view?.id
    el('seen').disabled = busy || dirty || !view?.changes.length
    el('remove').textContent = removing ? t.confirm : t.remove
  }
  invalidate = () => {
    dirty = true
    if (view?.id) el('error').textContent = t.stale
    controls()
  }
  function options(key, items, label) {
    const counts = new Map()
    for (const value of items) counts.set(value, (counts.get(value) || 0) + 1)
    el(key).innerHTML = `<option value="">${esc(labels.all)}</option>` +
      [...counts.keys()].sort().map(v => `<option value="${esc(v).replaceAll('\r', '&#13;')}">${esc(label(v))} (${number(counts.get(v))})</option>`).join('')
    el(key).value = ''
  }
  function render() {
    const changes = view?.changes ?? []
    const kind = el('kind').value, folder = el('folder').value
    const filtered = changes.filter(c => (!kind || c.kind === kind) && (!folder || parent(c.path) === folder))
    for (const e of events) {
      const count = e === 'all' ? filtered.length : filtered.filter(c => c.event === e).length
      el(e).textContent = labels[e] + ' ' + number(count)
      el(e).setAttribute('aria-pressed', String(event === e))
    }
    const rows = filtered.filter(c => event === 'all' || c.event === event)
    const start = page * pageSize
    el('list').innerHTML = rows.slice(start, start + pageSize).map(c => {
      const sizes = [c.before, c.after].filter(n => n != null).map(number).join(' → ')
      return `<div class="ds-row"><div class="ds-meta"><bdi>${esc(c.path)}</bdi>
        <span>${esc(T.kind[c.kind])} · ${sizes} ${esc(labels.bytes)}</span></div>
        <strong class="ds-${c.event}">${esc(labels[c.event])}</strong></div>`
    }).join('')
    el('list').scrollTop = 0
    el('prev').disabled = page === 0
    el('next').disabled = start + pageSize >= rows.length
    el('page').textContent = rows.length ? `${start + 1}–${Math.min(start + pageSize, rows.length)} / ${rows.length}` : '0'
    for (const key of ['prev', 'next', 'page', 'events', 'filters', 'list']) el(key).hidden = !changes.length
  }
  function display() {
    const scope = view.subscriptions.find(s => s.id === view.id)
    el('scope').innerHTML = view.subscriptions.map(s => `<option value="${s.id}">${esc(s.root)}</option>`).join('')
    el('scope').value = String(view.id ?? '')
    el('root').textContent = scope?.root || ''
    el('status').textContent = scope ? t.since + ' ' + date.format(scope.since * 1000) + ' · ' +
      (view.changes.length ? labels.changed(view.changes.length) : t.same) : t.empty
    options('kind', view.changes.map(c => c.kind), k => T.kind[k])
    options('folder', view.changes.map(c => parent(c.path)), p => p)
    event = 'all'
    page = 0
    render()
  }
  async function load(action = 'view', id = view?.id) {
    if (busy) return
    busy = true
    removing = false
    controls()
    try {
      const root = action === 'add' ? await api.pickFolder() : undefined
      if (action === 'add' && !root) return
      el('error').textContent = ''
      dirty = false
      const request = { action, root, id, revision: action === 'seen' ? view.revision : undefined }
      try {
        view = await api.indexSubscriptions(request)
      } catch (error) {
        // The selected scope may have been removed elsewhere. Reload the list
        // once for reads only. Never redirect a write to another subscription.
        if (action !== 'view' || id == null || error !== 'stale') throw error
        view = await api.indexSubscriptions({ action: 'view' })
      }
      display()
      if (dirty) el('error').textContent = t.stale
    } catch (error) {
      dirty = true
      el('scope').value = String(view?.id ?? '')
      el('error').textContent = ['scope', 'duplicate', 'busy', 'stale'].includes(error)
        ? (error === 'scope' ? t.invalid : t[error]) : t.storage
    } finally {
      busy = false
      controls()
    }
  }
  for (const k of events) el(k).onclick = () => { event = k; page = 0; render() }
  for (const k of ['kind', 'folder']) el(k).onchange = () => { page = 0; render() }
  el('prev').onclick = () => { if (page) { page--; render() } }
  el('next').onclick = () => { if (!el('next').disabled) { page++; render() } }
  el('scope').onchange = () => load('view', Number(el('scope').value))
  el('add').onclick = () => load('add')
  el('refresh').onclick = () => load('view')
  el('seen').onclick = () => { if (!el('seen').disabled) return load('seen') }
  el('remove').onclick = () => {
    if (removing) return load('remove')
    removing = true
    controls()
  }
  render()
  return load()
}
