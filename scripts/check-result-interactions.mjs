import { mockRename } from '../app/ui/batch-rename.js'
import { resultGroupId } from '../app/ui/result-groups.js'
import { previewBoard } from '../app/ui/metadata-board-preview.js'
// Node 24. Exercise the main window's actual handlers with virtual rows, a
// synthetic bridge, and in-memory clipboard and download targets only.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { setImmediate as settle, setTimeout as wait } from 'node:timers/promises'
import { T, setLanguage } from '../app/ui/i18n.js'

const ids = new Map(), el = id => ids.get(id)
const downloads = [], blobs = new Map(), copied = [], previews = []
let keydown, rows = [], rejectDownload = false
class Element {
  constructor(id = '', classes = '') {
    this.id = id
    if (id) ids.set(id, this)
    const set = new Set(classes.split(' '))
    this.classList = {
      add: name => set.add(name), remove: name => set.delete(name),
      contains: name => set.has(name), toggle: (name, on) => on ? set.add(name) : set.delete(name),
    }
  }
  attrs = new Map()
  handlers = {}
  children = []
  dataset = {}
  style = {}
  value = ''
  get ownerDocument() { return document }
  setAttribute(key, value) { this.attrs.set(key, String(value)) }
  getAttribute(key) { return this.attrs.get(key) }
  removeAttribute(key) { this.attrs.delete(key) }
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b }
  append(item) { this.children.push(item) }
  remove() { document.body.children = document.body.children.filter(child => child !== this) }
  replaceChildren() { this.children = [] }
  click() {
    if (rejectDownload) throw new Error('simulated download failure')
    downloads.push([this.download, blobs.get(this.href)])
  }
  addEventListener(type, handler) {
    const previous = this.handlers[type]
    this.handlers[type] = previous ? e => { previous(e); handler(e) } : handler
  }
  removeEventListener(type) { delete this.handlers[type] }
  querySelector(selector) {
    if (/^#(xf|sa|ws|md|mb|rename|fr|qb|tr|tc)-/.test(selector)) return el(selector.slice(1))
    if (this.id === 'saved-health') return el(selector.slice(1))
    if (selector === '#matches-close') return this.closeButton
    return Object.assign(new Element(), { parentElement: this })
  }
  querySelectorAll(selector) {
    if (this.id === 'saved-health') return this.buttons
    if (selector === '[data-match-file]') return this.fileBoxes
    if (selector === '[data-match-group]') return this.groupBoxes
    if (selector === '[data-match-keep]') return this.keepers
    if (this.id === 'seg' && selector === 'button') return this.children
    return selector === '.chip' ? this.children : []
  }
  closest(selector) {
    if ((this.id.startsWith('result-type-') || this.id.startsWith('folders-')) && selector.startsWith('button,')) return this
    return this.classList.contains(selector.slice(1)) ? this : null }
  contains(target) { return rows.includes(target) || target?.classList?.contains('result-group-toggle') }
  // Synthetic layout relative to #results, including heading space and gaps.
  get offsetTop() {
    let top = 0, group
    for (const row of rows) {
      if (group !== row.dataset.group) {
        top += (group ? 12 : 0) + 37
        group = row.dataset.group
      }
      if (group && el('result-group-body-' + resultGroupId(group)).hidden) continue
      if (row === this) return top
      top += 56
    }
    return 0
  }
  focus() {
    document.activeElement = this
    if (rows.includes(this)) el('results').handlers.focusin({ target: this })
  }
  scrollIntoView() {}
  set innerHTML(html) {
    if (this.id.startsWith('tr-list-') || this.id.startsWith('mb-') || ['qb-tree', 'fr-list', 'fr-root', 'rename-list', 'folders-list', 'md-review', 'xf-history', 'xf-list', 'tag-filter'].includes(this.id)) this.markup = html
    if (this.id === 'saved-health') {
      this.markup = html
      for (const id of ['apply', 'edit', 'replace', 'retry', 'error']) ids.delete('health-' + id)
      this.buttons = []
      for (const [tag] of html.matchAll(/<(?:span|button) [^>]*id="health-[^"]+"[^>]*>/g)) {
        const item = template(tag)
        if (tag.startsWith('<button')) this.buttons.push(item)
      }
    }
    if (this.id === 'matches-list') {
      this.markup = html
      this.groupBoxes = [...html.matchAll(/data-match-group/g)].map(() => new Element())
      this.fileBoxes = [...html.matchAll(/data-match-file/g)].map(() => new Element())
      this.keepers = [...html.matchAll(/type="radio" name="([^"]+)" data-match-keep/g)].map(([, name]) => {
        const radio = new Element()
        radio.name = name
        radio.click = () => {
          for (const other of this.keepers) if (other.name === name) other.checked = other === radio
        }
        return radio
      })
    }
    if (this.id === 'rows') {
      if (html.includes('reset-result-type')) template(html)
      if (this.contains(document.activeElement)) document.activeElement = document.body
      for (const row of rows) ids.delete(row.id)
      rows = []
      this.insertAdjacentHTML('beforeend', html)
    }
  }
  insertAdjacentHTML(_, html) {
    for (const [tag] of html.matchAll(/<(?:button|div) [^>]*class="(?:row |result-group-toggle"|result-group-rows")[^>]*>/g)) {
      const item = template(tag)
      if (!item.classList.contains('row')) continue
      const previous = rows.at(-1)
      if (previous && previous.dataset.group === item.dataset.group) {
        previous.nextElementSibling = item
        item.previousElementSibling = previous
      }
      rows.push(item)
    }
  }
}
// Only the IDs, chip keys and root classes are needed from each template.
function template(html) {
  let root
  for (const [tag] of html.matchAll(/<(?:div|span|p|strong|h3|b|bdi|button|input|textarea|section|select|label|fieldset|tbody)\b[^>]*>/g)) {
    const attr = key => tag.match(new RegExp(' ' + key + '="([^"]*)"'))?.[1]
    const item = new Element(attr('id'), attr('class'))
    item.dataset.k = attr('data-k')
    if (attr('data-s')) {
      item.dataset.s = attr('data-s')
      el('seg').append(item)
    }
    item.dataset.i = attr('data-i')
    const decode = value => value.replaceAll('&gt;', '>').replaceAll('&lt;', '<')
      .replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
    if (attr('data-group')) item.dataset.group = decode(attr('data-group'))
    item.tabIndex = Number(attr('tabindex'))
    for (const key of ['aria-selected', 'aria-controls', 'aria-expanded']) {
      if (attr(key) !== undefined) item.setAttribute(key, attr(key))
    }
    item.value = decode(attr('value') || '')
    item.hidden = / hidden[ >]/.test(tag)
    if (item.id === 'matches-close') root.closeButton = item
    root ??= item
  }
  return root
}
globalThis.document = {
  body: new Element(), getElementById: el,
  querySelector: selector => selector === '.searchbar' ? new Element() : el(selector.slice(1)),
  querySelectorAll: selector => selector === '#rows .row' ? rows : [],
  createElement: tag => tag === 'template'
    ? { set innerHTML(html) { this.content = { firstElementChild: template(html) } } }
    : new Element(),
}
new Element('stage').hidden = true
new Element('nav')
new Element('view')
globalThis.addEventListener = (type, fn) => { if (type === 'keydown') keydown = fn }
globalThis.matchMedia = () => ({ matches: true })
globalThis.getSelection = () => ''
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async text => copied.push(text) } } })
URL.createObjectURL = blob => { const url = 'fixture:' + blobs.size; blobs.set(url, blob); return url }
URL.revokeObjectURL = url => blobs.delete(url)

// Follow bench-navigation's pattern to omit native startup without shipping
// a test-only entry point. All search rendering and event bindings stay real.
const entry = new URL('../app/ui/app.js', import.meta.url)
const bridge = new URL('bridge.js', entry)
const hooks = registerHooks({
  load(url, context, next) {
    const module = source => ({ format: 'module', shortCircuit: true, source })
    if (url === bridge.href) return module('export const isApp = false, api = {}')
    if (url !== entry.href) return next(url, context)
    const code = readFileSync(entry, 'utf8')
    const end = code.indexOf('\nstartupFrame()')
    assert.ok(end > 0)
    return module(code.slice(0, end) + `
      export { api, state, render, loadMore, runSearch, usePreset, runSavedSearch }
      export { sessions, flushSession, startSearch }
      export const notices = []
      toast = text => notices.push(text)
    `)
  },
})
const ui = await import(entry).finally(() => hooks.deregister())
const files = ['alpha', 'beta', '資料', 'x|y', '<draft>&'].map((name, i) => ({
  id: i + 1, name, path: '/Fixture/' + name, parent: '/Fixture', size: 17, mtime: 1735689600 + i, kind: 'pdf',
}))
const page = hits => ({ hits, total: files.length, took_us: 20, kind_counts: { pdf: files.length } })
ui.api.search = async ({ offset }) => page(files.slice(offset, offset + 3))
ui.api.semantic = async () => page(files)
ui.api.recordSearchResult = async () => {}
ui.api.quickLook = async path => previews.push(path)
ui.state.snapshot = { config: {}, semanticReady: true, fullDiskAccess: true }
ui.state.query = 'fixture'
ui.render()
await settle()

