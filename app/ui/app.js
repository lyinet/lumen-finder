import { exportWorkspace, parseWorkspace, workspacePlan, workspaceSize } from './workspace.js'
import { captureSession, sessionFields, sessionSelection, sessionStore } from './workspace-sessions.js'
import { showSessions } from './session-dialog.js'
import { scopeMarkup, textHighlighter } from './content-search.js'
import { externalSearch, keywordRequest } from './search.js'
import { resultHistory } from './activity.js'
import { clearSavedHealth, showSavedHealth } from './saved-health-view.js'
import { showQueryWarning, syntaxIssueText } from './query-warning.js'
import { conditionEditor } from './condition-editor.js'
import { editCollectionFields, isSetGroup } from './collection-conditions.js'
import { openSearchSets } from './search-set-dialog.js'
import { collectionPreview, collectionRuleError } from './collection-preview.js'
import { collectionScope } from './collection-scope.js'
import { collectionCards, filterSavedSearches, hasPresetConditions, orderedSavedSearches, presetFields, presetInput, presetLists, presetRequest, sameSavedRow, sameSearchRule, savedSearchLastUsedCounts, savedSearchShortcuts, savedSearchUsage, savedSearchUsageCounts, updateSavedRows } from './presets.js'
import { presetNameKey } from './preset-transfer.js'
import { parseSavedSearchImport, savedSearchExport } from './saved-search-transfer.js'
import { parseSmartCollectionImport, smartCollectionExport, smartCollectionInput } from './smart-collection-transfer.js'
import { duplicateSmartCollection, orderedCollections, sameSmartCollections, smartCollectionName, toggleCollectionPin } from './smart-collections.js'
import { favoriteGroupExport, mergeFavoriteGroups, parseFavoriteGroupImport } from './favorite-group-transfer.js'
import { monthPage, PAGE_SIZE, timelineScale } from './timeline.js'
import { deriveEmptyState } from './empty-state.js'
import { active, canBrowse, ended, newer, scanLabel, taskView } from './tasks.js'
import { api, isApp } from './bridge.js'
import { LANG, T, languagePreference, setLanguage, translations } from './i18n.js'
import { ICON, esc, bytes, ago, ageFormatter, initOptionSelection, optionAt, selectOption, highlighterForQuery, kc, applyTheme, COLLECTIONS, provName, cloudPath, presetSummary, savedSearchKeycap } from './common.js'
import { searchHasFocus, searchKeyAction, moveSelection, shortcutNumber, commandShortcut } from './keyboard.js'
import { actionHistory } from './commands.js'
import { openCommandPalette } from './command-palette.js'
import { h, trapFocus } from './dialog.js'
import { lastRename, showRenameDialog } from './rename-dialog.js'
import { showColdArchive } from './cold-archive-dialog.js'
import { showOrganize } from './organize-dialog.js'
import { showFolderSync } from './folder-sync-dialog.js'
import { showTransferDialog } from './transfer-dialog.js'
import { showArchives } from './archive-dialog.js'
import { showZip } from './zip-dialog.js'
import { showTagRules } from './tag-rules-dialog.js'
import { showFileTags } from './file-tags-dialog.js'
import { showQueryBuilder } from './query-builder.js'
import { isExpression } from './query-expression.js'
import { showFileRelations } from './file-relations.js'
import { showMetadataEditor } from './metadata-dialog.js'
import { showTriageBoard } from './triage-board.js'
import { showTextCompare } from './text-compare-dialog.js'
import { showMetadataBoard } from './metadata-board.js'
import { metadataColors } from './metadata.js'
import { showIntegrityDialog } from './integrity-dialog.js'
import { showDuplicateCleanup } from './duplicate-cleanup.js'
import { showLargeCleanup } from './large-cleanup.js'
import { viewStorage } from './storage-analysis.js'
import { showIndexRepair } from './index-repair.js'
import { indexHealthPanel } from './index-health.js'
import { scopePresetField } from './scope-preset-field.js'
import { exclusionField } from './index-exclusion-editor.js'
import { bindCollectionAction, collectionActionMarkup } from './collection-action.js'
import { MATCH_LIMIT } from './collection-history.js'
import { addRange, csvManifest, exportRows, markdownFileList, markdownLinks, markdownListField, markdownManifest, selectedHits, selectionKey, textPaths, togglePath } from './result-selection.js'
import { duplicateCandidates, duplicateGroups, duplicateSummary, keeperPath } from './result-duplicates.js'
import { resultTypes, selectResultType } from './result-types.js'
import { timelineMarkup, timelinePanel, summarizeDays, inModifiedRange, refreshPeriod } from './result-timeline.js'
import { folderMarkup, folderPanel, summarizeFolders } from './folder-summary.js'
import { showSubscriptions, subscriptionsChanged } from './subscriptions-dialog.js'
import { showDirectorySnapshots } from './directory-snapshot-dialog.js'
import { showPermissionAudit } from './permission-audit-dialog.js'
import { groupResults, resultGroupId, resultGroupKey } from './result-groups.js'
import {
  FAVORITES_LIMIT, favoriteGroupFor, favoriteOrder, moveFavorite, normalizeFavoriteGroups, normalizeFavorites,
  parseFavoriteImport, sameFavoriteGroups, sameFavorites, saveFavoriteGroup, saveFavoriteOrder, sortFavorites,
} from './favorites.js'
import {
  RECENT_FILES_LIMIT, normalizeRecentFiles, recentCleanupFolders, recentCleanupPlan, sameRecentFiles,
  recentFileFolder, recentFileHeadings, recentFileSize,
  recentOpenCountPeriods, recentOpenedPeriods, recentPinsFirst, repeatedRecentPaths, sortRecentMatches,
} from './recent-files.js'
import { recentFileCsv, recentFileJson, recentFileMarkdown, recentFileText, recentFileTsv } from './recent-file-transfer.js'
import { fileExtension } from './file-types.js'
import {
  availabilityStates, collectFiles, duplicateFileCollection, emptyFacets, facets, filterFileList, needsMetadata, saveFileCollection, sizeFacets,
} from './file-collections.js'
import { fileCollectionSidebar } from './file-collection-sidebar.js'
import { SEARCH_HISTORY_LIMIT, normalizeSearchHistory, normalizeSearchHistoryEntry, searchHistoryKey, searchHistoryName, visibleSearchHistory } from './search-history.js'
import { beginUpdateCheck, beginUpdateInstall, createUpdateState, dismissUpdate, failUpdateCheck, failUpdateInstall, finishUpdateCheck, finishUpdateInstall, UPDATE_PHASE } from './update-state.js'

if (!isApp) document.body.classList.add('browser')

// ------------------------------------------------------------ helpers ----
const $ = (s, el = document) => el.querySelector(s)
const KINDS = ['document', 'pdf', 'spreadsheet', 'presentation', 'image', 'video', 'audio', 'ebook', 'design', 'archive']
const fmt = n => Number(n).toLocaleString(LANG)
const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
let menuReturnFocus = null
function focusMenu(menu) {
  const buttons = [...menu.querySelectorAll('button:not(:disabled)')]
  if (!buttons.length) return
  menu.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const i = buttons.indexOf(document.activeElement)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
      : (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next].focus()
  })
  setTimeout(() => buttons[0].focus(), 0)
}
function shortPath(p) {
  if (!state.home || !p.startsWith(state.home)) return p
  const rest = p.slice(state.home.length)
  return rest.startsWith('/Library/Mobile Documents/com~apple~CloudDocs') ? T.icloud_drive + rest.slice(45) : cloudPath(rest) ?? '~' + rest
}

