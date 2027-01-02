// Node 24. Run the main window's preset form and click handlers against the
// browser bridge with an in-memory store. No native startup or real files.
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { T, setLanguage } from '../app/ui/i18n.js'
import { SAVED_SEARCH_LIMIT, collectionCards, filterSavedSearches, presetInput, presetRequest, savedSearchLastUsedCounts, savedSearchNameKey, savedSearchUsageCounts } from '../app/ui/presets.js'
import { markdownFileList } from '../app/ui/result-selection.js'

const storage = new Map()
let failWrite = false, failDownload = false, dialog, savedPanel
const downloads = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) {
    if (failWrite) throw new Error('simulated storage failure')
    storage.set(key, String(value))
  },
}
let mainStorage, mainKeydown, mainFocus, mainVisibility
globalThis.addEventListener = (name, listener) => {
  if (name === 'storage') mainStorage ??= listener
  if (name === 'keydown') mainKeydown ??= listener
  if (name === 'focus') mainFocus ??= listener
  if (name === 'visibilitychange') mainVisibility ??= listener
}

// Only model the controls used by the form, saved row and collection header.
// Derive defaults from the HTML so a missing checked/selected flag fails.
const decode = s => s.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
  .replaceAll('&#39;', "'").replaceAll('&amp;', '&')
// Model h() for the nested section/div fixtures. Siblings after the root
// closing tag must not appear in the returned element's controls.
function firstElement(html) {
  const tag = html.match(/^<([\w-]+)/)?.[1]
  let depth = 0
  for (const match of html.matchAll(new RegExp('<(/?)' + tag + '\\b[^>]*>', 'g'))) {
    depth += match[1] ? -1 : 1
    if (!depth) return element(html.slice(0, match.index + match[0].length))
  }
  return element(html)
}
function element(html = '') {
  const controls = new Map(), classes = new Set()
  const input = tag => ({ value: decode(tag.match(/value="([^"]*)"/)?.[1] ?? ''), checked: tag.includes(' checked'), focus() {} })
  const kinds = []
  for (const [tag] of html.matchAll(/<input [^>]+>/g)) {
    const item = input(tag)
    if (tag.includes('name="kind"')) kinds.push({ ...item, checked: tag.includes(' checked') })
    else controls.set('#' + tag.match(/id="([^"]*)"/)[1], item)
  }
  for (const [, tag, attrs, id, text] of html.matchAll(/<(button|span|div|p)\b([^>]* id="((?:saved-search|smart-collection)-[^"]+)"[^>]*)>([^<]*)<\/\1>/g)) {
    const control = { tag, attrs, textContent: decode(text), disabled: /\sdisabled\b/.test(attrs), isConnected: true }
    if (id === 'saved-search-delete-visible') {
      control.classList = element().classList
      Object.defineProperty(control, 'innerHTML', {
        get() { return this.textContent },
        set(value) { this.textContent = decode(value) },
      })
    }
    controls.set('#' + id, control)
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
    append(...items) { this.children.push(...items) },
    remove() { if (this === dialog) dialog = null },
    addEventListener(type, listener) { this.listeners[type] = listener },
    querySelector(selector) {
      if (selector === 'form') return this
      if (/^#(?:saved-search|smart-collection)-/.test(selector)) {
        return controls.get(selector) ?? this.children.map(child => child.querySelector(selector)).find(Boolean) ?? null
      }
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
        Object.defineProperty(item, 'isConnected', { get: () => this.buttons.includes(button) })
        button.closest = s => s === '.saved-item' ? item : button
        return button
      })
      return this.buttons
    },
  }
  if (html.includes('data-a="delete"')) controls.set('[data-a="delete"]', element())
  return root
}
const stage = { hidden: true }
const navKeys = Array.from({ length: 9 }, () => ({ hidden: false }))
const nav = { querySelectorAll: selector => selector === '.kbd' ? navKeys : [] }
globalThis.document = {
  body: { classList: { add() {} }, append(modal) { dialog = modal } },
  documentElement: {}, getElementById: id => id === 'stage' ? stage : null,
  querySelector: selector => selector === '.saved-searches' ? savedPanel
    : selector === '#nav' ? nav : selector.includes('aria-modal') ? dialog : null,
  createElement: tag => tag === 'a' ? {
    click() {
      if (failDownload) throw new Error('simulated download failure')
      downloads.push([this.download, resolveObjectURL(this.href)])
    },
    remove() { dialog = null },
  } : { set innerHTML(html) { this.content = { firstElementChild: firstElement(html) } } },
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
assert.equal(transferView.querySelector('#smart-collection-transfer-hint').textContent, T.collection_transfer_hint)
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
// These selectors can only find controls within h()'s first element or in
// explicitly appended siblings. A missing hint must fail even in the mock DOM.
const hintId = '#saved-search-transfer-hint'
assert.equal(firstElement('<section></section><span id="saved-search-transfer-hint">lost</span>').querySelector(hintId), null)
for (const locale of ['zh', 'zh-TW', 'en']) {
  setLanguage(locale)
  savedPanel = ui.savedSearchesView()
  const order = savedPanel.querySelector('#saved-search-order')
  assert.equal(order.value, 'original')
  assert.ok(savedPanel.html.includes(`aria-label="${T.saved_search_order}"`))
  for (const mode of ['original', 'recent', 'most']) {
    assert.ok(savedPanel.html.includes(`value="${mode}">${T['saved_search_order_' + mode]}</option>`))
  }
  const lastUsed = savedPanel.querySelector('#saved-search-last-used')
  assert.equal(lastUsed.value, 'all')
  assert.ok(savedPanel.html.includes(`aria-label="${T.saved_search_last_used_filter}" aria-describedby="saved-search-last-used-counts"`))
  for (const period of ['all', 'today', 'week', 'month', 'never']) {
    assert.ok(savedPanel.html.includes(`value="${period}">${T['saved_search_last_used_' + period]}</option>`))
  }
  const counts = savedPanel.querySelector('#saved-search-last-used-counts')
  assert.match(counts.attrs, /role="status" aria-live="polite"/)
  assert.equal(counts.textContent, T.saved_search_last_used_counts({ all: 0, today: 0, week: 0, month: 0, never: 0 }))
  lastUsed.value = 'today'
  lastUsed.onchange()
  assert.ok(savedPanel.querySelector('.saved-search-list').innerHTML.includes(T.saved_searches_empty))
  savedPanel.querySelector('#saved-search-clear').onclick()
  const hint = savedPanel.querySelector(hintId)
  const status = savedPanel.querySelector('#saved-search-transfer-status')
  assert.ok(hint && status, 'the transfer hint and live status must be rendered inside the saved searches section')
  assert.equal(hint.textContent, T.saved_search_transfer_hint)
  assert.match(T.saved_search_import_result(14, 25, 36), /14.*25.*36/)
  assert.ok(savedPanel.querySelector('.saved-search-list').innerHTML.includes(T.saved_searches_empty))
  assert.match(T.saved_searches_empty, /JSON/)
  assert.match(status.attrs, /role="status" aria-live="polite"/)
  for (const action of ['pin', 'unpin']) {
    const button = savedPanel.querySelector('#saved-search-' + action + '-visible')
    assert.match(button.attrs, /aria-describedby="saved-search-transfer-status"/)
    assert.equal(button.textContent, T['saved_search_' + action + '_visible'](0))
    await click(button)
    assert.equal(status.textContent, T.saved_search_pins_empty)
  }
  for (const action of ['export', 'export-visible', 'import']) {
    const button = savedPanel.querySelector('#saved-search-' + action)
    assert.ok(button, 'missing saved search action: ' + action)
    assert.equal(button.textContent, T['saved_search_' + action.replace('-', '_')])
    assert.match(button.attrs, /aria-describedby="saved-search-transfer-hint saved-search-transfer-status"/)
    assert.equal(button.disabled, action === 'export')
  }
  assert.notEqual(T.saved_search_export_visible, T.saved_search_export)
}
async function downloadVisibleSearches() {
  const before = downloads.length
  const button = savedPanel.querySelector('#saved-search-export-visible')
  assert.equal(button.disabled, false)
  await click(button)
  assert.equal(downloads.length, before + 1)
  const [name, file] = downloads.at(-1)
  assert.equal(name, 'lumen-saved-searches-visible.json')
  assert.equal(file.type, 'application/json;charset=utf-8')
  return file
}
const exportButton = savedPanel.querySelector('#saved-search-export')
const importButton = savedPanel.querySelector('#saved-search-import')
const picker = savedPanel.querySelector('#saved-search-import-file')
const status = savedPanel.querySelector('#saved-search-transfer-status')
const selectFile = payload => {
  picker.value = 'virtual.json'
  picker.files = [{ arrayBuffer: async () => typeof payload === 'string' ? new TextEncoder().encode(payload).buffer : payload }]
  return picker.onchange()
}
let opened = 0
picker.click = () => { opened++ }
await click(exportButton)
assert.equal(downloads.length, 0)
await click(importButton)
assert.equal(opened, 1)
const importBatch = api.importSavedSearches
const searchBackup = searches => JSON.stringify({ format: 'lumen-finder.saved-searches', version: 1, searches })
const phrase = { name: 'Café', query: 'coffee <&>', kinds: [], sort: 'relevance', semantic: true }
const photos = { name: 'Photos', query: '', kinds: ['image'], sort: 'recent', semantic: false }
let batchAttempts = 0
api.importSavedSearches = searches => { batchAttempts++; return importBatch(searches) }
for (const [payload, expected] of [
  [searchBackup([phrase]) + '}', T.saved_search_import_invalid_json],
  [JSON.stringify({ ...JSON.parse(searchBackup([phrase])), version: 99 }), T.saved_search_import_invalid_format],
  [searchBackup({ first: phrase }), T.saved_search_import_invalid_format],
  ['{', T.saved_search_import_invalid_json], [transferPayload(), T.saved_search_import_invalid_format],
  [Uint8Array.of(0xff).buffer, T.saved_search_import_read_failed],
]) {
  await selectFile(payload)
  assert.equal(picker.value, '')
  assert.equal(status.textContent, expected)
  assert.equal(importButton.disabled, false)
  assert.equal(exportButton.disabled, true)
  assert.deepEqual(await api.savedSearches(), [])
}
assert.equal(batchAttempts, 0, 'reject the whole file before sending any entries to the writer')
api.importSavedSearches = importBatch
failWrite = true
await selectFile(searchBackup([phrase, photos]))
failWrite = false
assert.equal(status.textContent, T.saved_search_import_save_failed)
assert.deepEqual(state.savedSearches, [])
assert.deepEqual(await api.savedSearches(), [])
const importing = selectFile(searchBackup([
  { ...phrase, id: 'foreign', pinned: true, useCount: 20, lastUsedAt: 123 }, { ...phrase, name: 'Cafe\u0301', query: 'next' }, { ...phrase, query: '' }, photos,
]))
assert.equal(importButton.disabled, true)
assert.equal(exportButton.disabled, true)
const visibleExport = savedPanel.querySelector('#saved-search-export-visible')
assert.equal(visibleExport.disabled, true)
await click(visibleExport)
assert.equal(downloads.length, 0)
assert.equal(status.textContent, T.saved_search_importing)
await click(importButton)
assert.equal(opened, 1)
await importing
assert.equal(status.textContent, T.saved_search_import_result(3, 1, 0))
assert.match(status.textContent, /3 added.*1 invalid entry skipped.*0 over the limit/)
assert.equal(exportButton.disabled, false)
assert.equal(importButton.disabled, false)
const imported = await (await reopen('import')).savedSearches()
assert.deepEqual(imported, state.savedSearches)
assert.ok(imported.every(search => search.id.startsWith('search-')))
assert.deepEqual(imported.map(({ id, ...fields }) => fields), [
  phrase, { ...phrase, name: 'Cafe\u0301 (2)', query: 'next' }, photos,
])
assert.match(savedPanel.querySelector('.saved-search-list').innerHTML, /coffee &lt;&amp;&gt;/)
await selectFile(searchBackup([{ ...phrase, id: imported[1].id, query: 'changed' }]))
assert.equal(status.textContent, T.saved_search_import_result(1, 0, 0))
const afterCollision = await api.savedSearches()
assert.deepEqual(afterCollision.slice(0, 3), imported)
assert.equal(afterCollision[3].name, 'Café (3)')
assert.equal(afterCollision[3].query, 'changed')
await ui.presets.saved(api.deleteSavedSearch(afterCollision[3].id, afterCollision[3]))
await ui.presets.saved(api.deleteSavedSearch(imported[1].id, imported[1]))
failDownload = true
await click(exportButton)
failDownload = false
assert.equal(status.textContent, T.saved_search_export_failed)
assert.equal(dialog, null, 'the temporary download link was removed')
await click(exportButton)
assert.equal(status.textContent, T.saved_search_exported(2))
assert.equal(downloads.length, 1)
const [[filename, blob]] = downloads
assert.equal(filename, 'lumen-saved-searches.json')
assert.equal(blob.type, 'application/json;charset=utf-8')
assert.deepEqual(JSON.parse(await blob.text()), JSON.parse(searchBackup([phrase, photos].map(row => ({ ...row, pinned: false })))))
// Restore the filtered download through the actual picker and in-memory writer.
typeFilter(savedPanel.querySelector('#saved-search-filter'), ' CAFÉ ')
failDownload = true
await click(visibleExport)
failDownload = false
assert.equal(status.textContent, T.saved_search_export_failed)
assert.equal(downloads.length, 1)
assert.equal(dialog, null)
const filteredFile = await downloadVisibleSearches()
assert.equal(status.textContent, T.saved_search_exported(1))
savedPanel.querySelector('#saved-search-clear').onclick()
for (const rule of state.savedSearches) await ui.presets.saved(api.deleteSavedSearch(rule.id, rule))
assert.equal(exportButton.disabled, true, 'deleting the last search disables export without rebuilding the view')
assert.equal(status.textContent, '')
picker.files = [filteredFile]
await picker.onchange()
assert.equal(status.textContent, T.saved_search_import_result(1, 0, 0))
const [restoredSearch] = state.savedSearches
assert.notEqual(restoredSearch.id, imported[0].id)
assert.deepEqual(await api.savedSearches(), [{ id: restoredSearch.id, ...phrase }])
await ui.presets.saved(api.deleteSavedSearch(restoredSearch.id, restoredSearch))

// A write in another window while the file is being read wins its name.
// Only one batch crosses the bridge and its reply refreshes the entire panel.
const saveSearch = api.saveSavedSearch
const peer = await reopen('concurrent-writer')
for (const [write, name] of [[saveSearch, 'Café'], [peer.saveSavedSearch, 'Cafe\u0301']]) {
  const winner = { ...phrase, id: 'original', name, query: 'from the other window' }
  const attempts = []
  api.importSavedSearches = async searches => {
    attempts.push(searches)
    assert.deepEqual(state.savedSearches, [])
    await write(winner)
    return importBatch(searches)
  }
  try {
    await selectFile(searchBackup([phrase, photos]))
  } finally {
    api.importSavedSearches = importBatch
  }
  assert.deepEqual(attempts, [[phrase, photos]])
  assert.equal(status.textContent, T.saved_search_import_result(2, 0, 0))
  const persisted = await (await reopen('same-row-' + name)).savedSearches()
  assert.deepEqual(persisted, [winner, { ...phrase, name: 'Café (2)', id: persisted[1].id },
    { ...photos, id: persisted[2].id }])
  assert.deepEqual(state.savedSearches, persisted)
  for (const rule of persisted) await ui.presets.saved(api.deleteSavedSearch(rule.id, rule))
}

// A committed import still reports its counts when a follow-up read fails.
// Retrying the import in response to a false save error would create copies.
{
  const started = Promise.withResolvers(), resume = Promise.withResolvers()
  const read = api.savedSearches
  api.importSavedSearches = async entries => {
    started.resolve()
    await resume.promise
    return importBatch(entries)
  }
  try {
    const importing = selectFile(searchBackup([phrase, null]))
    await started.promise
    await ui.presets.saved(api.saveSavedSearch(photos))
    api.savedSearches = async () => { throw new Error('simulated refresh failure') }
    resume.resolve()
    await importing
    assert.equal(status.textContent, T.saved_search_import_result(1, 1, 0) + ' ' + T.saved_search_import_refresh_failed)
    assert.deepEqual((await read()).map(row => row.name), [photos.name, phrase.name])
  } finally {
    api.importSavedSearches = importBatch
    api.savedSearches = read
  }
  await ui.presets.refresh({ kind: 'saved_searches' })
  for (const row of state.savedSearches) await ui.presets.saved(api.deleteSavedSearch(row.id, row))
}

// Read the current list after acquiring the lock, even with a stale empty view.
const storeKey = 'lumen.preview.saved_searches'
const held = { ...phrase, name: ' Cafe\u0301 ', id: 'lock-holder', query: 'winner' }
const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
const originalSetItem = localStorage.setItem
try {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    async request(key, run) {
      assert.equal(key, storeKey)
      storage.set(key, JSON.stringify([held]))
      return run()
    },
  } })
  await selectFile(JSON.stringify([phrase]))
  assert.equal(status.textContent, T.saved_search_import_result(1, 0, 0))
  assert.deepEqual(state.savedSearches[0], held)
  assert.equal(state.savedSearches[1].name, 'Café (2)')
  assert.equal(exportButton.disabled, false)
  const added = state.savedSearches[1]
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
  await ui.presets.saved(api.deleteSavedSearch(added.id, added))
  failWrite = true

  // Simulate a caller changing a nested field while waiting for the lock.
  // The captured rule must still differ from the one in storage.
  const original = { ...held, kinds: [...held.kinds, 'image'] }
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    async request(key, run) {
      assert.equal(key, storeKey)
      original.kinds.pop()
      return run()
    },
  } })
  await assert.rejects(api.deleteSavedSearch(held.id, original), /saved_search_changed/)
  assert.deepEqual(original, held)
  assert.deepEqual(await api.savedSearches(), [held])

  // Without Web Locks, recheck the live list and report a lost write.
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
  const conflict = await saveSearch(phrase)
  assert.deepEqual(conflict, { status: 'duplicate', searches: [held] })
  failWrite = false
  localStorage.setItem = (key, value) => {
    originalSetItem(key, value)
    storage.set(key, JSON.stringify([held]))
  }
  await selectFile(searchBackup([photos]))
  assert.equal(status.textContent, T.saved_search_import_save_failed)
  assert.deepEqual(await api.savedSearches(), [held])
} finally {
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks)
  else delete navigator.locks
  localStorage.setItem = originalSetItem
  failWrite = false
}
await ui.presets.saved(api.deleteSavedSearch(held.id, held))

