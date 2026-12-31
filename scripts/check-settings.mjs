// Run from the repository root with Node.js 22.7+. No app data or network.
// This exercises the browser bridge as a deterministic stand-in for a Tauri
// window, then checks the pure update state machine independently.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  beginUpdateCheck,
  beginUpdateInstall,
  createUpdateState,
  dismissUpdate,
  failUpdateInstall,
  failUpdateCheck,
  finishUpdateCheck,
  finishUpdateInstall,
  UPDATE_PHASE,
} from '../app/ui/update-state.js'
import { setLanguage, T, translations } from '../app/ui/i18n.js'

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.document = { documentElement: {} }
const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
let onStorage
globalThis.addEventListener = (type, listener) => {
  if (type === 'storage') onStorage = listener
}
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}

const { api } = await import('../app/ui/bridge.js?settings')
const initial = await api.snapshot()
assert.equal(initial.settingsRevision, 0)
assert.equal((await api.snapshot('settings', initial.settingsRevision)).config, null)
assert.equal(initial.config.language, 'en')
assert.equal(initial.config.theme, 'auto')
assert.equal(initial.config.hotkey, 'Alt+Space')
assert.equal(initial.config.scope_needs_review, false)

const changes = []
await api.on('app://theme', value => changes.push(['theme', value]))
await api.on('app://content-search', value => changes.push(['content', value]))
const { settingsRevision: rootsRevision, ...rootsPatch } = await api.setRoots(['/Users/lin/Documents/Work'], true)
assert.equal(rootsRevision, 1)
assert.deepEqual(Object.keys(rootsPatch).sort(), [
  'include_cloud_storage', 'include_external', 'include_icloud', 'roots', 'scope_needs_review',
].sort())
rootsPatch.roots.push('changed')
assert.deepEqual((await api.snapshot()).config.roots, ['/Users/lin/Documents/Work'])
await assert.rejects(api.setRoots([], true), error => error === 'invalid_scope')
await assert.rejects(api.setRoots(['/Users/lin/../unsafe'], true), error => error === 'invalid_scope')
assert.deepEqual(await api.setExcluded(['/Users/lin/Documents/Work/Private']), {
  settingsRevision: 2, excluded_paths: ['/Users/lin/Documents/Work/Private'],
})
assert.deepEqual(await api.setExcludedNames(['*.log', 'Cache', '.git']), {
  settingsRevision: 3, excluded_names: ['*.log', 'Cache', '.git'],
})
assert.deepEqual((await api.snapshot()).config.excluded_names, ['*.log', 'Cache', '.git'])
await assert.rejects(api.setExcludedNames(['/Private']), error => error === 'invalid_exclusion')
await assert.rejects(api.setOptions({ language: 'missing' }), error => error === 'invalid_language')
await assert.rejects(api.setPaused('yes'), error => error === 'invalid_option')
assert.deepEqual(await api.setHotkey('Ctrl+Space'), { settingsRevision: 4, hotkey: 'Ctrl+Space' })
await assert.rejects(api.setHotkey('Ctrl+'), error => error === 'invalid')
await assert.rejects(api.setHotkey('Cmd+Space'), error => error === 'taken')
assert.equal((await api.snapshot()).config.hotkey, 'Ctrl+Space')
await api.setPaused(true)
const { settingsRevision: savedRevision, ...savedPatch } = await api.setOptions({
  language: 'zh-TW',
  theme: 'dark',
  contentSearch: false,
  semantic: false,
  ocr: false,
  quickPanel: false,
  launchAtLogin: true,
  autoUpdate: false,
  includeIcloud: false,
  includeCloudStorage: false,
  includeExternal: false,
})
assert.deepEqual(Object.keys(savedPatch).sort(), [
  'auto_update', 'content_search', 'include_cloud_storage', 'include_external',
  'include_icloud', 'language', 'launch_at_login', 'ocr', 'quick_panel',
  'semantic', 'theme',
].sort())
assert.equal(savedPatch.language, 'zh-TW')
assert.equal(savedPatch.theme, 'dark')
assert.equal(savedPatch.content_search, false)
assert.equal(savedPatch.semantic, false)
assert.deepEqual(changes, [['theme', 'dark'], ['content', false]])

