import { api } from './bridge.js'
import { bytes, esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { T } from './i18n.js'

export function showLargeCleanup(onClose, onResult) {
  const t = T.large_cleanup
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="lc-title">
    <div class="modal-card matches-card transfer-card">
      <div class="matches-head"><h3 id="lc-title">${esc(t.title)}</h3>
        <button class="btn small" id="lc-close">${esc(T.share_close)}</button></div>
      <div class="xf-controls">
        <label>${esc(t.threshold)}<input id="lc-min" type="number" min="1" step="1" max="4294967295" value="100"></label>
        <button class="btn" id="lc-scan">${esc(t.scan)}</button>
      </div>
      <p>${esc(t.help)}</p>
      <div id="lc-status" role="status"></div>
      <div id="lc-error" role="alert"></div>
      <div id="lc-list"></div>
      <div class="modal-acts">
        <strong id="lc-estimate" aria-live="polite"></strong><span class="grow"></span>
        <button class="btn" id="lc-cancel" hidden>${esc(T.file_transfer.cancel)}</button>
        <button class="btn danger" id="lc-apply" disabled>${esc(t.review)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = name => modal.querySelector('#lc-' + name)
  const threshold = el('min'), scan = el('scan'), list = el('list'), apply = el('apply')
  const status = el('status'), error = el('error'), cancel = el('cancel')
  let snapshot, confirmation, busy = false, writing = false, closed = false
  const selected = new Set(), files = new Map()
  threshold.value = '100'

  function close() {
    if (writing || closed) return
    closed = true
    release()
    modal.remove()
    onClose()
  }
  const release = trapFocus(modal, close, '#lc-min')
  el('close').onclick = close

  function controls() {
    threshold.disabled = scan.disabled = busy || !!confirmation
    cancel.hidden = !confirmation
    cancel.disabled = busy
    el('close').disabled = writing
    apply.disabled = busy || !selected.size
    apply.textContent = confirmation ? t.confirm : t.review
    const size = confirmation?.bytes ?? [...selected].reduce((sum, k) => sum + files.get(k).size, 0)
    el('estimate').textContent = t.estimate(selected.size, bytes(size))
  }

  function reset() {
    snapshot = confirmation = null
    files.clear()
    selected.clear()
    list.innerHTML = error.textContent = status.textContent = ''
    controls()
  }

  function render() {
    status.textContent = confirmation ? t.warning : files.size ? t.found(files.size) : t.empty
    list.innerHTML = snapshot.groups.map(group => {
      const rows = confirmation ? group.files.filter(file => selected.has(file.key)) : group.files
      if (!rows.length) return ''
      const total = confirmation ? rows.reduce((n, file) => n + file.size, 0) : group.bytes
      return `<section><h4>${esc(T.kind[group.kind])} · ${rows.length} · ${bytes(total)}</h4>
        ${rows.map(file => `<label><input type="checkbox" data-key="${file.key}"
          ${selected.has(file.key) ? 'checked' : ''} ${confirmation ? 'disabled' : ''}>
          <bdi>${esc(file.path)}</bdi><span>${bytes(file.size)}</span></label>`).join('')}</section>`
    }).join('')
    list.scrollTop = 0
    controls()
  }

  threshold.oninput = () => { if (!busy && !confirmation) reset() }
  scan.onclick = async () => {
    if (closed || busy || confirmation) return
    reset()
    const minimum = Number(threshold.value)
    if (!Number.isInteger(minimum) || minimum < 1 || minimum > 0xffffffff) {
      error.textContent = t.invalid
      threshold.focus()
      return
    }
    busy = true
    controls()
    status.textContent = t.scanning
    try {
      const result = await api.scanLargeFiles(minimum)
      if (closed) return
      snapshot = result
      for (const group of snapshot.groups) for (const file of group.files) files.set(file.key, file)
      render()
    } catch {
      reset()
      error.textContent = t.failed
    } finally {
      busy = false
      controls()
    }
  }
  list.onchange = ({ target }) => {
    if (closed || busy || confirmation || !snapshot) return
    const key = Number(target.dataset.key)
    if (!files.has(key)) return
    if (target.checked) selected.add(key)
    else selected.delete(key)
    controls()
  }
  cancel.onclick = () => {
    if (busy || closed || !confirmation) return
    confirmation = null
    render()
    apply.focus()
  }
  apply.onclick = async event => {
    // The same button becomes Confirm after the preview resolves.
    if (event?.detail > 1 || closed || busy || !snapshot || !selected.size) return
    busy = true
    writing = !!confirmation
    controls()
    status.textContent = writing ? T.quick_batch_busy : T.file_transfer.checking
    let batch
    try {
      if (writing) {
        batch = await api.trashLargeFiles(confirmation.ticket)
      } else {
        const preview = await api.previewLargeCleanup(snapshot.revision, [...selected])
        if (closed) return
        if (preview.count !== selected.size) throw 'invalidSelection'
        confirmation = preview
        render()
      }
    } catch (reason) {
      reset()
      error.textContent = reason === 'staleCleanup' || reason === 'invalidSelection' ? t.stale
        : writing ? t.unconfirmed : t.failed
    } finally {
      busy = writing = false
      controls()
    }
    if (closed) return
    if (batch) {
      close()
      onResult(batch)
    } else (confirmation ? cancel : scan).focus()
  }
  reset()
}
