// Exercise the browser preview with no external packages or real settings.
import assert from 'node:assert/strict'

const storage = new Map()
const listeners = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
globalThis.addEventListener = (event, fn) => listeners.set(event, fn)

const { api } = await import('../app/ui/bridge.js')
const changes = []
await api.on('app://content-search', value => changes.push(value))
const find = (query, names_only = false) => api.search({ query, names_only })
const semanticMatch = async () => (await api.semantic({ query: 'Japan', limit: 5000 })).hits.some(f => f.name === 'Quarterly report Q3.pdf')
assert.equal((await api.snapshot()).config.language, 'en')
assert.equal((await find('subscriptions', true)).total, 0)
assert.match((await find('subscriptions')).hits[0].snippet, /subscriptions/)
assert.equal((await find('承租方')).hits[0].ocr, true)
assert.equal(await semanticMatch(), true)
await api.setOptions({ ocr: false })
assert.equal((await find('承租方')).total, 0)
await api.setOptions({ ocr: true })
assert.equal((await find('承租方')).hits[0].ocr, true)
await api.setOptions({ contentSearch: false })
for (const term of ['subscriptions', '承租方', 'Quarterly subscriptions']) {
  const result = await find(term)
  assert.equal(result.total, 0)
  assert.deepEqual(result.kind_counts, {})
  assert.deepEqual(result.hits, [])
}
const named = (await find('Scan_20250312')).hits[0]
assert.ok(named && !named.snippet && !named.ocr && !named.text)
assert.equal(await semanticMatch(), false)
const { api: reopened } = await import('../app/ui/bridge.js?reopened')
assert.equal((await reopened.snapshot()).config.content_search, false)
assert.equal((await reopened.search({ query: 'subscriptions' })).total, 0)
await api.setOptions({ contentSearch: true })
assert.match((await find('subscriptions')).hits[0].snippet, /subscriptions/)
assert.equal(await semanticMatch(), true)
assert.deepEqual(changes, [false, true])
listeners.get('storage')({ key: 'lumen.contentSearch', newValue: 'true' })
assert.equal((await reopened.search({ query: 'subscriptions' })).total, 1)

await api.setOptions({ contentSearch: false })
for (const rows of [await api.recent(10000), await api.collection('contracts', 10000), await api.largest(10000)]) {
  assert.ok(rows.length)
  assert.ok(rows.every(f => !f.text && !f.ocr && !f.snippet), 'List results must not expose cached text or OCR')
}
console.log('Full-text search, OCR, meaning search and saved settings OK')