/** Count up to a number with an ease-out, like a odometer settling. */
function tween(el, to, { dur = 900, format = fmt } = {}) {
  const from = Number(el.dataset.v || 0); el.dataset.v = to
  if (from === to || reducedMotion()) { el.textContent = format(to); return }
  const t0 = performance.now()
  const step = now => {
    const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3)
    el.textContent = format(Math.round(from + (to - from) * e))
    if (p < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}



// ------------------------------------------------------------ state ------
const state = {
  view: 'search', home: '', snapshot: null, scanning: false,
  query: '', kinds: new Set(), sort: 'relevance',
  hits: [], total: 0, counts: {}, took: 0, sel: 0, offset: 0, more: false, loading: false, seq: 0,
  matchMode: 'all', matchCase: false, wholeWord: false,
  semantic: false, learning: null, retryJob: 'scan', collection: null, customCollection: null,
  month: null, monthKind: null, monthOffset: 0,
  savedSearches: [], savedSearchOrder: 'original', savedSearchNameFilter: '', savedSearchQueryFilter: '',
  savedSearchPinnedOnly: false, savedSearchUsageFilter: 'all', savedSearchLastUsedFilter: 'all',
  userCollections: [], searchHistory: [], searchHistorySuggestionsDismissed: false, selectedPaths: new Set(), selectionAnchor: null,
  favorites: new Set(),
  favoriteGroups: [],
  resultType: 'all', resultParent: null, resultTime: null, resultTag: '', resultLayout: 'list', collapsedResultGroups: new Set(),
}
const semReady = () => !!state.snapshot?.semanticReady && state.snapshot.config.semantic !== false
const historyResults = resultHistory(api, () => toast(T.activity_error))

// ------------------------------------------------------------ nav --------
const NAV = [
  ['search', ICON.search, () => T.nav_search],
  ['recent', ICON.recent, () => T.nav_recent],
  ['collections', ICON.collections, () => T.nav_collections],
  ['timeline', ICON.timeline, () => T.nav_timeline],
  ['insights', ICON.insights, () => T.nav_insights],
  'sep',
  ['dupes', ICON.dupes, () => T.nav_dupes],
  ['forgotten', ICON.forgotten, () => T.nav_forgotten],
  ['large', ICON.large, () => T.nav_large],
  'sep',
  ['settings', ICON.settings, () => T.nav_settings],
]
// Match KeyboardEvent.key exactly, using the same numbering as renderNav.
const NAV_SHORTCUTS = new Map(NAV.filter(item => item !== 'sep')
  .map(([id], i) => [String(i + 1), id]))

let commandPanel = null, commandHistory
function showCommands(opener) {
  if (!state.ready || !stageOverlay.hidden || commandPanel || $('#menu, [aria-modal="true"], #hk.rec')) return
  const button = $('#command-open')
  const actions = NAV.filter(item => item !== 'sep').map(([id, , label]) => ({
    id, title: label(),
    run() {
      if (id === 'search' && state.view === 'search') $('#q')?.select()
      else go(id)
      if (id !== 'search') $(`#nav [data-view="${id}"]`)?.focus()
    },
  }))
  actions.push({ id: 'favorites', title: T.favorites_title, run: () => showFileList(button, true) })
  if (state.view === 'search' && !state.group && canSaveSearch()) {
    actions.push({ id: 'save-search', title: T.search_save, run: () => presetDialog('search') })
  }
  commandHistory ??= actionHistory([...NAV_SHORTCUTS.values(), 'favorites', 'save-search'])
  commandPanel = openCommandPalette({
    opener: opener && opener !== document.body ? opener : button,
    actions, history: commandHistory, searches: () => state.savedSearches,
    runSaved: runSavedSearch, onClose: () => { commandPanel = null },
  })
}

function renderNav() {
  const command = $('#command-open')
  if (command) {
    $('span', command).textContent = T.command_open
    command.title = T.command_title + ' · ⇧⌘P / Ctrl+Shift+P'
    command.disabled = false
    command.onclick = () => showCommands(command)
  }
  const nav = $('#nav'); nav.innerHTML = '<div class="nav-pill"></div>'
  nav.setAttribute('aria-label', T.aria_nav)
  let n = 0
  for (const item of NAV) {
    if (item === 'sep') { nav.append(h('<div class="sep"></div>')); continue }
    const [id, icon, label] = item; n++
    const b = h(`<button data-view="${id}" aria-current="${state.view === id ? 'page' : 'false'}">${icon}<span>${label()}</span><span class="kbd">⌘${n}</span></button>`)
    b.onclick = () => go(id)
    nav.append(b)
  }
  movePill()
  savedFiles.render()
}
function syncNavShortcuts(reserved) {
  $('#nav')?.querySelectorAll('.kbd').forEach((label, index) => { label.hidden = index < reserved })
}
function movePill() {
  const nav = $('#nav'), pill = $('.nav-pill', nav)
  if (state.view !== 'search') syncNavShortcuts(0)
  const section = state.view === 'storage' ? 'large' : state.view
  nav.querySelectorAll('button').forEach(b => {
    const on = b.dataset.view === section
    b.classList.toggle('on', on); b.setAttribute('aria-current', on ? 'page' : 'false')
  })
  const on = $(`button[data-view="${section}"]`, nav)
  if (on && pill) pill.style.transform = `translateY(${on.offsetTop}px)`
}
function go(view) {
  if (state.view === 'search' && view !== 'search') {
    flushSession()
    forgetSavedSearch(); historyResults.flush(); clearResultSelection()
  }
  if (state.view === view && view !== 'search' && !(view === 'collections' && (state.collection || state.customCollection)) && !(view === 'timeline' && state.month)) return
  if (view === 'collections' && state.view === 'collections') { state.collection = null; state.customCollection = null }
  if (view === 'timeline' && state.view === 'timeline') state.month = null
  state.view = view; movePill(); render()
}

// ------------------------------------------------------------ views ------
const VIEWS = { storage: viewStorage, timeline: viewTimeline, collections: viewCollections, search: viewSearch, recent: viewRecent, large: () => viewList('large'), forgotten: () => viewList('forgotten'), insights: viewInsights, dupes: viewDupes, settings: viewSettings }
// Page appends keep the current option. Replacing the view or rows releases it.
let searchSelection = null
let searchTimeline = null
let searchFolders = null
let closeResultDuplicates = null
let fileListDialog = null
let savedSearchMidnight
let healthPanel = null
const savedFiles = fileCollectionSidebar(api, showFileList, () => fileListDialog?.rulesChanged())
const refreshFileCollections = () => savedFiles.refresh().catch(() => toast(T.file_rule_error))
function render({ session } = {}) {
  pendingSession = null
  commandPanel?.close(false)
  searchTimeline?.dispose()
  searchTimeline = null
  searchFolders?.dispose()
  searchFolders = null
  if (state.view !== 'search') { state.resultTime = null; state.resultParent = null; state.resultTag = '' }
  healthPanel = null
  clearTimeout(savedSearchMidnight)
  fileListDialog?.close(false)
  closeResultDuplicates?.(false)
  searchSelection = null
  refreshActivity = null
  const v = $('#view'); v.dataset.r = Number(v.dataset.r || 0) + 1; v.innerHTML = ''; v.classList.remove('view-enter', 'semantic'); void v.offsetWidth; v.classList.add('view-enter')
  const result = VIEWS[state.view](v, session)
  return result?.catch(() => {
    if (state.view === 'settings') toast(T.status_error, { label: T.retry, run: render })
    else toast(T.action_error, { label: T.retry, run: render })
  })
}

const volName = p => (p.match(/^\/Volumes\/([^/]+)/) || [])[1]

// Share one clock and one lazy date formatter across the visible page.
function listHTML(items) {
  const format = { age: ageFormatter() }
  return items.map((f, i) => rowHTML(f, i, format)).join('')
}

function favoriteLabel(path) {
  return state.favorites.has(path) ? T.favorite_remove : T.favorite_add
}

// HTML normalizes literal CR and CRLF to LF in text and attributes. Preserve
// the original filename, including when it differs from another only by CR.
const escFileText = value => esc(value).replaceAll('\r', '&#13;')

function favoriteButton(path, inResults = false) {
  const label = favoriteLabel(path)
  // Results keep one tab stop. Shift+F10 offers the same action on the row.
  return `<button type="button" class="file-star" data-a="favorite"${inResults ? ' tabindex="-1"' : ''}
    title="${esc(label)}" aria-label="${escFileText(label + ' · ' + path)}" aria-pressed="${state.favorites.has(path)}"></button>`
}

function recentPinButton(file) {
  const pinned = file.pinned === true
  const label = pinned ? T.quick_unpin_recent : T.quick_pin_recent
  return `<button type="button" class="saved-act recent-pin" data-a="pin" aria-pressed="${pinned}"
    title="${escFileText(label + ' · ' + file.path)}" aria-label="${escFileText(label + ' · ' + file.path)}">${label}</button>`
}

let favoritesRequest = 0, favoritesApplied = 0
function applyFavorites(paths, groups) {
  state.favorites = new Set(normalizeFavorites(paths))
  state.favoriteGroups = normalizeFavoriteGroups(groups, state.favorites)
  fileListDialog?.invalidateGroupTransfer?.()
}
async function refreshFavorites(savedPaths, savedGroups) {
  const id = ++favoritesRequest
  // Invalidate transfers as soon as a refresh starts. Applying its result
  // also invalidates transfers started while the read was pending.
  fileListDialog?.invalidateGroupTransfer?.()
  let snapshot
  try { snapshot = await api.favorites({ withGroups: true }) }
  catch (error) {
    if (!savedPaths) {
      if (id !== favoritesRequest) return
      // A failed read cannot support any view or path check. Replace the old
      // snapshot before reporting the error so sorting and filtering cannot
      // revive stale rows or destructive actions.
      if (id >= favoritesApplied) {
        favoritesApplied = id
        applyFavorites([], [])
        fileListDialog?.favoritesChanged()
      }
      throw error
    }
    // A successful write supplies an authoritative fallback for its own
    // follow-up read. The saved batch is still safer than showing old rows.
    snapshot = { paths: savedPaths, groups: savedGroups }
  }
  if (id < favoritesApplied) return
  favoritesApplied = id
  applyFavorites(Array.isArray(snapshot) ? snapshot : snapshot.paths, snapshot.groups)
  for (const button of $('#rows')?.querySelectorAll('.file-star') ?? []) {
    const path = button.closest('.row').dataset.path
    button.title = favoriteLabel(path)
    button.setAttribute('aria-label', button.title + ' · ' + path)
    button.setAttribute('aria-pressed', String(state.favorites.has(path)))
  }
  fileListDialog?.favoritesChanged()
  savedFiles.recount()
}

async function changeFavorite(path, pinned, notify = toast) {
  try {
    await api.setFavorite(path, pinned)
    // A local write must work even if the window misses the change event.
    await refreshFavorites()
    notify(pinned ? T.favorite_added : T.favorite_removed)
  } catch (error) {
    notify(String(error).includes('favorites_full') ? T.favorites_full(FAVORITES_LIMIT) : T.favorites_error)
  }
}

function rowHTML(f, i, { mark = esc, markSnippet = mark, age, extra = '', activity = '' }) {
  const vol = f.offline ? volName(f.path) : null
  const searchRow = state.view === 'search'
  const picked = searchRow && state.selectedPaths.has(f.path)
  const evidence = state.semantic ? semanticExplanation(f) : ''
  const parent = shortPath(f.parent)
  const label = T.aria_file_result(f.name, parent) + (evidence ? ` · ${T.sem_why} ${evidence}` : '') + (activity ? ` · ${activity}` : '')
  const title = vol ? T.offline_tip(vol) : evidence
  const offlineLabel = vol ? ` · ${title}` : ''
  const id = searchRow ? `id="result-${i}"` : ''
  const sub = f.snippet
    ? `<div class="snip"><b>${f.kind === 'image' || (f.kind === 'pdf' && f.ocr) ? T.in_image : T.in_text}</b><span>${markSnippet(f.snippet, f.snippet_edges)}</span></div>`
    : evidence
      ? `<div class="sem-explain"><b>${T.sem_why}</b><span>${esc(evidence)}</span></div>`
    : `<div class="path"><span>${esc(parent)}</span></div>`
  return `<div class="row ${f.snippet ? 'has-snip' : ''} ${vol ? 'offline' : ''}" ${id} role="${searchRow ? 'option' : 'button'}" tabindex="${searchRow ? (i === state.sel ? 0 : -1) : 0}" aria-label="${esc(label + offlineLabel)}"${title ? ` title="${esc(title)}"` : ''}${searchRow ? ` aria-selected="${picked}" aria-keyshortcuts="Space"` : ''} data-path="${esc(f.path)}" data-i="${i}"${f.__resultGroup ? ` data-group="${esc(f.__resultGroup)}"` : ''} style="animation-delay:${Math.min(i, 14) * 18}ms">
    ${searchRow ? `<span class="row-check" aria-hidden="true" title="${esc(T.select_result(f.name))}"></span>` : ''}
    <div class="tile" style="--c:${kc(f.kind)}">${ICON.k[f.kind] || ICON.k.document}<em>${esc((f.ext || '').slice(0, 4))}</em></div>
    <div class="txt"><div class="name">${mark(f.name)}${vol ? `<span class="badge">${ICON.drive}${esc(T.offline(vol))}</span>` : ''}${provBadge(f)}${f.score != null ? `<span class="badge rel" style="--p:${Math.round(f.score * 100)}%">${T.sem_rel(Math.round(f.score * 100))}</span>` : ''}</div>${sub}</div>
    <div class="size">${f.cloud && !f.size ? '—' : bytes(f.size)}</div><div class="date">${activity ? esc(activity) : age(f.mtime)}</div>${searchRow ? favoriteButton(f.path, true) : ''}${extra}</div>`
}

function semanticExplanation(file) {
  const evidence = file?.evidence
  if (!evidence || !Number.isFinite(Number(evidence.semantic)) || !Number.isFinite(Number(evidence.keyword))) return ''
  return T.sem_evidence(Math.round(Number(evidence.semantic) * 100), Math.round(Number(evidence.keyword) * 100))
}

/** The cloud service a file is synced by (v0.9): a cloud badge with the
 * service's name when it is not on this Mac, a quiet name tag when it is. */
function provBadge(f) {
  const name = f.provider ? provName(f.provider) : f.cloud ? T.cloud : ''
  if (!name) return ''
  if (f.cloud) return `<span class="badge cloud" title="${esc(f.provider && f.provider.id !== 'icloud' ? T.cloud_tip_p(name) : T.cloud_tip)}">${ICON.cloud}${esc(name)}</span>`
  return `<span class="badge prov" title="${esc(T.prov_tip(name))}">${esc(name)}</span>`
}

function bindRows(container, getList) {
  const singleClick = container.classList.contains('activity')
  container.addEventListener(singleClick ? 'click' : 'dblclick', e => {
    if (singleClick && e.detail > 1) return
    if (container.classList.contains('results') &&
        (e.target.closest('.row-check') || e.target.closest('.file-star') || e.metaKey || e.ctrlKey || e.shiftKey)) return
    const r = e.target.closest('.row')
    if (r) act('open', r.dataset.path, r.classList.contains('offline'))
  })
  container.addEventListener('focusin', e => {
    // Focusing a star must not move the active result or record a search hit.
    if (e.target === searchSelection?.row || e.target.closest('.file-star')) return
    const r = e.target.closest('.row'); if (!r || !container.contains(r)) return
    if (!container.classList.contains('results')) return
    const index = Number(r.dataset.i)
    if (state.sel !== index) moveSel(index, false)
  })
  container.addEventListener('click', e => {
    const r = e.target.closest('.row'); if (!r || !container.classList.contains('results')) return
    const star = e.target.closest('.file-star')
    if (star) {
      if (e.detail > 1) return
      return changeFavorite(r.dataset.path, star.getAttribute('aria-pressed') !== 'true')
    }
    const index = Number(r.dataset.i)
    const path = state.hits[index]?.path
    if (e.target.closest('.row-check') || e.metaKey || e.ctrlKey || e.shiftKey) {
      e.preventDefault()
      selectResult(path, { range: e.shiftKey })
    } else state.selectionAnchor = path
    moveSel(index)
    historyResults.select(state.query, selected())
  })
  container.addEventListener('contextmenu', e => {
    const r = e.target.closest('.row'); if (!r) return
    e.preventDefault(); menu(e.clientX, e.clientY, r.dataset.path, r.classList.contains('offline'))
  })
  container.addEventListener('keydown', e => {
    // Movement bubbles to the window. Only the selected option itself is
    // known to be a row, so keep checking descendants for nested buttons.
    const { key } = e
    if (key !== 'Enter' && key !== ' ' && key !== 'ContextMenu' && !(key === 'F10' && e.shiftKey)) return
    const target = e.target
    const current = target === searchSelection?.row
    if (key === ' ' && current && !e.shiftKey) return
    const r = current ? target : target.closest('.row')
    if (!r || (!current && target.closest('button'))) return
    e.preventDefault(); e.stopPropagation()
    if (key === 'Enter' || key === ' ') {
      const action = key === ' ' ? 'ql' : e.metaKey ? 'reveal' : 'open'
      const hit = current && selected()
      if (hit) act(action, hit.path)
      else act(action, r.dataset.path, r.classList.contains('offline'))
    } else {
      const box = r.getBoundingClientRect()
      menu(box.left + 12, box.top + 12, r.dataset.path, r.classList.contains('offline'))
    }
  })
}

// ---- search
const SPARK = '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/></svg>'
function searchPh() {
  if (state.semantic) return T.sem_ph
  if (state.snapshot?.config?.content_search === false || state.matchMode === 'names') return T.search_ph
  return state.matchMode === 'text' ? T.search_ph_text : T.search_ph2
}
function renderSyntaxWarning() {
  showQueryWarning($('#syntax-warning'), $('#q'), state.query, () => {
    const button = $('#syntax')
    if (button) syntaxMenu(button)
  })
}
let collectionUndo = null
let setDialog = null
const presets = presetLists(api, state, (key, openId, previous) => {
  if (key === 'userCollections' && collectionUndo && !sameSmartCollections(state.userCollections, collectionUndo.expected)) {
    collectionUndo = null
  }
  if (!state.ready) return
  setDialog?.checkSources()
  if (key === 'savedSearches') {
    commandPanel?.refresh()
    // Keep the current results, selection, scroll and semantic search intact.
    const wrap = state.view === 'search' && $('.saved-searches')
    if (wrap) renderSavedRows(wrap, previous)
  } else if (state.view === 'collections') {
    if (openId) { state.customCollection = openId; state.collection = null }
    if (!state.collection) render()
  }
})
function canSaveSearch() {
  if (state.matchMode !== 'all') return false
  return !!state.group || !!state.query.trim() || (!state.semantic && state.kinds.size > 0)
}
function currentPreset() {
  return { query: state.query, kinds: [...state.kinds], sort: state.sort, semantic: state.semantic, group: state.group, scope: collectionScope(state) }
}
let openedSavedSearch = null
function forgetSavedSearch() {
  openedSavedSearch = null
  clearSavedHealth($('#saved-health'))
}

function usePreset(preset, type, redraw = render) {
  const fields = presetFields(preset, type)
  const { query, kinds, sort, semantic } = fields
  const scope = type === 'collection' ? fields.scope : null
  if (!hasPresetConditions(fields)) { toast(semantic ? T.search_save_empty : T.preset_conditions); return }
  if (semantic && !semReady()) { toast(T.sem_unavailable, { label: T.state_action_settings, run: () => go('settings') }); return }
  historyResults.begin()
  openedSavedSearch = type === 'saved' ? preset : null
  state.resultTag = scope?.resultTag ?? ''
  state.resultTime = scope?.resultTime ?? null
  state.resultParent = scope?.resultParent ?? null
  state.resultType = scope?.resultType ?? 'all'
  state.matchMode = scope?.matchMode ?? 'all'
  state.matchCase = scope?.matchCase ?? false
  state.wholeWord = scope?.wholeWord ?? false
  state.group = fields.group
  state.query = query; state.kinds = new Set(kinds); state.sort = sort; state.semantic = semantic
  state.collection = null; state.customCollection = null; state.view = 'search'; movePill(); redraw()
  return true
}

async function runSavedSearch(preset) {
  if (!usePreset(preset, 'saved')) return
  // Preserve the search even if the local settings file cannot be written.
  try { await presets.saved(api.recordSavedSearchUse(preset)) }
  catch { toast(T.saved_search_usage_error) }
}
function openQueryBuilder(opener, saved, source = saved || currentPreset()) {
  const fields = { kinds: [...source.kinds], sort: source.sort, semantic: false }
  showQueryBuilder({
    opener, saved, query: source.query,
    preview: query => api.search({ ...keywordRequest(query, 1), kinds: fields.kinds }),
    async save(query, name) {
      if (saved && !state.savedSearches.some(row => sameSearchRule(row, saved))) throw new Error(T.saved_search_copy_conflict)
      const next = presetInput({ ...fields, id: saved?.id, name, query }, 'search')
      try {
        if (await presets.saved(api.saveSavedSearch(next)) === 'duplicate') throw new Error(T.saved_search_duplicate)
      } catch (error) {
        const reason = error?.message ?? error
        throw new Error(reason === 'saved_search_limit' ? T.saved_search_limit :
          reason === T.saved_search_duplicate ? reason : T.action_error)
      }
      toast(T.search_saved)
      return state.savedSearches.find(row => row.id === next.id) || next
    },
    apply(query, updated) {
      if (updated) usePreset(updated, 'saved')
      else usePreset({ ...fields, query })
    },
  })
}
function presetDialog(type, existing = null, renameOnly = false) {
  const collection = type === 'collection' || (!existing && !!state.group)
  const expected = state.userCollections
  // A new keyword collection must not inherit a previous meaning query.
  const fields = existing ? presetFields(existing, type) : (collection && state.semantic ? {} : currentPreset())
  const initial = existing && collection && !renameOnly ? editCollectionFields(fields) : fields
  const meaning = !collection && initial.semantic
  const chooseDestination = !existing && !collection && !meaning
  const title = renameOnly ? T.file_rule_rename : collection ? (existing ? T.collection_edit_title : T.collection_new_title)
    : (existing ? T.search_edit_title : T.search_save_title)
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="preset-title"><form class="modal-card preset-dialog">
    <h3 id="preset-title">${title}</h3>
    <label class="field"><span>${collection ? T.collection_name : T.search_save_name}</span><input id="preset-name" class="tagin" required maxlength="120" placeholder="${esc(collection ? T.collection_name_ph : T.search_save_ph)}" value="${esc(existing?.name || '')}" /></label>
    ${chooseDestination ? `<label class="field"><span>${T.preset_destination}</span><select id="preset-destination" class="tagin">
      <option value="search">${T.saved_searches_title}</option><option value="collection">${T.col_title} · ${T.collection_custom}</option>
    </select></label>` : ''}
    ${renameOnly ? '' : `<label class="field"><span>${meaning ? T.sem_btn : T.collection_rule}</span><input id="preset-query" class="tagin" ${meaning ? 'required' : ''} maxlength="2000" placeholder="${esc(meaning ? T.sem_ph : T.search_ph)}" value="${esc(initial.query || '')}" /></label>
    <fieldset class="preset-kinds"><legend>${T.aria_filter}</legend><div>${KINDS.map(k =>
      `<label><input type="checkbox" name="kind" value="${k}" ${initial.kinds?.includes(k) ? 'checked' : ''}>${T.kind[k]}</label>`
    ).join('')}</div></fieldset>
    ${meaning ? '' : `<label class="field"><span>${T.aria_sort}</span><select id="preset-sort" class="tagin">${Object.entries(T.sort).map(([k, label]) =>
      `<option value="${k}" ${initial.sort === k ? 'selected' : ''}>${label}</option>`
    ).join('')}</select></label>`}
    ${collection || chooseDestination ? `<fieldset class="condition-editor" hidden></fieldset><section class="collection-preview" aria-labelledby="preview-title" hidden>
      <strong id="preview-title">${T.collection_preview_title}</strong>
      <span class="preview-status" id="preview-status" role="status" aria-live="polite" aria-atomic="true"></span>
      <ol class="preview-samples"></ol>
      <button type="button" class="btn small" hidden>${T.retry}</button>
    </section>` : ''}`}
    <div class="preset-error" role="alert"></div>
    <div class="modal-acts"><button type="button" class="btn" data-a="cancel">${T.cancel}</button><span class="grow"></span>${existing && !renameOnly ? `<button type="button" class="btn danger" data-a="delete">${collection ? T.collection_delete : T.saved_search_delete}</button>` : ''}<button type="submit" class="btn primary">${collection ? T.collection_save : T.search_save_confirm}</button></div>
  </form></div>`)
  const opener = document.activeElement
  document.body.append(modal)
  const form = $('form', modal)
  // Let the localized alert explain empty names, including whitespace.
  if (collection || chooseDestination) form.noValidate = true
  const error = $('.preset-error', modal)
  const queryInput = $('#preset-query', modal)
  const destination = $('#preset-destination', modal)
  const isCollection = () => collection || destination?.value === 'collection'
  const editorRoot = !renameOnly && (collection || chooseDestination) ? $('.condition-editor', modal) : null
  const editor = editorRoot && conditionEditor(editorRoot, initial.group, updatePreview)
  const readRule = () => ({
    ...(editor && isCollection() ? editor.read() : {}),
    ...(isCollection() && initial.scope ? { scope: structuredClone(initial.scope) } : {}),
    query: queryInput.value.trim(),
    kinds: [...form.querySelectorAll('input[name="kind"]:checked')].map(input => input.value),
    sort: $('#preset-sort', modal)?.value || initial.sort,
    semantic: meaning,
  })
  const preview = !renameOnly && (collection || chooseDestination)
    ? collectionPreview($('.collection-preview', modal), request => api.search(request)) : null
  function updatePreview(event) {
    error.textContent = ''
    if (!preview) return
    editorRoot.hidden = !isCollection()
    const rule = isCollection() && !event?.isComposing ? readRule() : null
    const issue = rule ? collectionRuleError(rule, syntaxIssueText) : ''
    queryInput.ariaInvalid = issue && rule?.query ? 'true' : 'false'
    if (rule) queryInput.setAttribute?.('aria-describedby', 'preview-status')
    else queryInput.removeAttribute?.('aria-describedby')
    preview.update(rule, issue)
  }
  const close = () => {
    preview?.cancel()
    modal.remove()
    if (opener?.isConnected) opener.focus()
    else if (state.view === 'search') $('#q')?.focus()
    else ($('#edit-collection') || $('#new-collection'))?.focus()
  }
  $('[data-a="cancel"]', modal).onclick = close
  const remove = $('[data-a="delete"]', modal)
  const submit = $('[type="submit"]', modal)
  if (remove) armed(remove, T.preset_confirm_delete, async () => {
    let message = T.collection_deleted
    if (collection) {
      try { await deleteSmartCollection(existing, expected) }
      catch (reason) { error.textContent = await collectionError(reason); return }
    }
    else message = await deleteSavedSearch(existing)
    close(); toast(message)
  })
  form.onsubmit = async e => {
    e.preventDefault()
    if (submit.disabled || remove?.disabled) return
    const nameInput = $('#preset-name', modal)
    let name = nameInput.value.trim()
    const rule = renameOnly ? existing : readRule()
    const asCollection = isCollection()
    if (!name) {
      error.textContent = T.preset_name_required
      return nameInput.focus()
    }
    if (asCollection) {
      try { name = smartCollectionName(state.userCollections, name, existing?.id) }
      catch (reason) {
        error.textContent = await collectionError(reason)
        return nameInput.focus()
      }
    }
    const issue = renameOnly ? '' : asCollection ? collectionRuleError(rule, syntaxIssueText)
      : hasPresetConditions(rule) ? '' : meaning ? T.search_save_empty : T.preset_conditions
    if (issue) {
      error.textContent = issue
      if (!asCollection || !editor?.focusIssue()) queryInput.focus()
      return
    }
    submit.disabled = true
    if (remove) remove.disabled = true
    try {
      const next = renameOnly ? { ...existing, name }
        : presetInput({ id: existing?.id, name, ...rule }, asCollection ? 'collection' : 'search')
      if (asCollection) await presets.collections(api.saveUserCollection(next, existing ? expected : state.userCollections), next.id)
      else if (await presets.saved(api.saveSavedSearch(next)) === 'duplicate') {
        error.textContent = T.saved_search_duplicate
        return
      }
      close()
      toast(renameOnly ? T.file_rule_renamed : asCollection ? T.collection_saved : T.search_saved, asCollection && !collection
        ? { label: T.collection_open, run: () => openUserCollection(next.id) } : undefined)
    } catch (reason) {
      error.textContent = asCollection ? await collectionError(reason)
        : (reason?.message ?? reason) === 'saved_search_limit' ? T.saved_search_limit : T.action_error
    } finally {
      submit.disabled = false
      if (remove) remove.disabled = false
    }
  }
  form.oninput = updatePreview
  form.onchange = updatePreview
  if (queryInput) queryInput.oncompositionend = updatePreview
  updatePreview()
  trapFocus(modal, close, '#preset-name')
}
// The dialog or row can still be mounted when a different window commits
// an edit. Compare the confirmed rule under the store's write lock.
async function deleteSavedSearch(preset) {
  try {
    await presets.saved(api.deleteSavedSearch(preset.id, preset))
    return T.saved_search_deleted
  } catch (error) {
    if ((error?.message ?? error) !== 'saved_search_changed') throw error
    try { await presets.refresh({ kind: 'saved_searches' }) }
    catch { return T.saved_search_delete_refresh_failed }
    return T.saved_search_delete_conflict
  }
}

async function duplicateSavedSearch(preset, button) {
  if (button.disabled) return
  button.disabled = true
  try {
    const pending = api.duplicateSavedSearch(preset)
    const status = await presets.saved(pending)
    // Read the name from this append, even if a newer list is now visible.
    toast(status === 'saved'
      ? T.saved_search_copy_success((await pending).searches.at(-1).name)
      : T.saved_search_copy_conflict)
  } catch (reason) {
    toast((reason?.message ?? reason) === 'saved_search_limit' ? T.saved_search_limit : T.saved_search_copy_error)
  } finally {
    button.disabled = false
  }
}

async function moveSavedSearch(preset, delta) {
  const rows = orderedSavedSearches(state.savedSearches)
  const index = rows.findIndex(row => row.id === preset.id)
  const neighbor = rows[index + delta]
  if (index < 0 || !preset.pinned || !neighbor?.pinned) return
  try {
    const status = await presets.saved(api.moveSavedSearchPin(preset, neighbor))
    toast(status === 'moved'
      ? T.saved_search_move_success(orderedSavedSearches(state.savedSearches).findIndex(row => row.id === preset.id) + 1)
      : T.saved_search_move_conflict)
  } catch {
    toast(T.saved_search_move_error)
  }
}

// Bind each rendered row once. Unchanged rows keep an equivalent preset,
// and removed rows can be collected without rebuilding a lookup table.
const savedByRow = new WeakMap()
const savedSearchDisplay = new WeakMap()
// A refresh can detach the target of a queued click or delete confirmation.
function currentSavedSearch(item) {
  return item?.isConnected ? savedByRow.get(item) : null
}
const nextLocalMidnight = now => new Date(now).setHours(24, 0, 0, 0)
function syncSavedSearchDay() {
  if (state.view !== 'search' || document.hidden) return
  searchTimeline?.syncDay()
  const wrap = $('.saved-searches')
  if (!wrap?.isConnected) return
  clearTimeout(savedSearchMidnight)
  // The webview can sleep through midnight, or mount after the date changed.
  const next = nextLocalMidnight(Date.now())
  if (savedSearchDisplay.get(wrap)?.midnight !== next) renderSavedRows(wrap, state.savedSearches)
  savedSearchMidnight = setTimeout(syncSavedSearchDay, Math.max(0, next - Date.now()))
}
addEventListener('focus', syncSavedSearchDay)
addEventListener('visibilitychange', syncSavedSearchDay)
function renderSavedRows(wrap, previous) {
  const list = $('.saved-search-list', wrap)
  const order = state.savedSearchOrder
  const pinnedFirst = orderedSavedSearches(state.savedSearches)
  const shortcuts = savedSearchShortcuts(pinnedFirst)
  const ordered = order === 'original' ? pinnedFirst : orderedSavedSearches(state.savedSearches, order)
  const now = Date.now()
  const filters = {
    name: state.savedSearchNameFilter, query: state.savedSearchQueryFilter, pinnedOnly: state.savedSearchPinnedOnly,
    usage: state.savedSearchUsageFilter, lastUsed: state.savedSearchLastUsedFilter,
  }
  const rows = filterSavedSearches(ordered, filters, now)
  // Each group previews its options with every other filter still applied.
  const usageCounts = savedSearchUsageCounts(filterSavedSearches(ordered, { ...filters, usage: 'all' }, now))
  const lastUsedCounts = savedSearchLastUsedCounts(filterSavedSearches(ordered, { ...filters, lastUsed: 'all' }, now), now)
  const pinnedCount = pinnedFirst.filter(row => row.pinned === true).length
  // Reapplying a time filter at the new instant can produce a different
  // list even when the saved data hasn't changed. Diff the actual display.
  const display = savedSearchDisplay.get(wrap)
  const previousRows = previous ? display.rows : []
  display.rows = rows
  display.midnight = nextLocalMidnight(now)
  const count = $('#saved-search-count', wrap)
  if (count) count.textContent = T.saved_search_count(rows.length, state.savedSearches.length)
  const usageCount = $('#saved-search-usage-counts', wrap)
  if (usageCount) usageCount.textContent = T.saved_search_usage_counts(usageCounts)
  $('#saved-search-last-used-counts', wrap).textContent = T.saved_search_last_used_counts(lastUsedCounts)
  const visiblePins = rows.filter(row => row.pinned === true).length
  $('#saved-search-pin-visible', wrap).textContent = T.saved_search_pin_visible(rows.length - visiblePins)
  $('#saved-search-unpin-visible', wrap).textContent = T.saved_search_unpin_visible(visiblePins)
  syncNavShortcuts(shortcuts.length)
  const dates = new Intl.DateTimeFormat(LANG, { dateStyle: 'short', timeStyle: 'short' })
  // A delayed peer notification can repeat the snapshot we just saved.
  // Keep feedback in that case. Explicit filter/sort changes omit previous.
  if (!previous || previous.length !== state.savedSearches.length ||
      rows.length !== previousRows.length || rows.some((row, i) => !sameSavedRow(row, previousRows[i]))) {
    syncSavedSearchActions(wrap)
  }
  const html = (s, index) => {
    const { attrs, hint } = savedSearchKeycap(shortcuts.indexOf(s) + 1)
    const summary = esc(presetSummary(s))
    const { lastUsedAt, useCount } = savedSearchUsage(s)
    const usage = esc(lastUsedAt
      ? T.saved_search_usage(fmt(useCount), dates.format(lastUsedAt))
      : T.saved_search_unused)
    const pinIndex = pinnedFirst.indexOf(s)
    const move = order === 'original' && s.pinned === true ? `
      <button class="saved-act saved-move" data-a="move-up" ${pinIndex === 0 ? 'disabled' : ''} aria-label="${esc(T.saved_search_move_up)}" title="${esc(T.saved_search_move_up)}">↑</button>
      <button class="saved-act saved-move" data-a="move-down" ${pinIndex === pinnedCount - 1 ? 'disabled' : ''} aria-label="${esc(T.saved_search_move_down)}" title="${esc(T.saved_search_move_down)}">↓</button>` : ''
    return `<div class="saved-item" data-id="${esc(s.id)}">
      <button class="saved-main" data-a="run"${attrs || ` title="${esc(T.saved_search_run)}"`}><span class="saved-title"><b>${s.pinned === true ? esc(T.quick_pinned) + ' · ' : ''}${esc(s.name)}</b>${hint}</span><code title="${summary}">${summary}</code><small title="${usage}">${usage}</small></button>
      ${move}
      <button class="saved-act" data-a="edit" aria-haspopup="dialog" aria-label="${esc(T.saved_search_edit)} · ${esc(s.name)}">${T.saved_search_edit}</button>
      <button class="saved-act" data-a="duplicate" aria-label="${esc(T.saved_search_copy)} · ${esc(s.name)}">${T.saved_search_copy}</button>
      <button class="saved-act danger" data-a="delete" aria-label="${esc(T.saved_search_delete)} · ${esc(s.name)}">${T.saved_search_delete}</button>
    </div>`
  }
  const bind = (button, index) => {
    const item = button.closest('.saved-item')
    savedByRow.set(item, rows[index])
    armed(button, T.preset_confirm_delete, async () => {
      const preset = currentSavedSearch(item)
      if (!preset) return
      toast(await deleteSavedSearch(preset))
    })
  }
  // A change to the pin group can renumber otherwise untouched rows in any sort.
  const resetPins = !previous || previous.filter(s => s.pinned === true).length !== pinnedCount
  const empty = state.savedSearches.length ? T.saved_searches_no_matches : T.saved_searches_empty
  updateSavedRows(list, resetPins ? [] : previousRows, rows, html, bind, `<div class="saved-empty">${empty}</div>`)
}
function savedSearchMarkdown(rows) {
  return rows.map(row => {
    const pin = row.pinned === true ? T.quick_pinned + ' · ' : ''
    const runs = T.saved_search_runs(savedSearchUsage(row).useCount)
    return `- ${pin}${markdownListField(row.name)} — ${markdownListField(presetSummary(row))} · ${runs}`
  }).join('\n')
}
// Keep all saved-search batches mutually exclusive across panel replacements.
let savedSearchBatch = null
// A late clipboard response must not replace newer filter or transfer feedback.
let savedSearchTransferRevision = 0
function syncSavedSearchActions(wrap, message = '') {
  savedSearchTransferRevision++
  const busy = !!savedSearchBatch
  for (const action of ['pin-visible', 'unpin-visible', 'copy-markdown', 'export-visible', 'import']) {
    $('#saved-search-' + action, wrap).disabled = busy
  }
  const display = savedSearchDisplay.get(wrap)
  // Even two filters with the same count can select different searches.
  display.cancelDelete()
  display.resetDelete()
  $('#saved-search-export', wrap).disabled = busy || !state.savedSearches.length
  if (savedSearchBatch === 'import') message = T.saved_search_importing
  if (savedSearchBatch === 'pins') message = T.saved_search_pins_pending
  if (savedSearchBatch === 'delete') message = T.saved_search_delete_pending
  const status = $('#saved-search-transfer-status', wrap)
  if (status.textContent !== message) status.textContent = message
}
async function runSavedSearchBatch(wrap, kind, run) {
  if (savedSearchBatch) return
  savedSearchBatch = kind
  syncSavedSearchActions(wrap)
  let message
  try { message = await run() }
  catch {
    if (kind === 'import') message = T.saved_search_import_read_failed
    if (kind === 'pins') message = T.saved_search_pins_error
    if (kind === 'delete') message = T.saved_search_delete_error
  }
  finally {
    savedSearchBatch = null
    const current = wrap.isConnected ? wrap : $('.saved-searches')
    if (current) syncSavedSearchActions(current, message)
    else toast(message)
  }
}
function deleteVisibleSavedSearches(wrap, confirmation) {
  if (!confirmation?.rows.length) return
  const { rows, armedAt } = confirmation
  // After wake-up, a click can arrive before the day or confirmation timers.
  const now = Date.now()
  const lastUsed = state.savedSearchLastUsedFilter
  if (lastUsed !== 'all' && filterSavedSearches(rows, { lastUsed }, now).length !== rows.length) {
    renderSavedRows(wrap, state.savedSearches)
    return
  }
  if (now < armedAt || now - armedAt >= ARM_TIMEOUT_MS) return
  return runSavedSearchBatch(wrap, 'delete', async () => {
    const result = await presets.savedBatch(api.deleteSavedSearches(rows))
    if (!result.deleted) return T.saved_search_delete_batch_conflict
    const summary = T.saved_search_deleted_count(result.deleted)
    return result.refreshFailed ? summary + ' ' + T.saved_search_pins_refresh_failed : summary
  })
}
function pinVisibleSavedSearches(wrap, rows, pinned) {
  const targets = rows.filter(row => (row.pinned === true) !== pinned)
  if (!rows.length) return syncSavedSearchActions(wrap, T.saved_search_pins_empty)
  if (!targets.length) {
    return syncSavedSearchActions(wrap, pinned ? T.saved_search_all_pinned : T.saved_search_none_pinned)
  }
  return runSavedSearchBatch(wrap, 'pins', async () => {
    const result = await presets.savedBatch(api.setSavedSearchPins(targets, pinned))
    if (result.status !== 'saved') return T.saved_search_pins_conflict
    const summary = pinned ? T.saved_search_pinned_count(targets.length) : T.saved_search_unpinned_count(targets.length)
    return result.refreshFailed ? summary + ' ' + T.saved_search_pins_refresh_failed : summary
  })
}
async function copySavedSearchMarkdown(wrap, rows) {
  if (savedSearchBatch) return
  const revision = ++savedSearchTransferRevision
  const status = $('#saved-search-transfer-status', wrap)
  status.textContent = rows.length ? '' : T.saved_search_markdown_empty
  if (!rows.length) return
  let message
  try {
    await navigator.clipboard.writeText(savedSearchMarkdown(rows))
    message = T.saved_search_markdown_copied(rows.length)
  } catch { message = T.file_list_copy_failed }
  if (status.isConnected && revision === savedSearchTransferRevision) status.textContent = message
}
function exportSavedSearches(wrap, rows, filename) {
  if (savedSearchBatch) return
  savedSearchTransferRevision++
  const status = $('#saved-search-transfer-status', wrap)
  if (!rows.length) {
    status.textContent = T.saved_search_export_empty
    return
  }
  try {
    downloadFile(savedSearchExport(rows), 'application/json;charset=utf-8', filename)
    status.textContent = T.saved_search_exported(rows.length)
  } catch { status.textContent = T.saved_search_export_failed }
}
async function readTransferFile(file) {
  return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
}
async function importSavedSearches(file) {
  const text = await readTransferFile(file)
  const parsed = parseSavedSearchImport(text)
  if (parsed.error === 'invalid_json') return T.saved_search_import_invalid_json
  if (parsed.error === 'invalid_format') return T.saved_search_import_invalid_format
  try {
    const result = await presets.savedBatch(api.importSavedSearches(parsed.searches))
    const summary = T.saved_search_import_result(result.added, parsed.invalid + result.invalid, result.overLimit)
    return result.refreshFailed ? summary + ' ' + T.saved_search_import_refresh_failed : summary
  } catch { return T.saved_search_import_save_failed }
}
function savedSearchesView() {
  const wrap = h(`<section class="saved-searches" aria-label="${esc(T.saved_searches_title)}">
    <div class="saved-search-header">
      <span class="section-title">${T.saved_searches_title}</span>
      <label class="saved-search-filter"><span class="sr-only">${T.saved_search_filter}</span><input id="saved-search-filter" type="search" aria-label="${esc(T.saved_search_filter)}" placeholder="${esc(T.saved_search_filter_ph)}"></label>
      <label class="saved-search-filter"><span class="sr-only">${T.saved_search_query_filter}</span><input id="saved-search-query-filter" type="search" aria-label="${esc(T.saved_search_query_filter)}" placeholder="${esc(T.saved_search_query_filter_ph)}"></label>
      <label class="saved-search-pin-filter"><input id="saved-search-pinned" type="checkbox">${T.saved_search_pinned_only}</label>
      <label class="saved-search-usage-filter"><span class="sr-only">${T.saved_search_usage_filter}</span><select id="saved-search-usage" aria-label="${esc(T.saved_search_usage_filter)}"><option value="all">${T.saved_search_usage_all}</option><option value="unused">${T.saved_search_usage_unused}</option><option value="light">${T.saved_search_usage_light}</option><option value="frequent">${T.saved_search_usage_frequent}</option></select></label>
      <label class="saved-search-usage-filter"><span class="sr-only">${T.saved_search_last_used_filter}</span>
        <select id="saved-search-last-used" aria-label="${esc(T.saved_search_last_used_filter)}" aria-describedby="saved-search-last-used-counts">
          <option value="all">${T.saved_search_last_used_all}</option>
          <option value="today">${T.saved_search_last_used_today}</option>
          <option value="week">${T.saved_search_last_used_week}</option>
          <option value="month">${T.saved_search_last_used_month}</option>
          <option value="never">${T.saved_search_last_used_never}</option>
        </select>
      </label>
      <span id="saved-search-count" role="status" aria-live="polite" aria-atomic="true"></span>
      <span id="saved-search-usage-counts" role="status" aria-live="polite" aria-atomic="true"></span>
      <span id="saved-search-last-used-counts" role="status" aria-live="polite" aria-atomic="true"></span>
      <button class="btn small" type="button" id="saved-search-clear" disabled>${T.saved_search_filter_clear}</button>
      <select id="saved-search-order" aria-label="${esc(T.saved_search_order)}">
        <option value="original">${T.saved_search_order_original}</option>
        <option value="recent">${T.saved_search_order_recent}</option>
        <option value="most">${T.saved_search_order_most}</option>
      </select>
      <button class="btn small" type="button" id="saved-search-pin-visible" aria-describedby="saved-search-transfer-status"></button>
      <button class="btn small" type="button" id="saved-search-unpin-visible" aria-describedby="saved-search-transfer-status"></button>
      <button class="btn small" type="button" id="saved-search-copy-markdown" aria-describedby="saved-search-transfer-status">${T.saved_search_copy_markdown}</button>
      <button class="btn small" type="button" id="saved-search-export-visible" aria-describedby="saved-search-transfer-hint saved-search-transfer-status">${T.saved_search_export_visible}</button>
      <button class="btn small" type="button" id="saved-search-export" aria-describedby="saved-search-transfer-hint saved-search-transfer-status">${T.saved_search_export}</button>
      <button class="btn small" type="button" id="saved-search-import" aria-describedby="saved-search-transfer-hint saved-search-transfer-status">${T.saved_search_import}</button>
      <button class="btn small danger" type="button" id="saved-search-delete-visible" aria-describedby="saved-search-transfer-status"></button>
      <input type="file" id="saved-search-import-file" accept=".json,application/json" hidden>
      <span id="saved-search-transfer-hint">${T.saved_search_transfer_hint}</span>
    </div>
    <div id="saved-search-transfer-status" role="status" aria-live="polite" aria-atomic="true"></div>
    <div class="saved-search-list"></div>
  </section>`)
  const order = $('#saved-search-order', wrap)
  const nameFilter = $('#saved-search-filter', wrap)
  const queryFilter = $('#saved-search-query-filter', wrap)
  const pinned = $('#saved-search-pinned', wrap)
  const usage = $('#saved-search-usage', wrap)
  const lastUsed = $('#saved-search-last-used', wrap)
  const clear = $('#saved-search-clear', wrap)
  const remove = $('#saved-search-delete-visible', wrap)
  const display = { rows: [] }
  savedSearchDisplay.set(wrap, display)
  let confirmation
  remove.onkeydown = e => {
    // Holding Enter can generate multiple button clicks from a single press.
    if (e.key === 'Enter' && e.repeat) e.preventDefault()
  }
  display.resetDelete = () => {
    confirmation = null
    remove.textContent = T.saved_search_delete_visible(display.rows.length)
    remove.disabled = !!savedSearchBatch || !display.rows.length
  }
  display.cancelDelete = armed(remove, () => T.saved_search_delete_confirm(display.rows.length),
    () => deleteVisibleSavedSearches(wrap, confirmation), '', () => {
      // Keep the first click's selection and discard feedback from older actions.
      confirmation = { rows: display.rows, armedAt: Date.now() }
      savedSearchTransferRevision++
      $('#saved-search-transfer-status', wrap).textContent = ''
    }, display.resetDelete)
  order.value = state.savedSearchOrder
  nameFilter.value = state.savedSearchNameFilter
  queryFilter.value = state.savedSearchQueryFilter
  pinned.checked = state.savedSearchPinnedOnly
  usage.value = state.savedSearchUsageFilter
  lastUsed.value = state.savedSearchLastUsedFilter
  const refreshFilter = () => {
    state.savedSearchNameFilter = nameFilter.value
    state.savedSearchQueryFilter = queryFilter.value
    state.savedSearchPinnedOnly = pinned.checked
    state.savedSearchUsageFilter = usage.value
    state.savedSearchLastUsedFilter = lastUsed.value
    clear.disabled = !nameFilter.value.trim() && !queryFilter.value.trim() && !pinned.checked &&
      usage.value === 'all' && lastUsed.value === 'all'
    renderSavedRows(wrap)
  }
  nameFilter.oninput = refreshFilter
  queryFilter.oninput = refreshFilter
  pinned.onchange = refreshFilter
  usage.onchange = refreshFilter
  lastUsed.onchange = refreshFilter
  clear.onclick = () => {
    nameFilter.value = ''
    queryFilter.value = ''
    pinned.checked = false
    usage.value = 'all'
    lastUsed.value = 'all'
    refreshFilter()
    nameFilter.focus()
  }
  order.onchange = () => {
    state.savedSearchOrder = order.value
    renderSavedRows(wrap)
  }
  // Read the latest rendered matches at click time, including offscreen rows.
  // A queued action must not use a detached panel or an earlier filter.
  const onVisibleRows = (action, run) => {
    const button = $('#saved-search-' + action, wrap)
    button.onclick = () => {
      if (!button.isConnected || button.disabled) return
      return run(savedSearchDisplay.get(wrap).rows)
    }
  }
  onVisibleRows('pin-visible', rows => pinVisibleSavedSearches(wrap, rows, true))
  onVisibleRows('unpin-visible', rows => pinVisibleSavedSearches(wrap, rows, false))
  onVisibleRows('copy-markdown', rows => copySavedSearchMarkdown(wrap, rows))
  onVisibleRows('export-visible', rows => exportSavedSearches(wrap, rows, 'lumen-saved-searches-visible.json'))
  const exportButton = $('#saved-search-export', wrap)
  const importButton = $('#saved-search-import', wrap)
  const picker = $('#saved-search-import-file', wrap)
  exportButton.onclick = () => {
    if (exportButton.disabled || !state.savedSearches.length) return
    exportSavedSearches(wrap, state.savedSearches, 'lumen-saved-searches.json')
  }
  importButton.onclick = () => { if (!importButton.disabled) picker.click() }
  picker.onchange = () => {
    const file = picker.files[0]
    picker.value = ''
    if (file) return runSavedSearchBatch(wrap, 'import', () => importSavedSearches(file))
  }
  const list = $('.saved-search-list', wrap)
  refreshFilter()
  list.onclick = async e => {
    const button = e.target.closest('[data-a]')
    const action = button?.dataset.a
    const preset = currentSavedSearch(e.target.closest('.saved-item'))
    if (!preset) {
      if (action === 'duplicate') toast(T.saved_search_copy_conflict)
      return
    }
    if (action === 'move-up' || action === 'move-down') await moveSavedSearch(preset, action === 'move-up' ? -1 : 1)
    else if (action === 'run') await runSavedSearch(preset)
    else if (action === 'edit' && !preset.semantic && isExpression(preset.query)) openQueryBuilder(button, preset)
    else if (action === 'edit') presetDialog('search', preset)
    else if (action === 'duplicate') await duplicateSavedSearch(preset, button)
  }
  return wrap
}
const searchHistoryByRow = new WeakMap()
// Keep automatic recordings, edits and cross-window notifications in order.
// A stale confirmation refreshes the list instead of deleting a newer pin.
let historyPending = Promise.resolve(), historyApplied = false
function applySearchHistory(operation, fallback) {
  const pending = historyPending.then(async () => {
    let rows, conflict
    try { rows = await operation() }
    catch (reason) {
      if ((reason?.message ?? reason) !== 'search_history_changed') throw reason
      conflict = reason
      rows = await api.searchHistory()
    }
    historyApplied = true
    state.searchHistory = normalizeSearchHistory(rows)
    renderSearchHistory($('.search-history-list') || fallback)
    if (conflict) throw conflict
  })
  historyPending = pending.catch(() => {})
  return pending
}
function historyError(reason) {
  const code = reason?.message ?? reason
  if (code === 'search_history_changed') return T.search_history_changed
  if (code === 'invalid_history_name') return T.search_history_invalid_name
  return T.search_history_error
}
function focusHistory(list, entry, action) {
  const key = searchHistoryKey(entry)
  const item = [...list.querySelectorAll('.search-history-item')].find(node =>
    searchHistoryKey(searchHistoryByRow.get(node)) === key)
  const filter = $('.search-history-filter', list.parentElement)
  const button = item && $(`[data-a="${action}"]`, item)
  ;(button || (!filter.disabled && filter) || $('#q'))?.focus()
}
function renderSearchHistory(list) {
  if (!list) return
  const filter = $('.search-history-filter', list.parentElement)
  const empty = !state.searchHistory.length
  if (empty) filter.value = ''
  filter.disabled = empty
  const full = $('.search-history-full', list.parentElement)
  full.hidden = !(state.searchHistory.length === SEARCH_HISTORY_LIMIT && state.searchHistory.every(row => row.pinned))
  full.textContent = full.hidden ? '' : T.search_history_full(SEARCH_HISTORY_LIMIT)
  const items = visibleSearchHistory(state.searchHistory, filter.value)
  list.innerHTML = items.length ? items.map((entry, i) => {
    const summary = presetSummary(entry)
    const label = entry.name || entry.query || T.search_history_type_only
    const description = entry.name ? label + ' · ' + summary : summary
    const pin = entry.pinned ? T.search_history_unpin : T.search_history_pin
    const name = entry.name ? T.search_history_rename : T.search_history_name
    return `<div class="search-history-item" data-i="${i}">
      <button class="history-main" data-a="run" title="${esc(T.search_history_run)}"><b>${esc(label)}</b><code title="${esc(summary)}">${esc(summary)}</code></button>
      <button class="saved-act" data-a="pin" aria-pressed="${!!entry.pinned}" aria-label="${esc(pin + ' · ' + description)}">${pin}</button>
      <button class="saved-act" data-a="name" aria-haspopup="dialog" aria-label="${esc(name + ' · ' + description)}">${name}</button>
      <button class="saved-act danger" data-a="delete" ${entry.pinned ? 'aria-haspopup="dialog"' : ''} aria-label="${esc(T.search_history_delete + ' · ' + description)}">${T.search_history_delete}</button>
    </div>`
  }).join('') : `<div class="saved-empty" role="status">${empty ? T.search_history_empty : T.search_history_no_matches}</div>`
  list.querySelectorAll('.search-history-item').forEach(item => searchHistoryByRow.set(item, items[Number(item.dataset.i)]))
  const clear = $('.search-history-clear', list.parentElement)
  if (clear) clear.disabled = empty
  renderSearchSuggestions()
}
function renderSearchSuggestions(onSelect = entry => usePreset(entry)) {
  const box = $('#search-suggestions'), q = $('#q')
  if (!box) return
  const show = !!q && document.activeElement === q && !q.value.trim() && state.searchHistory.length > 0 && !state.searchHistorySuggestionsDismissed
  box.hidden = !show
  if (!show) { box.innerHTML = ''; return }
  const items = visibleSearchHistory(state.searchHistory)
  box.innerHTML = `<div class="search-history-suggestions-title">${esc(T.search_history_suggestions)}</div><div class="search-history-suggestion-list" role="listbox">${items.map((entry, i) => {
    const label = entry.name || entry.query || T.search_history_type_only
    const title = entry.pinned ? T.search_history_pinned + ' · ' + label : label
    const summary = presetSummary(entry)
    return `<button type="button" class="search-history-suggestion" role="option" data-history-index="${i}" aria-label="${esc(T.search_history_run + ' · ' + title + ' · ' + summary)}"><b>${esc(title)}</b><code>${esc(summary)}</code></button>`
  }).join('')}</div>`
  box.onclick = e => {
    const button = e.target.closest('[data-history-index]')
    const entry = items[Number(button?.dataset.historyIndex)]
    if (entry) onSelect(entry)
  }
}
function dismissSearchHistorySuggestions(e, q = e.currentTarget) {
  const box = $('#search-suggestions')
  if (e.key !== 'Escape' || q?.value.trim() || box?.hidden !== false) return false
  e.preventDefault(); e.stopPropagation()
  state.searchHistorySuggestionsDismissed = true
  renderSearchSuggestions()
  return true
}
function historyDialog(list, action, entry = null) {
  const expected = state.searchHistory
  const naming = action === 'name'
  const title = naming ? (entry.name ? T.search_history_rename : T.search_history_name)
    : entry ? T.search_history_confirm_delete : T.search_history_confirm_clear(expected.length, expected.filter(row => row.pinned).length)
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="history-dialog-title">
    <form class="modal-card preset-dialog history-dialog" novalidate>
      <h3 id="history-dialog-title">${esc(title)}</h3>
      ${entry ? `<p>${esc([entry.name, presetSummary(entry)].filter(Boolean).join(' · '))}</p>` : ''}
      ${naming ? `<label class="field">${T.search_history_label}<input class="tagin" id="history-name" maxlength="120" required
        autocomplete="off" value="${esc(entry.name || '')}" aria-describedby="history-error"></label>` : ''}
      <div id="history-error" class="preset-error" role="alert"></div>
      <div class="modal-acts"><button type="button" class="btn" id="history-cancel">${T.cancel}</button>
        <button type="submit" class="btn ${naming ? 'primary' : 'danger'}" id="history-submit">${naming ? T.search_save_confirm : T.preset_confirm_delete}</button>
      </div>
    </form></div>`)
  document.body.append(modal)
  const input = naming ? $('#history-name', modal) : null
  const submit = $('#history-submit', modal), cancel = $('#history-cancel', modal)
  const error = $('#history-error', modal)
  const close = () => {
    if (submit.disabled) return
    release()
    modal.remove()
    if (!entry && state.searchHistory.length) $('.search-history-clear', list.parentElement).focus()
    else focusHistory(list, entry, action)
  }
  const release = trapFocus(modal, close, naming ? '#history-name' : '#history-cancel')
  cancel.onclick = close
  if (input) input.oninput = () => { error.textContent = '' }
  $('form', modal).onsubmit = async event => {
    event.preventDefault()
    if (submit.disabled) return
    const name = input?.value.trim()
    if (naming && !name) {
      error.textContent = T.preset_name_required
      return input.focus()
    }
    submit.disabled = cancel.disabled = true
    try {
      const operation = naming ? () => api.updateSearchHistory(entry, { name: searchHistoryName(name) })
        : entry ? () => api.deleteSearchHistory(entry) : () => api.clearSearchHistory(expected)
      await applySearchHistory(operation, list)
    } catch (reason) {
      submit.disabled = cancel.disabled = false
      if ((reason?.message ?? reason) === 'search_history_changed') {
        close()
        toast(T.search_history_changed)
      } else {
        error.textContent = historyError(reason)
        input?.focus()
      }
      return
    }
    submit.disabled = false
    close()
    toast(naming ? T.search_history_named : entry ? T.search_history_deleted : T.search_history_cleared)
  }
}
function searchHistoryView() {
  const wrap = h(`<section class="search-history" aria-label="${esc(T.search_history_title)}"><div class="section-title history-title"><span>${T.search_history_title}</span>
    <input class="search-history-filter" type="search" autocomplete="off" aria-label="${esc(T.search_history_filter)}" placeholder="${esc(T.search_history_filter)}" aria-controls="history-results">
    <button class="btn small search-history-clear" type="button">${T.search_history_clear}</button>
    <button class="btn small recent-files-trigger" type="button" aria-haspopup="dialog">${T.recent_files_title}</button>
    <button class="btn small favorites-trigger" type="button" aria-haspopup="dialog">${T.favorites_title}</button>
    </div><div class="saved-empty search-history-full" role="status" hidden></div>
    <div class="search-history-list" id="history-results"></div></section>`)
  const opener = $('.recent-files-trigger', wrap)
  opener.onclick = () => showFileList(opener)
  const favorites = $('.favorites-trigger', wrap)
  favorites.onclick = () => showFileList(favorites, true)
  const list = $('.search-history-list', wrap)
  const filter = $('.search-history-filter', wrap)
  filter.onkeydown = e => e.stopPropagation()
  filter.oninput = () => renderSearchHistory(list)
  renderSearchHistory(list)
  list.onclick = async e => {
    const item = e.target.closest('.search-history-item'); if (!item) return
    const entry = searchHistoryByRow.get(item)
    const button = e.target.closest('[data-a]')
    if (!entry || !button || button.disabled || item.isConnected === false) return
    const action = button.dataset.a
    try {
      if (action === 'run') usePreset(entry)
      else if (action === 'name' || (action === 'delete' && entry.pinned)) historyDialog(list, action, entry)
      else if (action === 'pin') {
        button.disabled = true
        await applySearchHistory(() => api.updateSearchHistory(entry, { pinned: !entry.pinned }), list)
        focusHistory(list, entry, action)
        toast(entry.pinned ? T.search_history_unpinned : T.search_history_pinned)
      }
      else if (action === 'delete') {
        button.disabled = true
        await applySearchHistory(() => api.deleteSearchHistory(entry), list)
        focusHistory(list, entry, action)
        toast(T.search_history_deleted)
      }
    } catch (reason) { toast(historyError(reason)) }
    finally { button.disabled = false }
  }
  $('.search-history-clear', wrap).onclick = async () => {
    const expected = state.searchHistory
    if (!expected.length) return
    if (expected.some(row => row.pinned)) return historyDialog(list, 'clear')
    try {
      await applySearchHistory(() => api.clearSearchHistory(expected), list)
      toast(T.search_history_cleared)
    } catch (reason) { toast(historyError(reason)) }
  }
  return wrap
}
// Keep file opens separate from the broader activity view (which also
// includes search hits and Finder reveals). Read on demand across windows.
function showFileList(opener, favorites = false, saved = null) {
  if (fileListDialog) return
  let order = favorites ? favoriteOrder() : 'recent'
  const errorMessage = favorites ? T.favorites_error : T.recent_files_error
  const removeLabel = favorites ? T.favorite_remove : T.recent_files_remove
  const filterLabel = esc(favorites ? T.file_list_filter : T.recent_files_search)
  const searchField = `<input class="tagin" type="search" id="file-list-filter" aria-label="${filterLabel}" placeholder="${filterLabel}"
    aria-controls="file-list-results" autocomplete="off" autocapitalize="off" spellcheck="false">`
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="recent-files-title" aria-describedby="recent-files-hint">
    <div class="modal-card recent-files-card">
      <div class="recent-files-head"><h3 id="recent-files-title">${favorites ? T.favorites_title : T.recent_files_title}</h3>
        <button class="btn small" id="recent-files-close">${T.share_close}</button></div>
      <p id="recent-files-hint">${favorites ? T.favorites_hint(FAVORITES_LIMIT) : T.recent_files_hint(RECENT_FILES_LIMIT)}</p>
      <div class="recent-files-filter">
        ${favorites ? searchField : `<div class="recent-files-query">${searchField}
          <button class="btn small" id="recent-files-clear-search" aria-label="${esc(T.aria_clear)}" title="${esc(T.aria_clear)}" aria-controls="file-list-filter file-list-results" hidden>${ICON.x}</button>
        </div>
        <select class="tagin" id="recent-files-scope" aria-label="${esc(T.recent_files_scope)}" aria-controls="file-list-results" aria-describedby="recent-files-extension-note">
          ${Object.entries(T.recent_files_scopes).map(([value, label]) => `<option value="${value}">${esc(label)}</option>`).join('')}
        </select>`}
        <span id="file-list-count" aria-live="polite" aria-atomic="true"></span>
      </div>
      ${favorites ? '' : `<div class="file-collections">
        <select class="tagin" id="recent-files-extension" aria-label="${esc(T.recent_files_extension)}" aria-controls="file-list-results" aria-describedby="recent-files-extension-note"></select>
        <select id="recent-files-availability" class="tagin" aria-label="${esc(T.recent_files_availability)}" aria-controls="file-list-results" aria-describedby="recent-files-availability-status recent-files-extension-note"></select>
        <select id="recent-files-name-frequency" class="tagin" aria-label="${esc(T.recent_files_name_frequency)}" title="${esc(T.recent_files_name_frequency_hint)}" aria-controls="file-list-results" aria-describedby="recent-files-name-note recent-files-extension-note"></select>
        <span id="recent-files-name-note" hidden>${T.recent_files_name_frequency_hint}</span>
        <select id="recent-files-name-length" class="tagin" aria-label="${esc(T.recent_files_name_length)}" aria-controls="file-list-results" aria-describedby="recent-files-length-note recent-files-extension-note"></select>
        <span id="recent-files-length-note">${esc(T.recent_files_name_length_hint)}</span>
        <select id="recent-files-name-initial" class="tagin" aria-label="${esc(T.recent_files_name_initial)}" aria-controls="file-list-results" aria-describedby="recent-files-initial-note recent-files-extension-note"></select>
        <span id="recent-files-initial-note">${esc(T.recent_files_name_initial_hint)}</span>
        <span id="recent-files-availability-status" aria-live="polite" aria-atomic="true"></span>
      </div>`}
      <div class="file-collections">
        <label for="file-list-collection">${T.col_title}</label>
        <button class="btn small" id="file-rule-save" aria-controls="file-rule-editor">${T.collection_save}</button>
        ${favorites ? '' : `<button class="btn small" id="recent-files-reset" aria-controls="file-list-results" hidden>${T.state_action_clear_filters}</button>
          <span id="recent-files-extension-note" hidden>${T.recent_files_extension_hint}</span>`}
      </div>
      <div class="file-collections">
        <select id="file-list-collection" class="tagin" aria-label="${esc(T.ins_kinds)}" aria-controls="file-list-results"></select>
        <select id="file-list-modified" class="tagin" aria-label="${esc(T.export_columns.modified)}" aria-controls="file-list-results" aria-describedby="file-collection-status"></select>
        <select id="file-list-size" class="tagin" aria-label="${esc(T.file_collections_size)}" aria-controls="file-list-results" aria-describedby="file-collection-status"></select>
        ${favorites ? '' : `<select id="recent-files-time" class="tagin" aria-label="${esc(T.recent_files_time_range)}" aria-controls="file-list-results" aria-describedby="file-collection-status"></select>
        <select id="recent-files-open-count" class="tagin" aria-label="${esc(T.recent_files_open_count)}" aria-controls="file-list-results" aria-describedby="file-collection-status"></select>
        <select id="recent-files-folder" class="tagin" aria-label="${esc(T.recent_files_folder)}" aria-controls="file-list-results" aria-describedby="recent-files-extension-note"></select>`}
        <span id="file-collection-status" aria-live="polite"></span>
      </div>
      <div class="favorites-tools" id="file-rule-actions" hidden>
        <strong id="file-rule-current"></strong>
        <button class="btn small" id="file-rule-duplicate">${T.collection_duplicate}</button>
        <button class="btn small" id="file-rule-rename" aria-controls="file-rule-editor">${T.file_rule_rename}</button>
        <button class="btn small danger" id="file-rule-delete">${T.collection_delete}</button>
      </div>
      <form class="favorites-tools" id="file-rule-editor" hidden>
        <input class="tagin" id="file-rule-name" aria-label="${esc(T.collection_name)}" placeholder="${esc(T.collection_name)}" autocomplete="off">
        <button type="submit" class="btn small primary">${T.search_save_confirm}</button>
        <button type="button" class="btn small" id="file-rule-cancel">${T.cancel}</button>
      </form>
      <span id="file-rule-feedback" aria-live="polite"></span>
      <button class="btn small" id="file-rule-undo" hidden>${T.collection_undo}</button>
      ${favorites ? `<div class="favorites-tools">
        <select id="favorites-group" class="tagin" aria-label="${esc(T.favorites_group_filter)}" aria-controls="file-list-results"></select>
        <button class="btn small" id="favorites-group-new" aria-controls="favorites-group-editor">${T.favorites_group_new}</button>
        <button class="btn small" id="favorites-group-rename" aria-controls="favorites-group-editor" hidden>${T.favorites_group_rename}</button>
        <button class="btn small danger" id="favorites-group-delete" hidden>${T.favorites_group_delete}</button>
        <div class="favorites-export">
          <button class="btn small" id="favorites-group-export" aria-describedby="favorites-group-transfer-hint" disabled>${T.favorites_group_export}</button>
          <button class="btn small" id="favorites-group-import" aria-describedby="favorites-group-transfer-hint">${T.favorites_group_import}</button>
          <input type="file" id="favorites-group-import-file" accept=".json,application/json" hidden>
        </div>
        <span id="favorites-group-transfer-hint">${T.favorites_group_transfer_hint}</span>
      </div>
      <form class="favorites-tools" id="favorites-group-editor" hidden>
        <input class="tagin" id="favorites-group-name" aria-label="${esc(T.favorites_group_name)}" placeholder="${esc(T.favorites_group_name)}" autocomplete="off">
        <button type="submit" class="btn small primary">${T.search_save_confirm}</button>
        <button type="button" class="btn small" id="favorites-group-cancel">${T.cancel}</button>
      </form>
      <div class="favorites-tools">
        <div class="recent-files-orders" role="group" aria-label="${esc(T.favorites_sort)}">
          <button class="btn small" data-order="added" aria-pressed="${order === 'added'}">${T.favorites_added_order}</button>
          <button class="btn small" data-order="name" aria-pressed="${order === 'name'}">${T.favorites_name_order}</button>
        </div>
        <span id="favorites-check-status" aria-live="polite" aria-atomic="true"></span>
        <button class="btn small danger" id="favorites-cleanup" aria-describedby="favorites-check-status" hidden>${T.favorites_cleanup}</button>
      </div>
      <div class="favorites-tools">
        <div class="favorites-export" role="group" aria-label="${esc(T.favorites_export)}">
          <button class="btn small" id="favorites-copy-markdown" disabled>${T.favorites_copy_markdown}</button>
          <button class="btn small" id="favorites-export-text" disabled>${T.favorites_export_text}</button>
        </div>
        <button class="btn small" id="favorites-import-toggle" aria-expanded="false" aria-controls="favorites-import-panel">${T.favorites_import}</button>
        <span id="favorites-export-status" aria-live="polite" aria-atomic="true"></span>
      </div>
      <div id="favorites-import-panel" hidden>
        <label for="favorites-import-text">${T.favorites_import_hint}</label>
        <textarea class="tagin" id="favorites-import-text" rows="3" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
        <div class="favorites-tools">
          <input type="file" id="favorites-import-file" accept=".txt,.md,.markdown,text/plain,text/markdown" hidden>
          <button class="btn small" id="favorites-import-choose">${T.favorites_import_choose}</button>
          <button class="btn small primary" id="favorites-import-apply">${T.favorites_import_apply}</button>
        </div>
      </div>` : `<div class="recent-files-tools">
        <div class="recent-files-orders" role="group" aria-label="${esc(T.aria_sort)}">
          <button class="btn small" data-order="recent" aria-pressed="true">${T.recent_files_recent}</button>
          <button class="btn small" data-order="frequent" aria-pressed="false">${T.recent_files_frequent}</button>
          <button class="btn small" data-order="name" aria-pressed="false">${T.recent_files_name}</button>
          <button class="btn small" data-order="size" aria-pressed="false">${T.recent_files_size}</button>
        </div>
        <button class="btn small" id="recent-files-group-date" aria-controls="file-list-results" aria-pressed="false" hidden>${T.recent_files_group_date}</button>
        <div class="recent-markdown-tools" role="group" aria-label="${esc(T.recent_files_markdown_group)}">
          <button class="btn small" id="recent-files-copy-markdown" aria-describedby="recent-files-copy-status" disabled>${T.file_list_copy_markdown}</button>
          <button class="btn small" id="recent-files-download-markdown" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_download_markdown}</button>
          <label><input type="checkbox" id="recent-files-markdown-details" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_markdown_details}</label>
        </div>
        <button class="btn small" id="recent-files-copy-json" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_copy_json}</button>
        <button class="btn small" id="recent-files-download-json" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_download_json}</button>
        <button class="btn small" id="recent-files-copy-tsv" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_copy_tsv}</button>
        <button class="btn small" id="recent-files-download-tsv" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_download_tsv}</button>
        <button class="btn small" id="recent-files-copy-csv" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_copy_csv}</button>
        <button class="btn small" id="recent-files-download-csv" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_download_csv}</button>
        <button class="btn small" id="recent-files-copy-text" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_copy_text}</button>
        <button class="btn small" id="recent-files-download-text" aria-describedby="recent-files-copy-status" disabled>${T.recent_files_download_text}</button>
        <span id="recent-files-copy-status" aria-live="polite" aria-atomic="true"></span>
      </div>`}
      <div class="recent-files-list" id="file-list-results"></div>
      ${favorites ? '' : `<div class="recent-prune" role="group" aria-label="${esc(T.recent_prune_title)}">
        <label for="recent-prune-scope">${T.recent_prune_title}</label>
        <select class="tagin" id="recent-prune-scope" aria-describedby="recent-prune-preview"></select>
        <button class="btn small danger" id="recent-prune-apply" aria-describedby="recent-prune-preview" disabled></button>
        <button class="btn small" id="recent-prune-undo" hidden>${T.recent_prune_undo}</button>
        <span id="recent-prune-preview" aria-live="polite"></span>
      </div>`}
      <div class="recent-files-footer"><span role="status" id="file-list-status"></span>
        ${favorites ? `<button class="btn small" id="favorites-undo" hidden>${T.favorites_undo}</button>`
          : `<button class="btn small danger" id="recent-files-cleanup" aria-describedby="recent-files-hint file-list-status" aria-live="polite" hidden disabled></button>`}
        <button class="btn small danger" id="recent-files-clear" hidden>${favorites ? T.favorites_clear : T.recent_files_clear}</button></div>
    </div></div>`)
  document.body.append(modal)
  const list = $('.recent-files-list', modal), status = $('[role="status"]', modal)
  const filter = $('#file-list-filter', modal), count = $('#file-list-count', modal)
  const scopeFilter = $('#recent-files-scope', modal), clearSearch = $('#recent-files-clear-search', modal)
  const extensionFilter = $('#recent-files-extension', modal), resetButton = $('#recent-files-reset', modal)
  const timeFilter = $('#recent-files-time', modal)
  const openCountFilter = $('#recent-files-open-count', modal)
  const folderFilter = $('#recent-files-folder', modal)
  const nameFilter = $('#recent-files-name-frequency', modal)
  const lengthFilter = $('#recent-files-name-length', modal)
  const initialFilter = $('#recent-files-name-initial', modal)
  const availabilityFilter = $('#recent-files-availability', modal)
  const availabilityStatus = $('#recent-files-availability-status', modal)
  const collectionStatus = $('#file-collection-status', modal)
  const selectors = {
    kind: $('#file-list-collection', modal), modified: $('#file-list-modified', modal), size: $('#file-list-size', modal),
  }
  const ruleEditor = $('#file-rule-editor', modal), ruleName = $('#file-rule-name', modal)
  const ruleFeedback = $('#file-rule-feedback', modal), saveRule = $('#file-rule-save', modal)
  const renameRule = $('#file-rule-rename', modal), deleteRule = $('#file-rule-delete', modal)
  const duplicateRule = $('#file-rule-duplicate', modal), undoRule = $('#file-rule-undo', modal)
  const clear = $('#recent-files-clear', modal), orders = modal.querySelectorAll('[data-order]')
  const pruneScope = $('#recent-prune-scope', modal), pruneApply = $('#recent-prune-apply', modal)
  const pruneUndo = $('#recent-prune-undo', modal), prunePreview = $('#recent-prune-preview', modal)
  const groupDate = favorites ? null : $('#recent-files-group-date', modal)
  const undo = favorites ? $('#favorites-undo', modal) : null
  const cleanup = $(favorites ? '#favorites-cleanup' : '#recent-files-cleanup', modal)
  const checkStatus = $('#favorites-check-status', modal)
  const copyMarkdown = $(favorites ? '#favorites-copy-markdown' : '#recent-files-copy-markdown', modal)
  const downloadMarkdown = favorites ? null : $('#recent-files-download-markdown', modal)
  const markdownDetails = favorites ? null : $('#recent-files-markdown-details', modal)
  const copyJson = favorites ? null : $('#recent-files-copy-json', modal)
  const downloadJson = favorites ? null : $('#recent-files-download-json', modal)
  const copyTsv = favorites ? null : $('#recent-files-copy-tsv', modal)
  const downloadTsv = favorites ? null : $('#recent-files-download-tsv', modal)
  const copyCsv = favorites ? null : $('#recent-files-copy-csv', modal)
  const downloadCsv = favorites ? null : $('#recent-files-download-csv', modal)
  const copyText = favorites ? null : $('#recent-files-copy-text', modal)
  const downloadText = favorites ? null : $('#recent-files-download-text', modal)
  const exportText = favorites ? $('#favorites-export-text', modal) : null
  const exportControls = favorites ? [copyMarkdown, exportText]
    : [copyMarkdown, downloadMarkdown, markdownDetails, copyJson, downloadJson, copyTsv, downloadTsv,
      copyCsv, downloadCsv, copyText, downloadText]
  const exportStatus = $(favorites ? '#favorites-export-status' : '#recent-files-copy-status', modal)
  const dates = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium', timeStyle: 'short' })
  let source = [], recentRows = [], files = []
  let request = 0, busy = false, importRequest = 0, checkRequest = 0
  // Until the first successful read, an empty source is not an empty history.
  let historyState = favorites ? 'ready' : 'loading'
  let refreshFailure = null
  let invalidateGroupTransfer
  let undoState = null, missing = new Set(), offline = new Set()
  let availability = 'all', pathStates = null, recentCheck = 'unchecked'
  let nameFrequency = 'all', nameLength = 'all', nameInitial = 'all'
  let recentArmedAt, clearingRecent = false
  let pruneChoice = 'before7', pruneTarget = null, recentUndo = null
  const checkLabels = {
    unchecked: T.recent_files_unchecked, checking: T.favorites_checking, failed: T.recent_files_check_failed, ready: '',
  }
  const groupFilter = $('#favorites-group', modal), editor = $('#favorites-group-editor', modal)
  const groupName = $('#favorites-group-name', modal), rename = $('#favorites-group-rename', modal)
  const deleteGroup = $('#favorites-group-delete', modal)
  const exportGroups = $('#favorites-group-export', modal), importGroups = $('#favorites-group-import', modal)
  let lastQuery = saved?.query ?? ''
  filter.value = lastQuery
  let selectedGroup = favorites ? saved?.group ?? null : null, editingGroup = null, cancelDelete
  // A named rule retains a missing group until the user explicitly changes
  // that filter. An ordinary temporary group still resets on removal.
  let savedGroup = selectedGroup
  let selection = saved ? { kind: saved.kind, modified: saved.modified, size: saved.size } : { ...emptyFacets }
  let extension = 'all', scope = 'all', recentPeriod = 'all', openCountPeriod = 'all', folder = 'all'
  let groupByDate = false
  let metadata = new Map(), metadataRequest = 0, loadingMetadata = false
  let midnight, indexTimer, activeId = saved?.id, editingRule, deletingRule, ruleUndo
  const hasTemporaryFilters = () => extension !== 'all' || scope !== 'all' || recentPeriod !== 'all' ||
    openCountPeriod !== 'all' || folder !== 'all' || availability !== 'all' ||
    nameFrequency !== 'all' || nameLength !== 'all' || nameInitial !== 'all'
  const hasFacets = () => Object.values(selection).some(value => value !== 'all')
  const filtered = () => !!filter.value || selectedGroup !== null || hasTemporaryFilters() || hasFacets() || !!activeRule()
  const currentRule = () => ({ ...selection, query: filter.value, group: selectedGroup, favorites })
  const activeRule = () => savedFiles.rules.find(rule => rule.id === activeId)

  function setUndo(paths, kept, groups) {
    undoState = paths.length ? { paths, kept, groups } : null
    undo.textContent = kept ? T.favorites_undo_cleanup : T.favorites_undo
    undo.hidden = !paths.length
  }
  function showFavoritesCleanup() {
    if (!favorites || cleanup.classList.contains('armed')) return
    cleanup.textContent = missing.size ? T.favorites_cleanup_count(missing.size) : T.favorites_cleanup
  }
  function reportFavoritesChanged() {
    // Discard the obsolete undo before draw() can clear the new message.
    setUndo([])
    status.textContent = T.favorites_changed
  }
  async function favoriteWriteError(error, target) {
    if (!String(error).includes('favorites_changed')) {
      status.textContent = errorMessage
      return
    }
    if (target && selectedGroup === target.name) {
      if (selectedGroup !== savedGroup) selectedGroup = null
      closeEditor()
    }
    reportFavoritesChanged()
    await refresh()
  }
  function close(restore = true) {
    cancelClear()
    clearTimeout(midnight)
    clearTimeout(indexTimer)
    metadataRequest++
    undoState = null
    request++
    importRequest++
    exportRequest++
    release()
    modal.remove()
    fileListDialog = null
    if (restore) {
      if (opener.isConnected === false) (savedFiles.opener(activeId ?? saved?.id) ?? $('#nav [data-view="collections"]'))?.focus()
      else opener.focus()
    }
  }
  const release = trapFocus(modal, () => {
    if (!ruleEditor.hidden) return closeRuleEditor()
    if (favorites && !editor.hidden) {
      status.textContent = ''
      return closeEditor()
    }
    if (!filtered()) return close()
    if (filter.value) return clearQuery()
    if (hasTemporaryFilters() || hasFacets()) resetFacets()
    else selectedGroup = savedGroup = null
    filter.focus()
    applyFilter()
  }, '#file-list-filter')
  $('#recent-files-close', modal).onclick = () => close()

  function drawRule() {
    const rule = activeRule()
    $('#file-rule-actions', modal).hidden = !rule
    $('#file-rule-current', modal).textContent = rule?.name ?? ''
    undoRule.hidden = !ruleUndo
  }
  function closeRuleEditor(restore = true) {
    const target = editingRule?.rule.id && activeRule() ? renameRule : saveRule
    editingRule = null
    ruleEditor.hidden = true
    ruleFeedback.textContent = ''
    if (restore) target.focus()
  }
  function beginRuleEdit(original) {
    if (busy || hasTemporaryFilters()) return
    cancelClear()
    if (favorites) editor.hidden = true
    editingRule = { expected: savedFiles.rules, rule: original ?? currentRule() }
    ruleName.value = original?.name ?? ''
    ruleFeedback.textContent = ''
    ruleEditor.hidden = false
    ruleName.focus()
  }
  async function writeRule(target, action = 'save') {
    if (busy || !target) return
    const { expected, rule } = target
    busy = true
    try {
      const next = action === 'undo' ? target.previous
        : action === 'delete' ? expected.filter(item => item.id !== rule.id)
        : action === 'duplicate' ? duplicateFileCollection(expected, rule, T.collection_copy_suffix)
        : saveFileCollection(expected, rule, ruleName.value)
      await savedFiles.replace(expected, next)
      if (fileListDialog?.close !== close || (action === 'save' && editingRule !== target)) return
      ruleUndo = action === 'delete' ? { expected: next, previous: expected, rule } : null
      // A user may have changed the visible filters after deleting a rule.
      // Restore its position without relabeling a different set of results.
      const matches = !hasTemporaryFilters() && rule.query === filter.value &&
        (!favorites || rule.group === selectedGroup) && Object.keys(emptyFacets).every(k => rule[k] === selection[k])
      activeId = action === 'delete' || !matches ? null
        : action === 'duplicate' ? next.at(-1).id : rule.id ?? next.at(-1).id
      if (activeId && favorites) savedGroup = rule.group
      drawRule()
      draw()
      closeRuleEditor()
      if (activeId && (action === 'duplicate' || action === 'undo')) renameRule.focus()
      ruleFeedback.textContent = action === 'delete' ? T.collection_deleted
        : action === 'undo' ? T.collection_restored
        : action === 'duplicate' ? T.collection_duplicated(next.at(-1).name)
        : rule.id ? T.file_rule_renamed : T.collection_saved
    } catch (error) {
      if (fileListDialog?.close !== close) return
      if (error?.message === 'invalid_collection_name' || error?.message === 'duplicate_collection') {
        ruleFeedback.textContent = error.message === 'duplicate_collection' ? T.file_rule_duplicate : T.file_rule_invalid
        ruleName.focus()
      } else if (String(error).includes('file_collections_changed')) {
        ruleUndo = null
        drawRule()
        closeRuleEditor()
        ruleFeedback.textContent = T.file_rule_changed
        await refreshFileCollections()
      } else ruleFeedback.textContent = T.file_rule_error
    } finally { busy = false }
  }
  saveRule.onclick = () => beginRuleEdit(null)
  duplicateRule.onclick = () => {
    const rule = activeRule()
    if (busy || !rule) return
    cancelClear()
    closeRuleEditor(false)
    return writeRule({ expected: savedFiles.rules, rule }, 'duplicate')
  }
  undoRule.onclick = () => {
    if (busy || !ruleUndo) return
    cancelClear()
    closeRuleEditor(false)
    return writeRule(ruleUndo, 'undo')
  }
  renameRule.onclick = () => { if (activeRule()) beginRuleEdit(activeRule()) }
  $('#file-rule-cancel', modal).onclick = () => closeRuleEditor()
  ruleEditor.onsubmit = event => { event.preventDefault(); return writeRule(editingRule) }
  const cancelRuleDelete = armed(deleteRule, T.file_rule_confirm, () => writeRule(deletingRule, 'delete'), '', () => {
    cancelClear()
    closeRuleEditor(false)
    deletingRule = { expected: savedFiles.rules, rule: activeRule() }
  })
  closeRuleEditor(false)
  drawRule()

  function resetFacets() {
    selection = { ...emptyFacets }
    extension = 'all'
    scope = 'all'
    recentPeriod = 'all'
    openCountPeriod = 'all'
    folder = 'all'
    availability = 'all'
    nameFrequency = 'all'
    nameLength = 'all'
    nameInitial = 'all'
  }
  function clearQuery() {
    if (!filter.value) return
    filter.value = ''
    filter.focus()
    applyFilter()
  }
  function applyFilter() {
    lastQuery = filter.value
    cancelClear()
    closeRuleEditor(false)
    activeId = null
    drawRule()
    draw()
    list.scrollTop = 0
  }
  filter.oninput = () => {
    if (favorites || filter.value !== lastQuery) applyFilter()
  }
  if (!favorites) {
    clearSearch.onclick = clearQuery
    scopeFilter.onchange = () => {
      if (scope === scopeFilter.value) return
      scope = scopeFilter.value
      applyFilter()
    }
    extensionFilter.onchange = () => {
      if (extension === extensionFilter.value) return
      extension = extensionFilter.value
      applyFilter()
    }
    timeFilter.onchange = () => {
      if (recentPeriod === timeFilter.value) return
      recentPeriod = timeFilter.value
      applyFilter()
    }
    openCountFilter.onchange = () => {
      if (openCountPeriod === openCountFilter.value) return
      openCountPeriod = openCountFilter.value
      applyFilter()
    }
    nameFilter.onchange = () => {
      if (nameFrequency === nameFilter.value) return
      nameFrequency = nameFilter.value
      applyFilter()
    }
    lengthFilter.onchange = () => {
      if (nameLength === lengthFilter.value) return
      nameLength = lengthFilter.value
      applyFilter()
    }
    initialFilter.onchange = () => {
      if (nameInitial === initialFilter.value) return
      nameInitial = initialFilter.value
      applyFilter()
    }
    availabilityFilter.onchange = () => {
      const next = availabilityFilter.value
      if (next === availability || (next !== 'all' && (!pathStates || !availabilityStates.includes(next)))) return
      availability = next
      applyFilter()
    }
    folderFilter.onchange = () => {
      if (folder === folderFilter.value) return
      folder = folderFilter.value
      applyFilter()
    }
    resetButton.onclick = () => {
      if (resetButton.hidden) return
      filter.value = ''
      resetFacets()
      filter.focus()
      applyFilter()
    }
  }
  for (const [key, selector] of Object.entries(selectors)) selector.onchange = () => {
    if (!favorites && selection[key] === selector.value) return
    selection[key] = selector.value
    applyFilter()
  }

  function drawRecentFilters(all, folders, result, pending, blockedCount) {
    const { extensions, recentCounts, openCounts, folderCounts, availabilityCounts } = result
    availabilityFilter.innerHTML = ['all', ...availabilityStates].map(value => {
      const label = T.recent_files_availability_options[value]
      const unchecked = value !== 'all' && !pathStates
      let total = fmt(availabilityCounts[value])
      if (historyState !== 'ready' || pending) total = '…'
      if (unchecked) total = recentCheck === 'failed' ? '—' : '…'
      return `<option value="${value}"${unchecked && value !== availability ? ' disabled' : ''}>${esc(label)} · ${total}</option>`
    }).join('')
    availabilityFilter.value = availability
    availabilityFilter.disabled = !pathStates && availability === 'all'
    availabilityStatus.textContent = checkLabels[recentCheck]
    const optionCount = (counts, value) => blockedCount ||
      (historyState !== 'ready' || (pending && counts.has(value)) ? '…' : fmt(counts.get(value) ?? 0))
    // Keep zero-count choices, including a selection lost to a history refresh.
    const values = new Set(all.map(({ path }) => fileExtension(path)))
    if (extension !== 'all') values.add(extension)
    const options = [...values].sort((a, b) => a.localeCompare(b, LANG))
    options.unshift('all')
    extensionFilter.innerHTML = options.map(value => {
      const label = value === 'all' ? T.recent_files_all_extensions : value || T.recent_files_no_extension
      return `<option value="${escFileText(value)}">${escFileText(label)} · ${optionCount(extensions, value)}</option>`
    }).join('')
    extensionFilter.value = extension
    scopeFilter.value = scope
    const placeholder = blockedCount || (historyState !== 'ready' || pending ? '…' : '')
    const waitingForMetadata = pending || (loadingMetadata && order === 'size')
    function drawNameOptions(field, selected, labels, counts, candidates) {
      field.innerHTML = Object.entries(labels).map(([value, label]) => {
        const unknown = historyState !== 'ready' || (waitingForMetadata && candidates.has(value))
        const total = blockedCount || (unknown ? '…' : fmt(counts[value]))
        return `<option value="${value}">${esc(label)} · ${total}</option>`
      }).join('')
      field.value = selected
    }
    drawNameOptions(nameFilter, nameFrequency, T.recent_files_name_frequency_options, result.nameCounts, result.nameCandidates)
    drawNameOptions(lengthFilter, nameLength, T.recent_files_name_length_options, result.lengthCounts, result.lengthCandidates)
    drawNameOptions(initialFilter, nameInitial, T.recent_files_name_initial_options, result.initialCounts, result.initialCandidates)
    const timeOptions = ['all', ...recentOpenedPeriods]
    timeFilter.innerHTML = timeOptions.map(value => {
      const label = value === 'all' ? T.recent_files_all_time : T.recent_files_time[value]
      const total = placeholder || fmt(recentCounts[value] ?? 0)
      return `<option value="${value}">${esc(label)} · ${total}</option>`
    }).join('')
    timeFilter.value = recentPeriod
    const openCountOptions = ['all', ...recentOpenCountPeriods]
    openCountFilter.innerHTML = openCountOptions.map(value => {
      const label = value === 'all' ? T.recent_files_all_open_counts : T.recent_files_open_counts[value]
      const total = placeholder || fmt(openCounts[value] ?? 0)
      return `<option value="${value}">${esc(label)} · ${total}</option>`
    }).join('')
    openCountFilter.value = openCountPeriod
    const folderOptions = [...folders].sort((a, b) => a.localeCompare(b, LANG))
    folderOptions.unshift('all')
    const labels = folderOptions.map(path => {
      if (path === 'all') return T.recent_files_all_folders
      const chars = [...path]
      return chars.length > 48 ? chars.slice(0, 15).join('') + '…' + chars.slice(-32).join('') : path
    })
    folderFilter.innerHTML = folderOptions.map((value, i) => {
      // Expand ambiguous abbreviations. The option value is always the original path.
      const short = labels[i]
      const label = labels.indexOf(short) === labels.lastIndexOf(short) ? short : value
      const title = value === 'all' ? T.recent_files_all_folders : value
      const total = optionCount(folderCounts, value)
      return `<option value="${escFileText(value)}" title="${escFileText(title)}">${escFileText(label)} · ${total}</option>`
    }).join('')
    folderFilter.value = folder
    folderFilter.title = folder === 'all' ? T.recent_files_all_folders : folder
    clearSearch.hidden = !filter.value
    resetButton.hidden = !filtered()
    saveRule.disabled = hasTemporaryFilters()
    $('#recent-files-extension-note', modal).hidden = !saveRule.disabled
  }

  function drawCollections(all, base, now) {
    // A search may hide a folder. Only a change to the full history can retire it.
    const folders = favorites ? null : new Set(all.map(({ path }) => recentFileFolder(path)))
    if (folders && folder !== 'all' && !folders.has(folder)) folder = 'all'
    const result = favorites
      ? collectFiles(base, metadata, selection, now)
      : collectFiles(base, metadata, selection, now, extension, recentPeriod, openCountPeriod, folder, availability, pathStates,
          { value: nameFrequency, lengthBand: nameLength, initial: nameInitial, repeated: repeatedRecentPaths(all) })
    const { counts, nameCandidates, matches, unavailable } = result
    const pending = loadingMetadata && base.length > 0
    // Keep an active status on refresh. A failed check is neither zero
    // matches nor a reason to silently widen clipboard output to every row.
    const blocked = availability !== 'all' && !pathStates
    const failed = blocked && recentCheck === 'failed'
    const blockedCount = failed ? '—' : blocked ? '…' : ''
    for (const [key, selector] of Object.entries(selectors)) {
      const options = key === 'size'
        ? [...sizeFacets, ...(selection.size === 'large' ? ['large'] : [])]
        : facets[key]
      selector.innerHTML = ['all', ...options].map(value => {
        const label = value === 'all' ? T.file_any[key] : T.file_collections[value]
        const unknown = historyState !== 'ready' || (pending && needsMetadata({ ...selection, [key]: value }))
        const total = blockedCount || (unknown ? '…' : fmt(counts[value === 'all' ? key : value]))
        return `<option value="${value}">${esc(label)} · ${total}</option>`
      }).join('')
      selector.value = selection[key]
    }
    const pendingCounts = pending && needsMetadata(selection)
    const hasCandidates = favorites || nameCandidates.has(nameFrequency)
    const waiting = historyState === 'loading' || (blocked && !failed) ||
      (pendingCounts && hasCandidates) ||
      (pending && order === 'size' && matches.length > 0)
    if (!favorites) drawRecentFilters(all, folders, result, pendingCounts, blockedCount)
    if (pending) collectionStatus.textContent = hasCandidates && !waiting ? T.file_collections_loading : ''
    else collectionStatus.textContent = unavailable ? T.file_collections_unknown(fmt(unavailable)) : ''
    return { matches, waiting, failed }
  }

  // Join by exact path, never by sort position. A slow earlier batch must
  // not replace metadata for a newer list or update a closed dialog.
  async function refreshMetadata(reset = false) {
    const id = ++metadataRequest
    if (reset) {
      metadata = new Map()
      loadingMetadata = !!(favorites ? state.favorites.size : recentRows.length)
      draw()
      if (!loadingMetadata) return
    }
    let next
    try {
      const rows = await api.fileListMetadata(favorites)
      next = new Map(rows.map(file => [file.path, file]))
    } catch { next = new Map() }
    if (id !== metadataRequest) return
    metadata = next
    loadingMetadata = false
    draw(!favorites || !needsMetadata(selection))
  }

  function scheduleMidnight() {
    const next = new Date()
    next.setHours(24, 0, 0, 0)
    midnight = setTimeout(() => {
      draw(!favorites || selection.modified === 'all')
      scheduleMidnight()
    }, next - Date.now())
  }

  // A null filter shows all pins. The empty name means ungrouped. Prefix
  // named options so even a literal group named "all" is selectable.
  function groupOptions(current) {
    const ungrouped = '<option value=""' + (current === '' ? ' selected' : '') + '>' + T.favorites_ungrouped + '</option>'
    const named = state.favoriteGroups.map(({ name }) =>
      `<option value="g:${esc(name)}"${current === name ? ' selected' : ''}>${esc(name)}</option>`).join('')
    return ungrouped + (named ? `<optgroup label="${esc(T.favorites_groups)}">${named}</optgroup>` : '')
  }
  function syncGroupTransfer() {
    const hasGroups = state.favoriteGroups.length > 0
    if (!hasGroups && document.activeElement === exportGroups) groupFilter.focus()
    exportGroups.disabled = !hasGroups || importGroups.disabled
    $('#favorites-group-transfer-hint', modal).textContent = hasGroups
      ? T.favorites_group_transfer_hint : T.favorites_group_export_empty
  }
  function drawGroups() {
    syncGroupTransfer()
    const missing = selectedGroup && !state.favoriteGroups.some(group => group.name === selectedGroup)
    const keepMissing = missing && (selectedGroup === savedGroup || selectedGroup === editingRule?.rule.group)
    if (missing) {
      if (!busy && ((!editor.hidden && editingGroup) || deleteGroup.classList.contains('armed'))) {
        closeEditor()
        reportFavoritesChanged()
      }
      cancelDelete()
      if (!keepMissing) selectedGroup = null
    }
    groupFilter.innerHTML = `<option value="all">${T.favorites_all}</option>` + groupOptions(selectedGroup)
      + (keepMissing ? `<option value="g:${esc(selectedGroup)}">${esc(T.file_group_missing(selectedGroup))}</option>` : '')
    groupFilter.value = selectedGroup === null ? 'all' : selectedGroup ? 'g:' + selectedGroup : ''
    rename.hidden = deleteGroup.hidden = !selectedGroup || !!keepMissing
  }
  function groupPicker(path) {
    if (!state.favoriteGroups.length) return ''
    const current = favoriteGroupFor(state.favoriteGroups, path)
    return `<select class="tagin favorite-group-picker" data-a="group" aria-label="${escFileText(T.favorites_group_move + ' · ' + path)}"
      title="${esc(current || T.favorites_ungrouped)}">${groupOptions(current)}</select>`
  }
  function closeEditor() {
    editor.hidden = true
    editingGroup = null
    groupFilter.focus()
  }
  // Refresh replaces the whole group list. Keep the one the user saw when
  // starting the action, since another window can reuse a name before submit.
  function groupTarget(name) {
    return { name, groups: state.favoriteGroups }
  }
  function groupSnapshot(groups = state.favoriteGroups) {
    return { paths: [...state.favorites], groups }
  }
  function sameSnapshot(a, b) {
    return sameFavorites(a.paths, b.paths) && sameFavoriteGroups(a.groups, b.groups)
  }
  async function persistGroups(expected, next, onSaved) {
    await api.replaceFavoritesIfUnchanged(expected.paths, next.paths, { expected: expected.groups, next: next.groups })
    if (!sameFavoriteGroups(expected.groups, next.groups)) setUndo([])
    if (fileListDialog?.close === close) onSaved?.()
    await refreshFavorites(next.paths, next.groups)
  }
  async function changeGroups(update, message, onSaved, target) {
    if (busy) return
    cancelClear()
    busy = true
    const expected = groupSnapshot(target?.groups)
    try {
      if (target && !sameFavoriteGroups(expected.groups, state.favoriteGroups)) throw new Error('favorites_changed')
      await persistGroups(expected, { paths: expected.paths, groups: update(expected.groups) }, onSaved)
      status.textContent = message
    } catch (error) {
      if (error?.message === 'invalid_group_name' || error?.message === 'duplicate_group') {
        status.textContent = error.message === 'duplicate_group' ? T.favorites_group_duplicate : T.favorites_group_invalid
        groupName.focus()
      } else {
        await favoriteWriteError(error, target)
        if (fileListDialog?.close !== close) return
        // A refresh during the write may have cleared the selection even if
        // the same name has already reappeared by the time the write fails.
        if (!editor.hidden && editingGroup && selectedGroup !== editingGroup.name) closeEditor()
        draw()
      }
    } finally { busy = false }
  }
  if (favorites) {
    editor.hidden = true
    function editGroup(original) {
      if (busy) return
      cancelClear()
      closeRuleEditor(false)
      editingGroup = original === null ? null : groupTarget(original)
      editor.hidden = false
      groupName.value = original ?? ''
      status.textContent = ''
      groupName.focus()
    }
    groupFilter.onchange = () => {
      savedGroup = null
      selectedGroup = groupFilter.value === 'all' ? null : groupFilter.value.slice(2)
      editor.hidden = true
      status.textContent = ''
      applyFilter()
    }
    $('#favorites-group-new', modal).onclick = () => editGroup(null)
    rename.onclick = () => { if (selectedGroup) editGroup(selectedGroup) }
    $('#favorites-group-cancel', modal).onclick = () => {
      status.textContent = ''
      closeEditor()
    }
    editor.onsubmit = event => {
      event.preventDefault()
      if (editor.hidden) return
      const original = editingGroup?.name ?? null, input = groupName.value
      return changeGroups(groups => saveFavoriteGroup(groups, original, input),
        original === null ? T.favorites_group_created : T.favorites_group_renamed, () => {
          if (editor.hidden) return
          // Keep the current view on creation so pins can be moved immediately.
          if (original !== null && original !== savedGroup) selectedGroup = input.trim().normalize('NFC')
          closeEditor()
        }, editingGroup)
    }
    let deletingGroup
    cancelDelete = armed(deleteGroup, T.favorites_group_confirm, () => {
      const removed = deletingGroup.name
      if (!removed || removed !== selectedGroup) return
      return changeGroups(groups => groups.filter(group => group.name !== removed),
        T.favorites_group_deleted, () => {
          if (selectedGroup === removed && removed !== savedGroup) selectedGroup = null
          groupFilter.focus()
        }, deletingGroup)
    }, '', () => {
      cancelClear()
      editor.hidden = true
      deletingGroup = groupTarget(selectedGroup)
    })
    list.onchange = event => {
      const picker = event.target
      if (picker.dataset.a !== 'group') return
      const file = files[picker.closest('.recent-file')?.dataset.i]
      if (!file || busy) return draw()
      const name = picker.value.slice(2)
      return changeGroups(groups => moveFavorite(groups, file.path, name), T.favorites_group_moved)
    }
  }

  const markdown = rows => favorites ? markdownLinks(rows) : recentFileMarkdown(rows, markdownDetails.checked)
  const downloads = favorites ? {} : {
    'download-markdown': {
      serialize: markdown, ext: 'md', type: 'text/markdown', save: api.downloadRecentMarkdown,
      saved: T.recent_files_markdown_downloaded, started: T.recent_files_markdown_download_started,
      failed: T.recent_files_markdown_download_failed,
    },
    'download-json': {
      serialize: recentFileJson, ext: 'json', type: 'application/json', save: api.downloadRecentJson,
      saved: T.recent_files_json_downloaded, started: T.recent_files_json_download_started,
      failed: T.recent_files_json_download_failed,
    },
    'download-tsv': {
      serialize: recentFileTsv, ext: 'tsv', type: 'text/tab-separated-values', save: api.downloadRecentTsv,
      saved: T.recent_files_tsv_downloaded, started: T.recent_files_tsv_download_started,
      failed: T.recent_files_tsv_download_failed,
    },
    'download-csv': {
      serialize: recentFileCsv, ext: 'csv', type: 'text/csv', save: api.downloadRecentCsv,
      saved: T.recent_files_csv_downloaded, started: T.recent_files_csv_download_started,
      failed: T.recent_files_csv_download_failed,
    },
    'download-text': {
      serialize: recentFileText, ext: 'txt', type: 'text/plain', save: api.downloadRecentText,
      saved: T.recent_files_text_downloaded, started: T.recent_files_text_download_started,
      failed: T.recent_files_text_download_failed,
    },
  }
  // A pending copy or download must not overwrite feedback for a newer action or filter.
  let exportRequest = 0, lastExportFormat
  if (markdownDetails) markdownDetails.onchange = () => {
    if (markdownDetails.disabled) return
    cancelClear()
    if (lastExportFormat !== 'markdown' && lastExportFormat !== 'download-markdown') return
    exportRequest++
    exportStatus.textContent = ''
  }
  async function exportVisible(format) {
    if (!files.length || fileListDialog?.close !== close) return
    cancelClear()
    lastExportFormat = format
    const id = ++exportRequest, visible = files, download = downloads[format]
    // All recent-file actions share a live region. Retire the previous result
    // before waiting for either clipboard access or a desktop save.
    if (!favorites) exportStatus.textContent = ''
    let message
    try {
      if (download) {
        message = await downloadRecentList(visible, download)
      } else if (format === 'copy-text' && !favorites) {
        await navigator.clipboard.writeText(recentFileText(visible))
        message = T.recent_files_text_copied(visible.length)
      } else if (format === 'markdown') {
        const detailed = markdownDetails?.checked
        await navigator.clipboard.writeText(markdown(visible))
        message = favorites ? T.favorites_copied(visible.length)
          : detailed ? T.recent_files_markdown_details_copied(visible.length) : T.file_list_copied(visible.length)
      } else if (format === 'json' && !favorites) {
        await navigator.clipboard.writeText(recentFileJson(visible))
        message = T.recent_files_json_copied(visible.length)
      } else if (format === 'tsv' && !favorites) {
        await navigator.clipboard.writeText(recentFileTsv(visible))
        message = T.recent_files_tsv_copied(visible.length)
      } else if (format === 'csv' && !favorites) {
        await navigator.clipboard.writeText(recentFileCsv(visible))
        message = T.recent_files_csv_copied(visible.length)
      } else {
        downloadFile(textPaths(visible), 'text/plain;charset=utf-8', 'lumen-favorites.txt')
        message = T.selection_exported('TXT')
      }
    } catch {
      if (download) message = download.failed
      else if (format === 'text') message = T.favorites_export_failed
      else if (format === 'copy-text') message = T.recent_files_text_copy_failed
      else if (format === 'json') message = T.recent_files_json_copy_failed
      else if (format === 'tsv') message = T.recent_files_tsv_copy_failed
      else if (format === 'csv') message = T.recent_files_csv_copy_failed
      else message = favorites ? T.favorites_copy_failed : T.file_list_copy_failed
    }
    if (id === exportRequest) exportStatus.textContent = message
  }
  if (copyText) copyText.onclick = () => exportVisible('copy-text')
  if (downloadText) downloadText.onclick = () => exportVisible('download-text')
  copyMarkdown.onclick = () => exportVisible('markdown')
  if (downloadMarkdown) downloadMarkdown.onclick = () => exportVisible('download-markdown')
  if (copyJson) copyJson.onclick = () => exportVisible('json')
  if (downloadJson) downloadJson.onclick = () => exportVisible('download-json')
  if (copyTsv) copyTsv.onclick = () => exportVisible('tsv')
  if (downloadTsv) downloadTsv.onclick = () => exportVisible('download-tsv')
  if (copyCsv) copyCsv.onclick = () => exportVisible('csv')
  if (downloadCsv) downloadCsv.onclick = () => exportVisible('download-csv')
  if (favorites) {
    exportText.onclick = () => exportVisible('text')
    undo.onclick = async () => {
      if (busy || undo.hidden || !undoState) return
      cancelClear()
      const { paths, kept, groups } = undoState
      busy = undo.disabled = true
      try {
        if (kept || groups.length) {
          await api.replaceFavoritesIfUnchanged(kept ?? [], paths, { expected: normalizeFavoriteGroups(groups, kept ?? []), next: groups })
        } else await api.importFavorites(paths, { onlyIfEmpty: true })
        setUndo([])
        status.textContent = T.favorites_restored
        await refreshFavorites(paths, groups)
      } catch (error) {
        await favoriteWriteError(error)
      } finally {
        busy = undo.disabled = false
        if (fileListDialog?.close === close) (undo.hidden ? filter : undo).focus()
      }
    }

    const toggle = $('#favorites-import-toggle', modal), panel = $('#favorites-import-panel', modal)
    const input = $('#favorites-import-text', modal), picker = $('#favorites-import-file', modal)
    const choose = $('#favorites-import-choose', modal), apply = $('#favorites-import-apply', modal)
    let groupFile = $('#favorites-group-import-file', modal)
    let pickerSnapshot, readingSnapshot, canceledSnapshot
    function resetImportFeedback() {
      cancelClear()
      pickerSnapshot = canceledSnapshot = null
      importRequest++
      apply.disabled = false
      status.textContent = ''
    }
    function showImport(open) {
      panel.hidden = !open
      toggle.setAttribute('aria-expanded', String(open))
      if (open) input.focus()
      else if (document.activeElement === input || document.activeElement === document.body) toggle.focus()
    }
    function setTransferBusy(saving) {
      // Some browsers keep focus on the previous button after a mouse click.
      if (saving && [choose, apply, importGroups, exportGroups].includes(document.activeElement)) groupFilter.focus()
      busy = saving
      input.readOnly = saving
      choose.disabled = saving
      apply.disabled = saving
      importGroups.disabled = saving
      syncGroupTransfer()
    }
    // Release only a pending read. Once persistence starts, its own change
    // notification must not unlock the controls or cancel the save.
    invalidateGroupTransfer = () => {
      if (readingSnapshot || pickerSnapshot) {
        canceledSnapshot = readingSnapshot ?? pickerSnapshot
        pickerSnapshot = null
        if (readingSnapshot) {
          readingSnapshot = null
          importRequest++
          setTransferBusy(false)
        }
      } else if (!canceledSnapshot || (status.textContent !== T.favorites_group_transfer_changed &&
          status.textContent !== T.favorites_changed)) return
      // A refresh starts before the new list is known. Refine its message
      // when the list arrives, unless a newer operation owns the feedback.
      if (sameSnapshot(canceledSnapshot, groupSnapshot())) status.textContent = T.favorites_group_transfer_changed
      else reportFavoritesChanged()
    }
    exportGroups.onclick = () => {
      if (exportGroups.disabled || !state.favoriteGroups.length) return
      return transferGroups(groupSnapshot())
    }
    importGroups.onclick = () => {
      if (busy || fileListDialog?.close !== close) return
      cancelClear()
      canceledSnapshot = null
      const expected = pickerSnapshot = groupSnapshot()
      // A queued event targets the original input, even if another chooser
      // has opened. Never let it consume the next click's snapshot.
      const target = groupFile.cloneNode()
      groupFile.replaceWith(target)
      groupFile = target
      target.oncancel = () => {
        if (pickerSnapshot === expected) pickerSnapshot = null
      }
      target.onchange = () => {
        if (pickerSnapshot !== expected || fileListDialog?.close !== close) {
          target.value = ''
          return
        }
        pickerSnapshot = null
        const file = target.files[0]
        target.value = ''
        if (file) return transferGroups(expected, file)
      }
      target.click()
    }
    async function importFavoriteGroups(text, expected) {
      const parsed = parseFavoriteGroupImport(text, expected.groups)
      if (parsed.error === 'invalid_json') return T.favorites_group_import_invalid_json
      if (parsed.error === 'invalid_format') return T.favorites_group_import_invalid_format
      const merged = mergeFavoriteGroups(expected.paths, expected.groups, parsed.groups)
      if (parsed.groups.length) await persistGroups(expected, merged)
      return T.favorites_group_import_result(parsed.groups.length, parsed.duplicate, parsed.invalid,
        merged.assigned, merged.skipped, merged.overLimit)
    }
    async function transferGroups(expected, file) {
      if (busy || fileListDialog?.close !== close) return
      resetImportFeedback()
      const id = importRequest
      readingSnapshot = expected
      if (file) groupFilter.focus()
      setTransferBusy(true)
      try {
        let text
        if (file) {
          status.textContent = T.favorites_group_importing
          try { text = await readTransferFile(file) }
          catch {
            if (id === importRequest) status.textContent = T.favorites_group_import_read_failed
            return
          }
          if (id !== importRequest) return
        }
        // A notification can be missed, or a newer one can arrive during the
        // read. Exports and duplicate-only imports never reach the write guard.
        const latest = await api.favorites({ withGroups: true })
        if (id !== importRequest) return
        readingSnapshot = null
        if (!sameSnapshot(expected, latest) || !sameSnapshot(expected, groupSnapshot())) {
          throw new Error('favorites_changed')
        }
        if (file) {
          const summary = await importFavoriteGroups(text, expected)
          if (id === importRequest) status.textContent = summary
        } else {
          try {
            downloadFile(favoriteGroupExport(expected.groups), 'application/json;charset=utf-8', 'lumen-favorite-groups.json')
            status.textContent = T.favorites_group_exported(expected.groups.length)
          } catch { status.textContent = T.favorites_group_export_failed }
        }
      } catch (error) {
        if (id === importRequest) await favoriteWriteError(error)
      } finally {
        if (id === importRequest) {
          readingSnapshot = null
          setTransferBusy(false)
        }
      }
    }
    toggle.onclick = () => {
      if (busy) return
      resetImportFeedback()
      showImport(panel.hidden)
    }
    input.oninput = resetImportFeedback
    choose.onclick = () => {
      cancelClear()
      picker.click()
    }
    // Load only the selected list for review. Typing, hiding or closing
    // the dialog invalidates a pending read, including its error message.
    picker.onchange = async () => {
      const file = picker.files[0]
      picker.value = ''
      if (!file || busy || fileListDialog?.close !== close) return
      resetImportFeedback()
      const id = importRequest
      apply.disabled = true
      try {
        const text = await readTransferFile(file)
        if (id !== importRequest) return
        input.value = text
        if (!input.value.trim()) status.textContent = T.favorites_import_empty
        input.focus()
      } catch {
        if (id === importRequest) status.textContent = T.favorites_import_read_failed
      } finally {
        if (id === importRequest) apply.disabled = false
      }
    }
    apply.onclick = async () => {
      if (busy || apply.disabled || panel.hidden) return
      resetImportFeedback()
      // Keep keyboard focus inside the dialog while the submit button is disabled.
      input.focus()
      const { paths, skipped } = parseFavoriteImport(input.value)
      if (!paths.length) {
        status.textContent = skipped
          ? T.favorites_import_invalid + ' ' + T.favorites_import_result(0, skipped, 0)
          : T.favorites_import_empty
        return
      }
      const id = importRequest
      setTransferBusy(true)
      try {
        const result = await api.importFavorites(paths)
        if (result.added) setUndo([])
        const summary = T.favorites_import_result(result.added, skipped + result.skipped, result.overLimit)
        if (id === importRequest) {
          status.textContent = summary
          if (result.added) {
            input.value = ''
            showImport(false)
          }
        }
        // A refresh failure must not imply that the saved batch failed.
        try { await refreshFavorites() }
        catch { if (id === importRequest) status.textContent = summary + ' ' + T.favorites_import_refresh_failed }
      } catch {
        if (id === importRequest) status.textContent = errorMessage
      } finally {
        setTransferBusy(false)
      }
    }
  }

  // Only a complete, current batch can enable cleanup. Sorting and filtering
  // reuse the results by exact path, never by the displayed row number.
  async function checkFavorites(confirming = false) {
    const snapshot = state.favorites
    const paths = [...snapshot]
    const batch = ++checkRequest
    const current = () => fileListDialog?.close === close && state.favorites === snapshot && checkRequest === batch
    cancelCleanup()
    missing = new Set()
    offline = new Set()
    checkStatus.textContent = paths.length ? T.favorites_checking : ''
    refreshMetadata(true)
    if (!paths.length) return false
    try {
      const result = await api.checkFavoritePaths(paths)
      if (!current()) return false
      if (!Array.isArray(result) || result.length !== paths.length ||
          paths.some((_, i) => !['present', 'missing', 'offline'].includes(result[i]))) {
        throw new Error('invalid_path_check')
      }
      missing = new Set(paths.filter((_, i) => result[i] === 'missing'))
      offline = new Set(paths.filter((_, i) => result[i] === 'offline'))
      checkStatus.textContent = missing.size ? T.favorites_missing_count(missing.size) : ''
      showFavoritesCleanup()
    } catch (error) {
      if (!current()) return false
      checkStatus.textContent = T.favorites_check_failed
      showFavoritesCleanup()
      // A missed change notification can invalidate the recheck as well as
      // the write. Only a user confirmation can trigger a follow-up reload.
      if (confirming && String(error).includes('favorites_changed')) throw error
      return false
    }
    draw(true)
    return true
  }

  function recentHeading({ period, count }) {
    const range = period === 'week' ? ` <small>${esc(T.recent_files_week_range)}</small>` : ''
    const label = period === 'pinned' ? T.quick_pinned : T.recent_files_groups[period]
    return `<h4 class="recent-file-group">${esc(label)} · ${fmt(count)}${range}</h4>`
  }

  function draw(checkOnly = false) {
    const active = document.activeElement
    const row = active?.closest('.recent-file')
    const index = Number(row?.dataset.i)
    const previous = files
    const path = previous[index]?.path
    const all = favorites ? sortFavorites(state.favorites, order, LANG) : recentRows
    // Search only changes membership. Keep original paths for every row action.
    if (favorites) drawGroups()
    const base = filterFileList(all, currentRule(), favorites ? state.favoriteGroups : null, scope)
    const now = new Date()
    const { matches, waiting, failed } = drawCollections(all, base, now)
    const canGroup = !favorites && (order === 'name' || order === 'size')
    if (groupDate) {
      groupDate.hidden = !canGroup
      groupDate.setAttribute('aria-pressed', String(canGroup && groupByDate))
    }
    const grouped = order === 'recent' || (canGroup && groupByDate)
    const prioritized = favorites ? matches : recentPinsFirst(matches)
    const headings = grouped && !waiting ? recentFileHeadings(prioritized, now, { pinnedFirst: true }) : null
    // Rows, actions, copies and downloads share this exact snapshot.
    files = waiting ? [] : favorites ? matches : sortRecentMatches(prioritized, order, {
      locale: LANG, metadata, headings, pinnedFirst: true,
    })
    list.setAttribute('aria-busy', String(waiting))
    count.textContent = historyState === 'error' ? ''
      : T.file_list_count(failed ? '—' : waiting ? '…' : fmt(files.length), historyState === 'loading' ? '…' : fmt(all.length))
    clear.hidden = !all.length || filtered()
    if (!favorites) drawPrune()
    cleanup.hidden = clear.hidden || (favorites ? !missing.size : recentCheck !== 'ready')
    if (favorites) {
      showFavoritesCleanup()
      checkStatus.hidden = filtered() && missing.size > 0
      if (undoState && (!sameFavorites(undoState.kept ?? [], [...state.favorites]) ||
          !sameFavoriteGroups(normalizeFavoriteGroups(undoState.groups, undoState.kept ?? []), state.favoriteGroups))) {
        setUndo([])
        status.textContent = ''
      }
    }
    // A background refresh can change the order even with the same filters.
    // Empty results also need fresh feedback when loading finishes.
    const sameRows = previous.length === files.length && files.every((file, i) => file.path === previous[i].path)
    if (!checkOnly || (!favorites && (!files.length || !sameRows))) {
      exportRequest++
      exportStatus.textContent = historyState === 'error' || waiting || failed || files.length ? ''
        : favorites ? T.favorites_export_empty : all.length ? T.recent_files_copy_no_matches : T.recent_files_copy_empty
    }
    for (const control of exportControls) control.disabled = !files.length
    if (!files.length && exportControls.includes(active)) filter.focus()
    for (const button of orders) button.setAttribute('aria-pressed', String(order === button.dataset.order))
    let empty = all.length ? T.file_list_no_matches : favorites ? T.favorites_empty : T.recent_files_empty
    if (historyState === 'loading') empty = T.recent_files_loading
    else if (historyState === 'error') empty = '' // The footer already reports the read failure.
    else if (availability !== 'all' && !pathStates) empty = T.recent_files_availability_pending
    else if (waiting) empty = T.file_collections_loading
    else if (all.length && nameInitial !== 'all') empty = T.recent_files_name_initial_empty(T.recent_files_name_initial_options[nameInitial])
    else if (all.length && nameLength !== 'all') empty = T.recent_files_name_length_empty(T.recent_files_name_length_options[nameLength])
    else if (all.length && nameFrequency !== 'all') empty = T.recent_files_name_frequency_empty(T.recent_files_name_frequency_options[nameFrequency])
    else if (all.length && availability !== 'all') empty = T.recent_files_availability_empty
    else if (all.length && folder !== 'all') empty = T.recent_files_folder_empty
    else if (all.length && openCountPeriod !== 'all') empty = T.recent_files_open_count_empty(T.recent_files_open_counts[openCountPeriod])
    else if (all.length && recentPeriod !== 'all') empty = T.recent_files_time_empty(T.recent_files_time[recentPeriod])
    else if (all.length && extension !== 'all') empty = T.recent_files_extension_empty
    else if ((all.length || favorites) && hasFacets()) empty = T.file_collections_empty(Object.values(selection)
      .filter(key => key !== 'all').map(key => T.file_collections[key]).join(' · '))
    list.innerHTML = files.map(({ path, openCount, lastOpened }, i) => {
      const group = headings?.get(i)
      const name = path.split('/').pop()
      const state = pathStates?.get(path)
      const pathStatus = favorites
        ? missing.has(path) ? T.favorites_missing : offline.has(path) ? T.favorites_offline : ''
        : state && state !== 'present' ? T.recent_files_availability_options[state] : ''
      const size = order === 'size' ? recentFileSize(metadata, path) : null
      const sizeLabel = size === null ? '' : size < 0 ? T.recent_files_size_unknown : bytes(size)
      const detail = favorites ? pathStatus
        : [pathStatus, sizeLabel, T.recent_files_count(fmt(openCount)), dates.format(lastOpened)].filter(Boolean).join(' · ')
      return `${group ? recentHeading(group) : ''}<div class="recent-file" data-i="${i}">
        <button class="recent-file-open" data-a="open" title="${escFileText(path)}" aria-label="${escFileText(T.menu_open + ' · ' + path + (detail ? ' · ' + detail : ''))}">
          <b>${escFileText(name)}</b><code>${escFileText(path)}</code>${detail ? `<small${missing.has(path) ? ' class="favorite-missing"' : ''}>${esc(detail)}</small>` : ''}</button>
        ${favorites ? groupPicker(path) : recentPinButton({ path, pinned: files[i].pinned }) + favoriteButton(path)}
        <button class="saved-act danger" data-a="remove" aria-label="${escFileText(removeLabel + ' · ' + path)}">${removeLabel}</button>
      </div>`
    }).join('') || `<div class="saved-empty">${empty}</div>`
    if (row) {
      const same = files.findIndex(file => file.path === path)
      const next = same < 0 ? Math.min(index, files.length - 1) : same
      const target = next >= 0 && $(`[data-i="${next}"] [data-a="${active.dataset.a}"]`, list)
      if (target) target.focus()
      else filter.focus()
    } else if ((active === clear && clear.hidden) || (active === undo && undo?.hidden) ||
      (active === cleanup && cleanup?.hidden)) filter.focus()
  }
  function drawPrune() {
    const folders = recentCleanupFolders(recentRows)
    // Keep an emptied scope selected rather than silently switching targets.
    if (pruneChoice.startsWith('/') && !folders.includes(pruneChoice)) folders.push(pruneChoice)
    const options = Object.entries(T.recent_prune_ranges).map(([value, label]) =>
      `<option value="${value}">${esc(label)}</option>`).join('') +
      (folders.length ? `<optgroup label="${esc(T.recent_prune_folders)}">` +
        folders.map(path => `<option value="${esc(path).replaceAll('\r', '&#13;').replaceAll('\n', '&#10;')}">${esc(path)}</option>`).join('') + '</optgroup>' : '')
    if (pruneScope.innerHTML !== options) pruneScope.innerHTML = options
    pruneScope.value = pruneChoice
    const { count, pins } = recentCleanupPlan(recentRows, pruneChoice)
    const ready = historyState === 'ready' && !refreshFailure
    pruneScope.disabled = clearingRecent || !ready || !recentRows.length
    if (!pruneApply.classList.contains('armed')) {
      pruneApply.disabled = pruneScope.disabled || !count
      pruneApply.textContent = T.recent_prune_remove(count)
    }
    pruneUndo.hidden = !recentUndo
    pruneUndo.disabled = clearingRecent || !recentUndo
    const scope = T.recent_prune_ranges[pruneChoice] ?? pruneChoice
    prunePreview.textContent = historyState === 'loading' ? T.recent_files_loading
      : !ready ? T.recent_files_error : !recentRows.length ? T.recent_files_empty
      : count ? T.recent_prune_preview(scope, count, pins) : T.recent_prune_none(scope)
  }
  function showRecentCleanup() {
    if (cleanup.classList.contains('armed')) return
    cleanup.textContent = checkLabels[recentCheck] || T.recent_files_cleanup(missing.size)
    cleanup.disabled = clearingRecent || recentCheck !== 'ready' || !missing.size
  }
  async function checkRecentPaths(id, retryOnChange) {
    recentCheck = 'checking'
    showRecentCleanup()
    draw(true)
    try {
      const states = await api.checkRecentPaths(source)
      if (id !== request) return
      if (!Array.isArray(states) || states.length !== source.length ||
          source.some((_, i) => !availabilityStates.includes(states[i]))) throw new Error('invalid_path_check')
      // Join before sorting or filtering. Only confirmed negatives allow cleanup.
      pathStates = new Map(source.map(({ path }, i) => [path, states[i]]))
      missing = new Set(source.filter((_, i) => states[i] === 'missing').map(file => file.path))
      recentCheck = 'ready'
    } catch (error) {
      if (id !== request) return
      // A peer may have edited the history between the read and the probe.
      // Refresh once, without retrying a conflict or a post-write reload.
      if (retryOnChange && String(error).includes('recent_files_changed')) {
        return refresh(T.recent_files_recheck)
      }
      recentCheck = 'failed'
    }
    draw(true)
    showRecentCleanup()
  }
  function setRecentSource(values) {
    // Keep the original snapshot for path checks and conditional edits.
    // Use the same valid rows for empty-history recovery and rendering.
    source = values
    recentRows = normalizeRecentFiles(values)
    if (recentUndo && !sameRecentFiles(recentRows, recentUndo.kept)) {
      recentUndo = null
      status.textContent = T.recent_prune_changed
    }
    if (!recentRows.length) {
      availability = 'all'
      nameFrequency = 'all'
      nameLength = 'all'
      nameInitial = 'all'
    }
  }
  async function refresh(notice = '') {
    if (fileListDialog?.close !== close) return
    const id = ++request
    if (notice) status.textContent = notice
    if (!favorites) {
      cancelAll()
      cancelCleanup()
      cancelPrune()
      missing = new Set()
      pathStates = null
      recentCheck = 'unchecked'
      showRecentCleanup()
      if (historyState !== 'ready') {
        historyState = 'loading'
        if (!notice) status.textContent = ''
      }
      draw(true)
    }
    try {
      if (favorites) { await refreshFavorites(); return }
      const values = await api.recentFiles()
      if (id !== request) return
      // A successful retry retires its own warning, leaving newer feedback untouched.
      if (refreshFailure && status.textContent === refreshFailure.message) status.textContent = refreshFailure.notice
      refreshFailure = null
      historyState = 'ready'
      setRecentSource(values)
      if (!recentRows.length) {
        recentCheck = 'ready'
        pathStates = new Map()
        showRecentCleanup()
      }
      await refreshMetadata(true)
      if (id !== request) return
      if (recentRows.length) await checkRecentPaths(id, !notice)
    } catch {
      if (id !== request) return
      status.textContent = notice ? notice + ' ' + T.recent_files_refresh_failed : errorMessage
      if (!favorites) {
        refreshFailure = { message: status.textContent, notice }
        if (historyState === 'loading') historyState = 'error'
        recentCheck = 'failed'
        // The last successful probe no longer describes a verified list.
        draw(true)
        showRecentCleanup()
      }
    }
  }
  // Retire confirmed removals before re-reading, even if that read fails.
  // Never apply an older acknowledgement to a newer history snapshot.
  function refreshAfterRemoval(expected, kept, notice) {
    if (fileListDialog?.close !== close) return
    if (source === expected && kept) setRecentSource(kept)
    return refresh(notice)
  }
  for (const button of orders) button.onclick = () => {
    cancelClear()
    if (!favorites && order === button.dataset.order) return
    order = button.dataset.order
    if (favorites) {
      if (!saveFavoriteOrder(order)) status.textContent = T.favorites_order_error
      else if (status.textContent === T.favorites_order_error) status.textContent = ''
    }
    draw()
    list.scrollTop = 0
  }
  if (groupDate) groupDate.onclick = () => {
    if (groupDate.hidden) return
    cancelClear()
    groupByDate = !groupByDate
    draw()
    list.scrollTop = 0
  }
  list.onclick = async e => {
    const button = e.target.closest('[data-a]')
    const file = files[button?.closest('.recent-file')?.dataset.i]
    if (!file || busy || button.dataset.a === 'group' || e.detail > 1) return
    cancelClear()
    busy = true
    status.textContent = ''
    const opening = button.dataset.a === 'open'
    const pinning = button.dataset.a === 'pin' && !file?.pinned
    try {
      if (opening) {
        historyResults.cancel()
        if (await api.open(file.path) === false) status.textContent = T.recent_files_unsaved
        else if (!favorites) await refresh()
      } else if (!favorites && button.dataset.a === 'pin') {
        await api.setRecentFilePinned(file.path, pinning)
        await refresh(pinning ? T.quick_pin_success : T.quick_unpin_success)
      } else if (favorites || button.dataset.a === 'favorite') {
        const pinned = !favorites && !state.favorites.has(file.path)
        await changeFavorite(file.path, pinned, message => { status.textContent = message })
      } else {
        const expected = source
        await api.deleteRecentFile(file.path)
        await refreshAfterRemoval(expected, expected.filter(row => row.path !== file.path), T.recent_files_removed)
      }
    } catch (error) {
      const reason = String(error)
      status.textContent = pinning || button.dataset.a === 'pin'
        ? (pinning ? T.quick_pin_error : T.quick_unpin_error)
        : !opening ? errorMessage
        : reason.includes('moved') ? T.recent_files_missing(file.path.split('/').pop())
        : reason.includes('offline') ? T.offline_action : T.action_error
    } finally { busy = false }
  }
  async function cleanRecentFiles() {
    const elapsed = Date.now() - recentArmedAt
    if (busy || cleanup.hidden || filtered() || !missing.size || elapsed < 0 || elapsed >= ARM_TIMEOUT_MS) return
    busy = true
    clear.disabled = true
    const expected = source, targets = missing
    try {
      const removed = await api.removeMissingRecentFiles(expected, [...targets])
      const notice = T.recent_files_cleaned(removed)
      if (fileListDialog?.close !== close) return toast(notice)
      const kept = removed === targets.size ? expected.filter(file => !targets.has(file.path)) : null
      if (kept) recentUndo = { previous: expected, kept: normalizeRecentFiles(kept) }
      await refreshAfterRemoval(expected, kept && recentUndo.kept, notice)
    } catch (error) {
      if (fileListDialog?.close !== close) return
      if (String(error).includes('recent_files_changed')) {
        await refresh(T.recent_files_recheck)
      } else status.textContent = errorMessage
    } finally {
      busy = clear.disabled = false
      if (fileListDialog?.close === close) filter.focus()
    }
  }
  async function cleanFavorites() {
    if (busy || cleanup.hidden || !missing.size) return
    busy = true
    try {
      const confirmed = [...missing]
      const paths = [...state.favorites]
      const groups = state.favoriteGroups
      if (!await checkFavorites(true) || filtered()) return
      if (!sameFavorites(confirmed, [...missing])) {
        status.textContent = T.favorites_recheck
        return
      }
      const kept = paths.filter(path => !missing.has(path))
      const next = normalizeFavoriteGroups(groups, kept)
      await api.replaceFavoritesIfUnchanged(paths, kept, { expected: groups, next })
      await refreshFavorites(kept, next)
      if (fileListDialog?.close !== close) return
      if (sameFavorites(kept, [...state.favorites]) && sameFavoriteGroups(next, state.favoriteGroups)) {
        setUndo(paths, kept, groups)
        status.textContent = offline.size
          ? T.favorites_cleaned_partial(confirmed.length, offline.size)
          : T.favorites_cleaned(confirmed.length)
      } else {
        setUndo([])
        status.textContent = T.favorites_completed_changed
      }
    } catch (error) {
      await favoriteWriteError(error)
    } finally {
      busy = false
      if (fileListDialog?.close === close) filter.focus()
    }
  }
  if (!favorites) cleanup.onkeydown = e => {
    if (e.key === 'Enter' && e.repeat) e.preventDefault()
  }
  const cancelCleanup = favorites
    ? armed(cleanup, T.favorites_cleanup_confirm, cleanFavorites, '', () => { cancelAll(); cancelDelete?.() })
    : armed(cleanup, () => T.recent_files_cleanup_confirm(missing.size), cleanRecentFiles, '', () => {
      cancelAll()
      cancelPrune()
      recentArmedAt = Date.now()
      status.textContent = ''
    }, showRecentCleanup)
  async function commitRecentPlan(target, restoring = false) {
    if (!target || busy || clearingRecent) return
    const { previous, kept } = target
    const expected = restoring ? kept : previous
    const next = restoring ? previous : kept
    const removed = previous.length - kept.length
    clearingRecent = busy = true
    clear.disabled = true
    showRecentCleanup()
    drawPrune()
    try {
      if (!next.length && !restoring) await api.clearRecentFiles(expected)
      else await api.replaceRecentFilesIfUnchanged(expected, next)
      const notice = restoring ? T.recent_prune_restored(removed)
        : !next.length ? T.recent_files_cleared : T.recent_prune_done(removed)
      if (fileListDialog?.close !== close) return toast(notice)
      recentUndo = restoring ? null : { previous, kept }
      await refreshAfterRemoval(expected, next, notice)
    } catch (error) {
      if (fileListDialog?.close !== close) return
      if (String(error).includes('recent_files_changed')) {
        recentUndo = null
        await refresh(T.recent_prune_changed)
      } else status.textContent = errorMessage
    } finally {
      clearingRecent = busy = clear.disabled = false
      if (fileListDialog?.close === close) {
        showRecentCleanup()
        drawPrune()
        if (recentUndo) pruneUndo.focus()
        else filter.focus()
      }
    }
  }
  const cancelPrune = favorites ? () => {} : armed(pruneApply,
    () => T.recent_prune_confirm(pruneTarget.count, pruneTarget.pins), async () => {
      if (!pruneTarget || busy) return
      const fresh = recentCleanupPlan(recentRows, pruneChoice)
      const elapsed = Date.now() - pruneTarget.at
      if (elapsed < 0 || elapsed >= ARM_TIMEOUT_MS || pruneTarget.previous !== source ||
          !sameRecentFiles(fresh.kept, pruneTarget.kept)) {
        status.textContent = T.recent_prune_changed
        return
      }
      await commitRecentPlan(pruneTarget)
    }, '', () => {
      cancelAll()
      cancelCleanup()
      cancelRuleDelete()
      pruneTarget = { previous: source, at: Date.now(), ...recentCleanupPlan(recentRows, pruneChoice) }
    }, () => { pruneTarget = null; drawPrune() })
  if (!favorites) {
    pruneScope.onchange = () => {
      const choice = pruneScope.value
      cancelClear()
      pruneChoice = choice
      drawPrune()
    }
    pruneUndo.onclick = () => {
      if (!recentUndo || busy || pruneUndo.disabled) return
      cancelClear()
      return commitRecentPlan(recentUndo, true)
    }
    clear.onkeydown = pruneApply.onkeydown = e => {
      if (e.key === 'Enter' && e.repeat) e.preventDefault()
    }
  }
  const cancelAll = armed(clear, favorites ? T.favorites_clear_confirm
    : () => T.recent_prune_confirm(recentRows.length, recentRows.filter(row => row.pinned).length), async () => {
    if (busy || clear.hidden) return
    if (!favorites) return commitRecentPlan({ previous: source, kept: [] })
    busy = true
    try {
      const groups = state.favoriteGroups, next = normalizeFavoriteGroups(groups, [])
      const previous = await api.clearFavorites(groups)
      await refreshFavorites([], next)
      if (fileListDialog?.close !== close) return
      const changed = state.favorites.size || !sameFavoriteGroups(next, state.favoriteGroups)
      if (!changed) setUndo(previous, undefined, groups)
      else setUndo([])
      status.textContent = changed ? T.favorites_completed_changed : T.favorites_cleared
      if (fileListDialog?.close === close) filter.focus()
    } catch (error) {
      await favoriteWriteError(error)
    } finally { busy = false }
  }, '', () => { cancelPrune(); cancelCleanup(); cancelDelete?.() })
  function cancelClear() {
    cancelPrune()
    cancelDelete?.()
    cancelRuleDelete()
    cancelAll()
    cancelCleanup()
  }
  fileListDialog = {
    close, refresh, refreshMetadata, invalidateGroupTransfer,
    rulesChanged() {
      // A name can be reused in another window. Retire actions bound to the
      // vanished id, keeping the user's filters and any unrelated focus.
      if (activeId && !activeRule()) {
        activeId = null
        cancelRuleDelete()
        if (editingRule?.rule.id) closeRuleEditor(ruleEditor.contains(document.activeElement))
        if ([duplicateRule, renameRule, deleteRule].includes(document.activeElement)) saveRule.focus()
        // The local delete handler reports its own result after the write.
        if (!deleteRule.disabled) ruleFeedback.textContent = T.file_rule_changed
        draw()
      }
      drawRule()
    },
    favoritesChanged: favorites ? checkFavorites : draw,
    recentChanged() { if (!favorites) return refresh() },
    indexChanged() {
      clearTimeout(indexTimer)
      indexTimer = setTimeout(refreshMetadata, 300)
    },
  }
  scheduleMidnight()
  refresh()
}

const sessions = sessionStore()
let resumeSessions = true, sessionTimer, sessionWriteFailed = false, pendingSession = null

function currentSession() {
  return captureSession(state, searchTimeline.layout(), searchFolders.layout(),
    searchSelection?.key === selectionKey(state))
}

function flushSession() {
  if (!sessionTimer) return
  clearTimeout(sessionTimer)
  sessionTimer = null
  if (!resumeSessions || pendingSession || state.view !== 'search' || !searchTimeline || !searchFolders) return
  try {
    sessions.remember(currentSession())
    sessionWriteFailed = false
  } catch {
    if (!sessionWriteFailed) toast(T.sessions.storage)
    sessionWriteFailed = true
  }
}

function queueSession() {
  if (!resumeSessions || !state.ready || state.view !== 'search') return
  clearTimeout(sessionTimer)
  sessionTimer = setTimeout(flushSession, 200)
}

function restoreSession(session) {
  if ((session.semantic && !semReady()) ||
      (session.matchMode !== 'all' && state.snapshot?.config.content_search === false)) {
    toast(T.sessions.unavailable)
    return false
  }
  clearTimeout(sessionTimer)
  sessionTimer = null
  historyResults.cancel()
  forgetSavedSearch()
  Object.assign(state, sessionFields(session), {
    view: 'search', hits: [], selectedPaths: new Set(), selectionAnchor: null, sel: 0,
    collection: null, customCollection: null, searchHistorySuggestionsDismissed: true,
  })
  movePill()
  render({ session })
  return true
}

function sessionDialog() {
  showSessions({
    store: sessions, opener: $('#workspace-sessions'), capture: currentSession, restore: restoreSession,
    resume: resumeSessions,
    setResume(enabled) {
      sessions.remember(enabled ? currentSession() : false)
      resumeSessions = enabled
      sessionWriteFailed = false
    },
  })
}

function viewSearch(v, session) {
  if (!semReady()) state.semantic = false
  if (state.semantic || state.snapshot?.config?.content_search === false) state.matchMode = 'all'
  v.classList.toggle('semantic', state.semantic)
  // Full Disk Access missing (or taken back later): say what it costs, offer the fix.
  const snap = state.snapshot
  if (snap?.config.scope_needs_review) {
    const b = h(`<div class="notice" role="alert"><span>${esc(T.scope_warning)}</span><button class="btn small primary">${esc(T.settings_title)}</button></div>`)
    $('.primary', b).onclick = () => go('settings')
    v.append(b)
  } else if (snap && !snap.fullDiskAccess && !snap.firstRun && !sessionStorage.getItem('fda-later')) {
    const b = h(`<div class="notice" role="alert">${ICON.shield}<span>${T.fda_banner}</span><button class="btn small primary">${T.fda_fix}</button><button class="btn small" data-a="later">${T.later}</button></div>`)
    $('.primary', b).onclick = () => grantFda()
    $('[data-a="later"]', b).onclick = () => { sessionStorage.setItem('fda-later', '1'); b.remove() }
    v.append(b)
  }
  v.append(h(`<div class="searchbar ${state.query ? 'has-q' : ''}" role="search" aria-label="${esc(T.aria_search)}">${state.semantic ? SPARK : ICON.search}
      <input id="q" aria-describedby="syntax-warning" spellcheck="false" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="results" aria-expanded="true" aria-label="${esc(T.aria_search)}" placeholder="${esc(searchPh())}" value="${esc(state.query)}" />
      <span class="meta" id="meta" aria-live="polite"></span><button class="clear" id="clear" tabindex="${state.query ? 0 : -1}" aria-label="${esc(T.aria_clear)}">${ICON.x}</button>
      ${!state.semantic && !state.group ? `<button class="btn small" id="query-builder" aria-haspopup="dialog">${esc(T.builder.title)}</button>` : ''}
      <button class="save-search btn small" id="save-search" aria-haspopup="dialog" ${canSaveSearch() ? '' : 'disabled'}>${ICON.plus}${state.group ? T.collection_save : T.search_save}</button>
      <button class="help" id="syntax" title="${esc(T.syntax_btn)}" aria-label="${esc(T.syntax_btn)}">?</button>
      ${semReady() ? `<button class="sem ${state.semantic ? 'on' : ''}" id="sem" title="⌘J" aria-label="${esc(T.sem_btn)}">${SPARK}<span>${T.sem_btn}</span></button>` : ''}</div>`))
  if (!state.semantic && state.snapshot?.config?.content_search !== false) {
    const scope = h(scopeMarkup(state))
    scope.onchange = () => {
      state.matchMode = $('select', scope).value
      state.matchCase = $('#match-case', scope)?.checked ?? state.matchCase
      state.wholeWord = $('#whole-word', scope)?.checked ?? state.wholeWord
      historyResults.cancel()
      forgetSavedSearch()
      clearResultSelection()
      render()
    }
    v.append(scope)
  }
  if (state.group) {
    const label = isSetGroup(state.group) ? T.search_sets[state.group.mode]
      : T.conditions.active(T.conditions[state.group.mode], state.group.conditions.length)
    const active = h(`<button class="btn small" id="clear-conditions">${esc(label)} ×</button>`)
    active.onclick = () => { state.resultTime = null; state.resultParent = null; state.resultType = 'all'; state.group = undefined; render() }
    v.append(active)
  }
  v.append(h('<div class="syntax-warning" id="syntax-warning" role="status" aria-live="polite" hidden></div>'))
  v.append(h('<div class="search-history-suggestions" id="search-suggestions" role="region" aria-live="polite" hidden></div>'))
  v.append(savedSearchesView())
  syncSavedSearchDay()
  v.append(searchHistoryView())
  v.append(h('<div class="saved-health" id="saved-health" role="status" hidden></div>'))
  const chips = h(`<div class="chips" id="chips" role="group" aria-label="${esc(T.aria_filter)}"></div>`); v.append(chips)
  v.append(h(`<div class="toolbar"><div class="result-meta"><span id="count" aria-live="polite"></span><span class="selection-meta" id="selected-count" aria-live="polite"></span></div><div class="batch-actions" id="batch-actions" role="group" aria-label="${esc(T.selection_actions)}">
    <button class="btn small" id="workspace-sessions" aria-haspopup="dialog">${esc(T.sessions.title)}</button>
    <button class="btn small" id="transfer-log" aria-haspopup="dialog">${T.file_transfer.log}</button>
    <button class="btn small" id="storage-analysis">${esc(T.storage_analysis.title)}</button>
    <button class="btn small" id="find-duplicates" aria-haspopup="dialog" disabled>${T.find_duplicates}</button>
    <button class="btn small" id="batch-archive" aria-haspopup="dialog">${esc(T.archives.title)}</button>
    <button class="btn small" id="browse-zip" aria-haspopup="dialog" hidden>${esc(T.zip_browser.title)}</button>
    <button class="btn small" id="file-relations" aria-haspopup="dialog" title="${esc(T.relations.choose)}" disabled>${esc(T.relations.title)}</button>
    <button class="btn small" id="file-tags" aria-haspopup="dialog" disabled>${esc(T.file_tags.title)}</button>
    <button class="btn small" id="batch-metadata" aria-haspopup="dialog" disabled>${esc(T.metadata.title)}</button>
    <button class="btn small" id="batch-rename" aria-haspopup="dialog" disabled>${T.rename.title}</button>
    <button class="btn small" id="batch-transfer" aria-haspopup="dialog" disabled>${T.file_transfer.title}</button>
    <button class="btn small" id="file-integrity" aria-haspopup="dialog">${T.integrity.title}</button>
    <button class="btn small" id="text-compare" aria-haspopup="dialog">${esc(T.text_compare.title)}</button>
    <button class="btn small" id="undo-rename" aria-haspopup="dialog" ${lastRename ? '' : 'hidden'}>${T.rename.undo}</button>
    ${selectionButtons()}
  </div><div class="result-view-actions">
    <button class="btn small" id="triage-board" aria-haspopup="dialog" disabled>${esc(T.triage.title)}</button>
    <button class="btn small" id="metadata-board" aria-haspopup="dialog">${esc(T.board.title)}</button>
    <button class="btn small" id="tag-rules" aria-haspopup="dialog">${esc(T.tag_rules.heading)}</button>
    <select class="tagin" id="tag-filter" aria-label="${esc(T.file_tags.filter)}" aria-controls="results"></select>
    <button type="button" class="btn small" id="timeline-toggle" aria-controls="timeline-panel" aria-expanded="false">${esc(T.result_timeline.title)}</button>
    <button type="button" class="btn small" id="folders-toggle" aria-controls="folders-panel" aria-expanded="false">${esc(T.folder_summary.title)}</button>
    <button type="button" class="btn small" id="organize" aria-haspopup="dialog">${esc(T.organize_rules.title)}</button>
    <button type="button" class="btn small" id="cold-archive" aria-haspopup="dialog">${esc(T.cold_archive.title)}</button>
    <button type="button" class="btn small" id="folder-sync" aria-haspopup="dialog">${esc(T.folder_sync.title)}</button>
    <button type="button" class="btn small" id="index-subscriptions" aria-haspopup="dialog">${esc(T.subscriptions.title)}</button>
    <button type="button" class="btn small" id="directory-snapshots" aria-haspopup="dialog">${esc(T.directory_snapshots.title)}</button>
    <button type="button" class="btn small" id="permission-audit" aria-haspopup="dialog">${esc(T.permission_audit.title)}</button>
    <button class="btn small" id="result-layout" aria-pressed="${state.resultLayout === 'grouped'}">${T.result_group_toggle}</button><div class="seg" id="seg" role="group" aria-label="${esc(T.aria_sort)}"><div class="seg-pill"></div>${
    Object.entries(T.sort).map(([k, l]) => `<button data-s="${k}" aria-pressed="${k === state.sort}">${l}</button>`).join('')}</div></div>`))
  const types = h(`<div class="result-types" id="result-types" role="group" aria-label="${esc(T.result_filter)}"></div>`)
  for (const type of resultTypes) {
    const button = h(`<button type="button" id="result-type-${type}" aria-pressed="false" aria-controls="results" title="${esc(T.result_filter)}">${esc(T.result_groups[type])} <b id="result-n-${type}">…</b></button>`)
    button.onclick = () => {
      state.resultType = state.resultType === type ? 'all' : type
      runSearch(true)
    }
    types.append(button)
  }
  v.append(types)
  v.append(h(timelineMarkup()))
  searchTimeline = timelinePanel({
    layout: session?.timeline, onChange: queueSession,
    current: () => state.resultTime,
    semantic: () => state.semantic,
    read: () => state.semantic ? summarizeDays(state.hits)
      : api.searchTimeline(keywordRequest(state.query, 80, state), state.resultType, state.resultParent, state.resultTag),
    select: group => {
      state.resultTime = group
      return runSearch(true)
    },
  })
  v.append(h(folderMarkup()))
  searchFolders = folderPanel({
    layout: session?.folders, onChange: queueSession,
    parent: () => state.resultParent,
    semantic: () => state.semantic,
    read: () => state.semantic ? summarizeFolders(state.hits)
      : api.searchFolders(keywordRequest(state.query, 80, state), state.resultType, state.resultTag, state.resultTime?.range),
    select: parent => {
      state.resultParent = parent
      return runSearch(true)
    },
  })
  const res = h(`<div class="results" id="results" role="listbox" aria-multiselectable="true" aria-label="${esc(T.aria_results)}"><div class="sel" id="sel"></div><div id="rows"></div></div>`); v.append(res)
  v.append(h(`<div class="hint"><span><kbd>↵</kbd>${T.hint_open}</span><span><kbd>⌘↵</kbd>${T.hint_reveal}</span><span><kbd>${T.key_space}</kbd>${T.hint_select}</span><span><kbd>⇧ ${T.key_space}</kbd>${T.hint_ql}</span><span><kbd>⌘C</kbd>${T.hint_copy}</span></div>`))

  const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length)
  let deb
  q.addEventListener('focus', () => { state.searchHistorySuggestionsDismissed = false; renderSearchSuggestions() })
  q.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== q) renderSearchSuggestions() }, 0))
  q.addEventListener('keydown', e => dismissSearchHistorySuggestions(e, q))
  q.addEventListener('input', () => {
    historyResults.begin()
    closeResultDuplicates?.(false)
    $('#find-duplicates').disabled = true
    $('#triage-board').disabled = true
    clearResultSelection()
    const edit = ++state.seq
    pendingSession = null
    state.resultParent = null
    state.resultTime = null
    searchTimeline?.reset()
    searchFolders?.reset()
    state.more = false
    forgetSavedSearch()
    state.resultType = 'all'
    updateResultTypes(null)
    state.query = q.value; state.searchHistorySuggestionsDismissed = false; $('.searchbar').classList.toggle('has-q', !!q.value); $('#clear').tabIndex = q.value ? 0 : -1; $('#save-search').disabled = !canSaveSearch()
    renderSyntaxWarning()
    renderSearchSuggestions()
    queueSession()
    clearTimeout(deb)
    deb = setTimeout(() => {
      // A pinned shortcut can replace this input and start its own search.
      if (state.view === 'search' && state.seq === edit) runSearch(true)
    }, 60)
  })
  $('#clear').onclick = () => { historyResults.cancel(); forgetSavedSearch(); state.resultTime = null; state.resultParent = null; state.resultType = 'all'; q.value = ''; state.query = ''; state.searchHistorySuggestionsDismissed = false; $('.searchbar').classList.remove('has-q'); $('#clear').tabIndex = -1; $('#save-search').disabled = !canSaveSearch(); renderSyntaxWarning(); renderSearchSuggestions(); runSearch(true); q.focus() }
  const builder = $('#query-builder')
  if (builder) builder.onclick = () => openQueryBuilder(builder, openedSavedSearch, currentPreset())
  $('#save-search').onclick = () => presetDialog('search')
  $('#workspace-sessions').onclick = sessionDialog
  $('#find-duplicates').onclick = showResultDuplicates
  $('#browse-zip').onclick = () => zipDialog()
  $('#file-relations').onclick = () => {
    if (state.selectedPaths.size !== 1) return
    const [path] = state.selectedPaths
    return showFileRelations(path, $('#file-relations'), act)
  }
  $('#file-tags').onclick = () => fileTagsDialog()
  $('#batch-metadata').onclick = () => metadataDialog()
  $('#triage-board').onclick = openTriageBoard
  $('#metadata-board').onclick = () => showMetadataBoard($('#metadata-board'), metadataSaved)
  $('#tag-rules').onclick = tagRulesDialog
  $('#tag-filter').onchange = event => {
    state.resultTag = event.target.value
    state.resultParent = null
    runSearch(true)
  }
  refreshTagFilter()
  $('#batch-rename').onclick = () => renameDialog()
  $('#batch-archive').onclick = archiveDialog
  $('#batch-transfer').onclick = () => transferDialog()
  $('#file-integrity').onclick = integrityDialog
  $('#text-compare').onclick = () => showTextCompare($('#text-compare'), downloadFile)
  $('#transfer-log').onclick = () => transferDialog(true)
  $('#storage-analysis').onclick = () => go('storage')
  $('#organize').onclick = organizeDialog
  $('#cold-archive').onclick = coldArchiveDialog
  $('#folder-sync').onclick = folderSyncDialog
  $('#index-subscriptions').onclick = () => showSubscriptions(() => $('#index-subscriptions')?.focus())
  $('#directory-snapshots').onclick = directorySnapshotDialog
  $('#permission-audit').onclick = () => showPermissionAudit($('#permission-audit'), state.hits, state.selectedPaths)
  $('#undo-rename').onclick = () => { if (lastRename) renameDialog(lastRename) }
  $('#result-layout').onclick = toggleResultLayout
  bindSelectionActions('', state, () => {
    clearResultSelection()
    // The clear button just became disabled. Keep keyboard focus in the list.
    searchSelection?.row?.focus()
  })
  const sem = $('#sem'); if (sem) sem.onclick = () => toggleSemantic()
  const sx = $('#syntax'); if (sx) sx.onclick = () => ($('#menu.syntax') ? closeMenu() : syntaxMenu(sx))
  $('#seg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.dataset.s === state.sort) return; forgetSavedSearch(); state.sort = b.dataset.s; moveSeg(); runSearch(true) })
  res.addEventListener('scroll', () => { if (canLoadMore() && res.scrollTop + res.clientHeight > res.scrollHeight - 300) loadMore() })
  bindRows(res)
  bindResultGroups(res)
  renderSyntaxWarning(); renderChips(); moveSeg(); renderSelectionToolbar(); renderSearchSuggestions(); runSearch(true, session)
}
function toggleSemantic(on = !state.semantic) {
  if (on && !semReady()) { toast(T.sem_unavailable, { label: T.state_action_settings, run: () => go('settings') }); return }
  forgetSavedSearch()
  state.group = undefined
  state.resultType = 'all'
  state.resultParent = null
  state.resultTime = null
  state.semantic = on; state.kinds.clear(); render()
}
function moveSeg() {
  const seg = $('#seg'); if (!seg) return
  seg.querySelectorAll('button').forEach(b => {
    const on = b.dataset.s === state.sort
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on)
  })
  const on = $(`button[data-s="${state.sort}"]`, seg), pill = $('.seg-pill', seg)
  pill.style.left = on.offsetLeft + 'px'; pill.style.width = on.offsetWidth + 'px'
}
function renderChips() {
  const el = $('#chips'); if (!el) return
  if (!el.children.length) {
    const all = h(`<button class="chip" data-k="" aria-pressed="true"><i aria-hidden="true" style="background:var(--text-2);box-shadow:none"></i>${T.all}<b></b></button>`)
    el.append(all)
    for (const k of KINDS) el.append(h(`<button class="chip" data-k="${k}" aria-pressed="false" style="--c:${kc(k)}"><i aria-hidden="true"></i>${T.kind[k]}<b data-v="0">0</b></button>`))
    el.addEventListener('click', e => {
      const b = e.target.closest('.chip'); if (!b) return
      const k = b.dataset.k
      if (!k && !state.kinds.size) return
      forgetSavedSearch()
      state.resultType = 'all'
      if (!k) state.kinds.clear()
      else if (e.metaKey || e.shiftKey) state.kinds.has(k) ? state.kinds.delete(k) : state.kinds.add(k)
      else state.kinds = state.kinds.has(k) && state.kinds.size === 1 ? new Set() : new Set([k])
      renderChips(); runSearch(true)
    })
  }
  if ($('#save-search')) $('#save-search').disabled = !canSaveSearch()
  let sum = 0
  el.querySelectorAll('.chip').forEach(c => {
    const k = c.dataset.k
    const on = k ? state.kinds.has(k) : state.kinds.size === 0
    c.classList.toggle('on', on); c.setAttribute('aria-pressed', on)
    if (k) { const n = state.counts[k] || 0; sum += n; tween($('b', c), n, { dur: 500 }); c.classList.toggle('zero', n === 0) }
  })
  tween($('.chip[data-k=""] b', el), sum, { dur: 500 })
}
function updateResultTypes(counts, status = 'pending') {
  resultTypes.forEach((type, i) => {
    const button = $('#result-type-' + type)
    button.setAttribute('aria-pressed', state.resultType === type)
    button.setAttribute('aria-busy', !counts && status === 'pending')
    button.disabled = status === 'unavailable'
    button.title = button.disabled ? T.result_unavailable : T.result_filter
    $('#result-n-' + type).textContent = counts ? fmt(counts[i]) : status === 'pending' ? '…' : '—'
  })
}

async function runSearch(reset, session) {
  // Never append a new day's page to the previous day's rows.
  const period = refreshPeriod(state.resultTime)
  if (period !== state.resultTime) {
    state.resultTime = period
    reset = true
  }
  if (reset) {
    searchTimeline?.reset()
    searchFolders?.reset()
    clearSavedHealth($('#saved-health'))
    updateResultTypes(null)
    if (closeResultDuplicates) {
      closeResultDuplicates(false)
      $('#q')?.focus()
    }
    const find = $('#find-duplicates')
    if (find) find.disabled = true
    const triage = $('#triage-board')
    if (triage) triage.disabled = true
  }
  if (reset) {
    const key = selectionKey(state)
    // A same-query index refresh supersedes the request, but still needs
    // to finish the restore. An edit or a new view cancels it entirely.
    if (session) pendingSession = { key, session }
    else if (pendingSession?.key === key) session = pendingSession.session
    else pendingSession = null
    if (searchSelection?.key !== key) clearResultSelection()
  }
  const seq = ++state.seq
  try { await fetchResults(reset, seq, session) }
  catch {
    if (seq !== state.seq || state.view !== 'search') return
    if (reset) {
      pendingSession = null
      searchTimeline?.reset(true)
      searchFolders?.reset(true)
      clearResultSelection()
      searchSelection = null
      state.hits = []; state.sel = 0; state.total = 0; state.counts = {}; state.more = false
      renderChips()
      updateResultTypes(null, 'failed')
      const emptyState = { id: 'search-error', actions: ['retry'] }
      $('#rows').innerHTML = emptyStateHTML(emptyState)
      bindEmptyState($('#rows'), emptyState)
      $('#q')?.removeAttribute('aria-activedescendant')
      $('#sel').style.opacity = 0; $('#meta').textContent = ''; $('#count').textContent = ''
    }
    toast(T.search_error, { label: T.retry, run: () => {
      if (state.view === 'search' && seq === state.seq) runSearch(reset, session)
    } })
    return
  }
  if (reset && seq === state.seq && state.view === 'search') {
    pendingSession = null
    queueSession()
    if (session) {
      searchSelection?.row?.scrollIntoView({ block: 'nearest' })
      if (session.selected.length > state.selectedPaths.size) toast(T.sessions.partial)
    }
    searchTimeline?.ready()
    searchFolders?.ready()
    // Opening a session is not a new history entry or saved-search use.
    if (session) return
    // Result drill-down is temporary. It must not affect saved-rule health
    // or create an additional history entry for a partial result set.
    if (state.resultTime || state.resultParent != null || state.resultTag) return
    const source = openedSavedSearch
    if (source && state.resultType === 'all') {
      showSavedHealth($('#saved-health'), {
        api, source, snapshot: state.snapshot, tasks: state.tasks,
        result: { total: state.total, kind_counts: state.semantic ? undefined : state.counts },
        retry: () => runSearch(true),
        edit: () => {
          const current = state.savedSearches.find(s => s.id === source.id)
          if (current) presetDialog('search', current)
          else toast(T.saved_health.stale)
        },
        save: (expected, change) => presets.savedBatch(api.repairSavedSearch(expected, change)),
        reopen: updated => { usePreset(updated, 'saved'); toast(T.saved_health.saved) },
      })
    }
    await rememberSuccessfulSearch(seq)
    historyResults.results(state.query, selected())
  }
}
async function rememberSuccessfulSearch(seq) {
  if (state.group || state.matchMode !== 'all') return
  const entry = normalizeSearchHistoryEntry({ query: state.query, kinds: [...state.kinds], sort: state.sort, semantic: state.semantic })
  if (!entry || seq !== state.seq || searchHistoryKey(state.searchHistory[0]) === searchHistoryKey(entry)) return
  try {
    await applySearchHistory(() => api.saveSearchHistory(entry))
  } catch { toast(T.search_history_error) }
}
async function fetchResults(reset, seq, session) {
  if (reset) { state.offset = 0; state.more = false }
  if (state.semantic) {
    if (!reset) return
    const q = state.query.trim()
    const res = q ? await api.semantic({ query: q, kinds: [...state.kinds], limit: 60 }, state.resultTag) : { hits: [], took_us: 0 }
    if (seq !== state.seq || state.view !== 'search') return
    // Counts per kind from an unfiltered pass, so the chips stay useful.
    const all = q && state.kinds.size ? await api.semantic({ query: q, kinds: [], limit: 60 }, state.resultTag) : res
    if (seq !== state.seq || state.view !== 'search') return
    const scoped = hits => hits.filter(hit => inModifiedRange(hit.mtime, state.resultTime?.range) &&
      (state.resultParent == null || resultGroupKey(hit) === state.resultParent))
    state.counts = {}; scoped(all.hits).forEach(f => state.counts[f.kind] = (state.counts[f.kind] || 0) + 1)
    const { hits, counts } = selectResultType(scoped(res.hits), state.resultType)
    updateResultTypes(counts)
    state.hits = hits; state.total = hits.length; state.took = res.took_us; state.more = false
    renderChips(); renderRows(0, { session }); return
  }
  // Restore the loaded range before publishing rows. Native keyword search
  // caps each response at 500. Never expose partially restored selections.
  const depth = session?.depth ?? 0
  const request = keywordRequest(state.query, Math.min(500, Math.max(80, depth)), state)
  const read = req => api.search(req, state.resultType, state.resultParent, state.resultTag, state.resultTime?.range)
  const res = await read(request)
  if (seq !== state.seq || state.view !== 'search') return
  // Older bridges return unfiltered pages. A complete reply can be
  // grouped locally, but a partial page cannot supply global counts.
  let { hits, total, result_counts: counts } = res
  // An index refresh replaces the loaded rows too. A path absent from
  // page one can still be selected on a later page. Keep the normal first
  // request size and stop as soon as the live selection is accounted for.
  const refreshDepth = !session && reset && state.selectedPaths.size &&
    searchSelection?.key === selectionKey(state) ? state.hits.length : 0
  if ((depth || refreshDepth) && hits.length && hits.length < total) {
    const missing = new Set(session?.selected ?? state.selectedPaths)
    if (session?.active) missing.add(session.active)
    hits = hits.slice()
    for (const hit of hits) missing.delete(hit.path)
    // New results can displace saved paths. Look one page past the saved
    // range without walking the entire index for a file that disappeared.
    while (hits.length < total && (session || missing.size)) {
      const limit = Math.min(500, (depth || refreshDepth) + (missing.size ? 80 : 0) - hits.length)
      if (limit <= 0) break
      const page = await read({ ...request, offset: hits.length, limit })
      if (seq !== state.seq || state.view !== 'search') return
      if (!page.hits.length) break
      for (const hit of page.hits) missing.delete(hit.path)
      hits.push(...page.hits)
      total = page.total
    }
  }
  if (!counts && reset && hits.length === total) {
    const local = selectResultType(hits, state.resultType)
    hits = local.hits
    total = hits.length
    counts = local.counts
  }
  if (!counts) state.resultType = 'all'
  updateResultTypes(counts, counts ? 'ready' : 'unavailable')
  state.counts = res.kind_counts ?? {}; state.total = total; state.took = res.took_us
  // Own the initial array so appending a page never mutates an API response.
  const from = reset ? 0 : state.hits.length
  if (reset) state.hits = hits.slice()
  else state.hits.push(...hits)
  state.more = state.hits.length < total
  renderChips(); renderRows(from, { session })
}
// Check before reading scroll geometry or starting another async call on repeat.
function canLoadMore() { return state.more && !state.loading }
async function loadMore() {
  state.loading = true
  state.offset = state.hits.length
  try { await runSearch(false) }
  finally { state.loading = false }
}

function toggleResultLayout() {
  state.resultLayout = state.resultLayout === 'grouped' ? 'list' : 'grouped'
  state.collapsedResultGroups.clear()
  const button = $('#result-layout')
  if (button) button.setAttribute('aria-pressed', String(state.resultLayout === 'grouped'))
  if ($('#rows')) renderRows(0, { preserve: true })
  queueSession()
}

function bindResultGroups(container) {
  container.addEventListener('click', e => {
    const button = e.target.closest('.result-group-toggle')
    if (button) toggleResultGroup(button)
  })
}

function toggleResultGroup(button) {
  const key = button.dataset.group
  if (!key) return
  const collapsed = !state.collapsedResultGroups.has(key)
  if (collapsed) state.collapsedResultGroups.add(key)
  else state.collapsedResultGroups.delete(key)
  button.setAttribute('aria-expanded', String(!collapsed))
  const body = document.getElementById(button.getAttribute('aria-controls'))
  if (body) body.hidden = collapsed
  if (collapsed && searchSelection?.row?.dataset.group === key) {
    searchSelection.row.tabIndex = -1
    searchSelection.row = null
    $('#q')?.removeAttribute('aria-activedescendant')
    button.focus()
  } else if (!collapsed && !searchSelection?.row) {
    const row = document.getElementById(`result-${state.sel}`)
    if (row?.dataset.group === key) {
      row.tabIndex = 0
      searchSelection.row = row
      $('#q')?.setAttribute('aria-activedescendant', row.id)
      row.focus()
    }
  }
  // Even toggling a different group can move the active row.
  updateGroupedMarker()
  renderSelectionToolbar()
  queueSession()
}

function renderRows(from, { preserve = false, session } = {}) {
  const find = $('#find-duplicates')
  if (find) find.disabled = state.hits.length < 2
  const triage = $('#triage-board')
  if (triage) triage.disabled = !state.hits.length
  const rows = $('#rows'), total = fmt(state.total)
  $('#meta').textContent = state.semantic
    ? (state.learning ? T.sem_learning(fmt(state.learning.done), fmt(state.learning.total)) : state.query ? T.sem_matches(total, (state.took / 1000).toFixed(1)) : '')
    : state.query || state.kinds.size ? T.matches(total, (state.took / 1000).toFixed(1)) : ''
  $('#count').textContent = T.files(total)
  // Keep the old selection valid while a replacement search is in flight.
  if (session) {
    Object.assign(state, sessionSelection(session, state.hits))
    searchSelection = null
  } else if (from === 0 && !preserve) {
    // A same-query index refresh can remove hits. Keep the count and the
    // exported rows in sync, including during a delayed replacement search.
    const retained = searchSelection?.key === selectionKey(state)
      ? new Set(state.hits.map(hit => hit.path)) : new Set()
    for (const path of state.selectedPaths) if (!retained.has(path)) state.selectedPaths.delete(path)
    if (!retained.has(state.selectionAnchor)) state.selectionAnchor = null
    state.sel = 0
    searchSelection = null
  }
  if (!state.hits.length) {
    $('#q')?.removeAttribute('aria-activedescendant')
    if (state.resultTime) {
      rows.innerHTML = `<div class="empty" role="status">${esc(T.result_timeline.noMatches)}</div>`
      $('#sel').style.opacity = 0; renderSelectionToolbar(); return
    }
    if (state.resultType !== 'all') {
      rows.innerHTML = `<div class="empty" role="status"><div><div class="big">${esc(T.quick_type_empty(T.result_groups[state.resultType]))}</div>
        <button class="btn small" id="reset-result-type">${esc(T.quick_type_reset)}</button></div></div>`
      $('#reset-result-type').onclick = () => {
        $('#result-type-' + state.resultType).focus()
        state.resultType = 'all'
        runSearch(true)
      }
      $('#sel').style.opacity = 0; renderSelectionToolbar(); return
    }
    if (state.resultTag && (!state.semantic || state.query.trim())) {
      rows.innerHTML = `<div class="empty" role="status"><div><div class="big">${esc(T.file_tags.empty)}</div>
        <button class="btn small" id="clear-tag">${esc(T.file_tags.all)}</button></div></div>`
      $('#clear-tag').onclick = () => {
        const filter = $('#tag-filter')
        filter.value = ''
        filter.focus()
        filter.dispatchEvent(new Event('change'))
      }
      $('#sel').style.opacity = 0; renderSelectionToolbar(); return
    }
    const stateInfo = deriveEmptyState({ snapshot: state.snapshot, tasks: state.tasks, query: state.query, hasFilter: state.kinds.size > 0, semantic: state.semantic })
    if (stateInfo) {
      const tryMeaning = !state.semantic && state.query.trim() && semReady()
        ? `<div class="tips"><button class="sem-try">${SPARK}${esc(T.sem_try(state.query.trim()))}</button></div>` : ''
      rows.innerHTML = emptyStateHTML(stateInfo, tryMeaning)
      bindEmptyState(rows, stateInfo)
    } else if (state.semantic) {
      rows.innerHTML = `<div class="empty"><div><div class="orb sem"></div><div class="big">${T.sem_empty_title}</div><div>${T.sem_empty_sub}</div>
          <div class="tips">${T.sem_tips.map(t => `<button>${esc(t)}</button>`).join('')}</div></div></div>`
      rows.querySelectorAll('.tips button').forEach(b => b.onclick = () => { const q = $('#q'); q.value = b.textContent; q.dispatchEvent(new Event('input')) })
    } else rows.innerHTML = emptyHTML()
    $('#sel').style.opacity = 0; renderSelectionToolbar(); return
  }
  const text = keywordRequest(state.query, 80, state).text_match
  const format = { mark: state.semantic || text ? esc : highlighterForQuery(state.query),
    markSnippet: text ? textHighlighter(state.query, text) : undefined, age: ageFormatter() }
  if (state.resultLayout === 'grouped') {
    // Appending can insert earlier groups, so every row and heading is
    // replaced. Restore DOM focus only if it was inside the old results.
    const focusedId = from > 0 && rows.contains(document.activeElement) ? document.activeElement.id : null
    const groups = groupResults(state.hits)
    rows.innerHTML = groups.map(({ key, items }) => {
      const collapsed = state.collapsedResultGroups.has(key)
      const groupId = resultGroupId(key)
      const headingId = `result-group-heading-${groupId}`
      const bodyId = `result-group-body-${groupId}`
      const groupRows = items.map(({ hit, index }) => rowHTML({ ...hit, __resultGroup: key }, index, format)).join('')
      return `<section class="result-group" role="group" aria-labelledby="${headingId}">
        <button type="button" class="result-group-toggle" data-group="${esc(key)}" id="${headingId}" aria-expanded="${!collapsed}" aria-controls="${bodyId}">
          <span class="result-group-chevron" aria-hidden="true">⌄</span><span>${esc(key)}</span><b>${fmt(items.length)}</b>
        </button><div class="result-group-rows" id="${bodyId}"${collapsed ? ' hidden' : ''}>${groupRows}</div>
      </section>`
    }).join('')
    const input = $('#q'), marker = $('#sel')
    searchSelection = initOptionSelection(input, 'result-', state.sel, state.hits.length)
    searchSelection.key = selectionKey(state)
    searchSelection.marker = marker
    const current = searchSelection.row
    if (current?.dataset.group && state.collapsedResultGroups.has(current.dataset.group)) {
      current.tabIndex = -1
      searchSelection.row = null
      input.removeAttribute('aria-activedescendant')
    }
    updateGroupedMarker()
    if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll: true })
    renderSelectionToolbar()
    showResultColors(0)
    return
  }
  const markup = []
  for (let i = from; i < state.hits.length; i++) markup.push(rowHTML(state.hits[i], i, format))
  const html = markup.join('')
  if (from) {
    rows.insertAdjacentHTML('beforeend', html)
    // The first and focused rows remain mounted, but End now has a new target.
    if (searchSelection) searchSelection.last = null
  } else {
    rows.innerHTML = html
    // The replacement markup already sets tabIndex and aria-selected.
    const input = $('#q'), marker = $('#sel')
    searchSelection = initOptionSelection(input, 'result-', state.sel, state.hits.length)
    searchSelection.key = selectionKey(state)
    searchSelection.marker = marker
    searchSelection.transforms = ['translateY(0%)']
    marker.style.opacity = 1
    marker.style.transform = markerTransform(state.sel)
  }
  renderSelectionToolbar()
  showResultColors(from)
}

// List pagination retains older rows. Grouping recreates all of them.
async function showResultColors(from) {
  const first = document.getElementById('result-' + from)
  if (!first) return
  const paths = state.hits.slice(from).map(hit => hit.path)
  let colors
  try { ({ colors } = await api.fileTags({ kind: 'colors', paths })) }
  catch { return } // A failed decoration must leave the search results usable.
  if (!colors?.length || first !== document.getElementById('result-' + from)) return
  const byPath = new Map(colors)
  paths.forEach((path, i) => {
    const color = byPath.get(path)
    if (!metadataColors.includes(color)) return
    const row = document.getElementById('result-' + (from + i))
    if (!row) return
    row.setAttribute('data-marker', color)
    const label = T.metadata.color + ' · ' + T.metadata.colors[color]
    row.setAttribute('aria-label', row.getAttribute('aria-label') + ' · ' + label)
    row.title = [row.title, label].filter(Boolean).join(' · ')
  })
}
const EMPTY_COPY = {
  'index-empty': ['index_empty_title', 'index_empty_sub'], scanning: ['scanning_empty_title', 'scanning_empty_sub'],
  permission: ['permission_empty_title', 'permission_empty_sub'], scope: ['scope_empty_title', 'scope_empty_sub'],
  'scan-error': ['scan_error_title', 'scan_error_sub'], 'content-pending': ['content_pending_title', 'content_pending_sub'],
  'content-error': ['content_error_title', 'content_error_sub'], 'semantic-pending': ['semantic_pending_title', 'semantic_pending_sub'],
  'semantic-error': ['semantic_error_title', 'semantic_error_sub'], 'semantic-unavailable': ['semantic_unavailable_title', 'semantic_unavailable_sub'],
  'semantic-no-results': ['sem_none', 'sem_none_sub'], 'search-error': ['search_error_title', 'search_error_sub'],
  'no-results': ['no_results', 'no_results_sub'],
}
const EMPTY_ACTIONS = {
  'start-scan': 'state_action_start', 'retry-index': 'state_action_retry_index', progress: 'state_action_progress', 'grant-access': 'state_action_grant',
  'choose-folder': 'state_action_folder', retry: 'retry', settings: 'state_action_settings', keywords: 'state_action_keywords',
  'clear-filters': 'state_action_clear_filters', 'clear-query': 'state_action_clear_search',
}
function emptyStateHTML(stateInfo, extra = '') {
  const [title, sub] = EMPTY_COPY[stateInfo.id] || EMPTY_COPY['no-results']
  const actions = (stateInfo.actions || []).map(action => `<button class="btn small ${['start-scan', 'retry-index', 'grant-access', 'choose-folder', 'retry', 'settings'].includes(action) ? 'primary' : ''}" data-empty-action="${action}">${esc(T[EMPTY_ACTIONS[action]])}</button>`).join('')
  const role = /error|permission|scope/.test(stateInfo.id) ? 'alert' : 'status'
  const orb = stateInfo.id.startsWith('semantic') ? ' sem' : ''
  const opacity = stateInfo.id === 'no-results' || stateInfo.id === 'semantic-no-results' ? '.4' : '1'
  return `<div class="empty state-${stateInfo.id}" role="${role}"><div><div class="orb${orb}" style="opacity:${opacity}"></div><div class="big">${T[title]}</div><div>${T[sub]}</div><div class="empty-actions">${actions}</div>${extra}</div></div>`
}
function bindEmptyState(root, stateInfo) {
  root.querySelectorAll('.tips button:not(.sem-try)').forEach(b => b.onclick = () => { const q = $('#q'); q.value = b.textContent; q.dispatchEvent(new Event('input')) })
  root.querySelector('.sem-try')?.addEventListener('click', () => toggleSemantic(true))
  root.querySelectorAll('[data-empty-action]').forEach(button => button.onclick = () => {
    const action = button.dataset.emptyAction
    const stage = stateInfo.id.startsWith('semantic') ? 'semantic' : stateInfo.id === 'content-error' || stateInfo.id === 'content-pending' ? 'content' : 'scan'
    if (action === 'start-scan') return startScan()
    if (action === 'retry') return stateInfo.id === 'search-error' ? runSearch(true) : retryIndexing(stage)
    if (action === 'retry-index') return retryIndexing(stage)
    if (action === 'grant-access') return grantFda()
    if (action === 'choose-folder' || action === 'settings') return go('settings')
    if (action === 'progress') {
      const bar = $('#taskbar')
      if (bar) { bar.tabIndex = -1; bar.focus({ preventScroll: true }) }
    } else if (action === 'keywords') toggleSemantic(false)
    else if (action === 'clear-filters') { forgetSavedSearch(); state.kinds.clear(); renderChips(); runSearch(true) }
    else if (action === 'clear-query') { const q = $('#q'); q.value = ''; q.dispatchEvent(new Event('input')); q.focus() }
  })
}
function emptyHTML() {
  const tips = T.tips
  return `<div class="empty"><div><div class="orb"></div><div class="big">${T.empty_title}</div><div>${T.empty_sub}</div>
    <div class="tips">${tips.map(t => `<button>${esc(t)}</button>`).join('')}</div></div></div>`
}
// Grouped rows and #sel share #results as their offset parent. offsetTop
// includes visible headings and gaps, independent of scrolling and rowIn.
function updateGroupedMarker() {
  const { marker, row } = searchSelection
  marker.style.opacity = row ? 1 : 0
  if (row) marker.style.transform = `translateY(${row.offsetTop}px)`
}
// List rows and the marker share a height, so percentages survive resizing.
// Keep only visited positions in the first 1024 rows of this result list.
function markerTransform(index) {
  const { transforms } = searchSelection
  if (transforms[index]) return transforms[index]
  const transform = `translateY(${index * 100}%)`
  if (index < 1024) transforms[index] = transform
  return transform
}
function moveSel(next, scroll = true, eventTarget = null) {
  if (!searchSelection) return
  const { input, marker, row: previous } = searchSelection
  const unchanged = next === state.sel
  // Siblings within a group need not have consecutive global result IDs.
  const grouped = state.resultLayout === 'grouped'
  const row = unchanged && previous ? previous
    : grouped ? document.getElementById(`result-${next}`)
    : optionAt(searchSelection, state.sel, next, state.hits.length)
  if (!row) return
  // Reveal even a clamped selection after manual scrolling. Scroll before
  // changing styles, and leave the marker alone on repeated boundary keys.
  if (scroll) row.scrollIntoView({ block: 'nearest' })
  if (unchanged) return
  // Keyboard events already identify the focused field or row. Avoid reading
  // activeElement again on the movement hot path, while retaining the DOM
  // fallback for mouse and programmatic focus changes.
  const active = eventTarget === input || eventTarget === previous ? eventTarget : document.activeElement
  selectOption(input, row, previous, { multi: true })
  searchSelection.row = row
  state.sel = next
  queueSession()
  historyResults.select(state.query, selected())
  if (grouped) updateGroupedMarker()
  else marker.style.transform = markerTransform(next)
  if (active && active !== input && active !== row && (active === previous || active.closest('.row'))) {
    row.focus({ preventScroll: true })
  }
}
const selected = () => state.hits[state.sel]

function selectionButtons(prefix = '') {
  return `<button class="btn small" id="${prefix}copy-selected" disabled>${T.selection_copy}</button>
    <button class="btn small" id="${prefix}export-markdown" disabled>${T.export_markdown}</button>
    <button class="btn small" id="${prefix}export-csv" disabled>${T.export_csv}</button>
    <button class="btn small" id="${prefix}clear-selection" disabled>${T.selection_clear}</button>`
}

function bindSelectionActions(prefix, selection, clear) {
  $('#' + prefix + 'copy-selected').onclick = () => copySelected(selection)
  $('#' + prefix + 'export-markdown').onclick = () => downloadSelected('markdown', selection)
  $('#' + prefix + 'export-csv').onclick = () => downloadSelected('csv', selection)
  $('#' + prefix + 'clear-selection').onclick = clear
}

function renderSelectionCount(prefix, count) {
  const label = $('#' + prefix + 'selected-count')
  if (label) label.textContent = count ? T.selection_count(count) : T.selection_none
  for (const id of ['copy-selected', 'export-markdown', 'export-csv', 'clear-selection']) {
    const button = $('#' + prefix + id)
    if (button) button.disabled = count === 0
  }
}

function renderSelectionToolbar() {
  renderSelectionCount('', state.selectedPaths.size)
  const zip = $('#browse-zip')
  if (zip) zip.hidden = !selectedZipPath()
  const tags = $('#file-tags')
  if (tags) tags.disabled = !state.selectedPaths.size
  const relations = $('#file-relations')
  if (relations) relations.disabled = state.selectedPaths.size !== 1
  const metadata = $('#batch-metadata')
  if (metadata) metadata.disabled = !state.selectedPaths.size
  const rename = $('#batch-rename')
  if (rename) rename.disabled = !state.selectedPaths.size
  const transfer = $('#batch-transfer')
  if (transfer) transfer.disabled = !state.selectedPaths.size
  document.querySelectorAll('#rows .row').forEach(row => {
    const path = state.hits[Number(row.dataset.i)]?.path
    row.setAttribute('aria-selected', String(state.selectedPaths.has(path)))
  })
}

function clearResultSelection() {
  if (!state.selectedPaths.size && !state.selectionAnchor) return
  state.selectedPaths.clear()
  state.selectionAnchor = null
  renderSelectionToolbar()
  queueSession()
}

function selectResult(path, { range = false, all = false } = {}) {
  // The old rows can still be visible while the next query is in flight.
  if (!path || searchSelection?.key !== selectionKey(state)) return
  if (range) {
    state.selectionAnchor ??= state.hits[0].path
    state.selectedPaths = addRange(state.selectedPaths, state.hits, state.selectionAnchor, path)
  } else {
    state.selectionAnchor = path
    state.selectedPaths = all ? new Set(state.hits.map(hit => hit.path)) : togglePath(state.selectedPaths, path)
  }
  renderSelectionToolbar()
  queueSession()
}

function selectedZipPath() {
  if (state.selectedPaths.size !== 1) return null
  const [path] = state.selectedPaths
  return fileExtension(path) === '.zip' ? path : null
}

function zipDialog(path = selectedZipPath()) {
  const file = path && state.hits.find(hit => hit.path === path)
  if (!file || fileExtension(path) !== '.zip' || file.offline || file.cloud) return toast(T.zip_browser.unavailable)
  const opener = menuReturnFocus || document.activeElement
  return showZip(file, () => opener?.focus())
}

let tagRefresh = 0
async function refreshTagFilter() {
  const select = $('#tag-filter')
  if (!select) return
  const seq = ++tagRefresh
  const draw = tags => {
    const options = new Set(tags)
    if (state.resultTag) options.add(state.resultTag)
    select.innerHTML = `<option value="">${esc(T.file_tags.all)}</option>` +
      [...options].map(tag => `<option value="${esc(tag)}">${esc(tag)}</option>`).join('')
    select.value = state.resultTag
  }
  if (!select.innerHTML) draw([])
  try {
    const { tags } = await api.fileTags({ kind: 'list' })
    if (seq === tagRefresh && select === $('#tag-filter')) draw(tags)
  } catch {
    if (seq === tagRefresh && select === $('#tag-filter')) toast(T.file_tags.storage)
  }
}

// Keep this board independent of the main list's scroll position and
// checked rows. The semantic window already holds all its candidates.
function openTriageBoard() {
  const opener = $('#triage-board')
  const key = selectionKey(state)
  if (opener.disabled || !state.hits.length || searchSelection?.key !== key) return
  const { hits, total, query, selectedPaths, resultType, resultParent, resultTag, resultTime } = state
  const request = keywordRequest(query, 500, state)
  const seq = state.seq
  const checkScope = () => {
    if (state.view !== 'search' || state.seq !== seq || selectionKey(state) !== key) throw new Error('changed')
  }
  const readPage = async offset => {
    checkScope()
    const page = await api.search({ ...request, offset }, resultType, resultParent, resultTag, resultTime?.range)
    checkScope()
    return page
  }
  showTriageBoard({
    opener, hits, total, query, selected: selectedPaths, readPage: state.semantic ? null : readPage,
    onTagsChanged: () => refreshAfterTransfer('metadata'),
  })
}

function tagRulesDialog() {
  return showTagRules(changed => {
    $('#tag-rules')?.focus()
    if (!changed) return
    refreshTagFilter()
    if (state.view === 'search' && state.resultTag) runSearch(true)
  })
}

function fileTagsDialog(path) {
  const paths = path ? [path] : selectedHits(state.hits, state.selectedPaths).map(hit => hit.path)
  if (!paths.length) return toast(T.selection_empty)
  const opener = path ? document.activeElement : $('#file-tags')
  return showFileTags(paths, changed => {
    opener?.focus()
    if (!changed) return
    toast(T.file_tags.saved)
    refreshTagFilter()
    if (state.view === 'search' && state.resultTag) runSearch(true)
  })
}

function refreshAfterTransfer(operation) {
  if (state.view !== 'search') return
  if (operation === 'metadata') refreshTagFilter()
  if (!isApp || operation === 'metadata') runSearch(true)
}

function metadataSaved(batch) {
  toast(batch.storageFailed ? T.file_transfer.storageFailed : T.metadata.saved(batch.fileCount))
  refreshAfterTransfer('metadata')
}

function metadataDialog() {
  const paths = selectedHits(state.hits, state.selectedPaths).map(hit => hit.path)
  if (!paths.length) return toast(T.selection_empty)
  const opener = $('#batch-metadata')
  return showMetadataEditor(paths, batch => {
    opener?.focus()
    if (batch) metadataSaved(batch)
  })
}

function directorySnapshotDialog() {
  return showDirectorySnapshots(() => $('#directory-snapshots')?.focus())
}

function integrityDialog() {
  const files = selectedHits(state.hits, state.selectedPaths)
  return showIntegrityDialog(files, downloadFile, () => $('#file-integrity')?.focus(), () => transferDialog(true))
}

function organizeDialog() {
  return showOrganize(() => $('#organize')?.focus(), refreshAfterTransfer)
}

function coldArchiveDialog() {
  return showColdArchive(() => $('#cold-archive')?.focus(), refreshAfterTransfer, () => transferDialog(true))
}

function folderSyncDialog() {
  return showFolderSync(() => $('#folder-sync')?.focus(), refreshAfterTransfer)
}

function archiveDialog() {
  return showArchives(selectedHits(state.hits, state.selectedPaths),
    () => $('#batch-archive')?.focus(), refreshAfterTransfer)
}

function transferDialog(logOnly = false) {
  const files = logOnly ? [] : selectedHits(state.hits, state.selectedPaths).map(({ id, path }) => ({ id, path }))
  if (!logOnly && !files.length) { toast(T.selection_empty); return }
  showTransferDialog(files, logOnly, () => {
    const opener = $(logOnly ? '#transfer-log' : '#batch-transfer')
    if (opener && !opener.disabled) opener.focus()
    else $('#q')?.focus()
  }, refreshAfterTransfer)
}

function renameDialog(previous = null) {
  const files = selectedHits(state.hits, state.selectedPaths)
  if (!previous && !files.length) { toast(T.selection_empty); return }
  showRenameDialog(files, previous, () => {
    const opener = $(previous ? '#undo-rename' : '#batch-rename')
    if (opener && !opener.disabled && !opener.hidden) opener.focus()
    else $('#q')?.focus()
  }, () => {
    if (state.view === 'search' && !isApp) runSearch(true)
  })
}

async function copySelected(selection = state) {
  const rows = selectedHits(selection.hits, selection.selectedPaths)
  if (!rows.length) { toast(T.selection_empty); return }
  try {
    await navigator.clipboard.writeText(rows.map(row => row.path).join('\n'))
    toast(T.selection_copied(rows.length))
  } catch { toast(T.action_error) }
}

// Browser previews can start several downloads in the same millisecond.
let recentDownloadId = 0
async function downloadRecentList(files, { serialize, ext, type, save, saved, started }) {
  const content = serialize(files)
  if (isApp) {
    const name = await save(content)
    return saved(files.length, name)
  }
  const name = `lumen-recent-files-${Date.now()}-${++recentDownloadId}.${ext}`
  downloadFile(content, type + ';charset=utf-8', name)
  return started(files.length)
}

function downloadFile(content, type, filename) {
  let url, link
  try {
    url = URL.createObjectURL(new Blob([content], { type }))
    link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
  } finally {
    link?.remove()
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

function downloadSelected(format, selection = state) {
  const rows = exportRows(selection.hits, selection.selectedPaths)
  if (!rows.length) { toast(T.selection_empty); return }
  const csv = format === 'csv'
  try {
    const content = (csv ? csvManifest : markdownManifest)(rows, T.export_columns)
    const type = csv ? 'text/csv;charset=utf-8' : 'text/markdown;charset=utf-8'
    downloadFile(content, type, csv ? 'lumen-selection.csv' : 'lumen-selection.md')
    toast(T.selection_exported(csv ? 'CSV' : 'Markdown'))
  } catch { toast(T.action_error) }
}

// The search dialog has its own path selection. Closing it preserves the
// main list's active row, scroll position, pages and checked paths.
async function showResultDuplicates() {
  const opener = $('#find-duplicates')
  if (!opener || opener.disabled || closeResultDuplicates || searchSelection?.key !== selectionKey(state)) return
  const conflicts = new Set()
  const scope = duplicateCandidates(state.hits, conflicts)
  const more = state.more
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="matches-title" aria-describedby="matches-scope">
    <div class="modal-card matches-card">
      <div class="matches-head"><h3 id="matches-title">${T.matches_title}</h3>
        <button class="btn small" id="matches-close">${T.dupes_stop}</button></div>
      <p id="matches-scope">${T.matches_scope(fmt(state.hits.length), fmt(state.total))}</p>
      <div role="status" aria-atomic="true">
        <div class="matches-stats"><span id="matches-status">${T.dupes_loading}</span><b id="matches-total"></b></div>
        <div id="matches-conflicts"></div>
      </div>
      <div id="matches-rules" hidden>
        <label>${T.matches_rule}
          <select id="matches-rule">
            <option value="path">${T.matches_path}</option>
            <option value="newest">${T.matches_newest}</option>
            <option value="oldest">${T.matches_oldest}</option>
          </select>
        </label>
        <button class="btn small" id="matches-apply">${T.matches_apply}</button>
      </div>
      <div id="matches-list"></div>
      <div id="matches-actions" class="batch-actions" role="group" aria-label="${esc(T.selection_actions)}" hidden>
        <span class="selection-meta" id="matches-selected-count" aria-live="polite"></span>${selectionButtons('matches-')}
      </div>
    </div></div>`)
  document.body.append(modal)
  const closeButton = $('#matches-close'), status = $('#matches-status')
  let pending = scope.size > 0
  const close = (restore = true) => {
    if (closeResultDuplicates !== close) return
    closeResultDuplicates = null
    if (pending) api.cancelDuplicates().catch(() => toast(T.action_error))
    release()
    modal.remove()
    if (restore) opener.focus()
  }
  closeResultDuplicates = close
  const release = trapFocus(modal, close, '#matches-close')
  closeButton.onclick = () => close()
  let groups
  try {
    const matches = pending ? await api.resultDuplicates([...scope.keys()]) : []
    // Closing, navigating or replacing the search invalidates this request.
    if (closeResultDuplicates !== close) return
    groups = duplicateGroups(scope, matches, conflicts)
  } catch (error) {
    if (closeResultDuplicates === close) status.textContent = String(error).includes('cancelled') ? T.dupes_stopped : T.matches_error
    return
  } finally {
    pending = false
    closeButton.textContent = T.share_close
  }
  if (conflicts.size) $('#matches-conflicts').textContent = T.matches_conflicts(fmt(conflicts.size))
  if (!groups.length) { status.textContent = T.matches_empty(more); return }
  bindDuplicateGroups(modal, groups)
}

