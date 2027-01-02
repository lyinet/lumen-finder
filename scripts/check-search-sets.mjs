// Synthetic local index, browser storage and main-window controls only.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'
import { currentSources, setSources, setRule, setCollection } from '../app/ui/search-sets.js'
import { groupIssue } from '../app/ui/collection-conditions.js'
import { collectionCards, presetRequest } from '../app/ui/presets.js'
import { parseSmartCollectionImport, smartCollectionExport } from '../app/ui/smart-collection-transfer.js'
import { exportWorkspace, parseWorkspace } from '../app/ui/workspace.js'
import { presetSummary } from '../app/ui/common.js'
import { previewSearch } from '../app/ui/preview-search.js'

assert.equal(LANG, 'en')
const storage = new Map()
let rejectWrite = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) {
    if (rejectWrite) throw new Error('synthetic storage failure')
    storage.set(key, value)
  },
}
const { api } = await import('../app/ui/bridge.js')
const base = { id: 'both', query: 'ext:txt', kinds: [], sort: 'recent', semantic: false }
const a = { ...base, name: 'A <tag>', useCount: 5 }
const b = { ...base, name: 'Café', query: '', group: {
  mode: 'or', conditions: [{ field: 'name', value: 'sample-b' }, { field: 'extension', value: 'pdf' }],
} }
const rules = { savedSearches: [a], userCollections: [b] }
const [left, right, builtin] = setSources(rules)
const combine = mode => setRule(mode, left, right)
assert.throws(() => setRule('difference', left, structuredClone(left)), /same_source/)
assert.equal(currentSources([left], { savedSearches: [{ ...a, useCount: 9, pinned: true }] }), true)
assert.equal(currentSources([left], { savedSearches: [{ ...a, query: 'changed' }] }), false)
assert.equal(currentSources([left], { savedSearches: [a, a] }), false)
assert.equal(setSources({ savedSearches: [null, a, a, { ...a, id: 'sem', semantic: true }], userCollections: [] })
  .some(s => s.row), false)
assert.equal(groupIssue({ mode: 'difference', conditions: [left.operand] }).code, 'invalid')
assert.equal(groupIssue({ mode: 'and', conditions: [left.operand] }).code, 'invalid')
assert.equal(groupIssue({ mode: 'union', conditions: [left.operand, { field: 'builtin', id: 'bogus' }] }).code, 'invalid')
const hit = (id, ext, name) => ({ id, path: '/virtual/' + id + '/' + name, name, ext, parent: '/virtual', kind: ext === 'pdf' ? 'pdf' : 'document' })
const files = [hit(1, 'txt', 'sample-a.txt'), hit(2, 'txt', 'sample-b.txt'), hit(3, 'pdf', 'invoice.pdf'),
  hit(4, 'txt', 'sample-b.txt'), hit(5, 'png', 'other.png')]
