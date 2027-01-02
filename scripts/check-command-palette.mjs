// Run the main window commands and preview bridge against a small in-memory
// DOM and local store. Only the destination views and native boot are omitted.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { setLanguage, T } from '../app/ui/i18n.js'

let mainKey, dialog, blocked = false
// Give the action and subsequent search distinct times even on a fast host.
let now = 1_750_000_000_000
Date.now = () => ++now
const storage = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
globalThis.addEventListener = (name, fn) => { if (name === 'keydown') mainKey ??= fn }

class Element {
  constructor(id = '') { this.id = id }
  children = []
  dataset = {}
  value = ''
  attrs = new Map()
  parts = new Map()
  isConnected = true
  classList = { add() {}, remove() {}, toggle() {} }
  setAttribute(k, v) { this.attrs.set(k, v) }
  removeAttribute(k) { this.attrs.delete(k) }
  addEventListener(k, fn) { this[k] = fn }
  removeEventListener(k) { delete this[k] }
  closest(selector) { return selector === '[data-option]' ? this : null }
  contains(node) { return this.children.includes(node) }
  focus() { if (this.isConnected) document.activeElement = this }
  select() { this.focus() }
  scrollIntoView() { this.scrolled = true }
  append(node) { this.children.push(node) }
  remove() {
    for (const part of this.parts.values()) part.isConnected = false
    this.isConnected = false
    if (dialog === this) dialog = null
  }
  querySelector(selector) { return this.parts.get(selector) ?? null }
  querySelectorAll(selector) {
    if (selector.startsWith('button:not')) return [this.querySelector('#command-close'), this.querySelector('#command-input')]
    return []
  }
  set innerHTML(html) {
    this.markup = html
    this.children = []
    if (this.id !== 'command-options') return
    for (const [, id, index, title] of html.matchAll(/role="option" id="([^"]+)"[^>]*data-option="(\d+)"[^>]*>\s*<span[^>]*><b>(.*?)<\/b>/gs)) {
      const option = new Element(id)
      option.dataset.option = index
      option.title = title
      this.append(option)
    }
  }
}
const at = id => new Element(id)
const entry = new URL('../app/ui/app.js', import.meta.url)
const shell = readFileSync(new URL('index.html', entry), 'utf8')
assert.match(shell, /<button id="command-open"[^>]*aria-keyshortcuts="Meta\+Shift\+P Control\+Shift\+P"/)
const button = at('command-open'), stage = { hidden: true }, search = at('q')
button.parts.set('span', at('label'))
const main = new Map([['#command-open', button], ['#nav', at('nav')], ['#q', search], ['#view', at('view')]])
globalThis.document = {
  activeElement: search, documentElement: {},
  body: { classList: { add() {} }, append(node) { assert.ok(!dialog); dialog = node } },
  getElementById: id => id === 'stage' ? stage : main.get('#' + id),
  querySelector: selector => selector.includes('aria-modal') ? blocked || dialog : main.get(selector) ?? null,
  createElement: () => ({
    set innerHTML(html) {
      const root = new Element()
      root.markup = html
      for (const [, id] of html.matchAll(/ id="(command-[^"]+)"/g)) root.parts.set('#' + id, at(id))
      this.content = { firstElementChild: root }
    },
  }),
}
const hooks = registerHooks({
  load(url, context, next) {
    if (url !== entry.href) return next(url, context)
    const src = readFileSync(entry, 'utf8'), end = src.indexOf('\nstartupFrame()')
    assert.ok(end > 0)
    return { format: 'module', shortCircuit: true, source: src.slice(0, end) + `
      export { api, presets, state, renderNav, render }
      export const visits = [], notices = []
      for (const id of Object.keys(VIEWS)) VIEWS[id] = () => { visits.push(id) }
      toast = message => notices.push(message)
    ` }
  },
})
const ui = await import(entry).finally(() => hooks.deregister())
const { api, presets, state } = ui
state.snapshot = await presets.initialize(api.snapshot())
state.ready = true
ui.renderNav()
const control = key => dialog.querySelector('#command-' + key)
const options = () => control('options').children
const selected = () => options().find(row => row.attrs.get('aria-selected') === 'true')
function type(value) {
  control('input').value = value
  control('input').oninput()
}
function event(key, extra) {
  return { key, target: document.activeElement, preventDefault() { this.defaultPrevented = true }, stopPropagation() {}, ...extra }
}
function globalKey(key = 'P', extra = {}) {
  const e = event(key, { metaKey: true, shiftKey: true, ...extra })
  mainKey(e)
  return !!e.defaultPrevented
}
async function press(key, extra = {}) {
  const root = dialog, e = event(key, extra)
  const result = control('input').onkeydown(e)
  root.keydown?.(e)
  await result
  return !!e.defaultPrevented
}

