import { api } from './bridge.js'
import { bytes, esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'
import { keeperPath } from './result-duplicates.js'

// Keep the native group and file positions intact, including when opening
// just one group or skipping a group consumed by a previous cleanup.
export function duplicatePlan(groups, selections) {
  const choices = [], sections = [], seen = new Set()
  let count = 0, size = 0
  for (const { group, keep } of selections) {
    const item = groups[group]
    if (!Number.isInteger(group) || !item || item.done || item.files.length < 2 ||
        !Number.isInteger(keep) || !item.files[keep] || !Number.isSafeInteger(item.size) || item.size <= 0) return null
    const targets = []
    for (const [i, file] of item.files.entries()) {
      if (file.size !== item.size || !file.path || seen.has(file.path)) return null
      seen.add(file.path)
      if (i !== keep) targets.push(file.path)
    }
    choices.push({ group, keep })
    sections.push({ group, keeper: item.files[keep].path, targets })
    count += targets.length
    size += targets.length * item.size
  }
  return count && Number.isSafeInteger(size) ? { choices, sections, count, size } : null
}

export function showDuplicateCleanup(groups, initial, onCancel, execute, onResult) {
  const t = T.duplicate_cleanup
  const date = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium', timeStyle: 'medium' })
  const modified = seconds => {
    const value = new Date(seconds * 1000)
    return Number.isFinite(value.getTime()) ? date.format(value) : '—'
  }
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="dc-title">
    <div class="modal-card matches-card transfer-card">
      <div class="matches-head"><h3 id="dc-title">${esc(t.title)}</h3>
        <button class="btn small" id="dc-close">${esc(T.file_transfer.cancel)}</button></div>
      <div id="dc-options">
        <div class="xf-controls">
          <label>${esc(T.matches_rule)}<select id="dc-rule">
            <option value="manual">${esc(t.manual)}</option>
            <option value="path">${esc(T.matches_path)}</option>
            <option value="newest">${esc(T.matches_newest)}</option>
            <option value="oldest">${esc(T.matches_oldest)}</option>
            <option value="largest">${esc(t.largest)}</option>
          </select></label>
          <button class="btn" id="dc-folder">${esc(t.folder)}</button>
        </div>
        <p>${esc(t.help)}</p><bdi id="dc-path"></bdi>
      </div>
      <div id="dc-status" role="status"></div>
      <div id="dc-list" tabindex="0"></div>
      <div class="modal-acts">
        <button class="btn" id="dc-back" hidden>${esc(t.back)}</button>
        <span class="grow"></span>
        <button class="btn primary" id="dc-next">${esc(t.review)}</button>
        <button class="btn danger" id="dc-confirm" hidden></button>
      </div>
    </div></div>`)
  document.body.append(modal)
  const el = name => modal.querySelector('#dc-' + name)
  const rule = el('rule'), folder = el('folder'), path = el('path'), list = el('list')
  const next = el('next'), confirm = el('confirm'), back = el('back'), status = el('status')
  const draft = initial.map(choice => ({ ...choice }))
  let plan, busy = false, closed = false
  function close() {
    if (busy || closed) return
    closed = true
    release()
    modal.remove()
    onCancel()
  }
  const release = trapFocus(modal, close, '#dc-rule')
  el('close').onclick = close

  function draw() {
    const check = plan || duplicatePlan(groups, draft)
    next.disabled = !check
    next.hidden = el('options').hidden = !!plan
    confirm.hidden = back.hidden = !plan
    status.textContent = !check ? T.dupes_reason.stale : [
      T.matches_waste(check.count, bytes(check.size)), plan ? t.warning : t.choose,
    ].join(' · ')
    if (!check) { list.innerHTML = ''; return }
    if (plan) confirm.textContent = T.dupes_trash(plan.count)
    list.innerHTML = check.sections.map(({ group, keeper, targets }, index) => {
      const info = groups[group]
      const rows = plan
        ? [keeper, ...targets].map((file, i) => `<div class="dc-item" data-action="${i ? 'trash' : 'keep'}">
            <strong>${esc(i ? T.file_transfer.trash : T.dupes_keep)}</strong><bdi>${esc(file)}</bdi></div>`).join('')
        : info.files.map((file, i) => `<label class="dc-item">
            <input type="radio" name="dc-${group}" data-index="${index}" value="${i}" ${i === draft[index].keep ? 'checked' : ''}>
            <span><bdi>${esc(file.path)}</bdi><small>${esc(modified(file.mtime))}</small></span></label>`).join('')
      return `<section><h4>${esc(T.matches_group(group + 1))} · ${esc(T.dupes_copies(info.files.length))} × ${bytes(info.size)}</h4>${rows}</section>`
    }).join('')
    list.scrollTop = 0
  }

  function applyRule(value, directory = '') {
    for (const choice of draft) {
      const files = groups[choice.group].files
      const selected = keeperPath(files, value, directory)
      choice.keep = files.findIndex(file => file.path === selected)
    }
    path.textContent = directory
    draw()
  }
  rule.onchange = () => {
    if (busy || closed || plan || rule.value === 'manual') return
    applyRule(rule.value)
  }
  folder.onclick = async () => {
    if (busy || closed || plan || folder.disabled) return
    folder.disabled = rule.disabled = next.disabled = true
    list.inert = true
    try {
      const selected = await api.pickFolder()
      if (!closed && selected) {
        rule.value = 'manual'
        applyRule('folder', selected)
      }
    } catch { if (!closed) status.textContent = T.folder_error }
    finally {
      folder.disabled = rule.disabled = list.inert = false
      next.disabled = !duplicatePlan(groups, draft)
    }
  }
  list.onchange = ({ target }) => {
    if (busy || closed || plan || folder.disabled) return
    const choice = draft[Number(target.dataset.index)], keep = Number(target.value)
    if (!choice || !Number.isInteger(keep) || !groups[choice.group].files[keep]) return
    choice.keep = keep
    rule.value = 'manual'
    path.textContent = ''
  }
  next.onclick = () => {
    if (closed || busy || plan || next.disabled) return
    plan = duplicatePlan(groups, draft)
    draw()
    list.focus()
  }
  back.onclick = () => {
    if (closed || busy || !plan) return
    plan = null
    draw()
    rule.focus()
  }
  confirm.onclick = async event => {
    if (closed || busy || !plan || event?.detail > 1) return
    busy = confirm.disabled = back.disabled = el('close').disabled = true
    status.textContent = T.dupes_checking
    let reply
    try { reply = await execute(plan.choices) }
    catch { reply = { results: [], batch: null } } // Lost reply. Never replay.
    closed = true
    release()
    modal.remove()
    onResult(plan.choices, reply)
  }
  draw()
}
