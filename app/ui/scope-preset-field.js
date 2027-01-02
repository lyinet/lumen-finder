import { esc } from './common.js'
import { h } from './dialog.js'
import { LANG, T } from './i18n.js'
import { activeScope, checkedPreset, indexScope, scopeChanges, scopeName } from './scope-presets.js'

export function scopePresetField(api, { config, pending, switching, applied, reload }) {
  const t = T.scope_presets
  const root = h(`<section class="field scope-presets" aria-labelledby="scope-title">
    <h3 id="scope-title">${t.title}</h3><p>${t.help}</p>
    <div class="scope-current"><span>${t.current}</span> <bdi id="scope-current"></bdi></div>
    <div class="scope-controls">
      <input id="scope-name" class="tagin" maxlength="80" placeholder="${esc(t.name)}" aria-label="${esc(t.name)}">
      <button class="btn small" type="button" id="scope-save">${t.save}</button>
    </div>
    <div class="scope-controls">
      <select class="tagin" id="scope-select" aria-label="${esc(t.choose)}" aria-describedby="scope-status"></select>
      <button type="button" class="btn small danger" id="scope-remove"></button>
    </div>
    <div id="scope-diff"></div>
    <div id="scope-status" role="status" aria-live="polite"></div>
    <div id="scope-error" role="alert"></div>
    <div class="scope-controls">
      <button type="button" class="btn primary" id="scope-apply" disabled>${t.apply}</button>
      <button type="button" class="btn" id="scope-retry" hidden>${T.retry}</button>
      <button type="button" class="btn" id="scope-reload" hidden>${t.reload}</button>
    </div>
  </section>`)
  const get = id => root.querySelector('#scope-' + id)
  const name = get('name'), select = get('select'), status = get('status'), error = get('error')
  const diff = get('diff'), remove = get('remove'), retry = get('retry'), refresh = get('reload')
  const save = get('save'), apply = get('apply')
  const labels = { roots: T.set_roots, excluded_paths: T.set_excl, excluded_names: T.set_skip, index_exclusions: T.exclusions.title }
  let rows = [], loaded = false, busy = false, armed = false, revision = 0, review, baseline
  const selected = () => rows[select.value]
  const current = () => {
    try { return indexScope(config()) } catch { return null }
  }
  function controls() {
    name.disabled = save.disabled = busy || !loaded || !baseline
    select.disabled = busy || !loaded || !rows.length
    remove.disabled = busy || !selected()
    remove.textContent = armed ? t.confirm : t.remove
    apply.disabled = busy || !review || armed
    retry.disabled = refresh.disabled = busy
  }
  function clear(message = '') {
    revision++
    armed = false
    review = null
    error.textContent = diff.innerHTML = ''
    retry.hidden = refresh.hidden = true
    status.textContent = message
    controls()
  }
  function draw(pick = '') {
    baseline = current()
    const active = baseline && activeScope(rows, baseline)
    get('current').textContent = baseline && loaded ? active?.name ?? t.custom : '—'
    select.innerHTML = `<option value="">${t.choose}</option>` + rows.map((row, i) =>
      `<option value="${i}">${esc(row.name)}</option>`).join('')
    const index = rows.findIndex(p => p.name === pick)
    select.value = index < 0 ? '' : String(index)
    clear(!baseline ? T.scope_warning : !rows.length ? t.empty : selected() === active && active ? t.already : t.choose)
  }
  function failed(reason) {
    const code = reason?.message ?? reason
    const conflict = code === 'scope_preset_changed'
    error.textContent = conflict ? t.changed : code === 'duplicate_scope_name' ? t.duplicateName
      : code === 'duplicate_scope' ? t.duplicate : code === 'invalid_scope_name' ? t.invalid : t.failed
    if (conflict) {
      review = null
      refresh.hidden = false
      retry.hidden = true
      diff.innerHTML = status.textContent = ''
    }
    controls()
  }
  async function load() {
    clear(T.summary_loading)
    const rev = revision
    try {
      const list = await api.scopePresets()
      if (rev !== revision) return
      rows = list.map(checkedPreset)
      loaded = true
      draw()
    } catch {
      if (rev !== revision) return
      status.textContent = ''
      error.textContent = t.failed
      retry.hidden = false
    }
  }
  function changesHTML(changes) {
    const format = row => typeof row === 'string' ? row : T.exclusions[row.kind] + ' · ' + row.value
    const list = (items, label) => items.map(item =>
      `<li><span>${label}</span> <bdi>${esc(format(item))}</bdi></li>`).join('')
    return changes.map(({ key, added, removed }) => `<strong>${labels[key]}</strong><ul>
      ${list(added, t.add)}${list(removed, t.drop)}</ul>`).join('')
  }
  async function preview() {
    if (busy) return
    const row = selected()
    clear()
    if (!baseline) { status.textContent = T.scope_warning; return }
    if (!row) { status.textContent = t.choose; return }
    const changes = scopeChanges(baseline, row.scope)
    if (!changes.length) { status.textContent = t.already; return }
    diff.innerHTML = changesHTML(changes)
    status.textContent = t.checking
    const rev = revision
    try {
      const result = await api.previewScopePreset(baseline, row)
      if (revision !== rev) return
      const { ticket, total, outside, unavailable } = result
      if (![ticket, total, outside].every(n => Number.isSafeInteger(n) && n >= 0) ||
          !ticket || outside > total || !Array.isArray(unavailable)) throw new Error('invalid_preview')
      if (unavailable.length) diff.innerHTML += `<strong>${t.unavailable}</strong><ul>${unavailable.map(path =>
        `<li><bdi>${esc(path)}</bdi></li>`).join('')}</ul>`
      status.textContent = t.impact(total.toLocaleString(LANG), outside.toLocaleString(LANG))
      review = { ticket, row }
      controls()
    } catch (reason) {
      if (revision !== rev) return
      status.textContent = ''
      retry.hidden = false
      failed(reason)
    }
  }
  async function edit(deleting) {
    if (busy || !loaded) return
    if (deleting && !selected()) return
    if (!deleting && pending()) { error.textContent = t.draft; return }
    if (deleting && !armed) { armed = true; controls(); return }
    const row = selected()
    let preset
    try { preset = deleting ? row : { name: scopeName(name.value), scope: baseline } }
    catch (reason) { failed(reason); name.focus(); return }
    busy = true
    clear()
    try {
      rows = (await api.editScopePreset(preset, deleting)).map(checkedPreset)
      if (!deleting) name.value = ''
      draw(deleting ? '' : preset.name)
      status.textContent = deleting ? (rows.length ? t.removed : t.empty) : t.saved
    } catch (reason) { failed(reason) }
    finally { busy = false; controls() }
  }
  select.onchange = preview
  retry.onclick = () => loaded ? preview() : load()
  refresh.onclick = () => {
    if (pending()) { error.textContent = t.draft; return }
    return reload()
  }
  name.oninput = () => { armed = false; error.textContent = ''; controls() }
  name.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (!e.repeat) edit(false) }
  }
  save.onclick = () => edit(false)
  remove.onclick = () => edit(true)
  apply.onclick = async () => {
    if (busy || !review || armed || selected() !== review.row) return
    if (pending()) { error.textContent = t.draft; return }
    busy = true
    controls()
    error.textContent = ''
    switching(true)
    let patch
    try { patch = await api.applyScopePreset(review.ticket) }
    catch (reason) { failed(reason); return }
    finally { switching(false); busy = false; controls() }
    clear(t.applied)
    await applied(patch)
    draw()
    status.textContent = t.applied
  }
  load()
  return { root, sync() { if (loaded) draw() } }
}
