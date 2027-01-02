import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'

const pageSize = 100
const categories = ['missing', 'outdated', 'unreadable', 'duplicates', 'orphans']
const actions = ['remove', 'refresh', 'add', 'alias']
function validPlan(plan, scope) {
  return plan && count(plan.ticket) && plan.ticket > 0 && plan.scope === scope && Array.isArray(plan.rows) &&
    plan.rows.every(row => row && path(row.path) && actions.includes(row.action))
}
const count = n => Number.isSafeInteger(n) && n >= 0
const path = s => typeof s === 'string' && s.length > 0
function valid(r) {
  return r && count(r.revision) && r.revision > 0 && count(r.files) && count(r.skipped) &&
    categories.every(key => Array.isArray(r[key])) &&
    r.missing.length + r.outdated.length + r.unreadable.length + r.duplicates.length + r.skipped <= r.files &&
    r.outdated.every(path) && r.unreadable.every(path) &&
    r.missing.every(path) && new Set(r.missing).size === r.missing.length &&
    r.duplicates.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(path)) &&
    r.orphans.every(row => row && path(row.table) && path(row.id) && (row.path === null || path(row.path)))
}

export function showIndexRepair(api, onClose, onResult, download, onRefresh = () => {}) {
  const t = T.index_repair
  const number = new Intl.NumberFormat(LANG).format
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="ir-title">
    <div class="modal-card matches-card transfer-card">
      <div class="matches-head"><h3 id="ir-title">${esc(t.title)}</h3>
        <button class="btn small" id="ir-close">${esc(T.share_close)}</button></div>
      <p>${esc(t.help)}</p>
      <div class="xf-controls">
        <button class="btn" id="ir-scan">${esc(t.scan)}</button>
        <span id="ir-summary"></span>
      </div>
      <div class="xf-controls" id="ir-groups" hidden>
        ${categories.map(key => `<button class="btn small" id="ir-${key}" aria-controls="ir-list"></button>`).join('')}
      </div>
      <div id="ir-tools" class="xf-controls" hidden>
        <button class="btn small" id="ir-cleanup">${esc(t.cleanup)}</button>
        <button class="btn small" id="ir-rebuild">${esc(t.rebuild)}</button>
        <button class="btn small" id="ir-export">${esc(t.exportSummary)}</button>
      </div>
      <div id="ir-outcome" role="status"></div>
      <div id="ir-status" role="status"></div>
      <div id="ir-error" role="alert"></div>
      <div id="ir-list" tabindex="0"></div>
      <div id="ir-pages" class="xf-controls" hidden>
        <button id="ir-back" class="btn small">${esc(t.back)}</button>
        <span id="ir-page" aria-live="polite"></span>
        <button id="ir-next" class="btn small">${esc(t.next)}</button>
      </div>
      <div class="modal-acts">
        <strong id="ir-count" aria-live="polite"></strong><span class="grow"></span>
        <button class="btn" id="ir-cancel" hidden>${esc(T.file_transfer.cancel)}</button>
        <button class="btn danger" id="ir-apply" disabled></button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = id => modal.querySelector('#ir-' + id)
  const list = el('list'), apply = el('apply'), scan = el('scan'), cancel = el('cancel')
  const status = el('status'), error = el('error')
  const selected = new Set()
  let report, confirmation, plan, group, page = 0, busy = false, closed = false
  const close = () => {
    if (closed || (busy && confirmation)) return
    closed = true
    release()
    modal.remove()
    onClose()
  }
  const release = trapFocus(modal, close, '#ir-scan')
  el('close').onclick = close

  function controls() {
    apply.textContent = plan ? t.confirmPlan : confirmation ? t.confirm : t.review
    apply.disabled = busy || (plan ? !plan.rows.length : !selected.size)
    el('tools').hidden = !report || !!confirmation
    el('cleanup').disabled = busy || !(report?.missing.length || report?.outdated.length)
    el('rebuild').disabled = el('export').disabled = busy || !report
    cancel.hidden = !confirmation
    cancel.disabled = busy
    el('close').disabled = !!confirmation && busy
    scan.disabled = busy || !!confirmation
    el('count').textContent = plan ? actions.map(action => [action, plan.rows.filter(r => r.action === action).length])
      .filter(([, n]) => n).map(([key, n]) => t[key] + ' · ' + number(n)).join(' / ')
      : report ? t.selected(number(selected.size)) : ''
    el('groups').hidden = !report || !!confirmation
    el('summary').textContent = report ? t.summary(number(report.files), number(report.skipped)) : ''
  }

  function render() {
    controls()
    list.scrollTop = 0
    list.innerHTML = ''
    el('pages').hidden = true
    if (!report) return
    for (const key of categories) {
      const button = el(key)
      button.textContent = t[key] + ' · ' + number(report[key].length)
      button.setAttribute('aria-pressed', String(group === key))
    }
    const data = confirmation || report[group]
    const total = Math.ceil(data.length / pageSize)
    const start = page * pageSize
    el('pages').hidden = total <= 1
    el('back').disabled = !page
    el('next').disabled = page + 1 >= total
    el('page').textContent = number(page + 1) + ' / ' + number(total)
    status.textContent = plan ? !plan.rows.length ? t.noChanges
      : [plan.scope || t.cleanup, t.planHint].join(' · ')
      : confirmation ? t.warning : !report.files && !report.orphans.length ? t.empty
      : !categories.some(k => report[k].length) ? t.clean : !data.length ? t.none
        : group === 'missing' ? t.select : group === 'orphans' ? t.orphanHint
          : group === 'outdated' ? t.outdatedHint : group === 'unreadable' ? t.unreadableHint : t.duplicateHint
    list.innerHTML = data.slice(start, start + pageSize).map((item, i) => {
      if (plan) return `<div><strong>${esc(t[item.action])}</strong> · <bdi>${esc(item.path)}</bdi></div>`
      if (confirmation) return `<div><bdi>${esc(report.missing[item])}</bdi></div>`
      if (group === 'orphans') return `<div><bdi>${esc(item.path ?? item.table + ' #' + item.id)}</bdi></div>`
      if (group === 'duplicates') return `<div><bdi>${esc(item[0])}</bdi><br>↳ <bdi>${esc(item[1])}</bdi></div>`
      if (group !== 'missing') return `<div><bdi>${esc(item)}</bdi></div>`
      const key = start + i
      return `<label><input type="checkbox" data-key="${key}"${selected.has(key) ? ' checked' : ''}><bdi>${esc(item)}</bdi></label>`
    }).join('')
  }

  for (const key of categories) el(key).onclick = () => {
    if (!report || confirmation || busy) return
    group = key
    page = 0
    render()
  }
  for (const [id, offset] of [['back', -1], ['next', 1]]) el(id).onclick = () => {
    if (!report || busy || el(id).disabled) return
    page += offset
    render()
  }
  list.onchange = ({ target }) => {
    const key = Number(target.dataset.key)
    if (!report || busy || confirmation || group !== 'missing' || !count(key) || key >= report.missing.length) return
    if (target.checked) selected.add(key)
    else selected.delete(key)
    controls()
  }
  async function inspect() {
    const result = { outdated: [], unreadable: [], ...await api.scanIndexRepair() }
    if (!valid(result)) throw new Error()
    report = result
    group = categories.find(k => report[k].length) || 'missing'
  }
  function reset() {
    selected.clear()
    report = confirmation = plan = null
    page = 0
    el('outcome').textContent = error.textContent = ''
  }
  scan.onclick = async () => {
    if (closed || busy || confirmation) return
    busy = true
    reset()
    render()
    status.textContent = t.busy
    try {
      await inspect()
    } catch {
      status.textContent = ''
      error.textContent = t.failed
    } finally {
      busy = false
      if (!closed) render()
    }
  }
  async function prepare(scoped) {
    if (closed || busy || confirmation || !report) return
    busy = true
    controls()
    error.textContent = el('outcome').textContent = ''
    status.textContent = t.busy
    try {
      const scope = scoped ? await api.pickFolder('source') : null
      if (closed || (scoped && !scope)) return
      const result = await api.previewIndexMaintenance(report.revision, scope)
      if (closed) return
      if (!validPlan(result, scope)) throw new Error()
      plan = result
      confirmation = plan.rows
      page = 0
    } catch (e) {
      error.textContent = e === 'staleRepair' ? t.stale : e === 'repairScope' ? t.repairScope
        : e === 'repairLimit' ? t.repairLimit : t.failed
    } finally {
      busy = false
      if (!closed) {
        render()
        if (plan) cancel.focus()
      }
    }
  }
  el('cleanup').onclick = () => prepare(false)
  el('rebuild').onclick = () => prepare(true)
  el('export').onclick = async () => {
    if (closed || busy || confirmation || !report) return
    busy = true
    controls()
    error.textContent = el('outcome').textContent = ''
    try {
      const result = await api.exportIndexSummary(report.revision)
      if (closed) return
      if (typeof result === 'string') el('outcome').textContent = t.exported + ' ' + result
      else {
        // Include counts only, even if the preview provider returns extra fields.
        const summary = {}
        for (const k of ['files', 'skipped', ...categories]) {
          if (!count(result[k])) throw new Error()
          summary[k] = result[k]
        }
        download(JSON.stringify(summary, null, 2), 'application/json;charset=utf-8', 'lumen-index-health.json')
        el('outcome').textContent = t.exportStarted
      }
    } catch (e) {
      error.textContent = e === 'staleRepair' ? t.stale : t.exportFailed
    } finally {
      busy = false
      if (!closed) controls()
    }
  }
  async function commitPlan() {
    busy = true
    controls()
    status.textContent = t.busy
    let applied = false
    try {
      const { upserted, removed } = await api.applyIndexMaintenance(plan.ticket)
      applied = true
      selected.clear()
      report = null
      page = 0
      onRefresh()
      await inspect()
      el('outcome').textContent = [t.rechecked, t.written + ' ' + number(upserted), t.removed + ' ' + number(removed)].join(' · ')
    } catch (e) {
      reset()
      error.textContent = applied ? t.recheckFailed : e === 'staleRepair' || e === 'repairScope' ? t.stale : t.applyFailed
    } finally {
      busy = false
      plan = confirmation = null
      status.textContent = ''
      render()
      scan.focus()
    }
  }
  cancel.onclick = () => {
    if (busy || !confirmation) return
    confirmation = plan = null
    page = 0
    render()
    if (apply.disabled) scan.focus()
    else apply.focus()
  }
  apply.onclick = async event => {
    if (closed || busy || apply.disabled || event?.detail > 1 || !report) return
    if (plan) return commitPlan()
    if (!confirmation) {
      confirmation = [...selected]
      page = 0
      render()
      cancel.focus()
      return
    }
    busy = true
    controls()
    status.textContent = t.busy
    let batch, recheck
    try {
      batch = await api.cleanIndexEntries(report.revision, confirmation)
      try {
        await inspect()
        recheck = t.rechecked + ' · ' + t.missing + ' ' + number(report.missing.length)
      } catch { recheck = t.recheckFailed }
    } catch (e) {
      error.textContent = e === 'staleRepair' || e === 'invalidSelection' ? t.stale
        : e === 'repairTooLarge' ? t.tooLarge : t.unconfirmed
    }
    busy = false
    confirmation = report = null
    selected.clear()
    if (batch) {
      close()
      onResult(batch, recheck)
    } else {
      status.textContent = ''
      render()
      scan.focus()
    }
  }
  render()
}
