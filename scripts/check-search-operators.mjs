// Real preview bridge and preset storage, synthetic catalog and UTC clock.
import assert from 'node:assert/strict'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { termsForHighlight } from '../app/ui/common.js'
import { analyzeQuery } from '../app/ui/query-syntax.js'
import { syntaxIssueText } from '../app/ui/query-warning.js'
import { previewSearch } from '../app/ui/preview-search.js'
import { collectionRuleError } from '../app/ui/collection-preview.js'
import { presetInput, presetRequest, collectionCards } from '../app/ui/presets.js'
import { parseSavedSearchImport, savedSearchExport } from '../app/ui/saved-search-transfer.js'
import { parseSmartCollectionImport, smartCollectionExport } from '../app/ui/smart-collection-transfer.js'

const today = Date.UTC(2024, 2, 1, 10)
const day = 86400000
const mib = 1024 ** 2
const match = (query, props = {}, now = today) => {
  const file = { name: 'Résumé film.mp4', parent: '/virtual', kind: 'video', ext: 'mp4',
    size: 100 * mib, mtime: Date.UTC(2024, 1, 29) / 1000, ...props }
  const p = previewSearch({ query }, now)
  return p.matchKind(file) && p.matchFilters(file) && p.matchText(file, false)
}
const full = 'resume type:video ext:.MP4 size:>=100MB date:2024-02..2024-03'
assert.equal(match(full), true)
for (const change of [{ name: 'film.mp4' }, { ext: 'mov' }, { kind: 'image' }, { size: 100 * mib - 1 },
  { mtime: Date.UTC(2024, 3, 1) / 1000 }, { mtime: Date.UTC(2024, 1, 1) / 1000 - 1 }]) {
  assert.equal(match(full, change), false)
}
assert.equal(match(full, { mtime: Date.UTC(2024, 3, 1) / 1000 - 1 }), true)
assert.deepEqual(termsForHighlight(full + ' "date:bad" name:"spring trip"'), ['resume', 'date:bad', 'spring trip'])
assert.equal(match('类型:视频 大小：＞100MB 日期：2024-02'), false)
assert.equal(match('類型:“影片” 檔案大小:100MB 日期：-2天 副檔名：.MP4'), true)
assert.equal(match('size:>100mb size:<=0.5gb', { size: 100 * mib + 1 }), true)
// Native byte_count trims the unit inside a quoted value. A paste with
// trailing whitespace must remain executable and valid in the rule editor.
for (const query of ['film size:">=100 MB " type:video', 'film 大小：“＞＝100 MB　” type:video']) {
  assert.equal(analyzeQuery(query), null, query)
  assert.equal(collectionRuleError({ query, kinds: [] }, syntaxIssueText), '')
  assert.deepEqual(previewSearch({ query }).terms, ['film'])
  assert.equal(match(query), true)
  assert.equal(match(query, { size: 100 * mib - 1 }), false)
}
const badUnit = 'film size:">=100 XB " type:video'
const badSpan = analyzeQuery(badUnit)
assert.equal(badSpan.type, 'size_value')
assert.equal(badUnit.slice(badSpan.start, badSpan.end), 'size:">=100 XB "')
assert.equal(match('size:>100mb <100mb'), false)
assert.equal(match('size:>1.5B', { size: 1 }), false)
assert.equal(match('size:<1.5B', { size: 1 }), true)
assert.equal(match('size:=1.5kb', { size: 1536 }), true)
assert.equal(match('date:1d'), false)
assert.equal(match('date:2d'), true)
assert.equal(match('date:2d', {}, today + day), false)
assert.equal(match('date:2024-02-29..2024-02-29'), true)
assert.equal(match('date:2024 before:2024-01'), false)
assert.equal(match('date:7d', { mtime: Date.UTC(2024, 2, 2) / 1000 }), false)
assert.equal(match('type:pdf type:video ext:mov ext:mp4'), true)
assert.deepEqual(previewSearch({ query: '"size:>1MB" "type:video" "date:7d" "ext:mov"' }).terms,
  ['size:>1mb', 'type:video', 'date:7d', 'ext:mov'])