function bindDuplicateGroups(modal, groups) {
  const selection = { hits: groups.flatMap(group => group.files), selectedPaths: new Set() }
  const { extra, wasted } = duplicateSummary(groups)
  $('#matches-status').textContent = T.matches_summary(groups.length, selection.hits.length)
  $('#matches-total').textContent = T.matches_waste(fmt(extra), bytes(wasted))
  const list = $('#matches-list')
  const dates = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium', timeStyle: 'medium' })
  const modified = seconds => {
    const date = new Date(seconds * 1000)
    return Number.isNaN(date.getTime()) ? '—' : dates.format(date)
  }
  let anchor = null
  list.innerHTML = groups.map(({ number, size, files, wasted }) => `<section class="list match-group" aria-labelledby="match-group-${number}">
    <label class="match-header"><input type="checkbox" data-match-group>
      <b id="match-group-${number}">${T.matches_group(number)}</b>
      <span>${T.dupes_copies(files.length)} × ${bytes(size)} · ${T.matches_waste(fmt(files.length - 1), bytes(wasted))}</span></label>
    ${files.map(file => `<div class="match-file">
      <label class="match-select"><input type="checkbox" data-match-file>
        <span><b>${esc(file.name)}</b><small>${esc(file.path)}</small><small>${modified(file.mtime)}</small></span>
      </label>
      <label class="match-keep"><input type="radio" name="match-keep-${number}" data-match-keep
        aria-label="${esc(T.dupes_keep)} · ${esc(file.path)}"><span>${T.dupes_keep}</span></label>
    </div>`).join('')}
  </section>`).join('')
  // Each named radio group owns one temporary keeper. Applying a rule is
  // explicit and never changes the selection used for copying or export.
  const radios = list.querySelectorAll('[data-match-keep]')
  function applyRule() {
    const rule = $('#matches-rule').value
    let i = 0
    for (const { files } of groups) {
      const keep = keeperPath(files, rule)
      for (const file of files) radios[i++].checked = file.path === keep
    }
  }
  $('#matches-rules').hidden = false
  $('#matches-apply').onclick = applyRule
  applyRule()
  const headers = [...list.querySelectorAll('[data-match-group]')]
  const boxes = [...list.querySelectorAll('[data-match-file]')]
  function update() {
    const selected = selection.selectedPaths
    boxes.forEach((box, i) => { box.checked = selected.has(selection.hits[i].path) })
    headers.forEach((box, i) => {
      const files = groups[i].files
      const count = files.filter(file => selected.has(file.path)).length
      box.checked = count === files.length
      box.indeterminate = count > 0 && !box.checked
    })
    renderSelectionCount('matches-', selected.size)
  }
  headers.forEach((box, i) => {
    box.onchange = () => {
      for (const { path } of groups[i].files) {
        if (box.checked) selection.selectedPaths.add(path)
        else selection.selectedPaths.delete(path)
      }
      anchor = null
      update()
    }
  })
  boxes.forEach((box, i) => {
    box.onclick = e => {
      const path = selection.hits[i].path
      if (e.shiftKey && anchor) selection.selectedPaths = addRange(selection.selectedPaths, selection.hits, anchor, path)
      else {
        selection.selectedPaths = togglePath(selection.selectedPaths, path)
        anchor = path
      }
      update()
    }
  })
  modal.addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return
    const key = e.key.toLowerCase()
    if (key === 'a') {
      e.preventDefault()
      selection.selectedPaths = new Set(selection.hits.map(file => file.path))
      update()
    } else if (key === 'c' && selection.selectedPaths.size) {
      e.preventDefault()
      if (!e.repeat) copySelected(selection)
    }
  })
  $('#matches-actions').hidden = false
  bindSelectionActions('matches-', selection, () => {
    selection.selectedPaths.clear()
    anchor = null
    update()
    boxes[0].focus()
  })
  update()
}

