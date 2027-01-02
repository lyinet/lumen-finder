import { esc } from './common.js'
import { h } from './dialog.js'
import { T, LANG } from './i18n.js'
import { prepareExclusions } from './index-exclusions.js'

export function exclusionField(api, initial, saved, reload) {
  const t = T.exclusions
  const kinds = ['path', 'folder', 'extension']
  const root = h(`<section class="field exclusion-editor" aria-labelledby="ex-title">
    <h3 id="ex-title">${t.title}</h3><p>${t.help}</p>
    <div id="ex-list"></div>
    <div class="ex-controls">
      <select id="ex-kind" aria-label="${esc(t.type)}">${kinds.map(k => `<option value="${k}">${t[k]}</option>`).join('')}</select>
      <input id="ex-input" class="tagin" spellcheck="false" aria-describedby="ex-status" />
      <button class="btn small" id="ex-browse">${t.browse}</button>
      <button class="btn small" id="ex-add"></button>
      <button class="btn small" id="ex-cancel" hidden>${t.cancel}</button>
    </div>
    <div class="ex-controls">
      <button class="btn" id="ex-preview">${t.preview}</button>
      <button class="btn" id="ex-reset">${t.reset}</button>
      <button class="btn" id="ex-reload" hidden>${t.reload}</button>
    </div>
    <div id="ex-status" role="status" aria-live="polite"></div>
    <button class="btn primary" id="ex-apply" hidden>${t.apply}</button>
  </section>`)
  const el = name => root.querySelector('#ex-' + name)
  const kind = el('kind'), input = el('input'), list = el('list'), status = el('status')
  let baseline = structuredClone(initial ?? []), rows = baseline, editing = -1, review = null, busy = false
  root.hasDraft = () => editing >= 0 || !!input.value || JSON.stringify(rows) !== JSON.stringify(baseline)
  const invalidate = (message = '') => {
    review = null
    el('apply').hidden = el('reload').hidden = true
    status.textContent = message
  }
  const describe = () => {
    input.placeholder = t.hints[kind.value]
    input.setAttribute('aria-label', t[kind.value])
    el('browse').hidden = kind.value !== 'path'
    el('add').textContent = editing < 0 ? t.add : t.update
    el('cancel').hidden = editing < 0
  }
  function draw(message) {
    invalidate(message)
    editing = -1
    input.value = ''
    describe()
    el('reset').disabled = rows === baseline
    list.innerHTML = rows.length ? rows.map(({ kind, value }, i) =>
      `<div class="ex-rule"><span>${t[kind]}</span><bdi>${esc(value)}</bdi>
        <button class="btn small" data-edit="${i}" aria-label="${esc(t.edit + ' ' + value)}">${t.edit}</button>
        <button class="btn small danger" data-remove="${i}" aria-label="${esc(t.remove + ' ' + value)}">${t.remove}</button></div>`
    ).join('') : `<p>${t.empty}</p>`
  }
  function error(reason) {
    const code = reason?.message ?? reason
    if (code === 'exclusions_changed') {
      invalidate(t.conflict)
      el('reload').hidden = false
    } else if (code === 'exclusion_preview_changed') invalidate(t.stale)
    else if (code === 'duplicate_exclusion') invalidate(t.duplicate)
    else if (code === 'invalid_exclusion') invalidate(t.invalid)
    else invalidate(t.failed)
  }
  async function run(action) {
    if (busy) return
    const origin = document.activeElement
    busy = root.inert = true
    try { await action() }
    catch (reason) { error(reason) }
    finally {
      busy = root.inert = false
      // Restore the trigger after the inert period without stealing focus
      // if the user has already moved to a different settings field.
      if (document.activeElement === document.body || document.activeElement === origin) {
        if (origin === el('browse')) input.focus()
        else if (origin === el('preview') || origin === el('apply')) {
          // A held Enter on Preview must never confirm the next action.
          el(el('reload').hidden ? 'preview' : 'reload').focus()
        }
      }
    }
  }
  list.onclick = event => {
    const button = event.target.closest('button')
    if (busy || !button || !list.contains(button)) return
    const i = Number(button.dataset.edit ?? button.dataset.remove)
    if (!rows[i]) return
    if (button.dataset.remove != null) {
      rows = rows.toSpliced(i, 1)
      draw(t.pending)
      el('preview').focus()
    } else {
      invalidate()
      editing = i
      kind.value = rows[i].kind
      input.value = rows[i].value
      describe()
      input.focus()
    }
  }
  kind.onchange = () => { invalidate(); describe() }
  input.oninput = () => invalidate()
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); el('add').onclick() }
  }
  el('browse').onclick = () => run(async () => {
    const path = await api.pickFolder()
    if (path) { input.value = path; invalidate() }
  })
  el('add').onclick = () => {
    if (busy) return
    const rule = { kind: kind.value, value: input.value }
    try {
      rows = prepareExclusions(editing < 0 ? [...rows, rule] : rows.with(editing, rule))
      draw(t.pending)
    } catch (reason) { error(reason) }
    input.focus()
  }
  el('cancel').onclick = () => draw()
  el('reset').onclick = () => { rows = baseline; draw() }
  el('reload').onclick = reload
  el('preview').onclick = () => run(async () => {
    if (editing >= 0 || input.value) { invalidate(t.unfinished); return }
    invalidate(t.checking)
    review = await api.previewExclusions(baseline, rows)
    status.textContent = t.impact(review.count.toLocaleString(LANG))
    el('apply').hidden = JSON.stringify(rows) === JSON.stringify(baseline)
  })
  el('apply').onclick = () => run(async () => {
    if (!review || el('apply').hidden) return
    const patch = await api.applyExclusions(review.ticket)
    baseline = rows = structuredClone(patch.index_exclusions)
    draw(t.applied)
    saved(patch)
  })
  kind.value = 'path'
  draw()
  return root
}
