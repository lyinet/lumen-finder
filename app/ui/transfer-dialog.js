import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'
import { showColdArchive } from './cold-archive-dialog.js'
import { integrityRows, integritySummary } from './integrity-dialog.js'
import { filterBatches } from './operation-log.js'
import { rememberRename } from './rename-dialog.js'

const isArchive = batch => ['pack', 'extract'].includes(batch.operation)
const isTrash = batch => batch.operation === 'trash' || batch.operation === 'duplicates'
const canUndo = batch => !batch.historical && batch.rows.some(row => row.undoable)

function operationName(key) {
  if (key === 'rename') return T.rename.title
  if (key === 'metadata') return T.metadata.title
  for (const group of [T.file_transfer, T.integrity, T.archives, T.folder_sync, T.cold_archive, T.organize_rules]) {
    if (Object.hasOwn(group, key) && typeof group[key] === 'string') return group[key]
  }
  return key
}

export function showTransferDialog(files, logOnly, onClose, onCommit, initialBatch, onArm) {
  const action = T.collection_action
  const source = batch => {
    const c = batch.collection
    if (!c) return ''
    return [c.name ?? T.col[c.id]?.[0] ?? c.id, c.automatic ? action.automatic : action.title, t[c.policy]].join(' · ')
  }
  const t = T.file_transfer
  const date = new Intl.DateTimeFormat(LANG, { dateStyle: 'short', timeStyle: 'medium' })
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="xf-title">
    <div class="modal-card matches-card transfer-card">
      <div class="matches-head"><h3 id="xf-title">${esc(logOnly ? t.log : onArm ? action.preview : t.title)}</h3>
        <button class="btn small" id="xf-close">${esc(T.share_close)}</button></div>
      <div id="xf-options" ${logOnly ? 'hidden' : ''}>
        <div class="xf-controls">
          <label>${esc(t.operation)}<select id="xf-operation">
            <option value="copy">${esc(t.copy)}</option><option value="move">${esc(t.move)}</option>
          </select></label>
          <label>${esc(t.conflicts)}<select id="xf-policy">
            <option value="skip">${esc(t.skip)}</option><option value="keepBoth">${esc(t.keepBoth)}</option>
          </select></label>
          <button class="btn" id="xf-pick">${esc(t.choose)}</button>
        </div>
        <p>${esc(t.help)}</p>
      </div>
      <div id="xf-log" ${logOnly ? '' : 'hidden'}>
        <p>${esc(t.logHint)}</p>
        <div class="xf-controls">
          <label>${esc(t.operation)}<select id="xf-type"></select></label>
          <label>${esc(t.since)}<input type="date" id="xf-since"></label>
          <label>${esc(t.until)}<input type="date" id="xf-until"></label>
          <button class="btn" id="xf-clear">${esc(t.clearLogFilters)}</button>
        </div>
        <select id="xf-history" aria-label="${esc(t.log)}" hidden></select>
      </div>
      <div role="alert" id="xf-log-warning" hidden>${esc(t.storageFailed)}</div>
      <div id="xf-info" hidden><span id="xf-count"></span><span id="xf-paths">${esc(t.paths)}</span></div>
      <strong id="xf-source" hidden></strong>
      <div class="xf-folder" id="xf-folder"><strong id="xf-target-label">${esc(t.target)}</strong> <bdi id="xf-target"></bdi></div>
      <div id="xf-status" role="status"></div>
      <div id="xf-error" role="alert"></div>
      <div id="xf-list" tabindex="0"></div>
      <p id="xf-automation" hidden>${esc(action.consent)}</p>
      <div class="modal-acts">
        <button class="btn" id="xf-arm" aria-describedby="xf-automation" hidden>${esc(action.enable)}</button>
        <button class="btn" id="xf-refresh">${esc(T.retry)}</button>
        <button class="btn" id="xf-cancel" hidden>${esc(t.cancel)}</button>
        <span class="grow"></span>
        <button class="btn" id="xf-manifest" hidden>${esc(T.cold_archive.open)}</button>
        <button class="btn" id="xf-undo" hidden>${esc(t.undo)}</button>
        <button class="btn primary" id="xf-apply" disabled>${esc(t.applyCopy)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = id => modal.querySelector('#xf-' + id)
  const operation = el('operation'), policy = el('policy'), history = el('history')
  const type = el('type'), since = el('since'), until = el('until'), clear = el('clear')
  const apply = el('apply'), undo = el('undo'), refresh = el('refresh'), pick = el('pick')
  const status = el('status'), error = el('error'), list = el('list')
  let target = '', current, all = [], entries = [], ticket = 0, busy = false, closed = false, confirming = false
  operation.value = 'copy'
  policy.value = 'skip'
  el('options').hidden = logOnly
  el('log').hidden = !logOnly
  const close = () => {
    if (busy || closed) return
    closed = true
    ticket++
    release()
    modal.remove()
    onClose()
  }
  const release = trapFocus(modal, close, logOnly || onArm ? '#xf-close' : '#xf-pick')
  el('close').onclick = close

  function reset() {
    current = null
    el('info').hidden = true
    el('source').hidden = el('automation').hidden = el('arm').hidden = true
    confirming = false
    el('manifest').hidden = true
    undo.hidden = el('cancel').hidden = refresh.hidden = true
    apply.disabled = true
    apply.hidden = logOnly
    apply.textContent = operation.value === 'move' ? t.applyMove : t.applyCopy
    list.innerHTML = error.textContent = status.textContent = ''
    list.scrollTop = 0
    el('folder').hidden = false
    el('target').textContent = target || '—'
  }

  function paint(batch, preview = false) {
    reset()
    current = batch
    el('info').hidden = preview
    el('count').textContent = [t.fileCount(batch.fileCount ?? batch.rows.length), batch.historical && t.historical].filter(Boolean).join(' · ')
    el('paths').hidden = !batch.rows.some(row => row.to)
    if (batch.storageFailed) el('log-warning').hidden = false
    if (batch.operation.startsWith('integrity')) {
      const rows = batch.rows.map(row => [row.from, row.status])
      el('folder').hidden = true
      el('source').hidden = false
      el('source').textContent = batch.target
      status.textContent = batch.operation === 'integrityVerify'
        ? integritySummary(rows) : T.integrity[batch.operation]
      list.innerHTML = integrityRows(rows)
      return
    }
    const moving = ['move', 'organize'].includes(batch.operation), trash = isTrash(batch), rows = batch.rows
    const count = value => rows.filter(row => row.status === value).length
    const ready = count('ready'), done = count('done') + count('manualRestore'), remaining = batch.unrestored ?? rows.filter(row => row.undoable).length
    const repair = batch.operation === 'repair'
    const cold = ['coldArchive', 'coldRestore'].includes(batch.operation)
    el('manifest').hidden = !cold
    el('target-label').textContent = cold ? T.cold_archive.manifest : batch.operation === 'organize' ? t.sourceFolder : t.target
    el('folder').hidden = repair || batch.operation === 'rename' || batch.operation === 'metadata'
    el('target').textContent = trash ? t.trash : batch.target
    el('source').hidden = !batch.collection && !batch.recovery
    el('source').textContent = batch.recovery ? T.folder_sync.recovery + ' ' + batch.recovery : batch.collection ? [source(batch), t[batch.operation]].join(' · ') : ''
    el('automation').hidden = el('arm').hidden = !preview || !onArm
    el('options').hidden = !preview || !!batch.collection
    apply.textContent = moving ? t.applyMove : t.applyCopy
    apply.hidden = !preview
    apply.disabled = !preview || !ready
    undo.hidden = !canUndo(batch)
    undo.textContent = t.undo
    list.innerHTML = rows.map(row => {
      const problem = !['ready', 'done', 'restored'].includes(row.status)
      const label = batch.operation === 'rename' && Object.hasOwn(T.rename, row.status) ? T.rename[row.status]
        : cold && row.status === 'done' ? T.cold_archive[batch.operation === 'coldArchive' ? 'archived' : 'restored']
        : cold && ['sameVolume', 'alreadyRestored'].includes(row.status) ? T.cold_archive[row.status]
        : batch.operation === 'organize' && row.status === 'unmatched' ? T.organize_rules.unmatched
        : batch.operation === 'sync' && Object.hasOwn(T.folder_sync, row.status) ? T.folder_sync[row.status]
        : isArchive(batch) && Object.hasOwn(T.archives, row.status) ? T.archives[row.status]
        : batch.operation === 'metadata' && row.status === 'done' ? T.metadata.updated
        : repair && row.status === 'restored' ? t.repairRestored
        : row.status === 'done' ? (repair ? t.repaired : trash ? t.trashed : moving ? t.moved : t.copied)
        : Object.hasOwn(t, row.status) ? t[row.status] : t.failed
      return `<div class="rename-row${problem ? ' rename-issue' : ''}">
        <span><bdi>${esc(row.from)}</bdi>${row.to ? `<br>→ <strong><bdi>${esc(row.to)}</bdi></strong>` : ''}</span>
        <span>${esc(label)}</span></div>`
    }).join('')
    status.textContent = preview ? t.preview(ready, rows.length - ready)
      : batch.undoAttempted ? t.undone(count('restored'), remaining)
        : t.result(done, rows.length - done)
    if (cold) status.textContent = T.cold_archive[batch.operation] + ' · ' + status.textContent
    if (isArchive(batch)) status.textContent = T.archives[batch.operation] + ' · ' + status.textContent
    if ((repair || batch.operation === 'duplicates') && !batch.undoAttempted) {
      status.textContent = (repair ? t.repair : t.duplicates) + ' · ' + status.textContent
    }
    error.textContent = [batch.delayed && T.rename.delayed, batch.listsFailed && t.listsFailed].filter(Boolean).join(' ')
  }

  async function review() {
    if (busy || closed || logOnly || el('options').hidden) return
    const id = ++ticket
    reset()
    if (!target) { status.textContent = t.chooseHint; return }
    status.textContent = t.checking
    try {
      const batch = await api.previewTransfer(files, target, operation.value, policy.value)
      if (id === ticket) paint(batch, true)
    } catch (e) {
      if (id !== ticket) return
      status.textContent = ''
      error.textContent = e === 'invalidFolder' ? t.invalidFolder : t.error
      refresh.hidden = false
    }
  }

  function filterLog(selected) {
    if (closed) return
    reset()
    el('folder').hidden = history.hidden = true
    history.innerHTML = ''
    entries = filterBatches(all, type.value, since.value, until.value)
    if (since.value && until.value && since.value > until.value) {
      error.textContent = t.badDates
      return
    }
    if (!entries.length) {
      status.textContent = all.length ? t.noBatches : t.emptyLog
      return
    }
    history.innerHTML = entries.map((batch, index) => `<option value="${index}">${esc(
      [date.format(batch.at * 1000), operationName(batch.operation), t.fileCount(batch.fileCount ?? batch.rows.length),
        canUndo(batch) && t.available, batch.historical && t.historical, source(batch), batch.target].filter(Boolean).join(' · ')
    )}</option>`).join('')
    history.hidden = false
    const index = Math.max(0, entries.indexOf(selected))
    history.value = String(index)
    paint(entries[index])
  }

  function showEntries(data, selected) {
    all = data
    el('log-warning').hidden = !data.some(batch => batch.storageFailed)
    const types = new Set(data.map(batch => batch.operation))
    const active = type.value
    type.innerHTML = `<option value="">${esc(t.allActions)}</option>` +
      [...types].map(key => `<option value="${esc(key)}">${esc(operationName(key))}</option>`).join('')
    type.value = types.has(active) ? active : ''
    filterLog(selected)
  }

  async function loadLog() {
    if (busy || closed) return
    const id = ++ticket
    reset()
    type.disabled = since.disabled = until.disabled = clear.disabled = true
    el('log').hidden = false
    history.hidden = true
    status.textContent = t.checking
    try {
      const data = await api.transferLog()
      if (id !== ticket) return
      showEntries(data)
      type.disabled = since.disabled = until.disabled = clear.disabled = false
    } catch (e) {
      if (id !== ticket) return
      status.textContent = ''
      error.textContent = e === 'logStorage' ? t.storageFailed : t.error
      refresh.hidden = false
    }
  }

  async function commit(restoring) {
    if (closed || busy || !current || (restoring ? undo.hidden : apply.disabled || apply.hidden)) return
    const actionName = current.operation
    if (restoring && !confirming) {
      confirming = true
      el('cancel').hidden = false
      undo.textContent = t.confirm
      status.textContent = actionName === 'metadata' ? T.metadata.undoHint
        : actionName === 'rename' ? t.undoRename : actionName === 'sync' ? T.folder_sync.undoHint
        : isArchive(current) ? T.archives.undoHint : actionName === 'repair' ? t.undoRepair
        : isTrash(current) ? t.undoTrash : ['move', 'organize'].includes(actionName) ? t.undoMove : t.undoCopy
      return
    }
    busy = true
    const controls = [el('close'), el('cancel'), el('arm'), undo, history, operation, policy, pick, type, since, until, clear]
    for (const button of controls) button.disabled = true
    apply.disabled = true
    status.textContent = T.quick_batch_busy
    try {
      if (current.operation === 'rename') {
        const revision = current.renameRevision
        const report = await api.commitRename(revision, true)
        rememberRename(report)
        const data = await api.transferLog()
        showEntries(data, data.find(batch => batch.renameRevision === revision))
      } else {
        const batch = actionName === 'metadata' ? await api.undoMetadata(current.revision)
          : await api.commitTransfer(current.revision, restoring)
        if (logOnly && !el('log').hidden) {
          all[all.indexOf(current)] = batch
          filterLog(batch)
        } else paint(batch)
      }
      onCommit(actionName)
    } catch (e) {
      // A lost reply can follow a completed operation. Never submit it twice.
      reset()
      if (logOnly) {
        all = entries = []
        el('folder').hidden = history.hidden = true
        history.innerHTML = ''
      }
      error.textContent = actionName === 'metadata' ? (e === 'stale' ? T.metadata.undoConflict : T.metadata.unconfirmed)
        : e === 'staleTransfer' || e === 'stale_rename' || e === 'actionChanged' || e === 'user_collections_changed' ? t.stale : t.commitError
      refresh.hidden = !!onArm || (!logOnly && restoring)
      apply.hidden = !!onArm || restoring || logOnly
    } finally {
      busy = false
      for (const button of controls) button.disabled = false
      if (logOnly && !refresh.hidden) type.disabled = since.disabled = until.disabled = clear.disabled = true
      ;(undo.hidden ? el('close') : undo).focus()
    }
  }

  el('manifest').onclick = () => {
    if (busy || closed || !current || el('manifest').hidden) return
    closed = true
    release()
    modal.remove()
    return showColdArchive(onClose, onCommit,
      () => showTransferDialog([], true, onClose, onCommit), current.target)
  }
  pick.onclick = async () => {
    if (busy || closed || pick.disabled) return
    pick.disabled = operation.disabled = policy.disabled = true
    const id = ++ticket
    reset()
    try {
      const path = await api.pickFolder()
      if (id !== ticket) return
      if (path) target = path
      await review()
    } catch {
      if (id === ticket) error.textContent = T.folder_error
    } finally { pick.disabled = operation.disabled = policy.disabled = false }
  }
  operation.onchange = policy.onchange = review
  type.onchange = since.onchange = until.onchange = () => { if (!busy) filterLog() }
  clear.onclick = () => {
    if (busy) return
    type.value = since.value = until.value = ''
    filterLog()
  }
  history.onchange = () => { if (!busy && entries[history.value]) paint(entries[history.value]) }
  refresh.onclick = logOnly ? loadLog : review
  apply.onclick = () => commit(false)
  undo.onclick = event => { if (!(event?.detail > 1)) return commit(true) }
  el('cancel').onclick = () => { if (!busy && current) paint(current) }
  el('arm').onclick = () => {
    if (!onArm || closed || busy || el('arm').hidden || current !== initialBatch) return
    onArm()
    close()
  }
  if (initialBatch) {
    el('log').hidden = true
    paint(initialBatch, !!onArm)
  } else if (logOnly) loadLog()
  else review()
}
