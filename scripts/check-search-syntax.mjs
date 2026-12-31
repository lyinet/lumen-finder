// Simulate the search language and the browser preview without a DOM or a Mac build.
import assert from 'node:assert/strict'
import { analyzeQuery } from '../app/ui/query-syntax.js'
import { previewSearch } from '../app/ui/preview-search.js'
import { translations } from '../app/ui/i18n.js'

for (const locale of Object.values(translations)) {
  assert.ok(locale.syntax.some(([token]) => token === '⌘J'), 'syntax help must explain meaning search')
  assert.ok(locale.syntax.some(([token]) => token === 'hetong'), 'pinyin help must insert an executable example')
  assert.equal(locale.syntax.some(([token]) => token === 'hetong / ht'), false, 'pinyin label must not be inserted as a query')
  assert.equal(locale.syntax_examples.length, 4, 'each locale needs the same example count')
  assert.ok(locale.syntax_examples.every(example => example.trim()), 'examples must be usable input')
}

const valid = [
  '合同 kind:pdf >10mb after:2024-03',
  'name:"季度 报告" in:"Application Support"',
  '"meeting: 10:30" kind:pdf',
  '“類型：隨筆”',
  '"name:" "kind:unknown" "after:2025-02-30"',
  'name:"part: one" 在：“草稿：二”',
  'note"part: one"',
  'hetong',
  'https://example.com',
  '类型:视频',
  'before:2025-02-28 <=1.5gb',
]
for (const query of valid) assert.equal(analyzeQuery(query), null, `valid query was flagged: ${query}`)

assert.equal(analyzeQuery('foo:bar').type, 'unknown_key')
assert.equal(analyzeQuery('foo:"bar"').type, 'unknown_key')
assert.equal(analyzeQuery('"part: one" foo:"bar"').type, 'unknown_key')
assert.equal(analyzeQuery('"part: one"kind:"wrong"').type, 'kind_value')
assert.equal(analyzeQuery('類型：“隨筆”').type, 'kind_value')
assert.equal(analyzeQuery('after:"2025-02-30"').type, 'date_value')
assert.equal(analyzeQuery('name:""').type, 'missing_value')
assert.equal(analyzeQuery('"part: one').type, 'quotes')
assert.equal(analyzeQuery('name:“part: one').type, 'quotes')
assert.equal(analyzeQuery('kind:spreadsheett').type, 'kind_value')
assert.equal(analyzeQuery('ext:pdf,doc').type, 'ext_value')
assert.equal(analyzeQuery('after:2024-02-30').type, 'date_value')
assert.equal(analyzeQuery('>very-large').type, 'size_value')
assert.equal(analyzeQuery('name:').type, 'missing_value')
assert.equal(analyzeQuery('"quarterly report').type, 'quotes')

const day = value => Date.parse(`${value}T00:00:00Z`) / 1000
const file = {
  id: 1, kind: 'pdf', ext: 'pdf', name: '季度报告.pdf', parent: '/Fixture/Downloads',
  size: 12 * 1024 * 1024, mtime: day('2025-03-12'),
}
let parsed = previewSearch({ query: 'kind:pdf after:2025-03 >10mb' })
assert.equal(parsed.matchKind(file), true)
assert.equal(parsed.matchFilters(file), true)
parsed = previewSearch({ query: 'kind:image after:2025-03' })
assert.equal(parsed.matchKind(file), false)
parsed = previewSearch({ query: 'name:季度报告' })
assert.equal(parsed.matchFilters(file), true)
parsed = previewSearch({ query: 'kind:pdf before:2025-03-11' })
assert.equal(parsed.matchFilters(file), false)

console.log('Search syntax diagnostics, quoted colons, filters, pinyin-compatible free text and semantic entry checks OK')