const ids = (rule, content = false) => {
  const p = previewSearch(rule)
  return files.filter(f => p.matchKind(f) && p.matchFilters(f) && p.matchText(f, content)).map(f => f.id)
}
assert.deepEqual(ids(combine('intersection')), [2, 4])
assert.deepEqual(ids(combine('union')), [1, 2, 3, 4])
assert.deepEqual(ids(combine('difference')), [1])
assert.deepEqual(ids(setRule('difference', right, left)), [3])
assert.deepEqual(ids(setRule('union', left, builtin)), [1, 2, 3, 4])
const textRule = combine('intersection')
textRule.group.conditions[1] = { ...left.operand, query: 'inside', kinds: ['document'] }
files[0].text = 'inside'
assert.deepEqual(ids(textRule), [])
assert.deepEqual(ids(textRule, true), [1])
const fresh = setCollection([b], '  New  ', combine('difference'))
assert.equal(fresh.name, 'New')
assert.notEqual(fresh.id, b.id)
assert.ok(!JSON.stringify(fresh.group).includes('useCount'))
assert.throws(() => setCollection([b], 'Cafe\u0301', fresh), /duplicate_collection/)
const serialized = smartCollectionExport([fresh])
assert.deepEqual(parseSmartCollectionImport(serialized).collections[0].group, fresh.group)
const bundle = exportWorkspace({ collections: [fresh], searches: [], favorites: [], history: [], groups: [] })
assert.deepEqual(parseWorkspace(bundle).collections[0].group, fresh.group)
let nested = fresh
for (let i = 2; i <= 3; i++) {
  const [previous, other] = setSources({ savedSearches: [], userCollections: [nested] })
  nested = setCollection([nested], 'Set ' + i, setRule('union', previous, other))
  assert.ok(!groupIssue(nested.group))
}
assert.ok(setSources({ savedSearches: [], userCollections: [nested] }).every(s => !s.row))
const damaged = structuredClone(fresh)
damaged.group.conditions[1] = { field: 'builtin', id: 'unknown' }
assert.equal(presetSummary(damaged, 'collection'), T.conditions.invalid)
assert.equal(parseSmartCollectionImport(smartCollectionExport([damaged])).invalid, 1)
const results = await api.search(presetRequest(fresh, 3))
assert.ok(results.total >= 1)
assert.equal((await collectionCards(api, [fresh]))[0].total, results.total)
assert.equal((await api.collectionSearch(presetRequest(fresh))).total, results.total)
const fixture = await import('./file-list-fixture.mjs')
const { ui, element } = fixture
const { state } = ui
const makeNode = html => {
  const node = element(html)
  node.children = []
  node.append = (...items) => node.children.push(...items)
  return node
}
const view = makeNode('')
document.createElement = () => ({ set innerHTML(html) { this.content = { firstElementChild: makeNode(html) } } })
document.querySelector = key => key === '#view' ? view : null
const keyA = 'lumen.preview.saved_searches', keyB = 'lumen.preview.user_collections'
async function show(saved = [a], custom = [b]) {
  storage.set(keyA, JSON.stringify(saved))
  storage.set(keyB, JSON.stringify(custom))
  Object.assign(state, { savedSearches: await api.savedSearches(), userCollections: await api.userCollections(),
    view: 'collections', customCollection: null, collection: null, ready: true })
  view.children = []
  await ui.viewCollections(view)
  const links = view.children.at(-1).children.find(c => c.html.includes('id="combine-collections"'))
  assert.ok(links.html.includes(T.search_sets.title))
  const trigger = links.querySelector('#combine-collections')
  trigger.isConnected = true
  trigger.focus()
  trigger.onclick()
  await settle()
  return trigger
}
const get = selector => fixture.modal.querySelector(selector)
const change = (selector, value) => { get(selector).value = value; return get(selector).onchange() }
const submit = async name => {
  get('#set-name').value = name
  await get('form').onsubmit({ preventDefault() {} })
  await settle()
}
const original = api.search
api.collections = async () => []
api.collectionSearch = async () => ({ total: 0, hits: [] })
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  const trigger = await show([], [])
  assert.ok(fixture.modal.html.includes(T.search_sets.empty))
  assert.equal(get('#set-save').disabled, true)
  get('#set-cancel').onclick()
  assert.equal(document.activeElement, trigger)
  await show()
  assert.ok(fixture.modal.html.includes('A &lt;tag&gt;'))
  assert.ok(!fixture.modal.html.includes('A <tag>'))
  assert.equal(get('#set-save').disabled, false)
  assert.ok(get('.preview-samples').innerHTML.toLowerCase().includes('sample-b'))
  assert.ok(presetSummary(fresh, 'collection').includes(T.search_sets.difference))
  await change('#set-right', '0')
  assert.equal(get('.preview-status').textContent, T.search_sets.same)
  assert.equal(get('#set-save').disabled, true)
  await change('#set-right', '1')
  await change('#set-mode', 'difference')
  await get('#set-swap').onclick()
  assert.equal(get('#set-left').value, '1')
  await submit('   ')
  assert.equal(get('.preset-error').textContent, T.preset_name_required)
  await submit('Cafe\u0301')
  assert.equal(get('.preset-error').textContent, T.collection_name_taken)
  rejectWrite = true
  await submit('Copy')
  assert.equal(get('.preset-error').textContent, T.action_error)
  assert.deepEqual(await api.userCollections(), [b])
  rejectWrite = false
  storage.set(keyA, JSON.stringify([{ ...a, useCount: 6 }]))
  await submit('Copy')
  assert.equal(fixture.modal, null)
  const [, copy] = await api.userCollections()
  assert.equal(state.customCollection, copy.id)
  assert.deepEqual(copy.group, setRule('difference', right, left).group)
  assert.equal((await api.savedSearches())[0].useCount, 6)
  assert.equal((await api.userCollections())[0].name, b.name)
  ui.presetDialog('collection', copy)
  const editor = get('.condition-editor')
  assert.equal(editor.querySelector('[data-mode]').value, 'difference')
  editor.querySelector('[data-swap]').onclick()
  assert.ok(editor.querySelector('p').textContent.includes('A <tag>'))
  get('[data-a="cancel"]').onclick()
}
// A remote edit can reach the open dialog either by notification or via
// the compare-and-insert check when the notification is still in transit.
await show()
storage.set(keyA, JSON.stringify([{ ...a, useCount: 7 }]))
await ui.presets.refresh({ kind: 'saved_searches' })
assert.equal(get('#set-save').disabled, false)
storage.set(keyA, '[]')
await ui.presets.refresh({ kind: 'saved_searches' })
assert.equal(get('.preview-status').textContent, T.search_sets.changed)
assert.equal(get('#set-save').disabled, true)
assert.equal(get('.preview-samples').innerHTML, '')
get('#set-cancel').onclick()
await show()
storage.set(keyA, JSON.stringify([{ ...a, query: 'changed' }]))
await submit('Race')
assert.equal(get('.preview-status').textContent, T.search_sets.changed)
assert.equal(get('#set-save').disabled, true)
assert.deepEqual(await api.userCollections(), [b])
get('#set-cancel').onclick()
await show()
storage.set(keyB, '[]')
await submit('Race')
assert.equal(get('.preview-status').textContent, T.search_sets.changed)
assert.deepEqual(await api.userCollections(), [])
get('#set-cancel').onclick()
api.search = async () => { throw new Error('synthetic preview error') }
await show()
assert.equal(get('.preview-status').textContent, T.search_sets.failed)
assert.equal(get('#set-save').disabled, true)
let finish
api.search = () => new Promise(resolve => { finish = resolve })
const slow = get('#set-retry').onclick()
api.search = async req => {
  assert.equal(req.limit, 3)
  assert.equal(req.offset, 0)
  return { hits: [], total: 0 }
}
await change('#set-mode', 'union')
finish({ hits: [files[0]], total: 1 })
await slow
assert.equal(get('.preview-status').textContent, T.collection_preview_zero)
assert.equal(get('.preview-samples').innerHTML, '')
await submit('Empty')
assert.equal((await api.userCollections())[1].group.mode, 'union')
api.search = original
await show()
let late
api.search = () => new Promise(resolve => { late = resolve })
const pending = change('#set-mode', 'difference')
const panel = get('.preview-status')
get('#set-cancel').onclick()
late({ total: 1, hits: [files[0]] })
await pending
assert.equal(fixture.modal, null)
assert.equal(panel.textContent, T.collection_preview_loading)
api.search = original

// A named set remains executable after both sources are removed.
storage.set(keyA, '[]')
storage.set(keyB, JSON.stringify([fresh]))
const { api: reopened } = await import('../app/ui/bridge.js?set-reopen')
const [reloaded] = await reopened.userCollections()
assert.deepEqual(reloaded, fresh)
assert.equal((await reopened.collectionSearch(presetRequest(reloaded))).total, results.total)
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?set-native')
await native.saveUserCollection(fresh, [b], 1, [a])
assert.deepEqual(calls, [['save_user_collection', {
  collection: fresh, expected: [b], insertAt: 1, expectedSearches: [a],
}]])
console.log('Search sets OK — full rules, scopes, imports, live previews, conflicts, retry and collection saves in all three languages')
