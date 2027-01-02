import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { T } from '../app/ui/i18n.js'
import { el, q, mock, files, emit, key, check } from './quick-fixture.mjs'

const source = { id: 'example', name: '<sample>', query: 'report in:/Gone', sort: 'name',
  semantic: false, kinds: ['pdf'], pinned: true, pinOrder: 0 }
const health = el('saved-health')
async function launch() {
  mock.hits = []
  mock.searches = [source]
  emit('app://query', '')
  await check()
  assert.ok(health.hidden)
  assert.ok(key('1', { metaKey: true }))
  await check()
  assert.equal(q.value, source.query)
}
let attempts = 0
mock.checkFolders = async original => {
  assert.deepEqual(original, source)
  if (!attempts++) throw new Error('unavailable')
  return { '/Gone': 'missing' }
}
await launch()
assert.ok(health.html.includes(T.saved_health.failed))
assert.ok(!el('health-apply'))
await el('health-retry').onclick()
await settle()
assert.ok(health.html.includes(T.saved_health.missing))
assert.ok(health.html.includes('&lt;sample&gt;'))
assert.equal(mock.savedUses.length, 1)
for (const lang of ['zh', 'zh-TW', 'en']) {
  emit('app://language', lang)
  assert.ok(health.html.includes(T.saved_health.missing), lang)
  assert.ok(health.html.includes(T.saved_health.remove))
  assert.ok(health.html.includes(T.saved_health.replace))
}
assert.equal(attempts, 2, 'changing language should not repeat folder checks')
let commit, writes = 0
mock.repairSearch = async args => {
  assert.deepEqual(args, { expected: source, query: 'report', kinds: ['pdf'] })
  writes++
  return new Promise(resolve => { commit = resolve })
}
const apply = el('health-apply')
apply.focus()
assert.equal(key('Enter'), false)
const pending = apply.onclick()
assert.equal(apply.disabled, true)
emit('app://language', 'zh-TW')
assert.equal(el('health-apply').disabled, true)
assert.ok(health.html.includes(T.saved_health.remove))
await apply.onclick()
assert.equal(writes, 1)
mock.hits = files
mock.searches = [{ ...source, query: 'report', useCount: 1 }]
commit({ status: 'saved', searches: mock.searches })
await pending
await settle()
assert.ok(health.hidden)
assert.equal(q.value, 'report')
assert.equal(document.activeElement, q)
assert.equal(mock.savedUses.length, 1)
assert.equal(mock.searches[0].pinOrder, 0)
assert.ok(key('Escape'))
await check()
assert.ok(health.hidden)

await launch()
mock.repairSearch = async () => ({ status: 'stale', searches: [] })
await el('health-apply').onclick()
assert.equal(el('health-error').textContent, T.saved_health.stale)
assert.equal(el('health-apply').disabled, true)
emit('app://language', 'en')
assert.equal(el('health-error').textContent, T.saved_health.stale)
assert.equal(el('health-apply').disabled, true, 'translation cannot unlock a conflict')
assert.equal(q.value, source.query)
let resolveFolders
mock.checkFolders = () => new Promise(resolve => { resolveFolders = resolve })
await launch()
emit('app://language', 'zh')
resolveFolders({ '/Gone': 'missing' })
await settle()
assert.ok(health.html.includes(T.saved_health.missing), 'late reply should use the current language')
emit('app://language', 'en')
await launch()
assert.ok(key('Escape'))
await check()
resolveFolders({ '/Gone': 'missing' })
await settle()
assert.ok(health.hidden)
assert.equal(q.value, '')
assert.equal(el('health-apply'), undefined)
console.log('Quick saved health OK — pinned launch, retry, keyboard, single write, stale and Esc cancellation')
