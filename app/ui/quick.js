// The quick panel: a Spotlight-style search box the shortcut pops up in the
// middle of the screen. ⌘K lists the actions for the current result.
import { clearSavedHealth, localizeSavedHealth, showSavedHealth } from './saved-health-view.js'
import { fileType } from './file-types.js'
import { showQueryWarning } from './query-warning.js'
import { keywordRequest } from './search.js'
import { hasPresetConditions, orderedSavedSearches, presetFields, presetRequest, sameSearchRule, savedSearchShortcuts } from './presets.js'
import { resultHistory } from './activity.js'
import { orderedRecentPins, recentFileHeadings, reindexRecentPins } from './recent-files.js'
import { deriveEmptyState } from './empty-state.js'
import { api, isApp, quickBatch } from './bridge.js'
import { LANG, T, setLanguage } from './i18n.js'
import { ICON, esc, bytes, ageFormatter, initOptionSelection, optionAt, selectOption, highlighterForQuery, kc, applyTheme, cloudPath, presetSummary, savedSearchKeycap } from './common.js'
import { keyboardAction, moveSelection, quickSelectionAction, searchKeyAction, shortcutNumber } from './keyboard.js'
import { addRangeByIndex, selectedHits, togglePath } from './result-selection.js'
import { showRenameDialog } from './rename-dialog.js'

if (!isApp) document.body.classList.add('browser')
const $ = s => document.querySelector(s)
const q = $('#qq'), list = $('#ql'), foot = $('#qfoot'), qerror = $('#qerror')
const historyResults = resultHistory(api, () => { status.textContent = T.activity_error })
const menu = $('#qactions'), status = $('#qstatus')
const typeBar = $('#qtypes')
const back = $('#quick-back')
const resultTypes = ['all', 'folder', 'document', 'image', 'media', 'code', 'other']
const ROWS = 8
let activeType = 'all', byType = groupResults([]), searchFailed = false
let hits = [], total = 0, sel = 0, seq = 0, home = '', timer = 0, snapshot = null, previewError = null
let selection = null, menuOrigin = null, pending = false, actionId = 0, panelCommandId = 0
// null keeps the original single-result commands. An empty set is still
// selection mode, so unchecking the last file cannot arm a stray Enter.
let checked = null, range = null, batch = null
let recentRows = null, recentWrite = null, recentChange = null, recentRead = null, midnightTimer, dayHeadings
// An active rule can have filters but no text. Only the landing page has
// shortcuts, which are selectable options but never files or type counts.
let shortcuts = null, activePreset = null, savedWrite = null
let menuActivationKey = null
let recentActions = [], shownActions = [], actionWrite = Promise.resolve()
let renaming = false

// Serialize completions and clears. A menu keeps the order it opened with
// until it closes, even if an earlier command finishes while navigating.
function saveAction(action, expected = null) {
  actionWrite = actionWrite.then(async () => {
    try {
      recentActions = await api.quickActions(action, expected)
      return true
    } catch { return false }
  })
  return actionWrite
}
function clearPreviewError(resize = false) {
  previewError = null
  if (qerror.hidden) return
  if (qerror.contains(document.activeElement)) q.focus()
  qerror.hidden = true; qerror.innerHTML = ''
  if (resize) fit()
}
function showPreviewError() {
  const refocus = qerror.contains(document.activeElement)
  qerror.innerHTML = `<b>${T.preview_error_title}</b><span>${T.preview_error_sub}</span><button id="quick-preview-retry">${T.preview_retry}</button>`
  qerror.hidden = false
  const retry = $('#quick-preview-retry')
  retry.addEventListener('click', () => act('preview'))
  if (refocus) retry.focus({ preventScroll: true })
}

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
  // Only empty-state copy depends on task progress. Keep focused rows and
  // preview controls mounted until a search or language change redraws them.
  if (!byType.all.length && !searchFailed) {
    // An empty recent list can still have a saved-search menu in use.
    if (menuOrigin) draw({ keepMenu: true })
    else drawRecentPanel(document.activeElement)
  }
}

const shortPath = p => !home || !p.startsWith(home) ? p
  : p.slice(home.length).startsWith('/Library/Mobile Documents/com~apple~CloudDocs') ? T.icloud_drive + p.slice(home.length + 45)
  : cloudPath(p.slice(home.length)) ?? '~' + p.slice(home.length)

function row(f, mark, i, age) {
  const parent = shortPath(f.parent)
  const sub = f.snippet
    ? `<span class="qs"><b>${f.kind === 'image' || f.ocr ? T.in_image : T.in_text}</b>${mark(f.snippet)}</span>`
    : `<span>${esc(parent)}</span>`
  const offlineLabel = f.offline ? ` · ${T.offline_tip((f.path.match(/^\/Volumes\/([^/]+)/) || [])[1] || f.parent)}` : ''
  const details = f.offline ? ICON.drive : f.cloud ? ICON.cloud + age(f.mtime)
    : f.size == null ? '' : `${bytes(f.size)} · ${age(f.mtime)}`
  return `<div class="qr${f.offline ? ' off' : ''}" id="quick-result-${i}" role="option" tabindex="${i === sel ? 0 : -1}" aria-selected="${checked ? checked.has(f.path) : i === sel}" aria-label="${esc(T.aria_file_result(f.name, parent) + offlineLabel)}"${f.offline ? ` title="${esc(offlineLabel.slice(3))}"` : ''} data-i="${i}">
    <div class="tile" style="--c:${kc(f.kind)}">${ICON.k[f.kind] || ICON.k.document}<em>${esc((f.ext || '').slice(0, 4))}</em></div>
    <div class="qt"><div class="qn">${mark(f.name)}</div><div class="qsub">${sub}</div></div>
    <div class="qm">${details}</div></div>`
}

// Keep the backend order and the original records. Counts describe only
// the loaded batch, while Show All still uses the full query and total.
function groupResults(rows) {
  const groups = Object.fromEntries(resultTypes.map(type => [type, []]))
  groups.all = rows
  for (const file of rows) {
    const folder = file.is_dir || file.isDir || file.kind === 'folder' || file.kind === 'directory'
    let type = folder ? 'folder' : fileType(file.name || file.path, file.ext)
    if (type === 'audio' || type === 'video') type = 'media'
    if (!groups[type]) type = 'other'
    groups[type].push(file)
  }
  return groups
}

async function readShortcuts() {
  try {
    const saved = await api.savedSearches()
    const valid = saved.filter(s => s && typeof s.id === 'string' && typeof s.name === 'string')
    // Execution normalizes legacy filters. The pin check needs the original row.
    const ordered = orderedSavedSearches(valid)
    const rows = ordered.map(source => ({
      source, preset: { id: source.id, name: source.name, ...presetFields(source) },
    }))
    return { rows, shortcutCount: savedSearchShortcuts(ordered).length }
  } catch {
    return { rows: [], shortcutCount: 0, failed: true }
  }
}

function visibleRows() {
  const files = byType[activeType]
  return shortcuts?.rows.length ? shortcuts.rows.concat(files) : files
}

