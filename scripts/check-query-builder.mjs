// Synthetic records only. No filesystem or native bridge.
import assert from 'node:assert/strict'
import { LANG, translations } from '../app/ui/i18n.js'
import { analyzeQuery } from '../app/ui/query-syntax.js'
import { formatExpression, parseExpression, moveNode, queryFields, validateExpression } from '../app/ui/query-expression.js'
import { previewSearch } from '../app/ui/preview-search.js'
import { mockFileTags } from '../app/ui/file-tags-preview.js'
import { presetInput, presetRequest } from '../app/ui/presets.js'

assert.equal(LANG, 'en')
for (const locale of Object.values(translations)) {
  for (const key of queryFields) assert.ok(locale.builder[key])
  assert.ok(locale.builder.matches('2').includes('2'))
}
const memory = new Map()
globalThis.localStorage = { getItem: key => memory.get(key), setItem: (key, value) => memory.set(key, value) }
const files = [
  ['a.txt', 1024, 'internal'], ['b.txt', 2048, 'review'], ['c.txt', 1023, 'internal'],
  ['d.txt', 4096, 'unrelated'], ['e.txt', 2048, 'internal'], ['A "quote" \\ 中文.txt', 0, ''],
].map(([name, size, text], id) => ({
  id, path: '/virtual/' + name, name, ext: 'txt', parent: '/virtual', size, text, kind: 'document', mtime: 1709164800,
}))
const tag = { kind: 'edit', paths: [files[1].path], add: ['Review'], remove: [] }
await mockFileTags(tag)
function matches(query, content = true) {
  const { matchFilters, matchKind, matchText } = previewSearch({ query })
  return files.filter(f => matchKind(f) && matchFilters(f) && matchText(f, content)).map(f => f.id)
}
const query = 'AND(date:"2024-02-29", size:">=1KB", OR(tag:"Review", content:"internal"), NOT(NOT(ext:"txt")), NOT(name:"e.txt"))'
const root = parseExpression(query)
assert.equal(formatExpression(root), query)
assert.deepEqual(matches(query), [0, 1])
assert.deepEqual(matches(query, false), [1])
assert.deepEqual(matches('name:a.txt OR ext:txt AND NOT content:internal'), [0, 1, 3, 5])
assert.deepEqual(matches('NOT(NOT(content:internal))'), [0, 2, 4])
assert.deepEqual(matches('AND(after:2024-03, ext:txt)'), [])
assert.deepEqual(matches('AND(before:2024-02-29, size:0)'), [5])
assert.deepEqual(matches('AND(size:">1KB", size:"<=2KB", tag:"review")'), [])
assert.deepEqual(matches('AND(size:">1KB", size:"<=2KB")'), [1, 4])
const escaped = formatExpression({ op: 'AND', items: [{ field: 'name', value: files[5].name }] })
assert.equal(parseExpression(escaped).items[0].value, files[5].name)
assert.deepEqual(matches(escaped), [5])
assert.deepEqual(matches(escaped.slice(4, -1)), [5])
for (const text of [query, escaped, 'name:alpha AND (ext:txt OR NOT tag:Done)', 'NOT(NOT(OR(name:"Plan")))',
  'OR(name:"a, (b)", AND(size:">.5KB", date:2024-02..2024-03))', 'ext:txt ext:pdf', 'plain "two words"']) {
  const tree = parseExpression(text)
  assert.deepEqual(parseExpression(formatExpression(tree)), tree)
  assert.equal(analyzeQuery(formatExpression(tree)), null)
}
assert.deepEqual(matches(formatExpression(parseExpression('ext:txt ext:pdf'))), [0, 1, 2, 3, 4, 5])
for (const text of ['OR()', 'AND(ext:txt, NOT())', 'AND(date:2025-02-29)', 'OR(size:1.2B, name:a)',
  'NOT(size:-10)', 'AND(tag:"a,b")', 'NOT(name:"broken)', 'AND(ext:pdf,)', 'AND(tag:a) tail:',
  'AND(name:"a\\q")', 'NOT('.repeat(18) + 'ext:txt' + ')'.repeat(18), 'OR(' + Array(64).fill('word:x').join(',') + ')']) {
  assert.throws(() => parseExpression(text), Error, text)
  assert.ok(analyzeQuery(text), text)
  assert.deepEqual(matches(text), [], text)
}
const original = structuredClone(root)
assert.equal(moveNode(root, root.items[3], root.items[3].items[0]), false)
assert.deepEqual(root, original)
assert.ok(moveNode(root, root.items[0], root.items[2]))
assert.equal(root.items[1].items[2].field, 'date')
assert.ok(moveNode(root, root.items[1].items[2], root, 0))
assert.deepEqual(root, original)
assert.ok(moveNode(root, root.items[4], root.items[2], 1))
assert.deepEqual(parseExpression(formatExpression(root)), root)
assert.throws(() => validateExpression({ op: 'NOT', items: [] }), /empty/)
const saved = presetInput({ name: 'Review', query, kinds: ['document'] }, 'search')
const request = presetRequest(JSON.parse(JSON.stringify(saved)))
assert.deepEqual(parseExpression(request.query), original)
await mockFileTags({ ...tag, add: [], remove: ['Review'] })
assert.deepEqual(matches(request.query), [0])
console.log('Query builder OK — tri-lingual controls, synthetic index, exact tags, content, inclusive UTC dates, sizes, nested NOT, quoting, grouping, move guards, validation and saved query round trips')
