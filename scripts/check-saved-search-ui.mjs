// Node 24. Run the main window's preset form and click handlers against the
// browser bridge with an in-memory store. No native startup or real files.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { T, setLanguage } from '../app/ui/i18n.js'
import { collectionCards, presetInput, presetRequest } from '../app/ui/presets.js'
import { markdownFileList } from '../app/ui/result-selection.js'

const storage = new Map()
let failWrite = false, dialog
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) {
    if (failWrite) throw new Error('simulated storage failure')
    storage.set(key, String(value))
  },
}
globalThis.addEventListener = () => {}

// Only model the controls used by the form, saved row and collection header.
// Derive defaults from the HTML so a missing checked/selected flag fails.
const decode = s => s.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
  .replaceAll('&#39;', "'").replaceAll('&amp;', '&')
function element(html = '') {
  const controls = new Map(), classes = new Set()
  const input = tag => ({ value: decode(tag.match(/value="([^"]*)"/)?.[1] ?? ''), focus() {} })
  const kinds = []
  for (const [tag] of html.matchAll(/<input [^>]+>/g)) {
    const item = input(tag)
    if (tag.includes('name="kind"')) kinds.push({ ...item, checked: tag.includes(' checked') })
    else controls.set('#' + tag.match(/id="([^"]*)"/)[1], item)
  }
  for (const [, id, options] of html.matchAll(/<select id="([^"]+)"[^>]*>(.*?)<\/select>/gs)) {
    const tags = options.match(/<option [^>]+>/g)
    controls.set('#' + id, input(tags.find(tag => tag.includes(' selected')) || tags[0]))
  }
  const copy = html.match(/<button [^>]*id="collection-copy-markdown"[^>]*>([^<]*)<\/button>/)
  if (copy) {
    controls.set('#collection-copy-markdown', {
      disabled: /\sdisabled\b/.test(copy[0]), textContent: copy[1], isConnected: true,
      focus() { document.activeElement = this },
    })
  }
  const root = {
    html, kinds, children: [], dataset: {}, innerHTML: '', listeners: {},
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
    append(item) { this.children.push(item) },
    remove() { if (this === dialog) dialog = null },
    addEventListener(type, listener) { this.listeners[type] = listener },
    querySelector(selector) {
      if (selector === 'form') return this
      if (selector.startsWith('#preset-') || selector === '[data-a="delete"]' && !html.includes('data-a="delete"')) {
        return controls.get(selector) ?? null
      }
      if (!controls.has(selector)) controls.set(selector, element())
      return controls.get(selector)
    },
    querySelectorAll(selector) {
      if (selector === 'input[name="kind"]:checked') return kinds.filter(k => k.checked)
      if (selector !== '[data-a="delete"]') return []
      this.buttons = [...this.innerHTML.matchAll(/class="saved-item" data-id="([^"]+)"/g)].map(([, id]) => {
        const button = element(), item = { dataset: { id } }
        button.closest = s => s === '.saved-item' ? item : button
        return button
      })
      return this.buttons
    },
  }
  if (html.includes('data-a="delete"')) controls.set('[data-a="delete"]', element())
  return root
}
globalThis.document = {
  body: { classList: { add() {} }, append(modal) { dialog = modal } },
  documentElement: {}, getElementById: () => null, querySelector: () => null,
  createElement: () => ({ set innerHTML(html) { this.content = { firstElementChild: element(html) } } }),
}
const entry = new URL('../app/ui/app.js', import.meta.url)
const hooks = registerHooks({
  load(url, context, next) {
    if (url !== entry.href) return next(url, context)
    const code = readFileSync(entry, 'utf8')
    const end = code.indexOf('\nstartupFrame()')
    assert.ok(end > 0)
    return { format: 'module', shortCircuit: true, source: code.slice(0, end) + `
      export { api, state, presets, presetDialog, canSaveSearch, savedSearchesView, viewCollections, viewUserCollection, viewCollection }
      export let renders = 0, toastAction, lastAction
      export const messages = []
      render = () => { renders++ }
      movePill = () => {}
      toast = (message, action) => { messages.push(message); toastAction = action }
      act = (...args) => { lastAction = args }
    ` }
  },
})
const ui = await import(entry).finally(() => hooks.deregister())
const { state, api, messages } = ui
assert.match(readFileSync(entry, 'utf8'), /\$\('#save-search'\)\.onclick = \(\) => presetDialog\('search'\)/)
state.snapshot = await ui.presets.initialize(api.snapshot())
state.ready = true

