// Open real detail views with synthetic results and memory-backed storage.
import assert from 'node:assert/strict'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { MATCH_LIMIT } from '../app/ui/collection-history.js'
const storage = new Map()
let reject = false, writes = 0
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => storage.get(k) ?? null,
  setItem(k, value) {
    if (reject) throw new Error('quota')
    storage.set(k, String(value))
    writes++
  },
}
const { api } = await import('../app/ui/bridge.js')
const { element, ui } = await import('./file-list-fixture.mjs')
assert.equal(LANG, 'en')
const rule = { id: 'invoices', name: 'Test', query: 'invoice', kinds: [], semantic: false, sort: 'name' }
const key = 'lumen.preview.user_collections'
const file = path => ({
  path, parent: path.slice(0, path.lastIndexOf('/')), name: path.split('/').at(-1),
  kind: 'pdf', size: 50, mtime: 1200,
})
let rows, total, searchFail = false
api.search = async req => {
  if (searchFail) throw new Error('index unavailable')
  assert.equal(req.limit, MATCH_LIMIT)
  return { hits: rows.slice(0, req.limit), total: total ?? rows.length }
}
api.collection = async (id, limit) => rows.slice(0, limit)
api.collections = async () => [{ id: rule.id, files: rows.length }]
const show = async (builtin = false) => {
  Object.assign(ui.state, { view: 'collections', userCollections: [rule], customCollection: builtin ? null : rule.id,
    collection: builtin ? rule.id : null })
  const view = element()
  view.children = []
  view.append = node => view.children.push(node)
  await ui.viewCollections(view)
  const sc = view.children[1]
  assert.ok(sc.html.includes(T.match_history.title))
  return { notice: sc.querySelector('#match-notice'), summary: sc.querySelector('#match-change').innerHTML,
    list: sc.querySelector('#list').innerHTML, retry: sc.querySelector('#match-retry') }
}
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  storage.clear()
  storage.set(key, JSON.stringify([rule]))
  rows = []
  const empty = await show()
  assert.equal(empty.notice.textContent, T.match_history.first)
  assert.ok(empty.list.includes(T.collection_empty_title))
  assert.equal(empty.summary, '')
  const base = Array.from({ length: 300 }, (_, i) => file('/virtual/' + i))
  rows = [...base, file('/old/<report>.pdf')]
  const added = await show()
  assert.ok(added.summary.includes(T.match_history.summary('301', '0')))
  assert.ok(!added.list.includes('report'))
  rows[300] = file('/new/<report>.pdf')
  const delta = await show()
  assert.ok(delta.summary.includes(T.match_history.summary('1', '1')))
  assert.ok(delta.summary.includes(T.match_history.added) && delta.summary.includes(T.match_history.removed))
  assert.ok(delta.summary.includes('/old/&lt;report&gt;') && delta.summary.includes('/new/&lt;report&gt;'))
  assert.match(delta.summary, /<time datetime="[0-9]{4}-/)
  const count = writes
  rows.reverse()
  const same = await show()
  assert.equal(same.notice.textContent, T.match_history.unchanged)
  assert.equal(same.summary, delta.summary)
  assert.equal(writes, count)
  const before = storage.get(key)
  total = rows.length + 1
  assert.ok((await show()).notice.innerHTML.includes(T.match_history.incomplete))
  total = MATCH_LIMIT + 1
  assert.ok((await show()).notice.innerHTML.includes(T.match_history.limit))
  total = undefined
  searchFail = true
  const failed = await show()
  searchFail = false
  assert.ok(failed.notice.innerHTML.includes(T.summary_error))
  assert.equal(typeof failed.retry.onclick, 'function')
  rows = []
  reject = true
  const blocked = await show()
  assert.ok(blocked.notice.innerHTML.includes(T.match_history.failed))
  assert.equal(blocked.summary, delta.summary)
  await assert.rejects(api.deleteUserCollection(rule.id, [rule]))
  reject = false
  assert.equal(storage.get(key), before)
  assert.ok((await show()).summary.includes(T.match_history.summary('0', '301')))
  assert.equal((await show(true)).notice.textContent, T.match_history.first)
}
const peer = (await import('../app/ui/bridge.js?history-restart')).api
const old = await peer.collectionHistory(rule.id, rule)
assert.equal(old.latest.removed.length, 301)
const payload = { revision: old.revision, paths: ['/new/1'] }
await api.collectionHistory(rule.id, rule, payload)
await assert.rejects(peer.collectionHistory(rule.id, rule, { ...payload, paths: [] }), /collection_history_changed/)
await assert.rejects(peer.collectionHistory(rule.id, { ...rule, name: 'Old' }), /user_collections_changed/)
const revision = old.revision + 1
for (const paths of [['/dup', '/dup'], ['../invalid'], ['/bad\0'], ['/' + 'b'.repeat(262144)],
  Array.from({ length: 2049 }, (_, i) => '/' + i)]) {
  await assert.rejects(api.collectionHistory(rule.id, rule, { paths, revision }), /collection_history_/)
}
const snap = await api.workspaceSnapshot()
assert.deepEqual(snap.collections, [rule])
assert.ok(!JSON.stringify(snap).includes('/new/1'))
await peer.importWorkspace(snap, { ...snap, favorites: ['/virtual/favorite'] })
assert.equal((await api.collectionHistory(rule.id, rule)).revision, revision)
const wait = Promise.withResolvers()
api.collectionSearch = () => wait.promise
const stale = show()
await new Promise(resolve => setImmediate(resolve))
await peer.deleteUserCollection(rule.id, [rule])
wait.resolve({ total: 0, hits: [] })
assert.ok((await stale).notice.innerHTML.includes(T.match_history.conflict))
await api.saveUserCollection(rule, [], 0)
assert.equal((await peer.collectionHistory(rule.id, rule)).revision, 0)
assert.equal((await peer.collectionHistory(rule.id, null)).revision, 1)
storage.clear()
const rules = Array.from({length: 17}, (_, i) => ({...rule, id: 'id' + i}))
storage.set(key, JSON.stringify(rules))
for (const row of rules) await api.collectionHistory(row.id, row, { revision: 0, paths: [] })
assert.equal((await api.collectionHistory(rules[0].id, rules[0])).revision, 0)
assert.equal(JSON.parse(storage.get(key)).history.length, 16)
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: { listen() {} } }
const { api: native } = await import('../app/ui/bridge.js?history-native')
await native.collectionHistory(rule.id, rule, payload)
await native.collectionSearch({ limit: MATCH_LIMIT })
assert.deepEqual(calls, [
  ['collection_history', { id: rule.id, expected: rule, observation: payload }],
  ['collection_search', { req: { limit: MATCH_LIMIT } }],
])
console.log('Match history OK — details in 3 locales, beyond 300, empty, stale, rollback, eviction, restart, workspace, deletion and IPC')
