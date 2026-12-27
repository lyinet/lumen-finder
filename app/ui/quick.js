// The quick panel: a Spotlight-style search box the shortcut pops up in the
// middle of the screen. Return opens, ⌘Return reveals, and ⌘O shows every
// result in the main window. Esc (or clicking away) hides it.
import { keywordRequest } from './search.js'
import { deriveEmptyState } from './empty-state.js'
import { api, isApp } from './bridge.js'
import { LANG, T, setLanguage } from './i18n.js'
import { ICON, esc, bytes, ago, highlight, termsForHighlight, kc, applyTheme, cloudPath } from './common.js'
import { keyboardAction, moveSelection } from './keyboard.js'

if (!isApp) document.body.classList.add('browser')
const $ = s => document.querySelector(s)
const q = $('#qq'), list = $('#ql'), foot = $('#qfoot'), qerror = $('#qerror')
const ROWS = 8
let hits = [], total = 0, sel = 0, seq = 0, home = '', timer = 0, snapshot = null, previewError = null
const hidePreviewError = () => { qerror.hidden = true; qerror.innerHTML = '' }
const clearPreviewError = () => { previewError = null; hidePreviewError() }

// Set the default English affordance before native listeners and snapshot
// IPC complete. The localized value is applied again once the snapshot lands.
q.placeholder = T.quick_ph
q.setAttribute('aria-label', T.aria_quick_search)

function mergeTaskSnapshot(tasks) {
  if (!snapshot) return
  snapshot.tasks = tasks
  snapshot.scanning = ['running', 'stopping'].includes(tasks.scan?.status)
  const scanFiles = tasks.scan?.progress?.files_indexed ?? tasks.scan?.report?.files
  if (typeof scanFiles === 'number') snapshot.status.files = Math.max(snapshot.status.files || 0, scanFiles)
  const contentFiles = tasks.content?.progress?.done ?? tasks.content?.report?.with_text
  if (typeof contentFiles === 'number') snapshot.status.content_files = Math.max(snapshot.status.content_files || 0, contentFiles)
  const meaningFiles = tasks.semantic?.progress?.done ?? tasks.semantic?.report?.embedded
  if (typeof meaningFiles === 'number') snapshot.semanticFiles = Math.max(snapshot.semanticFiles || 0, meaningFiles)
  draw()
}

const shortPath = p => !home || !p.startsWith(home) ? p
  : p.slice(home.length).startsWith('/Library/Mobile Documents/com~apple~CloudDocs') ? T.icloud_drive + p.slice(home.length + 45)
  : cloudPath(p.slice(home.length)) ?? '~' + p.slice(home.length)

function row(f, terms, i) {
  const sub = f.snippet
    ? `<span class="qs"><b>${f.kind === 'image' || f.ocr ? T.in_image : T.in_text}</b>${highlight(f.snippet, terms)}</span>`
    : `<span>${esc(shortPath(f.parent))}</span>`
  const offlineLabel = f.offline ? ` · ${T.offline_tip((f.path.match(/^\/Volumes\/([^/]+)/) || [])[1] || f.parent)}` : ''
  return `<div class="qr ${i === sel ? 'on' : ''} ${f.offline ? 'off' : ''}" id="quick-result-${i}" role="option" tabindex="${i === sel ? 0 : -1}" aria-selected="${i === sel}" aria-label="${esc(T.aria_file_result(f.name, shortPath(f.parent)) + offlineLabel)}"${f.offline ? ` title="${esc(offlineLabel.slice(3))}"` : ''} data-i="${i}">
    <div class="tile" style="--c:${kc(f.kind)}">${ICON.k[f.kind] || ICON.k.document}<em>${esc((f.ext || '').slice(0, 4))}</em></div>
    <div class="qt"><div class="qn">${highlight(f.name, terms)}</div><div class="qsub">${sub}</div></div>
    <div class="qm">${f.offline ? ICON.drive : f.cloud ? `${ICON.cloud}${ago(f.mtime)}` : `${bytes(f.size)} · ${ago(f.mtime)}`}</div></div>`
}

