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
globalThis.addEventListener = () => {}
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}

const { api } = await import('../app/ui/bridge.js?settings')
const initial = await api.snapshot()
assert.equal(initial.config.language, 'en')
assert.equal(initial.config.theme, 'auto')
assert.equal(initial.config.hotkey, 'Alt+Space')
assert.equal(initial.config.scope_needs_review, false)

const changes = []
await api.on('app://theme', value => changes.push(['theme', value]))
await api.on('app://content-search', value => changes.push(['content', value]))
const rootsPatch = await api.setRoots(['/Users/lin/Documents/Work'], true)
assert.deepEqual(Object.keys(rootsPatch).sort(), [
  'include_cloud_storage', 'include_external', 'include_icloud', 'roots', 'scope_needs_review',
].sort())
assert.deepEqual((await api.snapshot()).config.roots, ['/Users/lin/Documents/Work'])
await assert.rejects(api.setRoots([], true), error => error === 'invalid_scope')
await assert.rejects(api.setRoots(['/Users/lin/../unsafe'], true), error => error === 'invalid_scope')
assert.deepEqual(await api.setExcluded(['/Users/lin/Documents/Work/Private']), {
  excluded_paths: ['/Users/lin/Documents/Work/Private'],
})
assert.deepEqual(await api.setExcludedNames(['*.log', 'Cache', '.git']), {
  excluded_names: ['*.log', 'Cache', '.git'],
})
assert.deepEqual((await api.snapshot()).config.excluded_names, ['*.log', 'Cache', '.git'])
await assert.rejects(api.setExcludedNames(['/Private']), error => error === 'invalid_exclusion')
await assert.rejects(api.setOptions({ language: 'missing' }), error => error === 'invalid_language')
await assert.rejects(api.setPaused('yes'), error => error === 'invalid_option')
await api.setHotkey('Ctrl+Space')
await assert.rejects(api.setHotkey('Ctrl+'), error => error === 'invalid')
await assert.rejects(api.setHotkey('Cmd+Space'), error => error === 'taken')
assert.equal((await api.snapshot()).config.hotkey, 'Ctrl+Space')
await api.setPaused(true)
const savedPatch = await api.setOptions({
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
// the lists that presets.initialize loads from the initial snapshot.
await api.saveSavedSearch({ name: 'Work', query: 'minutes', kinds: ['pdf'] })
await api.saveUserCollection({ name: 'Trips', query: 'itinerary', kinds: ['pdf'] })
const full = await api.snapshot()
const { saved_searches, user_collections, ...settings } = full.config
assert.equal(saved_searches.length, 1)
assert.equal(user_collections.length, 1)
for (const [key, value] of Object.entries(savedPatch)) assert.deepEqual(settings[key], value)
const refresh = await api.snapshot('settings')
assert.ok(Number.isSafeInteger(refresh.settingsRevision))
assert.deepEqual(refresh, { ...full, config: settings, settingsRevision: refresh.settingsRevision })
assert.deepEqual(await api.snapshot('settings', refresh.settingsRevision), { ...refresh, config: null })
assert.deepEqual(await api.snapshot(undefined, refresh.settingsRevision), full)
await api.saveSavedSearch(saved_searches[0])
await api.saveUserCollection(user_collections[0])
assert.equal((await api.snapshot('settings', refresh.settingsRevision)).config, null)
await assert.rejects(api.setOptions({ theme: 'unknown' }), error => error === 'invalid_theme')
assert.equal((await api.snapshot('settings', refresh.settingsRevision)).config, null)
const quick = await api.snapshot('quick', refresh.settingsRevision)
assert.deepEqual(quick, { ...full, config: {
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
await api.setPaused(true)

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
const recovered = await scopeReview.setRoots(['/Users/lin/Recovered'], true)
assert.equal(recovered.scope_needs_review, false)
const recoveredFull = (await scopeReview.snapshot('settings', guarded.settingsRevision)).config
for (const [key, value] of Object.entries(recovered)) assert.deepEqual(recoveredFull[key], value)
assert.equal(recovered.include_external, false)
assert.equal((await scopeReview.snapshot('quick')).config.scope_needs_review, false)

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
assert.deepEqual(calls, [
  ['snapshot', {}], ['snapshot', { view: 'settings' }], ['snapshot', { view: 'quick' }],
  ['snapshot', { view: 'settings', knownSettings: 0 }],
])
console.log('Settings snapshots, persistence, corruption fallback, immediate events, update states and check/install boundary OK')