// Restore the actual download while the UI is rebuilt in another language.
const concurrent = { ...photos, id: 'other-window', sort: 'largest' }
const attempted = []
api.importSavedSearches = async searches => {
  attempted.push(searches)
  await saveSearch(concurrent)
  return importBatch(searches)
}
const restoring = selectFile(await blob.text())
setLanguage('zh-TW')
savedPanel = ui.savedSearchesView()
const newStatus = savedPanel.querySelector('#saved-search-transfer-status')
assert.equal(newStatus.textContent, T.saved_search_importing)
assert.equal(savedPanel.querySelector('#saved-search-import').disabled, true)
assert.equal(savedPanel.querySelector('#saved-search-export').disabled, true)
assert.equal(savedPanel.querySelector('#saved-search-export-visible').disabled, true)
assert.equal(savedPanel.querySelector('#saved-search-copy-markdown').disabled, true)
assert.equal(savedPanel.querySelector('#saved-search-pin-visible').disabled, true)
assert.equal(savedPanel.querySelector('#saved-search-unpin-visible').disabled, true)
assert.equal(savedPanel.querySelector('#saved-search-delete-visible').disabled, true)
await restoring
api.importSavedSearches = importBatch
assert.deepEqual(attempted, [[phrase, photos]])
assert.equal(newStatus.textContent, T.saved_search_import_result(2, 0, 0))
assert.equal(state.savedSearches[2].name, 'Photos (2)')
assert.equal(savedPanel.querySelector('#saved-search-import').disabled, false)
assert.equal(savedPanel.querySelector('#saved-search-export').disabled, false)
assert.equal(savedPanel.querySelector('#saved-search-export-visible').disabled, false)
assert.equal(savedPanel.querySelector('#saved-search-copy-markdown').disabled, false)
assert.deepEqual(state.savedSearches[0], concurrent)
assert.notEqual(state.savedSearches[1].id, imported[0].id)
for (const rule of state.savedSearches) await ui.presets.saved(api.deleteSavedSearch(rule.id, rule))
// The picker, manual form and Duplicate button must all enforce the same
// limit. Count invalid entries even after the final slot has been filled.
const nearCapacity = Array.from({ length: SAVED_SEARCH_LIMIT - 1 },
  (_, i) => ({ ...photos, id: 'full-' + i, name: 'Full ' + i }))
storage.set(storeKey, JSON.stringify(nearCapacity))
const fullPicker = savedPanel.querySelector('#saved-search-import-file')
fullPicker.files = [{ arrayBuffer: async () => new TextEncoder().encode(searchBackup([phrase, photos, null])).buffer }]
await fullPicker.onchange()
assert.equal(newStatus.textContent, T.saved_search_import_result(1, 1, 1))
assert.equal(state.savedSearches.length, SAVED_SEARCH_LIMIT)
const fullBytes = storage.get(storeKey)
const fullList = savedPanel.querySelector('.saved-search-list')
const duplicateAtLimit = fullList.buttons[0]
duplicateAtLimit.dataset.a = 'duplicate'
await fullList.onclick({ target: duplicateAtLimit })
assert.equal(messages.at(-1), T.saved_search_limit)
ui.presetDialog('search')
field('name').value = 'One more'
field('query').value = 'virtual'
await save()
assert.equal(dialog.querySelector('.preset-error').textContent, T.saved_search_limit)
await click(dialog.querySelector('[data-a="cancel"]'))
assert.equal(storage.get(storeKey), fullBytes)
storage.set(storeKey, '[]')
await ui.presets.refresh({ kind: 'saved_searches' })
setLanguage('en')
savedPanel = null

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

// A manual conflict must leave the form editable, with no success message.
for (const locale of ['zh', 'zh-TW', 'en']) {
  setLanguage(locale)
  ui.presetDialog('search')
  field('name').value = ' ' + first.name
  const count = messages.length
  await save()
  assert.equal(messages.length, count)
  assert.equal(dialog.querySelector('.preset-error').textContent, T.saved_search_duplicate)
  assert.equal(dialog.querySelector('[type="submit"]').disabled, false)
  assert.deepEqual(await api.savedSearches(), [first])
  await click(dialog.querySelector('[data-a="cancel"]'))
}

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
const firstUsed = state.savedSearches[0].lastUsedAt
assert.ok(firstUsed > 0)
const renamed = { ...first, name: '改名', lastUsedAt: firstUsed, useCount: 1 }
assert.deepEqual(state.savedSearches, [renamed])
assert.deepEqual(await (await reopen(2)).savedSearches(), [renamed])

// Preserve the existing name filter's normalization and string conversion.
assert.equal(savedSearchNameKey('  Cafe\u0301  '), 'café')
assert.equal(savedSearchNameKey(2025), '2025')
assert.deepEqual(filterSavedSearches([{ name: '2025' }, { name: '2026' }], { name: 2025 }), [{ name: '2025' }])