// The toolbar opens the comparison without requiring checked search hits.
// Exercise the real browser download helper against the in-memory Blob capture.
assert.equal(T.text_compare.title, 'Compare text files')
el('text-compare').onclick()
await wait(1)
assert.equal(document.activeElement, el('tc-pick-left'))
for (const [side, content] of [['left', 'first\nold\n'], ['right', 'first\nnew\nextra']]) {
  const picker = el('tc-file-' + side)
  picker.files = [new File([content], side + '.txt')]
  await picker.onchange()
}
assert.equal(el('tc-summary').textContent, '+ 1 added  ·  − 0 removed  ·  ~ 1 changed')
rejectDownload = true
await el('tc-save').onclick()
rejectDownload = false
assert.equal(el('tc-status').textContent, T.text_compare.saveError)
await el('tc-save').onclick()
assert.equal(el('tc-status').textContent, T.text_compare.started)
const [diffName, diffBlob] = downloads.shift()
assert.equal(diffName, 'lumen-text-diff.txt')
assert.equal(diffBlob.type, 'text/plain;charset=utf-8')
assert.ok((await diffBlob.text()).includes('~- 2 | old\n~+ 2 | new\n+ 3 | extra\n\\ No newline at end of file'))
el('tc-close').onclick()
assert.equal(document.activeElement, el('text-compare'))
console.log('Compare text files OK — English toolbar, synthetic pickers, failed and successful browser report, focus return')

function click(i, options = {}) {
  const row = rows[i]
  row.focus()
  const target = options.check ? { closest: selector => selector === '.row-check' ? target : row.closest(selector) } : row
  el('results').handlers.click({ target, preventDefault() {}, ...options })
}
function key(key, options = {}) {
  const e = { key, target: document.activeElement, isTrusted: true,
    preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.stopped = true }, ...options }
  if (rows.includes(e.target)) el('results').handlers.keydown(e)
  if (!e.stopped) keydown(e)
  return !!e.defaultPrevented
}
function check(...indices) {
  assert.equal(el('selected-count').textContent, indices.length ? T.selection_count(indices.length) : T.selection_none)
  assert.ok(!el('transfer-log').disabled, 'log remains available without a selection')
  for (const id of ['copy-selected', 'export-csv', 'export-markdown', 'clear-selection', 'batch-rename', 'batch-transfer', 'batch-metadata']) {
    assert.equal(el(id).disabled, !indices.length, id)
  }
  assert.deepEqual(rows.map(r => r.getAttribute('aria-selected')), rows.map(r => String(indices.includes(Number(r.dataset.i)))))
  assert.equal(ui.state.selectedPaths.size, indices.length)
  assert.equal(el('file-relations').disabled, indices.length !== 1)
}

assert.equal(rows.length, 3)
check()
// The operation log must be reachable before the first file is selected.
assert.equal(T.file_transfer.log, 'Operation log')
assert.ok(!el('transfer-log').hidden)
let logReads = 0
ui.api.transferLog = async () => { logReads++; return [] }
el('transfer-log').onclick()
await wait(5)
assert.equal(logReads, 1)
assert.equal(el('xf-status').textContent, T.file_transfer.emptyLog)
assert.equal(el('xf-undo').hidden, true)
el('xf-close').onclick()
assert.equal(document.activeElement, el('transfer-log'))
assert.equal(document.body.children.length, 0)
click(0)
assert.equal(key('a', { ctrlKey: true }), true)
check(0, 1, 2)
el('clear-selection').focus()
el('clear-selection').onclick()
assert.equal(document.activeElement, rows[0])
assert.equal(key('c', { metaKey: true }), true)
assert.equal(copied.pop(), files[0].path)
await settle()
click(1, { check: true })
check(1)
ui.api.resultDuplicates = async paths => {
  assert.deepEqual(paths, files.slice(0, 3).map(f => f.path))
  return []
}
await el('find-duplicates').onclick()
assert.equal(el('matches-status').textContent, T.matches_empty(true))
assert.equal(el('matches-rules').hidden, true)
el('matches-close').onclick()
await ui.loadMore()
assert.equal(rows.length, 5)
check(1)
// Read-only duplicate dialog with two groups spanning both loaded pages.
// Interact through the same modal, checkbox and toolbar handlers as the UI.
const find = el('find-duplicates')
const matches = [[files[0], files[3]], [files[1], files[4]]].map(files => ({ size: 17, files }))
let cancelled = 0
ui.api.cancelDuplicates = async () => { cancelled++ }
ui.api.resultDuplicates = async paths => {
  assert.deepEqual(paths, files.map(f => f.path))
  return matches
}
assert.equal(find.disabled, false)
await find.onclick()
await wait(5)
assert.equal(document.activeElement, el('matches-close'))
assert.equal(el('matches-status').textContent, T.matches_summary(2, 4))
const modal = document.body.children.at(-1)
const { groupBoxes, fileBoxes, keepers, markup } = el('matches-list')
assert.equal(groupBoxes.length, 2)
assert.equal(fileBoxes.length, 4)
assert.match(markup, /&lt;draft&gt;&amp;/)
assert.doesNotMatch(markup, /<draft>/)
assert.doesNotMatch(markup, /data-trash|data-keep|data-path=/)
assert.equal(el('matches-rules').hidden, false)
assert.equal(el('matches-total').textContent, T.matches_waste(2, '34 B'))
assert.ok(markup.includes(T.matches_waste(1, '17 B')))
assert.deepEqual(keepers.map(r => r.name), ['match-keep-1', 'match-keep-1', 'match-keep-2', 'match-keep-2'])
const kept = () => keepers.map(r => r.checked)
assert.deepEqual(kept(), [true, false, false, true], 'path order, independent of search order')
keepers[1].click()
keepers[1].click()
assert.deepEqual(kept(), [false, true, false, true], 'one radio per group even on repeat click')
function marked(...indices) {
  assert.equal(el('matches-actions').hidden, false)
  assert.equal(el('matches-selected-count').textContent, indices.length ? T.selection_count(indices.length) : T.selection_none)
  for (const id of ['copy-selected', 'export-csv', 'export-markdown', 'clear-selection']) {
    assert.equal(el('matches-' + id).disabled, !indices.length)
  }
  assert.deepEqual(fileBoxes.map(b => b.checked), fileBoxes.map((_, i) => indices.includes(i)))
  check(1) // main search selection is independent
}
marked()
fileBoxes[0].onclick({})
marked(0)
el('matches-rule').value = 'oldest'
assert.deepEqual(kept(), [false, true, false, true], 'no implicit overwrite of manual marks')
el('matches-apply').onclick()
assert.deepEqual(kept(), [true, false, true, false])
el('matches-rule').value = 'newest'
el('matches-apply').onclick()
assert.deepEqual(kept(), [false, true, false, true])
marked(0)
assert.ok(groupBoxes[0].indeterminate)
fileBoxes[2].onclick({ shiftKey: true })
marked(0, 1, 2)
assert.ok(groupBoxes[0].checked)
groupBoxes[0].checked = false
groupBoxes[0].onchange()
marked(2)
groupBoxes[0].checked = true
groupBoxes[0].onchange()
fileBoxes[0].onclick({})
marked(1, 2)
await el('matches-copy-selected').onclick()
assert.equal(copied.pop(), [files[3].path, files[1].path].join('\n'))
modal.handlers.keydown({ key: 'c', metaKey: true, stopPropagation() {}, preventDefault() {} })
await settle()
assert.equal(copied.pop(), [files[3].path, files[1].path].join('\n'))
el('matches-export-csv').onclick()
el('matches-export-markdown').onclick()
const [csv, md] = downloads.splice(0)
assert.ok((await csv[1].text()).includes('"1","x|y","/Fixture/x|y"'))
assert.ok((await md[1].text()).includes('| 2 | beta | /Fixture/beta |'))
assert.ok(!(await csv[1].text()).includes('alpha'))
modal.handlers.keydown({ key: 'a', ctrlKey: true, stopPropagation() {}, preventDefault() {} })
marked(0, 1, 2, 3)
el('matches-clear-selection').onclick()
marked()
assert.deepEqual(kept(), [false, true, false, true])
assert.equal(el('matches-total').textContent, T.matches_waste(2, '34 B'))
assert.equal(document.activeElement, fileBoxes[0])
modal.handlers.keydown({ key: 'Escape', stopPropagation() {}, preventDefault() {} })
assert.equal(document.activeElement, find)
assert.equal(document.body.children.length, 0)
assert.equal(cancelled, 0)
check(1)