function setQuickResults(rows, count = rows.length, failed = false, saved = null) {
  checked = range = null
  recentRows = null
  shortcuts = saved
  byType = groupResults(rows)
  hits = visibleRows()
  total = count
  sel = 0
  searchFailed = failed
}

// Recent & Frequent owns membership and order. The index also counts
// Reveal actions and retains removed paths, so use it only for metadata.
function setRecentRows(rows, index, selected, saved) {
  // Keep the full history in its original order for unpin and backfill.
  // Both sections share ROWS, including pins older than the first page.
  const files = rows ?? []
  const pinned = orderedRecentPins(files)
  const ordered = pinned.length ? pinned.concat(files.filter(file => !file.pinned)) : files
  const batch = ordered.slice(0, ROWS)
  // Keep a fallback position relative to the selected group. Removing a
  // shortcut must not move Return onto a file while another shortcut remains.
  if (selected?.path) index += saved.rows.length - shortcuts.rows.length
  setQuickResults(batch, batch.length, rows === null, saved)
  recentRows = rows
  const group = selected?.preset ? saved.rows : hits
  const restored = selected?.preset ? group.findIndex(item => item.preset.id === selected.preset.id)
    : selected?.path ? hits.findIndex(file => file.path === selected.path) : -1
  sel = restored >= 0 ? restored : Math.max(0, Math.min(index, group.length - 1))
}

function withRecentMetadata(saved, metadata) {
  const indexed = new Map(metadata.map(file => [file.path, file]))
  return saved.map(({ path, lastOpened, pinned, pinOrder }) =>
    ({ ...recentRow(path, indexed), lastOpened, pinned: pinned === true, pinOrder }))
}

function recentRow(path, indexed) {
  if (indexed.has(path)) return indexed.get(path)
  // An unindexed or disconnected file can still be removed by exact path.
  const slash = path.lastIndexOf('/'), name = path.slice(slash + 1)
  const dot = name.lastIndexOf('.'), kind = fileType(name)
  return { path, name, parent: path.slice(0, slash) || '/', ext: dot > 0 ? name.slice(dot + 1) : '',
    kind: ICON.k[kind] ? kind : 'document' }
}

// During debounce the previous rows can still be visible. A typed query
// or an active preset already owns the type shortcuts, even before redraw.
function reservedSearchKeys() {
  return shortcuts && !activePreset && !q.value.trim() ? shortcuts.shortcutCount : 0
}

function drawTypes() {
  const refocus = typeBar.contains(document.activeElement)
  const reserved = reservedSearchKeys()
  typeBar.setAttribute('aria-label', T.quick_type_filter)
  typeBar.innerHTML = resultTypes.map((type, i) => {
    const selected = type === activeType, label = esc(T.quick_types[type])
    const key = i < reserved ? '' : ` aria-keyshortcuts="Meta+${i + 1}" title="${label} · ⌘${i + 1}"`
    return `<button type="button" data-type="${type}" aria-pressed="${selected}" tabindex="${selected ? 0 : -1}"
      aria-controls="ql"${key}>${label} <small>${byType[type].length}</small></button>`
  }).join('')
  typeBar.hidden = false
  if (refocus) typeBar.children[resultTypes.indexOf(activeType)].focus()
}

// Keep both views of the current batch consistent even if language or task
// notifications redraw the panel before the next search finishes.
function setActiveType(type) {
  checked = range = null
  activeType = type
  hits = visibleRows()
  sel = byType[type].length && shortcuts ? shortcuts.rows.length : 0
}

function selectType(type, keepFocus = false) {
  if (!keepFocus) q.focus()
  if (type === activeType) return
  setActiveType(type)
  actionId++
  status.textContent = ''
  clearPreviewError()
  // During debounce or IPC, only the next response may arm history.
  if (!pending) historyResults.select(q.value, hits[0])
  draw()
}

typeBar.addEventListener('click', e => {
  const button = e.target.closest('[data-type]')
  if (button) selectType(button.dataset.type)
})
typeBar.addEventListener('keydown', e => {
  if (e.isComposing || e.defaultPrevented || e.ctrlKey || e.altKey || e.shiftKey) return
  // The shared result shortcuts leave focused buttons to their own handlers.
  if (e.metaKey) {
    if (e.key.toLowerCase() === 'o' && q.value.trim() && !activePreset) {
      e.preventDefault()
      if (!e.repeat) showAll()
    }
    return
  }
  const i = resultTypes.indexOf(activeType), n = resultTypes.length
  let next
  switch (e.key) {
    case 'ArrowLeft': next = (i + n - 1) % n; break
    case 'ArrowRight': next = (i + 1) % n; break
    case 'Home': next = 0; break
    case 'End': next = n - 1; break
    default: return
  }
  e.preventDefault()
  selectType(resultTypes[next], true)
})

// A command can restore focus to a row or the Actions button just before
// a refresh replaces it. Keep keyboard focus in the panel in either case.
function prepareResultsRedraw() {
  const active = document.activeElement
  if (menuOrigin || list.contains(active) || foot.contains(active)) {
    closeActions(false, false)
    q.focus()
  }
}

// Only the filtered, capped batch gets headings. IDs and actions index hits.
function currentDayHeadings() {
  clearTimeout(midnightTimer)
  if (!recentRows || !byType[activeType].length || q.value.trim()) return null
  const now = new Date()
  const headings = recentFileHeadings(byType[activeType], now, { includeWeek: false, pinnedFirst: true })
  // Pinned and Earlier do not change at midnight.
  if ([...headings.values()].some(({ period }) => period === 'today' || period === 'yesterday')) {
    const nextMidnight = new Date(now).setHours(24, 0, 0, 0)
    midnightTimer = setTimeout(refreshRecentDays, nextMidnight - now)
  }
  return headings
}

function shortcutMarkup() {
  if (!shortcuts) return ''
  const title = esc(T.saved_searches_title)
  if (!shortcuts.rows.length) {
    const message = shortcuts.failed ? T.quick_saved_error : T.quick_saved_empty
    return `<div class="qp-saved-empty" role="${shortcuts.failed ? 'alert' : 'status'}"><b>${title}</b> ${esc(message)}</div>`
  }
  const reserved = reservedSearchKeys()
  const items = shortcuts.rows.map(({ preset, source }, i) => {
    const { attrs, hint } = savedSearchKeycap(i < reserved ? i + 1 : 0)
    const name = (source.pinned === true ? esc(T.quick_pinned) + ' · ' : '') + esc(preset.name)
    const summary = esc(presetSummary(preset))
    return `<div class="qr qp-shortcut" id="quick-result-${i}" role="option" tabindex="${i === sel ? 0 : -1}" aria-selected="${i === sel}" aria-label="${esc(T.saved_search_run)} · ${name} · ${summary}" data-i="${i}"${attrs}>
      <div class="tile" aria-hidden="true">${ICON.search}</div>
      <div class="qt"><div class="qn">${name}</div><div class="qsub">${summary}</div></div>${hint}</div>`
  })
  return `<div class="qp-saved" role="group" aria-label="${title}"><div class="qp-label" aria-hidden="true">${title}</div>${items.join('')}</div>`
}

