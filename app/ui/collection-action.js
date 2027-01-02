import { api } from './bridge.js'
import { esc } from './common.js'
import { T } from './i18n.js'
import { MATCH_LIMIT, sameAction } from './collection-history.js'
import { sameSearchRule } from './presets.js'
import { showTransferDialog } from './transfer-dialog.js'

// Consent never survives relaunch, travels in an export, or follows a changed
// rule. Remember attempted paths even across undo so a refresh cannot replay.
const sessions = new Map()
const scopeKey = (id, builtin) => JSON.stringify([builtin, id])

export function collectionActionMarkup() {
  const t = T.collection_action, xf = T.file_transfer
  return `<section class="match-history transfer-card ca-panel" aria-labelledby="ca-title">
    <div class="xf-controls">
      <h3 id="ca-title">${esc(t.title)}</h3><span class="grow"></span>
      <button class="btn small" id="ca-stop" hidden>${esc(t.stop)}</button>
      <button class="btn small" id="ca-log" aria-haspopup="dialog">${esc(xf.log)}</button>
      <button class="btn small" id="ca-edit" aria-controls="ca-settings" aria-expanded="false" disabled>${esc(t.configure)}</button>
      <button class="btn small primary" id="ca-preview" aria-haspopup="dialog" hidden>${esc(t.preview)}</button>
    </div>
    <p id="ca-summary"></p>
    <div id="ca-settings" hidden>
      <div class="xf-controls">
        <label>${esc(xf.operation)}<select id="ca-operation">
          <option value="copy">${esc(xf.copy)}</option><option value="move">${esc(xf.move)}</option>
        </select></label>
        <label>${esc(xf.conflicts)}<select id="ca-policy">
          <option value="skip">${esc(xf.skip)}</option><option value="keepBoth">${esc(xf.keepBoth)}</option>
        </select></label>
        <button class="btn" id="ca-pick">${esc(xf.choose)}</button>
      </div>
      <p><bdi id="ca-target"></bdi></p>
      <p>${esc(t.help)} ${esc(xf.help)}</p>
      <div class="xf-controls">
        <button class="btn small danger" id="ca-remove">${esc(t.remove)}</button>
        <span class="grow"></span>
        <button class="btn small" id="ca-cancel">${esc(xf.cancel)}</button>
        <button class="btn small primary" id="ca-save">${esc(t.save)}</button>
      </div>
    </div>
    <div id="ca-status" role="status" aria-live="polite"></div>
  </section>`
}