function draw() {
  const terms = termsForHighlight(q.value)
  hidePreviewError()
  if (!hits.length) {
    const stateInfo = deriveEmptyState({ snapshot, tasks: snapshot?.tasks, query: q.value })
    if (stateInfo) {
      const copy = {
        'index-empty': ['index_empty_title', 'index_empty_sub'], scanning: ['scanning_empty_title', 'scanning_empty_sub'],
        permission: ['permission_empty_title', 'permission_empty_sub'], scope: ['scope_empty_title', 'scope_empty_sub'],
        'scan-error': ['scan_error_title', 'scan_error_sub'], 'content-pending': ['content_pending_title', 'content_pending_sub'],
        'content-error': ['content_error_title', 'content_error_sub'], 'no-results': ['no_results', 'no_results_sub'],
      }[stateInfo.id] || ['quick_none', 'no_results_sub']
      list.innerHTML = `<div class="qp-empty"><b>${T[copy[0]]}</b><span>${T[copy[1]]}</span><button id="quick-empty-action">${T.quick_open_main}</button></div>`
      $('#quick-empty-action').onclick = () => api.showInMain(q.value.trim()).catch(actionFailed)
    } else list.innerHTML = q.value.trim() ? `<div class="qp-empty"><b>${T.quick_none}</b><span>${T.no_results_sub}</span><button id="quick-empty-action">${T.state_action_clear_search}</button></div>` : ''
    if (!stateInfo && q.value.trim()) $('#quick-empty-action').onclick = () => { q.value = ''; run() }
    q.removeAttribute('aria-activedescendant')
  } else {
    const failed = previewError?.path === hits[sel]?.path
    list.innerHTML = (q.value.trim() ? '' : `<div class="qp-label">${T.quick_recent}</div>`) + hits.map((f, i) => row(f, terms, i)).join('')
    q.setAttribute('aria-activedescendant', `quick-result-${sel}`)
    if (failed) {
      qerror.innerHTML = `<b>${T.preview_error_title}</b><span>${T.preview_error_sub}</span><button id="quick-preview-retry">${T.preview_retry}</button>`
      qerror.hidden = false
      $('#quick-preview-retry').addEventListener('click', () => { previewError = null; openSel(false, true) })
    }
  }
  foot.innerHTML = hits.length
    ? `<span><kbd>↵</kbd>${T.quick_hint_open}</span><span><kbd>⌘↵</kbd>${T.quick_hint_reveal}</span>` +
      (q.value.trim() ? `<button id="qall" aria-label="${esc(T.quick_all(total.toLocaleString(LANG)))}"><kbd>⌘O</kbd>${T.quick_all(total.toLocaleString(LANG))}</button>` : '')
    : ''
  $('#qall')?.addEventListener('click', showAll)
  foot.hidden = !hits.length
  fit()
}

/** Grow or shrink the native window to the content, so the glass never shows empty space. */
function fit() {
  const h = Math.ceil($('#qp').getBoundingClientRect().height)
  api.quickResize(h).catch(() => { $('#qtook').textContent = T.action_error })
}

async function run() {
  const my = ++seq, query = q.value.trim()
  clearPreviewError()
  try {
    if (!query) {
      const r = await api.recent(6)
      if (my !== seq) return
      hits = r; total = r.length; $('#qtook').textContent = ''
    } else {
      const r = await api.search(keywordRequest(query, ROWS))
      if (my !== seq) return
      hits = r.hits; total = r.total; $('#qtook').textContent = `${(r.took_us / 1000).toFixed(1)} ms`
    }
  } catch {
    if (my !== seq) return
    hits = []; total = 0; sel = 0
    hidePreviewError()
    q.removeAttribute('aria-activedescendant')
    list.innerHTML = `<div class="qp-empty" role="alert"><b>${T.search_error_title}</b><span>${T.search_error_sub}</span><button id="quick-retry">${T.retry}</button></div>`
    $('#quick-retry').onclick = run
    foot.hidden = true; $('#qtook').textContent = ''; fit()
    return
  }
  sel = 0; draw()
}

const actionFailed = () => { $('#qtook').textContent = T.action_error }
const hide = () => api.quickHide().catch(actionFailed)
async function openSel(reveal, preview = false) {
  const f = hits[sel]; if (!f) return
  if (f.offline) { $('#qtook').textContent = preview ? T.offline_preview : T.offline_action; return }
  try {
    if (preview) await api.quickLook(f.path)
    else if (reveal) await api.reveal(f.path)
    else await api.open(f.path)
    previewError = null
    if (preview) draw()
    if (!preview) hide()
  } catch (error) {
    const reason = String(error)
    if (reason.includes('offline')) { $('#qtook').textContent = preview ? T.offline_preview : T.offline_action; return }
    if (reason.includes('moved')) { await run(); $('#qtook').textContent = T.moved; return }
    if (preview) { previewError = { path: f.path }; draw(); return }
    await run(); if (f.offline) $('#qtook').textContent = preview ? T.offline_preview : T.offline_action; else actionFailed()
  }
}
function showAll() { api.showInMain(q.value.trim()).catch(actionFailed) }

