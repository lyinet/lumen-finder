import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'
import { esc } from './common.js'
import { api } from './bridge.js'
import { invalidCharacters, nameIssue, renameItems, renameStems, ruleError } from './rename-rules.js'

// Both the toolbar and the operation log use the same native rename slot.
export let lastRename = null
export function rememberRename(report, current = lastRename, restoring = true) {
  if (!current || current.report.revision !== report.revision) return
  const items = current.items.map((item, i) => report.parked?.[i] ? { ...item, parked: report.parked[i] } : item)
  const record = { items, report, at: current.at ?? Date.now(), phase: restoring ? 'undo' : 'apply' }
  if (report.undoable) lastRename = record
  else if (restoring) lastRename = null
  const back = document.querySelector('#undo-rename')
  if (back) back.hidden = !lastRename
  return record
}

const textKeys = ['find', 'replacement', 'prefix', 'suffix']
const tokens = ['name', 'parent', 'seq', 'date', 'modified']
const choices = {
  caseMode: ['keep', 'upper', 'lower', 'titleCase'],
  dateMode: ['none', 'today', 'modified'],
  dateFormat: ['iso', 'compact'],
}

function ruleFields() {
  const t = T.rename
  const label = (key, control) => `<label><span>${esc(t[key])}</span>${control}</label>`
  return `<fieldset id="rename-fields">
    <legend>${esc(t.help)}</legend>
    <div class="rename-grid">${textKeys.map(key => label(key,
      `<input class="tagin" id="rename-${key}" maxlength="255" autocomplete="off" />`)).join('')}</div>
    <div class="rename-pattern">
      <label class="rename-sequence"><input type="checkbox" id="rename-regex" />${esc(t.regex)}</label>
      <span>${esc(t.regexHelp)}</span>
    </div>
    <div class="rename-template">
      ${label('template', '<input class="tagin" id="rename-template" placeholder="{parent}_{date}_{seq}_{name}" maxlength="255" autocomplete="off" aria-describedby="rename-hint" />')}
      <div class="rename-tokens">${tokens.map(key =>
        `<button type="button" class="btn small" id="rename-insert-${key}">${esc(t[key])} <code>{${key}}</code></button>`).join('')}</div>
      <span id="rename-hint">${esc(t.templateHelp)}</span>
    </div>
    <div class="rename-options">${Object.entries(choices).map(([key, options]) => label(key,
      `<select class="tagin" id="rename-${key}">${options.map(value =>
        `<option value="${value}">${esc(t[value])}</option>`).join('')}</select>`)).join('')}
      <label class="rename-sequence"><input type="checkbox" id="rename-numbering" />${esc(t.numbering)}</label>
      ${label('start', '<input class="tagin" id="rename-start" inputmode="numeric" maxlength="10" />')}
      ${label('width', '<input class="tagin" id="rename-width" inputmode="numeric" maxlength="2" />')}
    </div>
  </fieldset>`
}

