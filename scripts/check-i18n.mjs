// Run from the repository root with Node.js 22.7+ (no dependencies).
import { readFileSync } from 'node:fs'
import { lanes } from '../app/ui/result-triage.js'
import { auditIssues } from '../app/ui/permission-audit.js'
import { queryFields, operators } from '../app/ui/query-expression.js'
import { conditionFields, setModes } from '../app/ui/collection-conditions.js'
import { metadataColors } from '../app/ui/metadata.js'
import { resultTypes } from '../app/ui/result-types.js'
import { LANG, T, languagePreference, resolveLanguage, translations } from '../app/ui/i18n.js'

const locales = ['zh', 'en', 'zh-TW']
const issues = []
const paths = new Map()

// A Chinese system must not override the initial English UI or a manual choice.
if (LANG !== 'en' || T !== translations.en) issues.push('The initial language must be English')
for (const [system, auto] of [['zh-CN', 'zh'], ['zh-HK', 'zh-TW'], ['zh-Hans-HK', 'zh'], ['fr', 'en']]) {
  for (const preference of [undefined, null, '', 'invalid', 'auto', ...locales]) {
    const saved = preference === 'auto' || locales.includes(preference) ? preference : 'en'
    const expected = saved === 'auto' ? auto : saved
    if (languagePreference(preference) !== saved || resolveLanguage(preference, system) !== expected) {
      issues.push(`Wrong language for ${preference} on ${system}, expected ${expected}`)
    }
  }
}

// Compare the union, so a missing key in any language (including zh) fails.
// Walk array entries too, including each pair in the filter help and collections.
function visit(locale, value, path = '') {
  const type = Array.isArray(value) ? 'array' : typeof value
  const signature = type === 'function' ? `function(${value.length})` : type
  if (!paths.has(path)) paths.set(path, new Map())
  paths.get(path).set(locale, signature)
  if (type === 'array' || (type === 'object' && value)) {
    for (const [key, child] of Object.entries(value)) {
      visit(locale, child, path ? `${path}.${key}` : key)
    }
  } else if (type !== 'function' && !(type === 'string' && value.trim())) {
    issues.push(`${locale}.${path} is empty or invalid`)
  }
}

for (const locale of locales) {
  visit(locale, translations[locale])
  for (const key of metadataColors) {
    if (!translations[locale].metadata?.colors?.[key]) issues.push(`Missing ${locale}.metadata.colors.${key}`)
  }
}
for (const [path, types] of paths) {
  for (const locale of locales) {
    if (!types.has(locale)) issues.push(`Missing ${locale}.${path}`)
  }
  if (new Set(types.values()).size > 1) {
    issues.push(`Type mismatch at ${path}: ${[...types].map(([k, v]) => k + '=' + v).join(', ')}`)
  }
}

// Also catch a typo shared by all three dictionaries or a new, untranslated use.
for (const file of ['app.js', 'organize-dialog.js', 'quick.js', 'common.js', 'tasks.js', 'file-collection-sidebar.js', 'condition-editor.js', 'collection-preview.js', 'search-set-dialog.js', 'scope-preset-field.js', 'saved-health-view.js', 'index-health.js', 'index-queue.js', 'transfer-dialog.js', 'metadata-dialog.js', 'metadata-board.js', 'file-relations.js', 'query-builder.js', 'triage-board.js', 'collection-action.js', 'duplicate-cleanup.js', 'large-cleanup.js', 'storage-analysis.js', 'index-repair.js', 'folder-summary.js', 'query-warning.js', 'rename-dialog.js']) {
  const source = readFileSync(new URL('../app/ui/' + file, import.meta.url), 'utf8')
  for (const [, path] of source.matchAll(/\bT\.(\w+(?:\.\w+)*)/g)) {
    let key = ''
    for (const part of path.split('.')) {
      if (paths.get(key)?.get('zh') !== 'object') break // e.g. T.syntax.map
      key = key ? key + '.' + part : part
      if (!paths.has(key)) issues.push(`${file} references unknown T.${key}`)
    }
  }
}