// Exercise the Collections landing page transfer controls against the same
// in-memory bridge. An empty named-collection list disables only export, while
// import remains available and reports duplicate names without overwriting.
const transferView = element()
state.userCollections = []
const transferLoad = ui.viewCollections(transferView)
const transferHead = transferView.children[0]
assert.match(transferHead.html, /id="smart-collection-export"[^>]* disabled/)
assert.match(transferHead.html, /id="smart-collection-import"/)
await transferLoad
const transferPicker = transferView.querySelector('#smart-collection-import-file')
const transferPayload = () => JSON.stringify({
  format: 'lumen-finder.smart-collections', version: 1,
  collections: [{ name: 'Imported invoices', query: 'invoice', kinds: ['pdf'], sort: 'recent' }],
})
transferPicker.files = [{ arrayBuffer: async () => new TextEncoder().encode(transferPayload()).buffer }]
await transferPicker.onchange()
assert.equal(state.userCollections[0].name, 'Imported invoices')
transferPicker.files = [{ arrayBuffer: async () => new TextEncoder().encode(transferPayload()).buffer }]
await transferPicker.onchange()
assert.match(messages.at(-1), /0 added.*1 duplicate .*skipped/)
await ui.presets.collections(api.deleteUserCollection(state.userCollections[0].id))

const field = key => dialog.querySelector('#preset-' + key)
const save = () => dialog.onsubmit({ preventDefault() {} })
const click = button => button.onclick({ stopPropagation() {} })
const reopen = async id => (await import('../app/ui/bridge.js?reload-' + id)).api
assert.equal(ui.canSaveSearch(), false)
state.query = '  "sample" after:2025 <tag>  '
state.kinds = new Set(['pdf', 'image'])
state.sort = 'recent'
assert.ok(ui.canSaveSearch())
ui.presetDialog('search')
assert.equal(field('destination').value, 'search')
assert.equal(field('query').value, state.query)
field('name').value = '   '
await save()
assert.equal(dialog.querySelector('.preset-error').textContent, T.preset_name_required)
assert.deepEqual(await api.savedSearches(), [])
field('name').value = '  Test <&>  '
const pending = save()
await save()
await pending
assert.equal(state.savedSearches.length, 1, 'a repeated submit must not create a second rule')
const first = state.savedSearches[0]
assert.deepEqual(first, { id: first.id, name: 'Test <&>', query: state.query.trim(), kinds: ['pdf', 'image'], sort: 'recent', semantic: false })
assert.deepEqual(await (await reopen(1)).savedSearches(), [first])
assert.equal(dialog, null)

// Click through the saved row, then rename without reading the active search.
state.query = 'unrelated'
state.sort = 'largest'
state.kinds.clear()
const list = ui.savedSearchesView().querySelector('.saved-search-list')
assert.match(list.innerHTML, /Test &lt;&amp;&gt;/)
assert.match(list.innerHTML, /&lt;tag&gt;/)
const row = list.buttons[0]
row.dataset.a = 'run'
await list.onclick({ target: row })
assert.equal(ui.renders, 1)
assert.equal(state.query, first.query)
assert.deepEqual([...state.kinds], first.kinds)
assert.equal(state.sort, first.sort)
state.kinds.clear()
state.query = ''
row.dataset.a = 'edit'
await list.onclick({ target: row })
assert.equal(field('destination'), null)
field('name').value = '改名'
await save()
const renamed = { ...first, name: '改名' }
assert.deepEqual(state.savedSearches, [renamed])
assert.deepEqual(await (await reopen(2)).savedSearches(), [renamed])

