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

globalThis.window = {}
globalThis.location = { hash: '' }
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

const changes = []
await api.on('app://theme', value => changes.push(['theme', value]))
await api.on('app://content-search', value => changes.push(['content', value]))
await api.setRoots(['/Users/lin/Documents/Work'], true)
await api.setExcluded(['/Users/lin/Documents/Work/Private'])
await api.setExcludedNames(['*.log', 'Cache'])
await api.setHotkey('Ctrl+Space')
await api.setPaused(true)
const saved = await api.setOptions({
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
assert.equal(saved.language, 'zh-TW')
assert.equal(saved.theme, 'dark')
assert.equal(saved.hotkey, 'Ctrl+Space')
assert.equal(saved.content_search, false)
assert.equal(saved.semantic, false)
assert.deepEqual(changes, [['theme', 'dark'], ['content', false]])

const expected = await api.snapshot()
const { api: reopened } = await import('../app/ui/bridge.js?settings-reopen')
const roundTrip = await reopened.snapshot()
assert.deepEqual(roundTrip.config, expected.config)
assert.equal(roundTrip.hold, 'user')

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
console.log('Settings persistence, corruption fallback, immediate events, update states and check/install boundary OK')