function drawOptions(query, empty = '') {
  list.setAttribute('aria-multiselectable', !!checked)
  const mark = activePreset?.semantic ? esc : highlighterForQuery(query), age = ageFormatter()
  const offset = shortcuts?.rows.length ?? 0
  const rows = byType[activeType].map((f, i) => row(f, mark, i + offset, age))
  let files = empty || rows.join('')
  if (dayHeadings) {
    files = `<div class="qp-label">${esc(T.quick_recent)}</div>` +
      Array.from(dayHeadings, ([start, { period, count }]) => {
        const label = esc(period === 'pinned' ? T.quick_pinned : T.recent_files_groups[period])
        return `<div role="group" aria-label="${label}"><div class="qp-day" aria-hidden="true">${label}</div>` +
          rows.slice(start, start + count).join('') + '</div>'
      }).join('')
  }
  list.innerHTML = shortcutMarkup() + files
  if (!hits.length) {
    selection = null
    q.removeAttribute('aria-activedescendant')
    return
  }
  selection = initOptionSelection(q, 'quick-result-', sel, hits.length)
  if (shortcuts && !menuOrigin) {
    if (sel === 0) list.scrollTop = 0
    else selection.row.scrollIntoView({ block: 'nearest' })
  }
}

// A day change must leave an open menu, its return target and status intact.
function refreshRecentDays() {
  if (document.hidden || pending || !dayHeadings) return
  // Zones can share the next midnight but disagree on yesterday's start.
  const next = currentDayHeadings()
  if (!next) return
  const resize = next.size !== dayHeadings.size
  if (!resize && [...next].every(([i, group]) => dayHeadings.get(i)?.period === group.period)) return
  dayHeadings = next
  redrawRecentOptions()
  if (resize) fit()
}

function redrawRecentOptions() {
  const focused = document.activeElement === selection.row
  const menuFromRow = menuOrigin === selection.row
  drawOptions(q.value)
  if (menuFromRow) menuOrigin = selection.row
  if (focused) selection.row.focus({ preventScroll: true })
}
addEventListener('visibilitychange', refreshRecentDays)
addEventListener('focus', refreshRecentDays)

function draw({ keepMenu = false } = {}) {
  if (!keepMenu) prepareResultsRedraw()
  const menuFromRow = keepMenu && menuOrigin === selection.row
  dayHeadings = currentDayHeadings()
  drawTypes()
  if (previewError && previewError.path !== hits[sel]?.path) clearPreviewError()
  const query = q.value, hasQuery = !!query.trim() || !!activePreset
  drawBack()
  if (!byType[activeType].length) {
    const stateInfo = deriveEmptyState({ snapshot, tasks: snapshot?.tasks, query,
      hasFilter: !!activePreset?.kinds.length, semantic: activePreset?.semantic })
    if (searchFailed) {
      const message = hasQuery ? `<b>${T.search_error_title}</b><span>${T.search_error_sub}</span>` : `<b>${T.recent_files_error}</b>`
      drawOptions(query, `<div class="qp-empty" role="alert">${message}<button id="quick-retry">${T.retry}</button></div>`)
      $('#quick-retry').onclick = refreshResults
    } else if (byType.all.length) {
      drawOptions(query, `<div class="qp-empty"><b role="status">${esc(T.quick_type_empty(T.quick_types[activeType]))}</b><button id="quick-empty-action">${T.quick_type_reset}</button></div>`)
      $('#quick-empty-action').onclick = () => selectType('all')
    } else if (stateInfo) {
      const copy = {
        'index-empty': ['index_empty_title', 'index_empty_sub'], scanning: ['scanning_empty_title', 'scanning_empty_sub'],
        permission: ['permission_empty_title', 'permission_empty_sub'], scope: ['scope_empty_title', 'scope_empty_sub'],
        'scan-error': ['scan_error_title', 'scan_error_sub'], 'content-pending': ['content_pending_title', 'content_pending_sub'],
        'content-error': ['content_error_title', 'content_error_sub'], 'no-results': ['no_results', 'no_results_sub'],
        'semantic-pending': ['semantic_pending_title', 'semantic_pending_sub'], 'semantic-error': ['semantic_error_title', 'semantic_error_sub'],
        'semantic-unavailable': ['semantic_unavailable_title', 'semantic_unavailable_sub'], 'semantic-no-results': ['sem_none', 'sem_none_sub'],
      }[stateInfo.id] || ['quick_none', 'no_results_sub']
      const recentEmpty = !hasQuery && recentRows ? `<span role="status">${T.quick_recent_empty}</span>` : ''
      const open = activePreset ? '' : `<button id="quick-empty-action">${T.quick_open_main}</button>`
      drawOptions(query, `<div class="qp-empty">${recentEmpty}<b>${T[copy[0]]}</b><span>${T[copy[1]]}</span>${open}</div>`)
      if (!activePreset) $('#quick-empty-action').onclick = showAll
    } else drawOptions(query, `<div class="qp-empty" role="status">${T.quick_recent_empty}</div>`)
  } else {
    drawOptions(query)
    if (previewError) showPreviewError()
  }
  if (menuFromRow) menuOrigin = selection.row
  if (!keepMenu) drawFooter()
  fit()
}

function drawBack() {
  back.hidden = !activePreset
  if (!activePreset) return
  back.innerHTML = `<kbd>Esc</kbd>${esc(T.quick_saved_back)} <b>${esc(activePreset.name)}</b><span>${esc(presetSummary(activePreset))}</span>`
}

function drawFooter() {
  foot.hidden = !hits.length
  const hasQuery = !!q.value.trim() && !activePreset
  const allLabel = hits.length && hasQuery ? T.quick_all(total.toLocaleString(LANG)) : ''
  const hints = hits[sel]?.preset
    ? `<span><kbd>↑</kbd><kbd>↓</kbd>${T.saved_searches_title}</span><span><kbd>↵</kbd>${T.saved_search_run}</span>`
    : `<span><kbd>↵</kbd>${T.quick_hint_open}</span><span><kbd>⌘↵</kbd>${T.quick_hint_reveal}</span>` +
      (hasQuery ? `<button id="qall" aria-label="${esc(allLabel)}"><kbd>⌘O</kbd>${allLabel}</button>` : '')
  const select = shortcuts ? '' : `<button id="qselect" title="${esc(T.quick_select_help)}" aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"><kbd>⇧↑↓</kbd>${T.quick_select}</button>`
  const disabled = !checked?.size || batch === checked ? ' disabled' : ''
  const controls = checked
    ? `<span id="qcount" role="status" title="${esc(T.quick_select_help)}">${checked.size ? T.selection_count(checked.size) : T.selection_none}</span>
      <button id="qopen"${disabled}><kbd>↵</kbd>${T.quick_hint_open}</button>
      <button id="qreveal"${disabled}><kbd>⌘↵</kbd>${T.quick_hint_reveal}</button>
      <button id="qcopy"${disabled}><kbd>⌘C</kbd>${T.quick_copy_paths}</button>
      <button id="qclear" aria-keyshortcuts="Escape">${T.selection_clear}</button>`
    : hints + select
  foot.innerHTML = hits.length
    ? controls + `<button id="qaction-toggle" aria-haspopup="menu" aria-controls="qactions" aria-expanded="false" aria-keyshortcuts="Meta+k"><kbd aria-hidden="true">⌘K</kbd>${T.quick_actions}</button>`
    : ''
  $('#qall')?.addEventListener('click', showAll)
  const start = $('#qselect'), clear = $('#qclear')
  start?.addEventListener('click', () => {
    if (start === $('#qselect') && !pending) changeSelection(new Set([hits[sel].path]))
  })
  clear?.addEventListener('click', () => {
    if (clear === $('#qclear')) changeSelection(null)
  })
  for (const action of ['open', 'reveal', 'copy']) {
    const button = $('#q' + action)
    button?.addEventListener('click', () => {
      if (button === $('#q' + action) && !button.disabled) act(action)
    })
  }
  const toggle = $('#qaction-toggle')
  if (toggle && checked) toggle.disabled = !checked.size || batch === checked
  toggle?.addEventListener('click', () => {
    if (toggle !== $('#qaction-toggle')) return
    if (menuOrigin) closeActions()
    else openActions(toggle)
  })
  toggle?.addEventListener('keydown', e => {
    if (e.isComposing || e.defaultPrevented) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (e.metaKey && e.key.toLowerCase() === 'k')) {
      e.preventDefault()
      if (!e.repeat) openActions(toggle, e.key === 'ArrowUp')
    }
  })
}