// Local aliases and computed property names are invisible to the T.xxx scan.
const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
const editor = readFileSync(new URL('../app/ui/condition-editor.js', import.meta.url), 'utf8')
const health = readFileSync(new URL('../app/ui/index-health.js', import.meta.url), 'utf8')
const workspace = app.slice(app.indexOf('function workspaceField()'), app.indexOf('async function viewSettings('))
const aliases = code => [...code.matchAll(/\bt\.(\w+)/g)].map(match => match[1])
for (const [section, keys] of Object.entries({
  rename: [...aliases(readFileSync(new URL('../app/ui/rename-dialog.js', import.meta.url), 'utf8')),
    'prefix', 'suffix', 'find', 'replacement', 'ready', 'same', 'invalid', 'missing', 'conflict', 'failed', 'done', 'restored',
    'caseMode', 'keep', 'upper', 'lower', 'titleCase', 'dateMode', 'none', 'today', 'modified', 'dateFormat', 'iso', 'compact',
    'template', 'name', 'parent', 'seq', 'date', 'badTemplate', 'badRegex', 'badCapture', 'noParent', 'noDate',
    'duplicateTarget', 'duplicateSource', 'occupied', 'listConflict',
    'start', 'width', 'needFind', 'badNumber', 'emptyName', 'characters', 'tooLong', 'temporary'],
  search_sets: [...aliases(readFileSync(new URL('../app/ui/search-set-dialog.js', import.meta.url), 'utf8')),
    'left', 'right', ...setModes],
  conditions: [...aliases(editor), ...conditionFields, 'and', 'or', 'min', 'max', 'badDate', 'badSize', 'badExtension', 'invalid', 'reversed'],
  workspace: [...aliases(workspace), 'collection', 'search', 'searches', 'history', 'favorites'],
  sessions: aliases(readFileSync(new URL('../app/ui/session-dialog.js', import.meta.url), 'utf8')),
  result_groups: resultTypes,
  organize_rules: [...aliases(readFileSync(new URL('../app/ui/organize-dialog.js', import.meta.url), 'utf8')),
    'organize', 'ruleInvalid', 'patternInvalid', 'storage', 'unmatched'],
  cold_archive: [...aliases(readFileSync(new URL('../app/ui/cold-archive-dialog.js', import.meta.url), 'utf8')),
    'coldArchive', 'coldRestore', 'days', 'min', 'max', 'filtersInvalid', 'sameVolume', 'indexError',
    'invalidManifest', 'limit', 'storage', 'partial', 'archived', 'restored', 'alreadyRestored'],
  folder_sync: [...aliases(readFileSync(new URL('../app/ui/folder-sync-dialog.js', import.meta.url), 'utf8')),
    'sync', 'newer', 'sourceOnly', 'targetNewer', 'targetOnly', 'same', 'conflict', 'overlap', 'retained', 'limit', 'busy'],
  archives: [...aliases(readFileSync(new URL('../app/ui/archive-dialog.js', import.meta.url), 'utf8')),
    'ready', 'skipped', 'done', 'restored', 'retained', 'cancelled', 'partial', 'exists', 'changed', 'unavailable', 'undoHint'],
  zip_browser: [...aliases(readFileSync(new URL('../app/ui/zip-dialog.js', import.meta.url), 'utf8')),
    'unavailable', 'changed', 'invalid', 'unsupported', 'unsafe', 'folder', 'limit', 'exists', 'write', 'busy'],
  tag_rules: [...aliases(readFileSync(new URL('../app/ui/tag-rules-dialog.js', import.meta.url), 'utf8')),
    'title', 'tags', 'extensions', 'name', 'path', 'min', 'max'],
  permission_audit: [...auditIssues, 'file', 'directory', 'all', 'flagged', 'planned',
    ...aliases(readFileSync(new URL('../app/ui/permission-audit-dialog.js', import.meta.url), 'utf8'))],
  text_compare: [...aliases(readFileSync(new URL('../app/ui/text-compare-dialog.js', import.meta.url), 'utf8')),
    ...aliases(readFileSync(new URL('../app/ui/text-diff.js', import.meta.url), 'utf8')),
    'added', 'removed', 'changed', 'equal', 'tooLarge', 'invalidText', 'tooManyLines', 'tooComplex'],
  triage: [...lanes, ...aliases(readFileSync(new URL('../app/ui/triage-board.js', import.meta.url), 'utf8'))],
  builder: [...aliases(readFileSync(new URL('../app/ui/query-builder.js', import.meta.url), 'utf8')),
    ...operators, ...queryFields, 'limits', 'syntax', 'quotes', 'empty', 'missing', 'badTag', 'date_value', 'size_value', 'ext_value'],
  relations: [...aliases(readFileSync(new URL('../app/ui/file-relations.js', import.meta.url), 'utf8')),
    'all', 'format', 'derived', 'folder', 'source', 'output', 'version'],
  board: aliases(readFileSync(new URL('../app/ui/metadata-board.js', import.meta.url), 'utf8')),
  metadata: aliases(readFileSync(new URL('../app/ui/metadata-dialog.js', import.meta.url), 'utf8')),
  file_tags: aliases(readFileSync(new URL('../app/ui/file-tags-dialog.js', import.meta.url), 'utf8')),
  subscriptions: [...aliases(readFileSync(new URL('../app/ui/subscriptions-dialog.js', import.meta.url), 'utf8')),
    'duplicate', 'busy', 'stale', 'storage'],
  directory_snapshots: [...aliases(readFileSync(new URL('../app/ui/directory-snapshot-dialog.js', import.meta.url), 'utf8')),
    'all', 'added', 'deleted', 'modified', 'busy', 'unavailable', 'invalidName', 'storage', 'stale'],
  search_scope: aliases(readFileSync(new URL('../app/ui/content-search.js', import.meta.url), 'utf8')),
  result_timeline: [...aliases(readFileSync(new URL('../app/ui/result-timeline.js', import.meta.url), 'utf8')),
    'today', 'week', 'month', 'earlier', 'future', 'noMatches'],
  folder_summary: [...aliases(readFileSync(new URL('../app/ui/folder-summary.js', import.meta.url), 'utf8')),
    'count', 'bytes', 'latest', 'parent'],
  saved_health: ['missing', 'offline', 'unknown', 'unmatched', 'syntax', 'types', 'restrictive', 'empty',
    'semantic', 'failed', 'stale', 'invalid', 'writeFailed', 'saved', 'remove', 'closeQuote', 'clearTypes', 'replace'],
  scope_presets: aliases(readFileSync(new URL('../app/ui/scope-preset-field.js', import.meta.url), 'utf8')),
  index_health: aliases(health),
  index_repair: [...aliases(readFileSync(new URL('../app/ui/index-repair.js', import.meta.url), 'utf8')), 'missing', 'orphans', 'duplicates', 'outdated', 'unreadable', 'add', 'alias', 'refresh', 'remove'],
  index_queue: aliases(readFileSync(new URL('../app/ui/index-queue.js', import.meta.url), 'utf8')),
  collection_action: [...aliases(readFileSync(new URL('../app/ui/collection-action.js', import.meta.url), 'utf8')), 'consent', 'enable', 'automatic'],
  duplicate_cleanup: [...aliases(readFileSync(new URL('../app/ui/duplicate-cleanup.js', import.meta.url), 'utf8')), 'group', 'all'],
  storage_analysis: [...aliases(readFileSync(new URL('../app/ui/storage-analysis.js', import.meta.url), 'utf8')),
    'largest', 'oldest', 'candidates'],
  large_cleanup: aliases(readFileSync(new URL('../app/ui/large-cleanup.js', import.meta.url), 'utf8')),
  integrity: [...aliases(readFileSync(new URL('../app/ui/integrity-dialog.js', import.meta.url), 'utf8')),
    'intact', 'damaged', 'missing', 'added', 'all', 'done', 'limit', 'unavailable', 'busy', 'invalid', 'storage', 'stale',
    'integrityCreate', 'integrityVerify', 'integrityImport', 'integrityExport', 'integrityDelete'],
  file_transfer: [...aliases(readFileSync(new URL('../app/ui/transfer-dialog.js', import.meta.url), 'utf8')), 'inTarget', 'manualRestore', 'repairConflict', 'repairExpired',
    'ready', 'same', 'invalid', 'missing', 'conflict', 'changed', 'permission', 'failed', 'folderChanged', 'crossDevice', 'restored'],
})) {
  for (const locale of locales) for (const key of keys) {
    if (!Object.hasOwn(translations[locale][section], key)) issues.push(`Missing ${locale}.${section}.${key}`)
  }
}

