// One interface to the Rust side. Inside the app it calls Tauri; opened in a
// plain browser (design work, screenshots, demos) it runs on a mock index so
// every screen can be previewed without a Mac build.

import { normalizeFileCollections, sameFileCollections } from './file-collections.js'
import { sameSmartCollections, smartCollectionName } from './smart-collections.js'
import { KINDS, forgotten, previewMonth, previewOverview, previewTimeline } from './preview-stats.js'
import { SAVED_SEARCH_LIMIT, normalizeSavedSearches, orderedSavedSearches, presetInput, presetRequest, sameSavedRow, sameSearch, sameSearchRule, savedSearchCopy, savedSearchUsage } from './presets.js'
import { presetNameKey } from './preset-transfer.js'
import { appendSavedSearches } from './saved-search-transfer.js'
import { indexExcluded, previewExclusionHits, previewExclusionStore } from './index-exclusions.js'
import { scopeFilter, scopeKeys } from './scope-presets.js'
import { scopePreviewStore } from './scope-preview-store.js'
import { workspaceStore } from './workspace-store.js'
import { collectionStore, encodeCollections, observeMatches, MATCH_LIMIT, sameAction, validAction } from './collection-history.js'
import { mockRename } from './batch-rename.js'
import { mockColdArchive } from './cold-archive-preview.js'
import { mockOrganize } from './organize-preview.js'
import { mockFolderSync } from './folder-sync-preview.js'
import { mockTransfers } from './file-transfer.js'
import { previewStorage } from './storage-preview.js'
import { mockArchiveBatches } from './archive-preview.js'
import { mockZip } from './zip-preview.js'
import { mockTagRules } from './tag-rules-preview.js'
import { previewRelations } from './file-relations-preview.js'
import { previewBoard } from './metadata-board-preview.js'
import { mockFileTags, taggedPaths } from './file-tags-preview.js'
import { mockIntegrity } from './integrity-preview.js'
import { previewSubscriptions } from './subscriptions-preview.js'
import { mockDirectorySnapshots } from './directory-snapshot-preview.js'
import { previewPermissionAudit } from './permission-audit-preview.js'
import { absoluteFolders } from './saved-search-health.js'
import { inModifiedRange, summarizeDays } from './result-timeline.js'
import { summarizeFolders } from './folder-summary.js'
import { resultGroupKey } from './result-groups.js'
import { selectResultType } from './result-types.js'
import { previewSearch } from './preview-search.js'
import { previewBuiltins } from './collection-conditions.js'
import { languagePreference, T } from './i18n.js'
import { textSnippet } from './common.js'
import { mergeFavorites, normalizeFavoriteGroups, normalizeFavorites, sameFavoriteGroups, sameFavorites, setFavorite } from './favorites.js'
import { normalizeRecentFiles, recordRecentFile, removeRecentFile, sameRecentFiles } from './recent-files.js'
import { editSearchHistory, normalizeSearchHistory, rememberSearchHistory, removeSearchHistory } from './search-history.js'

const tauri = window.__TAURI__

export const isApp = !!tauri

function realBridge() {
  const { invoke } = tauri.core
  const { listen } = tauri.event
  // Listen as this window: a bare `listen` targets Any, and Tauri hands an
  // Any listener every event, `emit_to` another window's label included, so
  // the panel and the main window both ran each other's app://query.
  const label = tauri.webviewWindow?.getCurrentWebviewWindow?.()?.label
    ?? window.__TAURI_INTERNALS__?.metadata?.currentWebview?.label
  const opts = label ? { target: label } : undefined
  return {
    snapshot: (view, knownSettings) => invoke('snapshot', { view, knownSettings }),
    scheduleIntegrityRecheck: () => invoke('schedule_integrity_recheck'),
    coldArchive: request => invoke('cold_archive', { request }),
    pickColdManifest: async () => tauri.dialog.open({ directory: false, multiple: false,
      filters: [{ name: 'JSON', extensions: ['json'] }] }),
    organize: request => invoke('organize', { request }),
    folderSync: request => invoke('folder_sync', { request }),
    archiveBatch: request => invoke('archive_batch', { request }),
    browseZip: request => invoke('browse_zip', { request }),
    fileTags: request => invoke('file_tags', { request }),
    fileRelations: request => invoke('file_relations', { request }),
    metadataBoard: request => invoke('metadata_board', { request }),
    previewMetadata: edit => invoke('preview_metadata', { edit }),
    discardMetadata: ticket => invoke('discard_metadata', { ticket }),
    commitMetadata: ticket => invoke('commit_metadata', { ticket }),
    undoMetadata: revision => invoke('undo_metadata', { revision }),
    tagRules: request => invoke('tag_rules', { request }),
    search: (req, resultType, parent, tag, modified) => invoke('search', {
      req, ...(resultType && { resultType }), ...(parent != null && { parent }), ...(tag && { tag }), ...(modified && { modified }),
    }),
    searchFolders: (req, resultType = 'all', tag, modified) => invoke('search_folders', {
      req, resultType, ...(tag && { tag }), ...(modified && { modified }),
    }),
    searchTimeline: (req, resultType = 'all', parent, tag) => invoke('search_timeline', {
      req, resultType, ...(parent != null && { parent }), ...(tag && { tag }),
    }),
    semantic: (req, tag) => invoke('semantic', { req, ...(tag && { tag }) }),
    overview: () => invoke('overview'),
    recent: limit => invoke('recent', { limit }),
    largest: limit => invoke('largest', { limit }),
    storageAnalysis: (root, minimumMib) => invoke('storage_analysis', { root, minimumMib }),
    forgotten: limit => invoke('forgotten', { limit }),
    duplicates: () => invoke('duplicates'),
    renameRegex: (stems, find, replacement) => invoke('rename_regex', { stems, find, replacement }),
    previewRename: items => invoke('preview_rename', { items }),
    commitRename: (revision, undo) => invoke('commit_rename', { revision, undo }),
    previewTransfer: (items, target, operation, policy) => invoke('preview_transfer', {
      items: items.map(({ id, path }) => [id, path]), target, operation, policy,
    }),
    commitTransfer: (revision, undo) => invoke('commit_transfer', { revision, undo }),
    transferLog: () => invoke('transfer_log'),
    fileIntegrity: request => invoke('file_integrity', { request }),
    indexSubscriptions: request => invoke('index_subscriptions', { request }),
    directorySnapshot: request => invoke('directory_snapshot', { request }),
    permissionAudit: ({ root = null, items = [] }) =>
      invoke('permission_audit', { root, items: items.map(({ id, path }) => [id, path]) }),
    scanLargeFiles: minimumMib => invoke('scan_large_files', { minimumMib }),
    previewLargeCleanup: (revision, keys) => invoke('preview_large_cleanup', { revision, keys }),
    trashLargeFiles: ticket => invoke('trash_large_files', { ticket }),
    resultDuplicates: paths => invoke('result_duplicates', { paths }),
    cancelDuplicates: () => invoke('cancel_duplicates'),
    indexHealth: () => invoke('index_health'),
    scanIndexRepair: () => invoke('scan_index_repair'),
    previewIndexMaintenance: (revision, scope) => invoke('preview_index_maintenance', { revision, scope }),
    applyIndexMaintenance: ticket => invoke('apply_index_maintenance', { ticket }),
    exportIndexSummary: revision => invoke('export_index_summary', { revision }),
    cleanIndexEntries: (revision, keys) => invoke('clean_index_entries', { revision, keys }),
    indexQueue: () => invoke('index_queue'),
    setQueuePaused: paused => invoke('set_queue_paused', { paused }),
    startScan: () => invoke('start_scan'),
    retryIndexing: stage => invoke('retry_indexing', { stage }),
    cancelScan: () => invoke('cancel_scan'),
    scopePresets: () => invoke('scope_presets'),
    editScopePreset: (preset, remove) => invoke('edit_scope_preset', { preset, remove }),
    previewScopePreset: (expected, preset) => invoke('preview_scope_preset', { expected, preset }),
    applyScopePreset: ticket => invoke('apply_scope_preset', { ticket }),
    setRoots: (roots, only = false) => invoke('set_roots', { roots, only }),
    previewExclusions: (expected, rules) => invoke('preview_index_exclusions', { expected, rules }),
    applyExclusions: ticket => invoke('apply_index_exclusions', { ticket }),
    setExcluded: paths => invoke('set_excluded', { paths }),
    setExcludedNames: names => invoke('set_excluded_names', { names }),
    setPaused: on => invoke('set_paused', { on }),
    suggestions: () => invoke('suggestions'),
    recentlyOpened: limit => invoke('recently_opened', { limit }),
    fileActivity: () => invoke('file_activity'),
    recordSearchResult: path => invoke('record_search_result', { path }),
    clearFileActivity: () => invoke('clear_file_activity'),
    rebuildIndex: () => invoke('rebuild_index'),
    revealApp: () => invoke('reveal_app'),
    showLog: () => invoke('show_log'),
    exportDiagnostics: () => invoke('export_diagnostics'),
    fullDiskAccess: () => invoke('full_disk_access'),
    relaunch: () => invoke('relaunch'),
    open: path => invoke('open_path', { path }),
    reveal: path => invoke('reveal', { path }),
    quickLook: path => invoke('quick_look', { path }),
    trashDuplicates: (revision, choices) => invoke('trash_duplicates', { revision, choices }),
    setOptions: opts => invoke('set_options', opts),
    setHotkey: hotkey => invoke('set_hotkey', { hotkey }),
    openFdaSettings: () => invoke('open_fda_settings'),
    collections: () => invoke('collections'),
    collectionSummaries: requests => invoke('collection_summaries', { requests }),
    collection: (id, limit) => invoke('collection', { id, limit }),
    collectionAction: (id, expected) => invoke('collection_action', { id, expected }),
    saveCollectionAction: (id, expected, previous, next) => invoke('save_collection_action', { id, expected, previous, next }),
    previewCollectionAction: (action, expected, added = null, targetStamp = null) => invoke('preview_collection_action', {
      action, expected, added: added?.map(({ id, path }) => [id, path]) ?? null, targetStamp,
    }),
    collectionSearch: req => invoke('collection_search', { req }),
    collectionHistory: (id, expected, observation = null) => invoke('collection_history', { id, expected, observation }),
    savedSearches: () => invoke('saved_searches'),
    importSavedSearches: searches => invoke('import_saved_searches', { searches }),
    saveSavedSearch: search => invoke('save_saved_search', { search }),
    savedSearchFolders: expected => invoke('saved_search_folders', { expected }),
    repairSavedSearch: (expected, { query, kinds }) => invoke('repair_saved_search', { expected, query, kinds }),
    recordSavedSearchUse: expected => invoke('record_saved_search_use', { expected }),
    duplicateSavedSearch: expected => invoke('duplicate_saved_search', { expected, suffix: T.saved_search_copy_suffix }),
    setSavedSearchPinned: (expected, pinned) => invoke('set_saved_search_pinned', { expected, pinned }),
    setSavedSearchPins: (expected, pinned) => invoke('set_saved_search_pins', { expected, pinned }),
    moveSavedSearchPin: (expected, neighbor) => invoke('move_saved_search_pin', { expected, neighbor }),
    deleteSavedSearch: (id, expected) => invoke('delete_saved_search', { id, expected }),
    deleteSavedSearches: expected => invoke('delete_saved_searches', { expected }),
    favorites: options => options?.withGroups ? invoke('favorite_snapshot') : invoke('favorites'),
    fileCollections: () => invoke('file_collections'),
    replaceFileCollectionsIfUnchanged: (expected, next) =>
      invoke('replace_file_collections_if_unchanged', { expected, next }),
    fileListMetadata: favorites => invoke('file_list_metadata', { favorites }),
    checkFavoritePaths: paths => invoke('check_favorite_paths', { paths }),
    replaceFavoritesIfUnchanged: (expected, paths, groupEdit) =>
      invoke('replace_favorites_if_unchanged', { expected, paths, ...(groupEdit && { groupEdit }) }),
    setFavorite: (path, pinned) => invoke('set_favorite', { path, pinned }),
    importFavorites: (paths, options) => invoke('import_favorites', { ...options, paths }),
    clearFavorites: expectedGroups => expectedGroups
      ? invoke('clear_favorites', { expectedGroups }) : invoke('clear_favorites'),
    recentFiles: () => invoke('recent_files'),
    downloadRecentCsv: csv => invoke('download_recent_csv', { csv }),
    downloadRecentJson: json => invoke('download_recent_json', { json }),
    downloadRecentMarkdown: markdown => invoke('download_recent_markdown', { markdown }),
    downloadRecentText: text => invoke('download_recent_text', { text }),
    downloadTextDiff: text => invoke('download_text_diff', { text }),
    downloadRecentTsv: tsv => invoke('download_recent_tsv', { tsv }),
    setRecentFilePinned: (path, pinned) => invoke('set_recent_file_pinned', { path, pinned }),
    moveRecentFilePin: (path, neighbor, expectedOrder, expectedNeighborOrder) =>
      invoke('move_recent_file_pin', { path, neighbor, expectedOrder, expectedNeighborOrder }),
    deleteRecentFile: path => invoke('delete_recent_file', { path }),
    checkRecentPaths: expected => invoke('check_recent_paths', { expected }),
    removeMissingRecentFiles: (expected, missing) => invoke('remove_missing_recent_files', { expected, missing }),
    replaceRecentFilesIfUnchanged: (expected, next) => invoke('replace_recent_files_if_unchanged', { expected, next }),
    clearRecentFiles: expected => expected
      ? invoke('replace_recent_files_if_unchanged', { expected, next: [] }) : invoke('clear_recent_files'),
    workspaceSnapshot: () => invoke('workspace_snapshot'),
    importWorkspace: (expected, next) => invoke('import_workspace', { expected, next }),
    downloadWorkspace: json => invoke('download_workspace', { json }),
    searchHistory: () => invoke('search_history'),
    saveSearchHistory: entry => invoke('save_search_history', { entry }),
    updateSearchHistory: (entry, change) => invoke('update_search_history', { entry, ...change }),
    deleteSearchHistory: entry => invoke('delete_search_history', { entry }),
    clearSearchHistory: expected => invoke('clear_search_history', { expected }),
    userCollections: () => invoke('user_collections'),
    saveUserCollection: (collection, expected, insertAt, expectedSearches) => invoke('save_user_collection', { collection, expected, insertAt, ...(expectedSearches ? { expectedSearches } : {}) }),
    deleteUserCollection: (id, expected) => invoke('delete_user_collection', { id, expected }),
    timeline: () => invoke('timeline'),
    month: (month, kind, limit, offset = 0) => invoke('month', { month, kind: kind || null, limit, offset }),
    saveShareCard: png => invoke('save_share_card', { png: Array.from(png) }),
    checkUpdate: () => invoke('check_update'),
    installUpdate: () => invoke('install_update'),
    quickResize: height => invoke('quick_resize', { height }),
    quickActions: (action = null, expected = null) => invoke('quick_actions', { action, expected }),
    quickHide: () => invoke('quick_hide'),
    showInMain: query => invoke('show_in_main', { query }),
    takeLink: () => invoke('take_link'),
    pickFolder: async () => tauri.dialog.open({ directory: true, multiple: false }),
    on: (event, cb) => listen(event, e => {
      const payload = e.payload
      if ((event === 'app://presets' || event === 'app://search-history') && label && payload?.source === label) return cb({ ...payload, local: true })
      return cb(payload)
    }, opts),
  }
}