// A changed file collapses one group, leaving fresh defaults in the other.
const staleGroup = { size: 17, files: [files[1], { ...files[4], mtime: 1 }] }
ui.api.resultDuplicates = async () => [matches[0], staleGroup]
await find.onclick()
assert.equal(el('matches-conflicts').textContent, T.matches_conflicts(1))
assert.equal(el('matches-total').textContent, T.matches_waste(1, '17 B'))
assert.deepEqual(el('matches-list').keepers.map(r => r.checked), [true, false])
el('matches-close').onclick()
ui.api.resultDuplicates = async () => [staleGroup]
await find.onclick()
assert.equal(el('matches-conflicts').textContent, T.matches_conflicts(1))
assert.equal(el('matches-status').textContent, T.matches_empty(false))
assert.equal(el('matches-rules').hidden, true)
assert.equal(el('matches-actions').hidden, true)
el('matches-close').onclick()
check(1)

// Stop while pending, reopen, then let the old response arrive.
let finish
ui.api.resultDuplicates = () => new Promise(resolve => { finish = resolve })
const pending = find.onclick()
el('matches-close').onclick()
assert.equal(cancelled, 1)
ui.api.resultDuplicates = async () => []
await find.onclick()
finish(matches)
await pending
assert.equal(el('matches-status').textContent, T.matches_empty(false))
assert.equal(el('matches-actions').hidden, true)
el('matches-close').onclick()
ui.api.resultDuplicates = async () => { throw new Error('simulated scan failure') }
await find.onclick()
assert.equal(el('matches-status').textContent, T.matches_error)
el('matches-close').onclick()
check(1)
rows[1].focus()

click(3, { shiftKey: true })
check(1, 2, 3)
assert.equal(ui.state.selectionAnchor, files[1].path)
click(2, { metaKey: true })
click(0, { ctrlKey: true })
check(0, 1, 3)
await el('copy-selected').onclick()
const expected = [0, 1, 3].map(i => files[i].path).join('\n')
assert.equal(copied.pop(), expected)
key('c', { metaKey: true })
await settle() // The keyboard listener starts an asynchronous pasteboard write.
assert.equal(copied.pop(), expected)
assert.equal(ui.notices.at(-1), T.selection_copied(3))
el('export-csv').onclick()
el('export-markdown').onclick()
assert.deepEqual(downloads.map(([name]) => name), ['lumen-selection.csv', 'lumen-selection.md'])
assert.ok((await downloads[0][1].text()).includes('"/Fixture/x|y"'))
assert.ok((await downloads[1][1].text()).includes('/Fixture/x\\|y'))
assert.equal(document.body.children.length, 0)
assert.deepEqual(ui.notices.slice(-2), [T.selection_exported('CSV'), T.selection_exported('Markdown')])
rejectDownload = true
el('export-csv').onclick()
rejectDownload = false
assert.equal(ui.notices.pop(), T.action_error)
assert.equal(document.body.children.length, 0)
const clipboard = navigator.clipboard
navigator.clipboard = { writeText: async () => { throw new Error('simulated clipboard failure') } }
await el('copy-selected').onclick()
navigator.clipboard = clipboard
assert.equal(ui.notices.pop(), T.action_error)
check(0, 1, 3)
el('clear-selection').onclick()
check()

key(' ')
key(' ', { repeat: true })
key('ArrowDown', { shiftKey: true })
check(0, 1)
key('ArrowDown')
check(0, 1)
key(' ', { shiftKey: true })
assert.deepEqual(previews, [files[2].path])
key('a', { metaKey: true })
check(0, 1, 2, 3, 4)
el('q').focus()
el('q').setSelectionRange(0, 1)
assert.equal(key('a', { metaKey: true }), false)
assert.equal(key('c', { metaKey: true }), false)
assert.deepEqual(copied, [])
el('q').value = '"meeting: 10:30"'
el('q').handlers.input()
assert.equal(find.disabled, true)
check()
assert.equal(el('syntax-warning').hidden, true)
click(1, { check: true }) // Stale rows before the debounced replacement.
check()
await wait(85)
click(1, { check: true })
check(1)
el('seg').handlers.click({ target: { closest: () => ({ dataset: { s: 'name' } }) } })
check()
await settle()
click(0, { check: true })
check(0)
el('chips').handlers.click({ target: el('chips').children[2] })
check()
await settle()
click(1, { check: true })
check(1)
el('sem').onclick()
await settle()
assert.equal(ui.state.semantic, true)
check()
assert.equal(rows.length, files.length)
click(1, { check: true })
click(2, { check: true })
check(1, 2)
// Refresh the same search with one path missing and another moved.
ui.api.semantic = async () => page([files[2], files[0]])
await ui.runSearch(true)
check(0)
assert.equal(ui.state.selectionAnchor, files[2].path)
rows[0].focus()
key('c', { ctrlKey: true })
assert.equal(copied.pop(), files[2].path)
key(' ')
check()
// A replacement search invalidates a pending scan, even with the same query.
ui.api.resultDuplicates = () => new Promise(resolve => { finish = resolve })
const stale = el('find-duplicates').onclick()
ui.api.semantic = async () => page([files[0]])
await ui.runSearch(true)
assert.equal(cancelled, 2)
assert.equal(document.activeElement, el('q'))
finish(matches)
await stale
assert.equal(document.body.children.length, 0)
assert.equal(el('find-duplicates').disabled, true)

// Global result IDs differ from DOM order. Page two inserts another image
// above the focused audio row, replacing its node and changing its offset.
const mixed = ['image', 'audio', 'image', 'image', 'audio'].map((kind, i) => ({ ...files[i], kind, parent: '/Fixture/' + (kind === 'image' ? 'images' : kind) }))
ui.state.semantic = false
ui.state.kinds.clear()
ui.state.query = 'mixed'
ui.api.search = async ({ offset }) => page(mixed.slice(offset, offset ? offset + 1 : 3))
await ui.runSearch(true)
function checkFocus(index) {
  const row = el('result-' + index)
  assert.equal(ui.state.sel, index)
  assert.equal(el('q').getAttribute('aria-activedescendant'), row.id)
  assert.deepEqual(rows.filter(r => r.tabIndex === 0).map(r => r.id), [row.id])
  assert.equal(Number(el('sel').style.opacity), 1)
  const position = ui.state.resultLayout === 'grouped' ? row.offsetTop + 'px' : index * 100 + '%'
  assert.equal(el('sel').style.transform, 'translateY(' + position + ')')
}
function toggleGroup(group) {
  const target = el('result-group-heading-' + resultGroupId('/Fixture/' + group))
  target.focus()
  el('results').handlers.click({ target })
}
click(1, { check: true })
checkFocus(1)
el('result-layout').focus()
el('result-layout').onclick()
assert.deepEqual(rows.map(row => row.id), ['result-0', 'result-2', 'result-1'])
const audio = el('result-1')
audio.focus()
const firstMarker = el('sel').style.transform
const firstTop = audio.offsetTop
await ui.loadMore()
assert.notEqual(el('result-1'), audio)
assert.notEqual(el('result-1').offsetTop, firstTop)
assert.equal(firstMarker, 'translateY(' + firstTop + 'px)', 'the marker includes headings and earlier groups')
checkFocus(1)
assert.equal(document.activeElement, el('result-1'), 'paging restores keyboard focus to the replacement row')
check(1)

toggleGroup('images')
checkFocus(1)
toggleGroup('audio')
assert.equal(Number(el('sel').style.opacity), 0)
assert.equal(el('q').getAttribute('aria-activedescendant'), undefined)
assert.equal(document.activeElement, el('result-group-heading-' + resultGroupId('/Fixture/audio')))
toggleGroup('audio')
checkFocus(1)
toggleGroup('images')
el('q').focus()
key('ArrowUp')
checkFocus(0)
await ui.loadMore()
assert.equal(document.activeElement, el('q'), 'paging leaves the caret in the search field')
checkFocus(0)
key('ArrowDown')
checkFocus(1)
el('result-layout').focus()
el('result-layout').onclick()
checkFocus(1)
check(1)
await ui.runSearch(true)
checkFocus(0)

// Reopen stored rules through the real render and search reset, including
// when the fallback and the next valid rule have the same sort.
let request
ui.api.search = async req => {
  request = req
  return page(files.slice(req.offset, req.offset + 3))
}
el('clear-selection').onclick()
for (const [stored, expected] of [
  ['retired', 'relevance'], ['relevance', 'relevance'], ['recent', 'recent'],
  ['oldest', 'oldest'], ['largest', 'largest'], ['name', 'name'],
]) {
  await ui.loadMore()
  assert.equal(ui.state.offset, 3)
  // The selected path is also on the new first page. Its disappearance
  // must be due to reopening the rule, not a missing hit.
  click(1, { check: true })
  check(1)
  assert.equal(ui.state.selectionAnchor, files[1].path)
  ui.usePreset({ query: 'fixture', kinds: ['pdf'], sort: stored })
  await settle()
  assert.equal(ui.state.sort, expected)
  assert.deepEqual(el('seg').children.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.s), [expected])
  assert.deepEqual(request, { query: 'fixture', kinds: ['pdf'], sort: expected, limit: 80, offset: 0 })
  assert.equal(ui.state.offset, 0)
  assert.equal(ui.state.selectionAnchor, null)
  checkFocus(0)
  check()
}
// A numbered pin replaces the input. The old input's debounce must not
// dispatch the restored query a second time after the keyboard launch.
const pin = { id: 'pin-1', name: 'Virtual pin', pinned: true, pinOrder: 0,
  query: 'pinned query', kinds: ['pdf'], sort: 'name', semantic: false }
