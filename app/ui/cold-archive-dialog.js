import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'

export function showColdArchive(onClose, onChange, onLog, manifest) {
  const t = T.cold_archive, xf = T.file_transfer
  const number = new Intl.NumberFormat(LANG).format
  const bytes = n => number(n) + ' ' + T.directory_snapshots.bytes
  const date = new Intl.DateTimeFormat(LANG, { dateStyle: 'short', timeStyle: 'medium' })
  const message = key => [t, xf, T.folder_sync].find(section => Object.hasOwn(section, key))?.[key] ?? xf.failed
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="cold-title">
    <div class="modal-card matches-card transfer-card snapshot-card plan-card">
      <div class="matches-head"><h3 id="cold-title">${esc(t.title)}</h3>
        <div class="modal-acts">
          <button class="btn small" id="cold-open">${esc(t.open)}</button>
          <button class="btn small" id="cold-log">${esc(xf.log)}</button>
          <button class="btn small" id="cold-close">${esc(T.share_close)}</button>
        </div></div>
      <div id="cold-options">
        <div class="plan-folders">
          <button class="btn" id="cold-source">${esc(t.source)}</button><bdi id="cold-left"></bdi>
          <button class="btn" id="cold-target">${esc(t.target)}</button><bdi id="cold-right"></bdi>
        </div>
        <div class="xf-controls" id="cold-filters">
          ${['days', 'min', 'max'].map(key => `<label>${esc(t[key])}
            <input id="cold-${key}" type="number" min="0" step="1"></label>`).join('')}
          <label>${esc(t.type)}<select id="cold-kind">
            <option value="">${esc(T.all)}</option>
            ${Object.entries(T.kind).map(([k, label]) => `<option value="${esc(k)}">${esc(label)}</option>`).join('')}
          </select></label>
        </div>
        <p>${esc(t.help)}</p>
      </div>
      <div id="cold-summary"></div>
      <bdi id="cold-path"></bdi>
      <div id="cold-status" role="status"></div>
      <div id="cold-error" role="alert"></div>
      <div class="plan-list" id="cold-list" tabindex="0" aria-label="${esc(t.manifest)}"></div>
      <div class="modal-acts">
        <button class="btn small" id="cold-prev">${esc(T.folder_summary.previous)}</button>
        <span id="cold-page" aria-live="polite"></span>
        <button class="btn small" id="cold-next">${esc(T.folder_summary.next)}</button>
        <span class="grow"></span>
        <button class="btn" id="cold-new">${esc(t.newPlan)}</button>
        <button class="btn" id="cold-preview">${esc(t.preview)}</button>
        <button class="btn primary" id="cold-commit">${esc(t.commit)}</button>
        <button class="btn primary" id="cold-restore">${esc(t.restore)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = key => modal.querySelector('#cold-' + key)
  const release = trapFocus(modal, () => close(), manifest ? '#cold-close' : '#cold-source')
  const folders = { source: '', target: '' }
  let report, page = 0, busy = false, closed = false
  el('days').value = '180'
  el('min').value = '0'
  el('max').value = el('kind').value = ''
  function close(log = false) {
    if (busy || closed) return
    closed = true
    release()
    modal.remove()
    if (log) onLog()
    else onClose()
  }
  function controls() {
    const preview = report?.state === 'preview'
    const reviewing = !!report && !preview
    for (const k of ['source', 'target', 'days', 'min', 'max', 'kind', 'log', 'open', 'close', 'new']) el(k).disabled = busy
    el('options').hidden = el('preview').hidden = reviewing
    el('new').hidden = !reviewing
    el('preview').disabled = busy || !folders.source || !folders.target
    el('commit').hidden = !preview
    el('commit').disabled = busy || !report?.rows.some(r => r.status === 'ready')
    el('restore').hidden = !reviewing || !report.rows.some(r => r.status === 'archived')
    el('restore').disabled = busy
    el('prev').disabled = busy || !page
    el('next').disabled = busy || (page + 1) * 50 >= (report?.rows.length ?? 0)
  }
  function render() {
    const rows = report?.rows ?? [], start = page * 50
    el('left').textContent = folders.source
    el('right').textContent = folders.target
    const live = rows.filter(r => ['ready', 'archived', 'restored'].includes(r.status))
    const skipped = rows.length - live.length
    el('summary').textContent = report ? [t.files + ' ' + number(live.length) + ' / ' + number(rows.length),
      t.total + ' ' + bytes(live.reduce((sum, r) => sum + r.size, 0)),
      t.days + ' ' + report.filters.days, T.kind[report.filters.kind] ?? T.all].join(' · ') : ''
    el('path').textContent = report ? [report.source + ' → ' + report.target, t.manifest + ' ' + report.manifest].join('\n') : ''
    const counts = ['ready', 'archived', 'restored', 'alreadyRestored', 'conflict', 'changed'].map(k =>
      [k, rows.filter(r => r.status === k).length]).filter(([, n]) => n)
    el('status').textContent = !report ? xf.chooseHint : !rows.length ? t.empty : [
      ...counts.map(([k, n]) => message(k) + ' ' + number(n)), t.skipped + ' ' + number(skipped),
      report.state !== 'preview' && t.restoreHint,
    ].filter(Boolean).join(' · ')
    el('error').textContent = [report?.delayed && T.rename.delayed, report?.listsFailed && xf.listsFailed].filter(Boolean).join(' ')
    el('list').hidden = !rows.length
    el('list').innerHTML = rows.slice(start, start + 50).map(row =>
      `<div class="ds-row"><div class="ds-meta"><bdi>${esc(row.from)}</bdi>
        <span>→ <bdi>${esc(row.to)}</bdi></span>
        <span>${esc([T.kind[row.kind], bytes(row.size), date.format(row.mtime * 1000)].filter(Boolean).join(' · '))}</span></div>
        <div class="ds-kind"><strong>${esc(message(row.status))}</strong></div></div>`).join('')
    el('list').scrollTop = 0
    el('page').textContent = `${start + 1}–${Math.min(start + 50, rows.length)} / ${rows.length}`
    for (const k of ['prev', 'next', 'page']) el(k).hidden = rows.length <= 50
    controls()
  }
  function filters() {
    const value = k => {
      const raw = el(k).value.trim()
      if (k === 'max' && !raw && !el(k).validity?.badInput) return null
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw 'filtersInvalid'
      return Number(raw)
    }
    const days = value('days'), minBytes = value('min'), maxBytes = value('max')
    if (days > 36500 || (maxBytes !== null && minBytes > maxBytes)) throw 'filtersInvalid'
    return { days, minBytes, maxBytes, kind: el('kind').value || null }
  }
  function reset() {
    if (busy) return
    report = null
    page = 0
    render()
  }
  async function run(action, path) {
    if (closed || busy || el(action).hidden || el(action).disabled) return
    busy = true
    controls()
    el('error').textContent = ''
    el('status').textContent = T.quick_batch_busy
    try {
      if (action === 'source' || action === 'target') {
        const folder = await api.pickFolder(action === 'source' ? 'coldSource' : 'target')
        if (folder) {
          folders[action] = folder
          report = null
        }
      } else if (action === 'open') {
        const selected = path ?? await api.pickColdManifest()
        if (selected) report = await api.coldArchive({ action, manifest: selected })
      } else if (action === 'preview') {
        report = await api.coldArchive({ action, ...folders, filters: filters() })
      } else {
        report = await api.coldArchive({ action, revision: report.revision })
        onChange()
      }
      page = 0
      render()
    } catch (error) {
      const recovery = error === 'partial' ? report?.target : ''
      report = null
      render()
      el('error').textContent = [message(error), recovery].filter(Boolean).join(' ')
    } finally {
      busy = false
      controls()
    }
  }
  el('close').onclick = () => close()
  el('log').onclick = () => close(true)
  el('new').onclick = reset
  el('prev').onclick = () => { if (!el('prev').disabled) { page--; render() } }
  el('next').onclick = () => { if (!el('next').disabled) { page++; render() } }
  for (const k of ['source', 'target', 'preview', 'commit', 'open', 'restore']) el(k).onclick = () => run(k)
  for (const k of ['days', 'min', 'max']) el(k).oninput = reset
  el('kind').onchange = reset
  render()
  if (manifest) return run('open', manifest)
}
