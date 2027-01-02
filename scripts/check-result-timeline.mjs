// Only virtual files, in-memory browser storage, and a synthetic local clock.
import assert from 'node:assert/strict'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { inModifiedRange, summarizeDays, timelineGroups, timelineMarkup, timelinePanel } from '../app/ui/result-timeline.js'
import { selectionKey } from '../app/ui/result-selection.js'
import { bytes, esc } from '../app/ui/common.js'

assert.equal(LANG, 'en')
const sec = iso => Date.parse(iso) / 1000
const fixture = [
  ['2026-06-19T00:00:00', 128], ['2026-06-18T23:59:59', 1], ['2026-06-18T00:00:00', 0],
  ['2026-06-17T23:59:59', 7], ['2026-06-15T00:00:00', 8], ['2026-06-14T23:59:59', 16],
  ['2026-06-01T00:00:00', 32], ['2026-05-31T23:59:59', 64],
].map(([stamp, size], id) => ({ mtime: sec(stamp), size, id }))
const totals = rows => rows.map(g => [g.key, g.count, g.bytes])
const byDate = timelineGroups(summarizeDays(fixture), new Date('2026-06-18T12:30:00'))
assert.deepEqual(totals(byDate.periods), [
  ['future', 1, 128], ['today', 2, 1], ['week', 2, 15], ['month', 2, 48], ['earlier', 1, 64],
])
assert.deepEqual(byDate.days.map(g => [g.count, g.bytes]), [[1, 128], [2, 1], [1, 7], [1, 8], [1, 16], [1, 32], [1, 64]])
function verify(rows, hits) {
  const paths = []
  for (const { range, count, bytes } of rows) {
    const members = hits.filter(h => inModifiedRange(h.mtime, range))
    assert.equal(members.length, count)
    assert.equal(members.reduce((sum, h) => sum + h.size, 0), bytes)
    paths.push(...members.map(h => h.id))
  }
  assert.deepEqual(paths.sort(), hits.map(h => h.id).sort())
}
verify(byDate.days, fixture)
verify(byDate.periods, fixture)
assert.deepEqual(timelineGroups([]), { days: [], periods: [] })
const jan = ['2026-12-27T23:59:59', '2026-12-28T00:00:00', '2027-01-01T00:00:00']
  .map(stamp => ({ mtime: sec(stamp), size: 1 }))
assert.deepEqual(totals(timelineGroups(summarizeDays(jan), new Date('2027-01-01T12:00:00')).periods),
  [['today', 1, 1], ['week', 1, 1], ['earlier', 1, 1]])
const original = process.env.TZ
try {
  for (const [zone, hours, start, end] of [
    ['America/Denver', 23, '2026-03-08T07:00:00Z', '2026-03-09T06:00:00Z'],
    ['America/Denver', 25, '2026-11-01T06:00:00Z', '2026-11-02T07:00:00Z'],
    ['Asia/Kathmandu', 24, '2026-03-07T18:15:00Z', '2026-03-08T18:15:00Z'],
    ['Pacific/Kiritimati', 24, '2026-03-07T10:00:00Z', '2026-03-08T10:00:00Z'],
  ]) {
    process.env.TZ = zone
    const hits = [sec(start) - 1, sec(start), sec(end) - 1, sec(end)].map((mtime, id) => ({ id, mtime, size: id }))
    const groups = timelineGroups(summarizeDays(hits), new Date(start))
    const today = groups.periods.find(g => g.key === 'today')
    assert.deepEqual(today.range, { after: sec(start), before: sec(end) })
    assert.equal(today.range.before - today.range.after, 3600 * hours)
    assert.equal(today.bytes, 3)
    verify(groups.periods, hits)
    verify(groups.days, hits)
  }
} finally {
  if (original == null) delete process.env.TZ
  else process.env.TZ = original
}

const store = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js?timeline')
const req = { query: '', kinds: [], sort: 'largest', limit: 1, offset: 75 }
const all = { ...req, limit: 100000, offset: 0 }
const { hits } = await api.search(all, 'all')
assert.ok(hits.length > 80)
const full = await api.searchTimeline(req, 'all')
const groups = timelineGroups(full)
verify(groups.periods, hits)
verify(groups.days, hits)
for (const { range, count } of groups.periods) {
  const drill = await api.search(all, 'all', null, '', range)
  assert.equal(drill.total, count)
  assert.deepEqual(drill.hits, hits.filter(h => inModifiedRange(h.mtime, range)))
  const summary = await api.searchFolders(req, 'all', '', range)
  assert.equal(summary.reduce((n, row) => n + row.count, 0), count)
}
const tag = 'Focus'
const paths = hits.filter((_, i) => i % 2 === 0).map(h => h.path)
await api.fileTags({ kind: 'edit', paths, add: [tag], remove: [] })
const tagged = (await api.search(all, 'documents')).hits.filter(h => paths.includes(h.path))
assert.ok(tagged.length > 1)
const parent = tagged[0].parent
const dated = await api.searchTimeline(req, 'documents', parent, tag)
assert.deepEqual(dated, summarizeDays(tagged.filter(h => h.parent === parent)))
assert.deepEqual(await api.searchTimeline(req, 'images', null, 'Unknown'), [])
for (const { range } of timelineGroups(dated).days) {
  const drilled = await api.search(all, 'documents', parent, tag, range)
  assert.deepEqual(drilled.hits, tagged.filter(h => h.parent === parent && inModifiedRange(h.mtime, range)))
}
const scope = { ...req, resultTag: tag, resultType: 'documents' }
assert.notEqual(selectionKey(scope), selectionKey({ ...scope, resultTime: groups.days[0] }))

