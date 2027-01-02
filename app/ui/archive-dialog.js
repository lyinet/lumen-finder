import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { showTransferDialog } from './transfer-dialog.js'
import { LANG, T } from './i18n.js'

const pageSize = 50
export function showArchives(files, onClose, onChange) {
  if (!files.length) return showTransferDialog([], true, onClose, onChange)
  const t = T.archives
  const items = files.map(({ id, path }) => [id, path])
  const zips = items.length && items.every(([, path]) => /\.zip$/i.test(path))
  const number = new Intl.NumberFormat(LANG).format
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="ab-title">
    <div class="modal-card matches-card transfer-card snapshot-card">
      <div class="matches-head">
        <h3 id="ab-title">${esc(t.title)} · ${number(items.length)}</h3>
        <div class="modal-acts"><button class="btn small" id="ab-log">${esc(t.log)}</button>
          <button class="btn small" id="ab-close">${esc(T.share_close)}</button></div>
      </div>
      <div id="ab-options">
        <div class="xf-controls">
          <label>${esc(T.file_transfer.operation)}<select id="ab-operation">
            <option value="pack">${esc(t.pack)}</option>
            <option value="extract" ${zips ? '' : 'disabled'}>${esc(t.extract)}</option>
          </select></label>
          <label id="ab-name-label">${esc(t.name)}<input id="ab-name" autocomplete="off" maxlength="255"></label>
          <label id="ab-policy-label">${esc(T.file_transfer.conflicts)}<select id="ab-policy">
            <option value="skip">${esc(t.skip)}</option><option value="rename">${esc(t.rename)}</option>
          </select></label>
          <button id="ab-pick" class="btn">${esc(t.pick)}</button>
        </div>
        <p id="ab-hint"></p><p>${esc(t.limits)}</p>
      </div>
      <bdi id="ab-path"></bdi>
      <div id="ab-status" role="status"></div>
      <div id="ab-error" role="alert"></div>
      <div id="ab-list" tabindex="0" aria-label="${esc(t.manifest)}"></div>
      <div class="modal-acts">
        <button id="ab-prev" class="btn small">${esc(T.folder_summary.previous)}</button>
        <span id="ab-page" aria-live="polite"></span>
        <button id="ab-next" class="btn small">${esc(T.folder_summary.next)}</button>
        <span class="grow"></span>
        <button id="ab-preview" class="btn">${esc(t.preview)}</button>
        <button id="ab-commit" class="btn primary">${esc(t.commit)}</button>
        <button id="ab-undo" class="btn danger">${esc(t.undo)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = key => modal.querySelector('#ab-' + key)
  const release = trapFocus(modal, () => close(), '#ab-close')
  const operation = el('operation'), policy = el('policy'), name = el('name')
  operation.value = zips ? 'extract' : 'pack'
  policy.value = 'skip'
  name.value = 'Archive.zip'
  let target = '', busy = false, page = 0, report
  const message = key => Object.hasOwn(t, key) ? t[key] :
    Object.hasOwn(T.zip_browser, key) ? T.zip_browser[key] : t.failed
  function close(openLog = false) {
    if (busy) return
    release()
    modal.remove()
    if (!openLog) onClose()
  }
  function controls() {
    for (const key of ['close', 'log', 'operation', 'policy', 'name', 'pick']) el(key).disabled = busy
    el('name-label').hidden = operation.value !== 'pack'
    el('policy-label').hidden = operation.value === 'pack'
    el('hint').textContent = operation.value === 'pack' ? t.packHint : t.extractHint
    el('preview').disabled = busy || !target
    el('commit').hidden = report?.batch?.state !== 'preview'
    el('commit').disabled = busy || !report?.batch?.rows.some(r => r.status === 'ready')
    el('undo').hidden = !report?.record?.rows.some(r => r.undoable)
    el('undo').disabled = busy
  }
  function render() {
    const batch = report?.batch
    const rows = batch?.rows ?? [], start = page * pageSize
    const shown = rows.slice(start, start + pageSize)
    for (const key of ['prev', 'next', 'page']) el(key).hidden = rows.length <= pageSize
    el('prev').disabled = !page
    el('next').disabled = start + pageSize >= rows.length
    el('page').textContent = `${start + 1}–${start + shown.length} / ${rows.length}`
    el('list').hidden = !shown.length
    el('list').innerHTML = shown.map(r => {
      const source = batch.sources[r.source].path
      const member = batch.operation === 'extract' ? ' › ' + r.name : ''
      return `<div class="ds-row"><div class="ds-meta">
        <span><bdi>${esc(source + member)}</bdi></span>
        <bdi>→ ${esc(r.target)}</bdi></div>
        <div class="ds-kind"><strong>${esc(t[r.status])}</strong>
          <span>${number(r.size)} ${esc(T.directory_snapshots.bytes)}</span></div></div>`
    }).join('')
    el('list').scrollTop = 0
    el('path').textContent = batch ? batch.target + (batch.name ? '/' + batch.name : '') : target
    const skipped = rows.filter(r => r.status === 'skipped').length
    el('status').textContent = batch ? [t[batch.operation], t[batch.state], t.manifest + ' ' + number(rows.length),
      t.skipped + ' ' + number(skipped), t.estimate + ' ' + number(batch.bytes) + ' ' + T.directory_snapshots.bytes].join(' · ')
      : t.choose
    el('error').textContent = [batch?.error && message(batch.error), report?.delayed && t.delayed].filter(Boolean).join(' ')
    controls()
  }
  function reset() {
    report = null
    page = 0
    render()
  }
  async function run(action, revision = report?.batch?.revision) {
    if (busy) return
    busy = true
    controls()
    el('error').textContent = ''
    el('status').textContent = t.working
    try {
      if (action === 'pick') {
        const selected = await api.pickFolder()
        if (selected) { target = selected; reset() }
        else render()
        return
      }
      const request = action === 'preview'
        ? { action, items, operation: operation.value, policy: policy.value, name: name.value, target }
        : { action, revision }
      report = await api.archiveBatch(request)
      page = 0
      render()
      if (action === 'commit') onChange()
    } catch (error) {
      if (action === 'pick') render()
      else reset()
      el('error').textContent = message(error)
    } finally {
      busy = false
      controls()
    }
  }
  el('close').onclick = () => close()
  name.oninput = operation.onchange = policy.onchange = reset
  for (const k of ['pick', 'preview', 'commit']) el(k).onclick = () => {
    if (!el(k).disabled && !el(k).hidden) return run(k)
  }
  function openLog(record) {
    if (busy) return
    close(true)
    return showTransferDialog([], true, onClose, onChange, record)
  }
  el('log').onclick = () => openLog()
  el('undo').onclick = () => openLog(report?.record)
  el('prev').onclick = () => { if (page) { page--; render() } }
  el('next').onclick = () => { if (!el('next').disabled) { page++; render() } }
  reset()
}