// ---- recent and frequent
let refreshActivity
async function viewRecent(v) {
  const head = h(`<div class="head activity-head"><div><h1>${T.recent_title}</h1><p>${T.recent_sub}</p></div>
    <button class="btn danger" hidden>${ICON.trash}${T.activity_clear}</button></div>`)
  const sc = h(`<div class="scroll activity">
    <div class="activity-content" aria-live="polite"></div>
    <details><summary>${T.activity_modified}</summary><div class="list"></div></details></div>`)
  v.append(head, sc)
  bindRows(sc)
  const clear = $('button', head), content = $('.activity-content', sc), modified = $('details', sc)
  let revision = 0, clearing = false
  async function draw() {
    const request = ++revision
    const { recent, frequent } = await api.fileActivity()
    if (revision !== request || !sc.isConnected) return
    const age = ageFormatter()
    const focused = content.contains(document.activeElement) ? document.activeElement.dataset.path : null
    const sections = []
    if (frequent.length) {
      const rows = frequent.map((f, i) => rowHTML(f, i, { activity: T.activity_count(fmt(f.count)) }))
      sections.push(`<h2 class="section-title">${T.activity_frequent}</h2><div class="list frequent">${rows.join('')}</div>`)
    }
    if (recent.length) {
      const rows = recent.map((f, i) => rowHTML(f, i, {
        activity: (f.opened ? T.activity_opened : T.activity_found) + ' · ' + age(f.at),
      }))
      sections.push(`<h2 class="section-title">${T.activity_recent}</h2><div class="list">${rows.join('')}</div>`)
    }
    clear.hidden = !sections.length
    content.innerHTML = sections.join('') || `<div class="empty activity-empty"><div>
      <div class="big">${T.activity_empty}</div><p>${T.activity_hint}</p>
      <div class="empty-actions"><button class="btn">${ICON.search}${T.nav_search}</button></div></div></div>`
    if (!sections.length) $('button', content).onclick = () => go('search')
    if (focused) [...content.querySelectorAll('.row')].find(row => row.dataset.path === focused)?.focus({ preventScroll: true })
  }
  async function showModified() {
    if (!modified.open) return
    const items = await api.recent(60)
    $('.list', modified).innerHTML = listHTML(items) || '<div class="empty">—</div>'
  }
  modified.ontoggle = () => showModified().catch(() => toast(T.action_error))
  refreshActivity = async (indexChanged = false) => {
    if (clearing) return
    try {
      await draw()
      if (indexChanged && sc.isConnected) await showModified()
    } catch { toast(T.action_error, { label: T.retry, run: render }) }
  }
  armed(clear, T.activity_confirm, async () => {
    historyResults.cancel()
    clearing = true
    try { await api.clearFileActivity() } finally { clearing = false }
    await draw()
    $('button', content)?.focus()
  })
  await draw()
}

