import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { T } from './i18n.js'
import { auditIssues, auditLimit, auditScope, auditSession, displayMode } from './permission-audit.js'

const pageSize = 60
function entryHtml(row, before, t, review) {
  const access = (flag, label) => `<span title="${esc(label)}">${flag == null ? '?' : flag ? '✓' : '−'}</span>`
  const mode = displayMode(row.mode)
  const change = review && before.proposed != null
    ? `<code>${displayMode(before.mode)}</code> → <code>${displayMode(before.proposed)}</code>`
    : `<code>${mode}</code>`
  const issues = row.issues.map(key => `<span class="pa-issue">${esc(t[key])}</span>`).join(' ')
  return `<tr>
    <th scope="row"><bdi>${esc(row.path)}</bdi><small>${esc(t[row.kind])}</small></th>
    <td>${row.uid ?? '—'} / ${row.gid ?? '—'}</td><td>${change}</td>
    <td><div class="pa-access">${access(row.readable, t.read)}${access(row.writable, t.write)}${access(row.executable, t.execute)}</div></td>
    <td>${issues || esc(t.clear)}</td>
  </tr>`
}

export async function showPermissionAudit(opener, hits, selectedPaths) {
  const t = T.permission_audit
  const scope = auditScope(hits, selectedPaths)
  const results = scope.selected ? t.selected(scope.items.length) : t.loaded(scope.items.length)
  const options = ['all', 'flagged', 'planned', ...auditIssues].map(key =>
    `<option value="${key}">${esc(t[key])}</option>`).join('')
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="pa-title" aria-describedby="pa-help">
    <div class="modal-card pa-card">
      <div class="matches-head"><h3 id="pa-title">${esc(t.title)}</h3>
        <button class="btn small" id="pa-close">${esc(T.share_close)}</button></div>
      <div id="pa-help">${esc(t.help)}</div>
      <div class="pa-bar">
        <button class="btn small" id="pa-results">${esc(results)}</button>
        <button class="btn small" id="pa-folder">${esc(t.folder)}</button>
        <label>${esc(t.filter)} <select id="pa-filter">${options}</select></label>
      </div>
      <bdi id="pa-scope"></bdi>
      <div id="pa-count" aria-live="polite"></div>
      <div id="pa-warning" role="alert"></div>
      <div id="pa-status" role="status"></div>
      <div id="pa-list" tabindex="0" role="region" aria-label="${esc(t.title)}" hidden>
        <table><thead><tr><th scope="col">${esc(t.path)}</th><th scope="col">UID / GID</th>
          <th scope="col">${esc(t.mode)}</th><th scope="col">${esc(t.ownerAccess)}</th>
          <th scope="col">${esc(t.findings)}</th></tr></thead>
          <tbody id="pa-rows"></tbody></table>
      </div>
      <div class="pa-bar" id="pa-pages" hidden>
        <button class="btn small" id="pa-prev">${esc(T.folder_summary.previous)}</button>
        <span id="pa-page" aria-live="polite"></span>
        <button class="btn small" id="pa-next">${esc(T.folder_summary.next)}</button>
      </div>
      <div class="pa-bar">
        <button class="btn small" id="pa-plan">${esc(t.plan)}</button>
        <button class="btn small primary" id="pa-preview">${esc(t.preview)}</button>
        <button class="btn small" id="pa-undo">${esc(t.undo)}</button>
      </div>
      <div id="pa-policy">${esc(t.policy)}</div>
    </div></div>`)
  document.body.append(modal)
  const el = id => modal.querySelector('#pa-' + id)
  const filter = el('filter'), status = el('status')
  let session, page = 0, closed = false, busy = false
  filter.value = 'all'

  function close() {
    closed = true
    release()
    modal.remove()
    opener?.focus()
  }
  const release = trapFocus(modal, close, scope.items.length ? '#pa-filter' : '#pa-folder')
  el('close').onclick = close

  function controls() {
    el('results').disabled = busy || !scope.items.length
    el('folder').disabled = busy
    filter.disabled = busy || !session
    el('plan').disabled = busy || !session?.plan.length || session.applied
    el('preview').disabled = busy || !session?.plan.length || session.applied || filter.value !== 'planned'
    el('undo').disabled = busy || !session?.applied
    el('list').inert = el('pages').inert = busy
  }
  function render() {
    controls()
    const key = filter.value
    const visible = [], rows = session?.rows || []
    let flagged = 0
    rows.forEach((row, i) => {
      if (row.issues.length) flagged++
      if (key === 'all' || (key === 'flagged' && row.issues.length) ||
          (key === 'planned' && session.original[i].proposed != null) || row.issues.includes(key)) visible.push(i)
    })
    const start = page * pageSize
    el('count').textContent = session ? t.summary(rows.length, flagged, session.plan.length, visible.length) : ''
    el('list').hidden = visible.length === 0
    el('rows').innerHTML = visible.slice(start, start + pageSize).map(i =>
      entryHtml(rows[i], session.original[i], t, key === 'planned')).join('')
    el('list').scrollTop = 0
    el('pages').hidden = visible.length <= pageSize
    el('prev').disabled = !page
    el('next').disabled = start + pageSize >= visible.length
    el('page').textContent = t.page(page + 1, Math.ceil(visible.length / pageSize))
    if (session) status.textContent = session.applied ? t.previewed(session.plan.length) :
      !visible.length ? t.noMatches : key === 'planned' ? t.review : ''
  }

  async function scan(folder) {
    if (busy || closed) return
    busy = true
    controls()
    const previous = status.textContent
    status.textContent = t.scanning
    try {
      const root = folder ? await api.pickFolder('permissions') : null
      if (closed) return
      if (folder && !root) {
        status.textContent = previous
        return
      }
      session = null
      page = 0
      filter.value = 'all'
      el('scope').textContent = root || results
      el('warning').textContent = ''
      render()
      const report = await api.permissionAudit(root ? { root } : { items: scope.items })
      if (closed) return
      session = auditSession(report)
      el('warning').textContent = [
        report.truncated || (!root && scope.truncated) ? t.limit(auditLimit) : '',
        report.incomplete ? t.incomplete : '',
      ].filter(Boolean).join(' ')
      render()
    } catch (error) {
      if (!closed) status.textContent = error === 'busy' ? t.busy : t.failed
    } finally {
      busy = false
      if (!closed) controls()
    }
  }
  function review() {
    filter.value = 'planned'
    page = 0
    render()
  }
  el('plan').onclick = review
  el('preview').onclick = () => { session.preview(); review() }
  el('undo').onclick = () => { session.undo(); review(); status.textContent = t.undone(session.plan.length) }
  filter.onchange = () => { page = 0; render() }
  el('prev').onclick = () => { page--; render() }
  el('next').onclick = () => { page++; render() }
  el('results').onclick = () => scan(false)
  el('folder').onclick = () => scan(true)
  if (scope.items.length) await scan(false)
  else {
    render()
    status.textContent = t.choose
  }
}