// Status-only refreshes still reflect saved preferences, but never repeat
// the lists loaded from the initial snapshot.
await api.saveSavedSearch({ name: 'Work', query: 'minutes', kinds: ['pdf'] })
await api.saveUserCollection({ name: 'Trips', query: 'itinerary', kinds: ['pdf'] })
await api.saveSearchHistory({ query: 'minutes', kinds: ['pdf'], sort: 'recent', semantic: false })
const [opened] = (await api.recent(100)).filter(file => !file.offline)
await api.open(opened.path)
await api.setFavorite(opened.path, true)
const full = await api.snapshot()
const { saved_searches, user_collections, search_history, recent_files, favorites, ...settings } = full.config
assert.deepEqual(favorites, [opened.path])
assert.equal(recent_files.length, 1)
assert.equal(search_history.length, 1)
assert.equal(saved_searches.length, 1)
assert.equal(user_collections.length, 1)
for (const [key, value] of Object.entries(savedPatch)) assert.deepEqual(settings[key], value)
const refresh = await api.snapshot('settings')
assert.equal(savedRevision, 6)
assert.equal(refresh.settingsRevision, savedRevision)
assert.ok(!('search_history' in refresh.config))
assert.ok(!('recent_files' in refresh.config))
assert.ok(!('favorites' in refresh.config))
assert.deepEqual(refresh, { ...full, config: settings, settingsRevision: refresh.settingsRevision })
assert.deepEqual(await api.snapshot('settings', refresh.settingsRevision), { ...refresh, config: null })
assert.deepEqual(await api.snapshot(undefined, refresh.settingsRevision), full)
await api.saveSavedSearch(saved_searches[0])
await api.saveUserCollection(user_collections[0])
assert.equal((await api.snapshot('settings', refresh.settingsRevision)).config, null)
await assert.rejects(api.setOptions({ theme: 'unknown' }), error => error === 'invalid_theme')
assert.equal((await api.snapshot('settings', refresh.settingsRevision)).config, null)
const quick = await api.snapshot('quick', refresh.settingsRevision)
const { settingsRevision, ...withoutRevision } = full
assert.equal(settingsRevision, savedRevision)
assert.deepEqual(quick, { ...withoutRevision, config: {
  language: 'zh-TW', theme: 'dark', scope_needs_review: false, content_search: false, semantic: false,
} })
for (const key of ['roots', 'excluded_paths', 'excluded_names']) refresh.config[key].push('changed')
quick.config.language = 'en'
assert.deepEqual((await api.snapshot()).config, full.config)

await api.cancelScan()
assert.equal((await api.snapshot()).scanning, false)
await api.setOptions({ includeExternal: false })
assert.equal((await api.snapshot()).scanning, true)
const changed = await api.snapshot('settings', refresh.settingsRevision)
assert.notEqual(changed.settingsRevision, refresh.settingsRevision)
assert.equal(changed.config.include_external, false)
await api.cancelScan()

const beforePause = await api.snapshot('settings')
await api.setPaused(false)
const resumed = await api.snapshot('settings', beforePause.settingsRevision)
assert.equal(resumed.config.background_paused, false)
assert.notEqual(resumed.settingsRevision, beforePause.settingsRevision)
const { roots, excluded_paths, excluded_names, ...preferences } = resumed.config
const onlyPreferences = { ...resumed, config: preferences }
assert.deepEqual(await api.snapshot({ knownSettings: beforePause.settingsRevision }), onlyPreferences)
assert.deepEqual(await api.snapshot({ knownScope: resumed.settingsRevision }), onlyPreferences)
assert.deepEqual(await api.snapshot({ knownScope: resumed.settingsRevision + 1 }), resumed)
assert.deepEqual(await api.snapshot({ knownSettings: resumed.settingsRevision + 1 }), resumed)
assert.deepEqual(await api.snapshot({ knownSettings: resumed.settingsRevision }), { ...resumed, config: null })
assert.deepEqual(await api.snapshot({ since: resumed.settingsRevision }), { ...resumed, config: null })
assert.deepEqual(await api.snapshot({ listsSince: resumed.settingsRevision }), onlyPreferences)
assert.deepEqual(await api.snapshot({ since: beforePause.settingsRevision }), onlyPreferences)
for (const since of [-1, 0.5, resumed.settingsRevision + 1]) {
  assert.deepEqual(await api.snapshot({ since }), resumed)
  assert.deepEqual(await api.snapshot({ listsSince: since }), resumed)
}
await api.setPaused(true)