const launches = [], uses = []
ui.state.savedSearches = [pin]
ui.api.recordSavedSearchUse = async row => { uses.push(row); return [pin] }
ui.api.saveSearchHistory = async entry => [entry]
ui.api.search = async request => { launches.push(request); return page(files) }
const oldInput = el('q')
oldInput.focus()
oldInput.value = 'unfinished edit'
oldInput.handlers.input()
assert.ok(key('1', { metaKey: true }))
assert.notEqual(el('q'), oldInput)
assert.equal(el('q').value, pin.query)
await wait(1000)
assert.deepEqual(uses, [pin])
assert.deepEqual(launches, [{ query: pin.query, kinds: pin.kinds, sort: pin.sort, offset: 0, limit: 80 }])
assert.equal(blobs.size, 0)
assert.ok(!ui.notices.includes(T.action_error) && !ui.notices.includes(T.search_error))
// A pre-counts reply may contain just the first page. Never advertise
// that page as the whole set or pass through unfiltered rows on activation.
ui.api.search = async () => page(files.slice(0, 2))
await ui.runSearch(true)
assert.equal(el('result-n-documents').textContent, '—')
assert.equal(el('result-type-documents').disabled, true)
assert.equal(el('result-type-documents').title, T.result_unavailable)
ui.api.search = async () => page([...files.slice(0, 4), { ...files[4], name: 'code.rs' }])
await ui.runSearch(true)
assert.equal(el('result-n-code').textContent, '1')
assert.equal(el('result-type-code').disabled, false)
el('result-type-code').onclick()
await settle()
assert.deepEqual(ui.state.hits.map(f => f.name), ['code.rs'])
el('result-type-code').onclick()
await settle()
assert.equal(ui.state.total, 5)
ui.api.search = async () => ({ hits: [], total: 0, took_us: 2, kind_counts: {} })
await ui.runSearch(true)
for (const type of Object.keys(T.result_groups)) assert.equal(el('result-n-' + type).textContent, '0')
// Type filtering stays in the request for every page and never leaks into a preset.
const typeRequests = []
const counts = [4, 0, 0, 0, 1, 0]
ui.api.search = async ({ offset }, type) => {
  typeRequests.push([offset, type])
  const matches = type === 'documents' ? files.slice(0, 4) : type === 'all' ? files : []
  return { ...page(matches.slice(offset, offset + 2)), total: matches.length, result_counts: counts }
}
await ui.runSearch(true)
click(0, { check: true })
const docs = el('result-type-documents')
docs.focus()
for (const k of ['Enter', ' ']) assert.equal(key(k), false, 'native button activation must stay available')
docs.onclick()
await settle()
assert.equal(docs.getAttribute('aria-pressed'), 'true')
assert.equal(document.activeElement, docs)
check()
assert.equal(el('result-n-documents').textContent, '4')
assert.equal(el('result-n-code').textContent, '1')
await ui.loadMore()
assert.deepEqual(typeRequests.slice(-2), [[0, 'documents'], [2, 'documents']])
assert.equal(rows.length, 4)
docs.onclick()
await settle()
assert.equal(docs.getAttribute('aria-pressed'), 'false')
assert.deepEqual(typeRequests.at(-1), [0, 'all'])
el('result-type-audio').onclick()
await settle()
assert.equal(rows.length, 0)
el('reset-result-type').onclick()
await settle()
assert.equal(ui.state.resultType, 'all')
assert.equal(document.activeElement, el('result-type-audio'))
// An older request finishing last may not replace the new active type.
let slow
ui.api.search = (_, type) => type === 'documents' ? new Promise(resolve => { slow = resolve })
  : Promise.resolve({ ...page([files[4]]), total: 1, result_counts: counts })
docs.onclick()
el('result-type-code').onclick()
await settle()
slow({ ...page(files.slice(0, 4)), total: 4, result_counts: [4, 0, 0, 0, 0, 0] })
await settle()
assert.equal(el('result-type-code').getAttribute('aria-pressed'), 'true')
assert.equal(el('result-n-code').textContent, '1')
assert.deepEqual(ui.state.hits, [files[4]])
ui.api.search = async () => { throw new Error('synthetic') }
el('result-type-code').onclick()
await settle()
assert.equal(el('result-n-code').textContent, '—')
assert.ok(ui.notices.includes(T.search_error))
ui.api.semantic = async () => page([...files, { ...files[0], name: 'example.ts', kind: 'video' }])
ui.usePreset({ query: 'fixture', kinds: [], sort: 'relevance', semantic: true })
await settle()
assert.equal(ui.state.resultType, 'all')
assert.equal(el('result-n-documents').textContent, '5')
el('result-type-code').onclick()
await settle()
assert.deepEqual(ui.state.hits.map(f => f.name), ['example.ts'])
assert.equal(el('result-n-documents').textContent, '5')
// Run the real saved-search entry point. The original usage write does not
// recur when repair refreshes the results, including after a failed write.
const broken = { ...pin, name: '<draft>', query: 'fixture in:"/Empty & <Gone>"' }
ui.state.savedSearches = [broken]
ui.api.recordSavedSearchUse = async row => { uses.push(row); return [broken] }
ui.api.search = async ({ query }) => query === 'fixture' ? page(files)
  : { hits: [], total: 0, kind_counts: {}, took_us: 3 }
ui.api.savedSearchFolders = async () => ({ '/Empty & <Gone>': 'missing' })
let repairs = 0
ui.api.repairSavedSearch = async (row, change) => {
  assert.deepEqual(row, broken)
  assert.deepEqual(change, { query: 'fixture', kinds: broken.kinds })
  if (++repairs === 1) throw new Error('fixture')
  return { status: 'saved', searches: [{ ...row, ...change, useCount: 1 }] }
}
await ui.runSavedSearch(broken)
await settle()
assert.equal(el('saved-health').hidden, false)
assert.ok(el('saved-health').markup.includes(T.saved_health.missing))
assert.ok(el('saved-health').markup.includes('&lt;Gone&gt;'))
assert.doesNotMatch(el('saved-health').markup, /<draft>|<Gone>/)
ui.api.pickFolder = async () => null
await el('health-replace').onclick()
assert.equal(repairs, 0)
assert.equal(el('health-replace').disabled, false)
ui.api.pickFolder = async () => '/folder/invalid"quote'
await el('health-replace').onclick()
assert.equal(repairs, 0)
assert.equal(el('health-error').textContent, T.saved_health.invalid)
await el('health-apply').onclick()
assert.equal(el('health-error').textContent, T.saved_health.writeFailed)
assert.equal(el('health-apply').disabled, false)
await el('health-apply').onclick()
await settle()
assert.equal(ui.state.query, 'fixture')
assert.equal(ui.state.savedSearches[0].query, 'fixture')
assert.equal(uses.filter(r => r === broken).length, 1)
assert.equal(el('saved-health').hidden, true)
assert.equal(rows.length, files.length)
assert.ok(ui.notices.includes(T.saved_health.saved))

