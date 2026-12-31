// Node 24, no WebView, real files, pasteboard or external processes.
// Run the panel's startup, listeners and native bridge against isolated doubles.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as settle } from 'node:timers/promises'
import { translations } from '../app/ui/i18n.js'

const ids = new Map(), el = id => ids.get(id)
class Element {
  attrs = new Map()
  children = []
  listeners = {}
  classList = { add() {}, remove() {} }
  value = ''
  get ownerDocument() { return document }
  setAttribute(key, value) { this.attrs.set(key, String(value)) }
  getAttribute(key) { return this.attrs.get(key) ?? null }
  removeAttribute(key) { this.attrs.delete(key) }
  addEventListener(type, fn) { this.listeners[type] = fn }
  focus() { document.activeElement = this }
  select() { this.selectionStart = 0; this.selectionEnd = this.value.length }
  contains(item) { return item === this || this.children.includes(item) }
  closest(selector) {
    if (selector === '.qr') return this.dataset.i != null ? this : null
    if (selector === '[data-action]') return this.dataset.action ? this : null
    return this.button && selector.includes('button') ? this : null
  }
  get offsetHeight() { return el('qactions').hidden ? 160 : 200 }
  // The Quick panel scales in from 97%. Its native window must fit the final layout.
  getBoundingClientRect() { return { height: this.offsetHeight * 0.97 } }
  // Only model the IDs, row indices and menu buttons the real handlers use.
  set innerHTML(html) {
    this.html = html
    // Replacing a focused child leaves focus on the document in a WebView.
    if (this.children.includes(globalThis.document?.activeElement)) document.activeElement = document.body
    for (const item of this.children) if (item.id) ids.delete(item.id)
    this.children = []
    for (const [tag] of html.matchAll(/<(?:div|button|span|input)\b[^>]*>/g)) {
      const attr = key => tag.match(new RegExp(' ' + key + '="([^"]*)"'))?.[1]
      const id = attr('id'), action = attr('data-action')
      if (!id && !action) continue
      const item = new Element()
      item.id = id
      item.dataset = { action, i: attr('data-i') }
      item.hidden = tag.includes(' hidden')
      item.button = tag.startsWith('<button')
      item.setAttribute('aria-keyshortcuts', attr('aria-keyshortcuts'))
      this.children.push(item)
      if (id) ids.set(id, item)
    }
  }
}
const root = new Element()
root.innerHTML = readFileSync(new URL('../app/ui/quick.html', import.meta.url), 'utf8')
globalThis.document = {
  body: root, documentElement: { dataset: {} },
  getElementById: el, querySelector: selector => el(selector.slice(1)),
}
const q = el('qq'), menu = el('qactions'), list = el('ql'), status = el('qstatus')
const handlers = {}, events = {}, calls = [], sizes = []
const files = ['One.pdf', '合同 & <draft> "2".pdf', '外接.pdf'].map((name, i) => {
  const parent = i === 2 ? '/Volumes/Test' : '/Fixture'
  return { name, parent, path: parent + '/' + name, kind: 'pdf', mtime: 1, size: 42, offline: i === 2 }
})
let hits = files, failure, pause, pendingSearch
async function invoke(cmd, args) {
  if (cmd === 'snapshot') return { config: {}, status: { files: 3 }, home: '/Fixture' }
  if (cmd === 'recent') return hits
  if (cmd === 'search') return pendingSearch?.promise ?? { hits, total: hits.length, took_us: 1000 }
  if (cmd === 'quick_resize') { sizes.push(args.height); return }
  calls.push([cmd, args?.path ?? args?.query])
  if (failure) throw failure
  if (pause) return pause.promise
}
globalThis.window = { __TAURI__: {
  core: { invoke }, event: { listen: async (name, fn) => { events[name] = fn } },
} }
globalThis.location = { hash: '' }
globalThis.addEventListener = (type, fn) => { handlers[type] = fn }
globalThis.getSelection = () => ''
Object.defineProperty(globalThis, 'navigator', { value: {
  language: 'zh-TW', clipboard: { writeText: path => invoke('copy', { path }) },
} })
const emit = (event, payload) => events[event]({ payload })
const key = (key, extra = {}) => {
  const e = { key, target: document.activeElement, isTrusted: true,
    preventDefault() { this.defaultPrevented = true }, ...extra }
  e.target.listeners.keydown?.(e)
  handlers.keydown(e)
  return !!e.defaultPrevented
}
const cmd = letter => key(letter, { metaKey: true })
const row = i => el('quick-result-' + i)
const toggle = () => el('qaction-toggle')
const active = () => document.activeElement.dataset.action
const check = async (...expected) => {
  await settle()
  assert.deepEqual(calls.splice(0), expected)
}
const path = files[1].path, hide = ['quick_hide', undefined]
await import('../app/ui/quick.js')
await settle()
assert.equal(document.documentElement.lang, 'en')
assert.equal(document.activeElement, q)
assert.match(el('qfoot').html, /Actions/)
assert.equal(key('k', { metaKey: true, isComposing: true }), false)
assert.equal(key('Enter', { defaultPrevented: true }), true)
key('Enter', { repeat: true })
await check()