// A different preview tab can change a setting between local commands.
const beforeStorage = await api.snapshot()
onStorage({ key: 'lumen.preview.theme', newValue: 'light' })
const fromStorage = await api.snapshot('settings', beforeStorage.settingsRevision)
assert.equal(fromStorage.settingsRevision, beforeStorage.settingsRevision + 1)
assert.equal(fromStorage.config.theme, 'light')
assert.deepEqual((await api.snapshot({ knownScope: beforeStorage.settingsRevision })).config,
  { ...preferences, background_paused: true, theme: 'light' })
onStorage({ key: 'lumen.preview.theme', newValue: beforeStorage.config.theme })

const expected = await api.snapshot()
const { api: reopened } = await import('../app/ui/bridge.js?settings-reopen')
const roundTrip = await reopened.snapshot()
assert.deepEqual(roundTrip.config, expected.config)
assert.equal(roundTrip.hold, 'user')

storage.set('lumen.preview.scope_needs_review', 'true')
const { api: scopeReview } = await import('../app/ui/bridge.js?settings-scope-review')
assert.equal((await scopeReview.snapshot()).config.scope_needs_review, true)
assert.equal((await scopeReview.snapshot('quick')).config.scope_needs_review, true)
const guarded = await scopeReview.snapshot('settings')
assert.equal(guarded.config.scope_needs_review, true)
assert.equal((await scopeReview.snapshot('settings', guarded.settingsRevision)).config, null)
await assert.rejects(scopeReview.setOptions({ includeExternal: true }), error => error === 'scope_needs_review')
const { settingsRevision: recoveredRevision, ...recovered } = await scopeReview.setRoots(['/Users/lin/Recovered'], true)
assert.equal(recoveredRevision, guarded.settingsRevision + 1)
assert.equal(recovered.scope_needs_review, false)
const recoveredFull = (await scopeReview.snapshot('settings', guarded.settingsRevision)).config
assert.deepEqual((await scopeReview.snapshot({ knownScope: guarded.settingsRevision })).config, recoveredFull)
const { excluded_paths: oldPaths, excluded_names: oldNames, ...withRoots } = recoveredFull
assert.ok(oldPaths.length && oldNames.length)
const rootDelta = await scopeReview.snapshot({ since: guarded.settingsRevision })
assert.deepEqual(rootDelta.config, withRoots)
rootDelta.config.roots.push('/Local')
assert.deepEqual((await scopeReview.snapshot({ listsSince: guarded.settingsRevision })).config, withRoots)
for (const [key, value] of Object.entries(recovered)) assert.deepEqual(recoveredFull[key], value)
assert.equal(recovered.include_external, false)
assert.equal((await scopeReview.snapshot('quick')).config.scope_needs_review, false)
for (const change of [() => scopeReview.setExcluded([]), () => scopeReview.setExcludedNames(['*.tmp'])]) {
  const prior = await scopeReview.snapshot('settings')
  const { settingsRevision: changedScope } = await change()
  await scopeReview.setPaused(false)
  const latest = await scopeReview.snapshot('settings')
  assert.deepEqual(await scopeReview.snapshot({ knownScope: prior.settingsRevision }), latest)
  const reuse = await scopeReview.snapshot({ knownScope: changedScope })
  assert.equal(reuse.config.background_paused, false)
  for (const key of ['roots', 'excluded_paths', 'excluded_names']) assert.ok(!(key in reuse.config))
}
const afterLists = await scopeReview.snapshot('settings')
const { roots: currentRoots, ...exclusions } = afterLists.config
assert.deepEqual(exclusions.excluded_paths, [])
assert.deepEqual(exclusions.excluded_names, ['*.tmp'])
assert.deepEqual((await scopeReview.snapshot({ since: recoveredRevision })).config, exclusions)
assert.deepEqual(await scopeReview.snapshot({ listsSince: guarded.settingsRevision }), afterLists)
await scopeReview.setRoots(currentRoots)
await scopeReview.setExcluded([])
await scopeReview.setExcludedNames(['*.tmp'])
const repeated = await scopeReview.snapshot({ since: afterLists.settingsRevision })
for (const key of ['roots', 'excluded_paths', 'excluded_names']) assert.ok(!(key in repeated.config))