// Dynamic issue titles and native error codes bypass direct T.key references.
for (const locale of locales) {
  const t = translations[locale]
  for (const key of ['root', 'walk', 'metadata', 'disk_full', 'permission', 'busy', 'corrupt', 'failed']) {
    if (!Object.hasOwn(t.index_health.issues, key)) issues.push(`Missing ${locale}.index_health.issues.${key}`)
  }
  for (const key of ['scope_empty_title', 'permission_empty_title', 'scanning_empty_title', 'scan_error_title',
    'index_empty_title', 'semantic_error_title', 'semantic_pending_title', 'semantic_unavailable_title',
    'content_error_title', 'content_pending_title']) {
    if (!t[key]) issues.push(`Missing ${locale}.${key}`)
  }
  // Equal arity alone cannot catch dropped, duplicated or unevaluated arguments.
  for (const [name, args] of Object.entries({
    quick_type_empty: ['TYPE_19'], files: ['12345'], matches: ['12345', '67.89'],
    sem_matches: ['12345', '67.89'], scan_counts: ['12345', '9876'],
    saved_search_usage: ['12345', 'DATE_90'],
    matches_scope: ['LOADED_13', 'TOTAL_48'], matches_summary: ['GROUPS_31', 'FILES_74'],
    matches_group: ['GROUP_17'], matches_waste: ['EXTRA_27', 'SIZE_54'],
    matches_conflicts: ['PATHS_29'], dupes_copies: ['COPIES_23'], selection_count: ['SELECTED_15'],
    command_skipped: ['SKIPPED_32'], collection_preview_count: ['HITS_47'],
    'scope_presets.impact': ['TOTAL_83', 'OUTSIDE_29'],
    'zip_browser.saved': ['PATH_26'], 'zip_browser.count': ['VISIBLE_51', 'TOTAL_72'],
    'directory_snapshots.captured': ['COUNT_51'], 'directory_snapshots.changed': ['COUNT_19'],
    'directory_snapshots.deleteHint': ['NAME_75'],
    'tag_rules.added': ['ADDED_38'],
    'folder_summary.summary': ['FOLDERS_15', 'HITS_67'],
    'index_repair.summary': ['FILES_17', 'SKIPPED_19'],
    'index_repair.selected': ['COUNT_18'],
    'index_queue.count': ['PATHS_24', 'FOLDERS_12'],
    'index_queue.applied': ['PATHS_24', 'ADDED_85', 'REMOVED_36'],
    'integrity.create': ['COUNT_34'], 'integrity.downloaded': ['NAME_72'],
    'file_transfer.fileCount': ['FILES_12'],
    'file_transfer.preview': ['READY_23', 'SKIPPED_16'],
    'file_transfer.result': ['DONE_52', 'FAILED_34'],
    'file_transfer.undone': ['UNDONE_71', 'REMAINING_18'],
    syntax_locate: ['POSITION_24'], syntax_date_invalid: ['BAD_DATE_37'], syntax_size_invalid: ['BAD_SIZE_42'],
    'duplicate_cleanup.all': ['SIZE_42'], dupes_trash: ['COPIES_18'],
    'storage_analysis.total': ['FILES_14', 'BYTES_7'], 'storage_analysis.showing': ['SHOWN_2', 'TOTAL_9'],
    'storage_analysis.ranking': ['SHOWN_4', 'TOTAL_3', 'UNKNOWN_5'], 'storage_analysis.estimate': ['FILES_2', 'BYTES_8'],
    'large_cleanup.found': ['FOUND_26'],
    'large_cleanup.estimate': ['COUNT_17', 'SIZE_82'],
  })) {
    const format = name.split('.').reduce((section, key) => section?.[key], t)
    const value = typeof format === 'function' && format(...args)
    if (typeof value !== 'string' || /undefined|NaN|\$\{/.test(value) ||
        args.some(arg => value.split(arg).length !== 2)) issues.push(`Bad placeholder in ${locale}.${name}`)
  }
  if (!t.tag_rules.stale.includes(t.retry)) issues.push(`${locale}.tag_rules.stale lacks the Retry button name`)
  if (locale === 'en' && (t.tag_rules.added('1') !== '1 tag assignment added' ||
      t.tag_rules.added('2') !== '2 tag assignments added')) issues.push('Incorrect tag assignment plural')
  if (!t.search_sets.skipped.includes(t.sem_btn)) issues.push(`${locale}.search_sets.skipped lacks the meaning search button name`)
  const empty = t.matches_empty(false), partial = t.matches_empty(true)
  if (!empty.trim() || !partial.includes(empty) || partial === empty || /undefined|NaN|\$\{/.test(partial)) {
    issues.push(`Missing additional-page hint in ${locale}.matches_empty`)
  }
  const shortcut = t.saved_search_shortcut('SLOT_91')
  if (!shortcut.includes('⌘SLOT_91') || !shortcut.includes('Ctrl+SLOT_91') || shortcut.split('SLOT_91').length !== 3) {
    issues.push(`Bad shortcut placeholders in ${locale}.saved_search_shortcut`)
  }
}

// The two guides should name the actual entry points and import strategies.
for (const [locale, file] of [['en', 'README.md'], ['zh', 'README.zh-CN.md']]) {
  const doc = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const t = translations[locale]
  const label = text => locale === 'en' ? `**${text}**` : `「${text}」`
  const paragraphs = doc.split('\n\n')
  for (const [title, entries] of [
    [t.matches_title, [label(t.nav_search), label(t.find_duplicates)]],
    [t.command_title, [label(t.command_open), '⇧⌘P', 'Ctrl+Shift+P', 'Esc']],
  ]) {
    const heading = paragraphs.findIndex(p => p.replace(/^#+ /, '') === title)
    if (heading < 0 || entries.some(entry => !paragraphs[heading + 1]?.includes(entry))) {
      issues.push(`${file} lacks the entry instructions under “${title}”`)
    }
  }
  for (const [anchor, labels] of [
    [label(t.sessions.title), [t.sessions.save, t.sessions.restore, t.sessions.rename,
      t.sessions.remove, t.sessions.confirm].map(label)],
    [label(t.nav_collections + ' → ' + t.search_sets.title), [
      ...setModes.map(key => label(t.search_sets[key].split(' · ')[0])), label(t.search_sets.swap)]],
    [label(t.search_sets.save), [label(t.sem_btn), '3']],
    [label(t.nav_settings + ' → ' + t.scope_presets.title), [
      t.set_roots, t.set_excl, t.set_skip, t.exclusions.title, t.scope_presets.save,
      t.scope_presets.current, t.scope_presets.custom].map(label)],
    [label(t.scope_presets.apply), [t.scope_presets.reload, t.scope_presets.remove, t.scope_presets.confirm].map(label)],
    [label(t.collection_action.configure), [t.collection_action.save, t.collection_action.preview,
      t.file_transfer.choose, t.file_transfer.skip, t.file_transfer.keepBoth].map(label)],
    [label(t.collection_action.enable), [t.collection_action.stop, t.collection_action.remove].map(label)],
    [label(t.duplicate_cleanup.review), [t.duplicate_cleanup.group, t.duplicate_cleanup.folder, t.duplicate_cleanup.largest].map(label)],
    [label(t.matches_apply), [t.dupes_keep, t.matches_rule, t.matches_path, t.matches_newest, t.matches_oldest].map(label)],
    [t.quick_type_reset, resultTypes.map(type => t.result_groups[type])],
    [t.saved_health.remove, [t.saved_searches_title, t.saved_search_edit, t.saved_health.replace,
      t.saved_health.clearTypes, t.saved_health.closeQuote]],
    [t.settings_title + ' → ' + t.index_health.title, [t.index_health.files, t.index_health.last,
      t.index_health.hits, t.index_health.never, t.index_health.unknown]],
    [t.index_health.errors, [t.index_health.refresh, t.set_rescan]],
    [label(t.folder_summary.title), [t.folder_summary.count, t.folder_summary.bytes, t.folder_summary.latest,
      t.folder_summary.parent, t.folder_summary.clear].map(label)],
    [label(t.index_repair.title), [label(t.index_repair.scan), label(t.index_repair.review), label(t.index_repair.confirm), label(t.file_transfer.log)]],
    [label(t.index_queue.title), [t.settings_title + ' → ' + t.index_health.title, t.index_queue.pending,
      t.index_queue.last, t.index_queue.pause, t.index_queue.resume].map(label)],
    [label(t.file_transfer.title), [t.file_transfer.copy, t.file_transfer.move, t.file_transfer.choose,
      t.file_transfer.applyCopy, t.file_transfer.applyMove].map(label)],
    [label(t.file_transfer.conflicts), [t.file_transfer.skip, t.file_transfer.keepBoth].map(label)],
    [label(t.file_transfer.log), [label(t.file_transfer.undo), label(t.file_transfer.confirm), '20']],
    [label(t.large_cleanup.title), [t.nav_large, t.large_cleanup.scan, t.large_cleanup.review, t.large_cleanup.confirm].map(label)],
  ]) {
    const paragraph = paragraphs.find(text => text.includes(anchor))
    if (!paragraph) issues.push(`${file} lacks the UI entry “${anchor}”`)
    else for (const label of labels) {
      if (!paragraph.includes(label)) issues.push(`${file} lacks “${label}” near “${anchor}”`)
    }
  }
  for (const label of [t.rename.title, t.rename.apply, t.rename.undo, t.collection_new, t.collection_empty_edit,
    t.conditions.title, t.conditions.add, t.conditions.and, t.conditions.or, t.workspace.title, t.workspace.export,
    t.workspace.choose, t.workspace.skip, t.workspace.rename, t.workspace.apply]) {
    if (!doc.includes(label)) issues.push(`${file} lacks the UI label “${label}”`)
  }
}

const guide = readFileSync(new URL('../docs/ARCHITECTURE.md', import.meta.url), 'utf8')
const traditional = guide.split('<a id="cleanup-actions-tw"></a>')[1]?.split('### Targeted checks')[0]
const tw = translations['zh-TW']
const qaGuide = readFileSync(new URL('../docs/qa-checklist.md', import.meta.url), 'utf8')
const zhGuide = readFileSync(new URL('../README.zh-CN.md', import.meta.url), 'utf8')
for (const [locale, doc, wrap] of [
  ['en', readFileSync(new URL('../README.md', import.meta.url), 'utf8'), text => `**${text}**`],
  ['zh', zhGuide, text => `「${text}」`], ['zh-TW', zhGuide, text => `「${text}」`],
]) {
  const t = translations[locale]
  for (const name of [t.sessions.title, t.sessions.save, t.sessions.restore, t.sessions.rename,
    t.sessions.remove, t.sessions.confirm, t.sessions.resume, t.file_tags.title,
    t.metadata.title, t.metadata.preview, t.metadata.back, t.metadata.apply,
    t.file_transfer.log, t.file_transfer.undo, t.file_transfer.confirm,
    t.board.title, t.board.groupBy, t.board.selectPage, t.board.reset, t.board.all, t.board.refresh]) {
    if (!doc.includes(wrap(name))) issues.push(`Missing ${locale} guide label ${name}`)
  }
  const renameGuide = locale === 'zh' ? doc.split('<a id="rename-rules-tw">')[0]
    : locale === 'zh-TW' ? doc.split('<a id="rename-rules-tw">')[1] : doc
  const graphGuide = locale === 'zh' ? doc.split('<a id="related-files-tw">')[0]
    : locale === 'zh-TW' ? doc.split('<a id="related-files-tw">')[1] : doc
  for (const token of ['{name}', '{parent}', '{seq}', '{date}', '{modified}', '$0', '$1', '$2', '$$',
    '^Img_([0-9]+)-([A-Z])$', '$2_$1', '{parent}_{modified}_{seq}_{name}', 'Art_20240229_09_a_12.JPG']) {
    if (!renameGuide?.includes('`' + token + '`')) issues.push('Missing ' + locale + ' rename example ' + token)
  }
  for (const label of [t.rename.title, t.rename.regex, t.rename.template, t.rename.apply, t.rename.undo]) {
    if (!renameGuide?.includes(wrap(label))) issues.push('Missing ' + locale + ' rename control ' + label)
  }
  const relationActions = [t.relations.format, t.relations.derived, t.relations.folder,
    t.relations.explore, t.aria_back, t.menu_open, t.menu_reveal]
  for (const label of [t.relations.title, t.relations.all, ...relationActions, t.board.refresh]) {
    if (!graphGuide?.includes(wrap(label))) issues.push('Missing ' + locale + ' graph control ' + label)
  }
  for (const [section, name, labels] of [
    ['R2', t.rename.title, [t.rename.regex, t.rename.template, t.rename.apply, t.rename.undo]],
    ['G1', t.relations.title, relationActions],
    ['F8', t.metadata.title, [t.nav_search, t.metadata.preview, t.metadata.apply, t.file_transfer.log, t.file_transfer.undo, t.file_transfer.confirm]],
    ['F9', t.board.title, [t.nav_search, t.nav_collections, t.board.groupBy, t.board.all, t.board.reset, t.metadata.title]],
  ]) {
    const row = qaGuide.split('\n').find(line => line.includes(`**${section} · ${name}**`))
    for (const label of labels) {
      if (!row?.includes(wrap(label))) issues.push(`Missing ${locale} QA ${section} label ${label}`)
    }
    if (!guide.includes(wrap(name))) issues.push(`Missing ${locale} architecture label ${name}`)
  }
}
for (const name of [tw.duplicate_cleanup.group, tw.duplicate_cleanup.folder, tw.duplicate_cleanup.review,
  tw.duplicate_cleanup.back, tw.collection_action.configure, tw.collection_action.save, tw.collection_action.preview,
  tw.collection_action.enable, tw.collection_action.stop, tw.collection_action.remove, tw.file_transfer.skip,
  tw.file_transfer.keepBoth, tw.file_transfer.log, tw.file_transfer.undo, tw.file_transfer.confirm]) {
  if (!traditional?.includes('「' + name + '」')) issues.push('Missing traditional Chinese guide label ' + name)
}

if (issues.length) {
  console.error([...new Set(issues)].join('\n'))
  process.exitCode = 1
} else {
  const leaves = [...paths.values()].filter(t => !['array', 'object'].includes(t.get('zh')))
  console.log(`${locales.join(', ')} OK — ${Object.keys(translations.zh).length} keys, ${leaves.length} leaves per locale. UI references OK.`)
}