// Recent files use exactly the same commands as regular search results.
key('ArrowDown')
assert.equal(q.getAttribute('aria-activedescendant'), row(1).id)
key('Enter')
await check(['open_path', path], hide)
cmd('Enter')
await check(['reveal', path], hide)
cmd('Y')
await check(['quick_look', path])
cmd('c')
await check(['copy', path])
assert.equal(status.textContent, translations.en.copied)
list.listeners.mousemove({ target: row(0) })
assert.ok(document.activeElement === q, 'hover must not steal the search caret')

emit('app://query', '  draft  ')
await settle()
key('ArrowDown')
q.select()
assert.equal(cmd('c'), false)
q.selectionStart = q.selectionEnd
assert.equal(key(' '), false)
key(' ', { shiftKey: true })
await check(['quick_look', path])
cmd('o')
await check(['show_in_main', 'draft'])

// Every locale redraws the trigger and all four labels, including after a live switch.
for (const [locale, t] of Object.entries(translations)) {
  emit('app://language', locale)
  assert.ok(el('qfoot').html.includes(t.quick_actions))
  assert.ok(cmd('k'))
  assert.equal(menu.hidden, false)
  assert.equal(toggle().getAttribute('aria-expanded'), 'true')
  assert.equal(menu.getAttribute('aria-label'), t.aria_menu + ' · ' + files[1].name)
  assert.ok(!menu.html.includes('<draft>'))
  for (const label of [t.menu_open, t.menu_reveal, t.menu_copy, t.menu_ql]) assert.ok(menu.html.includes(label))
  assert.deepEqual(menu.children.map(b => b.getAttribute('aria-keyshortcuts')), ['Enter', 'Meta+Enter', 'Meta+c', 'Meta+y'])
  assert.equal(active(), 'open')
  key('ArrowLeft'); assert.equal(active(), 'preview')
  key('ArrowDown'); assert.equal(active(), 'open')
  key('End'); key('ArrowUp'); assert.equal(active(), 'copy')
  key('Home'); key('ArrowRight'); assert.equal(active(), 'reveal')
  key('Escape')
  key('Escape', { repeat: true })
  assert.equal(q.value, '  draft  ')
  assert.equal(document.activeElement, q)
  assert.equal(toggle().getAttribute('aria-expanded'), 'false')
  assert.deepEqual(sizes.slice(-2), [200, 160])
}
emit('app://language', 'en')
for (const [i, command] of ['open_path', 'reveal', 'copy', 'quick_look'].entries()) {
  cmd('k')
  list.listeners.mousemove({ target: row(0) })
  for (let j = 0; j < i; j++) key('ArrowDown')
  key(i % 2 ? ' ' : 'Enter')
  assert.ok(menu.hidden)
  await check([command, path], ...i < 2 ? [hide] : [])
}

// A held menu key repeats on the restored control. It must not type into
// the query, click Actions again or reopen the menu that was just closed.
cmd('k')
key('End')
key(' ')
assert.equal(document.activeElement, q)
const stoppedSpace = key(' ', { repeat: true })
await check(['quick_look', path])
assert.equal(key(' '), false)
assert.equal(key(' ', { repeat: true }), false)
toggle().focus()
cmd('k')
key('End')
key('Enter')
assert.equal(document.activeElement, toggle())
const stoppedEnter = key('Enter', { repeat: true })
await check(['quick_look', path])
cmd('k')
cmd('k')
assert.ok(key('k', { metaKey: true, repeat: true }))
assert.deepEqual({ stoppedSpace, stoppedEnter, closed: menu.hidden },
  { stoppedSpace: true, stoppedEnter: true, closed: true })

row(1).focus()
key('F10', { shiftKey: true })
assert.equal(active(), 'open')
assert.equal(key('Tab'), false)
assert.equal(document.activeElement, row(1))
key('ContextMenu')
cmd('k')
assert.ok(menu.hidden)
toggle().listeners.click()
key('Escape')
assert.equal(document.activeElement, toggle())
key('ArrowUp')
assert.equal(active(), 'preview')
handlers.pointerdown({ target: q })
assert.ok(menu.hidden)
q.focus()
list.listeners.contextmenu({ target: row(2), preventDefault() {} })
menu.listeners.click({ target: menu.children[2] })
await check(['copy', files[2].path])
assert.equal(document.activeElement, row(2))
key('Enter'); cmd('Enter')
assert.equal(status.textContent, translations.en.offline_action)
key(' ')
assert.equal(status.textContent, translations.en.offline_preview)
await check()

