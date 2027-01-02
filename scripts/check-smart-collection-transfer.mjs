// Offline synthetic checks for smart collection JSON backup and migration.
import assert from 'node:assert/strict'
import {
  SMART_COLLECTION_FORMAT, SMART_COLLECTION_VERSION, parseSmartCollectionImport,
  smartCollectionExport, smartCollectionInput,
} from '../app/ui/smart-collection-transfer.js'

const source = [
  { id: 'local-1', name: 'Tax documents', query: 'tax after:2025', kinds: ['pdf', 'document'], sort: 'recent', semantic: false },
  { id: 'local-2', name: '照片', query: '', kinds: ['image'], sort: 'name', semantic: false },
]
const text = smartCollectionExport(source)
const document = JSON.parse(text)
assert.deepEqual(document, {
  format: SMART_COLLECTION_FORMAT,
  version: SMART_COLLECTION_VERSION,
  collections: [
    { name: 'Tax documents', query: 'tax after:2025', kinds: ['pdf', 'document'], sort: 'recent' },
    { name: '照片', query: '', kinds: ['image'], sort: 'name' },
  ],
})
assert.equal(text.endsWith('\n'), true)
assert.deepEqual(parseSmartCollectionImport(text), {
  collections: [
    { name: 'Tax documents', query: 'tax after:2025', kinds: ['pdf', 'document'], sort: 'recent', semantic: false },
    { name: '照片', query: '', kinds: ['image'], sort: 'name', semantic: false },
  ], invalid: 0, duplicate: 0, error: null,
})

const mixed = JSON.stringify({
  format: SMART_COLLECTION_FORMAT,
  version: SMART_COLLECTION_VERSION,
  collections: [
    { name: 'Existing', query: 'old', kinds: ['document'], sort: 'recent' },
    { name: 'New', query: 'invoice', kinds: ['pdf'], sort: 'recent' },
    { name: 'New', query: 'second', kinds: ['pdf'], sort: 'name' },
    { name: 'Bad empty', query: '', kinds: [], sort: 'name' },
    { name: 'Bad kind', query: 'term', kinds: ['obsolete'], sort: 'name' },
    { name: '', query: 'term', kinds: ['pdf'], sort: 'name' },
  ],
})
const parsed = parseSmartCollectionImport(mixed, [{ name: 'Existing' }])
assert.equal(parsed.error, null)
assert.deepEqual(parsed.collections.map(item => item.name), ['New'])
assert.equal(parsed.duplicate, 2, 'existing and repeated names are skipped')
assert.equal(parsed.invalid, 3, 'empty conditions, unknown kinds and empty names are rejected')
assert.equal(parseSmartCollectionImport('{').error, 'invalid_json')
assert.equal(parseSmartCollectionImport(JSON.stringify({ format: SMART_COLLECTION_FORMAT, version: SMART_COLLECTION_VERSION + 1, collections: [] })).error, 'invalid_format')
assert.equal(parseSmartCollectionImport(JSON.stringify({ format: 'other', version: 1, collections: [] })).error, 'invalid_format')

const composed = parseSmartCollectionImport(JSON.stringify({
  format: SMART_COLLECTION_FORMAT, version: 1,
  collections: [{ name: 'Café', query: 'coffee', kinds: ['document'], sort: 'relevance' }],
}), [{ name: 'Café' }])
assert.equal(composed.duplicate, 1, 'names compare after NFC normalization')

const imported = smartCollectionInput(parsed.collections[0])
assert.equal(imported.name, 'New')
assert.equal(imported.semantic, false)
assert.match(imported.id, /^collection-/)
assert.deepEqual(Object.keys(JSON.parse(smartCollectionExport([imported])).collections[0]).sort(), ['kinds', 'name', 'query', 'sort'])
console.log('Smart collection JSON schema, validation, duplicate skipping, IDs and round trip OK')
