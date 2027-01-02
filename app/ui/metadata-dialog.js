import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { T } from './i18n.js'
import { metadataColors } from './metadata.js'

const splitTags = text => [...new Set(text.split(/[,，]/).map(tag => tag.trim()).filter(Boolean))]

function reviewRow({ path, before, after, changed }) {
  const t = T.metadata
  const empty = `<em>${esc(t.empty)}</em>`
  const values = (title, item) => {
    const marker = metadataColors.includes(item.color)
      ? `<span class="metadata-dot" data-marker="${item.color}">${esc(t.colors[item.color])}</span>` : empty
    const tags = item.tags.map(tag => `<bdi>${esc(tag)}</bdi>`).join(', ')
    return `<div><strong>${esc(title)}</strong><dl>
      <dt>${esc(t.tags)}</dt><dd>${tags || empty}</dd>
      <dt>${esc(T.file_tags.note)}</dt><dd>${item.note ? esc(item.note) : empty}</dd>
      <dt>${esc(t.color)}</dt><dd>${marker}</dd>
    </dl></div>`
  }
  const name = `<bdi>${esc(path)}</bdi>`
  if (!changed) {
    return `<section><details><summary>${name}<span class="md-skip">${esc(t.unchanged)}</span></summary>
      <div class="md-comparison">${values(t.before, before)}</div></details></section>`
  }
  return `<section>${name}<div class="md-comparison">${values(t.before, before)}${values(t.after, after)}</div></section>`
}

export function showMetadataEditor(paths, onClose) {
  const t = T.metadata
  const option = (value, label) => `<option value="${value}">${esc(label)}</option>`
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="md-title">
    <div class="modal-card metadata-card">
      <h3 id="md-title">${esc(t.title)} · ${esc(T.selection_count(paths.length))}</h3>
      <div id="md-fields">
        <label>${esc(T.file_tags.add)}<input class="tagin" id="md-add" autocomplete="off" placeholder="${esc(T.file_tags.example)}"></label>
        <label>${esc(t.remove)}<input class="tagin" id="md-remove" autocomplete="off"></label>
        <label>${esc(T.file_tags.note)}<select class="tagin" id="md-mode">
          ${option('keep', t.keep)}${option('append', t.append)}${option('replace', t.replace)}${option('clear', t.clear)}
        </select></label>
        <label>${esc(t.color)}<select class="tagin" id="md-color">
          ${option('keep', t.keep)}${option('clear', t.clear)}${metadataColors.map(key => option(key, t.colors[key])).join('')}
        </select></label>
        <textarea class="tagin" id="md-note" rows="4" aria-label="${esc(T.file_tags.note)}" hidden></textarea>
      </div>
      <p>${esc(t.hint)}</p>
      <div id="md-status" role="status"></div>
      <div id="md-error" role="alert"></div>
      <div id="md-review" role="region" aria-label="${esc(t.preview)}" tabindex="0" hidden></div>
      <div class="modal-acts">
        <button class="btn" id="md-cancel">${esc(T.file_transfer.cancel)}</button>
        <span class="grow"></span>
        <button class="btn" id="md-back" hidden>${esc(t.back)}</button>
        <button class="btn primary" id="md-preview">${esc(t.preview)}</button>
        <button class="btn primary" id="md-apply" hidden disabled>${esc(t.apply)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = key => modal.querySelector('#md-' + key)
  const add = el('add'), remove = el('remove'), mode = el('mode'), color = el('color'), note = el('note')
  const preview = el('preview'), apply = el('apply'), back = el('back'), cancel = el('cancel')
  const status = el('status'), error = el('error'), review = el('review')
  let ticket, busy = false, closed = false
  color.value = mode.value = 'keep'
  mode.onchange = () => {
    note.hidden = !['append', 'replace'].includes(mode.value)
    if (!note.hidden) note.focus()
  }
  function lock(value) {
    busy = value
    for (const field of [add, remove, mode, color, note, preview, back, cancel]) field.disabled = value
    apply.disabled = value || ticket == null
  }
  function discard() {
    if (ticket != null) api.discardMetadata(ticket).catch(() => {})
    ticket = null
  }
  function close(batch) {
    if (closed || busy) return
    closed = true
    discard()
    release()
    modal.remove()
    onClose(batch)
  }
  const release = trapFocus(modal, () => close(), '#md-add')
  cancel.onclick = () => close()
  function editing(value) {
    el('fields').hidden = preview.hidden = !value
    review.hidden = back.hidden = apply.hidden = value
    status.textContent = error.textContent = review.innerHTML = ''
    if (value && !busy) add.focus()
  }
  back.onclick = () => {
    if (closed || busy) return
    discard()
    editing(true)
    lock(false)
  }
  preview.onclick = async () => {
    if (closed || busy || preview.hidden) return
    if (['append', 'replace'].includes(mode.value) && !note.value) {
      error.textContent = t.needNote
      note.focus()
      return
    }
    const edit = { paths, add: splitTags(add.value), remove: splitTags(remove.value) }
    if (mode.value !== 'keep') edit.note = mode.value === 'clear' ? '' : note.value
    if (mode.value === 'append') edit.append = true
    if (color.value !== 'keep') edit.color = color.value === 'clear' ? '' : color.value
    lock(true)
    error.textContent = ''
    status.textContent = T.quick_batch_busy
    try {
      const plan = await api.previewMetadata(edit)
      const count = plan.rows.filter(row => row.changed).length
      ticket = count ? plan.ticket : null
      editing(false)
      status.textContent = t.summary(count, plan.rows.length - count)
      review.innerHTML = plan.rows.map(reviewRow).join('')
      review.scrollTop = 0
      lock(false)
      review.focus()
    } catch (e) {
      discard()
      lock(false)
      editing(true)
      error.textContent = e === 'invalid' ? T.file_tags.invalid : T.file_tags.storage
    }
  }
  apply.onclick = async () => {
    if (closed || busy || apply.hidden || ticket == null) return
    const reviewed = ticket
    ticket = null
    lock(true)
    status.textContent = T.quick_batch_busy
    let batch
    try { batch = await api.commitMetadata(reviewed) }
    catch (e) {
      lock(false)
      editing(true)
      error.textContent = e === 'stale' ? t.stale : t.unconfirmed
      return
    }
    lock(false)
    close(batch)
  }
  editing(true)
  lock(false)
}
