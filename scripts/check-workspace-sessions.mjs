import assert from 'node:assert/strict'
import { captureSession, sessionFields, sessionSelection, sessionStore } from '../app/ui/workspace-sessions.js'
import { refreshPeriod } from '../app/ui/result-timeline.js'
import { keywordRequest } from '../app/ui/search.js'

const data = new Map()
let full = false
const memory = () => ({
  getItem: key => data.get(key) ?? null,
  setItem(key, value) {
    if (full) throw new Error('quota')
    data.set(key, value)
  },
})
const store = sessionStore(memory)
assert.equal(store.enabled(), true)
assert.equal(store.last(), null)
assert.deepEqual(store.list(), [])
const hits = ['/Fixture/a.pdf', '/Fixture/資料.pdf', '/Fixture/one\rtwo.pdf']
  .map(path => ({ path, snippet: 'synthetic contents' }))
const state = {
  query: '  Sample & <A>  ', sort: 'oldest', semantic: false, kinds: new Set(['pdf']),
  group: { mode: 'and', conditions: [{ field: 'extension', value: 'pdf' }] },
  matchMode: 'text', matchCase: true, wholeWord: true, resultType: 'documents',
  resultParent: '/Fixture', resultTag: 'review', resultTime: { key: 'today', range: { after: 0, before: 86400 } },
  resultLayout: 'grouped', collapsedResultGroups: new Set(['/Fixture']),
  hits, sel: 2, selectedPaths: new Set([hits[0].path, hits[2].path]), selectionAnchor: hits[0].path,
}
const capture = current => captureSession(state, { expanded: true, daily: true }, { expanded: true, sort: 'parent' }, current)
const fresh = capture(true), pending = capture(false)
assert.deepEqual([pending.selected, pending.active, pending.anchor, pending.depth], [[], null, null, 0])
store.save(' Café ', fresh)
store.remember(fresh)
state.group.conditions[0].value = 'txt'
state.kinds.clear()
state.selectedPaths.clear()
assert.equal(fresh.group.conditions[0].value, 'pdf')
assert.deepEqual(fresh.kinds, ['pdf'])
assert.ok([...data.values()].every(value => !value.includes('synthetic contents')))
assert.throws(() => store.save('Cafe\u0301', pending), /duplicate_name/)
for (const name of ['', '   ', 'bad\nname', '😀'.repeat(121)]) {
  assert.throws(() => store.rename('Café', name), /invalid_name/)
}
store.save('😀'.repeat(120), pending)
assert.throws(() => store.rename('😀'.repeat(120), 'Café'), /duplicate_name/)
store.remove('😀'.repeat(120))
store.rename('Café', '報告')
full = true
assert.throws(() => store.remove('報告'), /quota/)
assert.throws(() => store.remember(false), /quota/)
full = false
const restarted = sessionStore(memory)
assert.deepEqual(restarted.list(), [{ name: '報告', session: fresh }])
assert.deepEqual(restarted.last(), fresh)
const fields = sessionFields({ ...restarted.last(), view: 'settings', ready: false })
assert.equal('view' in fields || 'ready' in fields, false)
assert.deepEqual(fields.resultTime, refreshPeriod(state.resultTime))
assert.equal(fields.resultParent, '/Fixture')
assert.equal(fields.resultTag, 'review')
assert.deepEqual(keywordRequest(fields.query, 80, fields), {
  query: 'Sample & <A>', kinds: ['pdf'], sort: 'oldest', group: fresh.group, limit: 80, offset: 0,
  text_match: { case_sensitive: true, whole_word: true },
})
const day = { range: { after: 86400, before: 172800 } }
assert.deepEqual(sessionFields({ ...fresh, resultTime: day }).resultTime, day)
assert.deepEqual(sessionSelection(fresh, [hits[1], hits[2]]), {
  selectedPaths: new Set([hits[2].path]), selectionAnchor: null, sel: 1,
})
for (const invalid of [{ resultTime: { key: 'unexpected', range: {} } }, { resultTime: { range: { after: 2, before: 1 } } },
  { group: { mode: 'other' } }, { sort: 'unknown' }, { kinds: ['bad'] }, { depth: -1 }, { selected: [null] }]) {
  assert.throws(() => restarted.remember({ ...fresh, ...invalid }), /invalid_session/)
}
restarted.remember(false)
assert.equal(store.enabled(), false)
assert.equal(store.last(), false)
assert.equal(store.list().length, 1)
for (const key of data.keys()) data.set(key, '{broken')
assert.throws(() => store.list())
assert.throws(() => store.save('Safe', fresh))
assert.throws(() => store.last())
assert.ok([...data.values()].every(value => value === '{broken'))
console.log('Workspace sessions OK — local persistence, names, filters, date rollover, live selection, invalid storage and failed writes')
