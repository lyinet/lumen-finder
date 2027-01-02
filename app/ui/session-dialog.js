import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { T } from './i18n.js'

export function showSessions({ store, capture, restore, resume, setResume, opener }) {
  const t = T.sessions
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="ws-title">
    <div class="modal-card preset-dialog session-card">
      <h3 id="ws-title">${esc(t.title)}</h3>
      <p>${esc(t.help)}</p>
      <label for="ws-name" id="ws-label">${esc(t.name)}</label>
      <div class="modal-acts">
        <input class="tagin" id="ws-name" autocomplete="off" aria-labelledby="ws-label">
        <button class="btn primary" id="ws-save">${esc(t.save)}</button>
        <button class="btn" id="ws-cancel" hidden>${esc(T.cancel)}</button>
      </div>
      <label for="ws-list">${esc(t.saved)}</label>
      <select class="tagin" id="ws-list" size="5" aria-describedby="ws-summary"></select>
      <p id="ws-summary"></p>
      <div class="modal-acts">
        <button class="btn primary" id="ws-restore">${esc(t.restore)}</button>
        <button class="btn" id="ws-rename">${esc(t.rename)}</button>
        <button class="btn" id="ws-remove">${esc(t.remove)}</button>
      </div>
      <label><input type="checkbox" id="ws-resume"> ${esc(t.resume)}</label>
      <div class="modal-acts">
        <div class="grow" id="ws-status" role="status" aria-live="polite"></div>
        <button class="btn" id="ws-close">${esc(t.close)}</button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = key => modal.querySelector('#ws-' + key)
  const name = el('name'), list = el('list'), status = el('status')
  let rows = [], editing = null, deleting = false, closed = false
  const selected = () => rows[list.selectedIndex]

  function close(returnFocus = true) {
    if (closed) return
    closed = true
    release()
    modal.remove()
    if (returnFocus) opener.focus()
  }
  const release = trapFocus(modal, () => close(), '#ws-name')
  el('close').onclick = () => close()
  modal.onclick = e => { if (e.target === modal) close() }

  function sync() {
    const session = selected()?.session
    el('summary').textContent = session
      ? [session.query || T.all, T.sort[session.sort], T.selection_count(session.selected.length)].join(' · ')
      : t.empty
    el('label').textContent = editing ? t.newName : t.name
    el('save').textContent = editing ? t.rename : t.save
    el('cancel').hidden = !editing && !deleting
    el('remove').textContent = deleting ? t.confirm : t.remove
    for (const key of ['restore', 'rename', 'remove']) el(key).disabled = !session || !!editing
    list.disabled = !!editing || !session
  }
  function draw(next, target) {
    rows = next
    editing = null
    deleting = false
    list.innerHTML = rows.map(row => `<option>${esc(row.name)}</option>`).join('')
    list.selectedIndex = rows.length ? Math.max(0, rows.findIndex(row => row.name === target)) : -1
    sync()
  }
  function attempt(action) {
    try { action() }
    catch (error) {
      status.textContent = error.message === 'duplicate_name' ? t.duplicate
        : error.message === 'invalid_name' ? t.invalid : t.storage
    }
  }
  function cancel() {
    if (editing) name.value = ''
    editing = null
    deleting = false
    status.textContent = ''
    sync()
  }
  list.onchange = cancel
  el('cancel').onclick = () => { cancel(); name.focus() }
  el('rename').onclick = () => {
    cancel()
    editing = selected().name
    name.value = editing
    sync()
    name.focus()
    name.setSelectionRange(0, name.value.length)
  }
  el('save').onclick = () => attempt(() => {
    const next = editing ? store.rename(editing, name.value) : store.save(name.value, capture())
    status.textContent = editing ? t.renamed : t.created
    draw(next, name.value.trim())
    name.value = ''
    list.focus()
  })
  name.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing && !event.repeat) {
      event.preventDefault()
      el('save').onclick()
    }
  }
  el('remove').onclick = () => {
    if (!deleting) {
      deleting = true
      status.textContent = t.confirm
      sync()
      return
    }
    attempt(() => {
      draw(store.remove(selected().name))
      status.textContent = t.removed
      if (rows.length) list.focus()
      else name.focus()
    })
  }
  el('restore').onclick = () => {
    const session = selected().session
    close(false)
    restore(session)
  }
  el('resume').checked = resume
  el('resume').onchange = () => {
    attempt(() => {
      setResume(el('resume').checked)
      resume = el('resume').checked
      status.textContent = resume ? t.enabled : t.disabled
    })
    el('resume').checked = resume
  }
  draw([])
  attempt(() => draw(store.list()))
}