// ---------------------------------------------------------------- mock ----
// The preview has no filesystem notifications. Feed the same two path events
// for each successful synthetic rename and undo, including while paused.
function previewChangeQueue(emit, visible) {
  const paths = new Set()
  let revision = 0, paused = false, last = null, needsRescan = false
  const snapshot = () => ({
    revision, paused, processing: false, needs_rescan: needsRescan,
    pending: paths.size, folders: new Set(Array.from(paths, path => path.slice(0, path.lastIndexOf('/')))).size,
    last: last && { ...last },
  })
  function publish() {
    if (!paused && paths.size) {
      const upserted = visible().filter(file => paths.has(file.path)).length
      last = { at: Math.floor(Date.now() / 1000), paths: paths.size, upserted, removed: paths.size - upserted,
        outcome: needsRescan ? 'rescan' : 'applied' }
      paths.clear()
      needsRescan = false
    }
    revision++
    emit('index://queue', snapshot())
    return snapshot()
  }
  return {
    snapshot,
    setPaused(value) {
      if (value === paused) return snapshot()
      paused = value
      return publish()
    },
    record(moves) {
      for (const [from, to] of moves) {
        for (const path of [from, to]) {
          if (paths.size < 8192) paths.add(path)
          else if (!paths.has(path)) needsRescan = true
        }
      }
      publish()
    },
  }
}