// ---- simple lists
async function viewList(kind) {
  const v = $('#view')
  const [title, sub, fn] = { large: [T.large_title, T.large_sub, api.largest], forgotten: [T.forgot_title, T.forgot_sub, api.forgotten] }[kind]
  const head = h(`<div class="head"><div><h1>${title}</h1><p>${sub}</p></div>
    ${kind === 'large' ? `<div class="xf-controls">
      <button class="btn" id="large-storage">${esc(T.storage_analysis.title)}</button>
      <button class="btn" id="large-log" aria-haspopup="dialog">${T.file_transfer.log}</button>
      <button class="btn primary" id="large-cleanup" aria-haspopup="dialog">${T.large_cleanup.title}</button>
    </div>` : ''}</div>`)
  v.append(head)
  const sc = h('<div class="scroll"><div class="list" id="list"></div></div>'); v.append(sc)
  bindRows(sc)
  let load = 0
  async function refresh() {
    const id = ++load
    const items = await fn(60)
    if (id === load) $('#list', sc).innerHTML = listHTML(items) || `<div class="empty" style="padding:40px">—</div>`
  }
  if (kind === 'large') {
    $('#large-storage', head).onclick = () => go('storage')
    const cleanup = $('#large-cleanup', head), log = $('#large-log', head)
    const changed = () => refresh().catch(() => toast(T.action_error))
    log.onclick = () => showTransferDialog([], true, () => log.focus(), changed)
    cleanup.onclick = () => showLargeCleanup(() => cleanup.focus(), batch => {
      changed()
      showTransferDialog([], true, () => cleanup.focus(), changed, batch)
    })
  }
  await refresh()
}