// Shortcut ownership, startup and modal conflicts, focus and empty state.
stage.hidden = false
assert.equal(globalKey(), false)
stage.hidden = true
blocked = true
assert.equal(globalKey(), false)
button.onclick()
assert.ok(!dialog)
blocked = false
for (const extra of [{ repeat: true }, { isComposing: true }, { target: { closest: () => true } }]) {
  assert.equal(globalKey('P', extra), false)
}
assert.equal(globalKey(), true)
assert.equal(document.activeElement, control('input'))
assert.equal(control('status').textContent, T.command_no_saved)
assert.match(dialog.markup, /role="combobox"/)
assert.match(dialog.markup, /role="listbox"/)
assert.equal(selected().title, T.nav_search)
await press('ArrowUp')
assert.equal(selected(), options().at(-1))
await press('ArrowDown')
assert.equal(selected(), options()[0])
assert.equal(control('input').attrs.get('aria-activedescendant'), selected().id)
assert.ok(selected().scrolled)
await press('Enter', { repeat: true })
await press('Enter', { isComposing: true })
await press('ArrowDown', { isComposing: true })
assert.equal(selected(), options()[0])
await press('Escape', { isComposing: true })
assert.ok(dialog)
type('zzzzzzz')
assert.match(control('status').textContent, /No matches/)
assert.equal(control('input').attrs.has('aria-activedescendant'), false)
await press('ArrowDown')
await press('Enter')
assert.equal(ui.visits.length, 0)
await press('Escape')
assert.ok(!dialog)
assert.equal(document.activeElement, search)

// Dispatch the actual navigation handler, then reuse its recent position.
button.onclick()
type('stgs')
assert.equal(selected().title, T.nav_settings)
await press('Enter')
assert.equal(state.view, 'settings')
assert.deepEqual(ui.visits, ['settings'])
assert.equal(globalKey('p', { metaKey: false, ctrlKey: true }), true)
assert.equal(selected().title, T.nav_settings)
control('close').onclick()
assert.ok(!dialog)

// A click runs a saved search through the real in-memory preview bridge.
const rule = { id: 'settings', name: 'Travel <book>&', query: 'summer trip', kinds: ['pdf'], sort: 'largest' }
await presets.saved(api.saveSavedSearch(rule))
button.onclick()
type('trvl smr')
assert.equal(options().length, 1)
assert.equal(selected().title, 'Travel &lt;book&gt;&amp;')
assert.ok(control('options').markup.includes('summer trip'))
assert.ok(!control('options').markup.includes('<book>'))
await control('options').onclick({ target: selected() })
assert.equal(state.view, 'search')
assert.equal(state.query, rule.query)
assert.deepEqual([...state.kinds], rule.kinds)
assert.equal(state.sort, 'largest')
assert.equal((await api.savedSearches())[0].useCount, 1)
assert.ok(!storage.get('lumen.command-actions.v1').includes('summer'))
assert.deepEqual(ui.notices, [])
button.onclick()
assert.equal(selected().title, 'Travel &lt;book&gt;&amp;')
await press('Enter')
assert.equal((await api.savedSearches())[0].useCount, 2)
assert.equal(ui.visits.length, 3)

// The active preset survives a usage-only reorder. A changed rule requires
// a new selection, including after a second notification for the same edit.
button.onclick()
await presets.saved(api.recordSavedSearchUse(state.savedSearches[0]))
assert.equal(selected().title, 'Travel &lt;book&gt;&amp;')
await presets.saved(api.saveSavedSearch({ ...rule, query: 'winter' }))
assert.equal(control('status').textContent, T.command_changed)
assert.equal(selected(), undefined)
await presets.refresh({ kind: 'saved_searches' })
await press('Enter')
assert.ok(dialog, 'duplicate notifications must not auto-select a replacement')
assert.equal(ui.visits.length, 3)
await press('ArrowDown')
assert.equal(control('status').textContent, '')
assert.equal(selected().title, 'Travel &lt;book&gt;&amp;')
await press('Enter')
assert.equal(state.query, 'winter')
assert.equal((await api.savedSearches())[0].useCount, 4)

// Late mutation between drawing and activation, before the event arrives.
button.onclick()
const latest = state.savedSearches[0]
state.savedSearches = [latest, { ...latest }]
await press('Enter')
assert.ok(control('status').textContent.includes(T.command_skipped(2)))
assert.equal(selected(), undefined)
assert.equal(ui.visits.length, 4)
dialog.onclick({ target: dialog })
assert.equal(document.activeElement, button)
await presets.refresh({ kind: 'saved_searches' })
button.onclick()
// Removing the sole filtered match leaves nothing to select. Keep the
// conflict guard but also show how to get out of the empty result list.
type('trvl')
assert.equal(options().length, 1)
await presets.saved(api.deleteSavedSearch(latest.id, latest))
assert.equal(options().length, 0)
assert.ok(control('status').textContent.includes(T.command_changed))
assert.ok(control('status').textContent.includes(T.command_empty),
  'deleting the last filtered match must show the no-match recovery hint')
assert.equal(control('input').attrs.has('aria-activedescendant'), false)
await press('ArrowDown')
await press('Enter')
assert.ok(dialog)
assert.equal(ui.visits.length, 4)
type('stgs')
assert.equal(selected().title, T.nav_settings)
assert.equal(control('status').textContent, T.command_no_saved)
ui.render()
assert.ok(!dialog)
for (const locale of ['zh', 'zh-TW', 'en']) {
  setLanguage(locale)
  ui.renderNav()
  assert.equal(button.querySelector('span').textContent, T.command_open)
  button.onclick()
  assert.ok(dialog.markup.includes(T.command_title))
  assert.ok(dialog.markup.includes(T.command_help))
  type(locale === 'en' ? 'stgs' : T.nav_settings)
  assert.equal(selected().title, T.nav_settings)
  await press('Escape')
}
assert.equal(globalKey('k', { shiftKey: false }), true)
assert.equal(document.activeElement, search)
assert.ok(!dialog)
console.log('Command palette OK — main sidebar, navigation, preview bridge, focus, conflicts, live usage and locales')