// Usage ranges normalize legacy rows without usage metadata to zero and keep
// the original row objects and order. Each range is an independent AND term.
{
  const rows = [
    { id: 'unused', name: 'Unused' },
    { id: 'light-low', name: 'Light low', useCount: 1 },
    { id: 'light-high', name: 'Light high', useCount: 5 },
    { id: 'frequent', name: 'Frequent', useCount: 6, pinned: true },
    { id: 'frequent-more', name: 'Frequent more', useCount: 99, query: 'invoice' },
  ]
  assert.deepEqual(savedSearchUsageCounts(rows), { all: 5, unused: 1, light: 2, frequent: 2 })
  assert.deepEqual(filterSavedSearches(rows, { usage: 'all' }), rows)
  assert.deepEqual(filterSavedSearches(rows, { usage: 'unused' }), [rows[0]])
  assert.deepEqual(filterSavedSearches(rows, { usage: 'light' }), [rows[1], rows[2]])
  assert.deepEqual(filterSavedSearches(rows, { usage: 'frequent' }), [rows[3], rows[4]])
  assert.deepEqual(filterSavedSearches(rows, { name: 'frequent', pinnedOnly: true, usage: 'frequent' }), [rows[3]])
  assert.deepEqual(filterSavedSearches(rows, { query: 'invoice', usage: 'frequent' }), [rows[4]])
  assert.deepEqual(filterSavedSearches(rows, { usage: 'unknown' }), rows)
}

// Sunday in a week that started last year. Exercise both sides of local
// midnight, Monday and the first of the month, including the exact instant now.
{
  const today = new Date(2025, 0, 5).getTime()
  const monday = new Date(2024, 11, 30).getTime()
  const month = new Date(2025, 0, 1).getTime()
  const now = new Date(2025, 0, 5, 12).getTime()
  const rows = [now, today - 1, monday, month - 1, today, month, monday - 1, now + 1, 0, -1, NaN, 9e15]
    .map(lastUsedAt => Object.freeze({ lastUsedAt }))
  rows.push(Object.freeze({}))
  const expected = {
    all: rows, today: [rows[0], rows[4]], week: rows.slice(0, 6),
    month: [rows[0], rows[1], rows[4], rows[5]], never: rows.slice(8),
  }
  const counts = savedSearchLastUsedCounts(rows, now)
  assert.deepEqual(counts, { all: 13, today: 2, week: 6, month: 4, never: 5 })
  for (const [lastUsed, matches] of Object.entries(expected)) {
    const result = filterSavedSearches(rows, { lastUsed }, now)
    assert.equal(result.length, counts[lastUsed])
    result.forEach((row, i) => assert.equal(row, matches[i]))
  }
  assert.deepEqual(filterSavedSearches(rows, { lastUsed: 'unknown' }, now), rows)
  assert.deepEqual(savedSearchLastUsedCounts(rows, new Date(2025, 0, 6)), {
    all: 13, today: 0, week: 0, month: 5, never: 5,
  })
  // Run under a DST-observing time zone too. The local day can be 23 or 25 hours.
  for (const [month, day] of [[2, 9], [10, 2]]) {
    const start = new Date(2025, month, day).getTime()
    const end = new Date(2025, month, day + 1).getTime() - 1
    const times = [start - 1, start, end, end + 1].map(lastUsedAt => ({ lastUsedAt }))
    assert.deepEqual(filterSavedSearches(times, { lastUsed: 'today' }, end), times.slice(1, 3))
  }
}

// Each active condition must hold on the same row. Match literal query text,
// including Unicode equivalents, without falling back to names or file types.
{
  const rows = [
    { name: 'Trip', query: '東京 Cafe\u0301 [x]', pinned: true },
    { name: 'Other', query: 'Café [x]', pinned: true },
    { name: 'Trip Café [x]', query: '', kinds: ['pdf'], pinned: true },
    { name: 'Trip', query: 'Café [x]' },
    { name: 'Trip', kinds: ['pdf'] },
    { name: 'Trip', query: ['Café [x]'] },
  ]
  const before = structuredClone(rows)
  const query = '  CAFÉ [x]  '
  assert.deepEqual(filterSavedSearches(rows, { query }), [rows[0], rows[1], rows[3]])
  assert.deepEqual(filterSavedSearches(rows, { name: 'trip', query, pinnedOnly: true }), [rows[0]])
  assert.deepEqual(filterSavedSearches(rows, { query: '東京' }), [rows[0]])
  assert.deepEqual(filterSavedSearches(rows, { query: 'PDF' }), [])
  assert.deepEqual(filterSavedSearches(rows, { query: '  ' }), rows)
  assert.deepEqual(rows, before)
}

// Use synthetic rows to cover counts, clear-all, row targets, pin boundaries
// and numbered shortcuts with the first pin hidden.
function typeFilter(input, value) {
  input.value = value
  input.oninput()
}
const filterRows = [
  { id: 'filter-alpha', name: 'Alpha invoices', query: 'alpha', kinds: ['pdf'], sort: 'recent', semantic: false },
  { id: 'filter-beta', name: 'Beta invoices', query: 'beta', kinds: ['image'], sort: 'oldest', semantic: false },
  { id: 'filter-gamma', name: 'Gamma notes', query: 'gamma', kinds: [], sort: 'name', semantic: false },
]
for (const row of filterRows) await ui.presets.saved(api.saveSavedSearch(row))
await api.setSavedSearchPinned(filterRows[0], true)
await api.setSavedSearchPinned(filterRows[1], true)
await ui.presets.refresh({ kind: 'saved_searches' })
const usageById = { 'filter-alpha': 0, 'filter-beta': 3, 'filter-gamma': 6 }
storage.set(storeKey, JSON.stringify(state.savedSearches.map(row => ({
  ...row,
  useCount: Object.hasOwn(usageById, row.id) ? usageById[row.id] : row.useCount,
  lastUsedAt: Object.hasOwn(usageById, row.id)
    ? (usageById[row.id] ? new Date(2025, 0, 5, 10).getTime() : 0)
    : row.lastUsedAt,
}))))
await ui.presets.refresh({ kind: 'saved_searches' })
assert.deepEqual(filterSavedSearches(state.savedSearches, { name: ' INVOICES ' }).map(row => row.id), ['filter-alpha', 'filter-beta'])
setLanguage('en')
savedPanel = ui.savedSearchesView()
let savedList = savedPanel.querySelector('.saved-search-list')
const nameFilter = savedPanel.querySelector('#saved-search-filter')
const queryFilter = savedPanel.querySelector('#saved-search-query-filter')
const pinnedOnly = savedPanel.querySelector('#saved-search-pinned')
const usageFilter = savedPanel.querySelector('#saved-search-usage')
const lastUsedFilter = savedPanel.querySelector('#saved-search-last-used')
const lastUsedCounts = savedPanel.querySelector('#saved-search-last-used-counts')
const savedCount = savedPanel.querySelector('#saved-search-count')
const usageCounts = savedPanel.querySelector('#saved-search-usage-counts')
const clearFilter = savedPanel.querySelector('#saved-search-clear')
assert.equal(savedCount.textContent, 'Showing 4 of 4')
assert.equal(usageFilter.value, 'all')
assert.equal(usageCounts.textContent, 'Run counts: All 4 · Never used 1 · 1–5 runs 2 · 6+ runs 1')
usageFilter.value = 'frequent'
usageFilter.onchange()
assert.equal(savedCount.textContent, 'Showing 1 of 4')
assert.equal(clearFilter.disabled, false)
assert.match(savedList.innerHTML, /data-id="filter-gamma"/)
assert.doesNotMatch(savedList.innerHTML, /data-id="filter-alpha"/)
clearFilter.onclick()
assert.equal(usageFilter.value, 'all')
assert.equal(savedCount.textContent, 'Showing 4 of 4')
typeFilter(queryFilter, '   ')
assert.equal(clearFilter.disabled, true)
typeFilter(queryFilter, ' AFTER:2025 ')
assert.equal(savedCount.textContent, 'Showing 1 of 4')
assert.equal(clearFilter.disabled, false)
assert.equal(state.query, '', 'filtering must leave the main search alone')
clearFilter.onclick()
typeFilter(nameFilter, 'invoice')
assert.equal(savedCount.textContent, 'Showing 2 of 4')
assert.ok(savedList.innerHTML.includes('filter-alpha') && savedList.innerHTML.includes('filter-beta'))
assert.ok(!savedList.innerHTML.includes('filter-gamma'))
pinnedOnly.checked = true
pinnedOnly.onchange()
assert.equal(savedCount.textContent, 'Showing 2 of 4')
typeFilter(queryFilter, ' ET ')
assert.equal(savedCount.textContent, 'Showing 1 of 4')
assert.match(savedList.innerHTML, /data-id="filter-beta"/)
assert.match(savedList.innerHTML, /aria-keyshortcuts="Meta\+2 Control\+2"/)
assert.doesNotMatch(savedList.innerHTML, /data-a="move-up"[^>]*disabled/)
assert.match(savedList.innerHTML, /data-a="move-down"[^>]*disabled/)
const rebuilt = ui.savedSearchesView()
assert.equal(rebuilt.querySelector('#saved-search-query-filter').value, ' ET ')
assert.equal(rebuilt.querySelector('#saved-search-count').textContent, 'Showing 1 of 4')
assert.equal(rebuilt.querySelector('#saved-search-clear').disabled, false)
typeFilter(nameFilter, 'gamma')
assert.equal(savedCount.textContent, 'Showing 0 of 4')
assert.ok(savedList.innerHTML.includes(T.saved_searches_no_matches))
assert.ok(!savedList.innerHTML.includes(T.saved_searches_empty))
assert.equal(clearFilter.disabled, false)
clearFilter.onclick()
assert.equal(state.savedSearchNameFilter, '')
assert.equal(state.savedSearchQueryFilter, '')
assert.equal(state.savedSearchPinnedOnly, false)
assert.equal(state.savedSearchUsageFilter, 'all')
assert.deepEqual([nameFilter.value, queryFilter.value, pinnedOnly.checked, usageFilter.value], ['', '', false, 'all'])
assert.equal(savedCount.textContent, 'Showing 4 of 4')
assert.ok(savedList.innerHTML.includes('filter-gamma'))
assert.equal(clearFilter.disabled, true)

// Only the visible panel should refresh at local midnight. Simulate the
// rollover from Sunday to Monday while a filtered pin is visible.
{
  const realNow = Date.now, realTimeout = globalThis.setTimeout
  let now = new Date(2025, 0, 5, 9, 59, 59, 999).getTime()
  let timer
  try {
    Date.now = () => now
    lastUsedFilter.value = 'today'
    lastUsedFilter.onchange()
    assert.equal(clearFilter.disabled, false)
    assert.equal(ui.savedSearchesView().querySelector('#saved-search-last-used').value, 'today')
    typeFilter(nameFilter, 'invoices')
    typeFilter(queryFilter, 'a')
    pinnedOnly.checked = true
    pinnedOnly.onchange()
    // A clock correction can put a recorded use just ahead of the clock.
    // The empty placeholder is one DOM child, just like a single result.
    assert.ok(savedList.innerHTML.includes(T.saved_searches_no_matches))
    savedList.children.push(element())
    now++
    await ui.presets.saved(state.savedSearches.slice())
    savedList.children.length = 0
    assert.equal(savedCount.textContent, 'Showing 1 of 4')
    assert.match(savedList.innerHTML, /data-id="filter-beta"/, 'the new match must replace the empty placeholder')
    assert.equal(lastUsedCounts.textContent, 'Last used · All 2 · Today 1 · This week 1 · This month 1 · Never 1')
    assert.equal(usageCounts.textContent, 'Run counts: All 1 · Never used 0 · 1–5 runs 1 · 6+ runs 0')
    usageFilter.value = 'light'
    usageFilter.onchange()
    assert.equal(lastUsedCounts.textContent, 'Last used · All 1 · Today 1 · This week 1 · This month 1 · Never 0')
    assert.equal(savedCount.textContent, 'Showing 1 of 4')
    assert.match(savedList.innerHTML, /data-id="filter-beta"/)
    assert.match(savedList.innerHTML, /aria-keyshortcuts="Meta\+2 Control\+2"/)
    const target = savedList.buttons[0]
    target.dataset.a = 'edit'
    await savedList.onclick({ target })
    assert.equal(field('name').value, 'Beta invoices')
    dialog.querySelector('[data-a="cancel"]').onclick()
    now = new Date(2025, 0, 5, 23, 59, 59, 900).getTime()
    savedPanel.isConnected = true
    globalThis.setTimeout = (run, delay) => (timer = { run, delay })
    mainFocus()
    assert.equal(timer.delay, 100)
    now += timer.delay
    timer.run()
    assert.equal(savedCount.textContent, 'Showing 0 of 4')
    assert.equal(lastUsedCounts.textContent, 'Last used · All 1 · Today 0 · This week 0 · This month 1 · Never 0')
    assert.ok(savedList.innerHTML.includes(T.saved_searches_no_matches))
    await savedList.onclick({ target })
    assert.equal(dialog, null, 'a click queued on yesterday’s row must not open an editor')
    assert.equal(timer.delay, new Date(2025, 0, 7).getTime() - now)
    // On resume, a suspended webview may not have delivered its timer.
    lastUsedFilter.value = 'month'
    lastUsedFilter.onchange()
    assert.equal(savedCount.textContent, 'Showing 1 of 4')
    now = new Date(2025, 1, 1, 8).getTime()
    document.hidden = true
    mainVisibility()
    document.hidden = false
    mainVisibility()
    assert.equal(savedCount.textContent, 'Showing 0 of 4', 'refresh the displayed month before scheduling the next midnight')
    assert.ok(savedList.innerHTML.includes(T.saved_searches_no_matches))
    assert.equal(timer.delay, new Date(2025, 1, 2).getTime() - now)
    savedPanel.isConnected = false
    const detached = timer
    detached.run()
    mainFocus()
    assert.equal(timer, detached)
  } finally {
    Date.now = realNow
    globalThis.setTimeout = realTimeout
    delete document.hidden
    delete savedPanel.isConnected
  }
  clearFilter.onclick()
  assert.deepEqual([nameFilter.value, queryFilter.value, pinnedOnly.checked, usageFilter.value, lastUsedFilter.value],
    ['', '', false, 'all', 'all'])
  assert.equal(state.savedSearchLastUsedFilter, 'all')
  assert.equal(savedCount.textContent, 'Showing 4 of 4')
  assert.equal(clearFilter.disabled, true)
}