let resolveFolders
ui.api.savedSearchFolders = () => new Promise(resolve => { resolveFolders = resolve })
await ui.runSavedSearch(broken)
await settle()
el('q').value = 'changed while checking'
el('q').handlers.input()
resolveFolders({ '/Empty & <Gone>': 'missing' })
await settle()
assert.ok(el('saved-health').hidden, 'typing discards late folder diagnostics')
assert.equal(repairs, 2)
await wait(80)
// Open a saved query through the real search window. The folder with most
// hits first appears on page two. Drill-down must reach it without loading
// the remaining file pages, and must retain its scope during pagination.
const nested = '/Fixture/sub <folder>'
const byFolder = files.map((f, i) => {
  const parent = i < 2 ? '/Fixture' : nested
  return { ...f, parent, path: parent + '/' + f.name }
})
const savedFolders = { ...pin, query: 'fixture ext:pdf size:>=1B' }
const original = structuredClone(savedFolders)
const folderCalls = [], requestsByParent = []
ui.state.savedSearches = [savedFolders]
ui.api.recordSavedSearchUse = async row => { uses.push(row); return [savedFolders] }
ui.api.searchFolders = async (req, type) => {
  folderCalls.push([req, type])
  return [
    { parent: '/Fixture', count: 2, bytes: 34, latest: byFolder[1].mtime },
    { parent: nested, count: 3, bytes: 51, latest: byFolder[4].mtime },
  ]
}
ui.api.search = async (req, type, parent) => {
  requestsByParent.push([req.offset, parent, req.query])
  const matches = byFolder.filter(file => parent == null || file.parent === parent)
  return { ...page(matches.slice(req.offset, req.offset + 2)), total: matches.length,
    result_counts: [matches.length, 0, 0, 0, 0, 0] }
}
const chooseFolder = () => el('folders-list').onclick({ target: { closest: () => ({ dataset: { folder: '0' } }) } })
await ui.runSavedSearch(savedFolders)
await settle()
assert.equal(folderCalls.length, 0)
assert.equal(ui.state.hits.length, 2)
click(0, { check: true })
el('folders-toggle').focus()
assert.equal(key('Enter'), false)
await el('folders-toggle').onclick()
assert.equal(folderCalls[0][0].query, savedFolders.query)
assert.equal(folderCalls[0][1], 'all')
assert.deepEqual(folderCalls[0][0].kinds, ['pdf'])
assert.ok(el('folders-list').markup.includes('max="5" value="3"'))
assert.ok(el('folders-list').markup.includes('&lt;folder&gt;'))
await chooseFolder()
assert.equal(ui.state.resultParent, nested)
assert.equal(ui.state.total, 3)
assert.equal(el('folders-clear').hidden, false)
assert.equal(el('folders-active').textContent, nested)
assert.equal(el('q').value, savedFolders.query)
check()
await ui.loadMore()
assert.equal(ui.state.hits.length, 3)
assert.ok(ui.state.hits.every(hit => hit.parent === nested))
assert.equal(folderCalls.length, 1)
await el('folders-clear').onclick()
assert.equal(ui.state.total, 5)
assert.equal(ui.state.resultParent, null)
assert.deepEqual(requestsByParent.slice(-4), [
  [0, null, savedFolders.query], [0, nested, savedFolders.query],
  [2, nested, savedFolders.query], [0, null, savedFolders.query],
])
assert.deepEqual(savedFolders, original)
assert.equal(uses.filter(row => row === savedFolders).length, 1)
await chooseFolder()
await ui.runSavedSearch(savedFolders)
await settle()
assert.equal(ui.state.resultParent, null, 'opening the same saved search drops the temporary filter')
assert.equal(ui.state.total, 5)
ui.api.semantic = async () => page(byFolder)
ui.usePreset({ query: 'fixture', kinds: [], sort: 'relevance', semantic: true })
await settle()
const readsBeforeSemantic = folderCalls.length
await el('folders-toggle').onclick()
assert.ok(el('folders-status').textContent.includes(T.folder_summary.semantic))
await chooseFolder()
assert.equal(ui.state.total, 3)
assert.ok(ui.state.hits.every(hit => hit.parent === nested))
await el('folders-clear').onclick()
assert.equal(ui.state.total, 5)
assert.equal(folderCalls.length, readsBeforeSemantic)
await chooseFolder()
el('q').value = 'different query'
el('q').handlers.input()
assert.equal(ui.state.resultParent, null)
await wait(80)
// Exercise the real no-selection Search entry and let the user leave
// before a pending read completes. A late report cannot replace Search.
assert.equal(T.storage_analysis.title, 'Storage analysis')
assert.ok(!el('storage-analysis').disabled && !el('storage-analysis').hidden)
let completeAnalysis
ui.api.storageAnalysis = (root, minimum) => new Promise(resolve => {
  assert.deepEqual([root, minimum], [null, 50])
  completeAnalysis = resolve
})
el('storage-analysis').onclick()
assert.equal(ui.state.view, 'storage')
const analysisStatus = el('sa-status')
assert.equal(analysisStatus.textContent, T.storage_analysis.loading)
ui.state.view = 'search'
await ui.render()
await settle()
completeAnalysis({ roots: [], files: 0 })
await settle()
assert.equal(ui.state.view, 'search')
assert.equal(analysisStatus.textContent, T.storage_analysis.loading)

// Workspace sessions use the real search UI, with a two-row bridge page to
// make selection on a later page observable even with five synthetic files.
const storage = new Map()
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
}
ui.state.ready = true
ui.api.fileTags = async () => ({ tags: ['review'] })
ui.api.searchTimeline = async () => [{ first: 1735689600, last: 1735689600, bytes: 85, count: 5 }]
assert.equal(T.sessions.title, 'Workspace sessions')
assert.ok(!el('workspace-sessions').disabled && !el('workspace-sessions').hidden)
async function openSessions() {
  el('workspace-sessions').onclick()
  await wait(5)
  assert.equal(document.activeElement, el('ws-name'))
}
await openSessions()
assert.equal(el('ws-restore').disabled, true)
assert.equal(el('ws-resume').checked, true)
el('ws-close').onclick()
assert.equal(document.activeElement, el('workspace-sessions'))
ui.usePreset({ ...savedFolders, sort: 'largest' })
await settle()
el('tag-filter').onchange({ target: { value: 'review' } })
await settle()
el('result-type-documents').onclick()
await settle()
await ui.loadMore()
await ui.loadMore()
click(0, { check: true })
click(4, { check: true })
check(0, 4)
el('result-layout').onclick()
const groupButton = el('result-group-heading-' + resultGroupId('/Fixture'))
el('results').handlers.click({ target: groupButton })
await el('timeline-toggle').onclick()
el('timeline-mode').onclick()
await el('folders-toggle').onclick()
el('folders-sort').value = 'bytes'
el('folders-sort').onchange()
await openSessions()
el('ws-name').value = '  A & <B>  '
el('ws-save').onclick()
assert.equal(el('ws-status').textContent, T.sessions.created)
el('ws-name').value = 'A & <B>'
el('ws-save').onclick()
assert.equal(el('ws-status').textContent, T.sessions.duplicate)
el('ws-rename').onclick()
assert.equal(el('ws-name').value, 'A & <B>')
el('ws-name').value = 'Research'
el('ws-save').onclick()
assert.equal(el('ws-status').textContent, T.sessions.renamed)
const [named] = ui.sessions.list()
assert.equal(named.name, 'Research')
assert.deepEqual(named.session.selected, [byFolder[0].path, byFolder[4].path])
assert.deepEqual(named.session.collapsed, ['/Fixture'])
assert.deepEqual(named.session.timeline, { expanded: true, daily: true })
assert.deepEqual(named.session.folders, { expanded: true, sort: 'bytes' })
el('ws-close').onclick()
el('result-layout').onclick()
ui.usePreset({ ...pin, query: 'unrelated' })
await settle()
check()
await openSessions()
el('ws-restore').onclick()
await settle()
assert.equal(el('q').value, savedFolders.query)
assert.deepEqual([...ui.state.kinds], ['pdf'])
assert.equal(ui.state.sort, 'largest')
assert.equal(ui.state.resultType, 'documents')
assert.equal(el('tag-filter').value, 'review')
assert.equal(ui.state.resultLayout, 'grouped')
assert.equal(el('result-group-body-' + resultGroupId('/Fixture')).hidden, true)
assert.equal(el('folders-panel').hidden, false)
assert.equal(el('folders-sort').value, 'bytes')
assert.equal(el('timeline-panel').hidden, false)
check(0, 4)
checkFocus(4)
ui.flushSession()
assert.deepEqual(ui.sessions.last(), named.session)

// A new automatic snapshot must leave the named version untouched.
el('clear-selection').onclick()
click(3, { check: true })
ui.flushSession()
assert.deepEqual(ui.sessions.last().selected, [byFolder[3].path])
assert.deepEqual(ui.sessions.list(), [named])
ui.api.takeLink = async () => null
ui.state.query = ''
ui.state.selectedPaths.clear()
await ui.startSearch(() => assert.fail('no link'))
await settle()
assert.equal(el('q').value, savedFolders.query)
check(3)
checkFocus(3)
ui.api.takeLink = async () => ({ query: 'handoff' })
let opened
await ui.startSearch(link => { opened = link; return true })
assert.deepEqual(opened, { query: 'handoff' })

// An index notification can refresh the same query between restore pages.
// An inserted file also moves the last selected path past its saved offset.
const shifted = [{ ...byFolder[0], path: '/Fixture/inserted.pdf' }, ...byFolder]
let releasePage, delayed = false
ui.api.search = async ({ offset, limit }) => {
  if (offset && !delayed) {
    delayed = true
    await new Promise(resolve => { releasePage = resolve })
  }
  return { ...page(shifted.slice(offset, offset + Math.min(2, limit))), total: shifted.length,
    result_counts: [shifted.length, 0, 0, 0, 0, 0] }
}
await openSessions()
el('ws-restore').onclick()
await settle()
assert.equal(typeof releasePage, 'function')
assert.equal(ui.state.selectedPaths.size, 0, 'no partial selection while restoring')
await ui.runSearch(true)
releasePage()
await settle()
assert.deepEqual([...ui.state.selectedPaths], named.session.selected)
checkFocus(5)

// After restoration has finished, a later index notification must not
// mistake a later-page selection for a deleted file and persist that loss.
await ui.runSearch(true)
ui.flushSession()
assert.deepEqual(ui.sessions.last().selected, named.session.selected, 'refresh keeps both pages in the automatic snapshot')
assert.deepEqual([...ui.state.selectedPaths], named.session.selected)
assert.equal(ui.state.selectionAnchor, byFolder[4].path)
check(1, 5)

// Refresh only the first page once the later path has been deselected.
click(5, { check: true })
await ui.runSearch(true)
assert.equal(ui.state.hits.length, 2)
check(1)
ui.flushSession()
assert.deepEqual(ui.sessions.last().selected, [byFolder[0].path])
assert.deepEqual(ui.sessions.list(), [named])