/** Grow or shrink the native window to the content, so the glass never shows empty space. */
function fit() {
  // Measure layout before the entrance animation scales the panel.
  const panel = $('#qp')
  panelCommand(api.quickResize(renaming ? 600 : panel.offsetHeight))
  // Menu focus uses preventScroll. Keep its buttons visible at the native cap.
  if (!menu.hidden && panel.scrollHeight > panel.clientHeight) panel.scrollTop = panel.scrollHeight - panel.clientHeight
}

// Keep the old rows visible during debounce/IPC, but never act on them.
function invalidateResults() {
  clearSavedHealth($('#saved-health'))
  clearTimeout(timer)
  recentChange = null
  recentRead = null
  pending = true
  // Resizes from closing the old menu or preview belong to the old results.
  if (menuOrigin) { closeActions(false); q.focus() }
  if (checked) changeSelection(null, false)
  status.textContent = ''
  clearPreviewError(true)
  seq++
}

// A replacement read inherits an in-flight Esc destination. The shortcut
// list can own the selection even if reading recent files failed.
function refreshResults() {
  return run(pending ? recentRead ?? {} : { keepRecentSelection: !!shortcuts })
}

async function run({ keepRecentSelection = false, returnTo = null, savedSource = null } = {}) {
  // When a background refresh dismisses Actions, restore its trigger before
  // the pending read replaces the list. Fresh queries still start in search.
  if (keepRecentSelection && menuOrigin) closeActions()
  invalidateResults()
  const my = seq, preset = activePreset, query = preset?.query ?? q.value.trim()
  showQueryWarning($('#quick-syntax'), q, q.value)
  try {
    if (!query && !preset) {
      historyResults.cancel()
      // A return to recents during a write must read the committed list.
      recentRead = { keepRecentSelection, returnTo }
      if (savedWrite) await savedWrite.catch(() => {})
      if (recentWrite) await recentWrite.catch(() => {})
      if (my !== seq) return
      const saved = await api.recentFiles().catch(() => null)
      if (my !== seq) return
      const metadata = saved?.length ? await api.recentlyOpened(ROWS).catch(() => []) : []
      if (my !== seq) return
      // A failed read of either list must leave the other one usable.
      const next = await readShortcuts()
      if (my !== seq) return
      $('#qtook').textContent = ''
      const selected = returnTo ? { preset: returnTo } : keepRecentSelection && hits[sel]
      const rows = saved ? withRecentMetadata(saved, metadata) : null
      setRecentRows(rows, keepRecentSelection ? sel : 0, selected, next)
      pending = false
      if (keepRecentSelection) drawRecentPanel(document.activeElement)
      else draw()
      return true
    }
    if (preset?.semantic) {
      // The panel can outlive a change to Search by Meaning in Settings.
      const next = await api.snapshot('quick')
      if (my !== seq) return
      snapshot = next
      if (!next.semanticReady || next.config.semantic === false) {
        historyResults.cancel()
        setQuickResults([])
        $('#qtook').textContent = ''
        pending = false
        draw()
        return
      }
    }
    // Only an explicit launch counts, after the semantic availability check.
    // Keep the original row for validation, including obsolete filters.
    if (savedSource) {
      const write = api.recordSavedSearchUse(savedSource)
      savedWrite = write
      write.catch(() => {
        if (my === seq) status.textContent = T.saved_search_usage_error
      }).finally(() => { if (savedWrite === write) savedWrite = null })
    }
    const r = preset?.semantic
      ? await api.semantic({ query, kinds: preset.kinds, limit: ROWS })
      : await api.search(preset ? presetRequest(preset, ROWS) : keywordRequest(query, ROWS))
    if (my !== seq) return
    setQuickResults(r.hits, r.total ?? r.hits.length)
    $('#qtook').textContent = `${(r.took_us / 1000).toFixed(1)} ms`
    historyResults.results(query, hits[0])
    if (preset) {
      showSavedHealth($('#saved-health'), {
        api, source: preset.source, result: r, snapshot, retry: refreshResults, resize: fit,
        save: async (expected, change) => {
          const write = api.repairSavedSearch(expected, change)
          savedWrite = write
          try { return await write }
          finally { if (savedWrite === write) savedWrite = null }
        },
        reopen: updated => {
          activePreset = { ...preset, ...presetFields(updated), source: updated }
          setActiveType('all')
          q.value = activePreset.query
          q.focus()
          historyResults.begin()
          run()
          status.textContent = T.saved_health.saved
        },
      })
    }
  } catch {
    if (my !== seq) return
    pending = false
    setQuickResults([], 0, true)
    $('#qtook').textContent = ''
    draw()
    return
  }
  pending = false
  draw()
  return true
}

const actionFailed = () => { status.textContent = T.action_error }

// Layout changes belong to the current action. Hiding the panel and
// switching windows each start a new action, even for an unchanged query.
function panelCommand(promise) {
  const command = ++panelCommandId, search = seq, id = actionId
  return promise.catch(() => {
    if (command === panelCommandId && search === seq && id === actionId) actionFailed()
  })
}
function hide() {
  actionId++
  return panelCommand(api.quickHide())
}
function showAll() {
  // The main-window query bridge accepts plain text only.
  if (activePreset) return
  actionId++
  return panelCommand(api.showInMain(q.value.trim()))
}

function runPreset({ preset, source }) {
  if (!hasPresetConditions(preset)) {
    status.textContent = preset.semantic ? T.search_save_empty : T.preset_conditions
    return
  }
  activePreset = { ...preset, source, previousType: activeType }
  setActiveType('all')
  q.value = preset.query
  q.focus()
  drawBack()
  historyResults.begin()
  run({ savedSource: source })
}