function setSelection(next) {
  const keepFocus = document.activeElement?.closest?.('.qr')
  const previous = sel
  sel = moveSelection(sel, hits.length, next - sel)
  if (sel !== previous) clearPreviewError()
  draw()
  if (keepFocus) $('#quick-result-' + sel)?.focus({ preventScroll: true })
}

q.addEventListener('input', () => { seq++; clearPreviewError(); clearTimeout(timer); timer = setTimeout(run, 40) })
addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing) return
  const action = keyboardAction(e, { hasSelection: !!hits[sel], hasQuery: !!q.value.trim(), targetIsSearch: document.activeElement === q, targetIsControl: !!e.target?.closest?.('button, a, select, textarea, [contenteditable="true"]'), cursorAtStart: q.selectionStart === 0, quick: true })
  if (action === 'close') { e.preventDefault(); hide() }
  else if (action === 'clear-query') { e.preventDefault(); q.value = ''; run() }
  else if (action === 'next') { e.preventDefault(); setSelection(sel + 1) }
  else if (action === 'previous') { e.preventDefault(); setSelection(sel - 1) }
  else if (action === 'first') { e.preventDefault(); setSelection(0) }
  else if (action === 'last') { e.preventDefault(); setSelection(hits.length - 1) }
  else if (action === 'preview') { e.preventDefault(); openSel(false, true) }
  else if (action === 'open' || action === 'reveal') { e.preventDefault(); openSel(action === 'reveal') }
  else if (action === 'show-all') { e.preventDefault(); showAll() }
  else if (action === 'copy' && !getSelection().toString() && q.selectionStart === q.selectionEnd) { e.preventDefault(); navigator.clipboard.writeText(hits[sel].path).catch(actionFailed) }
})
list.setAttribute('role', 'listbox')
list.setAttribute('aria-label', T.aria_quick_results)
list.addEventListener('mousemove', e => { const r = e.target.closest('.qr'); if (r && Number(r.dataset.i) !== sel) { sel = Number(r.dataset.i); clearPreviewError(); q.setAttribute('aria-activedescendant', `quick-result-${sel}`); list.querySelectorAll('.qr').forEach(x => { const on = Number(x.dataset.i) === sel; x.classList.toggle('on', on); x.tabIndex = on ? 0 : -1; x.setAttribute('aria-selected', on) }) } })
list.addEventListener('click', e => { if (e.target.closest('.qr')) openSel(e.metaKey) })

function summon() {
  document.body.classList.remove('qp-in'); void document.body.offsetWidth; document.body.classList.add('qp-in')
  q.focus(); q.select(); run()
}

;(async () => {
  // Subscribe first so a change during startup wins over an older snapshot.
  let snap, preference, theme
  function localize() {
    setLanguage(preference ?? snap.config.language, snap.systemLanguage)
    q.placeholder = T.quick_ph
    q.setAttribute('aria-label', T.aria_quick_search)
    list.setAttribute('aria-label', T.aria_quick_results)
  }
  await api.on('app://language', value => {
    preference = value
    if (snap) { localize(); draw() }
  })
  // Invalidate in-flight results too. This webview stays alive while hidden.
  await api.on('app://content-search', enabled => {
    hits = []; total = 0; sel = 0; if (snapshot) snapshot.config.content_search = enabled; draw(); run()
  })
  await api.on('tasks://changed', tasks => mergeTaskSnapshot(tasks))
  await api.on('index://changed', async () => {
    try { snapshot = await api.snapshot(); run() } catch { draw() }
  })
  await api.on('app://theme', value => {
    theme = value
    if (snap) applyTheme(theme)
  })
  snap = await api.snapshot(); snapshot = snap
  home = snap.home; applyTheme(theme ?? snap.config.theme); localize()
  await api.on('quick://show', summon)
  // lumen://quick?q=…
  await api.on('app://query', v => { q.value = v; run() })
  const hash = decodeURIComponent(location.hash.slice(1))
  if (hash.startsWith('q=')) q.value = hash.slice(2)
  summon()
})().catch(() => {
  list.innerHTML = `<div class="qp-empty" role="alert">${esc(T.status_error)} <button id="quick-retry">${T.retry}</button></div>`
  $('#quick-retry').onclick = () => location.reload()
  fit()
})