// A missing path is never replaced with the file now occupying its row.
ui.api.search = async () => ({ ...page(byFolder.slice(1).reverse()), total: 4 })
await openSessions()
el('ws-restore').onclick()
await settle()
check(0)
assert.deepEqual([...ui.state.selectedPaths], [byFolder[4].path])
assert.equal(ui.notices.at(-1), T.sessions.partial)
await openSessions()
el('ws-resume').checked = false
el('ws-resume').onchange()
ui.flushSession()
assert.equal(ui.sessions.last(), false)
assert.equal(ui.sessions.enabled(), false)
el('ws-remove').onclick()
assert.equal(ui.sessions.list().length, 1)
el('ws-cancel').onclick()
el('ws-remove').onclick()
el('ws-remove').onclick()
assert.equal(el('ws-status').textContent, T.sessions.removed)
assert.equal(el('ws-restore').disabled, true)
assert.deepEqual(ui.sessions.list(), [])
el('ws-close').onclick()

// Use the browser bridge's real annotation store and journal for this flow.
globalThis.window = {}
globalThis.location = { hash: '' }
const { api: previewApi } = await import('../app/ui/bridge.js?metadata')
for (const method of ['fileTags', 'previewMetadata', 'discardMetadata', 'commitMetadata', 'undoMetadata', 'transferLog']) {
  ui.api[method] = previewApi[method]
}
ui.api.search = async () => page(files)
Object.assign(ui.state, { query: 'metadata', resultTag: '', resultLayout: 'list', resultType: 'all', resultParent: null })
await ui.runSearch(true)
check()
assert.equal(T.metadata.title, 'Batch metadata')
const [a, b] = [files[0].path, files[4].path]
const readTags = path => ui.api.fileTags({ kind: 'read', paths: [path] })
await ui.api.fileTags({ kind: 'edit', paths: [a], add: ['old'], remove: [], note: 'first note' })
await ui.api.fileTags({ kind: 'edit', paths: [b], add: ['keep'], remove: [], note: 'other note' })
click(0, { check: true })
click(4, { check: true })
check(0, 4)
el('batch-metadata').onclick()
await wait(5)
assert.equal(document.activeElement, el('md-add'))
el('md-add').value = 'review，review'
el('md-remove').value = 'old'
el('md-mode').value = 'append'
el('md-mode').onchange()
el('md-note').value = 'second <line>'
el('md-color').value = 'blue'
await el('md-preview').onclick()
assert.equal(el('md-status').textContent, T.metadata.summary(2, 0))
assert.ok(el('md-fields').hidden && !el('md-apply').hidden && !el('md-apply').disabled)
const reviewMarkup = el('md-review').markup
for (const part of [a, '&lt;draft&gt;&amp;', 'first note', 'other note', 'second &lt;line&gt;', 'Before', 'After', 'Blue']) {
  assert.ok(reviewMarkup.includes(part), part)
}
assert.ok(!reviewMarkup.includes('<line>'))
assert.deepEqual(await ui.api.transferLog(), [])
assert.equal((await readTags(a)).note, 'first note')
await el('md-apply').onclick()
await settle()
assert.deepEqual(await readTags(a), { tags: ['review'], note: 'first note\nsecond <line>' })
assert.deepEqual(await readTags(b), { tags: ['keep', 'review'], note: 'other note\nsecond <line>' })
assert.equal(rows[0].getAttribute('data-marker'), 'blue')
assert.equal(rows[4].getAttribute('data-marker'), 'blue')
assert.ok(el('tag-filter').markup.includes('review'))
el('clear-selection').onclick()
check()
el('transfer-log').onclick()
await settle()
assert.ok(el('xf-history').markup.includes('Batch metadata'))
assert.ok(el('xf-list').markup.includes('Metadata updated'))
assert.ok(!el('xf-undo').hidden && el('xf-folder').hidden)
await el('xf-undo').onclick()
assert.equal(el('xf-status').textContent, T.metadata.undoHint)
assert.equal((await readTags(b)).note, 'other note\nsecond <line>')
await el('xf-undo').onclick()
await settle()
assert.equal(el('xf-status').textContent, T.file_transfer.undone(2, 0))
assert.ok(el('xf-undo').hidden)
assert.deepEqual(await readTags(a), { tags: ['old'], note: 'first note' })
assert.deepEqual(await readTags(b), { tags: ['keep'], note: 'other note' })
assert.ok(!rows[4].getAttribute('data-marker'))
assert.ok(!el('tag-filter').markup.includes('review'))
el('xf-close').onclick()

// Open the full index with no selection and a search that only shows one file.
assert.equal(T.board.title, 'Tag & color board')
ui.api.metadataBoard = async request => previewBoard(files, request)
ui.api.search = async () => ({ ...page([files[0]]), total: 1 })
await ui.runSearch(true)
check()
assert.ok(!el('metadata-board').disabled && !el('metadata-board').hidden)
await el('metadata-board').onclick()
await wait(5)
assert.equal(document.activeElement, el('mb-axis'))
assert.equal(el('mb-summary').textContent, T.board.summary(5, 5, 3, '85 B'))
assert.ok(el('mb-groups').markup.includes('Untagged'))
assert.ok(el('mb-files').markup.includes('&lt;draft&gt;&amp;'))
assert.ok(!el('mb-files').markup.includes('first note'))
el('mb-axis').value = 'note'
await el('mb-axis').onchange()
assert.ok(el('mb-groups').markup.includes('With notes'))
el('mb-note').value = 'with'
await el('mb-note').onchange()
assert.equal(el('mb-summary').textContent, T.board.summary(2, 5, 1, '34 B'))
el('mb-page-all').checked = true
el('mb-page-all').onchange()
assert.equal(el('mb-count').textContent, '2 selected')
await el('mb-edit').onclick()
assert.equal(document.body.children.length, 1)
el('md-add').value = 'from board'
el('md-color').value = 'purple'
await el('md-preview').onclick()
assert.equal(el('md-status').textContent, T.metadata.summary(2, 0))
assert.ok(el('md-review').markup.includes('first note') && el('md-review').markup.includes('other note'))
await el('md-apply').onclick()
await settle()
assert.equal(el('mb-note').value, 'with')
assert.equal(el('mb-edit').disabled, true)
assert.equal(el('mb-files').markup.match(/data-marker="purple"/g).length, 2)
assert.ok(el('tag-filter').markup.includes('from board'))
assert.equal(rows[0].getAttribute('data-marker'), 'purple')
assert.deepEqual(ui.state.selectedPaths, new Set())
el('mb-close').onclick()
assert.equal(document.activeElement, el('metadata-board'))
assert.equal(document.body.children.length, 0)
el('transfer-log').onclick()
await settle()
await el('xf-undo').onclick()
await el('xf-undo').onclick()
await settle()
el('xf-close').onclick()
await el('metadata-board').onclick()
assert.ok(!el('mb-files').markup.includes('purple') && !el('mb-tag').markup.includes('from board'))
assert.deepEqual(await readTags(b), { tags: ['keep'], note: 'other note' })
el('mb-close').onclick()

// Exercise the real toolbar, selection, refreshed search and session undo.
const catalog = structuredClone(files)
for (const file of catalog) file.mtime = new Date(2024, 1, 29, 23, 50).getTime() / 1000
const bytes = new Map(catalog.map(file => [file.path, 'synthetic-' + file.id]))
const beforeRename = structuredClone({ catalog, bytes })
Object.assign(ui.api, mockRename(catalog, bytes))
ui.api.search = async () => page(structuredClone(catalog))
Object.assign(ui.state, { query: 'rename', resultTag: '', resultType: 'all', resultParent: null })
await ui.runSearch(true)
check()
assert.equal(T.rename.title, 'Batch rename')
assert.equal(T.rename.regex, 'Regular expression')
assert.equal(T.rename.apply, 'Apply rename')
assert.equal(T.rename.undo, 'Undo rename')
click(0, { check: true })
click(1, { check: true })
check(0, 1)
el('batch-rename').onclick()
el('rename-regex').checked = true
el('rename-find').value = '^([a-z]+)$'
el('rename-replacement').value = 'work-$1'
el('rename-caseMode').value = 'upper'
el('rename-dateFormat').value = 'compact'
el('rename-template').value = '{parent}_{modified}_{seq}_{name}'
el('rename-start').value = '7'
el('rename-fields').oninput()
await wait(220)
assert.equal(el('rename-status').textContent, '2 ready, 0 conflicting or unavailable.')
const expectedNames = ['Fixture_20240229_007_WORK-ALPHA', 'Fixture_20240229_008_WORK-BETA']
for (const part of ['/Fixture/alpha', '/Fixture/beta', ...expectedNames]) {
  assert.ok(el('rename-list').markup.includes(part), part)
}
assert.deepEqual({ catalog, bytes }, beforeRename)
assert.equal(el('rename-apply').disabled, false)
await el('rename-apply').onclick()
await settle()
assert.equal(el('rename-status').textContent, T.rename.result(2, 0))
assert.deepEqual(ui.state.hits.slice(0, 2).map(f => f.name), expectedNames)
assert.equal(bytes.get('/Fixture/' + expectedNames[0]), 'synthetic-1')
el('rename-close').onclick()
assert.equal(el('undo-rename').hidden, false)
el('undo-rename').onclick()
assert.ok(el('rename-fields').hidden)
await el('rename-undo').onclick()
await settle()
assert.equal(el('rename-status').textContent, T.rename.undone(2, false))
assert.deepEqual({ catalog, bytes }, beforeRename)
assert.deepEqual(ui.state.hits, beforeRename.catalog)
assert.equal(el('undo-rename').hidden, true)
el('rename-close').onclick()