for (const locale of ['en', 'zh', 'zh-TW']) {
  const elements = new Map(), el = key => elements.get('timeline-' + key)
  globalThis.document = { documentElement: {}, getElementById: id => elements.get(id) }
  setLanguage(locale)
  for (const id of ['timeline-toggle', ...Array.from(timelineMarkup().matchAll(/id="([^"]+)"/g), m => m[1])]) {
    elements.set(id, { setAttribute(k, v) { this[k] = v }, focus() { document.activeElement = this } })
  }
  let active = null, requests = 0, data = full
  const panel = timelinePanel({
    current: () => active, semantic: () => false,
    read() { requests++; return data },
    select(group) { active = group; panel.reset(); return panel.ready() },
  })
  const click = key => el(key).onclick()
  const drill = i => el('list').onclick({ target: { closest: () => ({ dataset: { time: i } }) } })
  panel.reset()
  await panel.ready()
  assert.equal(requests, 0)
  await click('toggle')
  for (const group of groups.periods) {
    for (const label of [T.result_timeline[group.key], bytes(group.bytes), T.files(group.count.toLocaleString(locale))]) {
      assert.ok(el('list').innerHTML.includes(esc(label)), label)
    }
  }
  await drill(0)
  assert.deepEqual(active.range, groups.periods[0].range)
  assert.equal(document.activeElement, el('clear'))
  await click('clear')
  assert.equal(active, null)
  assert.equal(document.activeElement, el('toggle'))
  data = Array.from({ length: 42 }, (_, i) => ({ first: i * 86400, last: i * 86400, count: 1, bytes: 1 }))
  panel.reset()
  await panel.ready()
  await click('mode')
  await click('next')
  await drill(1)
  assert.deepEqual(active.range, timelineGroups(data).days[41].range)
  data = []
  await click('clear')
  assert.equal(el('status').textContent, T.result_timeline.empty)
  let resolve
  data = new Promise(done => { resolve = done })
  panel.reset()
  const stale = panel.ready()
  data = [{ first: 0, last: 500000, count: 3, bytes: 1 }]
  panel.reset()
  await panel.ready()
  resolve(full)
  await stale
  assert.equal(el('status').textContent, T.result_timeline.failed)
  assert.equal(el('list').innerHTML, '')
  data = full
  await click('retry')
  assert.equal(el('status').textContent, T.result_timeline.local)
  // Leave the panel open across local midnight. A sleeping webview can
  // receive the first click before its scheduled midnight callback runs.
  const Clock = globalThis.Date
  const previous = sec('2026-03-07T23:59:59')
  const next = sec('2026-03-08T00:00:00')
  const end = sec('2026-03-09T00:00:00')
  let now = previous
  globalThis.Date = class extends Clock {
    constructor(...args) { super(...(args.length ? args : [now * 1000])) }
    static now() { return now * 1000 }
  }
  try {
    data = summarizeDays([{ mtime: previous, size: 7 }, { mtime: next, size: 5 }])
    panel.reset()
    await panel.ready()
    await click('mode') // return from individual days to periods
    assert.ok(el('list').innerHTML.includes(T.result_timeline.future))
    now = next
    await drill(1) // the displayed Today button
    assert.equal(active.key, 'today')
    assert.deepEqual(active.range, { after: next, before: end }, 'Today still drills into yesterday after midnight')
    assert.deepEqual([previous, next].filter(time => inModifiedRange(time, active.range)), [next])
    await panel.syncDay()
    now = end
    await panel.syncDay() // Monday, already drilled, no click
    assert.deepEqual(active.range, { after: end, before: sec('2026-03-10T00:00:00') })
    await click('clear')
    const reads = requests
    await panel.syncDay()
    assert.equal(requests, reads, 'same-day focus must not reload')
    now = next
    await panel.syncDay()
    assert.equal(requests, reads + 1)
    assert.ok(el('list').innerHTML.includes(T.result_timeline.today))
    assert.ok(!el('list').innerHTML.includes(T.result_timeline.future))
    await drill(1)
    assert.equal(active.key, 'week')
    now = end
    await panel.syncDay()
    assert.deepEqual(active.range, { after: end, before: end }, 'Monday has no earlier days this week')
    await click('clear')
    await click('mode')
    await drill(0)
    const pinned = active
    assert.deepEqual(pinned.range, { after: next, before: end })
    now = sec('2026-03-10T08:00:00')
    await panel.syncDay()
    assert.equal(active, pinned, 'a specific calendar day must stay fixed')
  } finally {
    globalThis.Date = Clock
    panel.dispose()
  }
}

const calls = []
window.__TAURI__ = { core: { invoke: (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?timeline-native')
const modified = groups.days[0].range, resultType = 'documents'
await native.searchTimeline(req, resultType, parent, tag)
await native.search(req, resultType, parent, tag, modified)
await native.searchFolders(req, resultType, tag, modified)
assert.deepEqual(calls, [
  ['search_timeline', { req, resultType, parent, tag }],
  ['search', { req, resultType, parent, tag, modified }],
  ['search_folders', { req, resultType, tag, modified }],
])
console.log('Timeline OK — full results, local dates, DST, groups, bytes, drill, clear, tags, types, folders, 3 locales and IPC')