export async function bindCollectionAction(root, id, rule, refresh) {
  const builtin = !rule, key = scopeKey(id, builtin)
  const el = name => root.querySelector('#ca-' + name)
  const t = T.collection_action, xf = T.file_transfer
  const settings = el('settings'), edit = el('edit'), status = el('status'), preview = el('preview')
  const operation = el('operation'), policy = el('policy'), save = el('save'), stop = el('stop')
  const live = () => root.isConnected !== false
  let current, target, busy = false, session = sessions.get(key)
  function lock(value) {
    busy = value
    for (const name of ['operation', 'policy', 'pick', 'edit', 'preview', 'cancel', 'remove', 'save', 'log', 'stop']) {
      el(name).disabled = value
    }
    save.disabled = value || !target
  }
  function message(reason) {
    const code = reason?.message ?? reason
    if (code === 'actionLimit') return t.limit
    if (code === 'actionChanged' || code === 'user_collections_changed' || code === 'staleTransfer') return t.stale
    if (code === 'invalidFolder' || code === 'folderChanged') return xf[code]
    return t.failed
  }
  function disarm() {
    if (session && sessions.get(key) === session) sessions.delete(key)
    session = null
  }
  function draw(editing = false) {
    target = current?.target ?? ''
    operation.value = current?.operation ?? 'copy'
    policy.value = current?.policy ?? 'skip'
    el('target').textContent = target || xf.chooseHint
    el('summary').textContent = current
      ? [xf[current.operation], current.target, xf[current.policy], session ? t.enabled : t.manual].join(' · ')
      : t.unset
    settings.hidden = !editing
    edit.setAttribute('aria-expanded', String(editing))
    el('remove').hidden = !current
    preview.hidden = !current || editing
    stop.hidden = !session
    status.textContent = ''
    lock(false)
  }
  function showBatch(batch, arm) {
    let changed = !!batch?.at
    showTransferDialog([], !arm, () => {
      if (!live()) return
      if (changed) refresh()
      else (current ? preview : el('log')).focus()
    }, () => {
      // A manual run may include arrivals since the last observation.
      // Remember its attempted sources before undo can expose them again.
      if (!changed && arm && session && sessions.get(key) === session) {
        for (const row of batch.rows) if (row.status === 'ready') session.seen.add(row.from)
      }
      changed = true
    }, batch, arm)
  }
  el('log').onclick = () => { if (!busy) showBatch() }
  try {
    current = await api.collectionAction(id, rule)
    if (!live()) return
    if (session && (!sameAction(current, session.action) || (!builtin && !sameSearchRule(rule, session.rule)))) disarm()
    draw()
  } catch (error) {
    disarm()
    status.textContent = message(error)
    return
  }
  stop.onclick = () => { if (!busy) { disarm(); draw(); edit.focus() } }
  edit.onclick = () => {
    if (busy) return
    draw(settings.hidden)
    if (!settings.hidden) operation.focus()
  }
  el('cancel').onclick = () => { if (!busy) { draw(); edit.focus() } }
  el('pick').onclick = async () => {
    if (busy || settings.hidden) return
    lock(true)
    try {
      const selected = await api.pickFolder()
      if (selected) el('target').textContent = target = selected
    } catch { status.textContent = T.folder_error }
    finally { lock(false) }
  }
  async function write(next) {
    if (busy || settings.hidden || (next && !target)) return
    lock(true)
    try {
      await api.saveCollectionAction(id, rule, current, next)
      disarm()
      current = next
      draw()
      status.textContent = next ? t.saved : t.removed
      ;(next ? preview : edit).focus()
    } catch (error) { status.textContent = message(error) }
    finally { lock(false) }
  }
  save.onclick = () => write({ id, builtin, operation: operation.value, policy: policy.value, target })
  el('remove').onclick = () => write(null)
  preview.onclick = async () => {
    if (busy || !current || !settings.hidden || !live()) return
    lock(true)
    status.textContent = xf.checking
    try {
      const batch = await api.previewCollectionAction(current, rule)
      if (!live()) return
      status.textContent = ''
      showBatch(batch, () => {
        if (!live()) return
        session = { action: current, rule, stamp: batch.collection.targetStamp, seen: new Set(batch.rows.map(r => r.from)) }
        sessions.set(key, session)
        draw()
      })
    } catch (error) { status.textContent = message(error) }
    finally { lock(false) }
  }

  const onOpen = session
  return async (files, total) => {
    if (!onOpen || onOpen !== session || !live() || busy || !settings.hidden || sessions.get(key) !== session) return
    if (files.length !== total || total > MATCH_LIMIT) { status.textContent = t.limit; return }
    const added = files.filter(f => !session.seen.has(f.path))
    if (!added.length) return
    lock(true)
    status.textContent = xf.checking
    let submitted = false
    try {
      const batch = await api.previewCollectionAction(current, rule, added, session.stamp)
      if (!live() || sessions.get(key) !== session) return
      for (const file of added) session.seen.add(file.path)
      if (!batch.rows.some(row => row.status === 'ready')) {
        status.textContent = xf.preview(0, batch.rows.length)
        return
      }
      submitted = true
      status.textContent = T.quick_batch_busy
      const result = await api.commitTransfer(batch.revision, false)
      if (live()) { status.textContent = ''; showBatch(result) }
    } catch (error) {
      disarm()
      draw()
      status.textContent = submitted ? xf.commitError : message(error)
    } finally { lock(false) }
  }
}