function mockBridge() {
  const HOME = '/Users/lin'
  // The preview picker offers an existing folder with no indexed children.
  const pickerFolder = `${HOME}/Projects`
  const EXT = { document: ['docx', 'md', 'pages', 'txt'], spreadsheet: ['xlsx', 'numbers', 'csv'], presentation: ['key', 'pptx'],
    pdf: ['pdf'], ebook: ['epub', 'mobi'], audio: ['flac', 'mp3', 'm4a'], video: ['mp4', 'mov', 'mkv'],
    image: ['heic', 'jpg', 'png'], archive: ['zip', 'dmg', '7z'], design: ['psd', 'fig', 'sketch'] }
  const NAMES = {
    document: ['2024年终总结', '产品需求文档 v3', '读书笔记', '周报-第46周', '面试准备清单', 'Meeting notes Q3', '旅行计划-京都', '论文初稿', 'README', '租房合同扫描说明'],
    spreadsheet: ['家庭预算2025', '报价单-客户A', '销售数据汇总', 'Invoice tracker', '健身记录', '年度KPI'],
    presentation: ['融资路演', '季度复盘', 'Product launch deck', '毕业答辩', '品牌提案'],
    pdf: ['劳动合同', '个人简历-2026', 'invoice-apple-store', '服务协议-签字版', '护照扫描件', '发票-11月', 'Tax return 2024', '体检报告', '房屋租赁合同', 'Boarding pass', '保险单'],
    ebook: ['三体', '人类简史', 'Atomic Habits', '原则', '置身事内'],
    audio: ['晴天 - 周杰伦', 'Clair de Lune', '播客录音-第12期', '会议录音 1104', 'Blinding Lights', '夜曲'],
    video: ['婚礼花絮', '北海道旅行 4K', '宝宝第一次走路', 'Keynote 录屏', '毕业典礼', 'drone-shot-coast'],
    image: ['IMG_2041', '全家福', '证件照-白底', 'Screenshot 2026-10-03', '樱花', 'logo-final-final', 'Screenshot 2026-11-12', '截屏2026-09-30', '收据-咖啡'],
    archive: ['项目备份', 'photos-2019', '素材包', 'installer'],
    design: ['海报-终版', 'App UI v2', '名片设计', 'Brand kit'],
  }
  const FOLDERS = ['Documents/工作', 'Documents/个人', 'Desktop', 'Downloads', 'Documents/工作/客户A/合同', 'Movies/旅行',
    'Music/iTunes/Music', 'Pictures/导出', 'Documents/学习/研究生', 'Desktop/待整理', 'Dropbox/共享', 'Documents/财务/2024']
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const pick = a => a[Math.floor(rnd() * a.length)]
  const now = Math.floor(Date.now() / 1000)
  const SZ = { video: 9e8, audio: 9e6, image: 4e6, archive: 3e8, design: 1.2e8, presentation: 2.4e7, pdf: 3e6, ebook: 4e6, document: 2e5, spreadsheet: 4e5 }
  const files = []
  for (let i = 0; i < 2600; i++) {
    const kind = KINDS[Math.min(9, Math.floor(Math.pow(rnd(), 1.4) * 10))]
    const base = pick(NAMES[kind]) + (rnd() < .3 ? ` (${1 + Math.floor(rnd() * 4)})` : '')
    const ext = pick(EXT[kind])
    const parent = `${HOME}/${pick(FOLDERS)}`
    files.push({ id: i + 1, name: `${base}.${ext}`, parent, path: `${parent}/${base}.${ext}`, ext, kind,
      atime: i % 11 === 0 ? null : now - ((i * 7919) % 1900) * 86400,
      size: Math.floor(SZ[kind] * (0.05 + rnd() * 2)), mtime: now - Math.floor(Math.pow(rnd(), 2.2) * 6 * 365 * 86400) })
  }
  // Some documents carry text, so content search can be previewed.
  const TEXTS = [
    ['document', '租房合同扫描说明', 'md', 'Documents/个人', '房屋租赁合同，租期三年，自 2024 年 3 月 1 日起，月租金 6500 元，押一付三。'],
    ['pdf', '2023 年度审计报告', 'pdf', 'Documents/财务/2024', '本年度营业收入同比增长 42%，主要来自海外市场；合同期限内无重大违约事项。'],
    ['presentation', '季度复盘', 'pptx', 'Documents/工作', 'Q3 复盘：用户留存提升到 61%，下季度重点是会员体系和合同续签。'],
    ['document', 'Sample layout', 'html', 'Documents/Examples', 'A sample page with a sidebar and a footer.'],
    ['document', '读书笔记 - 置身事内', 'docx', 'Documents/学习/研究生', '地方政府的土地财政与招商引资，决定了过去二十年的城市化速度。'],
    ['pdf', 'Quarterly report Q3', 'pdf', 'Downloads', 'Quarterly revenue grew 42% year over year, led by subscriptions in Japan and Korea.'],
    ['spreadsheet', '家庭预算2025', 'xlsx', 'Documents/个人', '房贷 8200 · 物业 460 · 孩子兴趣班 1800 · 旅行基金 3000 · 合同保险 920'],
    // A scanned PDF: its words came from OCR, so the row says "in image".
    ['pdf', 'Scan_20250312', 'pdf', 'Documents/扫描', '房屋租赁合同 出租方 承租方 押金两个月 租期自2025年3月起', true],
  ]
  for (const [kind, base, ext, folder, text, ocr] of TEXTS) {
    const parent = `${HOME}/${folder}`
    files.push({ id: files.length + 1, name: `${base}.${ext}`, parent, path: `${parent}/${base}.${ext}`, ext, kind, size: 380000, mtime: now - 86400 * (3 + files.length % 40), text, ...(ocr ? { ocr: true } : {}) })
  }
  for (const [name, kind, ext] of [['北海道旅行 原片', 'video', 'mov'], ['相册备份 2019', 'archive', 'zip'], ['合同扫描 归档', 'pdf', 'pdf']]) {
    const parent = '/Volumes/Passport/归档'
    files.push({ id: files.length + 1, name: `${name}.${ext}`, parent, path: `${parent}/${name}.${ext}`, ext, kind, size: 2.4e9, mtime: now - 86400 * 400, offline: true })
  }
  // iCloud Drive files that are not downloaded (v0.7): kept, never read.
  for (const [name, kind, ext] of [['季度预算-终版', 'spreadsheet', 'numbers'], ['2025 家庭旅行照片', 'archive', 'zip'], ['年终总结-定稿', 'presentation', 'key']]) {
    const parent = `${HOME}/Library/Mobile Documents/com~apple~CloudDocs/工作`
    files.push({ id: files.length + 1, name: `${name}.${ext}`, parent, path: `${parent}/${name}.${ext}`, ext, kind, size: 0, mtime: now - 86400 * 21, cloud: true, provider: { id: 'icloud', name: 'iCloud' } })
  }
  // Cloud sync folders (v0.9): Dropbox, OneDrive, Google Drive, downloaded or not.
  for (const [name, kind, ext, folder, id, pname, cloud] of [
    ['Résumé 2025', 'pdf', 'pdf', 'Dropbox/求职', 'dropbox', 'Dropbox', false], ['Café menu', 'image', 'png', 'Dropbox/设计', 'dropbox', 'Dropbox', true],
    ['合同模板', 'document', 'docx', 'OneDrive-Personal/工作', 'onedrive', 'OneDrive', true], ['Team roadmap', 'presentation', 'pptx', 'GoogleDrive-lin@gmail.com/My Drive', 'gdrive', 'Google Drive', false]]) {
    const parent = `${HOME}/Library/CloudStorage/${folder}`
    files.push({ id: files.length + 1, name: `${name}.${ext}`, parent, path: `${parent}/${name}.${ext}`, ext, kind, size: cloud ? 0 : 420000, mtime: now - 86400 * 9, cloud, provider: { id, name: pname } })
  }
  // A few files that only match by meaning, for the v0.6 preview.
  for (const [name, kind, ext, folder, days] of [
    ['IMG_4471 札幌雪祭', 'image', 'heic', 'Pictures/导出', 330], ['DJI_0032', 'video', 'mp4', 'Movies/旅行/2025-01', 320],
    ['niseko-powder-day1', 'video', 'mov', 'Movies/旅行/2025-01', 322], ['小樽运河夜景', 'image', 'jpg', 'Pictures/导出', 318],
    ['冬季行程-最终版', 'document', 'pages', 'Documents/个人', 360], ['ski-rental-receipt', 'pdf', 'pdf', 'Downloads', 321]]) {
    const parent = `${HOME}/${folder}`
    files.push({ id: files.length + 1, name: `${name}.${ext}`, parent, path: `${parent}/${name}.${ext}`, ext, kind, size: kind === 'video' ? 1.8e9 : kind === 'image' ? 5.2e6 : 2.1e5, mtime: now - 86400 * days })
  }
  // Known virtual bytes for the search preview. Distinct content with
  // identical sizes must stay separate, just like native digest groups.
  const fixtureBytes = new Map()
  for (const [stem, content] of [['a', 'violet'], ['b', 'indigo'], ['c', 'violet'], ['d', 'indigo'], ['e', 'orange']]) {
    const parent = `${HOME}/Documents/Lumen`, name = `Lumen-sample-${stem}.txt`
    const path = `${parent}/${name}`
    files.push({ id: files.length + 1, name, parent, path, ext: 'txt', kind: 'document', size: content.length, mtime: now - files.length })
    fixtureBytes.set(path, content)
  }
  // Large duplicate groups live on the same virtual disk as transfers.
  // Their short synthetic content markers stand in for full-size videos.
  for (let i = 0; i < 8; i++) {
    const name = 'Demo-clip-' + (i + 1) + '.mov'
    const parents = ['Documents', 'Projects/Video', 'Downloads', 'Movies'].slice(0, 2 + i % 3)
    for (const [j, dir] of parents.entries()) {
      const parent = HOME + '/' + dir, path = parent + '/' + name
      files.push({ id: files.length + 1, name, parent, path, kind: 'video', ext: 'mov',
        size: (8 + i) * 1024 ** 2, mtime: now - (30 - j) * 86400 })
      fixtureBytes.set(path, 'clip-' + i)
    }
  }
  // A small connected set for browsing related files across folders.
  for (const [name, kind, folder] of [
    ['Orbit brief.docx', 'document', 'Documents/Orbit'],
    ['Orbit brief.pdf', 'pdf', 'Documents/Orbit'],
    ['Orbit brief-export.png', 'image', 'Pictures/Exports'],
    ['Agenda.md', 'document', 'Documents/Orbit'],
  ]) {
    const parent = HOME + '/' + folder
    files.push({ id: files.length + 1, name, parent, path: parent + '/' + name, kind,
      ext: name.split('.').pop(), size: 6400 + files.length, mtime: now - 86400 * 6 })
  }
  // The repair scenario has index-only observations with no virtual bytes.
  if (location.hash.includes('repair')) {
    for (const name of ['stale.txt', 'denied.txt']) {
      const parent = HOME + '/Documents/Lumen'
      files.push({ id: files.length + 1, name, parent, path: parent + '/' + name, ext: 'txt', kind: 'document',
        size: 4, mtime: now - 120, outdated: name === 'stale.txt', unreadable: name === 'denied.txt' })
    }
    for (const name of ['missing-a.txt', 'missing-b.txt', 'outside.txt']) {
      const parent = HOME + '/Documents'
      files.push({ id: files.length + 1, name, parent, path: parent + '/' + name, ext: 'txt', kind: 'document',
        size: 0, mtime: now - 120, missing: name.startsWith('missing'), orphan: name === 'outside.txt' })
    }
  }
  let scanned = !location.hash.includes('first') && location.hash !== '#scan', scanning = false
  let lastScanAt = scanned ? now - 1800 : null
  const scanIssues = scanned && location.hash.includes('scan-issues')
    ? [{ at: lastScanAt, kind: 'walk', count: 2 }, { at: lastScanAt, kind: 'metadata', count: 1 }] : []
  const previewPaused = location.hash.includes('paused')
  let fdaChecks = 0
  let dupStop = false
  let contentFailures = location.hash.includes('ocr-fail-once') ? 1 : 0
  let semanticFailures = location.hash.includes('semantic-fail-once') ? 1 : 0
  const listeners = {}
  const COLS = [...previewBuiltins]
  // Keep the preview preferences across reloads. The language and text
  // keys are also read by older quick-panel tabs.
  const storageKeys = { language: 'lumen.language', content_search: 'lumen.contentSearch' }
  const storageKey = key => storageKeys[key] || 'lumen.preview.' + key
  async function quickActions(action = null, expected = null) {
    const key = storageKey('quick_actions')
    const allowed = ['open', 'reveal', 'copy', 'preview', 'favorite', 'rename']
    const edit = () => {
      const raw = localStorage.getItem(key)
      let saved
      try { saved = JSON.parse(raw) } catch { saved = [] }
      const previous = [...new Set(Array.isArray(saved) ? saved.filter(id => allowed.includes(id)) : [])].slice(0, 3)
      if (action === null && (expected === null || JSON.stringify(expected) !== JSON.stringify(previous))) return previous
      if (action !== null && (expected !== null || !allowed.includes(action))) throw new Error('invalid_quick_action')
      const next = action === null ? [] : [action, ...previous.filter(id => id !== action)].slice(0, 3)
      if (JSON.stringify(next) !== JSON.stringify(previous)) localStorage.setItem(key, JSON.stringify(next))
      return next
    }
    return globalThis.navigator?.locks?.request ? navigator.locks.request(key, async () => edit()) : edit()
  }
  const opts = {
    roots: [HOME], excluded_paths: [], excluded_names: ['node_modules', '.git', 'Caches', '*.log'], scope_needs_review: false,
    pause_on_battery: true, background_paused: false, content_search: true, ocr: true, include_external: true,
    include_icloud: true, include_cloud_storage: true, hotkey: 'Alt+Space', quick_panel: true, launch_at_login: false,
    language: languagePreference(), theme: 'auto', semantic: true, auto_update: true,
  }
  const validHotkey = value => {
    const parts = String(value || '').split('+').map(v => v.trim()).filter(Boolean)
    const key = parts.pop()
    const modifiers = ['Alt', 'Option', 'Cmd', 'Command', 'CmdOrCtrl', 'Super', 'Ctrl', 'Control', 'Shift']
    return !!key && parts.length > 0 && !modifiers.includes(key) && new Set(parts).size === parts.length && parts.every(v => modifiers.includes(v))
  }
  const validScopePath = value => typeof value === 'string' && value.startsWith('/') && !value.includes('\0') && !value.split('/').includes('..')
  const normalizeScopePaths = values => {
    if (!Array.isArray(values) || !values.length || values.some(v => !validScopePath(v))) throw 'invalid_scope'
    return [...new Set(values)]
  }
  const normalizeSkipRules = values => {
    if (!Array.isArray(values)) throw 'invalid_exclusion'
    const out = []
    for (const raw of values) {
      const value = String(raw ?? '').trim()
      const valid = value.startsWith('*.')
        ? /^\*\.[^./\\*\s]+$/.test(value)
        : value && value !== '.' && value !== '..' && !/[\/\\*\0]/.test(value)
      if (!valid) throw 'invalid_exclusion'
      if (!out.includes(value)) out.push(value)
    }
    return out
  }
  const emit = (e, p) => (listeners[e] || []).forEach(cb => cb(p))
  const metadata = ({ text, ocr, snippet, atime, ...file }) => file
  function restore(key, raw) {
    if (raw == null) return
    if (key === 'language') opts[key] = languagePreference(raw)
    else if (key === 'theme') opts[key] = ['auto', 'dark', 'light'].includes(raw) ? raw : 'auto'
    else if (key === 'hotkey') opts[key] = validHotkey(raw) ? raw : 'Alt+Space'
    else if (Array.isArray(opts[key])) {
      const value = JSON.parse(raw)
      if (Array.isArray(value) && value.every(v => typeof v === 'string')) opts[key] = value
    } else opts[key] = raw === 'true'
  }
  const scopeStore = scopePreviewStore(storageKey, { ...opts }, HOME, () => visible(), () => opts, publishScope)
  for (const key of Object.keys(opts)) {
    try { restore(key, localStorage.getItem(storageKey(key))) } catch {}
  }
  try { Object.assign(opts, scopeStore.stored()) }
  catch { if (typeof localStorage !== 'undefined') opts.scope_needs_review = true }
  let settingsRevision = 0
  const scopeRevisions = { roots: 0, excluded_paths: 0, excluded_names: 0 }
  function publishScope(scope) {
    const revision = ++settingsRevision
    Object.assign(opts, structuredClone(scope))
    for (const key of Object.keys(scopeRevisions)) scopeRevisions[key] = revision
    startScan()
    return { ...structuredClone(scope), settingsRevision: revision }
  }
  function save(values) {
    settingsRevision++
    for (const [key, value] of Object.entries(values)) {
      if (typeof localStorage !== 'undefined') {
        if (scopeKeys.includes(key)) scopeStore.saveList(key, value)
        else localStorage.setItem(storageKey(key), Array.isArray(value) ? JSON.stringify(value) : String(value))
      }
      if (Array.isArray(value)) {
        const old = opts[key]
        if (value.length === old.length && value.every((v, i) => v === old[i])) continue
        scopeRevisions[key] = settingsRevision
        opts[key] = [...value]
      } else opts[key] = value
    }
    // Capture the revision before any event handler can save another edit.
    return { ...values, settingsRevision }
  }
  const presetKey = kind => storageKey(kind)
  const historyKey = presetKey('search_history')
  const fileCollectionsKey = storageKey('file_collections')
  function readFileCollections() {
    return normalizeFileCollections(JSON.parse(localStorage.getItem(fileCollectionsKey) ?? '[]'))
  }
  function bootFileCollections() {
    try {
      const rules = readFileCollections()
      return rules.length ? { file_collections: rules } : {}
    } catch { return {} }
  }
  function editFileCollections(expected, next) {
    const previous = readFileCollections()
    if (!sameFileCollections(previous, expected)) throw new Error('file_collections_changed')
    const rules = normalizeFileCollections(next)
    if (rules.length !== next.length) throw new Error('invalid_file_collection')
    if (sameFileCollections(previous, rules)) return
    localStorage.setItem(fileCollectionsKey, JSON.stringify(rules))
    emit('app://file-collections')
  }
  const favoritesKey = storageKey('favorites')
  const workspaceKey = storageKey('workspace')
  const workspace = workspaceStore(workspaceKey, [presetKey('user_collections'), presetKey('saved_searches'), historyKey, favoritesKey])
  function workspaceSnapshot() {
    // Fail on an unreadable store, even though ordinary startup can fall back
    // to an empty view. A recovery write must never discard unseen entries.
    const read = key => JSON.parse(workspace.getItem(key) ?? '[]')
    const { collections } = collectionStore(workspace.getItem(presetKey('user_collections')))
    const searches = read(presetKey('saved_searches'))
    const history = read(historyKey), saved = read(favoritesKey)
    const favorites = Array.isArray(saved) ? saved : saved?.paths, groups = saved?.groups ?? []
    if (![collections, searches, history, favorites, groups].every(Array.isArray) ||
        !collections.every(isVisiblePreset) || !searches.every(isVisiblePreset)) throw new Error('workspace_invalid')
    return { collections, searches, history, favorites, groups }
  }
  function workspaceChanged() {
    // Publication has finished. Deliver each notification independently so a
    // detached view cannot reject a successful import or starve other views.
    const notify = (event, payload) => {
      for (const listener of listeners[event] || []) {
        Promise.resolve().then(() => listener(payload)).catch(() => {})
      }
    }
    notify('app://presets', { kind: 'saved_searches' })
    notify('app://presets', { kind: 'user_collections' })
    notify('app://search-history', {})
    notify('app://favorites')
  }
  function readFavorites() {
    const raw = workspace.getItem(favoritesKey)
    const saved = raw == null ? [] : JSON.parse(raw)
    const paths = normalizeFavorites(Array.isArray(saved) ? saved : saved?.paths)
    return { paths, groups: normalizeFavoriteGroups(saved?.groups, paths) }
  }
  function bootFavorites() {
    // Unavailable preview storage must not block startup. Edits always
    // read again and fail before writing if the original is unreadable.
    try {
      const { paths, groups } = readFavorites()
      return { favorites: paths, ...(groups.length && { favorite_groups: groups }) }
    } catch { return { favorites: [] } }
  }
  function editFavorites(edit, groupEdit) {
    // Pins and memberships share one key. Every writer must read and check
    // both lists after acquiring the same cross-tab lock.
    const run = verify => {
      const { paths, groups } = readFavorites()
      if (groupEdit && !sameFavoriteGroups(groups, groupEdit.expected)) throw new Error('favorites_changed')
      const { paths: next, result } = edit(paths, groups)
      const updated = normalizeFavoriteGroups(groupEdit?.next ?? groups, next)
      if (groupEdit && !sameFavoriteGroups(updated, groupEdit.next)) throw new Error('invalid_favorite')
      if (!sameFavorites(paths, next) || !sameFavoriteGroups(groups, updated)) {
        const json = JSON.stringify(updated.length ? { paths: next, groups: updated } : next)
        workspace.setItem(favoritesKey, json)
        // Without Web Locks, detect an immediate overwrite before publishing.
        // Rolling back here would overwrite the other tab's newer favorites.
        if (verify && workspace.getItem(favoritesKey) !== json) throw new Error('favorites_changed')
        emit('app://favorites')
      }
      return result
    }
    if (globalThis.navigator?.locks?.request) {
      return workspace.edit(favoritesKey, async () => run(false))
    }
    return run(true)
  }
  const recentFilesKey = storageKey('recent_files')
  function readRecentFiles() {
    try {
      const raw = localStorage.getItem(recentFilesKey)
      return raw == null ? [] : normalizeRecentFiles(JSON.parse(raw))
    } catch (error) {
      throw new Error('recent_files_read_failed', { cause: error })
    }
  }
  function writeRecentFiles(files) {
    localStorage.setItem(recentFilesKey, JSON.stringify(files))
    emit('app://recent-files')
  }
  // Read before mutating the virtual catalog. A normal recentFiles() read
  // would already have discarded the old path's pin after a successful move.
  function renameFileLists() {
    const recent = readRecentFiles(), { paths, groups } = readFavorites()
    const tracked = [new Set(recent.map(row => row.path)), new Set(paths)]
    return {
      conflicts: (from, to) => tracked.some(set => set.has(from) && set.has(to)),
      follow(moves) {
        changeQueue.record(moves)
        const moved = path => moves.get(path) ?? path
        let failed = false
        if (recent.some(row => moves.has(row.path))) {
          try { writeRecentFiles(recent.map(row => ({ ...row, path: moved(row.path) }))) }
          catch { failed = true }
        }
        if (paths.some(path => moves.has(path))) {
          try {
            const next = { paths: paths.map(moved), groups: groups.map(g => ({ ...g, paths: g.paths.map(moved) })) }
            workspace.setItem(favoritesKey, JSON.stringify(next))
            emit('app://favorites')
          } catch { failed = true }
        }
        return failed
      },
    }
  }
  function replaceRecentFilesIfUnchanged(expected, next) {
    const raw = localStorage.getItem(recentFilesKey)
    const current = readRecentFiles()
    if (!sameRecentFiles(current, expected)) throw new Error('recent_files_changed')
    const clean = normalizeRecentFiles(next)
    if (!sameRecentFiles(clean, next)) throw new Error('invalid_recent_files')
    if (localStorage.getItem(recentFilesKey) !== raw) throw new Error('recent_files_changed')
    if (!sameRecentFiles(current, clean)) writeRecentFiles(clean)
  }
  // The preview simulates disconnected external drives. Even an unlisted
  // path on one of them might return when the drive is reconnected.
  const recentPathState = path => path.startsWith('/Volumes/') ? 'offline'
    : files.some(file => file.path === path) ? 'present' : 'missing'
  function checkRecentPaths(expected) {
    const saved = readRecentFiles()
    if (!sameRecentFiles(saved, expected)) throw new Error('recent_files_changed')
    return saved.map(file => recentPathState(file.path))
  }
  const activityKey = storageKey('activity')
  function readActivity() {
    try {
      const entries = JSON.parse(localStorage.getItem(activityKey) || '[]')
      if (Array.isArray(entries)) return entries.filter(e => Number.isSafeInteger(e?.id)
        && Number.isSafeInteger(e.at) && Number.isSafeInteger(e.count) && e.count >= 0)
    } catch {}
    return []
  }
  function writeActivity(entries) {
    localStorage.setItem(activityKey, JSON.stringify(entries))
    emit('app://activity', entries.length ? 'changed' : 'cleared')
  }
  function recordActivity(file, opened) {
    const entries = readActivity()
    const prior = entries.find(e => e.id === file.id)
    const at = Math.floor(Date.now() / 1000)
    const entry = { id: file.id, at, opened, count: (prior?.count || 0) + Number(opened),
      last: opened ? at : prior?.last }
    const next = [entry, ...entries.filter(e => e.id !== file.id)]
    writeActivity(next.filter((e, i) => i < 60 || e.count > 0))
  }
  // Undoing an earlier copy can leave holes in the virtual catalog's ids.
  function activityRows() {
    const byId = new Map(files.map(file => [file.id, file]))
    return readActivity().filter(e => byId.has(e.id)).map(e => ({ ...e, file: byId.get(e.id) }))
  }
  function fileActivity() {
    const entries = activityRows()
    const recent = entries.slice(0, 60).map(e => ({ ...metadata(e.file), at: e.at, opened: e.opened }))
    const frequent = entries.filter(e => e.count >= 2)
      .sort((a, b) => b.count - a.count || b.last - a.last)
      .slice(0, 6).map(e => ({ ...metadata(e.file), count: e.count }))
    return { recent, frequent }
  }
  const isVisiblePreset = v => v && typeof v.id === 'string' && typeof v.name === 'string'
  const visiblePresets = (kind, value) => {
    const valid = value.filter(isVisiblePreset)
    return kind === 'saved_searches' ? normalizeSavedSearches(valid) : valid
  }
  const readPresets = kind => {
    try {
      const raw = workspace.getItem(presetKey(kind))
      return visiblePresets(kind, kind === 'user_collections' ? collectionStore(raw).collections : JSON.parse(raw ?? '[]'))
    }
    catch { return [] }
  }
  function readSearchHistory() {
    try { return normalizeSearchHistory(JSON.parse(workspace.getItem(historyKey) || '[]')) }
    catch { return [] }
  }
  // Publish only after persistence succeeds, just like the native config write.
  const writePresets = (kind, values, expected) => {
    const key = presetKey(kind)
    const local = kind === 'user_collections' && collectionStore(expected)
    const json = local
      ? encodeCollections(values, local.history, local.actions) : JSON.stringify(values)
    // Without Web Locks compare the original bytes after serialization.
    // A mismatch before setItem is safe to retry. A lost write after it isn't.
    const verify = expected !== undefined
    if (verify && workspace.getItem(key) !== expected) return null
    workspace.setItem(key, json)
    if (verify && workspace.getItem(key) !== json) throw new Error('preset_write_conflict')
    emit('app://presets', { kind, local: true })
    return structuredClone(values)
  }
  function writeSearchHistory(edit) {
    const run = async () => {
      const before = workspace.getItem(historyKey)
      const rows = normalizeSearchHistory(JSON.parse(before ?? '[]'))
      const next = edit(rows)
      if (before !== workspace.getItem(historyKey)) throw new Error('search_history_changed')
      workspace.setItem(historyKey, JSON.stringify(next))
      emit('app://search-history', { local: true })
      return next
    }
    return globalThis.navigator?.locks?.request ? workspace.edit(historyKey, run) : run()
  }
  const upsertPreset = (values, next) => {
    const i = values.findIndex(item => item.id === next.id)
    return i < 0 ? [...values, next] : values.with(i, next)
  }
  // Re-read under the same lock for every edit, including undo. Storage
  // notifications may arrive after another tab has already changed the list.
  function editUserCollections(expected, edit) {
    const kind = 'user_collections', key = presetKey(kind)
    const before = structuredClone(expected)
    const run = () => {
      const raw = workspace.getItem(key)
      const stored = collectionStore(raw).collections
      const rows = visiblePresets(kind, stored)
      if (before && !sameSmartCollections(rows, before)) throw new Error('user_collections_changed')
      const next = edit(rows)
      const written = writePresets(kind, next, raw)
      if (!written) throw new Error('user_collections_changed')
      return written
    }
    // Always return a promise to the lock manager, including on storage errors.
    return globalThis.navigator?.locks?.request ? workspace.edit(key, async () => run()) : run()
  }
  function readAction(id, expected) {
    const key = presetKey('user_collections'), raw = workspace.getItem(key)
    const { collections, history, actions } = collectionStore(raw)
    const builtin = expected == null
    if (builtin ? !COLS.some(([name]) => name === id)
      : !sameSmartCollections(collections.filter(row => row?.id === id), [expected])) throw 'user_collections_changed'
    const current = actions.find(row => row.id === id && row.builtin === builtin) ?? null
    return { key, raw, collections, history, actions, current }
  }
  async function saveCollectionAction(id, expected, previous, next) {
    return workspace.edit(presetKey('user_collections'), async () => {
      const { key, raw, collections, history, actions, current } = readAction(id, expected)
      if (!sameAction(current, previous)) throw 'actionChanged'
      if (next && (!validAction(next) || next.id !== id || next.builtin !== (expected == null))) throw 'invalidTransfer'
      const rows = actions.filter(row => row !== current)
      if (next) rows.push(next)
      const value = encodeCollections(collections, history, rows)
      if (workspace.getItem(key) !== raw) throw 'actionChanged'
      workspace.setItem(key, value)
      if (workspace.getItem(key) !== value) throw 'actionChanged'
    })
  }
  async function previewCollectionAction(input, rule, added = null, targetStamp = null) {
    const action = structuredClone(input), expected = structuredClone(rule)
    const { id, target, operation, policy } = action
    const check = () => {
      if (action.builtin !== (expected == null) || !sameAction(readAction(id, expected).current, action)) throw 'actionChanged'
    }
    check()
    const result = expected
      ? await api.collectionSearch(presetRequest(presetInput(expected, 'collection'), MATCH_LIMIT))
      : { hits: await api.collection(id, MATCH_LIMIT + 1) }
    let files = result.hits
    if (files.length > MATCH_LIMIT || (expected && files.length !== result.total)) throw 'actionLimit'
    const stamp = 'virtual:' + target
    if (added) {
      const requested = new Map(added.map(f => [f.path, f.id]))
      files = files.filter(f => requested.get(f.path) === f.id)
      if (!files.length || files.length !== added.length || targetStamp !== stamp) throw 'actionChanged'
    }
    check()
    return transfers.previewTransfer(files, target, operation, policy, {
      id, name: expected?.name ?? null, policy, automatic: !!added, targetStamp: stamp,
    }, check)
  }
  async function collectionHistory(id, expected, observation = null) {
    const key = presetKey('user_collections')
    return workspace.edit(key, async () => {
      const raw = workspace.getItem(key)
      const { collections, history, actions } = collectionStore(raw)
      const builtin = expected == null
      const matches = collections.filter(c => c?.id === id)
      if (builtin ? !COLS.some(([name]) => name === id) : !sameSmartCollections(matches, [expected])) {
        throw new Error('user_collections_changed')
      }
      const result = observeMatches(history, id, builtin, observation)
      if (observation && result.revision !== observation.revision) {
        const next = encodeCollections(collections, history, actions)
        if (workspace.getItem(key) !== raw) throw new Error('collection_history_changed')
        workspace.setItem(key, next)
        if (workspace.getItem(key) !== next) throw new Error('collection_history_changed')
      }
      return result
    })
  }
  function saveUserCollection(value, expected, insertAt, expectedSearches = []) {
    const next = presetInput({ ...value, semantic: false }, 'collection')
    const sources = structuredClone(expectedSearches)
    return editUserCollections(expected, rows => {
      if (sources.length) {
        const current = readPresets('saved_searches')
        if (sources.some(source => source.semantic || !matchingSavedSearch(current, source, sameSearchRule))) {
          throw new Error('set_sources_changed')
        }
      }
      const matches = rows.filter(row => row.id === next.id).length
      if (matches > 1) throw new Error('user_collections_changed')
      next.name = smartCollectionName(rows, next.name, next.id)
      if (insertAt == null) return upsertPreset(rows, next)
      if (!expected || matches || !Number.isInteger(insertAt) || insertAt < 0 || insertAt > rows.length) {
        throw new Error('user_collections_changed')
      }
      return rows.toSpliced(insertAt, 0, next)
    })
  }
  function matchingSavedSearch(current, expected, same = sameSearch) {
    if (typeof expected?.id !== 'string' || !expected.id.trim()) return null
    const matches = current.filter(item => item.id === expected.id)
    if (matches.length !== 1 || !same(matches[0], expected)) return null
    return matches[0]
  }
  // All saved-search edits must read inside the same cross-tab lock. A
  // delayed storage event must never make an edit replace a newer list.
  const editSavedSearches = edit => {
    const kind = 'saved_searches'
    const key = presetKey(kind)
    const run = verify => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const before = workspace.getItem(key)
        const stored = JSON.parse(before ?? '[]')
        const current = visiblePresets(kind, stored)
        const next = edit(current, stored)
        if (!next) return { status: 'duplicate', searches: current }
        if (next === current) return { status: 'stale', searches: current }
        const written = writePresets(kind, next, verify ? before : undefined)
        if (written) return { status: 'saved', searches: visiblePresets(kind, written) }
      }
      throw new Error('preset_write_conflict')
    }
    if (globalThis.navigator?.locks?.request) {
      return workspace.edit(key, async () => run(false))
    }
    return run(true)
  }
  // Preserve unrecognized legacy entries when rewriting visible pin ranks.
  function withSavedSearchRanks(stored, rows) {
    const next = normalizeSavedSearches(rows)
    let index = 0
    return stored.map(row => isVisiblePreset(row) ? next[index++] : row)
  }
  async function setSavedSearchPins(expected, pinned) {
    const targets = structuredClone(expected)
    return editSavedSearches((current, stored) => {
      if (!targets.length || targets.length > current.length) return current
      // Check every target against the same pin ranks, even when unpinning.
      // Preserve usage changes made by another window while waiting for the lock.
      const changes = new Map()
      let rank = current.filter(row => row.pinned === true).length
      for (const target of targets) {
        const row = matchingSavedSearch(current, target)
        if (!row || changes.has(row) || (row.pinned === true) === pinned) return current
        changes.set(row, { ...row, pinned, pinOrder: pinned ? rank++ : undefined })
      }
      return withSavedSearchRanks(stored, current.map(row => changes.get(row) ?? row))
    })
  }
  addEventListener('storage', e => {
    for (const [key, event] of [['language', 'language'], ['content_search', 'content-search'], ['theme', 'theme'], ['semantic', 'semantic']]) {
      if (e.key === storageKey(key)) {
        restore(key, e.newValue)
        settingsRevision++
        emit('app://' + event, opts[key])
      }
    }
    if (e.key === scopeStore.key) {
      try {
        const scope = scopeStore.stored()
        if (scope) publishScope(scope)
      } catch { /* Keep the last usable scope until the stored copy is repaired. */ }
    }
    if (e.key === exclusionKey) {
      try {
        opts.index_exclusions = exclusions.read()
        settingsRevision++
        startScan()
      } catch { /* Do not replace good rules with a damaged value. */ }
    }
    if (e.key === workspaceKey) workspaceChanged()
    if (e.key === fileCollectionsKey) emit('app://file-collections')
    if (e.key === favoritesKey) emit('app://favorites')
    if (e.key === recentFilesKey) emit('app://recent-files')
    if (e.key === activityKey) emit('app://activity', readActivity().length ? 'changed' : 'cleared')
    if (e.key === presetKey('saved_searches')) emit('app://presets', { kind: 'saved_searches' })
    if (e.key === presetKey('user_collections')) emit('app://presets', { kind: 'user_collections' })
    if (e.key === historyKey) emit('app://search-history', {})
  })
  let paused = previewPaused || opts.background_paused

  const idle = () => ({ id: 0, status: 'idle', progress: null, report: null })
  const tasks = { revision: 0, stopped: false, scan: idle(), content: idle(), semantic: idle() }
  const snapshotTasks = () => structuredClone(tasks)
  const publish = () => { tasks.revision++; emit('tasks://changed', snapshotTasks()) }
  const hold = () => paused ? 'user' : location.hash.includes('battery') && opts.pause_on_battery ? 'battery' : null
  const begin = (key, progress) => {
    tasks[key] = { id: tasks[key].id + 1, status: 'running', progress, report: null }
    publish()
  }
  const finish = (key, report) => {
    tasks[key] = { ...tasks[key], status: report.cancelled ? 'idle' : 'done', progress: null, report }
    publish()
  }
  let timer, indexed = scanned ? files.length : 0
  const exclusionKey = storageKey('index_exclusions')
  let scannedRules = [], scannedFilter
  function scanFilter() {
    // Preserve the fixture's default index until an explicit scope is set.
    if (opts.roots.length === 1 && opts.roots[0] === HOME && !opts.excluded_paths.length &&
        opts.include_external && opts.include_icloud && opts.include_cloud_storage &&
        opts.excluded_names.join('|') === 'node_modules|.git|Caches|*.log') return null
    return scopeFilter({ ...opts, index_exclusions: scannedRules }, opts, HOME)
  }
  const visible = () => {
    const rows = files.slice(0, indexed)
    if (scannedFilter) return rows.filter(scannedFilter)
    return scannedRules.length ? rows.filter(f => !indexExcluded(scannedRules, f.path)) : rows
  }
  const changeQueue = previewChangeQueue(emit, visible)
  const transfers = mockTransfers(files, fixtureBytes, renameFileLists, () => {
    if (scanned) indexed = files.length
  }, visible, storageKey('operation_log'))
  const rename = mockRename(files, fixtureBytes, renameFileLists, transfers.recordRename)
  const exclusions = previewExclusionStore(exclusionKey, visible, rules => {
    opts.index_exclusions = rules
    const patch = { index_exclusions: structuredClone(rules), settingsRevision: ++settingsRevision }
    startScan()
    return patch
  }, scopeStore.exclusionStorage)
  try { scannedRules = exclusions.read() } catch { /* Keep the synthetic preview usable. */ }
  opts.index_exclusions = scannedRules
  scannedFilter = scanFilter()
  let exclusionHits = scanned ? previewExclusionHits(scannedRules, files) : null
  function snapshotConfig(view, knownSettings) {
    if (view === 'quick') {
      const { language, theme, scope_needs_review, content_search, semantic } = opts
      return { language, theme, scope_needs_review, content_search, semantic }
    }
    const revision = view === 'settings' ? knownSettings : view?.since ?? view?.knownSettings
    if (revision === settingsRevision) return null
    const since = view?.listsSince ?? view?.since
    const knownScope = since ?? view?.knownScope ?? view?.knownSettings
    const config = { min_size: 1, include_hidden: false, ...opts, index_exclusions: structuredClone(opts.index_exclusions), background_paused: paused }
    if (Number.isSafeInteger(knownScope) && knownScope >= 0 && knownScope <= settingsRevision) {
      const r = scopeRevisions
      if (since !== undefined || knownScope >= Math.max(r.roots, r.excluded_paths, r.excluded_names)) {
        const { roots, excluded_paths, excluded_names, ...preferences } = config
        if (knownScope < r.roots) preferences.roots = [...roots]
        if (knownScope < r.excluded_paths) preferences.excluded_paths = [...excluded_paths]
        if (knownScope < r.excluded_names) preferences.excluded_names = [...excluded_names]
        return preferences
      }
    }
    // Only the three lists of strings need independent copies in a settings reply.
    config.roots = [...opts.roots]
    config.excluded_paths = [...opts.excluded_paths]
    config.excluded_names = [...opts.excluded_names]
    if (view === 'settings' || knownScope !== undefined) return config
    return {
      ...config, saved_searches: readPresets('saved_searches'), user_collections: readPresets('user_collections'),
      search_history: readSearchHistory(), recent_files: readRecentFiles(), ...bootFavorites(), ...bootFileCollections(),
    }
  }

  function background(key) {
    if (tasks.stopped) return
    const content = key === 'content'
    if (content && !opts.content_search) return background('semantic')
    if (!content && !opts.semantic) return
    const total = content ? 1200 : indexed, images = content && opts.ocr ? 320 : 0
    const fail = content ? contentFailures-- > 0 : semanticFailures-- > 0
    const p = { done: 0, total, images_total: images, images_done: 0, finished: false }
    begin(key, p)
    timer = setInterval(() => {
      if (hold()) return
      p.done = Math.min(total, p.done + (content ? 80 : 128))
      p.images_done = images ? Math.min(images, Math.floor(p.done * images / total)) : 0
      if (p.done < total) { publish(); return }
      clearInterval(timer)
      const failed = fail ? content ? 2 : 3 : 0
      finish(key, {
        cancelled: false,
        failed,
        ...(content ? { read: total, with_text: total - failed, ocr_failed: fail && opts.ocr ? 2 : 0 } : { embedded: total - failed }),
      })
      if (content) background('semantic')
    }, 120)
  }

  function startScan() {
    if (scanning) return
    clearInterval(timer)
    for (const key of ['content', 'semantic']) {
      if (tasks[key].status === 'running') finish(key, { cancelled: true })
    }
    scanning = true; tasks.stopped = false
    const t0 = Date.now(), full = !scanned
    const p = { phase: 'walking', files_found: 0, files_indexed: 0, dirs: 0, elapsed_ms: 0, current: '' }
    begin('scan', p)
    timer = setInterval(() => {
      p.elapsed_ms = Date.now() - t0
      const fraction = Math.min(1, p.elapsed_ms / 6500)
      p.files_found = Math.floor(files.length * (1 - (1 - fraction) ** 2.2))
      p.files_indexed = fraction === 1 ? files.length : Math.floor(p.files_found / 256) * 256
      indexed = Math.max(indexed, p.files_indexed)
      p.dirs = Math.floor(FOLDERS.length * fraction)
      p.current = opts.roots?.[0] || HOME + '/' + pick(FOLDERS)
      if (fraction < 1) { publish(); return }
      clearInterval(timer)
      p.phase = 'finishing'; publish()
      const previous = visible().length
      scannedRules = opts.index_exclusions
      scannedFilter = scanFilter()
      const count = visible().length
      scanned = true; scanning = false
      lastScanAt = Math.floor(Date.now() / 1000)
      exclusionHits = previewExclusionHits(scannedRules, files)
      finish('scan', { generation: 1, full, cancelled: false, files: count, added: full ? count : Math.max(0, count - previous), changed: 0, removed: Math.max(0, previous - count), dirs: p.dirs })
      emit('index://changed', { upserted: count, removed: Math.max(0, previous - count) })
      background('content')
    }, 90)
  }
  function cancelScan() {
    clearInterval(timer)
    tasks.stopped = true; scanning = false
    for (const key of ['scan', 'content', 'semantic']) {
      if (tasks[key].status === 'running') finish(key, { cancelled: true, files: indexed })
    }
    publish()
  }

  function retryIndexing(stage = 'scan') {
    clearInterval(timer)
    tasks.stopped = false
    if (stage === 'scan') return startScan()
    for (const key of ['content', 'semantic']) {
      if (tasks[key].status === 'running') finish(key, { cancelled: true })
    }
    if (stage === 'content' && opts.content_search) return background('content')
    if (stage === 'semantic' && opts.semantic) return background('semantic')
    throw 'unavailable'
  }

  function collectionSummaries(requests) {
    const rows = visible().map(f => !opts.ocr && f.ocr ? { ...f, text: undefined } : f)
    return requests.map(req => {
      const { matchKind, matchFilters, matchText } = previewSearch(req)
      const content = opts.content_search && !req.names_only
      let total = 0, latest = 0
      for (const file of rows) {
        if (!matchKind(file) || !matchFilters(file) || !matchText(file, content)) continue
        if (!total || file.mtime > latest) latest = file.mtime
        total++
      }
      return { total, latest }
    })
  }

  function query(req, resultType, parent, summarize, tag, modified) {
    const paths = taggedPaths(tag)
    const t0 = performance.now()
    const { terms, excerpt, matchKind, matchFilters, matchText, compare } = previewSearch(req)
    const content = opts.content_search && !req.names_only
    const base = visible()
      .map(f => !opts.ocr && f.ocr ? { ...f, text: undefined } : f)
      .filter(f => inModifiedRange(f.mtime, modified) && (!paths || paths.has(f.path)) && (parent == null || resultGroupKey(f) === parent) && matchFilters(f) && matchText(f, content))
    const kind_counts = {}
    base.forEach(f => kind_counts[f.kind] = (kind_counts[f.kind] || 0) + 1)
    const order = {
      largest: (a, b) => b.size - a.size,
      name: (a, b) => {
        const x = a.name.toLowerCase(), y = b.name.toLowerCase()
        return x === y ? 0 : x < y ? -1 : 1
      },
      recent: (a, b) => b.mtime - a.mtime,
      oldest: (a, b) => a.mtime - b.mtime,
    }[req.sort] || compare
    const matches = base.filter(matchKind)
    const { hits, counts } = resultType ? selectResultType(matches, resultType) : { hits: matches }
    if (summarize) return summarize(hits)
    hits.sort((a, b) => order(a, b) || a.id - b.id)
    const off = req.offset || 0
    const snip = f => {
      if (!content || !f.text || !terms.length || terms.every(t => textSnippet(f.name, [t]))) return undefined
      return textSnippet(f.text, terms)
    }
    // Like the core: `ocr` only rides along with a snippet it describes.
    const page = hits.slice(off, off + (req.limit || 60)).map(f => {
      const detail = excerpt && content ? excerpt(f) : { snippet: snip(f) }
      return { ...f, offline: !!f.offline, cloud: !!f.cloud, ...detail,
        ocr: !!(detail?.snippet && f.ocr) || undefined, text: undefined }
    })
    return { hits: page, total: hits.length, kind_counts, ...(counts && { result_counts: counts }), took_us: Math.round((performance.now() - t0) * 1000) + 300 }
  }

  // Finder actions share the native shell's two failure classes. A path that
  // disappeared is "moved", while an indexed external-volume row is kept and
  // reports "offline" so the UI can show the right recovery copy.
  const actionFile = path => {
    const file = files.find(f => f.path === path)
    if (!file) throw 'moved'
    return file
  }
  const availableFile = path => {
    const file = actionFile(path)
    if (file.offline) throw 'offline'
    return file
  }

  // Stand-in for Apple's sentence model: concepts several words point to.
  const CONCEPTS = [
    [/雪|snow|ski|powder|niseko|滑雪|冬/i, 1], [/北海道|札幌|小樽|hokkaido|niseko|日本|japan/i, 1], [/视频|影片|video|录屏|mov|mp4|dji/i, .6],
    [/旅行|行程|trip|travel/i, .5], [/合同|协议|contract|lease|租/i, 1], [/报价|quote|发票|invoice|收据|receipt/i, .9],
    [/照片|photo|全家福|img|pictures/i, .6], [/毕业|graduation|答辩/i, 1], [/预算|budget|开销|money/i, 1], [/路演|融资|pitch|deck/i, 1],
  ]
  const DATES = { 2025: /DJI_0032|niseko|小樽|札幌|ski-rental/, 去年: /DJI_0032|niseko|小樽|札幌|ski-rental|冬季/ }
  const vec = t => CONCEPTS.map(([re, w]) => re.test(t) ? w : 0)
  const keywordEvidence = (terms, file) => {
    if (!terms.length) return 0
    const name = file.name.toLowerCase(), parent = file.parent.toLowerCase()
    const values = terms.map(term => name.includes(term) ? .82 : parent.includes(term) ? .30 : 0)
    const best = Math.max(...values), average = values.reduce((a, n) => a + n, 0) / values.length
    return Math.min(1, best * .65 + average * .35)
  }
  function semantic(req, tag) {
    const paths = taggedPaths(tag)
    if (!opts.semantic) return { hits: [], indexed: 0, took_us: 0 }
    const { terms, matchKind, matchFilters, compare } = previewSearch(req)
    const query = terms.join(' ')
    const t0 = performance.now(), qv = vec(query)
    const qn = Math.hypot(...qv) || 1
    const hits = []
    for (const f of visible()) {
      if (!query || (paths && !paths.has(f.path)) || !matchKind(f) || !matchFilters(f)) continue
      const body = opts.content_search && (opts.ocr || !f.ocr) ? f.text || '' : ''
      const text = `${f.name} ${f.parent.split('/').slice(-2).join(' ')} ${f.ext} ${body}`
      const v = vec(text), n = Math.hypot(...v)
      if (!n) continue
      let meaning = v.reduce((a, x, i) => a + x * qv[i], 0) / (n * qn)
      for (const [w, re] of Object.entries(DATES)) if (query.includes(w) && re.test(f.name)) meaning += .08
      meaning = Math.min(1, meaning)
      const keyword = keywordEvidence(terms, f)
      const score = Math.min(.97, meaning * .75 + keyword * .25)
      if (score >= .30) hits.push({ ...f, text: undefined, ocr: undefined, score, evidence: { semantic: meaning, keyword } })
    }
    hits.sort((a, b) => b.score - a.score || compare(a, b))
    return { hits: hits.slice(0, req.limit || 40), indexed: visible().length, took_us: Math.round((performance.now() - t0) * 1000) + 9000 }
  }

  return {
    ...mockColdArchive(files, fixtureBytes, visible, renameFileLists, transfers.recordArchive, () => { if (scanned) indexed = files.length }),
    organize: mockOrganize(files, fixtureBytes, renameFileLists, transfers.recordArchive),
    folderSync: mockFolderSync(files, fixtureBytes, transfers.recordArchive, () => { if (scanned) indexed = files.length }),
    archiveBatch: mockArchiveBatches(files, fixtureBytes, visible, () => { if (scanned) indexed = files.length }, transfers.recordArchive),
    browseZip: mockZip(files, fixtureBytes, pickerFolder, () => { if (scanned) indexed = files.length }),
    fileTags: mockFileTags,
    fileRelations: async request => previewRelations(visible(), request),
    metadataBoard: async request => previewBoard(visible(), request),
    previewMetadata: transfers.previewMetadata,
    discardMetadata: transfers.discardMetadata,
    commitMetadata: transfers.commitMetadata,
    undoMetadata: transfers.undoMetadata,
    tagRules: request => mockTagRules(request, visible),
    semantic: async (req, tag) => semantic(req, tag),
    snapshot: async (view, knownSettings) => ({
      status: {
        files: visible().length, bytes: visible().reduce((a, f) => a + f.size, 0),
        content_files: opts.content_search ? tasks.content.status === 'done' ? indexed : tasks.content.progress?.done || 0 : 0,
        last_scan_at: lastScanAt, last_scan_ms: 41200, generation: scanned ? 3 : 0,
      },
      ...(view === 'quick' ? {} : { settingsRevision }),
      config: snapshotConfig(view, knownSettings),
      tasks: snapshotTasks(),
      scanning, firstRun: !scanned, home: HOME, reading: tasks.content.status === 'running', fullDiskAccess: !location.hash.includes('nofda'), version: location.hash.includes('update') ? '0.9.1' : '0.9.2',
      semanticReady: opts.semantic, semanticFiles: opts.semantic ? tasks.semantic.status === 'done' ? indexed : tasks.semantic.progress?.done || 0 : 0,
      // #battery / #paused preview the background-work states (v0.8).
      hold: hold(),
      indexRebuilt: location.hash.includes('rebuilt'),
      indexRecovery: location.hash.includes('rebuilt') ? { reason: 'corrupt', backupCreated: true } : null,
    }),
    renameRegex: rename.renameRegex,
    previewRename: rename.previewRename,
    commitRename: (revision, undo) => workspace.edit(favoritesKey, () => rename.commitRename(revision, undo)),
    previewTransfer: transfers.previewTransfer,
    commitTransfer: (revision, undo) => workspace.edit(favoritesKey, () => transfers.commitTransfer(revision, undo)),
    transferLog: transfers.transferLog,
    fileIntegrity: mockIntegrity(files, fixtureBytes, transfers.recordIntegrity, pickerFolder),
    indexSubscriptions: previewSubscriptions(storageKey('subscriptions'), visible, root =>
      opts.roots.some(dir => root === dir || root.startsWith(dir === '/' ? dir : dir + '/')) &&
      !opts.excluded_paths.some(dir => root === dir || root.startsWith(dir + '/')) &&
      !root.split('/').some(part => opts.excluded_names.includes(part))),
    directorySnapshot: mockDirectorySnapshots(files, pickerFolder),
    permissionAudit: async request => previewPermissionAudit(visible(), request),
    scanIndexRepair: transfers.scanIndexRepair,
    previewIndexMaintenance: transfers.previewIndexMaintenance,
    applyIndexMaintenance: transfers.applyIndexMaintenance,
    exportIndexSummary: transfers.exportIndexSummary,
    cleanIndexEntries: transfers.cleanIndexEntries,
    scanLargeFiles: transfers.scanLargeFiles,
    previewLargeCleanup: transfers.previewLargeCleanup,
    trashLargeFiles: transfers.trashLargeFiles,
    search: async (req, resultType, parent, tag, modified) => query(req, resultType, parent, null, tag, modified),
    searchFolders: async (req, resultType = 'all', tag, modified) => query(req, resultType, null, summarizeFolders, tag, modified),
    searchTimeline: async (req, resultType = 'all', parent, tag) => query(req, resultType, parent, summarizeDays, tag),
    collectionAction: async (id, expected) => readAction(id, expected).current,
    saveCollectionAction, previewCollectionAction,
    collectionSearch: req => api.search(req),
    collectionHistory,
    collectionSummaries: async requests => collectionSummaries(requests),
    overview: async () => previewOverview(visible()),
    storageAnalysis: async (root, minimumMib) => {
      if (opts.scope_needs_review) throw 'scope'
      const revision = settingsRevision
      const report = await previewStorage(visible(), [...opts.roots], root, minimumMib, readActivity())
      if (revision !== settingsRevision || opts.scope_needs_review) throw 'scope'
      return report
    },
    recent: async n => visible().sort((a, b) => b.mtime - a.mtime).slice(0, n || 40).map(metadata),
    largest: async n => visible().filter(f => !f.cloud).sort((a, b) => b.size - a.size).slice(0, n || 40).map(metadata),
    forgotten: async n => {
      const at = Math.floor(Date.now() / 1000)
      return visible().filter(f => forgotten(f, at)).sort((a, b) => b.size - a.size).slice(0, n ?? 40).map(metadata)
    },
    resultDuplicates: async paths => {
      const requested = new Set(paths), matches = new Map()
      for (const file of visible()) {
        const content = fixtureBytes.get(file.path)
        if (!content || !requested.has(file.path)) continue
        if (!matches.has(content)) matches.set(content, [])
        matches.get(content).push(metadata(file))
      }
      return [...matches.values()].filter(files => files.length > 1).map(files => ({ size: files[0].size, files }))
    },
    cancelDuplicates: async () => { dupStop = true },
    duplicates: async () => {
      dupStop = false
      await new Promise(r => setTimeout(r, location.hash.includes('dupes-slow') ? 8000 : 900))
      if (dupStop) throw 'cancelled'
      return transfers.scanDuplicates()
    },
    indexHealth: async () => ({
      files: visible().length, last_scan_at: lastScanAt, exclusion_hits: exclusionHits,
      errors: structuredClone(scanIssues),
    }),
    indexQueue: async () => changeQueue.snapshot(),
    setQueuePaused: async paused => changeQueue.setPaused(paused),
    startScan: async () => startScan(),
    retryIndexing: async stage => retryIndexing(stage),
    cancelScan: async () => cancelScan(),
    trashDuplicates: async (revision, choices) => {
      await new Promise(r => setTimeout(r, 350))
      return transfers.trashDuplicates(revision, choices, location.hash.includes('dupes-offline'))
    },
    setOptions: async o => {
      const map = { ocr: 'ocr', contentSearch: 'content_search', includeExternal: 'include_external', quickPanel: 'quick_panel', launchAtLogin: 'launch_at_login', theme: 'theme', autoUpdate: 'auto_update', semantic: 'semantic', includeIcloud: 'include_icloud', includeCloudStorage: 'include_cloud_storage', pauseOnBattery: 'pause_on_battery' }
      const values = {}
      if (o.language !== undefined) values.language = languagePreference(o.language)
      if (o.language !== undefined && !['auto', 'zh', 'en', 'zh-TW'].includes(o.language)) throw 'invalid_language'
      if (o.theme !== undefined && !['auto', 'light', 'dark'].includes(o.theme)) throw 'invalid_theme'
      for (const [k, v] of Object.entries(o)) {
        if (!map[k]) continue
        if (typeof v !== 'boolean' && k !== 'theme') throw 'invalid_option'
        values[map[k]] = v
      }
      if (opts.scope_needs_review && ['contentSearch', 'ocr', 'semantic', 'includeExternal', 'includeIcloud', 'includeCloudStorage'].some(k => o[k] === true)) throw 'scope_needs_review'
      const patch = save(values)
      if (o.theme !== undefined) emit('app://theme', opts.theme)
      if (o.language !== undefined) emit('app://language', opts.language)
      if (o.contentSearch !== undefined) emit('app://content-search', opts.content_search)
      if (o.pauseOnBattery !== undefined) emit('pace://hold', hold())
      if (o.contentSearch === false && tasks.content.status === 'running') {
        clearInterval(timer); finish('content', { cancelled: true }); background('semantic')
      }
      if (o.ocr === false && tasks.content.status === 'running') {
        clearInterval(timer); finish('content', { cancelled: true }); background('semantic')
      }
      if (o.semantic === false && tasks.semantic.status === 'running') {
        clearInterval(timer); finish('semantic', { cancelled: true })
      }
      if (['contentSearch', 'ocr', 'includeExternal', 'includeIcloud', 'includeCloudStorage'].some(k => o[k] !== undefined) || o.semantic === true) startScan()
      return patch
    },
    collections: async () => COLS.map(([id, re]) => { const m = visible().filter(f => re.test(f.name)); return { id, files: m.length, bytes: m.reduce((a, f) => a + f.size, 0), latest: Math.max(0, ...m.map(f => f.mtime)) } }),
    collection: async (id, limit) => { const re = Object.fromEntries(COLS)[id]; return visible().filter(f => re.test(f.name)).sort((a, b) => b.mtime - a.mtime).slice(0, limit || 200).map(metadata) },
    savedSearches: async () => readPresets('saved_searches'),
    importSavedSearches: async searches => {
      const batch = structuredClone(searches)
      let counts
      const result = await editSavedSearches((current, stored) => {
        const { next, ...summary } = appendSavedSearches(stored, batch)
        counts = summary
        return summary.added ? next : current
      })
      return { searches: result.searches, ...counts }
    },
    saveSavedSearch: async value => {
      const input = presetInput(value, 'search')
      const name = presetNameKey(input.name)
      return editSavedSearches((current, stored) => {
        if (current.some(item => item.id !== input.id && presetNameKey(item.name) === name)) return null
        // The edit form owns only the rule. Keep the latest pins and usage.
        const old = current.find(item => item.id === input.id)
        if (!old && stored.length >= SAVED_SEARCH_LIMIT) throw new Error('saved_search_limit')
        const next = { ...old, ...input }
        if (next.pinned !== true) delete next.pinned
        return normalizeSavedSearches(upsertPreset(current, next))
      })
    },
    savedSearchFolders: async expected => {
      if (!matchingSavedSearch(readPresets('saved_searches'), expected)) throw new Error('saved_search_changed')
      return Object.fromEntries(absoluteFolders(expected.query).map(path => {
        if (path.startsWith('//') || path.includes('\0') || path.split('/').includes('..')) return [path, 'unknown']
        const prefix = path.replace(/\/+$/, '') + '/'
        if (prefix === pickerFolder + '/') return [path, 'present']
        const matches = files.filter(f => (f.parent + '/').startsWith(prefix))
        if (matches.some(f => !f.offline) || opts.roots.includes(path)) return [path, 'present']
        if (matches.length || path.startsWith('/Volumes/')) return [path, 'offline']
        return [path, 'missing']
      }))
    },
    repairSavedSearch: async (expected, { query, kinds }) => {
      const original = structuredClone(expected)
      const input = presetInput({ ...original, query, kinds })
      return editSavedSearches((current, stored) => {
        const row = matchingSavedSearch(current, original)
        if (!row || stored.filter(item => item?.id === row.id).length !== 1) return current
        const index = stored.findIndex(item => item?.id === row.id)
        return stored.with(index, { ...stored[index], query: input.query, kinds: input.kinds })
      })
    },
    recordSavedSearchUse: async expected => {
      const original = structuredClone(expected)
      return editSavedSearches((current, stored) => {
        const row = matchingSavedSearch(current, original)
        if (!row || stored.filter(item => item?.id === row.id).length !== 1) return current
        // Update only these two fields on the raw record. A display read may
        // have hidden legacy rows or normalized the original pin ranks.
        const index = stored.findIndex(item => item?.id === row.id)
        const { useCount, lastUsedAt } = savedSearchUsage(row)
        return stored.with(index, {
          ...stored[index], useCount: Math.min(Number.MAX_SAFE_INTEGER, useCount + 1),
          lastUsedAt: Math.max(lastUsedAt, Date.now()),
        })
      })
    },
    duplicateSavedSearch: async expected => {
      const original = structuredClone(expected)
      const suffix = T.saved_search_copy_suffix
      return editSavedSearches((current, stored) => {
        const row = matchingSavedSearch(current, original)
        // The display filter can hide an ambiguous ID or normalize legacy
        // pin ranks. Append directly to storage without rewriting those rows.
        if (!row || stored.filter(item => item?.id === row.id).length !== 1) return current
        if (stored.length >= SAVED_SEARCH_LIMIT) throw new Error('saved_search_limit')
        return [...stored, savedSearchCopy(stored, row, suffix)]
      })
    },
    setSavedSearchPinned: async (expected, pinned) => (await setSavedSearchPins([expected], pinned)).status === 'saved',
    setSavedSearchPins,
    moveSavedSearchPin: async (expected, neighbor) => {
      const result = await editSavedSearches(current => {
        const row = matchingSavedSearch(current, expected)
        const other = matchingSavedSearch(current, neighbor)
        if (!row || !other || row.id === other.id || !row.pinned || !other.pinned) return current
        const ordered = orderedSavedSearches(current)
        const i = ordered.findIndex(item => item.id === row.id)
        const j = ordered.findIndex(item => item.id === other.id)
        if (i < 0 || j < 0 || Math.abs(i - j) !== 1) return current
        const next = current.map(item => item.id === row.id
          ? { ...item, pinOrder: other.pinOrder }
          : item.id === other.id ? { ...item, pinOrder: row.pinOrder } : item)
        return normalizeSavedSearches(next)
      })
      return { ...result, status: result.status === 'saved' ? 'moved' : 'stale' }
    },
    deleteSavedSearch: async (id, expected) => {
      // Capture the confirmation before waiting, just as IPC serializes it.
      const confirmed = structuredClone(expected)
      const result = await editSavedSearches(current => {
        const row = matchingSavedSearch(current, confirmed)
        if (!row || row.id !== id) throw new Error('saved_search_changed')
        return normalizeSavedSearches(current.filter(item => item !== row))
      })
      return result.searches
    },
    deleteSavedSearches: async expected => {
      const targets = structuredClone(expected)
      let deleted = 0
      const result = await editSavedSearches((current, stored) => {
        if (!targets.length || targets.length > current.length) return current
        const ids = new Set()
        for (const target of targets) {
          // Usage can move a row out of the confirmed filter while waiting.
          const row = matchingSavedSearch(current, target, sameSavedRow)
          if (!row || ids.has(row.id)) return current
          ids.add(row.id)
        }
        const remaining = stored.filter(row => !isVisiblePreset(row) || !ids.has(row.id))
        deleted = stored.length - remaining.length
        return withSavedSearchRanks(remaining, remaining.filter(isVisiblePreset))
      })
      return { searches: result.searches, deleted: result.status === 'saved' ? deleted : 0 }
    },
    fileCollections: async () => readFileCollections(),
    replaceFileCollectionsIfUnchanged: async (expected, next) => {
      // Serialize the preview's read/check/write across tabs when supported.
      if (globalThis.navigator?.locks?.request) {
        return navigator.locks.request(fileCollectionsKey, async () => editFileCollections(expected, next))
      }
      editFileCollections(expected, next)
    },
    favorites: async options => {
      const snapshot = readFavorites()
      return options?.withGroups ? snapshot : snapshot.paths
    },
    // The preview knows only its synthetic files. An unknown path (including
    // an imported one) is not evidence that the real file is missing.
    fileListMetadata: async favorites => {
      const paths = favorites ? readFavorites().paths : readRecentFiles().map(file => file.path)
      const saved = new Set(paths)
      return files.filter(file => saved.has(file.path) && !file.offline)
        .map(({ path, size, mtime }) => ({ path, size, mtime }))
    },
    checkFavoritePaths: async paths => paths.map(path => actionFile(path).offline ? 'offline' : 'present'),
    replaceFavoritesIfUnchanged: async (expected, paths, groupEdit) => editFavorites(current => {
      if (!sameFavorites(current, expected)) throw new Error('favorites_changed')
      if (!sameFavorites(normalizeFavorites(paths), paths)) throw new Error('invalid_favorite')
      return { paths }
    }, groupEdit),
    setFavorite: async (path, pinned) => editFavorites(paths => ({ paths: setFavorite(paths, path, pinned) })),
    importFavorites: async (paths, { onlyIfEmpty = false } = {}) => editFavorites(current => {
      if (onlyIfEmpty && current.length) throw new Error('favorites_changed')
      const { paths: next, ...counts } = mergeFavorites(current, paths)
      if (onlyIfEmpty && counts.added !== paths.length) throw new Error('invalid_favorite')
      return { paths: next, result: counts }
    }),
    clearFavorites: async expectedGroups => editFavorites((previous, groups) => {
      if (expectedGroups && !sameFavoriteGroups(groups, expectedGroups)) throw new Error('favorites_changed')
      return { paths: [], result: previous }
    }),
    recentFiles: async () => {
      const saved = readRecentFiles()
      // In the preview only the synthetic catalog can confirm a moved file.
      const missing = saved.filter(f => f.pinned && recentPathState(f.path) === 'missing')
      if (missing.length) {
        for (const file of missing) delete file.pinned
        const cleaned = normalizeRecentFiles(saved)
        writeRecentFiles(cleaned)
        return cleaned
      }
      return saved
    },
    setRecentFilePinned: async (path, pinned) => {
      const saved = readRecentFiles()
      const file = saved.find(f => f.path === path)
      if (!file) return saved
      if (pinned) {
        actionFile(path)
        file.pinned = true
      } else delete file.pinned
      const next = normalizeRecentFiles(saved)
      writeRecentFiles(next)
      return next
    },
    moveRecentFilePin: async (path, neighbor, expectedOrder, expectedNeighborOrder) => {
      const saved = readRecentFiles()
      const file = saved.find(f => f.pinned && f.path === path)
      const other = saved.find(f => f.pinned && f.path === neighbor)
      if (!file || !other || file === other ||
          file.pinOrder !== expectedOrder || other.pinOrder !== expectedNeighborOrder) return saved
      ;[file.pinOrder, other.pinOrder] = [other.pinOrder, file.pinOrder]
      writeRecentFiles(saved)
      return saved
    },
    deleteRecentFile: async path => writeRecentFiles(removeRecentFile(readRecentFiles(), path)),
    checkRecentPaths: async expected => checkRecentPaths(expected),
    removeMissingRecentFiles: async (expected, missing) => {
      const states = checkRecentPaths(expected)
      const confirmed = expected.filter((_, i) => states[i] === 'missing').map(file => file.path)
      if (!missing.length || !sameFavorites(confirmed, missing)) {
        throw new Error('recent_files_changed')
      }
      const kept = normalizeRecentFiles(expected.filter(file => !missing.includes(file.path)))
      writeRecentFiles(kept)
      return expected.length - kept.length
    },
    replaceRecentFilesIfUnchanged: async (expected, next) => replaceRecentFilesIfUnchanged(expected, next),
    clearRecentFiles: async expected => replaceRecentFilesIfUnchanged(expected ?? readRecentFiles(), []),
    workspaceSnapshot: async () => workspaceSnapshot(),
    importWorkspace: async (expected, next) => {
      await workspace.commit(expected, next, workspaceSnapshot)
      workspaceChanged()
    },
    searchHistory: async () => readSearchHistory(),
    saveSearchHistory: entry => writeSearchHistory(rows => rememberSearchHistory(rows, entry)),
    updateSearchHistory: (entry, change) => writeSearchHistory(rows => editSearchHistory(rows, entry, change)),
    deleteSearchHistory: entry => writeSearchHistory(rows => removeSearchHistory(rows, entry)),
    clearSearchHistory: expected => writeSearchHistory(rows => {
      if (expected ? JSON.stringify(normalizeSearchHistory(expected)) !== JSON.stringify(rows) : rows.some(row => row.pinned)) {
        throw new Error('search_history_changed')
      }
      return []
    }),
    userCollections: async () => readPresets('user_collections'),
    saveUserCollection: async (value, expected, insertAt, expectedSearches) => saveUserCollection(value, expected, insertAt, expectedSearches),
    deleteUserCollection: async (id, expected) => editUserCollections(expected, rows => {
      const kept = rows.filter(row => row.id !== id)
      if (expected && rows.length - kept.length !== 1) throw new Error('user_collections_changed')
      return kept
    }),
    timeline: async () => previewTimeline(visible()),
    month: async (month, kind, limit, offset) => previewMonth(visible(), month, kind, limit, offset).map(metadata),
    saveShareCard: async () => '/Users/lin/Desktop/Lumen.png',
    checkUpdate: async () => location.hash.includes('unsigned-update')
      ? { version: '0.9.2', current: '0.9.1', notes: '', signed: false }
      : location.hash.includes('update') ? { version: '0.9.2', current: '0.9.1', notes: '', signed: true } : null,
    installUpdate: async () => { for (let p = 0; p <= 1; p += 0.1) { emit('update-progress', p); await new Promise(r => setTimeout(r, 120)) } },
    quickActions,
    quickResize: async () => {}, quickHide: async () => {}, showInMain: async () => {},
    // #link=ask:北海道 previews a lumen:// link arriving.
    takeLink: async () => { const m = location.hash.match(/^#link=(search|ask):(.*)$/); return m ? { mode: m[1], query: decodeURIComponent(m[2]) } : null },
    setHotkey: async k => { if (!validHotkey(k)) throw 'invalid'; if (k === 'Cmd+Space') throw 'taken'; return save({ hotkey: k }) },
    openFdaSettings: async () => {},
    scopePresets: scopeStore.scopePresets,
    editScopePreset: scopeStore.editScopePreset,
    previewScopePreset: scopeStore.previewScopePreset,
    applyScopePreset: scopeStore.applyScopePreset,
    setRoots: async (roots, only = false) => scopeStore.lock(() => {
      const next = normalizeScopePaths(roots)
      next.sort()
      const values = only ? { roots: next, scope_needs_review: false, include_icloud: false, include_cloud_storage: false, include_external: false } : { roots: next, scope_needs_review: false }
      const patch = save(values)
      startScan()
      return patch
    }),
    previewExclusions: exclusions.previewExclusions,
    applyExclusions: exclusions.applyExclusions,
    setExcluded: async p => scopeStore.lock(() => {
      if (!Array.isArray(p) || p.some(v => !validScopePath(v))) throw 'invalid_scope'
      const patch = save({ excluded_paths: [...new Set(p)] })
      startScan()
      return patch
    }),
    setExcludedNames: async names => scopeStore.lock(() => {
      const patch = save({ excluded_names: normalizeSkipRules(names) })
      startScan()
      return patch
    }),
    setPaused: async on => { if (typeof on !== 'boolean') throw 'invalid_option'; save({ background_paused: on }); paused = on; emit('pace://hold', hold()); return hold() },
    suggestions: async () => [{ query: 'nzzj', name: '2024年终总结.key' }, { query: 'ldht', name: '劳动合同.pdf' }],
    recentlyOpened: async n => activityRows().filter(e => e.count)
      .sort((a, b) => b.last - a.last).slice(0, n || 20).map(e => metadata(e.file)),
    fileActivity: async () => fileActivity(),
    recordSearchResult: async path => {
      const file = files.find(f => f.path === path)
      if (file) recordActivity(file, false)
    },
    clearFileActivity: async () => writeActivity([]),
    rebuildIndex: async () => {
      writeActivity([]); cancelScan(); scanned = false; indexed = 0
      lastScanAt = exclusionHits = null; scanIssues.length = 0
      startScan()
    },
    revealApp: async () => {},
    showLog: async () => {},
    exportDiagnostics: async () => '/Users/lin/Desktop/Lumen-Diagnostics.json',
    fullDiskAccess: async () => (fdaChecks = (fdaChecks || 0) + 1) > 3,
    relaunch: async () => location.reload(),
    open: async path => {
      recordActivity(availableFile(path), true)
      try { writeRecentFiles(recordRecentFile(readRecentFiles(), path)); return true }
      catch { return false }
    },
    reveal: async path => {
      // A removed snapshot entry can still reveal its surviving parent.
      if (path === pickerFolder || files.some(f => f.path.startsWith(path + '/'))) return
      recordActivity(availableFile(path), true)
    },
    // #preview-fail lets the browser preview exercise the recoverable Quick
    // Look placeholder without depending on a real macOS generator failure.
    quickLook: async path => { const file = availableFile(path); if (location.hash.includes('preview-fail')) throw 'preview_unavailable'; return file },
    pickFolder: async role => role === 'source' ? HOME + '/Documents/Lumen' : role === 'coldSource' ? HOME + '/Pictures/导出'
      : role === 'permissions' ? HOME + '/Documents' : pickerFolder,
    on: async (e, cb) => { (listeners[e] ||= []).push(cb) },
  }
}

export const api = isApp ? realBridge() : mockBridge()

// Use the same per-path commands as a single open/reveal so activity,
// recents and native path checks stay consistent. Never retry an open that
// succeeded but failed to save its recent-file entry.
export async function quickBatch(action, files) {
  if (action === 'copy') {
    await navigator.clipboard.writeText(files.map(file => file.path).join('\n'))
    return
  }
  if (action !== 'open' && action !== 'reveal') throw new Error('invalid_action')
  const failed = new Set()
  let unsaved = 0
  for (const { path, offline } of files) {
    if (offline) { failed.add(path); continue }
    try {
      const saved = await api[action](path)
      if (action === 'open' && saved === false) unsaved++
    } catch {
      failed.add(path)
    }
  }
  return { failed, unsaved }
}