// ---- smart collections
async function collectionError(reason) {
  const code = reason?.message ?? reason
  if (code === 'duplicate_collection') return T.collection_name_taken
  if (code === 'invalid_collection_name') return T.file_rule_invalid
  if (code === 'user_collections_changed' || code === 'preset_write_conflict') {
    try { await presets.refresh({ kind: 'user_collections' }) }
    catch { return T.file_rule_error }
    return T.file_rule_changed
  }
  return T.action_error
}

async function deleteSmartCollection(collection, expected) {
  const index = expected.findIndex(row => row.id === collection.id)
  if (index < 0 || !sameSmartCollections([expected[index]], [collection])) throw new Error('user_collections_changed')
  await presets.collections(api.deleteUserCollection(collection.id, expected).then(rows => {
    // Publish undo before the collection list is redrawn, only after commit.
    collectionUndo = { collection: structuredClone(collection), index, expected: rows }
    return rows
  }))
}

function showCollectionUndo(sc, undo) {
  const bar = h(`<div class="collection-undo"><span role="status">${esc(T.collection_removed(undo.collection.name))}</span>
    <button class="btn small" id="collection-undo">${T.collection_undo}</button></div>`)
  const button = $('#collection-undo', bar)
  button.onclick = async () => {
    if (button.disabled || collectionUndo !== undo || !bar.isConnected) return
    button.disabled = true
    try {
      await presets.collections(api.saveUserCollection(undo.collection, undo.expected, undo.index))
      toast(T.collection_restored)
      if (state.view === 'collections') $('#new-collection')?.focus()
    } catch (reason) {
      toast(await collectionError(reason))
      button.disabled = false
    }
  }
  sc.append(bar)
}

function openUserCollection(id) {
  state.customCollection = id
  state.collection = null
  if (state.view === 'collections') render()
  else go('collections')
}
async function toggleSmartCollectionPin(collection, button) {
  if (button.disabled) return
  const expected = state.userCollections
  const changed = toggleCollectionPin(expected, collection)
  const next = { ...collection, ...(changed.pinned ? { pinned: true } : { pinned: false }) }
  button.disabled = true
  try {
    await presets.collections(api.saveUserCollection(next, expected))
    toast(next.pinned ? T.collection_pinned : T.collection_unpinned)
  } catch (reason) {
    toast(await collectionError(reason))
  } finally {
    button.disabled = false
  }
}
async function viewCollections(v) {
  if (state.customCollection) return viewUserCollection(v, state.customCollection)
  if (state.collection) return viewCollection(v, state.collection)
  v.append(h(`<div class="head"><div><h1>${T.col_title}</h1><p>${T.col_sub}</p></div><div class="head-actions collection-transfer">
    <button class="btn small" id="smart-collection-export" aria-describedby="smart-collection-transfer-hint smart-collection-transfer-status"${state.userCollections.length ? '' : ' disabled'}>${T.collection_export}</button>
    <button class="btn small" id="smart-collection-import" aria-describedby="smart-collection-transfer-hint smart-collection-transfer-status">${T.collection_import}</button>
    <input type="file" id="smart-collection-import-file" accept=".json,application/json" hidden>
    <span id="smart-collection-transfer-status" role="status" aria-live="polite" aria-atomic="true"></span>
    <button class="btn small primary" id="new-collection">${ICON.plus}${T.collection_new}</button>
  </div></div>`), h(`<p class="collection-transfer-note" id="smart-collection-transfer-hint">${T.collection_transfer_hint}</p>`))
  const exportButton = $('#smart-collection-export', v)
  const importButton = $('#smart-collection-import', v)
  const picker = $('#smart-collection-import-file', v)
  const transferStatus = $('#smart-collection-transfer-status', v)
  let transferRequest = 0
  const reportTransfer = message => { if (transferStatus.isConnected) transferStatus.textContent = message; else toast(message) }
  exportButton.onclick = () => {
    if (!state.userCollections.length) {
      transferStatus.textContent = T.collection_export_empty
      return
    }
    try {
      downloadFile(smartCollectionExport(state.userCollections), 'application/json;charset=utf-8', 'lumen-smart-collections.json')
      transferStatus.textContent = T.collection_exported(state.userCollections.length)
    } catch { transferStatus.textContent = T.collection_export_failed }
  }
  importButton.onclick = () => { if (!importButton.disabled) picker.click() }
  picker.onchange = async () => {
    const file = picker.files[0]
    picker.value = ''
    if (!file) return
    const id = ++transferRequest
    exportButton.disabled = true
    importButton.disabled = true
    try {
      const text = await readTransferFile(file)
      const parsed = parseSmartCollectionImport(text, state.userCollections)
      if (parsed.error === 'invalid_json') { reportTransfer(T.collection_import_invalid_json); return }
      if (parsed.error === 'invalid_format') { reportTransfer(T.collection_import_invalid_format); return }
      let added = 0, duplicate = parsed.duplicate, invalid = parsed.invalid
      for (const fields of parsed.collections) {
        if (id !== transferRequest) return
        const name = presetNameKey(fields.name)
        if (state.userCollections.some(item => presetNameKey(item.name) === name)) { duplicate++; continue }
        try {
          const next = smartCollectionInput(fields)
          await presets.collections(api.saveUserCollection(next), next.id)
          added++
        } catch (reason) {
          if ((reason?.message ?? reason) === 'duplicate_collection') duplicate++
          else invalid++
        }
      }
      if (id === transferRequest) {
        const message = T.collection_import_result(added, duplicate, invalid)
        reportTransfer(message)
        toast(message)
      }
    } catch { reportTransfer(T.collection_import_read_failed) }
    finally {
      if (id === transferRequest) {
        importButton.disabled = false
        exportButton.disabled = !state.userCollections.length
      }
    }
  }
  $('#new-collection', v).onclick = () => presetDialog('collection')
  const sc = h('<div class="scroll"></div>'); v.append(sc)
  const lists = h(`<div class="file-collections collection-links">
    <button class="btn small" id="combine-collections" type="button" aria-haspopup="dialog">${T.search_sets.title}</button>
    <button class="btn small" id="collection-board" type="button" aria-haspopup="dialog">${esc(T.board.title)}</button>
    <span>${T.file_collections_browse}</span>
    <button type="button" class="btn small favorites-trigger" aria-haspopup="dialog">${T.favorites_title}</button>
    <button type="button" class="btn small recent-files-trigger" aria-haspopup="dialog">${T.recent_files_title}</button>
  </div>`)
  sc.append(lists)
  const board = $('#collection-board', lists)
  board.onclick = () => showMetadataBoard(board, metadataSaved)
  const combine = $('#combine-collections', lists)
  combine.onclick = () => {
    if (setDialog) return
    setDialog = openSearchSets({
      state, api, opener: combine, collectionError,
      save: (next, expected, searches) => presets.collections(api.saveUserCollection(next, expected, expected.length, searches), next.id),
      refresh: () => presets.refresh({ kind: 'saved_searches' }),
      saved: () => toast(T.collection_saved),
      onClose: () => { setDialog = null },
    })
  }
  const pins = $('.favorites-trigger', lists), recent = $('.recent-files-trigger', lists)
  pins.onclick = () => showFileList(pins, true)
  recent.onclick = () => showFileList(recent)
  if (collectionUndo) showCollectionUndo(sc, collectionUndo)
  const stats = await api.collections(), by = Object.fromEntries(stats.map(s => [s.id, s]))
  if (!sc.isConnected) return
  const custom = orderedCollections(state.userCollections)
  let mine
  sc.append(h(`<div class="section-title">${T.collection_custom}</div>`))
  if (custom.length) {
    mine = h('<div class="grid cols custom-cols"></div>'); sc.append(mine)
  } else sc.append(h(`<p class="collection-transfer-note" role="status">${T.collection_custom_empty}</p>`))
  sc.append(h(`<div class="section-title">${T.col_title}</div>`))
  const grid = h('<div class="grid cols"></div>'); sc.append(grid)
  COLLECTIONS.forEach(([id, color], i) => {
    const s = by[id] || { files: 0, bytes: 0, latest: 0 }
    const c = h(`<button class="card col-card ${s.files ? '' : 'empty'}" style="--c:${color};animation-delay:${i * 50}ms"><div class="glow"></div>
      <div class="col-icon">${ICON.c[id]}</div>
      <div class="col-name">${T.col[id][0]}</div><div class="col-desc">${T.col[id][1]}</div>
      <div class="col-foot"><span class="n" data-v="0">0</span><span>${s.files ? `${bytes(s.bytes)} · ${ago(s.latest)}` : T.col_none}</span></div></button>`)
    c.onclick = () => { state.collection = id; render() }
    grid.append(c); setTimeout(() => tween($('.n', c), s.files, { dur: 900 }), 100 + i * 50)
  })
  sc.append(h(`<p class="col-note">${state.snapshot?.config.content_search === false ? T.col_note_names : T.col_note}</p>`))
  if (mine) {
    const summaries = await collectionCards(api, custom)
    if (!sc.isConnected) return
    custom.forEach((c, i) => {
      const { total: count, latest } = summaries[i] || { total: 0, latest: 0 }
      const card = h(`<div class="card col-card custom-col ${count ? '' : 'empty'}" style="--c:var(--accent-2);animation-delay:${i * 50}ms" role="button" tabindex="0" aria-label="${esc(c.name)}"><div class="glow"></div><div class="col-icon">${ICON.folder}</div><div class="col-name">${esc(c.name)}</div><div class="col-desc">${esc(presetSummary(c, 'collection'))}</div><div class="col-foot"><span class="n" aria-live="polite">${fmt(count)}</span><span>${count ? ago(latest) : T.col_none}</span></div><div class="collection-card-actions"><button type="button" class="btn small" data-a="pin" aria-pressed="${c.pinned === true}">${c.pinned === true ? T.collection_unpin : T.collection_pin}</button><button type="button" class="btn small" data-a="manage">${T.collection_manage}</button></div></div>`)
      const restore = () => usePreset(c, 'collection')
      card.onclick = event => {
        if (event?.target?.closest?.('[data-a]')) return
        restore()
      }
      card.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); restore() } }
      const pin = card.querySelector('[data-a="pin"]')
      pin.onclick = event => { event.stopPropagation(); return toggleSmartCollectionPin(c, pin) }
      card.querySelector('[data-a="manage"]').onclick = event => { event.stopPropagation(); openUserCollection(c.id) }
      mine.append(card)
    })
  }
}
function collectionHead(name, color, icon, actions = '') {
  return h(`<div class="head collection-detail">
    <div class="col-head" style="--c:${color}">
      <button class="back" aria-label="${esc(T.aria_back)}">${ICON.back}</button>
      <div class="col-icon sm">${icon}</div>
      <div><h1>${esc(name)}</h1><p><span id="col-count"></span> <span id="collection-copy-status" role="status"></span></p></div>
    </div>
    <div class="head-actions">${actions}
      <button type="button" class="btn small" id="collection-copy-markdown" aria-describedby="collection-copy-status" disabled>${T.file_list_copy_markdown}</button>
    </div>
  </div>`)
}

// The header counts all matches. The rows and clipboard share just the visible page.
function showCollectionFiles(head, sc, files, total, edit) {
  $('#col-count', head).textContent = T.files(fmt(total))
  const list = $('#list', sc)
  const copy = $('#collection-copy-markdown', head)
  const status = $('#collection-copy-status', head)
  if (!files.length) {
    status.textContent = T.collection_copy_empty
    list.innerHTML = `<div class="empty collection-empty"><div><div class="orb"></div><div class="big">${T.collection_empty_title}</div><div>${T.collection_empty_sub}</div>
      ${edit ? `<div class="empty-actions"><button class="btn small primary" id="empty-edit">${T.collection_empty_edit}</button></div>` : ''}
    </div></div>`
    if (edit) $('#empty-edit', sc).onclick = edit
    return
  }
  list.innerHTML = listHTML(files)
  if (files.length < total) status.textContent = T.collection_copy_limit(files.length)
  copy.disabled = false
  let request = 0
  copy.onclick = async () => {
    const id = ++request
    let message
    try {
      await navigator.clipboard.writeText(markdownFileList(files))
      message = T.file_list_copied(files.length)
    } catch { message = T.file_list_copy_failed }
    if (copy.isConnected && id === request) toast(message)
  }
}

function matchChangeHTML(change) {
  const time = new Date(change.at * 1000)
  const label = time.toLocaleString(LANG, { dateStyle: 'medium', timeStyle: 'medium' })
  const paths = (title, items) => items.length
    ? `<h4>${title} (${fmt(items.length)})</h4><ul>${items.map(path => `<li><bdi>${escFileText(path)}</bdi></li>`).join('')}</ul>` : ''
  return `<details><summary>${T.match_history.summary(fmt(change.added.length), fmt(change.removed.length))}
    <time datetime="${time.toISOString()}">${esc(label)}</time></summary>
    ${paths(T.match_history.added, change.added)}${paths(T.match_history.removed, change.removed)}</details>`
}

async function loadCollectionDetail(v, head, id, rule, edit) {
  const sc = h(`<div class="scroll">${collectionActionMarkup()}<section class="match-history" aria-labelledby="match-title">
    <h3 id="match-title">${T.match_history.title}</h3><div id="match-notice" role="status">${T.summary_loading}</div>
    <div id="match-change"></div></section><div class="list" id="list"></div></div>`)
  v.append(sc)
  bindRows(sc)
  const observeAction = await bindCollectionAction(sc, id, rule, () => { syncStatus(); render() })
  if (sc.isConnected === false) return
  const notice = $('#match-notice', sc), change = $('#match-change', sc)
  const warn = (message, retry = true) => {
    notice.innerHTML = esc(message) + (retry ? ` <button class="btn small" id="match-retry">${T.retry}</button>` : '')
    if (retry) $('#match-retry', sc).onclick = render
  }
  const issue = error => {
    const reason = error?.message ?? error
    if (reason === 'collection_history_limit') return warn(T.match_history.limit, false)
    if (reason === 'collection_history_changed' || reason === 'user_collections_changed') return warn(T.match_history.conflict)
    warn(T.match_history.failed)
  }
  // Take the version before reading the index. A slow response must not
  // replace a newer visit or recreate history after a collection was deleted.
  let before, readError
  try { before = await api.collectionHistory(id, rule) }
  catch (error) { readError = error }
  if (sc.isConnected === false) return
  if (before?.latest) change.innerHTML = matchChangeHTML(before.latest)
  let files, total, valid = true
  try {
    if (rule) {
      const request = presetRequest(rule, MATCH_LIMIT)
      valid = hasPresetConditions(request)
      const result = valid ? await api.collectionSearch(request) : { hits: [], total: 0 }
      files = result.hits
      total = result.total
    } else {
      files = await api.collection(id, MATCH_LIMIT + 1)
      // The extra row detects overflow even if the card summary failed.
      const stats = await api.collections().catch(() => [])
      const count = stats.find(s => s.id === id)?.files
      total = Math.max(files.length, count ?? 0)
      valid = count == null || count === files.length
    }
  } catch {
    if (sc.isConnected !== false) warn(T.summary_error)
    return
  }
  if (sc.isConnected === false) return
  showCollectionFiles(head, sc, files.slice(0, 300), total, edit)
  if (valid) await observeAction?.(files, total)
  if (sc.isConnected === false) return
  if (!before) return issue(readError)
  if (total > MATCH_LIMIT) return warn(T.match_history.limit, false)
  if (!valid || files.length !== total) return warn(T.match_history.incomplete)
  try {
    const result = await api.collectionHistory(id, rule, { revision: before.revision, paths: files.map(f => f.path) })
    if (sc.isConnected === false) return
    notice.textContent = !before.revision ? T.match_history.first
      : result.revision === before.revision ? T.match_history.unchanged : ''
    if (result.latest) change.innerHTML = matchChangeHTML(result.latest)
  } catch (error) {
    if (sc.isConnected !== false) issue(error)
  }
}

async function viewUserCollection(v, id) {
  const expected = state.userCollections
  const c = expected.find(item => item.id === id)
  if (!c) { state.customCollection = null; return viewCollections(v) }
  const head = collectionHead(c.name, 'var(--accent-2)', ICON.folder, `
    <button class="btn small" id="open-collection">${T.collection_open_search}</button>
    <button class="btn small" id="edit-collection" aria-haspopup="dialog">${T.collection_empty_edit}</button>
    <button class="btn small" id="duplicate-collection">${T.collection_duplicate}</button>
    <button class="btn small" id="rename-collection" aria-haspopup="dialog">${T.collection_rename}</button>
    <button class="btn small danger" id="delete-collection">${T.collection_delete}</button>`)
  $('.back', head).onclick = () => { state.customCollection = null; render() }
  $('#open-collection', head).onclick = () => usePreset(c, 'collection')
  const edit = () => presetDialog('collection', c)
  $('#edit-collection', head).onclick = edit
  $('#rename-collection', head).onclick = () => presetDialog('collection', c, true)
  const duplicate = $('#duplicate-collection', head), remove = $('#delete-collection', head)
  const disarm = armed(remove, T.file_rule_confirm, async () => {
    duplicate.disabled = true
    try {
      await deleteSmartCollection(c, expected)
      toast(T.collection_deleted)
      $('#collection-undo')?.focus()
    } catch (reason) { toast(await collectionError(reason)) }
    finally { duplicate.disabled = false }
  }, '')
  duplicate.onclick = async () => {
    if (duplicate.disabled || head.isConnected === false) return
    disarm()
    duplicate.disabled = remove.disabled = true
    try {
      const copy = duplicateSmartCollection(expected, c, T.collection_copy_suffix)
      await presets.collections(api.saveUserCollection(copy, expected), copy.id)
      toast(T.collection_duplicated(copy.name))
      if (state.customCollection === copy.id) $('#rename-collection')?.focus()
    } catch (reason) { toast(await collectionError(reason)) }
    finally { duplicate.disabled = remove.disabled = false }
  }
  v.append(head)
  await loadCollectionDetail(v, head, id, c, edit)
}
async function viewCollection(v, id) {
  const color = Object.fromEntries(COLLECTIONS)[id]
  const head = collectionHead(T.col[id][0], color, ICON.c[id])
  $('.back', head).onclick = () => { state.collection = null; render() }
  v.append(head)
  await loadCollectionDetail(v, head, id, null)
}

// ---- timeline and insights
async function readSummary(sc, load, current) {
  sc.innerHTML = `<div class="empty summary-state" role="status">${T.summary_loading}</div>`
  try {
    const result = await load()
    if (!current()) return
    sc.innerHTML = ''
    return result
  } catch {
    if (!current()) return
    sc.innerHTML = `<div class="empty summary-state" role="alert"><div>${T.summary_error}
      <div class="empty-actions"><button class="btn small primary">${T.retry}</button></div></div></div>`
    $('button', sc).onclick = render
  }
}

function summaryEmpty(sc, message) {
  const info = deriveEmptyState({ snapshot: state.snapshot, tasks: state.tasks })
  if (info) {
    sc.innerHTML = emptyStateHTML(info)
    bindEmptyState(sc, info)
  } else {
    sc.innerHTML = `<div class="empty summary-state" role="status">${message}</div>`
  }
}

async function viewTimeline(v) {
  if (state.month) return viewMonth(v, state.month)
  v.append(h(`<div class="head"><div><h1>${T.tl_title}</h1><p>${T.tl_sub}</p></div></div>`))
  const sc = h('<div class="scroll"></div>'); v.append(sc)
  const revision = v.dataset.r
  const months = await readSummary(sc, () => api.timeline(), () => v.dataset.r === revision)
  if (!months) return
  if (!months.length) return summaryEmpty(sc, T.tl_empty)
  const { years, max } = timelineScale(months)
  const tl = h('<div class="tl"></div>')
  let year = null, i = 0
  for (const m of months) {
    const y = m.month.slice(0, 4)
    if (y !== year) { year = y; tl.append(h(`<div class="tl-year"><span>${T.tl_year(y)}</span><b>${T.files(fmt(years.get(y)))}</b></div>`)) }
    const kinds = m.kinds.map(k => `${T.kind[k.kind]} ${fmt(k.files)}`).join(' · ')
    const label = `${T.tl_month_full(m.month)} · ${T.files(fmt(m.files))} · ${bytes(m.bytes)} · ${kinds}`
    const r = h(`<button class="tl-row" aria-label="${esc(label)}" title="${esc(kinds)}" style="animation-delay:${Math.min(i++, 20) * 22}ms"><i class="dot"></i>
      <div class="tl-m">${T.tl_month(m.month)}</div>
      <div class="tl-bar"><div class="tl-fill" data-w="${m.files / max * 100}">${m.kinds.map(k => `<b style="--c:${kc(k.kind)};flex:${k.files}"></b>`).join('')}</div></div>
      <div class="tl-kinds">${m.kinds.slice(0, 3).map(k => `<span style="--c:${kc(k.kind)}"><i></i>${T.kind[k.kind]} ${fmt(k.files)}</span>`).join('')}</div>
      <div class="tl-n">${fmt(m.files)}</div><div class="tl-s">${bytes(m.bytes)}</div></button>`)
    r.onclick = () => { state.month = m.month; state.monthKind = null; state.monthOffset = 0; render() }
    tl.append(r)
  }
  sc.append(tl)
  requestAnimationFrame(() => requestAnimationFrame(() => sc.querySelectorAll('[data-w]').forEach(b => b.style.width = b.dataset.w + '%')))
}

async function viewMonth(v, month) {
  const head = h(`<div class="head"><div class="col-head" style="--c:var(--accent)"><button class="back" aria-label="${esc(T.aria_back)}">${ICON.back}</button><div class="col-icon sm">${ICON.timeline}</div>
    <div><h1>${T.tl_month_full(month)}</h1><p id="col-count" aria-live="polite"></p></div></div>
    <div class="tl-pages"><button class="btn small" hidden>${T.tl_prev}</button><button class="btn small" hidden>${T.tl_next}</button></div></div>`)
  $('.back', head).onclick = () => { state.month = null; render() }
  v.append(head)
  const [prev, next] = head.querySelectorAll('.tl-pages button')
  const chips = h(`<div class="chips tl-chips" role="group" aria-label="${esc(T.aria_filter)}"></div>`); v.append(chips)
  const sc = h('<div class="scroll"></div>'); v.append(sc)
  bindRows(sc)
  const revision = v.dataset.r
  let request = 0, stat
  async function draw(kind, offset) {
    const id = ++request
    state.monthKind = kind; state.monthOffset = offset
    prev.disabled = next.disabled = true
    $('#col-count', head).textContent = ''
    const page = await readSummary(sc, () => monthPage(api, month, kind, offset, stat),
      () => v.dataset.r === revision && request === id)
    if (!page) return
    if (!page.stat) {
      prev.hidden = next.hidden = true; chips.innerHTML = ''
      return summaryEmpty(sc, T.tl_month_empty)
    }
    const { items, total } = page
    const { kind: k, offset: start } = page
    state.monthKind = k; state.monthOffset = start
    const end = start + items.length
    $('#col-count', head).textContent = total > PAGE_SIZE ? T.tl_range(fmt(start + 1), fmt(end), fmt(total)) : T.files(fmt(total))
    prev.hidden = next.hidden = total <= PAGE_SIZE
    prev.disabled = !start; next.disabled = end >= total
    prev.onclick = () => draw(k, start - PAGE_SIZE)
    next.onclick = () => draw(k, end)
    if (stat !== page.stat) {
      stat = page.stat
      const counts = new Map(stat.kinds.map(c => [c.kind, c.files]))
      chips.innerHTML = [`<button class="chip" data-k="">${T.all} <b>${fmt(stat.files)}</b></button>`,
        ...KINDS.filter(x => counts.has(x)).map(x => `<button class="chip" data-k="${x}" style="--c:${kc(x)}"><i aria-hidden="true"></i>${T.kind[x]} <b>${fmt(counts.get(x))}</b></button>`)].join('')
    }
    chips.querySelectorAll('button').forEach(b => {
      const selected = b.dataset.k || null
      b.classList.toggle('on', k === selected); b.setAttribute('aria-pressed', k === selected)
      b.onclick = () => draw(selected, 0)
    })
    sc.innerHTML = `<div class="list" id="list">${listHTML(items)}</div>`
    sc.scrollTop = 0
  }
  return draw(state.monthKind, state.monthOffset || 0)
}