typeFilter(nameFilter, 'invoice')
typeFilter(queryFilter, 'beta')
pinnedOnly.checked = true
pinnedOnly.onchange()
savedList = savedPanel.querySelector('.saved-search-list')
const betaRow = savedList.buttons[0]
betaRow.dataset.a = 'run'
await savedList.onclick({ target: betaRow })
assert.equal(state.query, 'beta', 'filtered row must run its own saved search')
assert.equal(state.savedSearches.find(row => row.id === 'filter-beta').useCount, 4)
await new Promise(setImmediate)
lastUsedFilter.value = 'never'
lastUsedFilter.onchange()
assert.equal(savedCount.textContent, 'Showing 0 of 4')
mainKeydown({ key: '1', metaKey: true, target: { id: 'q' }, preventDefault() {} })
await new Promise(setImmediate)
assert.equal(state.query, 'alpha', 'numbered shortcut must keep using the full pinned order')
assert.equal(state.savedSearches.find(row => row.id === 'filter-alpha').useCount, 1)
assert.equal(savedCount.textContent, 'Showing 0 of 4')
lastUsedFilter.value = 'all'
lastUsedFilter.onchange()
assert.equal(savedCount.textContent, 'Showing 1 of 4')
clearFilter.onclick()
for (const row of filterRows) await ui.presets.saved(api.deleteSavedSearch(row.id, state.savedSearches.find(item => item.id === row.id)))
await ui.presets.refresh({ kind: 'saved_searches' })
assert.deepEqual(state.savedSearches, [renamed])
state.query = ''
state.kinds.clear()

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
assert.equal(dialog.querySelector('.preset-error').textContent, T.conditions.empty)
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
await assert.rejects(api.deleteSavedSearch(renamed.id, renamed), /simulated storage failure/)
assert.deepEqual(await api.savedSearches(), [renamed])
failWrite = false
// This original row is still mounted in the fixture. Its confirmation
// predates the rename, even if the notification has not reached this view.
await click(row)
await click(row)
assert.deepEqual(await api.savedSearches(), [renamed], 'a stale confirmation must not delete a renamed search')
assert.equal(messages.at(-1), T.saved_search_delete_conflict)
const currentRow = ui.savedSearchesView().querySelector('.saved-search-list').buttons[0]
await click(currentRow)
await click(currentRow)
assert.equal(messages.at(-1), T.saved_search_deleted)
const final = await reopen(5)
assert.deepEqual(await final.userCollections(), [])
assert.deepEqual(await final.savedSearches(), [])

// Exercise the delegated row action in each language. The active search and
// the snapshot held by the other window differ from the rule being copied.
for (const [locale, label, suffix] of [
  ['en', 'Duplicate', 'copy'], ['zh', '复制一份', '副本'], ['zh-TW', '複製一份', '副本'],
]) {
  setLanguage(locale)
  const source = { id: 'original', name: 'A <B>', query: 'report', kinds: ['pdf', 'image'], sort: 'oldest', semantic: true }
  await ui.presets.saved(api.saveSavedSearch(source))
  const panel = ui.savedSearchesView().querySelector('.saved-search-list')
  assert.ok(panel.innerHTML.includes(`data-a="duplicate" aria-label="${label} · A &lt;B&gt;">${label}</button>`))
  const button = panel.buttons[0]
  button.dataset.a = 'duplicate'
  const duplicate = () => panel.onclick({ target: button })
  const active = [state.query, [...state.kinds], state.sort, state.semantic]
  failWrite = true
  await duplicate()
  assert.equal(messages.at(-1), T.saved_search_copy_error)
  assert.equal(button.disabled, false)
  assert.deepEqual(state.savedSearches, [source])
  failWrite = false
  const firstClick = duplicate()
  assert.equal(button.disabled, true)
  await duplicate()
  await firstClick
  assert.equal(button.disabled, false)
  assert.equal(state.savedSearches.length, 2)
  const copy = state.savedSearches[1]
  assert.deepEqual(copy, { ...source, id: copy.id, name: `${source.name} ${suffix}` })
  assert.notEqual(copy.id, source.id)
  assert.equal(messages.at(-1), T.saved_search_copy_success(copy.name))
  assert.deepEqual([state.query, [...state.kinds], state.sort, state.semantic], active)
  assert.deepEqual(await peer.savedSearches(), state.savedSearches)

  const updated = { ...source, name: 'Renamed elsewhere' }
  await peer.saveSavedSearch(updated)
  for (const removed of [false, true]) {
    if (removed) await peer.deleteSavedSearch(updated.id, updated)
    const before = storage.get(storeKey)
    await duplicate()
    assert.equal(messages.at(-1), T.saved_search_copy_conflict)
    assert.equal(storage.get(storeKey), before)
    assert.deepEqual(state.savedSearches, removed ? [copy] : [updated, copy])
  }
  await ui.presets.saved(api.deleteSavedSearch(copy.id, copy))
}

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
await ui.presets.saved(api.deleteSavedSearch(images.id, images))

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

// A second preview window pins a legacy search. Render in display order,
// bind actions by that order and leave storage/full export in insertion order.
const [meaning] = state.savedSearches
await ui.presets.saved(api.deleteSavedSearch(meaning.id, meaning))
const otherWindow = (await import('../app/ui/bridge.js?pin-window')).api
const pinA = presetInput({ id: 'pin-a', name: 'First', query: 'alpha' })
const pinB = presetInput({ id: 'pin-b', name: 'Second', query: 'beta' })
for (const item of [pinA, pinB]) await ui.presets.saved(api.saveSavedSearch(item))
state.view = 'search'
savedPanel = ui.savedSearchesView()
const pinnedList = savedPanel.querySelector('.saved-search-list')
const displayedIds = () => pinnedList.buttons.map(button => button.closest('.saved-item').dataset.id)
assert.deepEqual(displayedIds(), [pinA.id, pinB.id])
let refreshing
await api.on('app://presets', event => { refreshing = ui.presets.refresh(event) })
const refreshMain = async () => {
  refreshing = null
  mainStorage({ key: storeKey, newValue: storage.get(storeKey) })
  assert.ok(refreshing)
  await refreshing
}
// A peer edit can change which row matches without changing the match count.
typeFilter(savedPanel.querySelector('#saved-search-query-filter'), 'beta')
assert.deepEqual(displayedIds(), [pinB.id])
const oldMatch = pinnedList.buttons[0]
await otherWindow.saveSavedSearch({ ...pinA, query: 'Beta version' })
await otherWindow.saveSavedSearch({ ...pinB, query: 'release' })
await refreshMain()
assert.deepEqual(displayedIds(), [pinA.id])
assert.equal(oldMatch.closest('.saved-item').isConnected, false)
const refreshedFile = await downloadVisibleSearches()
assert.deepEqual(JSON.parse(await refreshedFile.text()).searches.map(s => s.query), ['Beta version'])
await otherWindow.saveSavedSearch(pinA)
await otherWindow.saveSavedSearch(pinB)
await refreshMain()
assert.deepEqual(displayedIds(), [pinB.id])
savedPanel.querySelector('#saved-search-clear').onclick()

// Commit in the other window between clicks, but don't deliver its storage
// event until after the stale confirmation. Both controls are still mounted.
for (const [locale, viaDialog] of [['zh', false], ['zh-TW', true]]) {
  setLanguage(locale)
  const row = pinnedList.buttons[1]
  let confirm = row
  if (viaDialog) {
    row.dataset.a = 'edit'
    await pinnedList.onclick({ target: row })
    confirm = dialog.querySelector('[data-a="delete"]')
  }
  await click(confirm)
  const edited = { ...pinB, name: 'Edited' }
  await otherWindow.saveSavedSearch(edited)
  assert.equal(row.closest('.saved-item').isConnected, true)
  assert.deepEqual(state.savedSearches, [pinA, pinB])
  const count = messages.length
  failWrite = true // Even a write that preserves the new row would be wrong.
  try { await click(confirm) } finally { failWrite = false }
  assert.deepEqual(messages.slice(count), [T.saved_search_delete_conflict])
  assert.equal(dialog, null)
  assert.deepEqual(await otherWindow.savedSearches(), [pinA, edited])
  assert.deepEqual(state.savedSearches, [pinA, edited], 'refresh before the delayed event')
  assert.ok(pinnedList.innerHTML.includes(edited.name))
  await refreshMain()
  assert.deepEqual(state.savedSearches, [pinA, edited])
  assert.equal(messages.length, count + 1)
  await otherWindow.saveSavedSearch(pinB)
  await refreshMain()
}
setLanguage('en')

// Native commands reject with a string. A failed follow-up read must still
// tell the user that the stale delete did not commit.
{
  const { deleteSavedSearch, savedSearches } = api
  const confirm = pinnedList.buttons[1]
  const count = messages.length
  try {
    api.deleteSavedSearch = async (id, expected) => {
      assert.equal(id, pinB.id)
      assert.deepEqual(expected, pinB)
      throw 'saved_search_changed'
    }
    api.savedSearches = async () => { throw new Error('simulated read failure') }
    await click(confirm)
    await click(confirm)
  } finally {
    Object.assign(api, { deleteSavedSearch, savedSearches })
  }
  assert.deepEqual(messages.slice(count), [T.saved_search_delete_refresh_failed])
  assert.deepEqual(state.savedSearches, [pinA, pinB])
  assert.deepEqual(await otherWindow.savedSearches(), [pinA, pinB])
}