// A filter alone is a complete rule. Invalid or cleared conditions are not.
state.kinds.add('pdf')
state.sort = 'name'
assert.ok(ui.canSaveSearch())
setLanguage('zh-TW')
ui.presetDialog('search')
assert.ok(dialog.html.includes(T.preset_destination))
field('destination').value = 'collection'
field('name').value = '  測試合集  '
const pdf = dialog.kinds.find(k => k.value === 'pdf')
assert.ok(pdf.checked)
pdf.checked = false
await save()
assert.equal(dialog.querySelector('.preset-error').textContent, T.preset_conditions)
assert.deepEqual(await api.userCollections(), [])
pdf.checked = true
failWrite = true
await save()
assert.equal(dialog.querySelector('.preset-error').textContent, T.action_error)
assert.deepEqual(await api.userCollections(), [])
failWrite = false
await save()
const collection = state.userCollections[0]
assert.deepEqual(collection, { id: collection.id, name: '測試合集', query: '', kinds: ['pdf'], sort: 'name', semantic: false })
const restarted = await reopen(3)
assert.deepEqual(await restarted.userCollections(), [collection])
const matches = await restarted.search(presetRequest(collection))
assert.ok(matches.total > 0 && matches.hits.every(f => f.kind === 'pdf'))
assert.deepEqual(await restarted.savedSearches(), [renamed])

// The toast opens this exact collection even if the last visit was to another card.
state.collection = 'previous'
assert.equal(ui.toastAction.label, T.collection_open)
ui.toastAction.run()
assert.equal(state.view, 'collections')
assert.equal(state.customCollection, collection.id)
assert.equal(state.collection, null)
setLanguage('zh')
state.query = 'other'
state.kinds.clear()
const view = element()
await ui.viewUserCollection(view, collection.id)
const head = view.children[0]
head.querySelector('#open-collection').onclick()
assert.equal(state.query, '')
assert.deepEqual([...state.kinds], ['pdf'])
assert.equal(state.sort, 'name')
head.querySelector('#edit-collection').onclick()
assert.ok(dialog.html.includes(T.collection_edit_title))
field('name').value = '文档'
await save()
const edited = { ...collection, name: '文档' }
assert.deepEqual(await (await reopen(4)).userCollections(), [edited])
ui.presetDialog('collection', edited)
const remove = dialog.querySelector('[data-a="delete"]')
await click(remove)
assert.deepEqual(await api.userCollections(), [edited], 'first click must only arm deletion')
await click(remove)
assert.deepEqual(await api.userCollections(), [])
failWrite = true
await assert.rejects(api.deleteSavedSearch(first.id))
assert.deepEqual(await api.savedSearches(), [renamed])
failWrite = false
await click(row)
await click(row)
const final = await reopen(5)
assert.deepEqual(await final.userCollections(), [])
assert.deepEqual(await final.savedSearches(), [])

// Save a genuine keyword search as a collection. Keep terms, multiple kinds
// and sort when editing its name, even with a different search now active.
setLanguage('en')
state.query = 'invoice after:2025'
state.kinds = new Set(['pdf', 'spreadsheet'])
state.sort = 'recent'
ui.presetDialog('search')
field('destination').value = 'collection'
field('name').value = 'Invoices'
await save()
const [invoice] = await (await reopen(6)).userCollections()
assert.deepEqual(invoice, { id: invoice.id, name: 'Invoices', query: state.query, kinds: [...state.kinds], sort: state.sort, semantic: false })
state.query = 'unrelated'
state.kinds.clear()
state.sort = 'name'
ui.presetDialog('collection', invoice)
field('name').value = 'Bills'
await save()
assert.deepEqual(await (await reopen(7)).userCollections(), [{ ...invoice, name: 'Bills' }])
const details = element()
await ui.viewUserCollection(details, invoice.id)
details.children[0].querySelector('#open-collection').onclick()
assert.equal(state.query, invoice.query)
assert.deepEqual([...state.kinds], invoice.kinds)
assert.equal(state.sort, invoice.sort)

