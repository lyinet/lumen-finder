// Synthetic startup race. Two boot snapshots overlap, boot removes the
// dedicated lists, and the late full reply must not put them back in settings.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
const node = () => ({
  hidden: false, textContent: '', disabled: false, title: '', style: {},
  classList: { add() {}, remove() {}, toggle() {} },
  setAttribute() {}, querySelector: () => node(), querySelectorAll: () => [],
  addEventListener() {}, append() {}, focus() {},
})
globalThis.document = {
  body: { classList: { add() {} } }, documentElement: {},
  querySelector: () => node(), getElementById: () => node(),
  createElement: () => ({ innerHTML: '', content: { firstElementChild: node() } }),
}
globalThis.localStorage = { getItem: () => null, setItem() {} }

const appUrl = new URL('../app/ui/app.js', import.meta.url)
const hooks = registerHooks({
  load(url, context, next) {
    if (url !== appUrl.href) return next(url, context)
    const source = readFileSync(appUrl, 'utf8')
    const end = source.indexOf('\nstartupFrame()')
    assert.ok(end > 0)
    return { format: 'module', shortCircuit: true, source: source.slice(0, end) + '\nexport { api, initializeFileLists, refreshSnapshot, savedFiles, state }' }
  },
})
const ui = await import(appUrl).finally(() => hooks.deregister())
const idle = () => ({ id: 0, status: 'idle', progress: null, report: null })
const fullConfig = {
  language: 'en', theme: 'auto', content_search: true, semantic: true,
  roots: ['/synthetic/root'], excluded_paths: [], excluded_names: [],
  saved_searches: [{ id: 's1', name: 'Synthetic', query: 'invoice', kinds: ['pdf'], sort: 'recent', semantic: false }],
  user_collections: [{ id: 'c1', name: 'Synthetic collection', query: 'notes', kinds: ['document'], sort: 'name', semantic: false }],
  search_history: [{ query: 'invoice', kinds: ['pdf'], sort: 'recent', semantic: false }],
  favorites: ['/synthetic/pinned.pdf'],
  favorite_groups: [{ name: 'Example', paths: ['/synthetic/pinned.pdf'] }],
  file_collections: [{ id: 'r1', name: 'Large documents', kind: 'document', modified: 'all', size: 'large',
    group: 'Example', query: '', favorites: true }],
  recent_files: [{ path: '/synthetic/report.pdf', openCount: 1, lastOpened: 100 }],
}
const snapshot = () => ({ config: structuredClone(fullConfig), settingsRevision: 0, home: '/synthetic', hold: null,
  tasks: { revision: 1, stopped: false, scan: idle(), content: idle(), semantic: idle() } })
const replies = []
ui.api.snapshot = () => new Promise(resolve => replies.push(resolve))
ui.state.ready = false
ui.state.snapshot = null
const first = ui.refreshSnapshot()
const late = ui.refreshSnapshot()
assert.equal(replies.length, 2, 'boot must have two overlapping snapshot requests')
replies[0](snapshot())
await first
ui.initializeFileLists()
assert.deepEqual(ui.savedFiles.rules, fullConfig.file_collections)
assert.deepEqual(ui.state.favoriteGroups, fullConfig.favorite_groups)
assert.deepEqual([...ui.state.favorites], fullConfig.favorites)
assert.deepEqual(ui.state.searchHistory, fullConfig.search_history)
assert.ok(!('favorites' in ui.state.snapshot.config))
assert.ok(!('favorite_groups' in ui.state.snapshot.config))
ui.state.ready = true
const outdated = snapshot()
outdated.config.favorites = ['/synthetic/outdated.pdf']
outdated.config.favorite_groups = []
outdated.config.file_collections = []
replies[1](outdated)
await late
for (const key of ['saved_searches', 'user_collections', 'search_history', 'recent_files', 'favorites', 'favorite_groups', 'file_collections'])
  assert.equal(key in ui.state.snapshot.config, false, `${key} must stay out of the ready main-window config`)
assert.equal(ui.state.snapshot.config.language, 'en')
assert.deepEqual(ui.savedFiles.rules, fullConfig.file_collections)
assert.deepEqual(ui.state.favoriteGroups, fullConfig.favorite_groups)
assert.deepEqual([...ui.state.favorites], fullConfig.favorites)
console.log('Startup snapshot race OK — two boot requests, no edits, late full response keeps dedicated lists detached')