function leavePreset() {
  const previous = activePreset
  if (previous) {
    setActiveType(previous.previousType)
    activePreset = null
    drawBack()
  }
  return previous
}

function returnToShortcuts() {
  const returnTo = leavePreset()
  q.value = ''
  q.focus()
  run({ returnTo })
}
back.addEventListener('click', returnToShortcuts)

function canEditRecent() {
  return !pending && recentRows !== null && q.value === '' && !!hits[sel]?.path
}

function pinNeighbor(delta) {
  const neighbor = hits[sel + delta]
  return hits[sel]?.pinned && neighbor?.pinned ? neighbor : null
}

function redrawRecentRows(rows, index, restore = hits[sel]) {
  const selected = hits[sel]
  setRecentRows(rows, index, restore, shortcuts)
  // Keep an open menu and its trigger mounted only while the same file
  // remains selected inside the filtered, capped batch.
  if (selected && !selected.preset && hits[sel] === selected) {
    dayHeadings = currentDayHeadings()
    drawTypes()
    redrawRecentOptions()
    if (menuOrigin) updatePinActions()
    fit()
    return
  }
  drawRecentPanel(document.activeElement)
}

// A full redraw also rebuilds the footer. Preserve the current control
// through both history edits and language changes during a pending edit.
function drawRecentPanel(origin) {
  const fromRow = origin === selection?.row
  const fromToggle = origin === $('#qaction-toggle')
  draw()
  if (fromRow) selection?.row.focus({ preventScroll: true })
  if (fromToggle) $('#qaction-toggle')?.focus({ preventScroll: true })
}

function syncRecentRows(saved) {
  const previous = new Map(recentRows.map(file => [file.path, file]))
  if (saved.length !== recentRows.length ||
      saved.some(file => previous.get(file.path)?.pinned !== (file.pinned === true))) {
    invalidateResults()
    pending = false
    redrawRecentRows(withRecentMetadata(saved, recentRows), sel)
    return
  }
  // A reopen can change only the day or break a timestamp tie. A pin
  // move can change only the ranks without touching the history order.
  if (saved.every(({ path, lastOpened, pinOrder }, i) =>
    path === recentRows[i].path && lastOpened === recentRows[i].lastOpened && pinOrder === recentRows[i].pinOrder)) return

  // Retain the row objects so an in-flight open can still hide the panel.
  const rows = saved.map(({ path, lastOpened, pinOrder }) => {
    const file = previous.get(path)
    file.lastOpened = lastOpened
    file.pinOrder = pinOrder
    return file
  })
  redrawRecentRows(rows, sel)
}

async function reconcileRecentChange() {
  // A newer notification or invalidateResults supersedes this read. Moving
  // focus or opening a menu does not. Let a pending write redraw first.
  const change = recentChange = {}
  if (recentWrite) {
    await recentWrite.catch(() => {})
    // Re-entry during the write already owns a fresh history read.
    if (pending && change === recentChange) recentChange = null
  }
  if (change !== recentChange) return
  const saved = await api.recentFiles().catch(() => null)
  if (change !== recentChange) return
  recentChange = null
  if (saved) syncRecentRows(saved)
}

const pinMoves = new Map([['move-pin-up', -1], ['move-pin-down', 1]])

async function editRecent(action) {
  if (!canEditRecent()) return
  const delta = pinMoves.get(action)
  const neighbor = delta && pinNeighbor(delta)
  if (delta && !neighbor) return
  const remove = action === 'remove-recent', pin = action === 'pin-recent'
  const { path, pinOrder } = hits[sel], id = actionId, index = sel
  const interrupted = recentChange
  invalidateResults()
  const my = seq
  let saved
  try {
    recentWrite = neighbor ? api.moveRecentFilePin(path, neighbor.path, pinOrder, neighbor.pinOrder)
      : remove ? api.deleteRecentFile(path) : api.setRecentFilePinned(path, pin)
    saved = await recentWrite
  } catch {
    if (my === seq) {
      pending = false
      // Keep the last committed rows and menu origin, even across midnight.
      refreshRecentDays()
      if (id === actionId) status.textContent = neighbor ? T.quick_move_error
        : remove ? T.recent_files_error
        : pin ? T.quick_pin_error : T.quick_unpin_error
    }
    return
  } finally {
    recentWrite = null
    // A notification read started before this edit still describes a real
    // change. Re-read the committed history unless a newer event already will.
    if (interrupted && my === seq && !recentChange) reconcileRecentChange()
  }
  if (my !== seq) return
  pending = false
  // Delete returns no snapshot. Match the committed ranks before another
  // move can use them, even if the change notification hasn't arrived yet.
  const next = remove ? reindexRecentPins(recentRows.filter(file => file.path !== path))
    : withRecentMetadata(saved, recentRows)
  // Follow a reordered file by path. A type change owns its own selection.
  redrawRecentRows(next, id === actionId ? index : sel, remove ? null : hits[sel])
  if (id !== actionId) return
  if (remove || !next.some(file => file.path === path)) status.textContent = T.recent_files_removed
  else if (neighbor) {
    // A stale reply can show the same pair reversed in different slots.
    const other = pinNeighbor(-delta)
    const moved = hits[sel]?.path === path && hits[sel].pinOrder === neighbor.pinOrder &&
      other?.path === neighbor.path && other.pinOrder === pinOrder
    status.textContent = moved ? T.quick_move_success(sel - shortcuts.rows.length + 1) : T.quick_move_error
  } else status.textContent = pin ? T.quick_pin_success : T.quick_unpin_success
}

async function editSavedPin(row, pinned) {
  if (!shortcuts || activePreset || q.value.trim() || shortcuts.rows[sel] !== row ||
      !list.contains(selection.row) || (row.source.pinned === true) === pinned) return
  invalidateResults()
  const my = seq, id = ++actionId
  recentRead = { keepRecentSelection: true }
  let changed
  try {
    savedWrite = api.setSavedSearchPinned(row.source, pinned)
    changed = await savedWrite
  } catch {
    if (my === seq) {
      pending = false
      if (id === actionId && hits[sel] === row) status.textContent = T.quick_saved_pin_error
    }
    return
  } finally {
    savedWrite = null
  }
  if (my !== seq) return
  // A rejected comparison also needs a fresh list. Restore by ID, never by
  // the row's former position, and let a newer query own its own feedback.
  const refreshed = run({ keepRecentSelection: true })
  const search = seq
  if (!await refreshed || search !== seq || id !== actionId) return
  // The writer assigns or removes the rank. Confirm the same rule and its
  // requested pin state without comparing it to the old rank.
  const current = hits[sel]?.source
  if (!changed) status.textContent = T.quick_saved_pin_error
  else if (current && (current.pinned === true) === pinned && sameSearchRule(current, row.source)) {
    status.textContent = pinned ? T.quick_saved_pinned : T.quick_saved_unpinned
  }
}