// Changing the dialog controls must leave the active query and filters intact.
ui.presetDialog('search')
field('name').value = 'Images only'
field('query').value = ''
field('sort').value = 'oldest'
for (const kind of dialog.kinds) kind.checked = kind.value === 'image'
await save()
const [images] = await (await reopen(8)).savedSearches()
assert.deepEqual(images, { id: images.id, name: 'Images only', query: '', kinds: ['image'], sort: 'oldest', semantic: false })
assert.equal(state.query, invoice.query)
assert.deepEqual([...state.kinds], invoice.kinds)
assert.equal(state.sort, invoice.sort)
await ui.presets.saved(api.deleteSavedSearch(images.id))

state.semantic = true
state.query = ''
assert.equal(ui.canSaveSearch(), false)
state.query = 'synthetic phrase'
ui.presetDialog('search')
assert.equal(field('destination'), null)
field('name').value = 'Meaning'
await save()
assert.equal(state.savedSearches[0].semantic, true)
ui.presetDialog('collection')
assert.equal(field('query').value, '', 'avoid converting a meaning search into a keyword rule')
dialog.querySelector('[data-a="cancel"]').onclick()
assert.equal(dialog, null)
assert.deepEqual(await api.userCollections(), [{ ...invoice, name: 'Bills' }])
for (const value of [{ kinds: ['unknown'] }, { kinds: ['pdf'], semantic: true }, { query: '  ' }]) {
  assert.throws(() => presetInput({ name: 'Empty', ...value }), /invalid_preset/)
}

// Bypass the write validator, just like an old snapshot. Exercise both
// click paths, the summary and the edit form without rewriting the store.
const legacy = { ...invoice, query: '  invoice  ', kinds: ['pdf', 'retired', 'pdf'], sort: 'retired' }
const saved = { ...legacy, semantic: 'false' }
const custom = { ...legacy, semantic: true }
state.snapshot.semanticReady = false
await ui.presets.initialize({ config: { saved_searches: [saved], user_collections: [custom] } })
const oldList = ui.savedSearchesView().querySelector('.saved-search-list')
oldList.buttons[0].dataset.a = 'run'
await oldList.onclick({ target: oldList.buttons[0] })
assert.equal(state.sort, 'relevance')
assert.equal(state.query, 'invoice')
assert.deepEqual([...state.kinds], ['pdf'])
assert.equal(state.semantic, false)
assert.ok(oldList.innerHTML.includes(T.sort.relevance))
state.sort = 'largest'
const oldDetails = element()
const search = api.search
let detailRequest
api.search = request => { detailRequest = request; return search(request) }
await ui.viewUserCollection(oldDetails, custom.id)
api.search = search
assert.deepEqual(detailRequest, { query: 'invoice', kinds: ['pdf'], sort: 'relevance', limit: 300, offset: 0 })
oldDetails.children[0].querySelector('#open-collection').onclick()
assert.equal(state.sort, 'relevance')
assert.equal(state.semantic, false, 'collections always use the keyword index')
assert.deepEqual([...state.kinds], ['pdf'])
assert.equal(saved.sort, 'retired')
assert.equal(custom.sort, 'retired')

await ui.presets.saved([
  { ...legacy, query: { text: 'ignored' }, kinds: ['image'] },
  { ...legacy, id: 'old-types', query: 'report', kinds: { pdf: true } },
  { ...legacy, id: 'meaning', semantic: true },
])
const malformed = ui.savedSearchesView().querySelector('.saved-search-list')
malformed.buttons[0].dataset.a = 'run'
await malformed.onclick({ target: malformed.buttons[0] })
assert.equal(state.query, '')
assert.deepEqual([...state.kinds], ['image'])
malformed.buttons[1].dataset.a = 'edit'
await malformed.onclick({ target: malformed.buttons[1] })
assert.equal(field('query').value, 'report')
assert.equal(field('sort').value, 'relevance')
assert.ok(dialog.kinds.every(k => !k.checked))
dialog.querySelector('[data-a="cancel"]').onclick()
malformed.buttons[2].dataset.a = 'run'
await malformed.onclick({ target: malformed.buttons[2] })
assert.equal(state.query, '', 'a real meaning search still requires semantic support')
state.snapshot.semanticReady = true
await malformed.onclick({ target: malformed.buttons[2] })
assert.equal(state.semantic, true)
assert.equal(state.query, 'invoice')