// A single hit can still link to several files outside the current search.
ui.api.search = previewApi.search
ui.api.fileRelations = previewApi.fileRelations
ui.api.open = previewApi.open
let revealed
ui.api.reveal = async path => { revealed = path; await previewApi.reveal(path) }
// The prior session restored a PDF-only search. Start this scenario unfiltered.
Object.assign(ui.state, { query: 'Orbit brief.docx', kinds: new Set(), group: null, semantic: false,
  resultTime: null, resultTag: '', resultType: 'all', resultParent: null })
await ui.runSearch(true)
assert.equal(ui.state.hits.length, 1)
const orbit = ui.state.hits[0].path
assert.ok(orbit.endsWith('/Documents/Orbit/Orbit brief.docx'))
assert.equal(T.relations.title, 'Related files')
check()
click(0, { check: true })
check(0)
await el('file-relations').onclick()
await wait(5)
assert.equal(document.activeElement, el('fr-all'))
assert.equal(el('fr-all').textContent, 'All (3)')
assert.equal(el('fr-format').textContent, 'Other formats (1)')
assert.equal(el('fr-derived').textContent, 'Derivatives and exports (2)')
assert.equal(el('fr-folder').textContent, 'Same folder (2)')
assert.ok(el('fr-root').markup.includes(orbit))
assert.ok(el('fr-list').markup.includes('Possible derivative or export'))
assert.ok(el('fr-list').markup.includes('Agenda.md'))
const orbitPdf = orbit.replace('.docx', '.pdf')
const orbitPng = orbit.replace('/Documents/Orbit/Orbit brief.docx', '/Pictures/Exports/Orbit brief-export.png')
function follow(index, action) {
  const tag = [...el('fr-list').markup.matchAll(/<button\b[^>]+>/g)]
    .map(m => m[0]).find(t => t.includes('data-edge="' + index + '"') && t.includes('data-action="' + action + '"'))
  assert.ok(tag && !tag.includes('disabled'), action)
  const button = { dataset: { edge: index, action, generation: tag.match(/data-generation="(\d+)"/)[1] } }
  return el('fr-list').onclick({ target: { closest: () => button } })
}
await el('fr-format').onclick()
assert.ok(el('fr-list').markup.includes(orbitPdf))
assert.ok(!el('fr-list').markup.includes(orbitPng))
await follow(0, 'reveal')
assert.equal(revealed, orbitPdf)
await follow(0, 'explore')
assert.ok(el('fr-root').markup.includes(orbitPdf))
assert.ok(el('fr-list').markup.includes('Possible source') && el('fr-list').markup.includes(orbit))
await el('fr-back').onclick()
assert.equal(el('fr-format').getAttribute('aria-pressed'), 'true')
assert.ok(el('fr-root').markup.includes(orbit))
await el('fr-derived').onclick()
assert.ok(el('fr-list').markup.includes(orbitPng))
assert.ok(!el('fr-list').markup.includes('Agenda.md'))
await follow(1, 'open')
assert.equal((await previewApi.recentFiles())[0].path, orbitPng)
await el('fr-folder').onclick()
assert.ok(el('fr-list').markup.includes('Agenda.md'))
assert.ok(!el('fr-list').markup.includes(orbitPng))
el('fr-close').onclick()
assert.equal(document.activeElement, el('file-relations'))
assert.equal(ui.state.query, 'Orbit brief.docx')
assert.deepEqual([...ui.state.selectedPaths], [orbit])
check(0)
// Open the main builder, assemble a query, persist it through the real
// preview bridge, reopen it after a usage update and save over the same ID.
assert.equal(T.builder.title, 'Query builder')
for (const method of ['saveSavedSearch', 'recordSavedSearchUse', 'savedSearchFolders']) ui.api[method] = previewApi[method]
Object.assign(ui.state, { query: '', selectedPaths: new Set(), matchMode: 'all' })
ui.usePreset({ query: 'name:Orbit' })
await settle()
el('query-builder').onclick()
const qb = (row, action) => el('qb-tree').onclick({ target: { dataset: { row, action } } })
const qbValue = (row, value, tagName = 'INPUT') => el('qb-tree')[tagName === 'SELECT' ? 'onchange' : 'oninput']({
  target: { tagName, dataset: { row }, value },
})
assert.match(el('qb-tree').markup, /File name contains/)
qb(0, 'group')
qbValue(3, 'ext', 'SELECT')
qbValue(3, 'docx')
qb(2, 'condition')
qbValue(4, 'ext', 'SELECT')
qbValue(4, 'pdf')
qb(2, 'up')
assert.equal(el('qb-text').value, 'AND(OR(ext:"docx", ext:"pdf"), name:"Orbit")')
qb(4, 'in')
qb(4, 'out')
qb(3, 'remove')
assert.equal(el('qb-text').value, 'AND(OR(ext:"docx"), name:"Orbit")')
await wait(170)
assert.equal(el('qb-status').textContent, '1 match')
el('qb-name').value = 'Orbit review'
await el('qb-save').onclick()
await settle()
const storedQuery = ui.state.savedSearches.find(item => item.name === 'Orbit review')
assert.equal(storedQuery.query, 'AND(OR(ext:"docx"), name:"Orbit")')
assert.equal(ui.state.hits[0].path, orbit)
await ui.runSavedSearch(storedQuery)
await settle()
el('query-builder').onclick()
assert.equal(el('qb-name').value, 'Orbit review')
assert.equal(el('qb-text').value, storedQuery.query)
el('qb-text').value = 'NOT(OR())'
el('qb-text').oninput()
assert.equal(el('qb-save').disabled, true)
assert.equal(el('qb-status').textContent, T.builder.empty)
el('qb-text').value = 'name:Orbit AND NOT (ext:docx OR ext:png)'
el('qb-text').oninput()
assert.match(el('qb-tree').markup, /NOT · Exclude all/)
await el('qb-save').onclick()
await settle()
const updatedQuery = ui.state.savedSearches.filter(item => item.name === 'Orbit review')
assert.equal(updatedQuery.length, 1)
assert.equal(updatedQuery[0].id, storedQuery.id)
assert.equal(updatedQuery[0].query, 'AND(name:"Orbit", NOT(OR(ext:"docx", ext:"png")))')
assert.ok(ui.state.hits.some(hit => hit.ext === 'pdf'))
assert.ok(ui.state.hits.every(hit => !['png', 'docx'].includes(hit.ext)))
el('query-builder').onclick()
el('qb-reset').onclick()
qbValue(1, 'Orbit brief.docx')
el('qb-apply').onclick()
await settle()
assert.equal(ui.state.hits.length, 1)
assert.equal(ui.state.hits[0].path, orbit)
// A late count must not overwrite a newer syntax error or a closed dialog.
let resolveCount
ui.api.search = () => new Promise(resolve => { resolveCount = resolve })
el('query-builder').onclick()
await wait(160)
el('qb-text').value = 'NOT(size:bad)'
el('qb-text').oninput()
resolveCount({ total: 999 })
await settle()
assert.equal(el('qb-status').textContent, T.builder.size_value)
assert.equal(el('qb-apply').disabled, true)
el('qb-close').onclick()
assert.equal(document.activeElement, el('query-builder'))
ui.api.search = previewApi.search
console.log('Default English Query builder OK — live total, group edits, save, run, reopen, parse and update')
// A query created in the builder opens the same scoped hits on the board.
assert.equal(T.triage.title, 'Triage board')
assert.equal(el('triage-board').disabled, false)
el('triage-board').onclick()
assert.equal(el('tr-total').textContent, '1 of 1 loaded')
assert.ok(el('tr-list-review').markup.includes(orbit))
el('tr-close').onclick()
assert.equal(document.activeElement, el('triage-board'))

// Keep the search on page one and let the board fetch further hits on its own.
const triageFiles = Array.from({ length: 39 }, (_, i) => {
  const name = (i === 0 ? '<draft>&' : 'Plan-' + i) + '.txt'
  return { name, id: i + 1000, parent: '/Triage', path: '/Triage/' + name, size: 24, mtime: 1000, ext: 'txt', kind: 'document' }
})
const beforeTriage = structuredClone(triageFiles)
const triageReqs = []
const triageSearch = async (req, resultType, parent, tag, range) => {
  triageReqs.push({ req, resultType, parent, tag, range })
  return { hits: triageFiles.slice(req.offset, req.offset + 8), total: 39, took_us: 25,
    kind_counts: { document: 39 }, result_counts: [39, 0, 0, 0, 0, 0] }
}
ui.api.search = triageSearch
Object.assign(ui.state, { query: 'AND(ext:"txt", size:"<1KB")', kinds: new Set(['document']), sort: 'name',
  resultType: 'documents', resultParent: '/Triage', resultTag: 'Research', resultTime: { range: { after: 1, before: 2000 } } })