function changeSelection(paths, focus = true, stretch = null) {
  if (paths && (pending || shortcuts || !selection || (batch && batch === checked))) return
  if (menuOrigin) closeActions(false)
  checked = paths
  range = stretch
  actionId++
  status.textContent = ''
  list.setAttribute('aria-multiselectable', !!checked)
  hits.forEach((file, i) => {
    document.getElementById('quick-result-' + i)?.setAttribute('aria-selected', checked ? checked.has(file.path) : i === sel)
  })
  if (focus) selection.row.focus({ preventScroll: true })
  else if (foot.contains(document.activeElement)) q.focus()
  drawFooter()
}

async function actBatch(action) {
  const paths = checked
  if (batch === paths) return
  const files = selectedHits(hits, paths)
  if (!files.length) { status.textContent = T.selection_empty; return }
  if (action !== 'copy') historyResults.cancel()
  const id = ++actionId
  batch = paths
  if (foot.contains(document.activeElement)) selection.row.focus({ preventScroll: true })
  drawFooter()
  status.textContent = T.quick_batch_busy
  let result
  try {
    result = await quickBatch(action, files)
    if ((action === 'copy' || result.failed.size < files.length) && !await saveAction(action)) {
      if (checked === paths) status.textContent = T.quick_action_error
      // Keep the failed paths below, even if saving the command failed.
      if (action === 'copy') return
      result.historyError = true
    }
  } catch {
    if (checked === paths) actionFailed()
    return
  } finally {
    if (batch === paths) batch = null
    if (checked === paths) drawFooter()
  }
  // A different query, filter or new selection owns the panel now.
  if (checked !== paths) return
  if (action === 'copy') { status.textContent = T.selection_copied(files.length); return }
  const { failed, unsaved } = result
  const dismiss = !failed.size && !unsaved && !result.historyError && id === actionId
  changeSelection(failed.size ? failed : null, false)
  if (dismiss) hide()
  else status.textContent = T.quick_batch_result(files.length - failed.size, failed.size, unsaved)
    + (result.historyError ? ' ' + T.quick_action_error : '')
}

async function act(action) {
  if (pinMoves.has(action) || action === 'remove-recent' || action === 'pin-recent' || action === 'unpin-recent') {
    return editRecent(action)
  }
  const f = hits[sel]
  if (pending || !f) return
  if (checked && (action === 'open' || action === 'reveal' || action === 'copy')) return actBatch(action)
  if (f.preset) {
    if (action === 'open') runPreset(f)
    else if (action === 'pin-saved' || action === 'unpin-saved') return editSavedPin(f, action === 'pin-saved')
    return
  }
  const id = ++actionId, search = seq
  const current = () => id === actionId && search === seq && hits[sel] === f
  const preview = action === 'preview'
  const remember = !shortcuts
  const record = async () => {
    if (!remember || await saveAction(action)) return true
    if (current()) status.textContent = T.quick_action_error
    return false
  }
  status.textContent = ''
  try {
    if (action === 'clear-actions') {
      const ok = await saveAction(null, shownActions)
      if (current()) status.textContent = !ok ? T.quick_clear_error
        : recentActions.length ? T.quick_action_changed : T.quick_action_cleared
      return
    }
    if (action === 'favorite' || action === 'rename') {
      const files = checked ? selectedHits(hits, checked) : [f]
      if (!files.length) { status.textContent = T.selection_empty; return }
      if (action === 'favorite') {
        const { added, skipped, overLimit } = await api.importFavorites(files.map(file => file.path))
        if (added && !await record()) return
        if (current()) status.textContent = T.favorites_import_result(added, skipped, overLimit)
        return
      }
      let changed = false
      showRenameDialog(files, null, () => {
        renaming = $('#qp').inert = false
        fit()
        q.focus()
        if (changed) refreshResults()
      }, () => { changed = true })
      renaming = $('#qp').inert = true
      fit()
      await record()
      return
    }
    // A disconnected drive still has a useful indexed path.
    if (action === 'copy') {
      historyResults.select(q.value, f)
      await navigator.clipboard.writeText(f.path)
      if (await record() && current()) status.textContent = T.copied
      return
    }
    if (f.offline) { status.textContent = preview ? T.offline_preview : T.offline_action; return }
    if (preview) {
      historyResults.select(q.value, f)
      await api.quickLook(f.path)
      if (current()) clearPreviewError(true)
      await record()
      return
    }
    historyResults.cancel()
    if (action === 'reveal') await api.reveal(f.path)
    else if (action === 'open') {
      if (await api.open(f.path) === false) {
        // The launch succeeded even when the recent-file list could not be saved.
        const recorded = await record()
        if (current()) status.textContent = T.recent_files_unsaved + (recorded ? '' : ' ' + T.quick_action_error)
        return
      }
    } else return
    if (await record() && current()) hide()
  } catch (error) {
    if (!current()) return
    if (action === 'favorite') { status.textContent = T.favorites_error; return }
    if (action === 'copy') { actionFailed(); return }
    const reason = String(error)
    if (reason.includes('offline')) {
      clearPreviewError(true)
      status.textContent = preview ? T.offline_preview : T.offline_action
      return
    }
    if (reason.includes('moved')) { if (await run()) status.textContent = T.moved; return }
    if (preview) { previewError = { path: f.path }; showPreviewError(); fit(); return }
    actionFailed()
  }
}

function setSelection(next, keyboard = true, eventTarget = null) {
  if (pending || next < 0 || next >= hits.length || next === sel || !selection) return
  const previous = selection.row
  const target = optionAt(selection, sel, next, hits.length)
  if (!target) return
  // A click from assistive technology can skip the pointerdown that
  // normally dismisses Actions. Never transfer a menu to another option.
  if (menuOrigin) closeActions()
  // After a context action, hover must move an existing row focus along
  // with the selection. Leave focus in the search field when editing.
  const active = keyboard && (eventTarget === q || eventTarget === previous) ? eventTarget : document.activeElement
  const changedGroup = !!hits[sel]?.preset !== !!hits[next]?.preset
  // Switching groups replaces the footer, including a menu's return target.
  const followRow = active && active !== q &&
    (active === previous || active.closest('.qr') || (changedGroup && foot.contains(active)))
  range = null
  selectOption(q, target, previous, { multi: !!checked })
  selection.row = target
  sel = next
  if (changedGroup) drawFooter()
  if (keyboard && shortcuts) target.scrollIntoView({ block: 'nearest' })
  if (keyboard && !hits[sel].preset) historyResults.select(q.value, hits[sel])
  actionId++
  status.textContent = ''
  if (followRow) target.focus({ preventScroll: true })
  if (previewError) clearPreviewError(true)
}