assert.equal(await otherWindow.setSavedSearchPinned(pinB, true), true)
await refreshMain()
assert.deepEqual(displayedIds(), [pinB.id, pinA.id])
await click(savedPanel.querySelector('#saved-search-export'))
const exportedPins = JSON.parse(await downloads.at(-1)[1].text()).searches
assert.deepEqual(exportedPins, [pinA, pinB].map(({ id, ...fields }) => ({ ...fields, pinned: id === pinB.id })))
assert.ok(pinnedList.innerHTML.includes(T.quick_pinned))
assert.match(pinnedList.innerHTML, /data-a="move-up"[^>]*disabled/)
assert.match(pinnedList.innerHTML, /data-a="move-down"[^>]*disabled/)
pinnedList.buttons[0].dataset.a = 'run'
await pinnedList.onclick({ target: pinnedList.buttons[0] })
assert.equal(state.query, 'beta')
// A confirmation belongs to the rendered row. A queued second click
// after the other window has changed that row must not delete its successor.
const armedBeforeRefresh = pinnedList.buttons[0]
await click(armedBeforeRefresh)
const pinEdit = { ...pinB, name: 'Edited', lastUsedAt: state.savedSearches[1].lastUsedAt, useCount: 1 }
assert.ok(pinEdit.lastUsedAt > 0)
await api.saveSavedSearch(pinEdit)
assert.deepEqual(await otherWindow.savedSearches(), [pinA, { ...pinEdit, pinned: true, pinOrder: 0 }])
assert.equal(await otherWindow.setSavedSearchPinned({ ...pinB, pinned: true, pinOrder: 0 }, false), false)
assert.equal(await otherWindow.setSavedSearchPinned({ ...pinEdit, pinned: true, pinOrder: 0 }, false), true)
await refreshMain()
assert.deepEqual(displayedIds(), [pinA.id, pinB.id])
assert.ok(!pinnedList.innerHTML.includes(T.quick_pinned))
assert.ok(pinnedList.innerHTML.includes(pinEdit.name))
await click(armedBeforeRefresh)
assert.deepEqual((await api.savedSearches()).map(s => s.name), [pinA.name, pinEdit.name])
state.query = 'new selection'
await pinnedList.onclick({ target: armedBeforeRefresh })
assert.equal(state.query, 'new selection')
armedBeforeRefresh.dataset.a = 'edit'
const beforeEdit = dialog
await pinnedList.onclick({ target: armedBeforeRefresh })
assert.equal(dialog, beforeEdit, 'a detached row must not reopen its stale edit dialog')
armedBeforeRefresh.dataset.a = 'duplicate'
const beforeDetachedCopy = storage.get(storeKey)
await pinnedList.onclick({ target: armedBeforeRefresh })
assert.equal(messages.at(-1), T.saved_search_copy_conflict)
assert.equal(storage.get(storeKey), beforeDetachedCopy, 'a detached copy button must never copy the replacement row')
pinnedList.buttons[1].dataset.a = 'run'
await pinnedList.onclick({ target: pinnedList.buttons[1] })
assert.equal(state.query, pinEdit.query, 'the replacement row must still work')
// An open edit dialog can outlive the row that launched it. Refreshing
// the list alone must not authorize its old delete confirmation.
pinnedList.buttons[1].dataset.a = 'edit'
await pinnedList.onclick({ target: pinnedList.buttons[1] })
const dialogDelete = dialog.querySelector('[data-a="delete"]')
await click(dialogDelete)
const latest = { ...pinEdit, name: 'Updated elsewhere', lastUsedAt: state.savedSearches[1].lastUsedAt, useCount: 2 }
assert.ok(latest.lastUsedAt >= pinEdit.lastUsedAt)
await otherWindow.saveSavedSearch(latest)
await refreshMain()
await click(dialogDelete)
assert.deepEqual(await api.savedSearches(), [pinA, latest], 'stale dialog must preserve the new name')
assert.equal(dialog, null)
assert.equal(messages.at(-1), T.saved_search_delete_conflict)

// A pin can also commit after the second click, before the preview gets
// the write lock. No notification has been sent to the main view yet.
const delayedDelete = pinnedList.buttons[1]
await click(delayedDelete)
const beforeLock = messages.length
const entered = Promise.withResolvers(), resume = Promise.withResolvers()
try {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    async request(key, run) {
      assert.equal(key, storeKey)
      entered.resolve()
      await resume.promise
      return run()
    },
  } })
  const deleting = click(delayedDelete)
  await entered.promise
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
  assert.equal(await otherWindow.setSavedSearchPinned(latest, true), true)
  resume.resolve()
  await deleting
} finally {
  resume.resolve()
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks)
  else delete navigator.locks
}
assert.deepEqual(await api.savedSearches(), [pinA, { ...latest, pinned: true, pinOrder: 0 }])
assert.deepEqual(state.savedSearches, await api.savedSearches())
assert.deepEqual(displayedIds(), [pinB.id, pinA.id])
assert.deepEqual(messages.slice(beforeLock), [T.saved_search_delete_conflict])
assert.equal(await otherWindow.setSavedSearchPinned({ ...latest, pinned: true, pinOrder: 0 }, false), true)
await refreshMain()
pinnedList.buttons[1].dataset.a = 'edit'
await pinnedList.onclick({ target: pinnedList.buttons[1] })
const currentDelete = dialog.querySelector('[data-a="delete"]')
await click(currentDelete)
await click(currentDelete)
assert.equal(messages.at(-1), T.saved_search_deleted)
assert.equal(dialog, null)
savedPanel = null
assert.equal(await otherWindow.setSavedSearchPinned(latest, true), false)
assert.deepEqual(await api.savedSearches(), [pinA])
await ui.presets.saved(api.deleteSavedSearch(pinA.id, pinA))

// Reorder only the view. The run handler must follow the displayed ID,
// not the same position in storage, and redraw using the chosen order.
{
  const raw = [
    { ...pinA, lastUsedAt: 1000, useCount: 7 },
    { ...pinB, pinned: true, pinOrder: 0 },
    { ...pinA, id: 'pin-c', name: 'Third', query: 'gamma', lastUsedAt: 3000, useCount: 3 },
  ]
  storage.set(storeKey, JSON.stringify(raw))
  await refreshMain()
  for (const locale of ['zh', 'zh-TW', 'en']) {
    setLanguage(locale)
    savedPanel = ui.savedSearchesView()
    const select = savedPanel.querySelector('#saved-search-order')
    const list = savedPanel.querySelector('.saved-search-list')
    const choose = (order, ids) => {
      select.value = order
      select.onchange()
      assert.deepEqual(list.buttons.map(button => button.closest('.saved-item').dataset.id), ids)
      assert.equal(list.innerHTML.includes('data-a="move-up"'), order === 'original')
      assert.ok(list.innerHTML.includes(T.quick_pinned + ' · ' + pinB.name))
      assert.ok(list.innerHTML.includes(T.saved_search_unused))
      const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
      assert.ok(list.innerHTML.includes(T.saved_search_usage('7', dates.format(1000))))
      assert.deepEqual(state.savedSearches, raw)
      assert.equal(storage.get(storeKey), JSON.stringify(raw))
    }
    choose('recent', ['pin-c', pinA.id, pinB.id])
    choose('most', [pinA.id, 'pin-c', pinB.id])
    choose('original', [pinB.id, pinA.id, 'pin-c'])
  }
  const select = savedPanel.querySelector('#saved-search-order')
  select.value = 'recent'
  select.onchange()
  const list = savedPanel.querySelector('.saved-search-list')
  const run = async i => {
    const target = list.buttons[i]
    target.dataset.a = 'run'
    await list.onclick({ target })
  }
  await run(1)
  assert.equal(state.query, 'alpha')
  assert.equal(state.savedSearches[0].useCount, 8)
  assert.equal(list.buttons[0].closest('.saved-item').dataset.id, pinA.id)
  assert.equal(ui.savedSearchesView().querySelector('#saved-search-order').value, 'recent')
  assert.deepEqual(state.savedSearches.slice(1), raw.slice(1))
  const bytes = storage.get(storeKey)
  await click(savedPanel.querySelector('#saved-search-export'))
  const exported = JSON.parse(await downloads.at(-1)[1].text()).searches
  assert.deepEqual(exported.map(entry => entry.name), raw.map(entry => entry.name))
  assert.ok(exported.every(row => !('useCount' in row || 'lastUsedAt' in row)))
  failWrite = true
  await run(1)
  failWrite = false
  assert.equal(messages.at(-1), T.saved_search_usage_error)
  assert.equal(storage.get(storeKey), bytes)
  assert.equal(state.query, 'gamma')
  await otherWindow.deleteSavedSearch('pin-c', raw[2])
  await run(1)
  assert.deepEqual(state.savedSearches, await otherWindow.savedSearches())
  assert.deepEqual(state.savedSearches.map(row => row.id), [pinA.id, pinB.id])
  select.value = 'original'
  select.onchange()
  savedPanel = null
}

// Run the window listener and preview usage writer with a storage order
// different from both the pin order and the usage sorts.
{
  const pins = Array.from({ length: 10 }, (_, i) => ({
    ...pinA, id: 'shortcut-' + i, name: 'Pinned ' + i, query: 'query-' + i,
    pinned: true, pinOrder: i, lastUsedAt: 1000 + i, useCount: i,
  }))
  Object.assign(pins[8], { query: '', kinds: ['image'], sort: 'largest' })
  const load = async rules => {
    storage.set(storeKey, JSON.stringify(rules))
    await refreshMain()
  }
  const press = (key, flags = {}) => {
    let prevented = false
    mainKeydown({ key, target: { id: 'q' }, preventDefault() { prevented = true }, ...flags })
    return prevented
  }
  const cmd = { metaKey: true }, ctrl = { ctrlKey: true }
  await load([pinB, ...pins.toReversed()])
  for (const [locale, order] of [['en', 'original'], ['zh', 'most'], ['zh-TW', 'recent']]) {
    setLanguage(locale)
    savedPanel = ui.savedSearchesView()
    const select = savedPanel.querySelector('#saved-search-order')
    select.value = order
    select.onchange()
    const html = savedPanel.querySelector('.saved-search-list').innerHTML
    assert.equal(html.match(/class="saved-key"/g).length, 9)
    for (const [i, pin] of [...pins, pinB].entries()) {
      const row = html.split(`data-id="${pin.id}"`)[1].split('</button>')[0]
      const n = i + 1
      assert.equal(row.includes('aria-keyshortcuts='), n <= 9)
      if (n <= 9) {
        assert.ok(row.includes(`aria-keyshortcuts="Meta+${n} Control+${n}"`))
        assert.ok(row.includes(`⌘${n} / Ctrl+${n}`))
        assert.ok(row.includes(T.saved_search_shortcut(n)))
      }
    }
  }
  assert.ok(navKeys.every(label => label.hidden))
  const before = storage.get(storeKey), renders = ui.renders
  for (const flags of [{}, { ...cmd, ...ctrl }, { ...cmd, altKey: true }, { ...ctrl, shiftKey: true },
    { ...cmd, isComposing: true }, { ...ctrl, defaultPrevented: true },
    { ...cmd, target: { isContentEditable: true } }, { ...ctrl, target: { closest: () => true } }]) {
    assert.equal(press('1', flags), false)
  }
  for (const key of ['0', '10', '01', 'a']) assert.equal(press(key, ctrl), false)
  stage.hidden = false
  assert.equal(press('2', cmd), false)
  stage.hidden = true
  dialog = element()
  assert.equal(press('1', cmd), false)
  dialog = null
  assert.ok(press('1', { ...cmd, repeat: true }))
  assert.equal(ui.renders, renders)
  assert.equal(storage.get(storeKey), before)
  assert.ok(press('9', ctrl))
  await new Promise(setImmediate)
  assert.deepEqual([state.query, [...state.kinds], state.sort], ['', ['image'], 'largest'])
  assert.equal(state.savedSearches.find(s => s.id === pins[8].id).useCount, 9)
  assert.ok(press('1', cmd))
  await new Promise(setImmediate)
  assert.equal(state.query, pins[0].query)
  assert.equal(state.savedSearches.find(s => s.id === pins[0].id).useCount, 1)
  assert.equal(ui.renders, renders + 2)

  // A live unpin/reorder immediately releases the other numbers to navigation.
  await load([pinB, { ...pins[5], pinOrder: 0 }])
  assert.deepEqual(navKeys.map(label => label.hidden), navKeys.map((_, i) => i === 0))
  assert.equal(press('2', ctrl), false)
  assert.ok(press('1', ctrl))
  await new Promise(setImmediate)
  assert.equal(state.query, pins[5].query)
  assert.ok(press('2', cmd))
  assert.equal(state.view, 'recent')
  assert.equal(press('1', ctrl), false)
  assert.ok(press('1', cmd))
  assert.equal(state.view, 'search')
  assert.equal(state.query, pins[5].query)
  state.savedSearchOrder = 'original'
  setLanguage('en')
  savedPanel = null
}