// Dropping the last obsolete filter must not turn a rule into an unfiltered
// search. Keep the collection editable and the active search intact.
const obsolete = { ...legacy, query: '', kinds: ['retired'] }
await ui.presets.collections([obsolete])
const empty = element()
api.search = () => assert.fail('empty collection must not query the whole index')
await ui.viewUserCollection(empty, obsolete.id)
api.search = search
empty.children[0].querySelector('#open-collection').onclick()
assert.equal(state.query, 'invoice')
assert.equal(state.semantic, true)
empty.children[0].querySelector('#edit-collection').onclick()
assert.equal(field('name').value, obsolete.name)
dialog.querySelector('[data-a="cancel"]').onclick()
assert.deepEqual(await collectionCards(api, [obsolete, { ...obsolete, kinds: null }]), [null, null])

// Use the actual detail views and rendered row order, with an in-memory clipboard.
const writes = []
let writeResult
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: {
  writeText(text) { writes.push(text); return writeResult },
} } })
state.view = 'collections'
state.hits = [{ path: '/virtual/unrelated-search.pdf' }]
state.selectedPaths = new Set([state.hits[0].path])

async function collectionPage(rule) {
  const view = element()
  state.userCollections = rule ? [rule] : []
  state.customCollection = rule?.id ?? null
  state.collection = rule ? null : 'invoices'
  const loading = rule ? ui.viewUserCollection(view, rule.id) : ui.viewCollection(view, state.collection)
  const [header, scroll] = view.children
  const copy = header.querySelector('#collection-copy-markdown')
  assert.equal(copy.disabled, true, 'disabled until the current rows arrive')
  assert.equal(copy.onclick, undefined)
  assert.match(header.html, /aria-describedby="collection-copy-status"/)
  assert.match(header.html, /id="collection-copy-status" role="status"/)
  await loading
  const list = scroll.querySelector('#list')
  const paths = [...list.innerHTML.matchAll(/data-path="([^"]*)"/g)].map(m => decode(m[1]))
  const status = header.querySelector('#collection-copy-status').textContent
  return { header, scroll, list, copy, paths, status }
}

async function checkCopy({ copy, list, paths }, expected) {
  const before = structuredClone(state), renders = ui.renders, html = list.innerHTML
  const count = writes.length, messages = ui.messages.length
  assert.equal(copy.disabled, false)
  copy.focus()
  await click(copy)
  assert.equal(writes.length, count + 1)
  assert.equal(writes.at(-1), expected)
  assert.equal(writes.at(-1).split('\n').length, paths.length)
  assert.equal(ui.messages.length, messages + 1)
  assert.equal(ui.messages.at(-1), T.file_list_copied(paths.length))
  assert.equal(document.activeElement, copy)
  assert.equal(ui.renders, renders)
  assert.equal(list.innerHTML, html)
  assert.deepEqual(state, before, 'copy leaves search, selection and collection rules intact')
}

// The preview bridge filters and orders its synthetic index. The same query
// without the PDF filter also exercises a total larger than the displayed page.
const contracts = { ...invoice, query: '合同', kinds: ['pdf'], sort: 'oldest' }
for (const rule of [contracts, { ...contracts, kinds: [], sort: 'name' }]) {
  const expected = await search(presetRequest(rule))
  if (rule.kinds.length) {
    assert.ok(expected.hits.length > 1 && expected.hits.every(f => f.kind === 'pdf'))
  } else {
    assert.ok(expected.total > 300)
    assert.equal(expected.hits.length, 300)
  }
  let queries = 0
  api.search = request => { queries++; return search(request) }
  const page = await collectionPage(rule)
  assert.deepEqual(page.paths, expected.hits.map(f => f.path))
  assert.equal(page.header.querySelector('#col-count').textContent, T.files(String(expected.total)))
  if (expected.total > 300) assert.equal(page.status, T.collection_copy_limit(300))
  await checkCopy(page, markdownFileList(expected.hits))
  assert.equal(queries, 1, 'copy must not repeat or expand the collection search')
  api.search = search
}