// An inline menu fits even a one-result window. While it has focus, crossing
// another row with the pointer must not change the file under the commands.
function openActions(origin, last = false) {
  const f = hits[sel]
  if (pending || !f || !selection || !list.contains(selection.row) || (checked && (!checked.size || batch === checked))) return
  if (origin !== q && origin !== selection.row && origin !== $('#qaction-toggle')) return
  actionId++
  menuOrigin = origin
  const items = f.preset ? [
    ['open', T.saved_search_run, '↵', 'Enter'],
    f.source.pinned === true ? ['unpin-saved', T.quick_unpin_saved] : ['pin-saved', T.quick_pin_saved],
  ] : [
    ['open', checked ? T.quick_open_selected : T.menu_open, '↵', 'Enter'],
    ['reveal', checked ? T.quick_reveal_selected : T.menu_reveal, '⌘↵', 'Meta+Enter'],
    ['copy', checked ? T.selection_copy : T.menu_copy, '⌘C', 'Meta+c'],
    ['preview', T.menu_ql, '⌘Y', 'Meta+y'],
  ]
  shownActions = shortcuts ? [] : recentActions
  if (!shortcuts) {
    items.push(['favorite', T.favorite_add], ['rename', T.rename.title])
    if (shownActions.length) {
      const rank = ([id]) => shownActions.includes(id) ? shownActions.indexOf(id) : shownActions.length
      items.sort((a, b) => rank(a) - rank(b))
      items.push(['clear-actions', T.quick_clear_actions])
    }
  }
  if (canEditRecent()) {
    if (f.pinned) {
      items.push(['move-pin-up', T.quick_move_up, '⌥↑', 'Alt+ArrowUp'],
        ['move-pin-down', T.quick_move_down, '⌥↓', 'Alt+ArrowDown'])
    }
    items.push(f.pinned ? ['unpin-recent', T.quick_unpin_recent] : ['pin-recent', T.quick_pin_recent])
    items.push(['remove-recent', T.quick_remove_recent, '⌫', 'Delete Backspace'])
  }
  menu.setAttribute('aria-label', T.aria_menu + ' · ' + (checked ? T.selection_count(checked.size) : f.preset?.name ?? f.name))
  menu.innerHTML = items.map(([action, label, hint, keys]) =>
    `<button role="menuitem" tabindex="-1" data-action="${action}"${keys ? ` aria-keyshortcuts="${keys}"` : ''}>` +
    (shownActions.includes(action) ? `<span class="qp-recent-action">${esc(T.quick_action_recent)}</span>` : '') +
    (hint ? `<kbd aria-hidden="true">${hint}</kbd>` : '') + esc(label) + '</button>'
  ).join('')
  updatePinActions()
  $('#qaction-toggle').setAttribute('aria-expanded', 'true')
  menu.hidden = false
  fit()
  menu.children[last ? items.length - 1 : 0].focus({ preventScroll: true })
}

// Another window can change the visible neighbors while this menu is open.
function updatePinActions() {
  for (const item of menu.children) {
    const delta = pinMoves.get(item.dataset.action)
    if (!delta) continue
    const focused = item === document.activeElement
    item.disabled = !pinNeighbor(delta)
    if (focused && item.disabled) menu.children[0].focus({ preventScroll: true })
  }
}

function closeActions(restore = true, resize = true) {
  if (!menuOrigin) return
  const origin = menuOrigin
  menuOrigin = null
  menu.hidden = true
  $('#qaction-toggle').setAttribute('aria-expanded', 'false')
  if (restore) origin.focus({ preventScroll: true })
  if (resize) fit()
}

function chooseAction(action) {
  // The footer consumes arrows to open its menu. Return a move to the
  // selected option so the next Alt+Arrow can continue reordering.
  if (pinMoves.has(action) && menuOrigin === $('#qaction-toggle')) menuOrigin = selection.row
  closeActions()
  if (action === 'show-all') showAll()
  else act(action)
}

function menuKey(e) {
  const items = Array.from(menu.children).filter(item => !item.disabled), n = items.length
  const i = items.indexOf(document.activeElement)
  let next
  switch (e.key) {
    case 'Tab': closeActions(); return // Leave focus traversal to the browser.
    case 'ArrowRight': case 'ArrowDown': next = (i + 1) % n; break
    case 'ArrowLeft': case 'ArrowUp': next = (i + n - 1) % n; break
    case 'Home': next = 0; break
    case 'End': next = n - 1; break
    default: {
      const action = e.key === ' ' || (e.key === 'Enter' && !e.metaKey)
        ? items[i]?.dataset.action
        : keyboardAction(e, { quick: true, hasSelection: true, hasQuery: !!q.value.trim() })
      if (!action) return
      e.preventDefault()
      if (e.repeat) return
      if (e.key === 'Escape' || action === 'actions') closeActions()
      else if (action === 'next' || action === 'previous') next = (i + (action === 'next' ? 1 : n - 1)) % n
      else {
        menuActivationKey = e.key
        chooseAction(action)
      }
    }
  }
  if (next != null) {
    e.preventDefault()
    items[next].focus({ preventScroll: true })
  }
}