// Combine all filters with each sort. Keep two nonmatching pins on opposite
// sides of the visible pin, and exclude one row per filter.
{
  const originalNow = Date.now
  const now = new Date(2026, 11, 31, 12).getTime()
  Date.now = () => now
  const rule = (id, runs, age, extra) => ({
    ...pinA, id, name: 'Group ' + id, query: 'project ' + id,
    useCount: runs, lastUsedAt: now - age, ...extra,
  })
  const rules = [
    rule('h', 9, 1, { name: 'Hidden', pinned: true, pinOrder: 0 }),
    rule('a', 7, 1), rule('b', 8, 3, { pinned: true, pinOrder: 1 }), rule('c', 9, 2),
    rule('q', 9, 1, { query: 'other', pinned: true, pinOrder: 2 }),
    rule('f', 1, 1), rule('d', 9, 86400000),
  ]
  const batches = []
  const writePins = api.setSavedSearchPins
  api.setSavedSearchPins = (rows, pinned) => {
    batches.push([rows.map(s => s.id), pinned])
    return writePins(rows, pinned)
  }
  const control = id => savedPanel.querySelector('#saved-search-' + id)
  const choose = (id, value) => { control(id).value = value; control(id).onchange() }
  for (const [locale, order, ids] of [
    ['zh', 'original', ['b', 'a', 'c']], ['zh-TW', 'recent', ['a', 'c', 'b']], ['en', 'most', ['c', 'b', 'a']],
  ]) {
    setLanguage(locale)
    storage.set(storeKey, JSON.stringify(rules))
    await refreshMain()
    savedPanel = ui.savedSearchesView()
    const pin = control('pin-visible'), unpin = control('unpin-visible')
    const status = control('transfer-status'), list = savedPanel.querySelector('.saved-search-list')
    const visible = () => list.buttons.map(button => button.closest('.saved-item').dataset.id)
    const checkCounts = (add, remove) => {
      assert.equal(pin.textContent, T.saved_search_pin_visible(add))
      assert.equal(unpin.textContent, T.saved_search_unpin_visible(remove))
    }
    const queued = pin.onclick
    choose('order', order)
    typeFilter(control('filter'), 'group')
    typeFilter(control('query-filter'), 'PROJECT')
    choose('usage', 'frequent')
    choose('last-used', 'today')
    assert.deepEqual(visible(), ids)
    checkCounts(2, 1)
    const oldRow = list.buttons[0]
    await click(oldRow) // arm deletion against the pre-batch row
    const before = batches.length
    await queued()
    const added = ids.filter(id => id !== 'b')
    assert.deepEqual(batches.slice(before), [[added, true]])
    assert.equal(status.textContent, T.saved_search_pinned_count(2))
    // A delayed notification with the same data must not erase feedback.
    await refreshMain()
    assert.equal(status.textContent, T.saved_search_pinned_count(2))
    assert.deepEqual(visible(), ids)
    checkCounts(0, 3)
    await click(oldRow) // the old confirmation must not delete its replacement
    const edit = list.buttons[0]
    edit.dataset.a = 'edit'
    await list.onclick({ target: edit })
    assert.equal(field('name').value, 'Group ' + ids[0])
    assert.equal(field('query').value, 'project ' + ids[0])
    dialog.querySelector('[data-a="cancel"]').onclick()
    const expected = rules.map(row => added.includes(row.id)
      ? { ...row, pinned: true, pinOrder: 3 + added.indexOf(row.id) } : row)
    assert.deepEqual(state.savedSearches, expected)
    assert.deepEqual(await otherWindow.savedSearches(), expected)
    for (const id of ids) {
      const n = expected.find(row => row.id === id).pinOrder + 1
      const html = list.innerHTML.split(`data-id="${id}"`)[1].split('</button>')[0]
      assert.ok(html.includes(`aria-keyshortcuts="Meta+${n} Control+${n}"`))
    }
    assert.equal(navKeys.filter(key => key.hidden).length, 5)
    await click(pin)
    assert.equal(status.textContent, T.saved_search_all_pinned)
    await refreshMain()
    assert.equal(status.textContent, T.saved_search_all_pinned)
    assert.equal(batches.length, before + 1)
    control('pinned').checked = true
    control('pinned').onchange()
    assert.equal(status.textContent, '')
    await click(unpin)
    assert.deepEqual(batches.slice(before + 1), [[ids, false]])
    assert.equal(status.textContent, T.saved_search_unpinned_count(3))
    checkCounts(0, 0)
    assert.deepEqual(visible(), [])
    assert.equal(control('count').textContent, T.saved_search_count(0, rules.length))
    assert.equal(control('usage-counts').textContent, T.saved_search_usage_counts({ all: 0, unused: 0, light: 0, frequent: 0 }))
    assert.equal(control('last-used-counts').textContent, T.saved_search_last_used_counts({ all: 0, today: 0, week: 0, month: 0, never: 0 }))
    assert.ok(list.innerHTML.includes(T.saved_searches_no_matches))
    assert.deepEqual(state.savedSearches.map(row => row.pinOrder), [0, undefined, undefined, undefined, 1, undefined, undefined])
    assert.equal(navKeys.filter(key => key.hidden).length, 2)
    assert.deepEqual([
      control('filter').value, control('query-filter').value, control('pinned').checked,
      control('usage').value, control('last-used').value, control('order').value,
    ], ['group', 'PROJECT', true, 'frequent', 'today', order])
    await queued()
    assert.equal(status.textContent, T.saved_search_pins_empty)
    await refreshMain()
    assert.equal(status.textContent, T.saved_search_pins_empty)
    control('pinned').checked = false
    control('pinned').onchange()
    checkCounts(3, 0)
    await click(unpin)
    assert.equal(status.textContent, T.saved_search_none_pinned)
    await refreshMain()
    assert.equal(status.textContent, T.saved_search_none_pinned)
    assert.equal(batches.length, before + 2)
    const first = order === 'original' ? 'a' : ids[0]
    assert.equal(visible()[0], first)
    const bytes = storage.get(storeKey)
    oldRow.dataset.a = 'run'
    await list.onclick({ target: oldRow })
    assert.equal(storage.get(storeKey), bytes)
    const target = list.buttons[0]
    target.dataset.a = 'run'
    await list.onclick({ target })
    assert.equal(state.query, 'project ' + first)
    assert.equal(state.savedSearches.find(row => row.id === first).useCount, rules.find(row => row.id === first).useCount + 1)
    control('clear').onclick()
    choose('order', 'original')
    savedPanel = null
  }
  Date.now = originalNow
  api.setSavedSearchPins = writePins

  // Failure and stale data must not partially pin the first match.
  storage.set(storeKey, JSON.stringify([pinA, pinB]))
  await refreshMain()
  savedPanel = ui.savedSearchesView()
  const pin = control('pin-visible')
  failWrite = true
  await click(pin)
  failWrite = false
  assert.equal(control('transfer-status').textContent, T.saved_search_pins_error)
  assert.deepEqual(await otherWindow.savedSearches(), [pinA, pinB])
  const edited = { ...pinB, name: 'Changed by peer' }
  await otherWindow.saveSavedSearch(edited)
  await click(pin)
  assert.equal(control('transfer-status').textContent, T.saved_search_pins_conflict)
  assert.deepEqual(state.savedSearches, [pinA, edited])
  assert.deepEqual(await otherWindow.savedSearches(), [pinA, edited])

  // While the first write waits, change the filters and rebuild the panel.
  // Keep the original click's target and report the outcome in the new locale.
  const held = Promise.withResolvers()
  let calls = 0
  api.setSavedSearchPins = async (targets, pinned) => {
    calls++
    await held.promise
    return writePins(targets, pinned)
  }
  typeFilter(control('filter'), pinA.name)
  const pending = click(pin)
  typeFilter(control('filter'), edited.name)
  setLanguage('zh-TW')
  pin.isConnected = false
  savedPanel = ui.savedSearchesView()
  assert.equal(control('transfer-status').textContent, T.saved_search_pins_pending)
  for (const id of ['pin-visible', 'unpin-visible', 'delete-visible', 'import', 'export-visible', 'copy-markdown']) {
    assert.equal(control(id).disabled, true)
  }
  await click(control('pin-visible'))
  held.resolve()
  await pending
  await click(pin)
  assert.equal(calls, 1)
  api.setSavedSearchPins = writePins
  assert.equal(control('transfer-status').textContent, T.saved_search_pinned_count(1))
  assert.equal(control('pin-visible').disabled, false)
  assert.equal(control('pin-visible').textContent, T.saved_search_pin_visible(1))
  assert.deepEqual(state.savedSearches, [{ ...pinA, pinned: true, pinOrder: 0 }, edited])
  // An overlapping local write forces a read after the batch. A failed
  // read must not tell the user to repeat an already committed change.
  const read = api.savedSearches
  const overlap = Promise.withResolvers()
  const earlierWrite = ui.presets.saved(overlap.promise)
  api.savedSearches = async () => { throw new Error('simulated refresh failure') }
  const saving = click(control('pin-visible'))
  overlap.resolve(state.savedSearches)
  await earlierWrite
  await saving
  api.savedSearches = read
  assert.equal(control('transfer-status').textContent,
    T.saved_search_pinned_count(1) + ' ' + T.saved_search_pins_refresh_failed)
  assert.deepEqual((await otherWindow.savedSearches()).map(row => row.pinOrder), [0, 1])
  control('clear').onclick()
  setLanguage('en')
  savedPanel = null

  // Pin the entire scrollable list, then remove its first pin. The tenth
  // search must inherit Ctrl+9 even while the filter hides it.
  const full = [...nearCapacity, pinA]
  storage.set(storeKey, JSON.stringify(full))
  await refreshMain()
  savedPanel = ui.savedSearchesView()
  await click(control('pin-visible'))
  assert.equal(control('transfer-status').textContent, T.saved_search_pinned_count(SAVED_SEARCH_LIMIT))
  assert.deepEqual(state.savedSearches.map(s => s.pinOrder), full.map((_, i) => i))
  typeFilter(control('filter'), full[0].name)
  assert.equal(control('unpin-visible').textContent, T.saved_search_unpin_visible(1))
  await click(control('unpin-visible'))
  assert.equal(control('transfer-status').textContent, T.saved_search_unpinned_count(1))
  mainKeydown({ key: '9', ctrlKey: true, target: { id: 'q' }, preventDefault() {} })
  await new Promise(setImmediate)
  assert.equal(state.savedSearches[9].useCount, 1)
  assert.equal(state.savedSearches[9].pinOrder, 8)
  control('clear').onclick()
  savedPanel = null
}

