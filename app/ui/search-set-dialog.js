import { setModes } from './collection-conditions.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'
import { presetRequest } from './presets.js'
import { currentSources, setCollection, setRule, setSources } from './search-sets.js'

export function openSearchSets({ state, api, save, saved, refresh, collectionError, opener, onClose }) {
  const t = T.search_sets
  const sources = setSources(state)
  const named = sources.filter(s => s.row).length
  const skipped = named < state.savedSearches.length + state.userCollections.length
  const options = [['saved', T.saved_searches_title], ['custom', T.collection_custom], ['builtin', t.builtin]]
    .map(([type, title]) => {
      const rows = sources.map((s, i) => s.type === type
        ? `<option value="${i}">${esc(s.row?.name ?? T.col[s.operand.id][0])}</option>` : '').join('')
      return rows && `<optgroup label="${esc(title)}">${rows}</optgroup>`
    }).join('')
  const select = id => `<label class="field"><span>${t[id]}</span><select class="tagin" id="set-${id}">
    <option value="">${t.pick}</option>${options}</select></label>`
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="set-title">
    <form class="modal-card preset-dialog set-dialog" novalidate>
      <h3 id="set-title">${t.title}</h3>
      <p class="set-help">${t.help}${named ? '' : ' ' + t.empty}${skipped ? ' ' + t.skipped : ''}</p>
      <div class="set-pair">${select('left')}<button class="btn small" type="button" id="set-swap" aria-label="${t.swap}" title="${t.swap}">⇄</button>${select('right')}</div>
      <label class="field"><span>${t.operation}</span><select class="tagin" id="set-mode">
        ${setModes.map(mode => `<option value="${mode}">${t[mode]}</option>`).join('')}</select></label>
      <section class="collection-preview" aria-labelledby="set-preview-title">
        <strong id="set-preview-title">${T.collection_preview_title}</strong>
        <span class="preview-status" role="status" aria-live="polite" aria-atomic="true"></span>
        <ol class="preview-samples"></ol><button class="btn small" type="button" id="set-retry" hidden>${T.retry}</button>
      </section>
      <label class="field"><span>${T.collection_name}</span><input class="tagin" id="set-name" required maxlength="120" placeholder="${esc(T.collection_name_ph)}"></label>
      <div class="preset-error" role="alert"></div>
      <div class="modal-acts"><button type="button" class="btn" id="set-cancel">${T.cancel}</button><span class="grow"></span>
        <button class="btn primary" id="set-save" type="submit" disabled>${t.save}</button></div>
    </form></div>`)
  document.body.append(modal)
  const get = key => modal.querySelector(key)
  const left = get('#set-left'), right = get('#set-right'), mode = get('#set-mode'), name = get('#set-name')
  const swap = get('#set-swap'), cancel = get('#set-cancel'), submit = get('#set-save'), retry = get('#set-retry')
  const status = get('.preview-status'), samples = get('.preview-samples'), error = get('.preset-error')
  left.value = named ? '0' : ''
  right.value = named > 1 ? '1' : ''
  mode.value = 'intersection'
  let revision = 0, ready, writing = false, closed = false
  function close() {
    if (writing || closed) return
    closed = true
    revision++
    release()
    modal.remove()
    onClose()
    if (opener?.isConnected) opener.focus()
    else (document.querySelector('#combine-collections') || document.querySelector('#rename-collection'))?.focus()
  }
  const release = trapFocus(modal, close, '#set-left')
  cancel.onclick = close
  const pair = () => [sources[left.value], sources[right.value]]
  function clear(message) {
    revision++
    ready = null
    submit.disabled = true
    error.textContent = samples.innerHTML = ''
    retry.hidden = true
    status.textContent = message
  }
  async function preview() {
    if (writing || closed) return
    const choices = pair()
    if (!choices.every(Boolean)) return clear(t.pick)
    if (choices[0] === choices[1]) return clear(t.same)
    if (!currentSources(choices, state)) return clear(t.changed)
    clear(T.collection_preview_loading)
    const rev = revision
    try {
      const rule = setRule(mode.value, ...choices)
      const { total, hits } = await api.search(presetRequest(rule, 3))
      if (revision !== rev) return
      if (!currentSources(choices, state)) return clear(t.changed)
      if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(hits) ||
          hits.length !== Math.min(total, 3) || hits.some(hit => !hit?.path || !hit.name)) throw new Error('incomplete')
      samples.innerHTML = hits.map(hit => `<li><bdi>${esc(hit.name)}</bdi><code dir="auto">${esc(hit.path)}</code></li>`).join('')
      status.textContent = total ? T.collection_preview_count(total.toLocaleString(LANG)) : T.collection_preview_zero
      ready = { rule, choices }
      submit.disabled = false
    } catch {
      if (revision !== rev) return
      clear(t.failed)
      retry.hidden = false
    }
  }
  left.onchange = right.onchange = mode.onchange = retry.onclick = preview
  swap.onclick = () => {
    const old = left.value
    left.value = right.value
    right.value = old
    return preview()
  }
  name.oninput = () => { error.textContent = '' }
  get('form').onsubmit = async event => {
    event.preventDefault()
    if (writing || closed || !ready) return
    const { rule, choices } = ready
    if (mode.value !== rule.group.mode || pair().some((choice, i) => choice !== choices[i])) return preview()
    if (!name.value.trim()) { error.textContent = T.preset_name_required; return name.focus() }
    const expected = state.userCollections
    let next
    try { next = setCollection(expected, name.value, rule) }
    catch (reason) { error.textContent = await collectionError(reason); return name.focus() }
    const busy = value => {
      writing = value
      for (const field of [left, right, mode, name, swap, submit, cancel]) field.disabled = value
      submit.disabled = value || !ready
    }
    busy(true)
    error.textContent = ''
    try {
      if (!currentSources(choices, state)) return clear(t.changed)
      await save(next, expected, choices.filter(c => c.type === 'saved').map(c => c.row))
    } catch (reason) {
      if ((reason?.message ?? reason) === 'set_sources_changed') {
        clear(t.changed)
        try { await refresh() } catch { error.textContent = T.action_error }
        return
      }
      error.textContent = await collectionError(reason)
      if (!currentSources(choices, state)) clear(t.changed)
      return
    } finally { busy(false) }
    close()
    saved()
  }
  preview()
  return {
    checkSources() {
      if (writing || closed) return
      const selected = pair().filter(Boolean)
      if (!currentSources(selected, state)) clear(t.changed)
    },
  }
}
