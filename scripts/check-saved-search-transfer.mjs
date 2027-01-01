// Synthetic UTF-8 backups only. No file picker, user data or native bridge.
import assert from 'node:assert/strict'
import {
  SAVED_SEARCH_FORMAT, SAVED_SEARCH_VERSION, parseSavedSearchImport,
  savedSearchExport, savedSearchInput,
} from '../app/ui/saved-search-transfer.js'
import { parseSmartCollectionImport, smartCollectionExport } from '../app/ui/smart-collection-transfer.js'

const keyword = { name: 'Contracts', query: '"sample" after:2025', kinds: ['pdf', 'document'], sort: 'recent', semantic: false }
const typeOnly = { name: '相片', query: '', kinds: ['image'], sort: 'name', semantic: false }
const meaning = { name: 'Café', query: 'a cup of coffee', kinds: [], sort: 'relevance', semantic: true }
const searches = [keyword, typeOnly, meaning]
const source = searches.map((fields, i) => ({ id: 'local-' + i, ...fields, results: ['/virtual/example'], history: [] }))
const original = structuredClone(source)
const text = savedSearchExport(source)
const backup = JSON.parse(text)
assert.equal(SAVED_SEARCH_FORMAT, 'lumen-finder.saved-searches')
assert.equal(SAVED_SEARCH_VERSION, 1)
assert.deepEqual(backup, { format: SAVED_SEARCH_FORMAT, version: SAVED_SEARCH_VERSION, searches })
assert.ok(text.endsWith('\n'))
assert.deepEqual(source, original)
assert.deepEqual(parseSavedSearchImport('\uFEFF' + text), { searches, invalid: 0, duplicate: 0, error: null })
assert.deepEqual(parseSavedSearchImport(savedSearchExport([])), { searches: [], invalid: 0, duplicate: 0, error: null })
assert.equal(parseSmartCollectionImport(text).error, 'invalid_format')
assert.equal(parseSavedSearchImport(smartCollectionExport([keyword])).error, 'invalid_format')
const decode = rows => parseSavedSearchImport(JSON.stringify({ ...backup, searches: rows }))
for (const value of [null, [], 1, 'file', {}, { ...backup, format: 'other' },
  { ...backup, version: 2 }, { ...backup, version: '1' }, { ...backup, version: undefined },
  { ...backup, searches: {} }, { ...backup, searches: null }, { ...backup, searches: undefined }]) {
  assert.deepEqual(parseSavedSearchImport(JSON.stringify(value)), { searches: [], invalid: 0, duplicate: 0, error: 'invalid_format' })
}
for (const broken of ['', '{', text + '{}']) {
  assert.deepEqual(parseSavedSearchImport(broken), { searches: [], invalid: 0, duplicate: 0, error: 'invalid_json' })
}

const invalid = [
  null, 3, [], {}, 'word',
  ...[{ name: null }, { name: '  ' }, { name: '🗂'.repeat(121) }, { name: '\ud800' },
    { query: false }, { query: '\udfff' }, { query: 'a'.repeat(2001) },
    { kinds: 'pdf' }, { kinds: ['pdf', 'unknown'] }, { kinds: [1] }, { kinds: undefined },
    { sort: 'invalid' }, { sort: null }, { semantic: 'false' }, { semantic: 0 }, { semantic: undefined },
    { query: ' ', kinds: [] }, { query: ' ', semantic: true, kinds: ['pdf'] },
  ].map(fields => ({ ...keyword, ...fields })),
]
const fullLength = { ...keyword, name: '🗂'.repeat(120), query: '📄'.repeat(2000) }
assert.deepEqual(decode([...invalid, keyword, fullLength]), {
  searches: [keyword, fullLength], invalid: invalid.length, duplicate: 0, error: null,
})
const mixed = JSON.stringify({ ...backup, searches: [
  { ...meaning, name: '  Cafe\u0301 ' },
  { ...keyword, name: ' Contracts ', query: ' ' + keyword.query + ' ', kinds: ['pdf', 'pdf', 'document'], id: 'forged' },
  { ...keyword, query: 'changed' }, typeOnly, { ...typeOnly, name: '相片 ' },
] })
const parsed = parseSavedSearchImport(mixed, [{ name: meaning.name }])
assert.deepEqual(parsed, { searches: [keyword, typeOnly], invalid: 0, duplicate: 3, error: null })
const restored = savedSearchInput({ ...meaning, id: 'forged' })
assert.match(restored.id, /^search-/)
assert.notEqual(savedSearchInput(meaning).id, restored.id)
assert.deepEqual(restored, { id: restored.id, ...meaning })
assert.equal(savedSearchExport(searches.map(savedSearchInput)), text)
console.log('Saved search v1 JSON round trip, semantic mode, strict validation, name conflicts and fresh IDs OK')