// Identical names, different paths, non-alphabetic order and a newline in
// each filename. Check literal Markdown independently of the formatter.
const fileName = '[A] *x_1*\n&.pdf'
const escapedName = '\\[A\\] \\*x\\_1\\*<br>&amp;\\.pdf'
const rows = ['/virtual/Z & <報告>', '/virtual/A|B'].map(parent => ({
  name: fileName, path: parent + '/' + fileName, parent, kind: 'pdf', size: 42, mtime: 1234,
}))
const expectedList = ['Z &amp; \\<報告\\>', 'A\\|B'].map(folder =>
  '- ' + escapedName + ' — /virtual/' + folder + '/' + escapedName).join('\n')
let items = rows
api.collection = async (id, limit) => {
  assert.equal(id, 'invoices')
  assert.equal(limit, 300)
  return items
}
api.collections = async () => [{ id: 'invoices', files: 401 }]
const labels = {
  en: ['Copy Markdown list', 'No files to copy in this collection.', 'Only the 2 files shown will be copied.'],
  zh: ['复制 Markdown 清单', '此合集中没有可复制的文件。', '仅复制当前显示的 2 个文件。'],
  'zh-TW': ['複製 Markdown 清單', '此合集中沒有可複製的檔案。', '僅複製目前顯示的 2 個檔案。'],
}
for (const [locale, [label, hint, limit]] of Object.entries(labels)) {
  setLanguage(locale)
  items = rows
  const page = await collectionPage()
  assert.equal(page.copy.textContent, label)
  assert.equal(page.status, limit)
  assert.deepEqual(page.paths, rows.map(f => f.path))
  await checkCopy(page, expectedList)
  const row = element()
  row.dataset.path = page.paths[1]
  page.scroll.listeners.dblclick({ target: { closest: () => row } })
  assert.deepEqual(ui.lastAction, ['open', page.paths[1], false])
  writeResult = Promise.reject(new Error('simulated clipboard failure'))
  await click(page.copy)
  assert.equal(ui.messages.at(-1), T.file_list_copy_failed)
  assert.equal(document.activeElement, page.copy)
  writeResult = undefined
  await checkCopy(page, expectedList)

  items = []
  const count = writes.length
  for (const rule of [null, { ...contracts, query: 'missing-synthetic-contract-9f2' }]) {
    const blank = await collectionPage(rule)
    assert.equal(blank.copy.textContent, label)
    assert.equal(blank.copy.disabled, true)
    assert.equal(blank.copy.onclick, undefined)
    assert.equal(blank.status, hint)
    assert.ok(blank.list.innerHTML.includes(T.collection_empty_title))
    assert.equal(blank.list.innerHTML.includes('id="empty-edit"'), !!rule)
    if (rule) {
      blank.scroll.querySelector('#empty-edit').onclick()
      assert.equal(field('query').value, rule.query)
      dialog.querySelector('[data-a="cancel"]').onclick()
    }
  }
  assert.equal(writes.length, count)
}

// An unavailable summary must not disable the visible rows.
setLanguage('en')
api.collections = async () => { throw new Error('simulated summary failure') }
items = rows.slice(0, 1)
const single = await collectionPage()
assert.equal(single.header.querySelector('#col-count').textContent, T.files('1'))
assert.ok(!single.status)
await checkCopy(single, expectedList.split('\n')[0])
assert.equal(ui.messages.at(-1), 'Markdown list copied (1 file).')

// Old clipboard responses must not replace newer feedback or follow navigation.
items = rows
const current = await collectionPage()
for (const leave of [false, true]) {
  const delayed = Promise.withResolvers()
  writeResult = delayed.promise
  const slow = click(current.copy)
  writeResult = undefined
  if (leave) {
    current.header.querySelector('.back').onclick()
    assert.equal(state.collection, null)
    current.copy.isConnected = false
  } else await checkCopy(current, expectedList)
  const count = ui.messages.length
  delayed.reject(new Error('outdated write'))
  await slow
  assert.equal(ui.messages.length, count)
}
console.log('Saved search UI OK — presets, filters, edits and collection Markdown (order, 300-row limit, escaping, empty states, focus, actions, clipboard races and 3 locales)')
