// Node 24, no WebView, real files, pasteboard or external processes.
// Run the panel's startup, listeners and native bridge against isolated doubles.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as settle } from 'node:timers/promises'

const ids = new Map(), el = id => ids.get(id)
class Element {
  attrs = new Map()
  children = []
  listeners = {}
  classList = { add() {}, remove() {} }
  value = ''
  get ownerDocument() { return document }
  // selectOption updates the property, which reflects back to the DOM attribute.
  get tabIndex() { return Number(this.getAttribute('tabindex') ?? (this.button ? 0 : -1)) }
  set tabIndex(value) { this.setAttribute('tabindex', value) }
  setAttribute(key, value) { this.attrs.set(key, String(value)) }
  getAttribute(key) { return this.attrs.get(key) ?? null }
  removeAttribute(key) { this.attrs.delete(key) }
  addEventListener(type, fn) { this.listeners[type] = fn }
  removeEventListener(type) { delete this.listeners[type] }
  querySelector(selector) { return el(selector.slice(1)) }
  querySelectorAll() { return this.children }
  append(node) { this.children.push(node) }
  replaceChildren(...nodes) { this.children = nodes }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end }
  remove() {
    root.children = root.children.filter(child => child !== this)
    for (const item of this.children) if (item.id) ids.delete(item.id)
  }
  focus() { document.activeElement = this }
  scrollIntoView(options) { this.scrolled = options }
  select() { this.selectionStart = 0; this.selectionEnd = this.value.length }
  contains(item) { return item === this || this.children.includes(item) }
  closest(selector) {
    if (selector === '[data-type]') return this.dataset.type ? this : null
    if (selector === '.qr') return this.dataset.i != null ? this : null
    if (selector === '[data-action]') return this.dataset.action ? this : null
    return this.button && selector.includes('button') ? this : null
  }
  get offsetHeight() { return el('qactions').hidden ? 160 : 200 }
  // The Quick panel scales in from 97%. Its native window must fit the final layout.
  getBoundingClientRect() { return { height: this.offsetHeight * 0.97 } }
  // Model the controls and option IDs used by the panel handlers.
  set innerHTML(html) {
    this.html = html
    // Replacing a focused child leaves focus on the document in a WebView.
    if (this.children.includes(globalThis.document?.activeElement)) document.activeElement = document.body
    for (const item of this.children) if (item.id) ids.delete(item.id)
    this.children = []
    // The fixture exposes a flat collection of controls. Model sibling
    // navigation inside each actual listbox group, including its title.
    this.headings = []
    let previous
    for (const [tag] of html.matchAll(/<(?:div|button|span|input|fieldset|select)\b[^>]*>/g)) {
      const attr = key => tag.match(new RegExp(' ' + key + '="([^"]*)"'))?.[1]
      const id = attr('id'), action = attr('data-action'), type = attr('data-type')
      const heading = attr('class') === 'qp-day'
      if (attr('role') === 'group') previous = null
      if (!id && !action && !type && !heading) continue
      const item = new Element()
      item.id = id
      item.parentElement = this
      item.dataset = { action, type, i: attr('data-i') }
      item.hidden = tag.includes(' hidden')
      item.button = tag.startsWith('<button')
      item.disabled = tag.includes(' disabled')
      for (const key of ['role', 'aria-label', 'aria-keyshortcuts', 'aria-pressed', 'aria-selected', 'aria-expanded', 'aria-controls', 'tabindex', 'title']) {
        if (attr(key) != null) item.setAttribute(key, attr(key))
      }
      if (heading || item.dataset.i != null) {
        item.previousElementSibling = previous
        if (previous) previous.nextElementSibling = item
        previous = item
      }
      if (heading) this.headings.push(item)
      else this.children.push(item)
      if (id) ids.set(id, item)
    }
  }
}
const root = new Element()
root.innerHTML = readFileSync(new URL('../app/ui/quick.html', import.meta.url), 'utf8')
globalThis.document = {
  body: root, activeElement: root, documentElement: { dataset: {} },
  getElementById: el, querySelector: selector => el(selector.slice(1)),
  createElement: () => ({ set innerHTML(html) {
    const dialog = new Element()
    dialog.innerHTML = html
    this.content = { firstElementChild: dialog }
  } }),
}
const q = el('qq'), menu = el('qactions'), list = el('ql'), status = el('qstatus')
const handlers = {}, events = {}, calls = [], sizes = []
const files = ['One.pdf', '合同 & <draft> "2".pdf', '外接.pdf'].map((name, i) => {
  const parent = i === 2 ? '/Volumes/Test' : '/Fixture'
  return { id: i + 1, name, parent, path: parent + '/' + name, kind: 'pdf', mtime: 1, size: 42, offline: i === 2 }
})
const mock = { hits: files, opened: files, searches: [], savedReads: 0, savedUses: [] }, requests = []
function pinPaths() {
  return mock.opened.filter(f => f.pinned)
    .sort((a, b) => (a.pinOrder ?? Infinity) - (b.pinOrder ?? Infinity)).map(f => f.path)
}
function savedFiles() {
  const pins = pinPaths()
  return mock.opened.map(({ path, lastOpened, pinned }, i) =>
    ({ path, openCount: 1, lastOpened: lastOpened ?? 1000 - i, ...(pinned ? { pinned, pinOrder: pins.indexOf(path) } : {}) }))
}
async function invoke(cmd, args) {
  if (cmd === 'quick_actions') {
    if (mock.actionFailure) throw new Error('write failed')
    const { action, expected } = args
    let ids = mock.actionHistory ?? []
    if (action) ids = [action, ...ids.filter(id => id !== action)].slice(0, 3)
    if (expected && JSON.stringify(expected) === JSON.stringify(ids)) ids = []
    return mock.actionHistory = ids
  }
  if (cmd === 'import_favorites') return mock.favorite(args.paths)
  if (cmd === 'rename_regex') return mock.renameRegex(args)
  if (cmd === 'preview_rename') return mock.preview(args.items)
  if (['recent', 'recent_files', 'recently_opened', 'search', 'semantic', 'snapshot'].includes(cmd)) requests.push([cmd, args])
  const { hits, failure, pause, pendingSearch } = mock
  if (cmd === 'snapshot') return mock.pendingSnapshot?.promise ??
    { config: { semantic: mock.semantic }, semanticReady: mock.semanticReady ?? true,
      semanticFiles: 3, status: { files: mock.indexFiles ?? 3 }, home: '/Fixture' }
  if (cmd === 'saved_searches') {
    mock.savedReads++
    return mock.pendingSaved?.promise ?? structuredClone(mock.searches)
  }
  if (cmd === 'semantic') return mock.pendingSemantic?.promise ?? { hits, took_us: 1100 }
  if (cmd === 'recent') return hits
  if (cmd === 'recent_files') return mock.pendingRecent?.promise ?? savedFiles()
  if (cmd === 'recently_opened') return mock.pendingIndexed?.promise ??
    (mock.indexed ?? mock.opened).slice(0, args?.limit || 20)
  if (cmd === 'search') return pendingSearch?.promise ?? { hits, total: mock.total ?? hits.length, took_us: 1000 }
  if (cmd === 'quick_resize') {
    sizes.push(args.height)
    const resize = mock.resizeQueue?.length ? mock.resizeQueue.shift() : mock.pendingResize
    return resize?.promise ?? resize
  }
  if (cmd === 'saved_search_folders') return mock.checkFolders(args.expected)
  if (cmd === 'repair_saved_search') return mock.repairSearch(args)
  if (cmd === 'collection_summaries') return mock.summaries?.(args.requests)
  if (cmd === 'record_saved_search_use') {
    mock.savedUses.push(structuredClone(args.expected))
    return mock.pendingUse?.promise ?? { status: 'saved', searches: structuredClone(mock.searches) }
  }
  if (cmd === 'set_saved_search_pinned') {
    const { expected, pinned } = args
    calls.push([cmd, expected, pinned])
    if (failure) throw failure
    if (pause) await pause.promise
    const index = mock.searches.findIndex(s => s.id === expected.id)
    if (index < 0 || JSON.stringify(mock.searches[index]) !== JSON.stringify(expected)) return false
    mock.searches = mock.searches.with(index, { ...mock.searches[index], pinned })
    return true
  }
  calls.push([cmd, args?.path ?? args?.query])
  if (mock.fileAction && ['open_path', 'reveal', 'copy'].includes(cmd)) return mock.fileAction(cmd, args.path)
  if (failure) throw failure
  if (cmd === 'move_recent_file_pin' || cmd === 'set_recent_file_pinned') {
    if (pause) await pause.promise
    const pins = pinPaths()
    const i = pins.indexOf(args.path)
    if (cmd === 'move_recent_file_pin') {
      const j = pins.indexOf(args.neighbor)
      if (i < 0 || j < 0 || i === j || i !== args.expectedOrder || j !== args.expectedNeighborOrder) return savedFiles()
      ;[pins[i], pins[j]] = [pins[j], pins[i]]
    } else {
      assert.equal(typeof args.pinned, 'boolean')
      if (args.pinned && i < 0) pins.push(args.path)
      if (!args.pinned && i >= 0) pins.splice(i, 1)
    }
    mock.opened = mock.opened.map(f => {
      const pinOrder = pins.indexOf(f.path)
      return { ...f, pinned: pinOrder >= 0, pinOrder: pinOrder >= 0 ? pinOrder : undefined }
    })
    return savedFiles()
  }
  if (cmd === 'delete_recent_file') {
    if (pause) await pause.promise
    mock.opened = mock.opened.filter(file => file.path !== args.path)
    return
  }
  if (pause) return pause.promise
}
globalThis.window = { __TAURI__: {
  webviewWindow: { getCurrentWebviewWindow: () => ({ label: 'quick' }) },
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
  e.target.parentElement?.listeners.keydown?.(e)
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
await import('../app/ui/quick.js')
await settle()

export { el, q, menu, list, status, handlers, sizes, files, mock, requests, emit, key, cmd, row, toggle, active, check }