menu.addEventListener('click', e => {
  const item = e.target.closest('[data-action]')
  if (menuOrigin && item && !item.disabled && menu.contains(item)) chooseAction(item.dataset.action)
})
addEventListener('pointerdown', e => {
  if (menuOrigin && !menu.contains(e.target) && !$('#qaction-toggle').contains(e.target)) closeActions(false)
})
addEventListener('blur', () => closeActions(false))
q.addEventListener('input', () => {
  leavePreset()
  historyResults.begin()
  invalidateResults()
  timer = setTimeout(run, 40)
})
addEventListener('keydown', e => {
  if (renaming || e.defaultPrevented || e.isComposing) return
  const key = e.key
  // A key event queued on a replaced option or menu cannot act on its successor.
  const option = e.target?.closest?.('.qr')
  if (option && option !== selection?.row) return
  if (menuOrigin) {
    if (e.target !== document.activeElement || !menu.contains(e.target)) return
  } else if (e.target?.closest?.('[data-action]')) return
  // Focus returns before keyup. Don't let a held menu command type into
  // the search field or activate the trigger on the next keydown.
  if (menuActivationKey) {
    if (e.repeat && key === menuActivationKey) { e.preventDefault(); return }
    menuActivationKey = null
  }
  if (e.altKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || !canEditRecent() || !hits[sel].pinned) return
    if (menuOrigin ? !menu.contains(e.target) : e.target !== q && e.target !== selection?.row) return
    e.preventDefault()
    const up = key === 'ArrowUp'
    if (e.repeat || !pinNeighbor(up ? -1 : 1)) return
    chooseAction(up ? 'move-pin-up' : 'move-pin-down')
    return
  }
  if ((key === 'Delete' || key === 'Backspace') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
    && (menuOrigin ? menu.contains(e.target) : e.target === q || e.target === selection?.row) && canEditRecent()) {
    e.preventDefault()
    if (e.repeat) return
    if (menuOrigin) menuActivationKey = key
    chooseAction('remove-recent')
    return
  }
  if (menuOrigin) { menuKey(e); return }
  if (checked && key === 'Escape') {
    e.preventDefault()
    if (!e.repeat) changeSelection(null)
    return
  }
  if (!pending && !shortcuts && hits.length && (e.target === q || option)) {
    const select = quickSelectionAction(e, !!option, !!checked)
    if (select) {
      e.preventDefault()
      if (batch && batch === checked) return
      if (select === 'toggle') {
        if (!e.repeat) changeSelection(togglePath(checked, hits[sel].path))
      } else {
        // Extend from a stable snapshot, so reversing direction shrinks
        // the range while keeping earlier individually checked paths.
        const stretch = range || { base: checked, anchor: sel }
        setSelection(moveSelection(sel, hits.length, select === 'extend-next' ? 1 : -1), true, e.target)
        changeSelection(addRangeByIndex(stretch.base, hits, stretch.anchor, sel), true, stretch)
      }
      return
    }
  }
  const number = shortcutNumber(key, e)
  if (number && number <= reservedSearchKeys()) {
    // Old options stay visible during refresh. Don't fall through to a type.
    e.preventDefault()
    if (!pending && !e.repeat) runPreset(shortcuts.rows[number - 1])
    return
  }
  if (number && !typeBar.hidden && e.metaKey && number <= resultTypes.length) {
    e.preventDefault()
    if (!e.repeat) selectType(resultTypes[number - 1])
    return
  }
  const action = searchKeyAction(e, q, !pending && hits.length > 0, true, selection, key)
  if (!action) return
  if (action === 'show-all' && activePreset) return
  // One Escape press dismisses only one layer, even with key repeat.
  if ((action === 'close' || action === 'clear-query') && e.repeat) { e.preventDefault(); return }
  if (action === 'next') { e.preventDefault(); setSelection(sel + 1, true, e.target) }
  else if (action === 'previous') { e.preventDefault(); setSelection(sel - 1, true, e.target) }
  else if (action === 'close' && !activePreset) { e.preventDefault(); hide() }
  else if (action === 'clear-query' || action === 'close') { e.preventDefault(); returnToShortcuts() }
  else if (action === 'first' || action === 'last') {
    e.preventDefault()
    setSelection(action === 'first' ? 0 : hits.length - 1, true, e.isTrusted ? e.target : null)
  } else {
    if (!pending && hits[sel]?.preset &&
        ((action !== 'open' && action !== 'actions') || (e.shiftKey && key !== 'F10') || e.altKey || e.ctrlKey)) return
    if (action === 'copy' && (getSelection().toString() || (document.activeElement === q && q.selectionStart !== q.selectionEnd))) return
    e.preventDefault()
    if (e.repeat) return
    if (action === 'actions') openActions(document.activeElement === selection?.row ? selection.row : q)
    else if (action === 'show-all') showAll()
    else act(action)
  }
})
list.setAttribute('role', 'listbox')
list.setAttribute('aria-label', T.aria_quick_results)
list.addEventListener('mousemove', e => {
  if (menuOrigin) return
  const r = e.target.closest('.qr')
  if (r && list.contains(r)) setSelection(Number(r.dataset.i), false)
})
list.addEventListener('click', e => {
  const r = e.target.closest('.qr')
  if (!r || pending || !list.contains(r)) return
  setSelection(Number(r.dataset.i), false)
  if (!shortcuts && (checked || e.shiftKey)) {
    changeSelection(togglePath(checked, hits[sel].path))
    return
  }
  act(e.metaKey ? 'reveal' : 'open')
})
list.addEventListener('contextmenu', e => {
  const r = e.target.closest('.qr')
  if (!r || pending || !list.contains(r)) return
  e.preventDefault()
  setSelection(Number(r.dataset.i), false)
  openActions(r)
})

function summon() {
  if (renaming) { fit(); return }
  document.body.classList.remove('qp-in'); void document.body.offsetWidth; document.body.classList.add('qp-in')
  q.focus(); q.select(); run()
}

;(async () => {
  // Subscribe first so a change during startup wins over an older snapshot.
  let snap, preference, theme
  function localize() {
    setLanguage(preference ?? snap.config.language, snap.systemLanguage)
    status.textContent = ''
    q.placeholder = T.quick_ph
    q.setAttribute('aria-label', T.aria_quick_search)
    list.setAttribute('aria-label', T.aria_quick_results)
  }
  await api.on('app://language', value => {
    preference = value
    if (!snap) return
    localize()
    showQueryWarning($('#quick-syntax'), q, q.value)
    localizeSavedHealth($('#saved-health'))
    if (shortcuts) drawRecentPanel(menuOrigin || document.activeElement)
    else {
      const onRow = checked && (menuOrigin || document.activeElement) === selection?.row
      draw()
      if (onRow) selection.row.focus({ preventScroll: true })
    }
  })
  // Invalidate in-flight results too. This webview stays alive while hidden.
  await api.on('app://content-search', enabled => {
    if (snapshot) snapshot.config.content_search = enabled
    // Clear old content snippets immediately. The landing page contains
    // only shortcuts and file metadata, so its focus can survive the read.
    if (!shortcuts || activePreset || q.value.trim()) {
      setQuickResults([])
      draw()
    }
    return refreshResults()
  })
  await api.on('tasks://changed', tasks => mergeTaskSnapshot(tasks))
  await api.on('app://activity', action => { if (action === 'cleared') historyResults.cancel() })
  await api.on('app://presets', async event => {
    if (event?.local || event?.kind === 'user_collections' || !snapshot || activePreset || q.value.trim()) return
    // A preset notification must not interrupt a pending pin or deletion.
    const search = seq
    if (recentWrite) await recentWrite.catch(() => {})
    if (search !== seq) return
    return refreshResults()
  })
  await api.on('app://recent-files', () => {
    if (activePreset || q.value.trim()) return
    // A replacement read inherits whether this is a refresh or a new query.
    if ((pending && recentRead) || (!pending && shortcuts && !recentRows)) return refreshResults()
    if (!recentRows || (pending && !recentWrite)) return
    return reconcileRecentChange()
  })
  let refreshId = 0
  await api.on('index://changed', async () => {
    // The pending write owns the next recents redraw and its selection.
    if (recentWrite && !q.value.trim()) return
    const refresh = ++refreshId, search = seq, id = actionId
    const current = () => refresh === refreshId && search === seq && id === actionId
    try {
      const next = await api.snapshot('quick')
      if (!current()) return
      snapshot = next
      refreshResults()
    } catch {
      // A failed snapshot has no new metadata to replace focused rows with.
      if (current() && !recentRows?.length) drawRecentPanel(document.activeElement)
    }
  })
  await api.on('app://theme', value => {
    theme = value
    if (snap) applyTheme(theme)
  })
  snap = await api.snapshot('quick'); snapshot = snap
  home = snap.home; applyTheme(theme ?? snap.config.theme); localize()
  const loadedActions = await saveAction(null)
  await api.on('quick://show', summon)
  // lumen://quick?q=…
  await api.on('app://query', v => { leavePreset(); q.value = v; historyResults.begin(); run() })
  const hash = decodeURIComponent(location.hash.slice(1))
  if (hash.startsWith('q=')) q.value = hash.slice(2)
  summon()
  if (!loadedActions) status.textContent = T.quick_read_error
})().catch(() => {
  selection = null
  list.innerHTML = `<div class="qp-empty" role="alert">${esc(T.status_error)} <button id="quick-retry">${T.retry}</button></div>`
  $('#quick-retry').onclick = () => location.reload()
  fit()
})