// Invalid local values keep safe defaults or the last independent setting.
storage.set('lumen.preview.theme', 'neon')
storage.set('lumen.language', 'missing')
storage.set('lumen.preview.hotkey', 'not a shortcut')
storage.set('lumen.preview.roots', '{bad json')
storage.set('lumen.preview.launch_at_login', 'maybe')
storage.set('lumen.preview.auto_update', 'maybe')
const { api: damaged } = await import('../app/ui/bridge.js?settings-damaged')
const damagedConfig = (await damaged.snapshot()).config
assert.equal(damagedConfig.language, 'en')
assert.equal(damagedConfig.theme, 'auto')
assert.equal(damagedConfig.hotkey, 'Alt+Space')
assert.equal(damagedConfig.launch_at_login, false)
assert.equal(damagedConfig.auto_update, false)
assert.deepEqual(damagedConfig.roots, ['/Users/lin'])
assert.equal(damagedConfig.content_search, false)

for (const language of Object.keys(translations)) {
  setLanguage(language)
  for (const key of ['settings_title', 'set_roots_p', 'set_skip_invalid', 'set_excl_p', 'set_shortcuts_p', 'set_privacy_p']) {
    assert.ok(T[key], `${language}.${key} must be translated`)
  }
}

let state = createUpdateState()
state = beginUpdateCheck(state, true)
assert.equal(state.phase, UPDATE_PHASE.CHECKING)
state = finishUpdateCheck(state, null)
assert.equal(state.phase, UPDATE_PHASE.CURRENT)
state = beginUpdateCheck(state)
state = finishUpdateCheck(state, { version: '0.9.3', current: '0.9.2', signed: true })
assert.equal(state.phase, UPDATE_PHASE.AVAILABLE)
const installing = beginUpdateInstall(state)
assert.equal(installing.phase, UPDATE_PHASE.INSTALLING)
assert.equal(finishUpdateInstall(installing).phase, UPDATE_PHASE.INSTALLED)
assert.equal(failUpdateInstall(installing, 'network').phase, UPDATE_PHASE.AVAILABLE)
assert.equal(dismissUpdate(state).phase, UPDATE_PHASE.DISMISSED)

state = beginUpdateCheck(state)
state = finishUpdateCheck(state, { version: '0.9.3', current: '0.9.2', signed: false })
assert.equal(state.phase, UPDATE_PHASE.UNSIGNED)
assert.equal(beginUpdateInstall(state).phase, UPDATE_PHASE.UNSIGNED)
state = finishUpdateCheck(beginUpdateCheck(state), { version: '0.9.3', current: '0.9.2' })
assert.equal(state.phase, UPDATE_PHASE.UNSIGNED)
assert.equal(beginUpdateInstall(state).phase, UPDATE_PHASE.UNSIGNED)
state = failUpdateCheck(beginUpdateCheck(state), 'network')
assert.equal(state.phase, UPDATE_PHASE.FAILED)

// A check result alone never invokes installation. The mock only exposes an
// installer for the explicit banner action, and this assertion guards that
// boundary in the simulation.
globalThis.location.hash = '#update'
let installed = false
const install = api.installUpdate
api.installUpdate = async () => { installed = true }
const checked = await api.checkUpdate()
assert.equal(checked.signed, true)
assert.equal(installed, false)
api.installUpdate = install
globalThis.location.hash = '#unsigned-update'
assert.equal((await api.checkUpdate()).signed, false)