// After a context action, the focused row must still match the next command.
list.listeners.mousemove({ target: row(1) })
assert.equal(q.getAttribute('aria-activedescendant'), row(1).id)
assert.ok(document.activeElement === row(1), 'hover left keyboard focus on the previous file')
cmd('k')
key('Escape')
assert.ok(document.activeElement === row(1))
cmd('c')
await check(['copy', path])
key('ArrowDown')

// Failures stay local. A retry uses the same row. Older completions cannot
// hide a new panel, display the wrong error or change a newer selection.
key('ArrowUp')
failure = 'denied'
cmd('c')
await check(['copy', path])
assert.equal(status.textContent, translations.en.action_error)
cmd('y')
await check(['quick_look', path])
assert.equal(el('qerror').hidden, false)
el('quick-preview-retry').focus()
el('quick-preview-retry').listeners.click()
await check(['quick_look', path])
assert.ok(document.activeElement === el('quick-preview-retry'), 'a failed retry must keep keyboard focus')
failure = null
el('quick-preview-retry').listeners.click()
await check(['quick_look', path])
assert.ok(el('qerror').hidden)
assert.equal(document.activeElement, q)

// A drive may disconnect after the result was indexed. The new reason
// replaces the old preview failure, including its focused retry button.
failure = 'preview_unavailable'
cmd('y')
await check(['quick_look', path])
el('quick-preview-retry').focus()
failure = 'offline'
el('quick-preview-retry').listeners.click()
await check(['quick_look', path])
assert.equal(status.textContent, translations.en.offline_preview)
assert.ok(el('qerror').hidden, 'offline retry left a stale Quick Look error')
assert.equal(document.activeElement, q)
cmd('Enter')
await check(['reveal', path])
assert.equal(status.textContent, translations.en.offline_action)
failure = null
cmd('c')
await check(['copy', path])
assert.equal(status.textContent, translations.en.copied)

pause = Promise.withResolvers()
cmd('y'); key('ArrowUp')
pause.reject('preview_unavailable')
await check(['quick_look', path])
assert.ok(el('qerror').hidden)
key('ArrowDown')
pause = Promise.withResolvers()
key('Enter')
emit('quick://show')
pause.resolve()
await check(['open_path', path])
pause = null
failure = 'moved'
cmd('Enter')
await check(['reveal', files[0].path])
assert.equal(status.textContent, translations.en.moved)

// A moved file refreshes the list and replaces both possible menu origins.
list.listeners.contextmenu({ target: row(0), preventDefault() {} })
hits = files.slice(1)
cmd('Enter')
await check(['reveal', files[0].path])
assert.equal(status.textContent, translations.en.moved)
assert.ok(document.activeElement === q, 'moved file refresh lost focus from the result row')
toggle().focus()
cmd('k')
hits = files.slice(2)
key('Enter')
await check(['open_path', path])
assert.equal(status.textContent, translations.en.moved)
assert.ok(document.activeElement === q, 'moved file refresh lost focus from the Actions button')
failure = null
hits = files

// An unsuccessful refresh hides the footer. Retrying replaces the alert.
toggle().focus()
pendingSearch = Promise.withResolvers()
emit('app://query', 'draft')
pendingSearch.reject('unavailable')
await settle()
assert.ok(el('qfoot').hidden)
assert.ok(document.activeElement === q, 'failed refresh left focus inside the hidden footer')
pendingSearch = null
el('quick-retry').focus()
await el('quick-retry').onclick()
assert.ok(document.activeElement === q, 'successful search retry lost focus')

cmd('k')
q.listeners.input()
assert.ok(menu.hidden)
key('Enter'); cmd('k'); cmd('c'); cmd('y')
list.listeners.click({ target: row(0) })
const oldSearch = Promise.withResolvers()
pendingSearch = oldSearch
emit('app://query', 'slow')
pendingSearch = null
hits = []
emit('app://query', 'absent')
await settle()
oldSearch.resolve({ hits: files, total: files.length, took_us: 1000 })
await settle()
assert.equal(q.getAttribute('aria-activedescendant'), null)
assert.ok(el('qfoot').hidden)
assert.equal(cmd('k'), false)
key('Enter'); cmd('c'); cmd('y')
await check()
key('Escape')
await settle()
assert.equal(q.value, '')
key('Escape', { repeat: true })
await check()
key('Escape')
await check(hide)

// A settled, deliberately selected file is recorded once. Clear notifications
// must also cancel pending writes in a hidden Quick Search window.
hits = files
emit('app://query', 'virtual')
await settle()
key('ArrowDown')
await new Promise(resolve => setTimeout(resolve, 650))
await check(['record_search_result', files[1].path])
emit('app://query', 'abandoned')
await settle()
emit('app://activity', 'cleared')
await new Promise(resolve => setTimeout(resolve, 650))
await check()
console.log('Quick Search actions OK — keyboard, menus, focus, three locales, editing, offline, retry and stale results')