await ui.runSearch(true)
assert.equal(ui.state.hits.length, 8)
click(1, { check: true })
click(2, { check: true })
const mainPaths = [...ui.state.selectedPaths]
assert.deepEqual(mainPaths, [triageFiles[1].path, triageFiles[2].path])
const priorTags = [await readTags(mainPaths[0]), await readTags(mainPaths[1])]
el('triage-board').onclick()
const sizes = () => ['review', 'keep', 'archive', 'later'].map(lane => el('tr-size-' + lane).textContent)
const cardKey = (lane, index) => [...el('tr-list-' + lane).markup.matchAll(/data-pick="([^"]+)"/g)][index][1]
const press = (key, pick, options = {}) => {
  const target = { tagName: 'BUTTON', dataset: { pick } }
  return document.body.children.at(-1).onkeydown({ key, target, preventDefault() {}, ...options })
}
assert.equal(el('tr-count').textContent, '2 selected')
assert.equal(el('tr-total').textContent, '8 of 39 loaded')
assert.ok(el('tr-list-review').markup.includes('&lt;draft&gt;&amp;'))
assert.ok(!el('tr-list-review').markup.includes('<draft>'))
await el('tr-load').onclick()
assert.deepEqual(triageReqs.map(call => call.req.offset), [0, 8, 16, 24, 32])
for (const { req, resultType, parent, tag, range } of triageReqs) {
  assert.equal(req.query, 'AND(ext:"txt", size:"<1KB")')
  assert.deepEqual(req.kinds, ['document'])
  assert.equal(resultType, 'documents')
  assert.equal(parent, '/Triage')
  assert.equal(tag, 'Research')
  assert.deepEqual(range, { after: 1, before: 2000 })
}
assert.equal(el('tr-total').textContent, '39 of 39 loaded')
assert.equal(el('tr-page-review').textContent, '1 / 2')
el('tr-next-review').onclick()
assert.match(el('tr-list-review').markup, /Plan-38\.txt/)
el('tr-prev-review').onclick()
assert.deepEqual(sizes(), ['39', '0', '0', '0'])
el('tr-move-keep').onclick()
assert.equal(el('tr-status').textContent, 'Marked 2 files as Keep.')
assert.deepEqual(sizes(), ['37', '2', '0', '0'])
press('3', cardKey('keep', 0))
assert.deepEqual(sizes(), ['37', '0', '2', '0'])
press('4', cardKey('review', 0))
assert.deepEqual(sizes(), ['36', '0', '2', '1'])
assert.equal(el('tr-count').textContent, '2 selected')
const staleCard = cardKey('later', 0)
el('tr-list-later').onchange({ target: { dataset: { move: staleCard }, value: 'keep' } })
el('tr-list-later').onchange({ target: { dataset: { move: staleCard }, value: 'archive' } })
assert.deepEqual(sizes(), ['36', '1', '2', '0'])
await press('z', undefined, { ctrlKey: true })
assert.deepEqual(sizes(), ['36', '0', '2', '1'])
el('tr-filter-archive').value = 'plan-2'
el('tr-filter-archive').oninput()
assert.equal(el('tr-size-archive').textContent, '1 / 2')
assert.equal(el('tr-count').textContent, '1 selected')
assert.match(el('tr-list-archive').markup, /Plan-2\.txt/)
assert.doesNotMatch(el('tr-list-archive').markup, /Plan-1\.txt/)
el('tr-close').onclick()
assert.deepEqual(ui.state.hits, triageFiles.slice(0, 8))
assert.deepEqual([...ui.state.selectedPaths], mainPaths)
el('triage-board').onclick()
assert.deepEqual(sizes(), ['5', '0', '2', '1'])
assert.equal(el('tr-count').textContent, '2 selected')
el('tr-tags').value = 'Review, 待办，Review'
el('tr-tags').oninput()
await el('tr-tag').onclick()
assert.equal(el('tr-status').textContent, 'Added tags to 2 files.')
assert.equal(el('tr-undo').textContent, 'Undo tag batch')
for (const path of mainPaths) assert.deepEqual((await readTags(path)).tags, ['Review', '待办'])
await el('tr-undo').onclick()
assert.equal(el('tr-status').textContent, 'Undid changes to 2 files.')
assert.deepEqual([await readTags(mainPaths[0]), await readTags(mainPaths[1])], priorTags)
assert.equal(el('tr-undo').textContent, 'Undo batch')
await el('tr-undo').onclick()
assert.deepEqual(sizes(), ['6', '0', '2', '0'])
await el('tr-undo').onclick()
assert.deepEqual(sizes(), ['6', '2', '0', '0'])
await el('tr-undo').onclick()
assert.deepEqual(sizes(), ['8', '0', '0', '0'])
assert.equal(el('tr-undo').disabled, true)
el('tr-clear').onclick()
el('tr-filter-review').value = 'plan-3'
el('tr-filter-review').oninput()
el('tr-all-review').onclick()
assert.equal(el('tr-count').textContent, '1 selected')
el('tr-move-archive').onclick()
assert.equal(el('tr-size-review').textContent, '0 / 7')
assert.equal(el('tr-size-archive').textContent, '1')
el('tr-close').onclick()
await settle()
assert.deepEqual(triageFiles, beforeTriage)
assert.deepEqual([...ui.state.selectedPaths], mainPaths)
// Cancel an in-flight extension. A late response cannot append a page.
// A scope change after dispatch must reject even the final page.
let resolveTriagePage
ui.api.search = () => new Promise(resolve => { resolveTriagePage = resolve })
el('triage-board').onclick()
const canceledPage = el('tr-load').onclick()
assert.equal(el('tr-load').textContent, T.cancel)
await el('tr-load').onclick()
resolveTriagePage({ hits: triageFiles.slice(8), total: 39 })
await canceledPage
assert.equal(el('tr-total').textContent, '8 of 39 loaded')
const changedPage = el('tr-load').onclick()
ui.state.resultTag = 'Changed'
resolveTriagePage({ hits: triageFiles.slice(8), total: 39 })
await changedPage
assert.equal(el('tr-total').textContent, '8 of 39 loaded', 'ignore a final page after scope changed')
assert.equal(el('tr-status').textContent, T.triage.changed)
el('tr-close').onclick()
ui.state.resultTag = 'Research'
ui.api.search = triageSearch
// Hit testing, keyboard guards and local labels use the same handlers
// when the language is switched. The underlying decisions are language-free.
document.documentElement = {}
for (const locale of ['zh', 'zh-TW', 'en']) {
  setLanguage(locale)
  el('triage-board').onclick()
  el('tr-clear').onclick()
  const list = el('tr-list-review')
  const pick = cardKey('review', 0)
  list.onclick({ target: { closest: () => ({ dataset: { pick } }) } })
  assert.equal(el('tr-count').textContent, T.selection_count('1'))
  assert.match(list.markup, /aria-pressed="true"/)
  const one = cardKey('review', 0)
  press('2', pick) // detached card
  press('2', one, { isComposing: true })
  press('2', one, { repeat: true })
  press('2', one, { target: { tagName: 'INPUT' } })
  assert.equal(el('tr-size-keep').textContent, '0')
  el('tr-move-keep').onclick()
  assert.equal(el('tr-status').textContent, T.triage.moved('1', T.triage.keep))
  assert.ok(el('tr-list-keep').markup.includes(T.triage.review))
  await press('z', undefined, { metaKey: true })
  assert.equal(el('tr-status').textContent, T.triage.undone('1'))
  el('tr-close').onclick()
}
const decisionKey = 'lumen.result-triage.v1'
const originalDecisions = storage.get(decisionKey)
storage.set(decisionKey, 'broken')
el('triage-board').onclick()
assert.equal(el('tr-status').textContent, T.triage.storage)
assert.equal(el('tr-move-archive').disabled, true)
assert.equal(el('tr-tag').disabled, true)
assert.equal(el('tr-undo').disabled, true)
press('3')
el('tr-close').onclick()
assert.equal(storage.get(decisionKey), 'broken')
storage.set(decisionKey, originalDecisions)
assert.deepEqual(triageFiles, beforeTriage)
console.log('Default English Triage board OK — builder handoff, scoped paging, keyboard and buttons, filters, Archive state only, reopen, batch tags and undo')
console.log('Main result handlers OK — related files across the index with filters, traversal, reveal and open, regex/template batch rename and toolbar undo, workspace sessions, tag and color board, reviewed batch metadata and undo, folder drill-down, selection, paging, focus, copy, download, duplicate groups, cancellation, resets and quoted query with virtual UI')