const appSource = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
const nativeSource = readFileSync(new URL('../app/src-tauri/src/main.rs', import.meta.url), 'utf8')
// Exercise the main window's actual edit and refresh functions without DOM
// startup. Resolve each snapshot explicitly to control delivery order.
const begin = appSource.indexOf('let settingsEdits')
const end = appSource.indexOf('async function syncStatus()', begin)
assert.ok(begin >= 0 && end > begin)
const requests = [], taskEvents = []
const mainWindow = { ready: false }
const { edit, refreshStatus } = new Function('api', 'state', 'receiveTasks', 'setLive',
  appSource.slice(begin, end) + '\nreturn { edit: setSnapshotConfig, refreshStatus: refreshSnapshot }'
)({
  snapshot: (view, known) => new Promise(resolve => requests.push({ view, known, resolve })),
}, mainWindow, tasks => taskEvents.push(tasks), () => {})
function pending(known, scope) {
  const done = refreshStatus()
  const request = requests.shift()
  const expected = known !== undefined ? { since: known }
    : scope !== undefined ? { listsSince: scope } : mainWindow.ready ? 'settings' : undefined
  assert.deepEqual(request.view, expected)
  assert.equal(request.known, undefined)
  return (settingsRevision, config) => {
    request.resolve({ config, settingsRevision, tasks: settingsRevision })
    return done
  }
}
const boot = pending()
const slowBoot = pending()
await boot(0, initial.config)
mainWindow.ready = true
const inFlight = pending(0)
const beforeEdit = mainWindow.snapshot.config
edit({ settingsRevision: 1, language: 'zh' })
// A status notification can start another full request before startup
// completes. Its late reply must not undo the first user edit.
await slowBoot(0, beforeEdit)
assert.equal(mainWindow.snapshot.config.language, 'zh')
await inFlight(0, null)
assert.equal(beforeEdit.language, 'en')
assert.equal(mainWindow.snapshot.config.language, 'zh')
assert.equal(mainWindow.snapshot.config.roots, beforeEdit.roots)
assert.ok(!('settingsRevision' in mainWindow.snapshot.config))
const stale = pending(1)
edit({ settingsRevision: 2, theme: 'dark' })
edit({ settingsRevision: 1, language: 'en' })
await stale(1, beforeEdit)
assert.equal(mainWindow.snapshot.config.theme, 'dark')
assert.equal(mainWindow.snapshot.config.language, 'zh')
await pending(2)(2, null)

// Version 3 was missed. Neither a late reply nor the next consecutive
// patch proves that the other fields are up to date.
edit({ settingsRevision: 4, theme: 'light' })
edit({ settingsRevision: 3, theme: 'dark' })
edit({ settingsRevision: 5, hotkey: 'Ctrl+Space' })
assert.equal(mainWindow.snapshot.config.theme, 'light')
const older = pending(undefined, 2)
const restored = { ...mainWindow.snapshot.config, language: 'zh-TW' }
await pending(undefined, 2)(5, restored)
await older(4, beforeEdit)
assert.equal(mainWindow.snapshot.config, restored)
assert.deepEqual(taskEvents.slice(-2), [5, 4])
const eventRace = pending(5)
edit({ content_search: false })
await eventRace(5, null)
assert.equal(mainWindow.snapshot.config.content_search, false)
await pending(undefined, 5)(6, { ...preferences, content_search: false })
for (const key of ['roots', 'excluded_paths', 'excluded_names']) assert.equal(mainWindow.snapshot.config[key], restored[key])
await pending(6)(6, null)
assert.equal(mainWindow.snapshot.config.language, 'zh-TW')
assert.ok(!('saved_searches' in mainWindow.snapshot.config))
assert.ok(!('user_collections' in mainWindow.snapshot.config))
assert.ok(!('search_history' in mainWindow.snapshot.config))
assert.ok(!('recent_files' in mainWindow.snapshot.config))
assert.ok(!('favorites' in mainWindow.snapshot.config))

// A late preferences-only reply cannot overwrite an intervening list edit.
const late = pending(6)
edit({ settingsRevision: 7, excluded_names: ['*.log'] })
await late(6, { language: 'en' })
assert.deepEqual(mainWindow.snapshot.config.excluded_names, ['*.log'])
assert.equal(mainWindow.snapshot.config.language, 'zh-TW')
edit({ settingsRevision: 9, roots: ['/New'] })
const corrected = { ...restored, roots: ['/New'], excluded_names: ['*.tmp'], scope_needs_review: true }
await pending(undefined, 7)(9, corrected)
const { scope_needs_review, ...cleared } = preferences
await pending(9)(10, { ...cleared, background_paused: true })
assert.ok(!('scope_needs_review' in mainWindow.snapshot.config))
assert.equal(mainWindow.snapshot.config.roots, corrected.roots)
assert.equal(mainWindow.snapshot.config.excluded_names, corrected.excluded_names)
assert.equal(mainWindow.snapshot.config.background_paused, true)
await pending(10)(10, null)
// A skipped list edit followed by a scalar patch must recover every list
// from the full reply, even if the current arrays are non-empty.
edit({ settingsRevision: 12, theme: 'dark' })
const repaired = { ...cleared, theme: 'dark', roots: ['/Updated'], excluded_paths: [], excluded_names: [] }
await pending(undefined, 10)(12, repaired)
assert.equal(mainWindow.snapshot.config, repaired)
await pending(12)(12, null)