// Batch deletion uses the displayed rows, even under a usage sort. Only
// the confirmed matches disappear, and hidden pins keep their relative order.
{
  const control = id => savedPanel.querySelector('#saved-search-' + id)
  const choose = (id, value) => { control(id).value = value; control(id).onchange() }
  const mount = async rows => {
    savedPanel = null
    storage.set(storeKey, JSON.stringify(rows))
    await refreshMain()
    savedPanel = ui.savedSearchesView()
    return control('delete-visible')
  }
  const realNow = Date.now
  // A suspended webview can deliver the next click before either the
  // confirmation timer or the midnight filter refresh has run.
  let clock = new Date(2026, 11, 31, 23, 59, 59, 850).getTime()
  Date.now = () => clock
  try {
    const recent = { ...pinB, lastUsedAt: clock - 500, useCount: 6 }
    const button = await mount([pinA, recent])
    choose('last-used', 'today')
    await click(button)
    assert.equal(button.textContent, T.saved_search_delete_confirm(1))
    clock += 250
    await click(button)
    assert.deepEqual(await otherWindow.savedSearches(), [pinA, recent], 'expired Today matches must survive')
    assert.equal(button.textContent, T.saved_search_delete_visible(0))
    assert.equal(button.disabled, true)
    control('clear').onclick()
    await click(button)
    clock += 3001
    await click(button)
    assert.deepEqual(await otherWindow.savedSearches(), [pinA, recent], 'an overdue timer must not extend confirmation')
    assert.equal(button.classList.contains('armed'), false)

    // Model the native button click generated by an unhandled Enter keydown.
    const enter = async repeat => {
      const e = { key: 'Enter', repeat, target: button, preventDefault() { this.defaultPrevented = true } }
      button.onkeydown?.(e)
      mainKeydown(e)
      if (!e.defaultPrevented) await click(button)
    }
    await enter(false)
    await enter(true)
    assert.deepEqual(await otherWindow.savedSearches(), [pinA, recent], 'holding Enter must not confirm deletion')
    assert.equal(button.textContent, T.saved_search_delete_confirm(2))
    clock += 2999
    await enter(false)
    assert.equal(control('transfer-status').textContent, T.saved_search_deleted_count(2))
    assert.deepEqual(await otherWindow.savedSearches(), [])
  } finally {
    Date.now = realNow
  }
  const now = new Date(2026, 11, 31, 12).getTime()
  Date.now = () => now
  const pins = Array.from({ length: 11 }, (_, i) => ({
    ...pinA, id: 'd' + i, name: (i === 1 || i === 4 ? 'Remove ' : 'Keep ') + i,
    pinned: true, pinOrder: i, lastUsedAt: now, useCount: i + 6,
  }))
  const hidden = [
    { ...pinB, id: 'query', name: 'Remove other query', useCount: 6, lastUsedAt: now },
    { ...pinA, id: 'light', name: 'Remove light', useCount: 1, lastUsedAt: now },
    { ...pinA, id: 'old', name: 'Remove old', useCount: 7, lastUsedAt: now - 86400000 },
  ]
  const unpinned = { ...pinA, id: 'free', name: 'Remove unpinned', useCount: 20, lastUsedAt: now }
  for (const locale of ['zh', 'zh-TW', 'en']) {
    setLanguage(locale)
    const remove = await mount([...pins, ...hidden, unpinned])
    assert.match(remove.attrs, /aria-describedby="saved-search-transfer-status"/)
    assert.equal(remove.textContent, T.saved_search_delete_visible(15))
    typeFilter(control('filter'), 'Remove')
    typeFilter(control('query-filter'), 'alpha')
    choose('usage', 'frequent')
    choose('last-used', 'today')
    choose('order', 'most')
    const pinned = control('pinned')
    pinned.checked = true
    pinned.onchange()
    assert.equal(remove.textContent, T.saved_search_delete_visible(2))
    await click(remove)
    assert.equal(remove.textContent, T.saved_search_delete_confirm(2))
    assert.equal((await otherWindow.savedSearches()).length, 15)
    await click(remove)
    assert.equal(control('transfer-status').textContent, T.saved_search_deleted_count(2))
    assert.equal(remove.textContent, T.saved_search_delete_visible(0))
    assert.equal(remove.disabled, true)
    await click(remove)
    assert.equal(control('transfer-status').textContent, T.saved_search_deleted_count(2))
    const kept = pins.filter((_, i) => i !== 1 && i !== 4).map((row, pinOrder) => ({ ...row, pinOrder }))
    assert.deepEqual(await otherWindow.savedSearches(), [...kept, ...hidden, unpinned])
    assert.deepEqual(state.savedSearches, [...kept, ...hidden, unpinned])
    assert.deepEqual([state.savedSearchNameFilter, state.savedSearchQueryFilter, state.savedSearchPinnedOnly,
      state.savedSearchUsageFilter, state.savedSearchLastUsedFilter, state.savedSearchOrder],
      ['Remove', 'alpha', true, 'frequent', 'today', 'most'])
    pinned.checked = false
    pinned.onchange()
    assert.equal(remove.textContent, T.saved_search_delete_visible(1))
    await click(remove)
    await click(remove)
    assert.equal(control('transfer-status').textContent, T.saved_search_deleted_count(1))
    assert.deepEqual(state.savedSearches, [...kept, ...hidden])
    mainKeydown({ key: '9', ctrlKey: true, target: { id: 'q' }, preventDefault() {} })
    await new Promise(setImmediate)
    assert.equal(state.savedSearches[8].id, 'd10')
    assert.equal(state.savedSearches[8].useCount, 17)
    control('clear').onclick()
    choose('order', 'original')
  }

  Date.now = realNow
  // A same-sized filter change, sort, timeout or peer refresh disarms the button.
  let remove = await mount([pinA, pinB])
  typeFilter(control('filter'), pinA.name)
  await click(remove)
  typeFilter(control('filter'), pinB.name)
  assert.equal(remove.textContent, T.saved_search_delete_visible(1))
  await click(remove)
  choose('order', 'recent')
  assert.equal(remove.classList.contains('armed'), false)
  const timer = globalThis.setTimeout
  let timeout
  globalThis.setTimeout = (fn, delay) => { assert.equal(delay, 3000); timeout = fn }
  try { await click(remove) } finally { globalThis.setTimeout = timer }
  timeout()
  assert.equal(remove.classList.contains('armed'), false)
  await click(remove)
  await otherWindow.recordSavedSearchUse(pinB)
  await refreshMain()
  assert.equal(remove.classList.contains('armed'), false)
  assert.equal(state.savedSearches.length, 2)
  control('clear').onclick()
  choose('order', 'original')
  failWrite = true
  await click(remove)
  await click(remove)
  failWrite = false
  assert.equal(control('transfer-status').textContent, T.saved_search_delete_error)
  assert.equal(remove.disabled, false)
  await click(remove)
  assert.equal(control('transfer-status').textContent, '')
  const changed = await otherWindow.recordSavedSearchUse(pinA)
  await click(remove)
  assert.equal(control('transfer-status').textContent, T.saved_search_delete_batch_conflict)
  assert.deepEqual(state.savedSearches, changed.searches)
  assert.equal(state.savedSearches.length, 2)

  // While the write waits, another filter, remount and import cannot replace
  // its targets. The status reports the storage result in the new locale.
  const held = Promise.withResolvers()
  const write = api.deleteSavedSearches
  let calls = 0
  api.deleteSavedSearches = async rows => {
    calls++
    await held.promise
    return write(rows)
  }
  typeFilter(control('filter'), pinA.name)
  await click(remove)
  const pending = click(remove)
  typeFilter(control('filter'), pinB.name)
  setLanguage('zh-TW')
  remove.isConnected = false
  savedPanel = ui.savedSearchesView()
  assert.equal(control('transfer-status').textContent, T.saved_search_delete_pending)
  for (const id of ['delete-visible', 'pin-visible', 'unpin-visible', 'import', 'export', 'copy-markdown', 'export-visible']) {
    assert.equal(control(id).disabled, true)
  }
  await click(control('pin-visible'))
  await click(control('delete-visible'))
  const picker = control('import-file')
  let reads = 0
  picker.files = [{ arrayBuffer: () => { reads++; return new ArrayBuffer(0) } }]
  await picker.onchange()
  assert.equal(reads, 0)
  // A newly added search can match the original filter. It wasn't confirmed
  // and must survive, even though the total list size stays the same.
  const addition = { ...pinA, id: 'peer-addition', name: pinA.name + ' extra' }
  await otherWindow.saveSavedSearch(addition)
  held.resolve()
  await pending
  assert.equal(control('transfer-status').textContent, T.saved_search_deleted_count(1))
  assert.equal(control('delete-visible').disabled, false)
  await click(remove)
  await click(remove)
  assert.equal(calls, 1)
  api.deleteSavedSearches = write
  assert.deepEqual(state.savedSearches.map(row => row.id), [pinB.id, addition.id])
  control('clear').onclick()
  setLanguage('en')
  remove = await mount(pins)
  // Even a failed overlap refresh must preserve the committed count.
  const read = api.savedSearches
  const overlap = Promise.withResolvers()
  const earlier = ui.presets.saved(overlap.promise)
  api.savedSearches = async () => { throw new Error('simulated refresh failure') }
  await click(remove)
  const deleting = click(remove)
  overlap.resolve(state.savedSearches)
  await earlier
  await deleting
  api.savedSearches = read
  assert.equal(control('transfer-status').textContent,
    T.saved_search_deleted_count(11) + ' ' + T.saved_search_pins_refresh_failed)
  assert.equal(control('export').disabled, true)
  assert.equal(remove.disabled, true)
  assert.deepEqual(await otherWindow.savedSearches(), [])
  savedPanel = null
}

