import assert from 'node:assert/strict'
import { resultTypes, resultTypeOf, selectResultType } from '../app/ui/result-types.js'

const files = ['a.pdf', 'b.pptx', 'c.xls', 'd.jpg', 'e.wav', 'f.mp4', 'g.RS', 'h.html', 'i.zip', 'x.abc', 'Makefile', 'CMakeLists.txt']
  .map(name => ({ path: '/virtual/a.js/' + name }))
const result = selectResultType(files, 'code')
assert.deepEqual(result.counts, [3, 1, 1, 1, 4, 2])
assert.deepEqual(result.hits, [files[6], files[7], files[10], files[11]])
assert.equal(resultTypeOf({ name: 'a.ts', kind: 'video' }), 'code')
assert.equal(resultTypeOf({ name: 'novel', kind: 'ebook' }), 'documents')
assert.deepEqual(selectResultType([], 'all').counts, [0, 0, 0, 0, 0, 0])

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: () => null }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js?types')
const req = { query: '', kinds: [], limit: 1, sort: 'name' }
const all = await api.search(req, 'all')
assert.equal(all.hits.length, 1)
assert.equal(all.result_counts.reduce((n, v) => n + v), all.total)
for (const [i, type] of resultTypes.entries()) {
  const response = await api.search(req, type)
  assert.ok(response.total > 0, type)
  assert.equal(response.total, all.result_counts[i])
  assert.deepEqual(response.result_counts, all.result_counts)
  assert.equal(resultTypeOf(response.hits[0]), type)
  const end = await api.search({ ...req, offset: response.total }, type)
  assert.deepEqual(end.hits, [])
  assert.deepEqual(end.result_counts, all.result_counts)
}
const none = await api.search({ ...req, query: 'kind:pdf', kinds: ['image'] }, 'code')
assert.equal(none.total, 0)
assert.ok(none.result_counts[0] && none.result_counts[1])
assert.deepEqual(none.result_counts.slice(2), [0, 0, 0, 0])
const calls = []
window.__TAURI__ = { core: { invoke: (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-types')
await native.search(req, 'code')
await native.search(req)
assert.deepEqual(calls, [['search', { req, resultType: 'code' }], ['search', { req }]])
console.log('Result types OK — six groups, paging, filtered counts, preview and IPC')
