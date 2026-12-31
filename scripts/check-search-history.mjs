import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import {
  SEARCH_HISTORY_LIMIT,
  normalizeSearchHistory,
  rememberSearchHistory,
  removeSearchHistory,
  searchHistoryKey,
} from '../app/ui/search-history.js'

const valid = (i, semantic = false) => ({
  query: `term-${i}`,
  kinds: i % 2 ? ['pdf', 'document'] : ['image'],
  sort: ['relevance', 'recent', 'oldest', 'largest', 'name'][i % 5],
  semantic,
})

// A pre-existing config may omit fields, contain obsolete kinds or carry bad
// rules. The reader must keep valid data without mutating the source array.
const legacy = [
  { query: '  invoice  ', kinds: ['pdf', 'retired', 'pdf'], sort: 'recent', semantic: false },
  { query: '', kinds: ['retired'], sort: 'recent', semantic: false },
  { query: 'too-long', kinds: ['pdf'], sort: 'never', semantic: false },
  { query: 'meaning', kinds: ['obsolete'], sort: 'relevance', semantic: true },
  { query: 'invoice', kinds: ['pdf'], sort: 'recent', semantic: false },
]
const legacyCopy = structuredClone(legacy)
const cleaned = normalizeSearchHistory(legacy)
assert.deepEqual(cleaned, [
  { query: 'invoice', kinds: ['pdf'], sort: 'recent', semantic: false },
  { query: 'meaning', kinds: [], sort: 'relevance', semantic: true },
])
assert.deepEqual(legacy, legacyCopy, 'normalizing legacy config must be non-mutating')

let stored = cleaned
const save = entry => { stored = rememberSearchHistory(stored, entry); return structuredClone(stored) }
const remove = entry => { stored = removeSearchHistory(stored, entry); return structuredClone(stored) }
const clear = () => { stored = []; return [] }

// Saving a repeated condition deduplicates it and makes it the newest entry.
save({ query: ' invoice ', kinds: ['pdf'], sort: 'recent', semantic: false })
assert.equal(stored.length, 2)
assert.equal(stored[0].query, 'invoice')
assert.deepEqual(stored[0].kinds, ['pdf'])

// The newest 20 valid synthetic entries survive, in newest-first order.
for (let i = 0; i < 25; i++) save(valid(i))
assert.equal(stored.length, SEARCH_HISTORY_LIMIT)
assert.equal(stored[0].query, 'term-24')
assert.equal(stored.at(-1).query, 'term-5')
assert.equal(new Set(stored.map(searchHistoryKey)).size, SEARCH_HISTORY_LIMIT)

// A rerun uses the complete stored rule, including type and sort fields.
const rerun = stored[3]
let request = null
const run = entry => { request = { query: entry.query, kinds: [...entry.kinds], sort: entry.sort, semantic: entry.semantic } }
run(rerun)
assert.deepEqual(request, rerun, 'rerun must preserve the stored search rule')

const beforeDelete = stored.length
remove(rerun)
assert.equal(stored.length, beforeDelete - 1)
assert.equal(stored.some(entry => searchHistoryKey(entry) === searchHistoryKey(rerun)), false)
assert.equal(clear().length, 0)
assert.deepEqual(stored, [])

// Integration against the browser preview bridge. The app's actual
// rememberSuccessfulSearch must pass one normalized entry to the bridge, not
// pass that entry through the array normalizer.
globalThis.window = {}
globalThis.location = { hash: '' }
const previewStorage = new Map()
globalThis.localStorage = {
  getItem: key => previewStorage.get(key) ?? null,
  setItem: (key, value) => previewStorage.set(key, String(value)),
}
globalThis.document = {
  body: { classList: { add() {} } }, documentElement: {},
  querySelector: () => null, getElementById: () => ({ hidden: true }),
  createElement: () => ({ innerHTML: '', content: { firstElementChild: {} } }),
}
globalThis.addEventListener = () => {}
const appUrl = new URL('../app/ui/app.js', import.meta.url)
const hooks = registerHooks({
  load(url, context, next) {
    if (url !== appUrl.href) return next(url, context)
    const source = readFileSync(appUrl, 'utf8')
    const end = source.indexOf('\nstartupFrame()')
    assert.ok(end > 0)
    return { format: 'module', shortCircuit: true, source: source.slice(0, end) + '\nexport { dismissSearchHistorySuggestions, rememberSuccessfulSearch, renderSearchSuggestions, state, usePreset }' }
  },
})
const ui = await import(appUrl).finally(() => hooks.deregister())
const q = { value: '', focus() { document.activeElement = this } }
const suggestionBox = { hidden: true, innerHTML: '', onclick: null }
const nav = { querySelector: () => null, querySelectorAll: () => [] }
const nodes = new Map([['#q', q], ['#search-suggestions', suggestionBox], ['#nav', nav]])
document.querySelector = selector => nodes.get(selector) ?? null
ui.state.view = 'search'
ui.state.snapshot = { semanticReady: true, config: { semantic: true } }
ui.state.searchHistory = [
  { query: 'invoice', kinds: ['pdf'], sort: 'recent', semantic: false },
  { query: '北海道', kinds: [], sort: 'relevance', semantic: true },
]
document.activeElement = q
ui.renderSearchSuggestions(entry => ui.usePreset(entry, 'search', () => {}))
assert.equal(suggestionBox.hidden, false, 'focused empty search must show history suggestions')
assert.ok(suggestionBox.innerHTML.includes('invoice') && suggestionBox.innerHTML.includes('北海道'))
const clicked = { dataset: { historyIndex: '1' } }
suggestionBox.onclick({ target: { closest: () => clicked } })
assert.deepEqual({ query: ui.state.query, kinds: [...ui.state.kinds], sort: ui.state.sort, semantic: ui.state.semantic }, ui.state.searchHistory[1], 'clicking a suggestion restores its complete rule')
q.value = ''
ui.state.searchHistorySuggestionsDismissed = false
ui.renderSearchSuggestions()
let prevented = false, stopped = false
ui.dismissSearchHistorySuggestions({ key: 'Escape', preventDefault() { prevented = true }, stopPropagation() { stopped = true } }, q)
assert.equal(suggestionBox.hidden, true, 'Escape closes the suggestion list')
assert.equal(prevented && stopped, true)
ui.state.searchHistory = []
ui.state.searchHistorySuggestionsDismissed = false
ui.renderSearchSuggestions()
assert.equal(suggestionBox.hidden, true, 'empty history must not show an empty suggestion box')
assert.equal(suggestionBox.innerHTML, '')

ui.state.searchHistory = []
ui.state.seq = 41
ui.state.query = '  contracts  '
ui.state.kinds = new Set(['pdf'])
ui.state.sort = 'largest'
ui.state.semantic = false
await ui.rememberSuccessfulSearch(41)
assert.deepEqual(JSON.parse(previewStorage.get('lumen.preview.search_history')), [{
  query: 'contracts', kinds: ['pdf'], sort: 'largest', semantic: false,
}], 'successful search must reach preview storage as one normalized entry')

console.log('Search history OK — legacy filtering, cap, dedupe, rerun, delete, clear, suggestions, restore, Escape and preview persistence')