// A stale preview tab must not write even when the stale row is an exact
// match for one of two legacy entries with the same ID.
for (const rules of [[pinA, { ...pinA, name: 'Collision' }], [{ ...pinA, id: ' ' }]]) {
  storage.set(storeKey, JSON.stringify(rules))
  assert.equal(await otherWindow.setSavedSearchPinned(rules[0], true), false)
  await assert.rejects(otherWindow.deleteSavedSearch(rules[0].id, rules[0]), /saved_search_changed/)
  assert.deepEqual(await api.savedSearches(), rules)
}
storage.delete(storeKey)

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
assert.deepEqual(detailRequest, { query: 'invoice', kinds: ['pdf'], sort: 'relevance', limit: 2048, offset: 0 })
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
// A queued copy must reflect batch changes, including a pinned-only list
// that becomes empty, and must expire when the old panel is detached.
{
  const previous = state.savedSearches
  const stored = storage.get(storeKey)
  state.view = 'search'
  storage.set(storeKey, JSON.stringify([pinA, pinB]))
  await refreshMain()
  savedPanel = ui.savedSearchesView()
  const control = id => savedPanel.querySelector('#saved-search-' + id)
  const copy = control('copy-markdown'), queuedCopy = copy.onclick
  const status = control('transfer-status')
  typeFilter(control('filter'), pinA.name)
  await click(control('pin-visible'))
  await queuedCopy()
  assert.ok(writes.at(-1).startsWith('- ' + T.quick_pinned + ' · ' + pinA.name))
  assert.equal(writes.at(-1).split('\n').length, 1)
  assert.equal(status.textContent, T.saved_search_markdown_copied(1))
  control('pinned').checked = true
  control('pinned').onchange()
  const pending = Promise.withResolvers()
  writeResult = pending.promise
  const copying = click(copy)
  writeResult = undefined
  const before = writes.length
  await click(control('unpin-visible'))
  pending.resolve()
  await copying
  assert.equal(status.textContent, T.saved_search_unpinned_count(1))
  await queuedCopy()
  assert.equal(writes.length, before)
  assert.equal(status.textContent, T.saved_search_markdown_empty)
  control('clear').onclick()
  copy.isConnected = false
  savedPanel = null
  await click(copy)
  assert.equal(writes.length, before)
  if (stored === undefined) storage.delete(storeKey)
  else storage.set(storeKey, stored)
  await ui.presets.saved(previous)
}
// Saved searches use the same visible rows for actions, JSON and Markdown. Store the
// pins out of rank order and give recency and frequency different winners.
{
  state.view = 'search'
  const special = { id: 'md-a', name: 'Plan [x]*', query: 'a\\b | `q`\r\n- <tag>&\t_',
    kinds: ['pdf'], sort: 'recent', pinned: true, pinOrder: 1, useCount: 6, lastUsedAt: new Date(2024, 11, 30, 10).getTime() }
  const meaning = { id: 'md-b', name: 'Plan notes', query: 'forest', kinds: [], semantic: true, useCount: 1, lastUsedAt: new Date(2025, 0, 1, 10).getTime() }
  const types = { id: 'md-c', name: 'PLAN types', query: '', kinds: ['pdf'], sort: 'name', pinned: true, pinOrder: 0 }
  const other = { id: 'md-d', name: 'Other', query: 'hidden', kinds: [], pinned: true, pinOrder: 2 }
  const rules = [special, meaning, types, other]
  const previousRules = state.savedSearches
  for (const locale of ['zh', 'zh-TW', 'en']) {
    setLanguage(locale)
    await ui.presets.saved([])
    savedPanel = ui.savedSearchesView()
    const control = id => savedPanel.querySelector('#saved-search-' + id)
    const copy = control('copy-markdown'), status = control('transfer-status')
    const filter = control('filter'), query = control('query-filter'), pinned = control('pinned'), usage = control('usage'), order = control('order')
    const lastUsed = control('last-used')
    const selectPeriod = value => { lastUsed.value = value; lastUsed.onchange() }
    const list = savedPanel.querySelector('.saved-search-list')
    assert.ok(savedPanel.html.includes(`aria-label="${T.saved_search_query_filter}"`))
    assert.ok(savedPanel.html.includes(`placeholder="${T.saved_search_query_filter_ph}"`))
    assert.equal(usage.value, 'all')
    for (const key of ['saved_search_usage_all', 'saved_search_usage_unused', 'saved_search_usage_light', 'saved_search_usage_frequent']) {
      assert.ok(savedPanel.html.includes(T[key]), key)
    }
    assert.ok(copy, 'the saved searches header must offer Markdown copy')
    assert.equal(copy.textContent, T.saved_search_copy_markdown)
    assert.match(copy.attrs, /aria-describedby="saved-search-transfer-status"/)
    const checkEmpty = async () => {
      const before = writes.length
      assert.equal(copy.disabled, false, 'empty lists still explain why nothing was copied')
      await click(copy)
      assert.equal(writes.length, before)
      assert.equal(status.textContent, T.saved_search_markdown_empty)
      const count = downloads.length
      assert.equal(control('export-visible').disabled, false)
      await click(control('export-visible'))
      assert.equal(downloads.length, count)
      assert.equal(status.textContent, T.saved_search_export_empty)
      assert.equal(control('export').disabled, !state.savedSearches.length)
    }
    typeFilter(query, ' <TAG> ')
    assert.equal(control('count').textContent, T.saved_search_count(0, 0))
    assert.ok(list.innerHTML.includes(T.saved_searches_empty))
    await checkEmpty()
    await ui.presets.saved(rules)
    const snapshot = structuredClone(state.savedSearches)
    const stored = storage.get(storeKey)
    const checkFullExport = async () => {
      const before = downloads.length
      await click(control('export'))
      assert.equal(downloads.length, before + 1)
      const [name, file] = downloads.at(-1)
      assert.equal(name, 'lumen-saved-searches.json')
      assert.deepEqual(JSON.parse(await file.text()).searches.map(s => s.name), rules.map(s => s.name))
      assert.equal(status.textContent, T.saved_search_exported(rules.length))
    }
    const checkVisibleExport = async (...rows) => {
      const buttons = list.buttons
      const file = await downloadVisibleSearches()
      const searches = rows.map(({ name, query, kinds, sort = 'relevance', semantic = false, pinned = false }) =>
        ({ name, query, kinds, sort, semantic, pinned }))
      assert.deepEqual(JSON.parse(await file.text()), { format: 'lumen-finder.saved-searches', version: 1, searches })
      assert.equal(status.textContent, T.saved_search_exported(rows.length))
      assert.equal(list.buttons, buttons, 'export must not recreate action targets')
      assert.deepEqual(state.savedSearches, snapshot)
      assert.equal(storage.get(storeKey), stored)
    }
    const escapedQuery = 'a\\\\b \\| \\`q\\`<br>\\- \\<tag\\>&amp;&#9;\\_'
    const lineA = `- ${T.quick_pinned} · Plan \\[x\\]\\* — ${escapedQuery} · PDF · ${T.sort.recent} · ${T.saved_search_runs(6)}`
    const lineB = `- Plan notes — forest · ${T.sem_btn} · ${T.saved_search_runs(1)}`
    const lineC = `- ${T.quick_pinned} · PLAN types — PDF · ${T.sort.name} · ${T.saved_search_runs(0)}`
    const lineD = `- ${T.quick_pinned} · Other — hidden · ${T.sort.relevance} · ${T.saved_search_runs(0)}`
    const checkCopy = async (...lines) => {
      const before = writes.length, buttons = list.buttons
      await click(copy)
      assert.equal(writes.length, before + 1)
      assert.equal(writes.at(-1), lines.join('\n'))
      assert.equal(status.textContent, T.saved_search_markdown_copied(lines.length))
      assert.ok(status.textContent.includes(String(lines.length)))
      assert.equal(list.buttons, buttons, 'copy must not recreate action targets')
      assert.deepEqual(state.savedSearches, snapshot)
      assert.equal(storage.get(storeKey), stored)
    }
    assert.equal(control('count').textContent, T.saved_search_count(1, 4))
    await checkCopy(lineA)
    typeFilter(query, 'pdf')
    assert.equal(control('count').textContent, T.saved_search_count(0, 4))
    assert.ok(list.innerHTML.includes(T.saved_searches_no_matches))
    await checkEmpty()
    await checkFullExport()
    control('clear').onclick()
    // This week includes last December, while this month only includes B.
    // Check visible Markdown order, full JSON scope and both sets of counts.
    const realNow = Date.now
    try {
      Date.now = () => new Date(2025, 0, 1, 12).getTime()
      selectPeriod('never')
      await checkCopy(lineC, lineD)
      await checkVisibleExport(types, other)
      selectPeriod('month')
      await checkCopy(lineB)
      selectPeriod('week')
      assert.equal(control('last-used-counts').textContent,
        T.saved_search_last_used_counts({ all: 4, today: 1, week: 2, month: 1, never: 2 }))
      await checkCopy(lineA, lineB)
      order.value = 'recent'
      order.onchange()
      await checkCopy(lineB, lineA)
      await checkVisibleExport(meaning, special)
      usage.value = 'frequent'
      usage.onchange()
      selectPeriod('today')
      assert.equal(control('usage-counts').textContent,
        T.saved_search_usage_counts({ all: 1, unused: 0, light: 1, frequent: 0 }))
      assert.equal(control('last-used-counts').textContent,
        T.saved_search_last_used_counts({ all: 1, today: 0, week: 1, month: 0, never: 0 }))
      assert.ok(list.innerHTML.includes(T.saved_searches_no_matches))
      await checkEmpty()
      selectPeriod('week')
      typeFilter(filter, 'plan')
      typeFilter(query, '<tag>')
      pinned.checked = true
      pinned.onchange()
      await checkCopy(lineA)
      await checkVisibleExport(special)
      await checkFullExport()
      control('clear').onclick()
      assert.equal(order.value, 'recent')
      await checkCopy(lineB, lineA, lineC, lineD)
      order.value = 'original'
      order.onchange()
      selectPeriod('today')
      await checkCopy(lineB)
      Date.now = () => new Date(2025, 0, 2).getTime()
      await ui.presets.saved(rules.slice())
      assert.ok(list.innerHTML.includes(T.saved_searches_no_matches))
      await checkEmpty()
      control('clear').onclick()
    } finally {
      Date.now = realNow
    }
    usage.value = 'frequent'
    usage.onchange()
    assert.equal(control('count').textContent, T.saved_search_count(1, 4))
    await checkCopy(lineA)
    typeFilter(filter, 'plan')
    pinned.checked = true
    pinned.onchange()
    await checkCopy(lineA)
    control('clear').onclick()
    await checkCopy(lineC, lineA, lineD, lineB)
    await checkVisibleExport(types, special, other, meaning)
    typeFilter(filter, ' plan ')
    await checkCopy(lineC, lineA, lineB)
    pinned.checked = true
    pinned.onchange()
    await checkCopy(lineC, lineA)
    order.value = 'most'
    order.onchange()
    await checkCopy(lineA, lineC)
    await checkVisibleExport(special, types)
    typeFilter(query, '<tag>')
    await checkCopy(lineA)
    assert.deepEqual(
      [state.savedSearchNameFilter, state.savedSearchQueryFilter, state.savedSearchPinnedOnly, state.savedSearchOrder],
      [' plan ', '<tag>', true, 'most'])
    const firstRow = list.buttons[0]
    firstRow.dataset.a = 'edit'
    await list.onclick({ target: firstRow })
    assert.equal(field('name').value, special.name)
    dialog.querySelector('[data-a="cancel"]').onclick()
    control('clear').onclick()
    assert.equal(order.value, 'most')
    await checkCopy(lineA, lineB, lineC, lineD)
    pinned.checked = true
    pinned.onchange()
    typeFilter(filter, 'notes')
    await checkEmpty()
    pinned.checked = false
    pinned.onchange()
    await checkCopy(lineB)
    typeFilter(filter, 'plan')
    await checkCopy(lineA, lineB, lineC)
    order.value = 'recent'
    order.onchange()
    await checkCopy(lineB, lineA, lineC)
    typeFilter(filter, '')
    typeFilter(query, 'e')
    await checkCopy(lineB, lineD)

    // A slow success must not hide a more recent clipboard failure.
    const slow = Promise.withResolvers()
    writeResult = slow.promise
    const earlier = click(copy)
    writeResult = Promise.reject(new Error('simulated clipboard failure'))
    await click(copy)
    writeResult = undefined
    slow.resolve()
    await earlier
    assert.equal(status.textContent, T.file_list_copy_failed)

    // Both export scopes and either filter supersede late copy feedback.
    for (const action of ['export', 'export-visible', 'filter', 'query-filter']) {
      typeFilter(query, 'e')
      const pending = Promise.withResolvers()
      writeResult = pending.promise
      const copying = click(copy)
      writeResult = undefined
      assert.equal(writes.at(-1), [lineB, lineD].join('\n'))
      let expected = ''
      if (action === 'export-visible') {
        await checkVisibleExport(meaning, other)
        expected = T.saved_search_exported(2)
      } else if (action === 'export') {
        await checkFullExport()
        expected = T.saved_search_exported(rules.length)
      } else {
        typeFilter(control(action), 'missing')
      }
      pending.resolve()
      await copying
      assert.equal(status.textContent, expected)
      control('clear').onclick()
    }
    order.value = 'original'
    order.onchange()
  }
  // After a live refresh, include every match even beyond the scroll area.
  await ui.presets.saved([...nearCapacity, meaning])
  await click(savedPanel.querySelector('#saved-search-copy-markdown'))
  const lines = writes.at(-1).split('\n')
  assert.equal(lines.length, SAVED_SEARCH_LIMIT)
  assert.match(lines[0], /^- Full 0 — /)
  assert.match(lines.at(-1), /^- Plan notes — /)
  const visibleFile = await downloadVisibleSearches()
  assert.deepEqual(JSON.parse(await visibleFile.text()).searches.map(s => s.name), [...nearCapacity, meaning].map(s => s.name))

  // A queued action must use the latest display, and expire with its panel.
  const exportButton = savedPanel.querySelector('#saved-search-export-visible')
  const queuedExport = exportButton.onclick
  const before = downloads.length
  typeFilter(savedPanel.querySelector('#saved-search-filter'), 'no matching name')
  await queuedExport()
  assert.equal(downloads.length, before, 'a queued export must not download rows hidden by a newer filter')
  assert.equal(savedPanel.querySelector('#saved-search-transfer-status').textContent, T.saved_search_export_empty)
  savedPanel.querySelector('#saved-search-clear').onclick()
  exportButton.isConnected = false
  savedPanel = null
  await click(exportButton)
  assert.equal(downloads.length, before, 'a detached export button must not start a download')
  await ui.presets.saved(previousRules)
}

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
  assert.equal(limit, 2049)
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
console.log('Saved search UI OK — visible batch pin/unpin/delete, numbered pins, duplication, full and visible JSON exports, atomic import, numbered names, capacity, transfer hints, presets, filters, edits, Markdown for visible searches and collections (order, collection limit, escaping, empty states, focus, actions, clipboard races and 3 locales)')
