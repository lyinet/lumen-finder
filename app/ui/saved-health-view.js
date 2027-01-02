import { esc } from './common.js'
import { T } from './i18n.js'
import { inspectSavedSearch } from './saved-search-health.js'

// The quick panel reuses its container. A detached main window can still
// receive a folder check, a picker response or a completed write.
const checks = new WeakMap()
export function clearSavedHealth(root) {
  if (!root) return
  checks.delete(root)
  root.hidden = true
  root.innerHTML = ''
}

// Redraw from the current finding, including a pending or rejected repair.
// A language change must never launch a second check or unlock a stale rule.
export function localizeSavedHealth(root) {
  checks.get(root)?.render?.()
}

export async function showSavedHealth(root, { api, source, result, snapshot, tasks, save, reopen, retry, edit, resize }) {
  const check = {}
  checks.set(root, check)
  const current = () => checks.get(root) === check && root.isConnected !== false
  let issue
  try {
    issue = await inspectSavedSearch(api, source, result, snapshot, tasks)
  } catch (error) {
    issue = { reason: (error?.message ?? error) === 'saved_search_changed' ? 'stale' : 'failed' }
  }
  if (!current() || !issue) return
  const control = id => root.querySelector('#health-' + id)
  const again = ['failed', 'offline', 'unknown', 'blocked'].includes(issue.reason)
  const canEdit = edit && issue.reason !== 'stale'
  let busy = false, errorKey = ''
  function syncControls() {
    control('error').textContent = errorKey ? T.saved_health[errorKey] : ''
    root.querySelectorAll('button').forEach(b => { b.disabled = busy || errorKey === 'stale' })
  }
  check.render = () => {
    if (!current()) return
    const focus = root.contains(document.activeElement) ? document.activeElement?.id : null
    const copy = T.saved_health
    const message = issue.title ? T[issue.title] : copy[issue.reason]
    const button = (id, label) => `<button type="button" class="btn small" id="health-${id}">${esc(label)}</button>`
    root.innerHTML = `<div class="health-message"><b>${esc(source.name)}</b> ${esc(message)}
      ${issue.detail ? `<code>${esc(issue.detail)}</code>` : ''}
      <span role="alert" id="health-error"></span></div>
      ${issue.change ? button('apply', copy[issue.action || 'remove']) : ''}
      ${issue.replaceFolder ? button('replace', copy.replace) : ''}
      ${again ? button('retry', T.retry) : ''}
      ${canEdit ? button('edit', T.saved_search_edit) : ''}`
    root.hidden = false
    if (again) control('retry').onclick = retry
    if (canEdit) control('edit').onclick = edit
    if (issue.change) control('apply').onclick = () => commit(false)
    if (issue.replaceFolder) control('replace').onclick = () => commit(true)
    syncControls()
    if (focus) root.querySelector('#' + focus)?.focus({ preventScroll: true })
  }
  check.render()
  resize?.()

  async function commit(replace) {
    if (busy || errorKey === 'stale' || !current()) return
    busy = true
    errorKey = ''
    syncControls()
    try {
      let change = issue.change
      if (replace) {
        const folder = await api.pickFolder()
        if (!current() || !folder) return
        change = issue.replaceFolder(folder)
        if (!change) { errorKey = 'invalid'; return }
      }
      const response = await save(source, change)
      if (!current()) return
      if (response.status !== 'saved') { errorKey = 'stale'; return }
      const updated = response.searches.find(row => row.id === source.id)
      if (!updated) { errorKey = 'stale'; return }
      checks.delete(root)
      reopen(updated)
    } catch {
      errorKey = 'writeFailed'
    } finally {
      busy = false
      if (current()) {
        syncControls()
        resize?.()
      }
    }
  }
}
