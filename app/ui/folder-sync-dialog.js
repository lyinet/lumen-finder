import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'
import { showTransferDialog } from './transfer-dialog.js'

const actionable = row => ['sourceOnly', 'newer'].includes(row.kind)
const kinds = ['sourceOnly', 'newer', 'targetNewer', 'conflict', 'same', 'targetOnly']
export function showFolderSync(onClose, onChange) {
  const t = T.folder_sync, xf = T.file_transfer
  const number = new Intl.NumberFormat(LANG).format
  const date = new Intl.DateTimeFormat(LANG, { dateStyle: 'short', timeStyle: 'medium' })
  const detail = m => m ? number(m.size) + ' ' + T.directory_snapshots.bytes + ' · ' +
    date.format(m.mtime * 1000) + (m.nanos ? ' +' + m.nanos + ' ns' : '') : '—'
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="fs-title">
    <div class="modal-card matches-card transfer-card snapshot-card plan-card">
      <div class="matches-head"><h3 id="fs-title">${esc(t.title)}</h3>
        <div class="modal-acts"><button class="btn small" id="fs-log">${esc(xf.log)}</button>
        <button class="btn small" id="fs-close">${esc(T.share_close)}</button></div></div>
      <div class="plan-folders">
        <button class="btn" id="fs-source">${esc(t.source)}</button><bdi id="fs-left"></bdi>
        <button class="btn" id="fs-target">${esc(xf.choose)}</button><bdi id="fs-right"></bdi>
      </div>
      <p>${esc(t.help)}</p>
      <div id="fs-status" role="status"></div>
      <div id="fs-error" role="alert"></div>
      <div class="plan-list" id="fs-list" tabindex="0" aria-label="${esc(t.title)}"></div>
      <div class="modal-acts">
        <button class="btn small" id="fs-prev">${esc(T.folder_summary.previous)}</button>
        <span id="fs-page" aria-live="polite"></span>
        <button class="btn small" id="fs-next">${esc(T.folder_summary.next)}</button>
        <span class="grow"></span>
        <button class="btn" id="fs-preview">${esc(t.preview)}</button>
        <button class="btn primary" id="fs-commit">${esc(t.commit)}</button>
        <button class="btn" id="fs-undo">${esc(T.archives.undo)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = key => modal.querySelector('#fs-' + key)
  const release = trapFocus(modal, () => close(), '#fs-source')
  let busy = false, closed = false, page = 0, plan, record
  const folders = { source: '', target: '' }
  function close(log = false) {
    if (busy || closed) return
    closed = true
    release()
    modal.remove()
    if (log) showTransferDialog([], true, onClose, onChange, log === true ? undefined : log)
    else onClose()
  }
  function controls() {
    for (const key of ['source', 'target', 'close', 'log', 'undo']) el(key).disabled = busy
    el('preview').disabled = busy || !folders.source || !folders.target
    el('commit').hidden = !plan || !!record
    el('commit').disabled = busy || !!record || !plan?.rows.some(actionable)
    el('undo').hidden = !record?.rows.some(r => r.undoable)
    el('prev').disabled = busy || !page
    el('next').disabled = busy || (page + 1) * 50 >= (plan?.rows.length ?? 0)
  }
  function render() {
    const rows = plan?.rows ?? [], start = page * 50
    el('left').textContent = plan?.source ?? folders.source
    el('right').textContent = plan?.target ?? folders.target
    const ready = rows.filter(actionable)
    const done = record?.rows.filter(r => r.status === 'done').length
    const counts = kinds.map(k => [k, rows.filter(r => r.kind === k).length]).filter(([, n]) => n)
    el('status').textContent = !plan ? xf.chooseHint : [
      record ? xf.result(done, rows.length - done) : xf.preview(ready.length, rows.length - ready.length),
      !record && number(ready.reduce((n, r) => n + r.source.size, 0)) + ' ' + T.directory_snapshots.bytes,
      ...counts.map(([k, n]) => t[k] + ' ' + number(n)),
      record?.recovery && t.recovery + ' ' + record.recovery,
    ].filter(Boolean).join(' · ')
    el('list').hidden = !rows.length
    el('list').innerHTML = rows.slice(start, start + 50).map((r, i) => {
      const result = record?.rows[start + i].status
      const action = result === 'done' ? xf.copied : !actionable(r) ? t.skipped
        : result ? (t[result] ?? xf[result] ?? xf.failed) : xf.copy
      return `<div class="ds-row">
        <div class="ds-meta"><bdi>${esc(r.relative)}</bdi>
          <span>${esc(detail(r.source))} → ${esc(detail(r.target))}</span></div>
        <div class="ds-kind"><strong>${esc(t[r.kind])}</strong>
          <span class="${actionable(r) && (!result || result === 'done') ? 'ds-added' : ''}">${esc(action)}</span></div>
      </div>`
    }).join('')
    el('list').scrollTop = 0
    for (const k of ['prev', 'next', 'page']) el(k).hidden = rows.length <= 50
    el('page').textContent = `${start + 1}–${Math.min(start + 50, rows.length)} / ${rows.length}`
    el('error').textContent = record?.delayed ? T.rename.delayed : ''
    controls()
  }
  async function run(action) {
    if (busy || closed || el(action).disabled || el(action).hidden) return
    busy = true
    controls()
    el('status').textContent = T.quick_batch_busy
    el('error').textContent = ''
    try {
      if (action === 'commit') {
        record = await api.folderSync({ action, revision: plan.revision })
        onChange()
      } else if (action === 'preview') {
        plan = await api.folderSync({ action, ...folders })
        record = null
      } else {
        const path = await api.pickFolder(action)
        if (path) {
          folders[action] = path
          plan = record = null
        }
      }
      page = 0
      render()
    } catch (error) {
      plan = record = null
      render()
      el('error').textContent = t[error] ?? xf[error] ?? (action === 'commit' ? xf.commitError : xf.error)
    } finally {
      busy = false
      controls()
    }
  }
  el('close').onclick = () => close()
  el('log').onclick = () => close(true)
  el('undo').onclick = () => { if (record) close(record) }
  el('prev').onclick = () => { if (!el('prev').disabled) { page--; render() } }
  el('next').onclick = () => { if (!el('next').disabled) { page++; render() } }
  for (const k of ['source', 'target', 'preview', 'commit']) el(k).onclick = () => run(k)
  render()
}