const prefix = '📝 e\u0301 "date:bad"'
for (const [bad, code] of [
  ['size:', 'missing_value'], ['size:>10XB', 'size_value'], ['size:>9999999999TB', 'size_value'],
  ['size:==2', 'size_value'], ['date:0d', 'date_value'], ['date:4294967296d', 'date_value'],
  ['date:2023-02-29', 'date_value'], ['date:2024-03..2024-02', 'date_value'],
  ['date:2024..', 'date_value'], ['date:..', 'date_value'], ['type:bad', 'kind_value'],
  ['ext:pdf,doc', 'ext_value'], ['ext:..txt', 'ext_value'], ['大小："12 xx"', 'size_value'], ['date:“2024', 'quotes'],
]) {
  const issue = analyzeQuery(prefix + bad)
  assert.deepEqual([issue.type, issue.start, issue.end], [code, prefix.length, prefix.length + bad.length], bad)
  assert.equal(previewSearch({ query: prefix + bad }).terms.length, 4)
}
assert.equal(analyzeQuery('ok date:bad size:oops').end, 11)
assert.equal(analyzeQuery(full), null)
assert.equal(LANG, 'en')
let now = today
Date.now = () => now
const old = { id: 'legacy', name: 'Old films', query: 'DJI kind:video >100mb after:2020', kinds: [], sort: 'recent', semantic: false }
const store = new Map(['saved_searches', 'user_collections'].map(key => ['lumen.preview.' + key, JSON.stringify([old])]))
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
}
const { api } = await import('../app/ui/bridge.js')
const { ui, element } = await import('./file-list-fixture.mjs')
const input = element(), panel = element()
input.setSelectionRange = (a, b) => { input.range = [a, b] }
panel.replaceChildren = () => { panel.nodes = [] }
panel.append = node => panel.nodes.push(node)
document.querySelector = selector => ({ '#syntax-warning': panel, '#q': input })[selector]
function render(query) {
  input.value = ui.state.query = query
  ui.renderSyntaxWarning()
}
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  for (const key of ['size:', 'date:', 'type:', 'ext:']) assert.ok(T.syntax.some(([token]) => token.startsWith(key)))
  assert.ok(T.syntax_examples.every(query => !analyzeQuery(query)))
  render(prefix + 'date:2025-02-29 type:bad')
  assert.equal(panel.hidden, false)
  assert.equal(input['aria-invalid'], 'true')
  const [text, locate, help] = panel.nodes
  assert.equal(text.textContent, T.syntax_date_invalid('2025-02-29'))
  assert.equal(locate.textContent, T.syntax_locate([...prefix].length + 1))
  assert.equal(help.textContent, T.syntax_help)
  locate.onclick()
  assert.equal(document.activeElement, input)
  assert.equal(input.value.slice(...input.range), 'date:2025-02-29')
  render(full)
  assert.equal(panel.hidden, true)
  assert.equal(input['aria-invalid'], 'false')
  assert.equal(collectionRuleError({ query: full, kinds: [] }, syntaxIssueText), '')
  assert.ok(collectionRuleError({ query: 'size:>bad', kinds: [] }, syntaxIssueText).includes('size:>bad'))
}
const query = 'DJI type:video ext:mp4 size:>100MB date:400d'
const saved = presetInput({ id: 's', name: 'Recent footage', query, kinds: [], sort: 'recent' })
const collection = presetInput({ ...saved, id: 'c', group: { mode: 'and', conditions: [
  { field: 'extension', value: 'mp4' },
] } }, 'collection')
assert.deepEqual(await api.savedSearches(), [old])
assert.deepEqual(await api.userCollections(), [old])
await api.saveSavedSearch(saved)
await api.saveUserCollection(collection)
const { api: reopened } = await import('../app/ui/bridge.js?operators-reopen')
const searches = await reopened.savedSearches(), collections = await reopened.userCollections()
assert.deepEqual(searches, [old, saved])
assert.deepEqual(collections, [old, collection])
const result = rule => reopened.search(presetRequest(rule))
const first = await result(saved)
assert.equal(first.total, 1)
assert.equal(first.hits[0].name, 'DJI_0032.mp4')
assert.equal((await result(old)).total, 1)
assert.equal((await result(collection)).total, 1)
assert.equal((await collectionCards(reopened, collections))[1].total, 1)
now += 90 * day
assert.equal((await result(saved)).total, 0)
assert.equal((await result(collection)).total, 0)
assert.equal((await collectionCards(reopened, collections))[1].total, 0)
assert.equal((await result(old)).total, 1)
assert.equal(parseSavedSearchImport(JSON.stringify([{ name: 'Old', query: old.query }])).searches[0].query, old.query)
assert.equal(parseSavedSearchImport(savedSearchExport(searches)).searches[1].query, query)
const oldFormat = JSON.parse(smartCollectionExport([old]))
oldFormat.version = 1
assert.equal(parseSmartCollectionImport(JSON.stringify(oldFormat)).collections[0].query, old.query)
assert.equal(parseSmartCollectionImport(smartCollectionExport(collections)).collections[1].query, query)
console.log('Search operators OK — boundaries, UTC rollover, UTF-16 selection, three languages, reopened rules and prior formats')
