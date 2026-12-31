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
    return { format: 'module', shortCircuit: true, source: source.slice(0, end) + '\nexport { api, refreshSnapshot, state }' }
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
const { saved_searches, user_collections, search_history, recent_files, ...bootConfig } = ui.state.snapshot.config
ui.state.snapshot.config = bootConfig
ui.state.ready = true
replies[1](snapshot())
await late
for (const key of ['saved_searches', 'user_collections', 'search_history', 'recent_files'])
  assert.equal(key in ui.state.snapshot.config, false, `${key} must stay out of the ready main-window config`)
assert.equal(ui.state.snapshot.config.language, 'en')
console.log('Startup snapshot race OK — two boot requests, no edits, late full response keeps dedicated lists detached')