// A missed root edit and an empty exclusion list each replace only that
// list. A later response can cover multiple changes from the same base.
const fromTwelve = pending(12)
const changedRoots = { ...cleared, roots: ['/Moved'] }
await pending(12)(13, changedRoots)
assert.equal(mainWindow.snapshot.config.excluded_paths, repaired.excluded_paths)
assert.equal(mainWindow.snapshot.config.excluded_names, repaired.excluded_names)
await fromTwelve(12, { ...cleared, excluded_names: ['stale'] })
assert.equal(mainWindow.snapshot.config, changedRoots)
assert.deepEqual(mainWindow.snapshot.config.roots, ['/Moved'])
edit({ settingsRevision: 15, excluded_names: ['*.log'] })
const changedLists = { ...cleared, excluded_paths: ['/Moved/Skip'], excluded_names: ['*.log'] }
await pending(undefined, 13)(15, changedLists)
assert.equal(mainWindow.snapshot.config.roots, changedRoots.roots)
assert.deepEqual(mainWindow.snapshot.config.excluded_paths, ['/Moved/Skip'])
await pending(15)(16, { ...cleared, excluded_names: [] })
assert.deepEqual(mainWindow.snapshot.config.excluded_names, [])
assert.equal(mainWindow.snapshot.config.excluded_paths, changedLists.excluded_paths)
edit({ roots: ['/Unversioned'] })
await pending(undefined)(16, { ...changedLists, roots: ['/Moved'], excluded_names: [] })
assert.deepEqual(mainWindow.snapshot.config.roots, ['/Moved'])
await pending(16)(16, null)

assert.match(appSource, /pathList\(T\.set_roots,[\s\S]*true\)/)
assert.match(appSource, /set_skip_invalid/)
assert.match(appSource, /if \(RESERVED_HOTKEYS\.has\(acc\)\) \{ toast\(T\.set_hotkey_conflict\); return \}/)
assert.match(nativeSource, /return Err\("scope_empty"\.into\(\)\)/)
assert.match(nativeSource, /if let Err\(e\) = lumen_core::semantic::clear_vectors\(&state\.index\)/)
assert.match(nativeSource, /if !config\.semantic \{[\s\S]*lumen_core::semantic::clear_vectors\(&index\)\?;/)
assert.doesNotMatch(nativeSource, /let _ = lumen_core::semantic::clear_vectors/)
assert.match(appSource, /checkForUpdate\(manual = false\)/)
assert.match(appSource, /api\.installUpdate\(\)/)
const checkStart = appSource.indexOf('async function checkForUpdate')
const actionStart = appSource.indexOf('// ------------------------------------------------------------ actions ----', checkStart)
assert.ok(checkStart >= 0 && actionStart > checkStart)
assert.doesNotMatch(appSource.slice(checkStart, actionStart), /installUpdate/)
const rustSource = readFileSync(new URL('../app/src-tauri/src/main.rs', import.meta.url), 'utf8')
const scheduleStart = rustSource.indexOf('fn schedule_update_check')
const scheduleEnd = rustSource.indexOf('/// Content search and external drives', scheduleStart)
assert.ok(scheduleStart >= 0 && scheduleEnd > scheduleStart)
assert.doesNotMatch(rustSource.slice(scheduleStart, scheduleEnd), /install_update|download_and_install/)

// Tauri receives an omitted view at boot and a named view for each refresh.
const calls = []
window.__TAURI__ = {
  core: { invoke: async (command, args) => calls.push([command, JSON.parse(JSON.stringify(args ?? {}))]) },
  event: { listen: async () => {} },
}
const { api: native } = await import('../app/ui/bridge.js?native-settings')
await native.snapshot()
await native.snapshot('settings')
await native.snapshot('quick')
await native.snapshot('settings', 0)
await native.snapshot({ knownScope: 0 })
await native.snapshot({ knownSettings: 2 })
await native.snapshot({ since: 0 })
await native.snapshot({ listsSince: 3 })
assert.deepEqual(calls, [
  ['snapshot', {}], ['snapshot', { view: 'settings' }], ['snapshot', { view: 'quick' }],
  ['snapshot', { view: 'settings', knownSettings: 0 }],
  ['snapshot', { view: { knownScope: 0 } }],
  ['snapshot', { view: { knownSettings: 2 } }],
  ['snapshot', { view: { since: 0 } }],
  ['snapshot', { view: { listsSince: 3 } }],
])
console.log('Settings snapshots, persistence, corruption fallback, immediate events, update states and check/install boundary OK')
