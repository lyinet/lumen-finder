import { T } from './i18n.js'
import { esc, presetSummary } from './common.js'
import { h, trapFocus } from './dialog.js'
import { commandEntries, currentCommandPreset, matchingCommands } from './commands.js'
import { commandShortcut } from './keyboard.js'

export function openCommandPalette({ opener, actions, history, searches, runSaved, onClose }) {
  const modal = h(`<div class="modal-bg command-bg" role="dialog" aria-modal="true" aria-labelledby="command-title">
    <div class="modal-card command-card">
      <div class="command-head"><h3 id="command-title">${T.command_title}</h3>
        <button class="btn small" id="command-close">${T.share_close}</button></div>
      <input id="command-input" role="combobox" aria-label="${esc(T.command_prompt)}"
        placeholder="${esc(T.command_prompt)}" autocomplete="off" spellcheck="false"
        aria-autocomplete="list" aria-expanded="true" aria-controls="command-options" aria-describedby="command-help">
      <div id="command-status" role="status" aria-atomic="true"></div>
      <div id="command-options" role="listbox" aria-label="${esc(T.command_title)}"></div>
      <small id="command-help">${T.command_help}</small>
    </div>
  </div>`)
  document.body.append(modal)
  const input = modal.querySelector('#command-input'), list = modal.querySelector('#command-options')
  const status = modal.querySelector('#command-status')
  let catalog, rows = [], active = -1, closed = false, requiresSelection = false

  function close(restore = true) {
    if (closed) return
    closed = true
    release()
    modal.remove()
    onClose()
    if (restore && opener?.isConnected) opener.focus()
  }
  function select(index) {
    list.children[active]?.setAttribute('aria-selected', 'false')
    active = index
    const option = list.children[active]
    if (!option) return input.removeAttribute('aria-activedescendant')
    if (requiresSelection) {
      requiresSelection = false
      announce()
    }
    option.setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', option.id)
    option.scrollIntoView({ block: 'nearest' })
  }
  function announce() {
    status.textContent = [
      requiresSelection ? T.command_changed : '',
      !rows.length ? T.command_empty : '',
      catalog.skipped ? T.command_skipped(catalog.skipped) : !searches().length ? T.command_no_saved : '',
    ].filter(Boolean).join(' ')
  }
  function draw(previous, conflict = false) {
    rows = matchingCommands(catalog.entries, input.value)
    let next = rows.length ? 0 : -1
    if (previous) {
      next = rows.findIndex(row => row.key === previous.key)
      if (next < 0 || (previous.preset && !currentCommandPreset(previous.preset, searches()))) conflict = true
    }
    requiresSelection = conflict
    announce()
    list.innerHTML = rows.map(({ title, preset, last }, i) => `<div role="option" id="command-option-${i}"
      aria-selected="false" data-option="${i}">
      <span class="command-label"><b>${esc(title)}</b>${preset ? `<small>${esc(presetSummary(preset))}</small>` : ''}</span>
      ${last ? `<small class="command-recent">${T.command_recent}</small>` : ''}
      <span class="command-type">${preset ? T.command_saved : T.command_action}</span>
    </div>`).join('')
    select(conflict ? -1 : next)
  }
  function refresh(conflict = false) {
    if (closed) return
    catalog = commandEntries(actions, searches(), history)
    // Repeated notifications must not silently arm a replacement for Enter.
    draw(rows[active], conflict || requiresSelection)
  }
  function activate(index) {
    const row = rows[index]
    if (!row || closed) return
    if (row.preset) {
      const current = currentCommandPreset(row.preset, searches())
      if (!current) return refresh(true)
      close()
      return runSaved(current)
    }
    close()
    if (row.action.run() !== false) history.record(row.action.id)
  }

  const release = trapFocus(modal, close, '#command-input')
  modal.querySelector('#command-close').onclick = () => close()
  modal.onclick = event => { if (event.target === modal) close() }
  input.oninput = () => draw()
  input.onkeydown = event => {
    if (event.isComposing || event.defaultPrevented) return
    if (commandShortcut(event)) {
      event.preventDefault()
      if (!event.repeat) close()
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) return activate(active)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!rows.length) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      select(((active < 0 && step < 0 ? 0 : active) + step + rows.length) % rows.length)
    }
  }
  list.onmousedown = event => event.preventDefault()
  list.onclick = event => {
    const option = event.target.closest('[data-option]')
    if (option && list.contains(option)) return activate(Number(option.dataset.option))
  }
  refresh()
  input.focus()
  return { close, refresh }
}