// ---- share card: a picture of "your Mac in files" for WeChat / Xiaohongshu
async function shareCard(ov, totalFiles, totalBytes) {
  const W = 1080, H = 1440, c = document.createElement('canvas'); c.width = W; c.height = H
  const g = c.getContext('2d'), css = getComputedStyle(document.documentElement)
  const color = k => css.getPropertyValue(`--k-${k}`).trim() || '#8b7cf6'
  const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#1b1640'); bg.addColorStop(0.55, '#0f1424'); bg.addColorStop(1, '#2a1426')
  g.fillStyle = bg; g.fillRect(0, 0, W, H)
  const glow = (x, y, r, col) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, col); gr.addColorStop(1, 'transparent'); g.fillStyle = gr; g.fillRect(0, 0, W, H) }
  glow(200, 160, 620, 'rgba(139,124,246,.45)'); glow(980, 1300, 700, 'rgba(244,114,182,.22)'); glow(900, 420, 420, 'rgba(56,189,248,.16)')
  const font = (w, px) => `${w} ${px}px -apple-system, "PingFang SC", "PingFang TC", "Helvetica Neue", sans-serif`
  g.fillStyle = 'rgba(255,255,255,.65)'; g.font = font(600, 40); g.fillText(T.share_title, 90, 150)
  g.fillStyle = '#fff'; g.font = font(800, 200); g.fillText(fmt(totalFiles), 84, 380, W - 168)
  g.fillStyle = 'rgba(255,255,255,.8)'; g.font = font(600, 46)
  g.fillText(`${T.share_files} · ${bytes(totalBytes)}`, 90, 460)
  // stacked bar by kind
  let x = 90; const bw = W - 180, top = 540
  g.save(); g.beginPath(); g.roundRect(90, top, bw, 34, 17); g.clip()
  for (const k of ov.kinds) {
    if (!k.bytes) continue
    const w = bw * k.bytes / totalBytes
    g.fillStyle = color(k.kind); g.fillRect(x, top, w, 34); x += w
  }
  g.restore()
  // legend: top kinds with counts
  ov.kinds.slice(0, 6).forEach((k, i) => {
    const cx = 90 + (i % 2) * 460, cy = 680 + Math.floor(i / 2) * 92
    g.fillStyle = color(k.kind); g.beginPath(); g.arc(cx + 14, cy - 14, 14, 0, 7); g.fill()
    g.fillStyle = '#fff'; g.font = font(700, 42); g.fillText(T.kind[k.kind], cx + 46, cy)
    g.fillStyle = 'rgba(255,255,255,.55)'; g.font = font(500, 34); g.fillText(fmt(k.files), cx + 46 + g.measureText(T.kind[k.kind]).width * 1.25 + 16, cy)
  })
  // facts
  const facts = []
  const sc = [...ov.kinds].sort((a, b) => b.folders - a.folders)[0]
  if (sc) facts.push(T.share_scatter(T.kind[sc.kind], fmt(sc.folders)))
  if (ov.forgotten_files) facts.push(T.share_forgot(fmt(ov.forgotten_files)) + ' · ' + bytes(ov.forgotten_bytes))
  if (ov.active_7d) facts.push(T.share_week(fmt(ov.active_7d)))
  facts.forEach((f, i) => {
    const y = 1010 + i * 110
    g.fillStyle = 'rgba(255,255,255,.08)'; g.beginPath(); g.roundRect(90, y - 66, W - 180, 90, 24); g.fill()
    g.fillStyle = '#fff'; g.font = font(600, 38); g.fillText(f, 130, y - 8, W - 260)
  })
  g.fillStyle = 'rgba(255,255,255,.5)'; g.font = font(500, 32); g.fillText(T.share_foot, 90, H - 90)
  g.fillStyle = 'rgba(255,255,255,.85)'; g.font = font(800, 40); const lw = g.measureText('Lumen').width; g.fillText('Lumen', W - 90 - lw, H - 90)
  return c
}
async function openShare(ov, totalFiles, totalBytes) {
  const canvas = await shareCard(ov, totalFiles, totalBytes)
  const previous = document.activeElement
  const m = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-label="${esc(T.aria_dialog_share)}"><div class="modal share"><img alt="${esc(T.share_title)}"><div class="modal-actions">
    <button class="btn" data-a="close">${T.share_close}</button><button class="btn primary" data-a="save" aria-label="${esc(T.share_save)}">${ICON.share}${T.share_save}</button></div></div></div>`)
  $('img', m).src = canvas.toDataURL('image/png')
  let release = () => {}
  const close = () => { release(); m.classList.add('out'); setTimeout(() => { m.remove(); previous?.focus() }, 180) }
  m.onclick = e => { if (e.target === m || e.target.dataset.a === 'close') close() }
  $('[data-a="save"]', m).onclick = async () => {
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'))
    try { await api.saveShareCard(new Uint8Array(await blob.arrayBuffer())); toast(T.share_saved); close() } catch { toast(T.share_error) }
  }
  document.body.append(m)
  release = trapFocus(m, close)
}

// ---- insights
async function viewInsights(v) {
  const head = h(`<div class="head"><div><h1>${T.ins_title}</h1><p>${T.ins_sub}</p></div><button class="btn" id="share" hidden>${ICON.share}${T.share_btn}</button></div>`)
  v.append(head)
  const sc = h('<div class="scroll"></div>'); v.append(sc)
  const revision = v.dataset.r
  const ov = await readSummary(sc, () => api.overview(), () => v.dataset.r === revision)
  if (!ov) return
  const totalFiles = ov.kinds.reduce((a, k) => a + k.files, 0), totalBytes = ov.kinds.reduce((a, k) => a + k.bytes, 0)
  if (!totalFiles) return summaryEmpty(sc, T.ins_empty)
  const share = $('#share', head)
  share.onclick = () => openShare(ov, totalFiles, totalBytes)
  share.hidden = false
  const scattered = [...ov.kinds].sort((a, b) => b.folders - a.folders)[0]
  const hero = h(`<div class="card hero-card" style="--c:var(--accent)"><div class="glow"></div>
    <div><h2>${T.ins_total}</h2><div class="n" id="ins-n">0</div><div class="s">${bytes(totalBytes)}</div>
      ${totalBytes ? `<div class="stack">${ov.kinds.filter(k => k.bytes).map(k => `<b style="--c:${kc(k.kind)}" data-w="${k.bytes / totalBytes * 100}"></b>`).join('')}</div>` : ''}
      <div class="legend">${ov.kinds.slice(0, 6).map(k => `<span style="--c:${kc(k.kind)}"><i></i>${T.kind[k.kind]} ${bytes(k.bytes)}</span>`).join('')}</div></div>
    <div class="insight-line">
      ${scattered ? `<p>${T.ins_scatter(T.kind[scattered.kind], fmt(scattered.folders))}</p>` : ''}
      <p>${T.ins_week(fmt(ov.active_7d))}</p>
      ${ov.forgotten_files ? `<p>${T.ins_forgot(fmt(ov.forgotten_files), bytes(ov.forgotten_bytes))}</p>` : ''}
    </div></div>`)
  const grid = h('<div class="grid"></div>'); grid.append(hero); sc.append(grid)
  sc.append(h(`<div class="section-title">${T.ins_kinds}</div>`))
  const g2 = h('<div class="grid"></div>'); sc.append(g2)
  const maxB = Math.max(...ov.kinds.map(k => k.bytes), 1)
  ov.kinds.forEach((k, i) => {
    const c = h(`<div class="card" style="--c:${kc(k.kind)};animation-delay:${i * 50}ms"><div class="glow"></div>
      <div class="k"><i></i>${T.kind[k.kind]}</div><div class="n" data-v="0">0</div>
      <div class="s">${bytes(k.bytes)} · ${T.in_folders(fmt(k.folders))}</div><div class="bar"><b data-w="${(k.bytes / maxB * 100).toFixed(1)}"></b></div></div>`)
    g2.append(c); setTimeout(() => tween($('.n', c), k.files, { dur: 1100 }), 120 + i * 50)
  })
  if (ov.top_folders.length) sc.append(h(`<div class="section-title">${T.ins_folders}</div>`))
  const list = h('<div class="list"></div>')
  if (ov.top_folders.length) sc.append(list)
  ov.top_folders.forEach((f, i) => {
    const r = h(`<div class="row" role="button" tabindex="0" aria-label="${esc(T.aria_file_result(f.path.split('/').pop() || f.path, shortPath(f.path)))}" data-path="${esc(f.path)}" style="grid-template-columns:36px 1fr auto auto;animation-delay:${i * 40}ms">
      <div class="tile">${ICON.folder}</div><div class="txt"><div class="name">${esc(f.path.split('/').pop() || f.path)}</div><div class="path"><span>${esc(shortPath(f.path))}</span></div></div>
      <div class="size">${T.files(fmt(f.files))}</div><div class="date">${bytes(f.bytes)}</div></div>`)
    r.ondblclick = () => act('reveal', f.path)
    r.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act('reveal', f.path) } }
    list.append(r)
  })
  tween($('#ins-n', hero), totalFiles, { dur: 1300 })
  requestAnimationFrame(() => requestAnimationFrame(() => sc.querySelectorAll('[data-w]').forEach(b => b.style.width = b.dataset.w + '%')))
}

// ---- duplicates
async function viewDupes(v) {
  const t = T.duplicate_cleanup, r = v.dataset.r
  const current = () => state.view === 'dupes' && v.dataset.r === r
  const header = h(`<div class="head"><div><h1>${T.dupes_title}</h1><p>${T.dupes_sub}</p><p class="dupe-policy">${T.dupes_policy}</p></div>
    <div class="dupe-toolbar"><button class="btn small" id="dupe-log">${esc(T.file_transfer.log)}</button><div id="dupe-total"></div></div></div>`)
  v.append(header)
  const log = $('#dupe-log', header), head = $('#dupe-total', header)
  function showLog(batch) {
    let changed = false
    showTransferDialog([], true, () => {
      if (!current()) return
      if (changed) render()
      else log.focus()
    }, () => { changed = true; syncStatus() }, batch)
  }
  log.onclick = () => showLog()
  const notice = h('<div class="dupe-notice" role="status" hidden></div>')
  v.append(notice)
  const sc = h(`<div class="scroll"><div class="empty" style="padding:60px"><div><div class="orb"></div><div class="big">${T.dupes_loading}</div><button class="btn small" id="dupe-stop" style="margin-top:14px">${T.dupes_stop}</button></div></div></div>`); v.append(sc)
  bindRows(sc)
  // The first look hashes big same-size files in full and can take minutes:
  // Stop ends it (v0.9); fingerprints already taken are kept.
  $('#dupe-stop', sc).onclick = () => api.cancelDuplicates()
  let scan
  try { scan = await api.duplicates() } catch (e) {
    if (!current()) return
    const stopped = String(e).includes('cancelled')
    sc.innerHTML = `<div class="empty" style="padding:60px"><div><div class="big">${stopped ? T.dupes_stopped : esc(String(e))}</div><button class="btn small" id="dupe-again" style="margin-top:14px">${T.dupes_retry}</button></div></div>`
    $('#dupe-again', sc).onclick = () => render()
    return
  }
  // Left (or left and came back) while it loaded: the page on screen is not this one.
  if (!current()) return
  const { revision, groups } = scan
  if (!groups.length) { sc.innerHTML = `<div class="empty" style="padding:60px"><div><div class="big">${T.dupes_none}</div></div></div>`; return }
  let busy = false, problems = 0
  const keep = groups.map(() => 0)
  const drawHead = () => {
    const live = groups.map((_, i) => i).filter(i => !groups[i].done)
    const wasted = live.reduce((a, i) => a + groups[i].wasted, 0)
    head.innerHTML = wasted > 0 ? `<button class="btn primary" id="dupe-all">${esc(t.all(bytes(wasted)))}</button>` : ''
    const b = $('#dupe-all', head)
    if (b) b.onclick = () => review(live, b)
    notice.hidden = !problems
    if (problems) {
      notice.innerHTML = `<span>${T.dupes_review(problems)}</span><button class="btn small">${T.dupes_rescan}</button>`
      $('button', notice).onclick = () => render()
    }
  }
  const age = ageFormatter()
  sc.innerHTML = groups.map((g, gi) => `<div class="list dupe" data-g="${gi}" style="animation:rowIn .5s var(--ease) ${gi * 60}ms both">
    <div class="dupe-head"><span>${esc(g.files[0].name)} · ${T.dupes_copies(g.files.length)}</span>
      <span class="dupe-acts"><b>${T.dupes_wasted(bytes(g.wasted))}</b><button class="btn small" data-trash="${gi}">${esc(t.group)}</button></span></div>
    ${g.files.map((f, i) => rowHTML(f, i, { age, extra: `<button class="keep ${i === 0 ? 'on' : ''}" data-keep="${i}" title="${T.dupes_kept}" aria-label="${esc(T.dupes_kept)}" aria-pressed="${i === 0}">${ICON.check}<span>${T.dupes_keep}</span></button>` })).join('')}</div>`).join('')
  sc.querySelectorAll('.dupe').forEach(el => {
    const gi = Number(el.dataset.g)
    el.addEventListener('click', e => {
      const k = e.target.closest('[data-keep]'); if (!k || busy || groups[gi].done) return
      e.stopPropagation()
      markKeeper(el, gi, Number(k.dataset.keep))
    })
    el.querySelectorAll('.row')[0]?.classList.add('kept')
    const button = $('[data-trash]', el)
    button.onclick = () => review([gi], button)
  })
  drawHead()

  function markKeeper(el, group, choice) {
    keep[group] = choice
    el.querySelectorAll('[data-keep]').forEach((b, i) => {
      b.classList.toggle('on', i === choice)
      b.setAttribute('aria-pressed', i === choice)
    })
    el.querySelectorAll('.row').forEach((row, i) => row.classList.toggle('kept', i === choice))
  }

  function review(indices, opener) {
    if (busy) return
    if (!current() || indices.some(i => groups[i].done)) return
    busy = true
    const initial = indices.map(group => ({ group, keep: keep[group] }))
    showDuplicateCleanup(groups, initial, () => {
      busy = false
      if (current()) opener.focus()
    }, choices => {
      if (!current()) throw new Error('stale')
      return api.trashDuplicates(revision, choices)
    }, finish)
  }

  function finish(choices, { results, batch }) {
    busy = false
    if (!current()) {
      toast(batch ? T.file_transfer.log : T.dupes_reason.unknown)
      return
    }
    for (const { group, keep } of choices) {
      const g = groups[group], el = $(`.dupe[data-g="${group}"]`, sc)
      const { moved, issue } = results.find(r => r.group === group) ?? { moved: [], issue: { reason: 'unknown' } }
      markKeeper(el, group, keep)
      g.done = true
      el.querySelectorAll('button').forEach(b => { b.disabled = true })
      const rows = el.querySelectorAll('.row')
      for (const i of moved) rows[i].classList.add('gone')
      const header = $('.dupe-head', el), acts = $('.dupe-acts', el)
      if (moved.length) header.firstElementChild.textContent = `${g.files[keep].name} · ${T.dupes_copies(g.files.length - moved.length)}`
      if (issue) {
        problems++
        acts.textContent = moved.length ? T.dupes_partial(moved.length) : issue.reason === 'unknown' ? '' : T.dupes_skipped
        const file = g.files[issue.file]
        const label = issue.file === keep ? T.dupes_keeper : T.dupes_target
        const message = T.dupes_reason[issue.reason] || T.dupes_reason.unknown
        const note = h('<div class="dupe-issue"></div>')
        note.textContent = file ? `${message} ${label(shortPath(file.path))}` : message
        header.after(note)
      } else {
        acts.innerHTML = `<b class="ok">${ICON.check}${T.dupes_kept}</b>`
        setTimeout(() => el.classList.add('done'), 700)
      }
    }
    drawHead()
    if (batch) showLog(batch)
    else log.focus()
    syncStatus()
  }
}

const ARM_TIMEOUT_MS = 3000
/** A destructive button that needs a second click within 3 s. */
function armed(btn, confirmText, run, icon = ICON.trash, onArm, restore) {
  const label = btn.innerHTML; let t
  const reset = () => {
    clearTimeout(t)
    btn.classList.remove('armed')
    if (restore) restore()
    else btn.innerHTML = label
  }
  btn.onclick = async e => {
    e.stopPropagation()
    if (btn.disabled || btn.isConnected === false) return
    if (!btn.classList.contains('armed')) {
      onArm?.()
      const text = typeof confirmText === 'function' ? confirmText() : confirmText
      btn.classList.add('armed'); btn.innerHTML = `${icon}${text}`
      t = setTimeout(reset, ARM_TIMEOUT_MS); return
    }
    clearTimeout(t); btn.disabled = true
    try { await run() }
    catch { toast(T.action_error) }
    finally { btn.disabled = false; reset() }
  }
  return () => { if (btn.classList.contains('armed') && !btn.disabled) reset() }
}

// ---- settings
function workspaceField() {
  const t = T.workspace
  const root = h(`<section class="field workspace" aria-labelledby="workspace-title">
    <h3 id="workspace-title">${t.title}</h3><p>${t.help}</p>
    <div class="workspace-actions">
      <button type="button" class="btn" id="workspace-export">${t.export}</button>
      <button type="button" class="btn" id="workspace-choose" aria-controls="workspace-preview">${t.choose}</button>
      <input id="workspace-file" type="file" accept=".json,application/json" hidden>
    </div>
    <div id="workspace-preview" hidden>
      <strong>${t.preview}</strong><p id="workspace-counts"></p>
      <label>${t.strategy}
        <select class="tagin" id="workspace-strategy"><option value="skip">${t.skip}</option><option value="rename">${t.rename}</option></select>
      </label>
      <p id="workspace-conflicts"></p><ul id="workspace-list"></ul><p>${t.merge}</p>
      <div class="workspace-actions">
        <button class="btn" id="workspace-cancel">${T.cancel}</button>
        <button class="btn primary" id="workspace-apply" disabled>${t.apply}</button>
      </div>
    </div>
    <div id="workspace-status" role="status" aria-live="polite" aria-atomic="true"></div>
  </section>`)
  const el = id => $('#workspace-' + id, root)
  const save = el('export'), choose = el('choose'), picker = el('file'), cancel = el('cancel')
  const preview = el('preview'), strategy = el('strategy'), apply = el('apply'), status = el('status')
  let data, expected, plan, busy = false
  function clear() {
    data = expected = plan = null
    preview.hidden = true
    apply.disabled = true
    el('list').innerHTML = ''
    status.textContent = ''
  }
  function lock(value) {
    busy = value
    save.disabled = choose.disabled = cancel.disabled = strategy.disabled = value
    apply.disabled = value || !plan || !!plan.limit || !(plan.added || plan.updated)
    if (value) status.textContent = t.busy
  }
  function draw() {
    plan = workspacePlan(expected, data, strategy.value)
    preview.hidden = false
    el('counts').textContent = t.counts(data.collections.length, data.searches.length, data.history.length, data.favorites.length, data.groups.length)
    el('conflicts').textContent = t.conflicts(plan.conflicts.length)
    el('list').innerHTML = plan.conflicts.map(({ kind, name, renamed }) =>
      `<li>${t[kind]} · <bdi>${esc(name)}</bdi> → <bdi>${esc(renamed || t.skipped)}</bdi></li>`).join('')
    status.textContent = plan.limit ? t[plan.limit] : plan.added || plan.updated ? t.plan(plan.added, plan.updated) : t.unchanged
    lock(false)
  }
  clear()
  cancel.onclick = () => { if (!busy) { clear(); choose.focus() } }
  strategy.onchange = () => { if (!busy && data) draw() }
  choose.onclick = () => { if (!busy) picker.click() }
  picker.onchange = async () => {
    const file = picker.files?.[0]
    picker.value = ''
    if (busy || !file) return
    clear()
    lock(true)
    try {
      data = parseWorkspace(await readTransferFile(file))
      if (!workspaceSize(data)) { clear(); status.textContent = t.emptyFile; return }
      expected = await api.workspaceSnapshot()
      strategy.value = 'skip'
      draw()
      strategy.focus()
    } catch {
      clear()
      status.textContent = t.invalid
    } finally { lock(false) }
  }
  apply.onclick = async () => {
    if (busy || !plan || apply.disabled) return
    lock(true)
    try {
      await api.importWorkspace(plan.expected, plan.next)
      const message = t.done(plan.added, plan.updated)
      clear()
      status.textContent = message
      if (root.isConnected === false) toast(message)
    } catch (error) {
      const code = error?.message ?? error
      if (code === 'workspace_changed' || code === 'workspace_invalid') {
        clear()
        status.textContent = code === 'workspace_changed' ? t.changed : t.invalid
      } else status.textContent = t.failed
    } finally {
      lock(false)
      if (!plan) choose.focus()
    }
  }
  save.onclick = async () => {
    if (busy) return
    clear()
    lock(true)
    try {
      const snapshot = await api.workspaceSnapshot()
      if (!workspaceSize(snapshot)) { status.textContent = t.empty; return }
      const json = exportWorkspace(snapshot)
      if (isApp) status.textContent = t.exported(await api.downloadWorkspace(json))
      else {
        downloadFile(json, 'application/json;charset=utf-8', 'lumen-workspace.json')
        status.textContent = t.started
      }
    } catch { status.textContent = t.exportFailed }
    finally { lock(false) }
  }
  return root
}

async function viewSettings(v) {
  const r = v.dataset.r, snap = await refreshSnapshot()
  if (v.dataset.r !== r) return // 等快照时已切到别的页面：不要把设置画进去
  v.append(h(`<div class="head"><div><h1>${T.settings_title}</h1><p>${T.settings_sub}</p></div></div>`))
  const sc = h('<div class="scroll"><div class="form"></div></div>'); v.append(sc)
  const form = $('.form', sc)
  const reviewingScope = !!snap.config.scope_needs_review
  healthPanel = indexHealthPanel(api, { scan: state.tasks?.scan, review: reviewingScope,
    watchFailed: state.tasks?.watch_failed, sync: syncStatus })
  const panel = healthPanel
  const repair = $('#ih-repair', panel.root), repairLog = $('#ih-log', panel.root)
  const refreshHealth = () => panel.refresh()
  const showRepairLog = (opener, batch) => showTransferDialog([], true, () => opener.focus(), refreshHealth, batch)
  repairLog.onclick = () => showRepairLog(repairLog)
  repair.onclick = () => {
    if (!repair.disabled) showIndexRepair(api, () => repair.focus(), (batch, recheck) => {
      refreshHealth()
      showRepairLog(repair, batch)
      toast(recheck)
    }, downloadFile, refreshHealth)
  }
  form.append(healthPanel.root)
  healthPanel.queue.refresh()
  healthPanel.refresh()
  form.append(workspaceField())
  const pathList = (title, p, items, addLabel, save, configKey, required = false) => {
    const f = h(`<div class="field"><h3>${title}</h3><p>${p}</p><div class="paths"></div><button class="btn">${ICON.plus}${addLabel}</button></div>`)
    const update = async next => {
      if (f.inert) return
      f.inert = true
      try {
        setSnapshotConfig(await save(next))
        scopePanel.sync()
        items = [...(state.snapshot.config[configKey] || [])]; draw()
        await syncStatus()
        if (reviewingScope && !state.snapshot.config.scope_needs_review && state.view === 'settings') await render()
      } catch { toast(T.settings_error) }
      finally { f.inert = false }
    }
    const draw = () => {
      $('.paths', f).innerHTML = items.map((x, i) => {
        const removable = !required || items.length > 1
        return `<div class="pathrow">${ICON.folder}<span>${esc(shortPath(x))}</span><button data-i="${i}" ${removable ? '' : 'disabled'} aria-label="${esc(T.aria_remove + ' ' + shortPath(x))}">${ICON.x}</button></div>`
      }).join('')
      $('.paths', f).querySelectorAll('button').forEach(b => b.onclick = () => update(items.filter((_, i) => i !== Number(b.dataset.i))))
    }
    $('.btn', f).onclick = async () => {
      try {
        const path = await api.pickFolder()
        if (path && f.isConnected !== false && !items.includes(path)) await update([...items, path])
      } catch { toast(T.folder_error) }
    }
    draw(); return f
  }
  // Rebind only the four scope editors after a successful switch. Other
  // settings, including unfinished workspace imports, stay exactly as drawn.
  const scopeEditors = config => [
    pathList(T.set_roots, reviewingScope ? T.scope_warning : T.set_roots_p, [...config.roots], T.set_add, items => api.setRoots(items), 'roots', true),
    exclusionField(api, config.index_exclusions, patch => {
      setSnapshotConfig(patch)
      scopePanel.sync()
      syncStatus().catch(() => toast(T.status_error))
    }, render),
    pathList(T.set_excl, T.set_excl_p, [...config.excluded_paths], T.set_add_excl, items => api.setExcluded(items), 'excluded_paths'),
    skipField([...(config.excluded_names || [])], () => scopePanel.sync()),
  ]
  let editors = scopeEditors(snap.config)
  const scopePanel = scopePresetField(api, {
    config: () => state.snapshot.config,
    pending: () => editors.some(editor => editor.inert || editor.hasDraft?.()),
    switching: value => { for (const editor of editors) editor.inert = value },
    reload: render,
    applied: patch => {
      setSnapshotConfig(patch)
      if (v.dataset.r === r) {
        const next = scopeEditors(state.snapshot.config)
        editors.forEach((editor, i) => editor.replaceWith(next[i]))
        editors = next
      }
      syncStatus().catch(() => toast(T.status_error))
    },
  })
  form.append(scopePanel.root)
  for (const editor of editors.slice(0, 3)) form.append(editor)
  if (!snap.fullDiskAccess) form.prepend(fdaCard())
  const feats = h(`<div class="field"><h3>${T.set_features}</h3>
    ${toggleRow('content', T.set_content, T.set_content_p, snap.config.content_search !== false)}
    ${toggleRow('ocr', T.set_ocr, T.set_ocr_p, snap.config.ocr !== false)}
    ${toggleRow('semantic', T.set_semantic, T.set_semantic_p, snap.config.semantic !== false)}
    ${toggleRow('icloud', T.set_icloud, T.set_icloud_p, snap.config.include_icloud !== false)}
    ${toggleRow('cloudstorage', T.set_cloud_storage, T.set_cloud_storage_p, snap.config.include_cloud_storage !== false)}
    ${toggleRow('external', T.set_external, T.set_external_p, snap.config.include_external !== false)}</div>`)
  if (reviewingScope) feats.querySelectorAll('button').forEach(b => { b.disabled = true })
  form.append(feats)
  form.append(bgField(snap))
  form.append(editors[3])
  const gen = h(`<div class="field"><h3>${T.set_general}</h3>
    <div class="toggle"><div><label for="language"><b>${T.set_language}</b></label></div>
      <select id="language"><option value="auto">${T.language_auto}</option>
        ${Object.entries(translations).map(([id, strings]) =>
          `<option value="${id}" lang="${id}">${strings.language_name}</option>`).join('')}
      </select></div>
    ${toggleRow('quick', T.set_quick, T.set_quick_p, snap.config.quick_panel !== false)}
    ${toggleRow('login', T.set_login, T.set_login_p, !!snap.config.launch_at_login)}
    <div class="toggle"><div><b>${T.set_theme}</b></div><div class="seg plain" id="theme" role="group" aria-label="${esc(T.set_theme)}">${['auto', 'light', 'dark'].map(t =>
      `<button data-t="${t}" class="${(snap.config.theme || 'auto') === t ? 'on' : ''}" aria-pressed="${(snap.config.theme || 'auto') === t}">${T['theme_' + t]}</button>`).join('')}</div></div></div>`)
  form.insertBefore(gen, form.querySelector('.field:not(.fda)'))
  const language = $('#language', gen)
  language.value = languagePreference(snap.config.language)
  language.onchange = async () => {
    language.disabled = true
    try {
      setSnapshotConfig(await api.setOptions({ language: language.value }))
    } catch {
      language.value = languagePreference(snap.config.language)
      language.disabled = false
      toast(T.language_error)
      return
    }
    applyLanguage(state.snapshot)
    const scrollTop = sc.scrollTop
    await render()
    if (state.view === 'settings' && $('#language')) {
      $('.scroll', v).scrollTop = scrollTop
      $('#language').focus({ preventScroll: true })
    }
  }
  gen.querySelectorAll('.switch').forEach(sw => sw.onclick = async () => {
    const on = !sw.classList.contains('on'); sw.classList.toggle('on', on); sw.setAttribute('aria-pressed', on)
    const cfg = await setOption(sw, on, sw.dataset.k === 'quick' ? { quickPanel: on } : { launchAtLogin: on }); if (!cfg) return
    setSnapshotConfig(cfg)
  })
  gen.querySelectorAll('#theme button').forEach(b => b.onclick = async () => {
    const buttons = gen.querySelectorAll('#theme button')
    buttons.forEach(x => { x.disabled = true; x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b) })
    applyTheme(b.dataset.t)
    try {
      setSnapshotConfig(await api.setOptions({ theme: b.dataset.t }))
    }
    catch {
      applyTheme(state.snapshot.config.theme)
      gen.querySelectorAll('#theme button').forEach(x => { const on = x.dataset.t === state.snapshot.config.theme; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on) })
      toast(T.settings_error)
    } finally { buttons.forEach(x => { x.disabled = false }) }
  })
  feats.querySelectorAll('.switch').forEach(sw => sw.onclick = async () => {
    const on = !sw.classList.contains('on'); sw.classList.toggle('on', on); sw.setAttribute('aria-pressed', on)
    const cfg = await setOption(sw, on, { content: { contentSearch: on }, ocr: { ocr: on }, semantic: { semantic: on }, icloud: { includeIcloud: on }, cloudstorage: { includeCloudStorage: on }, external: { includeExternal: on } }[sw.dataset.k]); if (!cfg) return
    setSnapshotConfig(cfg); scopePanel.sync(); await syncStatus()
  })
  const hk = h(`<div class="field"><h3>${T.set_hotkey_title}</h3><p>${T.set_shortcuts_p}</p>
    <button class="hotkey" id="hk" aria-label="${esc(T.set_hotkey_title)}">${keycaps(snap.config.hotkey || 'Alt+Space')}</button></div>`)
  form.append(hk)
  recordHotkey($('#hk', hk))
  const upd = h(`<div class="field"><h3>${T.set_update}</h3>
    ${toggleRow('update', T.set_update, T.set_update_p(snap.version || ''), snap.config.auto_update !== false)}
    <button class="btn" id="upd-check">${T.set_update_check}</button></div>`)
  $('h3', upd).remove()
  form.append(upd)
  $('.switch', upd).onclick = async e => {
    const sw = e.currentTarget, on = !sw.classList.contains('on'); sw.classList.toggle('on', on); sw.setAttribute('aria-pressed', on)
    const cfg = await setOption(sw, on, { autoUpdate: on }); if (!cfg) return
    setSnapshotConfig(cfg)
  }
  $('#upd-check', upd).onclick = () => checkForUpdate(true)
  form.append(h(`<div class="field"><h3>${T.set_privacy}</h3><p>${T.set_privacy_p}</p></div>`))
  const lg = h(`<div class="field"><h3>${T.set_log}</h3><p>${T.set_log_p}</p><button class="btn" id="set-log">${T.set_log_btn}</button></div>`)
  form.append(lg)
  $('#set-log', lg).onclick = () => api.showLog().catch(() => toast(T.action_error))
  const dg = h(`<div class="field"><h3>${T.set_diagnostics}</h3><p>${T.set_diagnostics_p}</p><button class="btn" id="set-diagnostics">${T.set_diagnostics_btn}</button></div>`)
  form.append(dg)
  $('#set-diagnostics', dg).onclick = async button => {
    button.currentTarget.disabled = true
    try { await api.exportDiagnostics(); toast(T.diagnostics_saved) }
    catch { toast(T.diagnostics_error) }
    finally { button.currentTarget.disabled = false }
  }
  const rb = h(`<div class="field"><h3>${T.set_rebuild}</h3><p>${T.set_rebuild_p}</p><button class="btn danger" id="set-rebuild">${ICON.refresh || ''}${T.set_rebuild}</button></div>`)
  form.append(rb)
  armed($('#set-rebuild', rb), T.set_rebuild_confirm, async () => {
    await rebuild()
  }, '')
}

/** What the background reader is doing, a Pause button, and the battery rule. */
function bgField(snap) {
  const f = h(`<div class="field" id="bg"><h3>${T.set_bg}</h3><p>${T.set_bg_p}</p>
    <div class="bgline" role="status" aria-live="polite"><span class="dot" aria-hidden="true"></span><span class="bgtxt"></span><button class="btn small" id="bg-pause" aria-label="${esc(T.bg_pause)}"></button></div>
    ${toggleRow('battery', T.set_battery, T.set_battery_p, snap.config.pause_on_battery !== false)}</div>`)
  $('#bg-pause', f).onclick = pauseWork
  $('.switch', f).onclick = async e => {
    const sw = e.currentTarget, on = !sw.classList.contains('on'); sw.classList.toggle('on', on); sw.setAttribute('aria-pressed', on)
    const cfg = await setOption(sw, on, { pauseOnBattery: on }); if (!cfg) return
    setSnapshotConfig(cfg)
  }
  setTimeout(drawBg)
  return f
}
function drawBg(view = taskView(state.tasks, state.hold, state.snapshot?.config)) {
  const f = $('#bg'); if (!f) return
  $('.bgtxt', f).textContent = view.line || (state.hold ? T.hold[state.hold] : T.bg_idle)
  $('.dot', f).className = 'dot ' + (state.hold ? 'held' : view.busy ? 'busy' : '')
  $('#bg-pause', f).textContent = state.hold === 'user' ? T.bg_resume : T.bg_pause
  $('#bg-pause', f).setAttribute('aria-label', state.hold === 'user' ? T.bg_resume : T.bg_pause)
}

/** Folder names and *.ext patterns skipped everywhere. */
function normalizeSkipRule(raw) {
  let value = String(raw ?? '').trim()
  if (!value) return null
  if (/^\.[^./\\*\s]+$/.test(value)) value = `*${value}`
  if (value.startsWith('*.')) return /^\*\.[^./\\*\s]+$/.test(value) ? value : null
  if (value === '.' || value === '..' || /[\/\\*\0]/.test(value)) return null
  return value
}
function skipField(items, changed) {
  const f = h(`<div class="field"><h3>${T.set_skip}</h3><p>${T.set_skip_p}</p><div class="tags"></div>
    <input class="tagin" spellcheck="false" placeholder="${esc(T.set_skip_ph)}" /></div>`)
  const save = async next => {
    if (f.inert) return
    f.inert = true
    try {
      setSnapshotConfig(await api.setExcludedNames(next))
      changed()
      items = next; draw(); inp.value = ''
      await syncStatus()
    } catch { toast(T.settings_error) }
    finally { f.inert = false }
  }
  const draw = () => {
    $('.tags', f).innerHTML = items.map((x, i) => `<span class="tag ${x.startsWith('*.') ? 'ext' : ''}">${esc(x)}<button data-i="${i}" aria-label="${esc(T.aria_remove + ' ' + x)}">${ICON.x}</button></span>`).join('')
    $('.tags', f).querySelectorAll('button').forEach(b => b.onclick = () => save(items.filter((_, i) => i !== Number(b.dataset.i))))
  }
  const inp = $('.tagin', f)
  f.hasDraft = () => !!inp.value
  inp.onkeydown = e => {
    if (e.key !== 'Enter') return
    const v = normalizeSkipRule(inp.value)
    if (!v) { toast(T.set_skip_invalid); inp.focus(); return }
    if (!items.includes(v)) save([...items, v])
    else inp.value = ''
  }
  draw(); return f
}

/** Save one switch; when the app refuses (launch at login can fail), the switch goes back. */
async function setOption(sw, on, opts) {
  sw.disabled = true
  try { return await api.setOptions(opts) }
  catch { sw.classList.toggle('on', !on); sw.setAttribute('aria-pressed', !on); toast(T.settings_error); return null }
  finally { sw.disabled = false }
}
function toggleRow(k, title, p, on) {
  return `<div class="toggle"><div><b>${title}</b><p>${p}</p></div><button class="switch ${on ? 'on' : ''}" data-k="${k}" aria-label="${esc(T.aria_switch(title))}" aria-pressed="${on}"><i aria-hidden="true"></i></button></div>`
}
/** Open System Settings at Full Disk Access and stay with the user until the
 *  switch is on: what to do, a way to drag Lumen in when it is not listed,
 *  and a Reopen button once access is granted. */
let fdaPoll
async function grantFda() {
  try { await api.openFdaSettings() } catch { toast(T.fda_error); return }
  $('#fda-guide')?.remove(); clearInterval(fdaPoll)
  const previous = document.activeElement
  const m = h(`<div class="modal" id="fda-guide" role="dialog" aria-modal="true" aria-labelledby="fda-guide-title" aria-label="${esc(T.aria_dialog_fda)}"><div class="modal-card"><div class="fda-icon">${ICON.shield}</div>
    <h3 id="fda-guide-title">${T.fda_g_title}</h3><ol><li>${T.fda_g_1}</li><li>${T.fda_g_2}</li><li>${T.fda_g_3}</li></ol>
    <p class="fda-state"><span class="dot"></span><span>${T.fda_g_wait}</span></p>
    <div class="modal-acts"><button class="btn small" data-a="reveal">${T.fda_g_reveal}</button><button class="btn small" data-a="again">${T.fda_g_again}</button>
    <span class="grow"></span><button class="btn small" data-a="later">${T.later}</button><button class="btn small primary" data-a="relaunch">${T.fda_g_relaunch}</button></div></div></div>`)
  document.body.append(m)
  let release = () => {}
  const close = () => { clearInterval(fdaPoll); release(); m.remove(); previous?.focus() }
  m.onclick = e => {
    const a = e.target.closest('button')?.dataset.a
    if (a === 'reveal') api.revealApp().catch(() => toast(T.fda_error))
    else if (a === 'again') api.openFdaSettings().catch(() => toast(T.fda_error))
    else if (a === 'relaunch') api.relaunch().catch(() => toast(T.fda_error))
    else if (a === 'later' || e.target === m) close()
  }
  release = trapFocus(m, close)
  fdaPoll = setInterval(async () => {
    if (!document.body.contains(m)) return clearInterval(fdaPoll)
    let granted
    try { granted = await api.fullDiskAccess() }
    catch {
      clearInterval(fdaPoll)
      $('.fda-state span:last-child', m).textContent = T.fda_error
      return
    }
    if (granted) {
      clearInterval(fdaPoll); m.classList.add('granted'); $('.fda-state span:last-child', m).textContent = T.fda_g_ok
    }
  }, 1500)
}

function fdaCard() {
  const c = h(`<div class="field fda"><div class="fda-icon">${ICON.shield}</div><div><h3>${T.fda_title}</h3><p>${T.fda_p}</p>
    <button class="btn primary">${T.fda_btn}</button></div></div>`)
  $('.btn', c).onclick = () => grantFda()
  return c
}
const KEYNAMES = { Alt: '⌥', Option: '⌥', Cmd: '⌘', Command: '⌘', CmdOrCtrl: '⌘', Super: '⌘', Ctrl: '⌃', Control: '⌃', Shift: '⇧', get Space() { return T.key_space } }
const RESERVED_HOTKEYS = new Set(['Cmd+K', 'Cmd+J', 'Cmd+C', 'Cmd+O', 'Cmd+Y', 'Ctrl+N', 'Ctrl+P', ...Array.from({ length: 9 }, (_, i) => `Cmd+${i + 1}`)])
const keycaps = acc => acc.split('+').map(k => `<kbd>${KEYNAMES[k] || k.replace(/^Key/, '')}</kbd>`).join('')
function recordHotkey(btn) {
  btn.onclick = () => {
    if (btn.classList.contains('rec')) return
    btn.classList.add('rec'); btn.innerHTML = `<span>${T.set_hotkey_rec}</span>`
    let pending = false
    const onKey = async e => {
      // Left Settings while recording: stop listening, let the key through.
      if (!btn.isConnected) return removeEventListener('keydown', onKey, true)
      e.preventDefault(); e.stopPropagation()
      if (e.key === 'Escape') return done(state.snapshot.config.hotkey)
      if (['Meta', 'Alt', 'Control', 'Shift'].includes(e.key)) return
      const mods = [e.metaKey && 'Cmd', e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean)
      if (!mods.length) return
      const code = e.code.replace(/^Key/, '').replace(/^Digit/, '')
      const acc = [...mods, code].join('+')
      if (RESERVED_HOTKEYS.has(acc)) { toast(T.set_hotkey_conflict); return }
      if (pending) return
      pending = true
      try {
        const cfg = await api.setHotkey(acc)
        setSnapshotConfig(cfg)
        toast(T.set_hotkey_ok(acc.split('+').map(k => KEYNAMES[k] || k).join(' ')))
        done(acc)
      } catch (error) {
        toast(error === 'taken' ? T.set_hotkey_taken : T.settings_error)
        btn.classList.add('shake'); setTimeout(() => btn.classList.remove('shake'), 500)
      } finally { pending = false }
    }
    const done = acc => { removeEventListener('keydown', onKey, true); btn.classList.remove('rec'); btn.innerHTML = keycaps(acc || 'Alt+Space') }
    addEventListener('keydown', onKey, true)
  }
}

// ------------------------------------------------------------ updates ----
let updListening = false
let updateState = createUpdateState()
const isUnverifiedUpdateError = error => String(error) === 'update-unverified'
function localizeUpdate(b) {
  $('.upd-txt b', b).textContent = T.upd_avail(b.dataset.version)
  const later = $('[data-a="later"]', b)
  if (later) later.textContent = T.upd_later
  $('[data-a="go"]', b).textContent = T.upd_install
  if (b.dataset.progress) $('.upd-txt span', b).textContent = T.upd_progress(b.dataset.progress)
}
function updateBanner(u) {
  if (!u) return
  updateState = finishUpdateCheck(updateState, u)
  if (updateState.phase === UPDATE_PHASE.UNSIGNED) { toast(T.upd_unverified); return }
  if (updateState.phase !== UPDATE_PHASE.AVAILABLE || $('.upd-banner')) return
  const b = h(`<div class="upd-banner"><div class="upd-icon">${ICON.spark}</div><div class="upd-txt"><b></b><span></span></div>
    <button class="btn" data-a="later"></button><button class="btn primary" data-a="go"></button></div>`)
  b.dataset.version = u.version
  localizeUpdate(b)
  $('[data-a="later"]', b).onclick = () => {
    updateState = dismissUpdate(updateState)
    b.classList.add('out'); setTimeout(() => b.remove(), 200)
  }
  $('[data-a="go"]', b).onclick = async e => {
    // Keep the banner's verified result authoritative even if a later manual
    // check reported that there is no newer release.
    updateState = beginUpdateInstall(finishUpdateCheck(updateState, u))
    if (updateState.phase !== UPDATE_PHASE.INSTALLING) return toast(T.upd_unverified)
    e.currentTarget.disabled = true; $('[data-a="later"]', b).remove()
    // One listener for the app's life: a retry used to add another each time.
    if (!updListening) {
      updListening = true
      api.on('update-progress', p => {
        const banner = $('.upd-banner')
        if (!banner) return
        banner.dataset.progress = Math.round(p * 100)
        $('.upd-txt span', banner).textContent = T.upd_progress(banner.dataset.progress)
      })
    }
    try { await api.installUpdate(); updateState = finishUpdateInstall(updateState) }
    catch (error) {
      updateState = failUpdateInstall(updateState, error)
      b.remove(); toast(isUnverifiedUpdateError(error) ? T.upd_unverified : T.upd_fail, { label: T.retry, run: () => updateBanner(u) })
    }
  }
  document.body.append(b)
}
async function checkForUpdate(manual = false) {
  updateState = beginUpdateCheck(updateState, manual)
  const button = $('#upd-check')
  if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true') }
  try {
    const update = await api.checkUpdate()
    updateState = finishUpdateCheck(updateState, update)
    if (updateState.phase === UPDATE_PHASE.AVAILABLE) updateBanner(update)
    else if (updateState.phase === UPDATE_PHASE.UNSIGNED) toast(T.upd_unverified)
    else if (manual && updateState.phase === UPDATE_PHASE.CURRENT) toast(T.upd_none)
    return updateState
  } catch (error) {
    updateState = failUpdateCheck(updateState, error)
    // Background checks are intentionally silent. A user-requested check
    // gets a short explanation, while an unverified update is always explicit.
    if (manual || isUnverifiedUpdateError(error)) toast(isUnverifiedUpdateError(error) ? T.upd_unverified : T.upd_fail)
    return updateState
  } finally {
    if (button) { button.disabled = false; button.removeAttribute('aria-busy') }
  }
}

// ------------------------------------------------------------ actions ----
function isOffline(path) {
  if (state.view === 'recent') return false // The activity row has fresher metadata than a previous search.
  // Input and focused-row commands already have the matching search hit.
  // Menus and retries can target a different path after selection changes.
  const hit = state.view === 'search' && selected()
  if (hit && hit.path === path) return hit.offline
  return state.hits.find(f => f.path === path)?.offline
}
async function act(what, path, offline = false) {
  if (what === 'relations') return showFileRelations(path, menuReturnFocus || document.activeElement, act)
  if (what === 'zip') return zipDialog(path)
  if (what === 'tags') return fileTagsDialog(path)
  if (what === 'pin' || what === 'unpin') return changeFavorite(path, what === 'pin')
  const unavailable = offline || isOffline(path)
  if (unavailable && ['open', 'reveal', 'ql'].includes(what)) { toast(what === 'ql' ? T.offline_preview : T.offline_action); return }
  try {
    if (what === 'open' || what === 'reveal') historyResults.cancel()
    if (what === 'open') {
      if (await api.open(path) === false) toast(T.recent_files_unsaved)
    } else if (what === 'reveal') await api.reveal(path)
    else if (what === 'ql') await api.quickLook(path)
    else if (what === 'copy') { await navigator.clipboard.writeText(path); toast(T.copied) }
    else if (what === 'copyname') { await navigator.clipboard.writeText(path.split('/').pop()); toast(T.name_copied) }
  } catch (e) {
    if (unavailable || String(e).includes('offline')) { toast(what === 'ql' ? T.offline_preview : T.offline_action); return }
    if (String(e).includes('moved')) { toast(T.moved); if (state.view === 'search') runSearch(true); refreshActivity?.(true) }
    else if (what === 'ql') toast(T.preview_error_sub, { label: T.preview_retry, run: () => act('ql', path) })
    else toast(T.action_error)
  }
}
function menu(x, y, path, offline = false) {
  closeMenu()
  menuReturnFocus = document.activeElement
  const m = h(`<div class="menu" id="menu" role="menu" aria-label="${esc(T.aria_menu)}">
    <button data-a="open">${T.menu_open}<kbd>↵</kbd></button><button data-a="reveal">${T.menu_reveal}<kbd>⌘↵</kbd></button>
    <button data-a="ql">${T.menu_ql}<kbd>${T.key_space}</kbd></button><button data-a="copy">${T.menu_copy}<kbd>⌘C</kbd></button>
    <button data-a="copyname">${T.menu_copy_name}</button>
    ${state.view === 'search' ? `<button data-a="relations" aria-haspopup="dialog">${esc(T.relations.title)}</button>` : ''}
    ${state.view === 'search' && fileExtension(path) === '.zip' ? `<button data-a="zip" aria-haspopup="dialog">${esc(T.zip_browser.title)}</button>` : ''}
    <button data-a="tags" aria-haspopup="dialog">${esc(T.file_tags.title)}</button>
    <button data-a="${state.favorites.has(path) ? 'unpin' : 'pin'}">${favoriteLabel(path)}</button></div>`)
  document.body.append(m)
  const r = m.getBoundingClientRect()
  m.style.left = Math.min(x, innerWidth - r.width - 8) + 'px'; m.style.top = Math.min(y, innerHeight - r.height - 8) + 'px'
  m.onclick = e => { const b = e.target.closest('button'); if (b) { act(b.dataset.a, path, offline); closeMenu() } }
  focusMenu(m)
  setTimeout(() => addEventListener('mousedown', closeMenuOutside), 0)
}
/** The filter cheat-sheet under the search bar's ? button; a row adds its example to the query. */
function syntaxMenu(btn) {
  closeMenu()
  menuReturnFocus = document.activeElement
  const m = h(`<div class="menu syntax" id="menu" role="menu" aria-label="${esc(T.aria_filter_menu)}"><div class="title">${esc(T.syntax_title)}</div>
    ${T.syntax.map(([tok, d]) => `<button data-t="${esc(tok)}"><code>${esc(tok)}</code><span>${esc(d)}</span></button>`).join('')}
    <div class="title examples-title">${esc(T.syntax_examples_title)}</div>
    <div class="syntax-examples">${T.syntax_examples.map(example => `<button class="syntax-example" data-t="${esc(example)}">${esc(example)}</button>`).join('')}</div>
    <div class="foot">${esc(T.syntax_foot)}</div></div>`)
  document.body.append(m)
  const b = btn.getBoundingClientRect(), r = m.getBoundingClientRect()
  m.style.left = Math.max(8, Math.min(b.right - r.width, innerWidth - r.width - 8)) + 'px'; m.style.top = (b.bottom + 10) + 'px'
  m.style.maxHeight = Math.max(100, innerHeight - b.bottom - 18) + 'px'
  m.onclick = e => {
    const x = e.target.closest('button'); if (!x) return
    if (x.dataset.t === '⌘J') { closeMenu(); toggleSemantic(true); return }
    const q = $('#q'); q.value = x.classList.contains('syntax-example') ? x.dataset.t : (q.value.trim() ? q.value.trim() + ' ' : '') + x.dataset.t + ' '
    closeMenu(); q.focus(); q.dispatchEvent(new Event('input'))
  }
  focusMenu(m)
  setTimeout(() => addEventListener('mousedown', closeMenuOutside), 0)
}
function closeMenuOutside(e) { if (!e.target.closest('#menu') && !e.target.closest('#syntax')) closeMenu() }
function closeMenu() {
  const m = $('#menu'); if (!m) return
  m.remove(); removeEventListener('mousedown', closeMenuOutside)
  const restore = menuReturnFocus; menuReturnFocus = null
  if (restore?.isConnected) restore.focus()
}

/** A short note in the corner; with an action ({ label, run }) it stays longer and offers a fix. */
function toast(text, action) {
  if (!text) return
  const t = h(`<div class="toast ${action ? 'act' : ''}"><i></i>${esc(text)}${action ? `<button>${esc(action.label)}</button>` : ''}</div>`); $('#toasts').append(t)
  const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 400) }
  if (action) $('button', t).onclick = async () => {
    close()
    try { await action.run() } catch { toast(T.action_error) }
  }
  setTimeout(close, action ? 8000 : 2600)
}

// ------------------------------------------------------------ keyboard ---
// The stage stays mounted across views. Its visibility changes during setup.
const stageOverlay = document.getElementById('stage')
addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing) return
  const key = e.key
  if (key === 'Escape' && $('#menu')) return closeMenu()
  if (!stageOverlay.hidden) return
  if (commandShortcut(e)) {
    if (e.target?.isContentEditable || e.target?.closest?.('input:not(#q), textarea, select')) return
    if (!e.repeat) showCommands(document.activeElement)
    if (commandPanel) e.preventDefault()
    return
  }
  const metaKey = e.metaKey
  const number = shortcutNumber(key, e)
  if (number) {
    if ($('#menu, [aria-modal="true"]') || e.target?.isContentEditable ||
        e.target?.closest?.('input:not(#q), textarea, select:not(#saved-search-order)')) return
    const preset = state.view === 'search' && savedSearchShortcuts(orderedSavedSearches(state.savedSearches))[number - 1]
    if (preset) {
      e.preventDefault()
      if (!e.repeat) runSavedSearch(preset)
      return
    }
    const view = metaKey && NAV_SHORTCUTS.get(key)
    if (view) { e.preventDefault(); go(view); return }
  }
  if (metaKey && key.toLowerCase() === 'k') { e.preventDefault(); if (state.view !== 'search') go('search'); else $('#q')?.select(); return }
  if (state.view !== 'search') return
  const q = searchSelection?.input ?? document.getElementById('q')
  if (!q) return
  const focusedResult = searchSelection?.row === e.target
  const commandKey = metaKey || e.ctrlKey
  if (focusedResult && key === ' ' && !e.shiftKey) {
    e.preventDefault()
    if (!e.repeat) selectResult(selected()?.path)
    return
  }
  if (focusedResult && commandKey && key.toLowerCase() === 'a') {
    e.preventDefault()
    selectResult(selected()?.path, { all: true })
    return
  }
  const action = focusedResult && e.ctrlKey && key.toLowerCase() === 'c'
    ? 'copy' : searchKeyAction(e, q, state.hits.length > 0, false, searchSelection, key)
  if (action === 'next' || action === 'previous' || action === 'first' || action === 'last') {
    e.preventDefault()
    const anchor = state.selectionAnchor || selected()?.path
    if (action === 'first' || action === 'last') {
      moveSel(action === 'first' ? 0 : state.hits.length - 1, true, e.isTrusted ? e.target : null)
    } else {
      const delta = action === 'next' ? 1 : -1
      moveSel(moveSelection(state.sel, state.hits.length, delta), true, e.target)
    }
    const current = selected()
    if (e.shiftKey && anchor && current) {
      state.selectionAnchor = anchor
      selectResult(current.path, { range: true })
    } else if (current) state.selectionAnchor = current.path
    // Down at the last loaded row must still request the next page.
    if (action === 'next' && canLoadMore() && state.sel > state.hits.length - 10) loadMore()
  } else if (!action) {
    // Let the field handle edits. Typing from a result returns to search.
    if (key.length === 1 && key !== ' ' && !metaKey && !e.ctrlKey && !searchHasFocus(e, q, searchSelection)) q.focus()
  } else if (action === 'open' || action === 'reveal') { e.preventDefault(); act(action, selected().path) }
  else if (action === 'preview') { e.preventDefault(); act('ql', selected().path) }
  else if (action === 'copy' && !getSelection().toString() && (focusedResult || q.selectionStart === q.selectionEnd)) {
    e.preventDefault()
    if (state.selectedPaths.size) copySelected()
    else act('copy', selected().path)
  } else if (action === 'clear-query') { e.preventDefault(); q.value = ''; q.dispatchEvent(new Event('input')) }
  else if (action === 'close' && isApp) { e.preventDefault(); window.__TAURI__.window.getCurrentWindow().hide() }
})

// ------------------------------------------------------------ live status
function setLive(snap) {
  const view = taskView(state.tasks, state.hold, snap?.config)
  const p = state.tasks?.scan.progress
  const live = $('#live')
  live.classList.toggle('scanning', view.scanning || (view.background && !state.hold))
  live.classList.toggle('held', !view.scanning && !!state.hold && view.background)
  $('#rescan').classList.toggle('spin', view.scanning)
  $('#rescan').disabled = view.scanning
  const files = Math.max(snap?.status?.files || 0, view.scanning ? p?.files_indexed || 0 : 0)
  $('#live-count').textContent = T.files(fmt(files))
  const sub = view.line || (snap?.status?.last_scan_at ? T.live_watching + ' · ' + ago(snap.status.last_scan_at) : T.live_watching)
  $('#live-sub').textContent = sub
  live.title = sub
  const bar = $('#taskbar')
  bar.hidden = !view.line
  bar.classList.toggle('issue', view.error)
  $('#task-info').textContent = view.line
  $('#task-pause').textContent = state.hold === 'user' ? T.bg_resume : T.bg_pause
  $('#task-pause').setAttribute('aria-label', state.hold === 'user' ? T.bg_resume : T.bg_pause)
  $('#task-pause').hidden = view.stopping || (!view.background && state.hold !== 'user')
  $('#task-stop').textContent = T.bg_stop
  $('#task-stop').setAttribute('aria-label', T.bg_stop)
  $('#task-stop').hidden = !view.busy || view.stopping
  state.retryJob = view.retryJob || 'scan'
  const retryLabel = state.tasks?.stopped ? T.bg_continue : state.retryJob === 'content' ? T.retry_content : state.retryJob === 'semantic' ? T.retry_semantic : T.retry
  $('#task-retry').textContent = retryLabel
  $('#task-retry').setAttribute('aria-label', retryLabel)
  $('#task-retry').hidden = !view.retry
  drawBg(view)
  if ($('#dn-status')) $('#dn-status').textContent = view.line
}

// The latest edit rejects stale replies. Only a continuous sequence proves
// that all settings are current. After a gap the server can still check the
// lists against the last complete revision.
let settingsEdits = 0, settingsView
function setSnapshotConfig({ settingsRevision, ...patch }) {
  const snap = state.snapshot
  const versioned = Number.isSafeInteger(settingsRevision)
  if (versioned && settingsRevision <= snap.settingsRevision) return
  settingsEdits++
  snap.config = { ...snap.config, ...patch }
  const known = settingsView?.since
  if (versioned && known !== undefined && settingsRevision === known + 1) {
    settingsView = { since: settingsRevision }
  } else if (!versioned && ('roots' in patch || 'excluded_paths' in patch || 'excluded_names' in patch)) {
    settingsView = undefined
  } else if (known !== undefined) {
    // A versioned list edit is covered by the server's change history, even
    // across a gap. An unversioned list edit above has no such guarantee.
    settingsView = { listsSince: known }
  }
  if (versioned) snap.settingsRevision = settingsRevision
}

// Dedicated lists arrive at startup. Even a late full snapshot must not
// add them to the preferences retained by the main window.
const dedicatedLists = ['scope_presets', 'saved_searches', 'user_collections', 'search_history', 'recent_files', 'favorites', 'favorite_groups', 'file_collections']
function detachConfigLists(snapshot) {
  const source = snapshot.config
  if (dedicatedLists.some(key => key in source)) {
    snapshot.config = { ...source }
    for (const key of dedicatedLists) delete snapshot.config[key]
  }
  return source
}

function initializeFileLists() {
  const { search_history, favorites, favorite_groups, file_collections } = detachConfigLists(state.snapshot)
  savedFiles.initialize(file_collections)
  if (!historyApplied) state.searchHistory = normalizeSearchHistory(search_history)
  if (!favoritesApplied) applyFavorites(favorites, favorite_groups)
}

let snapshotRequest = 0, snapshotApplied = 0, holdRevision = 0
async function refreshSnapshot() {
  const request = ++snapshotRequest, hold = holdRevision
  // Even a refresh that overtakes boot must carry the initial preset lists.
  const edits = settingsEdits
  const previous = state.ready ? state.snapshot : null
  const s = await api.snapshot(previous ? settingsView ?? 'settings' : undefined)
  // Only a newer successful response supersedes this one. Its task
  // revision is independent of the order in which snapshots were requested.
  if (request < snapshotApplied) {
    receiveTasks(s.tasks)
    return state.snapshot
  }
  // A request started during boot may finish after the first edit. Check
  // the snapshot we have now, even when there was none at request time.
  const current = state.snapshot
  if (current && (edits !== settingsEdits || s.config === null || s.settingsRevision < current.settingsRevision)) {
    s.config = current.config
    s.settingsRevision = current.settingsRevision
  } else {
    if (previous) {
      // An empty array clears a list. Only omitted lists survive, never
      // omitted preferences such as a cleared scope_needs_review warning.
      s.config.roots ??= previous.config.roots
      s.config.excluded_paths ??= previous.config.excluded_paths
      s.config.excluded_names ??= previous.config.excluded_names
    }
    settingsView = Number.isSafeInteger(s.settingsRevision) && s.settingsRevision >= 0 ? { since: s.settingsRevision } : undefined
  }
  snapshotApplied = request
  if (state.ready && s.config) detachConfigLists(s)
  state.snapshot = s; state.home = s.home
  if (hold === holdRevision) state.hold = s.hold || null
  receiveTasks(s.tasks)
  setLive(s)
  return s
}
async function syncStatus() {
  try { return await refreshSnapshot() }
  catch { toast(T.status_error, { label: T.retry, run: syncStatus }); return null }
}

async function pauseWork() {
  if (state.pausePending) return
  state.pausePending = true
  $('#task-pause').disabled = true
  if ($('#bg-pause')) $('#bg-pause').disabled = true
  const revision = ++holdRevision
  try {
    const hold = await api.setPaused(state.hold !== 'user')
    if (revision === holdRevision) state.hold = hold
    setLive(state.snapshot)
  } catch { toast(T.bg_pause_error) }
  finally {
    state.pausePending = false
    $('#task-pause').disabled = false
    if ($('#bg-pause')) $('#bg-pause').disabled = false
  }
}
async function stopWork(e) {
  if (state.stopPending) return
  state.stopPending = true
  const button = e.currentTarget
  button.disabled = true
  try { await api.cancelScan(); await syncStatus() }
  catch { toast(T.bg_stop_error) }
  finally {
    state.stopPending = false
    // The command acknowledges the request before the worker has stopped.
    button.disabled = button.id === 'sc-x' && state.tasks?.scan.status === 'stopping'
  }
}
async function startScan() {
  if (state.snapshot?.config.scope_needs_review) { go('settings'); toast(T.scope_warning); return }
  try { await api.startScan(); await syncStatus() }
  catch { toast(T.scan_err, { label: T.retry, run: startScan }) }
}

async function retryIndexing(stage = 'scan') {
  if (state.snapshot?.config.scope_needs_review) { go('settings'); toast(T.scope_warning); return }
  try { await api.retryIndexing(stage); await syncStatus() }
  catch { toast(T.action_error, { label: T.retry, run: () => retryIndexing(stage) }) }
}

// Coalesce watcher bursts. Do not reset an open month to the first page
// or redraw another view after navigation.
let summaryRefresh
function refreshSummary() {
  if (!['timeline', 'insights'].includes(state.view) || !$('#stage').hidden) return
  clearTimeout(summaryRefresh)
  const v = $('#view'), revision = v.dataset.r
  summaryRefresh = setTimeout(async () => {
    if (v.dataset.r !== revision || !$('#stage').hidden) return
    const top = $('.scroll', v)?.scrollTop || 0
    const loaded = render()
    const next = v.dataset.r
    await loaded
    if (v.dataset.r === next && $('.scroll', v)) $('.scroll', v).scrollTop = top
  }, 400)
}

const receiveQueue = status => healthPanel?.queue.receive(status)
let partialRefresh
function receiveTasks(tasks) {
  const before = state.tasks
  if (!newer(before, tasks)) return
  state.tasks = tasks
  const { scan, content, semantic } = tasks
  state.scanning = active(scan)
  healthPanel?.queue.watcher(tasks.watch_failed)
  healthPanel?.update(scan)
  state.learning = active(semantic) ? semantic.progress : null
  if (!state.ready) return
  setLive(state.snapshot)
  if (state.scanning) {
    if (!active(before?.scan) && $('#view .state-index-empty')) refreshSummary()
    if (!$('#stage').hidden && ($('#ob-go') || $('#sc-retry'))) scanningStage()
    paintScan(scan)
    // Refresh empty searches as commits arrive without moving the user's
    // selection in a nonempty list or issuing a search on every walk event.
    if (scan.progress?.files_indexed > (before?.scan.progress?.files_indexed || 0) && !partialRefresh) {
      partialRefresh = setTimeout(() => {
        partialRefresh = null
        if (state.scanning && $('#stage').hidden && state.view === 'search' && !state.semantic && !state.hits.length) runSearch(true)
        if (state.scanning && $('#view .state-scanning')) refreshSummary()
      }, 500)
    }
  }
  if (ended(before?.scan, scan)) finishScan(scan)
  if (state.view === 'search' && state.semantic && $('#meta') && state.learning?.total)
    $('#meta').textContent = T.sem_learning(fmt(state.learning.done), fmt(state.learning.total))
  if (ended(before?.semantic, semantic) && state.semantic && !state.query && $('#meta')) $('#meta').textContent = ''
  if (ended(before?.content, content) || ended(before?.semantic, semantic)) {
    const report = ended(before?.content, content) && content.report
    syncStatus().then(s => {
      if (s && report && !report.cancelled && !report.failed && !tasks.stopped && s.config.content_search && report.read > 20)
        toast(T.content_done(fmt(s.status.content_files ?? report.with_text)))
      if ($('#stage').hidden && state.view === 'search' && state.query) runSearch(true)
    })
  }
}

// ------------------------------------------------------------ stage ------
let radar
function showStage(el) {
  radar?.stop(); radar = null
  const st = $('#stage'); st.innerHTML = ''; st.append(el); st.hidden = false; st.scrollTop = 0; $('#app').classList.add('dimmed')
  $('#app').inert = true
}
function hideStage() {
  radar?.stop(); radar = null
  $('#stage').hidden = true; $('#app').classList.remove('dimmed'); $('#app').inert = false
  state.view = 'search'; movePill(); render()
}

function onboarding() {
  const { config, fullDiskAccess, status } = state.snapshot
  const locations = config.roots.map(path => path === state.home ? T.ob_home : shortPath(path))
  if (config.include_icloud) locations.push(T.set_icloud)
  if (config.include_cloud_storage) locations.push(T.set_cloud_storage)
  if (config.include_external) locations.push(T.set_external)
  const yes = T.ob_scope_yes.map((s, i) => `<div style="--c:${kc(['pdf', 'video', 'image'][i])};animation-delay:${200 + i * 70}ms"><b>✓</b>${s}</div>`).join('')
  const no = T.ob_scope_no.map((s, i) => `<div class="no" style="--c:var(--text-3);animation-delay:${410 + i * 70}ms"><b>×</b>${s}</div>`).join('')
  const el = h(`<div class="wrap"><div class="hero-orb"><div class="ring"></div><div class="ring"></div><div class="core"></div></div>
    <h1>${T.ob_title}</h1><p class="lede">${T.ob_lede}</p>
    <div class="scope">${yes}${no}</div>
    <p class="locations"><b>${T.set_roots}</b> · ${esc(config.scope_needs_review ? T.scope_warning : locations.join(' · '))}</p>
    ${!fullDiskAccess ? `<button class="fda-pill" id="ob-fda" title="${esc(T.fda_p)}">${ICON.shield}<span>${T.ob_fda}</span></button>` : ''}
    <div class="scan-actions"><button class="btn primary big" id="ob-go">${T.ob_start}</button>
      <button class="btn big" id="ob-choose">${T.ob_choose}</button></div>
    ${status.files ? `<button class="btn small" id="ob-partial">${T.ob_partial} · ${fmt(status.files)}</button>` : ''}
    <p class="fine">${T.ob_fine}</p></div>`)
  showStage(el)
  $('#ob-go').onclick = () => startFirstScan()
  $('#ob-go').disabled = !locations.length
  const fda = $('#ob-fda'); if (fda) fda.onclick = grantFda
  if ($('#ob-partial')) $('#ob-partial').onclick = hideStage
  $('#ob-choose').onclick = async () => {
    const buttons = el.querySelectorAll('button')
    buttons.forEach(b => { b.disabled = true })
    try {
      const path = await api.pickFolder()
      if (path) await startFirstScan(path)
    } catch { toast(T.folder_error) }
    finally {
      buttons.forEach(b => { b.disabled = false })
      if (el.isConnected) $('#ob-go').disabled = !locations.length
    }
  }
}

async function startFirstScan(path) {
  // setRoots also starts a scan. Mount before invoking either command so a
  // tiny folder can finish before the command promise settles.
  scanningStage()
  const stage = $('#sc-n')
  try {
    if (path) setSnapshotConfig(await api.setRoots([path], true))
    else await api.startScan()
  } catch {
    if ($('#sc-n') === stage) onboarding()
    toast(path ? T.settings_error : T.scan_err)
    return
  }
  const snapshot = await syncStatus()
  if (!snapshot && $('#sc-n') === stage && !state.scanning && !$('#stage').hidden)
    interruptedStage(T.status_error, state.snapshot.status.files)
}

function scanningStage() {
  const el = h(`<div class="wrap"><div class="radar"><canvas width="600" height="600"></canvas></div>
    <div class="counter" id="sc-n">0</div><div class="counter-sub" id="sc-sub">${T.scan_title}</div>
    <div class="scan-detail" id="sc-rate"></div><div class="ticker" id="sc-t"></div>
    <div class="scan-actions"><button class="btn primary" id="sc-go" hidden>${T.scan_browse}</button><button class="btn" id="sc-x" disabled>${T.scan_cancel}</button></div>
    <p class="fine" id="sc-go-p" hidden>${T.scan_browse_p}</p></div>`)
  showStage(el)
  $('#sc-x').onclick = stopWork
  $('#sc-go').onclick = () => { if (canBrowse(state.tasks?.scan)) hideStage() }
  radar = new Radar($('canvas', el))
  if (state.scanning) paintScan(state.tasks.scan)
}

function paintScan(scan) {
  if ($('#stage').hidden || !$('#sc-n')) return
  const p = scan.progress
  $('#sc-x').disabled = !!state.stopPending || scan.status === 'stopping'
  $('#sc-go').hidden = $('#sc-go-p').hidden = !canBrowse(scan)
  $('#sc-sub').textContent = scan.status === 'stopping' ? T.bg_stopping : scanLabel(p)
  $('#sc-n').textContent = fmt(p?.files_found || 0)
  const rate = p?.elapsed_ms ? Math.round(p.files_found * 1000 / p.elapsed_ms) : 0
  $('#sc-rate').textContent = p?.phase === 'walking' ? T.scan_sub(fmt(p.dirs), fmt(rate)) : ''
  $('#sc-t').innerHTML = `<span style="direction:ltr;unicode-bidi:plaintext">${esc(shortPath(p?.current || ''))}</span>`
  radar?.feed(p?.files_found || 0)
}

function interruptedStage(message, files) {
  showStage(h(`<div class="wrap"><h1>${esc(message)}</h1>
    <p class="lede">${T.files(fmt(files))}</p>
    <div class="scan-actions"><button class="btn primary" id="sc-retry">${T.retry}</button>
    <button class="btn" id="sc-back">${T.set_roots}</button>
    ${files ? `<button class="btn" id="sc-open">${T.ob_partial}</button>` : ''}</div></div>`))
  $('#sc-retry').onclick = () => startFirstScan()
  $('#sc-back').onclick = onboarding
  if ($('#sc-open')) $('#sc-open').onclick = hideStage
}

async function finishScan(scan) {
  const stage = $('#sc-n'), r = scan.report
  const fresh = await syncStatus()
  if (state.tasks.scan.id !== scan.id || state.scanning) return
  const files = fresh?.status.files ?? r?.files ?? state.snapshot.status.files
  // Stopping the next stage while its predecessor's summary loads must
  // not turn a completed scan into a cancelled scan.
  const stopped = scan.status === 'idle' || r?.cancelled
  if ($('#stage').hidden || !stage || stage !== $('#sc-n')) {
    if (r?.full && !stopped) toast(files ? T.done_toast(fmt(files)) : T.scan_empty)
    else if (r && !stopped && (r.added || r.changed || r.removed)) toast(T.toast_scan(r.added, r.changed, r.removed))
    if ($('#stage').hidden && state.view === 'search') runSearch(true)
    refreshSummary()
    return
  }
  if (!r || stopped || scan.status === 'failed') {
    interruptedStage(stopped ? T.bg_stopped : T.scan_err, files)
    return
  }
  // Make search available immediately. Neither optional summary can block it.
  const el = h(`<div class="wrap"><div class="hero-orb"><div class="ring"></div><div class="ring"></div><div class="core"></div></div>
    <h1>${T.done_title('<span id="dn">0</span>', files)}</h1><p class="lede">${files ? T.done_sub(fmt(r.dirs)) : T.scan_empty}</p>
    <div class="donecards"></div><div class="try" id="dn-try"></div>
    <button class="btn primary big" id="dn-go">${T.done_go}</button><p class="fine">${T.done_hint}</p>
    <p class="fine" id="dn-status"></p></div>`)
  showStage(el)
  $('#dn-go').onclick = hideStage
  tween($('#dn'), files, { dur: 1400 })
  setLive(state.snapshot)
  if (!files) return
  try {
    const ov = await api.overview()
    if ($('#stage').hidden || !el.isConnected) return
    $('.donecards', el).innerHTML = ov.kinds.slice(0, 5).map((k, i) =>
      `<div style="--c:${kc(k.kind)};animation-delay:${300 + i * 80}ms"><b>${fmt(k.files)}</b><span>${T.kind[k.kind]}</span></div>`).join('')
    const sug = await api.suggestions()
    if ($('#stage').hidden || !el.isConnected) return
    const tries = [...sug.slice(0, 2).map(x => [x.query, x.name]), ['kind:pdf >10mb', T.try_kind]]
    $('#dn-try').innerHTML = `<span>${T.try_title}</span>` + tries.map(([q, n], i) =>
      `<button data-q="${esc(q)}" style="animation-delay:${700 + i * 90}ms"><kbd>${esc(q)}</kbd><em>→</em>${esc(n)}</button>`).join('')
    $('#dn-try').querySelectorAll('button').forEach(b => b.onclick = () => { state.query = b.dataset.q; state.kinds.clear(); hideStage() })
  } catch { toast(T.summary_error) }
}

/** Sonar sweep; every batch of found files lights up dots in kind colours. */
class Radar {
  constructor(canvas) {
    this.c = canvas; this.x = canvas.getContext('2d'); this.dots = []; this.last = 0; this.a = 0; this.on = true
    this.colors = KINDS.map(k => getComputedStyle(document.documentElement).getPropertyValue(`--k-${k}`).trim())
    if (!reducedMotion()) requestAnimationFrame(t => this.frame(t))
  }
  feed(n) {
    const d = n - this.last; this.last = n
    const spawn = Math.min(18, Math.ceil(d / 400))
    for (let i = 0; i < spawn; i++) {
      const r = 40 + Math.random() * 240, a = this.a - Math.random() * 0.6
      this.dots.push({ x: 300 + Math.cos(a) * r, y: 300 + Math.sin(a) * r, life: 1, s: 1.5 + Math.random() * 2.5, c: this.colors[Math.floor(Math.random() * this.colors.length)] })
    }
    if (this.dots.length > 400) this.dots.splice(0, this.dots.length - 400)
  }
  stop() { this.on = false }
  frame(t) {
    if (!this.on || !this.c.isConnected) return
    const x = this.x; x.clearRect(0, 0, 600, 600)
    this.a = (t / 1000) * 1.6
    for (let i = 1; i <= 4; i++) { x.beginPath(); x.arc(300, 300, i * 70, 0, Math.PI * 2); x.strokeStyle = `rgba(255,255,255,${0.04 + i * 0.012})`; x.lineWidth = 1; x.stroke() }
    const g = x.createConicGradient(this.a - Math.PI * 0.5, 300, 300)
    g.addColorStop(0, 'rgba(139,123,255,0)'); g.addColorStop(0.1, 'rgba(139,123,255,0)'); g.addColorStop(0.245, 'rgba(192,139,255,.34)'); g.addColorStop(0.25, 'rgba(255,154,118,.9)'); g.addColorStop(0.251, 'rgba(139,123,255,0)')
    x.save(); x.rotate(0); x.beginPath(); x.arc(300, 300, 290, 0, Math.PI * 2); x.fillStyle = g; x.fill(); x.restore()
    for (const d of this.dots) {
      d.life -= 0.006
      if (d.life <= 0) continue
      x.globalAlpha = Math.max(0, d.life)
      x.shadowBlur = 12; x.shadowColor = d.c
      x.beginPath(); x.arc(d.x, d.y, d.s, 0, Math.PI * 2); x.fillStyle = d.c; x.fill()
    }
    x.globalAlpha = 1; x.shadowBlur = 0
    this.dots = this.dots.filter(d => d.life > 0)
    const core = x.createRadialGradient(300, 300, 0, 300, 300, 46)
    core.addColorStop(0, 'rgba(255,255,255,.95)'); core.addColorStop(.35, 'rgba(199,188,255,.7)'); core.addColorStop(1, 'rgba(139,123,255,0)')
    x.fillStyle = core; x.beginPath(); x.arc(300, 300, 46 + Math.sin(t / 300) * 3, 0, Math.PI * 2); x.fill()
    requestAnimationFrame(tt => this.frame(tt))
  }
}

// ------------------------------------------------------------ boot -------
function applyLanguage(snap) {
  setLanguage(snap.config.language, snap.systemLanguage)
  renderNav()
  $('#rescan').title = T.aria_rescan
  $('#rescan').setAttribute('aria-label', T.aria_rescan)
  $('.sidebar').setAttribute('aria-label', T.aria_nav)
  $('#live').setAttribute('aria-label', T.aria_status)
  $('#taskbar').setAttribute('aria-label', T.aria_status)
  $('.main').setAttribute('aria-label', 'Lumen')
  setLive(snap)
  const banner = $('.upd-banner')
  if (banner) localizeUpdate(banner)
}

// Paint a useful English first frame before the native snapshot and event
// subscriptions finish. The snapshot replaces this shell without a flash.
function startupFrame() {
  const view = $('#view')
  view.innerHTML = `<div class="startup-frame" role="status" aria-live="polite"><i aria-hidden="true"></i><span>${esc(T.boot_loading)}</span></div>`
  if (isApp) requestAnimationFrame(() => requestAnimationFrame(() => api.scheduleIntegrityRecheck().catch(() => {})))
}

async function rebuild() {
  if (state.snapshot?.config.scope_needs_review) { go('settings'); toast(T.scope_warning); return }
  try { await api.rebuildIndex(); toast(T.rebuild_started); await syncStatus() }
  catch { toast(T.action_error) }
}

async function bindFileListEvents() {
  await api.on('app://file-collections', refreshFileCollections)
  await api.on('app://recent-files', () => { fileListDialog?.recentChanged(); savedFiles.recount() })
  await api.on('app://favorites', () => refreshFavorites().catch(() => toast(T.favorites_error)))
}

async function startSearch(openLink) {
  // A link delivered while takeLink is pending already started its search.
  const seq = state.seq
  const link = await api.takeLink().catch(() => { toast(T.action_error); return null })
  if (state.seq !== seq || state.view !== 'search') return
  if (link && openLink(link)) return
  if (resumeSessions) {
    try {
      const last = sessions.last()
      if (last && restoreSession(last)) return
    } catch { toast(T.sessions.storage) }
  }
  render()
}

async function boot() {
  $('#rescan').onclick = startScan
  $('#task-pause').onclick = pauseWork
  $('#task-stop').onclick = stopWork
  $('#task-retry').onclick = () => retryIndexing(state.retryJob)
  await api.on('tasks://changed', receiveTasks)
  await api.on('index://queue', receiveQueue)
  await api.on('index://damaged', () => toast(T.index_damaged, { label: T.rebuild, run: rebuild }))
  await api.on('pace://hold', hld => { holdRevision++; state.hold = hld || null; setLive(state.snapshot) })
  await api.on('app://content-search', enabled => {
    state.seq++
    state.hits = []; state.total = 0; state.counts = {}; state.more = false
    if (state.snapshot) setSnapshotConfig({ content_search: enabled })
    if (state.view === 'search' || state.view === 'collections') render()
  })
  await api.on('app://presets', event => presets.refresh(event).catch(() => toast(T.action_error)))
  await bindFileListEvents()
  await api.on('app://search-history', event => {
    if (event?.local) return
    return applySearchHistory(() => api.searchHistory()).catch(() => toast(T.search_history_error))
  })
  await api.on('app://activity', action => {
    if (action === 'cleared') historyResults.cancel()
    refreshActivity?.()
  })
  await api.on('index://changed', async b => {
    if (b.upserted || b.removed) {
      subscriptionsChanged()
      fileListDialog?.indexChanged()
      savedFiles.indexChanged()
      healthPanel?.refresh()
      toast(T.toast_changed(b.upserted, b.removed))
    }
    await syncStatus()
    if ($('#stage').hidden && state.view === 'search') runSearch(true)
    else if ($('#stage').hidden && state.view === 'collections' && !state.collection && !state.customCollection) render()
    refreshActivity?.(true)
    if (b.upserted || b.removed) refreshSummary()
  })
  // ⌘J flips between keyword and meaning search.
  addEventListener('keydown', e => { if (e.metaKey && e.key.toLowerCase() === 'j' && state.view === 'search') { e.preventDefault(); toggleSemantic() } })
  await api.on('app://summon', () => { if (state.view !== 'search') go('search'); setTimeout(() => $('#q')?.select(), 30) })
  // Quick-panel handoff and deep links share the same fresh search state.
  const openLink = link => {
    if (!link) return
    if (link.mode === 'ask' && !semReady()) { toast(T.sem_unavailable, { label: T.state_action_settings, run: () => go('settings') }); return }
    forgetSavedSearch()
    state.group = undefined
    state.resultType = 'all'
    state.resultParent = null
    state.resultTag = ''
    state.resultTime = null
    state.matchMode = 'all'
    Object.assign(state, externalSearch(link))
    historyResults.begin()
    state.view = 'search'; movePill(); render(); setTimeout(() => $('#q')?.focus(), 30)
    return true
  }
  await api.on('app://query', query => openLink({ query }))
  await api.on('app://link', link => {
    if (!state.ready) return // takeLink still holds it until the snapshot arrives
    api.takeLink().catch(() => toast(T.action_error))
    openLink(link)
  })
  await api.on('app://theme', applyTheme)
  await api.on('update-available', updateBanner)
  if (!isApp && location.hash.includes('update')) setTimeout(() => checkForUpdate(false), 600)
  const snap = await presets.initialize(refreshSnapshot())
  initializeFileLists()
  applyLanguage(snap)
  applyTheme(!isApp && /light|dark/.test(location.hash) ? location.hash.match(/light|dark/)[0] : snap.config.theme)
  state.ready = true
  try { resumeSessions = sessions.enabled() } catch { resumeSessions = false; toast(T.sessions.storage) }
  addEventListener('pagehide', flushSession)
  addEventListener('blur', flushSession)
  // Reconcile notifications missed while the webview was suspended.
  addEventListener('focus', () => { syncStatus(); refreshActivity?.(); fileListDialog?.refresh(); refreshFileCollections() })
  if (snap.indexRebuilt) {
    render()
    toast(snap.indexRecovery?.reason === 'version-mismatch' ? T.index_rebuilt_version : T.index_rebuilt)
  }
  else if (snap.firstRun && state.scanning) scanningStage()
  else if (snap.firstRun && state.tasks?.scan.status === 'done' && !state.tasks.scan.report?.cancelled) {
    scanningStage()
    await finishScan(state.tasks.scan)
  }
  else if (snap.firstRun && (state.tasks?.stopped || state.tasks?.scan.status === 'failed'))
    interruptedStage(state.tasks.stopped ? T.bg_stopped : T.scan_err, snap.status.files)
  else if (snap.firstRun) onboarding()
  else await startSearch(openLink)
  // demo hooks for previews: #scan, #done, #insights …
  const hash = location.hash.slice(1)
  if (!isApp && hash === 'scan') startFirstScan()
  if (!isApp && VIEWS[hash]) go(hash)
  if (!isApp && hash.startsWith('q=')) { state.query = decodeURIComponent(hash.slice(2)); render() }
  if (!isApp && hash.startsWith('ask')) openLink({ mode: 'ask', query: decodeURIComponent(hash.slice(4)) })
}
startupFrame()
boot().catch(() => {
  showStage(h(`<div class="wrap"><h1>${T.status_error}</h1><button class="btn primary" id="boot-retry">${T.retry}</button></div>`))
  $('#boot-retry').onclick = () => location.reload()
})
