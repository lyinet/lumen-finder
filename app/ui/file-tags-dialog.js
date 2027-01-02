import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { T } from './i18n.js'

export async function showFileTags(paths, onClose) {
  const t = T.file_tags
  const many = paths.length > 1
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="ft-title">
    <div class="modal-card file-tags-card">
      <h3 id="ft-title">${esc(t.title)}</h3>
      <bdi class="ft-path">${esc(many ? T.selection_count(paths.length) : paths[0])}</bdi>
      <div id="ft-status" role="status">${esc(t.loading)}</div>
      <div id="ft-fields" hidden>
        <p id="ft-hint">${esc(t.current)}</p>
        <div id="ft-tags" role="group" aria-labelledby="ft-hint"></div>
        <label class="field">${esc(t.add)}
          <input class="tagin" id="ft-add" autocomplete="off" placeholder="${esc(t.example)}">
        </label>
        <label id="ft-overwrite" ${many ? '' : 'hidden'}><input type="checkbox" id="ft-replace"> ${esc(t.replace)}</label>
        <label class="field">${esc(t.note)}
          <textarea class="tagin" rows="4" id="ft-note" maxlength="4000"></textarea>
        </label>
        <p>${esc(t.local)}</p>
      </div>
      <div id="ft-error" role="alert"></div>
      <div class="modal-acts">
        <button class="btn" id="ft-cancel">${esc(T.file_transfer.cancel)}</button>
        <button class="btn primary" id="ft-save" disabled>${esc(t.save)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = key => modal.querySelector('#ft-' + key)
  const save = el('save'), note = el('note'), add = el('add'), replace = el('replace')
  let closed = false, saving = false
  function close(changed = false) {
    if (closed || saving) return
    closed = true
    release()
    modal.remove()
    onClose(changed)
  }
  const release = trapFocus(modal, close, '#ft-cancel')
  el('cancel').onclick = () => close()
  let selection
  try { selection = await api.fileTags({ kind: 'read', paths }) }
  catch {
    if (!closed) { el('status').textContent = ''; el('error').textContent = t.storage }
    return
  }
  if (closed) return
  el('status').textContent = ''
  el('fields').hidden = false
  const tags = selection.tags, remove = new Set()
  el('tags').innerHTML = tags.length ? tags.map((tag, i) =>
    `<button class="btn small" data-tag="${i}" aria-pressed="false">${esc(tag)}</button>`).join('') : esc(t.none)
  el('tags').onclick = e => {
    const button = e.target.closest('[data-tag]')
    if (!button || saving) return
    const tag = tags[Number(button.dataset.tag)]
    if (remove.has(tag)) remove.delete(tag)
    else remove.add(tag)
    button.setAttribute('aria-pressed', String(remove.has(tag)))
  }
  note.value = selection.note ?? ''
  const original = note.value
  note.disabled = many
  replace.onchange = () => { note.disabled = !replace.checked; if (replace.checked) note.focus() }
  save.disabled = false
  save.onclick = async () => {
    if (saving || closed) return
    const added = [...new Set(add.value.split(/[,，]/).map(s => s.trim()).filter(Boolean))]
    const writeNote = many ? replace.checked : note.value !== original
    if (!remove.size && !added.length && !writeNote) return close()
    const request = { kind: 'edit', paths, add: added, remove: [...remove], ...(writeNote && { note: note.value }) }
    const busy = value => {
      saving = save.disabled = add.disabled = replace.disabled = el('cancel').disabled = value
      note.disabled = value || (many && !replace.checked)
    }
    busy(true)
    el('error').textContent = ''
    try { await api.fileTags(request) }
    catch (error) {
      busy(false)
      el('error').textContent = error === 'invalid' ? t.invalid : t.storage
      return
    }
    busy(false)
    close(true)
  }
}