export function showRenameDialog(files, previous, onClose, onCommit) {
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="rename-title">
    <div class="modal-card matches-card rename-card">
      <div class="matches-head"><h3 id="rename-title">${T.rename.title}</h3>
        <button class="btn small" id="rename-close">${T.share_close}</button></div>
      ${ruleFields()}
      <div id="rename-record" hidden></div>
      <div id="rename-status" role="status"></div>
      <div id="rename-list" tabindex="0"></div>
      <div class="modal-acts"><button class="btn" id="rename-retry" hidden>${T.retry}</button>
        <button class="btn" id="rename-undo" hidden>${T.rename.undo}</button>
        <button class="btn primary" id="rename-apply" disabled>${T.rename.apply}</button></div>
    </div></div>`)
  document.body.append(modal)
  const el = id => modal.querySelector('#rename-' + id)
  const fields = el('fields'), apply = el('apply'), undo = el('undo'), retry = el('retry')
  const list = el('list'), status = el('status')
  const opened = new Date()
  el('start').value = '1'
  el('width').value = '3'
  let timer, generation = 0, busy = false, current = previous
  const close = () => {
    if (busy) return
    generation++
    clearTimeout(timer)
    release()
    modal.remove()
    onClose()
  }
  const release = trapFocus(modal, close, previous ? '#rename-undo' : '#rename-prefix')
  el('close').onclick = close
  function render() {
    const { items, report, phase } = current
    const preview = phase === 'preview'
    fields.hidden = apply.hidden = !preview
    undo.hidden = !report.undoable
    const record = el('record')
    record.hidden = !current.at
    if (current.at) record.textContent = T.rename.record(new Date(current.at).toLocaleString(LANG))
    const count = code => report.statuses.filter(s => s === code).length
    const ready = count('ready')
    const skipped = items.length - ready - count('same')
    apply.disabled = !ready
    apply.textContent = skipped ? T.rename.skip(ready) : T.rename.apply
    list.innerHTML = items.map(({ path, name, parked }, i) => {
      const code = report.statuses[i]
      const issue = ['invalid', 'conflict', 'missing', 'failed', 'temporary'].includes(code)
      const reason = code === 'invalid' ? items[i].issue || nameIssue(name) : ''
      const label = T.rename[report.reasons?.[i] || code] + (reason ? ' · ' + T.rename[reason] : '')
      const detail = reason === 'characters' ? ' <bdi>' + esc(invalidCharacters(name)) + '</bdi>' : ''
      const destination = parked || name
      return `<div class="rename-row${issue ? ' rename-issue' : ''}"><span><bdi>${esc(path)}</bdi> → <strong><bdi>${esc(destination)}</bdi></strong></span><span>${esc(label)}${detail}</span></div>`
    }).join('')
    status.textContent = (preview ? (ready || skipped ? T.rename.summary(ready, skipped) : T.rename.empty)
      : phase === 'undo' ? T.rename.undone(count('restored'), report.undoable)
        : T.rename.result(count('done'), items.length - count('done')))
      + (report.delayed ? ' ' + T.rename.delayed : '')
      + (report.listsFailed ? ' ' + T.rename.listsFailed : '')
  }
  function update() {
    if (busy || fields.hidden) return
    const seq = ++generation
    clearTimeout(timer)
    current = null
    apply.disabled = true
    retry.hidden = true
    status.textContent = T.rename.check
    list.innerHTML = ''
    const values = Object.fromEntries([...textKeys, ...Object.keys(choices), 'template', 'start', 'width'].map(key => [key, el(key).value]))
    values.numbering = !!el('numbering').checked
    values.regex = !!el('regex').checked
    const { template } = values
    el('numbering').disabled = el('dateMode').disabled = !!template
    el('start').disabled = el('width').disabled = template ? !template.includes('{seq}') : !values.numbering
    el('dateFormat').disabled = template ? !/{(date|modified)}/.test(template) : !values.dateMode || values.dateMode === 'none'
    const error = ruleError(values, files.length)
    if (error) { status.textContent = T.rename[error]; return }
    timer = setTimeout(async () => {
      try {
        const replaced = values.regex
          ? await api.renameRegex(renameStems(files), values.find, values.replacement) : undefined
        if (seq !== generation) return
        const items = renameItems(files, values, opened, replaced)
        const report = await api.previewRename(items)
        if (seq !== generation) return
        current = { items, report, phase: 'preview' }
        render()
      } catch (e) {
        if (seq !== generation) return
        const code = e instanceof Error ? e.message : e
        if (code === 'badRegex' || code === 'badCapture') {
          status.textContent = T.rename[code]
          return
        }
        status.textContent = T.rename.error
        retry.hidden = false
      }
    }, 180)
  }
  async function commit(restoring) {
    if (!current || busy || (restoring ? !current.report.undoable : apply.disabled || fields.hidden)) return
    busy = fields.disabled = apply.disabled = undo.disabled = el('close').disabled = true
    status.textContent = T.quick_batch_busy
    try {
      const report = await api.commitRename(current.report.revision, restoring)
      current = rememberRename(report, current, restoring)
      render()
      onCommit(current, restoring)
    } catch {
      status.textContent = T.rename.error
      retry.hidden = restoring
    } finally {
      busy = fields.disabled = undo.disabled = el('close').disabled = false
      ;(undo.hidden ? el('close') : undo).focus()
    }
  }
  for (const key of tokens) {
    el('insert-' + key).onclick = () => {
      const input = el('template')
      if (busy || fields.hidden) return
      const token = '{' + key + '}'
      if (input.value.length + token.length - (input.selectionEnd - input.selectionStart) > input.maxLength) return
      input.setRangeText(token, input.selectionStart, input.selectionEnd, 'end')
      input.focus()
      update()
    }
  }
  fields.oninput = retry.onclick = update
  // WebViews that only fire change on a select still invalidate the preview.
  fields.onchange = event => { if (event.target.tagName === 'SELECT' || event.target.type === 'checkbox') update() }
  apply.onclick = () => commit(false)
  undo.onclick = () => commit(true)
  if (previous) render()
  else update()
}
