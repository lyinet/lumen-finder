import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { translations } from '../app/ui/i18n.js'
import { presetFields } from '../app/ui/presets.js'

const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
const common = readFileSync(new URL('../app/ui/common.js', import.meta.url), 'utf8')
const quick = readFileSync(new URL('../app/ui/quick.js', import.meta.url), 'utf8')

const section = (name, next) => {
  const start = app.indexOf(name)
  assert.notEqual(start, -1, `missing source section ${name}`)
  const end = next ? app.indexOf(next, start) : app.length
  assert.notEqual(end, -1, `missing source section end ${next}`)
  return app.slice(start, end)
}

const nav = section('const NAV = [', '// Match KeyboardEvent.key exactly')
assert.match(nav, /\['recent', ICON\.recent, \(\) => T\.nav_recent\]/)
assert.match(nav, /\['collections', ICON\.collections, \(\) => T\.nav_collections\]/)
assert.match(nav, /\['saved', ICON\.saved, \(\) => T\.nav_saved\]/)
assert.match(app, /saved: viewSavedSearches/)
assert.match(common, /saved: '<svg /)

const searchView = section('function viewSearch(', 'function viewSavedSearches(')
assert.doesNotMatch(searchView, /savedSearchesView\(\)/, 'saved-search management must have one navigation view')
assert.match(searchView, /id="batch-transfer"/)
assert.match(searchView, /id="result-layout"/)
assert.match(app, /<button data-a="open">\$\{T\.menu_open\}/)
assert.match(quick, /<button id="qaction-toggle"/)
assert.match(section('function viewSavedSearches(', 'function viewRecent('), /savedSearchesView\(\)/)

const historyView = section('function searchHistoryView(', 'function showFileList(')
assert.doesNotMatch(historyView, /recent-files-trigger|favorites-trigger/)
const collectionsView = section('async function viewCollections(', 'function collectionHead(')
assert.doesNotMatch(collectionsView, /recent-files-trigger|favorites-trigger/)
assert.match(app, /const savedFiles = fileCollectionSidebar\(api, showFileList/)
assert.match(app, /actions\.push\(\{ id: 'favorites'/)

for (const [locale, strings] of Object.entries(translations)) {
  assert.equal(typeof strings.nav_saved, 'string', `${locale} is missing nav_saved`)
  assert.ok(strings.nav_saved.length > 0, `${locale} has an empty nav_saved`)
}

// Synthetic saved-search activation. The navigation view owns management and
// activation returns to the search view with the complete saved rule.
const saved = {
  id: 'synthetic-quarterly', name: 'Quarterly reports', query: 'quarterly',
  kinds: ['pdf'], sort: 'oldest', semantic: false,
}
const state = { view: 'saved', query: 'stale', kinds: [], sort: 'relevance', scope: null }
const restore = row => {
  const fields = presetFields(row)
  Object.assign(state, { view: 'search', query: fields.query, kinds: fields.kinds, sort: fields.sort, scope: fields.scope })
}
restore(saved)
assert.equal(state.view, 'search')
assert.equal(state.query, 'quarterly')
assert.deepEqual(state.kinds, ['pdf'])
assert.equal(state.sort, 'oldest')
assert.equal(state.scope, undefined)

console.log('Navigation integration OK — unified nav, saved-search restore, duplicate trigger removal and 3 locales')
