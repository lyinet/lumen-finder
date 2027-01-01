// Run the Quick Search WebView code with a synthetic local clock and in-memory IPC.
import assert from 'node:assert/strict'
import { mock as clock } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { translations } from '../app/ui/i18n.js'
import { el, q, list, menu, status, handlers, sizes, mock, requests, emit, key, cmd, row, check } from './quick-fixture.mjs'

const originalZone = process.env.TZ
const file = (name, lastOpened) => Object.freeze({
  name, path: '/Fixture/' + name, parent: '/Fixture', lastOpened, kind: 'document', mtime: 1, size: 8,
})
async function recent(files) {
  mock.opened = files
  // Index order, open timestamps and mtimes all disagree with the saved
  // history. Leave one path unindexed and keep the metadata immutable.
  mock.indexed = files.slice(1).reverse().map(f => file(f.name, 1))
  q.focus()
  emit('app://query', '')
  await settle()
}
function groups(...contents) {
  const visible = [...list.html.matchAll(/class="qp-day"[^>]*>([^<]+)<|class="qn">([^<]+)</g)]
  assert.deepEqual(visible.map(([, day, name]) => day ?? name), contents)
  const labels = [...list.html.matchAll(/role="group" aria-label="([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(labels, visible.filter(([, day]) => day).map(([, day]) => day))
  assert.equal(list.headings.length, labels.length)
  const indices = [...list.html.matchAll(/data-i="(\d+)"/g)].map(m => +m[1])
  assert.deepEqual(indices, Array.from({ length: contents.length - labels.length }, (_, i) => i))
  for (const header of list.headings) {
    assert.equal(header.dataset.i, undefined)
    assert.equal(header.getAttribute('tabindex'), null)
    assert.equal(header.getAttribute('aria-selected'), null)
    assert.notEqual(header.getAttribute('role'), 'option')
  }
}
function selected(index) {
  assert.equal(q.getAttribute('aria-activedescendant'), 'quick-result-' + index)
  for (const [i, option] of list.children.entries()) {
    assert.equal(option.getAttribute('role'), 'option')
    assert.equal(option.getAttribute('aria-selected'), String(i === index))
    assert.equal(option.tabIndex, i === index ? 0 : -1)
  }
}

try {
  assert.equal(document.documentElement.lang, 'en')
  // These UTC instants are independent of the local calendar implementation.
  // The preceding days in New York last 23 and 25 hours respectively.
  for (const [zone, today, yesterday] of [
    ['UTC', Date.UTC(2027, 0, 1), Date.UTC(2026, 11, 31)],
    ['America/New_York', Date.UTC(2026, 2, 9, 4), Date.UTC(2026, 2, 8, 5)],
    ['America/New_York', Date.UTC(2026, 10, 2, 5), Date.UTC(2026, 10, 1, 4)],
    ['Asia/Kathmandu', Date.UTC(2024, 1, 29, 18, 15), Date.UTC(2024, 1, 28, 18, 15)],
  ]) {
    process.env.TZ = zone
    clock.timers.enable({ apis: ['Date', 'setTimeout'], now: today })
    await recent([today, today - 1, yesterday, yesterday - 1, 1].map((ms, i) => file(i + '.pdf', ms)))
    groups('Today', '0.pdf', 'Yesterday', '1.pdf', '2.pdf', 'Earlier', '3.pdf', '4.pdf')
    // Let the panel clear its live midnight timer before replacing the clock.
    await recent([])
    clock.timers.reset()
  }

  // Advance from midnight to midnight on the DST transition days, with
  // a focused option and a removal that fails on the far side of the boundary.
  process.env.TZ = 'America/New_York'
  for (const [start, end] of [
    [Date.UTC(2026, 2, 8, 5), Date.UTC(2026, 2, 9, 4)],
    [Date.UTC(2026, 10, 1, 4), Date.UTC(2026, 10, 2, 5)],
  ]) {
    clock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
    const first = file('first', start), second = file('second', start - 1)
    await recent([first, second])
    row(0).focus()
    key('ArrowDown')
    clock.timers.tick(end - start - 1)
    groups('Today', first.name, 'Yesterday', second.name)
    clock.timers.tick(1)
    groups('Yesterday', first.name, 'Earlier', second.name)
    selected(1)
    assert.equal(document.activeElement, row(1))
    const write = mock.pause = Promise.withResolvers()
    key('Delete')
    mock.pause = null
    await check(['delete_recent_file', second.path])
    const oldRow = row(1)
    clock.timers.tick(86400000)
    assert.equal(row(1), oldRow, 'the pending write owns the redraw')
    write.reject(new Error('synthetic write failure'))
    await check()
    groups('Earlier', first.name, second.name)
    selected(1)
    assert.equal(document.activeElement, row(1))
    assert.equal(status.textContent, translations.en.recent_files_error)
    await recent([])
    clock.timers.reset()
  }

  // After New York springs forward it shares the next midnight with
  // Puerto Rico, but the previous day began an hour later in New York.
  clock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 2, 9, 12) })
  const dst = file('dst.pdf', Date.UTC(2026, 2, 8, 4, 30))
  await recent([dst])
  groups('Earlier', dst.name)
  const unchanged = row(0)
  handlers.focus()
  assert.equal(row(0), unchanged)
  process.env.TZ = 'America/Puerto_Rico'
  handlers.focus()
  groups('Yesterday', dst.name)
  await recent([])
  clock.timers.reset()

  // A tab may be hidden when midnight passes. Reconcile its local day
  // on return, including a zone change without a new query or a new read.
  process.env.TZ = 'UTC'
  const midnight = Date.UTC(2027, 0, 1)
  clock.timers.enable({ apis: ['Date', 'setTimeout'], now: midnight - 1 })
  const same = file('same.pdf', midnight - 1000)
  await recent([same])
  groups('Today', same.name)
  row(0).focus()
  cmd('c')
  await check(['copy', same.path])
  const before = [requests.length, sizes.length]
  document.hidden = true
  handlers.blur()
  clock.timers.tick(1)
  document.hidden = false
  handlers.visibilitychange()
  groups('Yesterday', same.name)
  assert.equal(document.activeElement, row(0))
  process.env.TZ = 'Asia/Shanghai'
  handlers.focus()
  groups('Today', same.name)
  process.env.TZ = 'UTC'
  handlers.focus()
  groups('Yesterday', same.name)
  assert.equal(document.activeElement, row(0))
  assert.equal(status.textContent, translations.en.copied)
  assert.deepEqual([requests.length, sizes.length], before)
  await recent([])
  clock.timers.reset()

  clock.timers.enable({ apis: ['Date', 'setTimeout'], now: midnight - 1 })
  const a = file('A.pdf', midnight - 1000), b = file('B.png', midnight - 3600000)
  const c = file('C.png', Date.UTC(2026, 11, 30)), d = file('D.pdf', Date.UTC(2026, 11, 29))
  const saved = Object.freeze([a, b, c, d])
  await recent(saved)
  const reads = requests.length
  for (const [lang, today, yesterday, earlier] of [
    ['zh', '今天', '昨天', '更早'], ['zh-TW', '今天', '昨天', '更早'], ['en', 'Today', 'Yesterday', 'Earlier'],
  ]) {
    emit('app://language', lang)
    groups(today, a.name, b.name, yesterday, c.name, earlier, d.name)
    assert.ok(list.html.includes(translations[lang].quick_recent))
  }

  // Cross both group edges from the input, then reverse with row focus.
  for (const i of [1, 2, 3]) { assert.ok(key('ArrowDown')); selected(i) }
  assert.equal(document.activeElement, q)
  row(3).focus()
  for (const i of [2, 1, 0]) {
    assert.ok(key('ArrowUp'))
    selected(i)
    assert.equal(document.activeElement, row(i))
  }
  key('End'); selected(3)
  key('Home'); selected(0)
  for (const target of list.headings) {
    list.listeners.mousemove({ target })
    list.listeners.click({ target })
    list.listeners.contextmenu({ target, preventDefault: () => assert.fail('heading menu') })
    selected(0)
  }
  await check()

  cmd('3')
  groups('Today', a.name, 'Earlier', d.name)
  assert.deepEqual([...el('qtypes').html.matchAll(/<small>(\d+)<\/small>/g)].map(m => +m[1]), [4, 0, 2, 2, 0, 0, 0])
  cmd('2')
  groups()
  assert.equal(q.getAttribute('aria-activedescendant'), null)
  cmd('4')
  groups('Today', b.name, 'Yesterday', c.name)
  cmd('1')
  assert.equal(requests.length, reads)

  // The same saved instant changes day in a different zone without a refetch.
  process.env.TZ = 'Asia/Shanghai'
  cmd('3')
  groups('Today', a.name, 'Earlier', d.name)
  cmd('1')
  groups('Today', a.name, b.name, 'Earlier', c.name, d.name)
  process.env.TZ = 'UTC'
  emit('app://language', 'en')
  groups('Today', a.name, b.name, 'Yesterday', c.name, 'Earlier', d.name)
  assert.equal(requests.length, reads)

  // Keep a context menu open across midnight. The old snapshot and resize
  // must not take back the selection, menu origin, or later delete feedback.
  const snapshot = mock.pendingSnapshot = Promise.withResolvers()
  const refresh = emit('index://changed')
  mock.pendingSnapshot = null
  const resize = Promise.withResolvers(), rollover = Promise.withResolvers()
  mock.resizeQueue = [resize, rollover]
  list.listeners.contextmenu({ target: row(2), preventDefault() {} })
  const button = document.activeElement
  const resizes = sizes.length
  clock.timers.tick(1)
  assert.equal(sizes.length, resizes + 1, 'merged groups shrink the panel')
  groups('Yesterday', a.name, b.name, 'Earlier', c.name, d.name)
  // Same query and action, but the day change sent a newer panel command.
  resize.reject(new Error('synthetic stale menu resize'))
  snapshot.resolve({ config: {}, status: { files: 0 } })
  await refresh
  await check()
  assert.equal(status.textContent, '')
  selected(2)
  assert.equal(document.activeElement, button)
  assert.ok(!menu.hidden)
  key('Escape')
  assert.equal(document.activeElement, row(2))
  key('ArrowUp'); selected(1)
  cmd('k')
  key('Delete')
  await check(['delete_recent_file', b.path])
  rollover.reject(new Error('synthetic stale midnight resize'))
  await check()
  groups('Yesterday', a.name, 'Earlier', c.name, d.name)
  selected(1)
  assert.equal(document.activeElement, row(1))
  assert.equal(status.textContent, translations.en.recent_files_removed)
  assert.equal(requests.length, reads + 1)
  key('ArrowUp')
  key('Backspace')
  await check(['delete_recent_file', a.path])
  groups('Earlier', c.name, d.name)
  selected(0)

  // History can refill a removed slot. Never count a title in the eight.
  const more = Array.from({ length: 8 }, (_, i) => file('old-' + i + '.pdf', 1000 - i))
  await recent([a, ...more])
  groups('Yesterday', a.name, 'Earlier', ...more.slice(0, 7).map(f => f.name))
  key('Delete')
  await check(['delete_recent_file', a.path])
  groups('Earlier', ...more.map(f => f.name))
  selected(0)
  await recent([])
  groups()
  assert.equal(q.getAttribute('aria-activedescendant'), null)

  // A scheduled day change cannot redraw a newer text search.
  await recent([a])
  mock.hits = [d]
  emit('app://query', 'text')
  await settle()
  const search = list.html
  assert.doesNotMatch(search, /qp-day|role="group"|Recently opened/)
  clock.timers.tick(86400000)
  assert.equal(list.html, search)
  selected(0)
  await check(['record_search_result', d.path])
} finally {
  clock.timers.reset()
  if (originalZone === undefined) delete process.env.TZ
  else process.env.TZ = originalZone
}
console.log('Quick Search recent groups OK — calendar, languages, navigation, filters, actions, removal and races.')
