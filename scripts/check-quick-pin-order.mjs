// Virtual panel, synthetic dates, metadata and IPC only.
import assert from 'node:assert/strict'
import { mock as clock } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { translations } from '../app/ui/i18n.js'
import { q, list, menu, row, toggle, active, status, mock, requests, emit, key, cmd, check } from './quick-fixture.mjs'

const today = new Date(2027, 0, 2).getTime()
const files = Array.from({ length: 10 }, (_, i) => {
  const name = i + (i === 3 ? '.png' : '.pdf')
  return { name, path: '/Fixture/' + name, parent: '/Fixture', kind: 'document',
    lastOpened: i === 0 ? today : i < 3 ? today - i : 100 - i }
})
const history = (...pins) => files.map((f, i) => pins.includes(i) ? { ...f, pinned: true, pinOrder: pins.indexOf(i) } : f)
async function recent(...pins) {
  mock.opened = history(...pins)
  mock.indexed = files.slice(0, 7).map(f => ({ ...f, pinned: true, pinOrder: 0 }))
  q.focus()
  emit('app://query', '')
  await settle()
}
function order(...ids) {
  assert.deepEqual([...list.html.matchAll(/class="qn">(\d+)\./g)].map(m => Number(m[1])), ids)
  assert.equal(list.children.length, ids.length)
}
function selected(i, focus = row(i)) {
  assert.equal(q.getAttribute('aria-activedescendant'), row(i).id)
  assert.deepEqual(list.children.filter(el => el.tabIndex === 0).map(el => el.id), [row(i).id])
  assert.equal(row(i).getAttribute('aria-selected'), 'true')
  assert.ok(document.activeElement === focus, 'focus lost after reordering')
}
const alt = (arrow, extra) => key('Arrow' + arrow, { altKey: true, ...extra })
const move = id => ['move_recent_file_pin', files[id].path]
const item = action => menu.children.find(b => b.dataset.action === action)
const click = action => menu.listeners.click({ target: item(action) })
const up = 'move-pin-up', down = 'move-pin-down'
function boundaries(first, last) {
  assert.equal(item(up).disabled, first)
  assert.equal(item(down).disabled, last)
  assert.equal(item(up).getAttribute('aria-keyshortcuts'), 'Alt+ArrowUp')
  assert.equal(item(down).getAttribute('aria-keyshortcuts'), 'Alt+ArrowDown')
}

clock.timers.enable({ apis: ['Date', 'setTimeout'], now: today })
try {
  assert.equal(document.documentElement.lang, 'en')
  await recent(1, 3, 9)
  order(1, 3, 9, 0, 2, 4, 5, 6)
  assert.ok(alt('Up'))
  await check()
  selected(0, q)
  assert.ok(alt('Down'))
  await check(move(1))
  selected(1, q)
  order(3, 1, 9, 0, 2, 4, 5, 6)
  assert.deepEqual([...list.html.matchAll(/role="group" aria-label="([^"]+)"/g)].map(m => m[1]),
    ['Pinned', 'Today', 'Yesterday', 'Earlier'])
  row(1).focus()
  alt('Down')
  await check(move(1))
  selected(2)
  order(3, 9, 1, 0, 2, 4, 5, 6)
  alt('Down')
  await check()
  selected(2)
  cmd('k')
  boundaries(false, true)
  click(down)
  assert.ok(!menu.hidden)
  key('End')
  key('ArrowUp')
  key('ArrowUp')
  assert.equal(active(), up)
  key('Enter')
  await check(move(1))
  selected(1)
  cmd('k')
  boundaries(false, false)
  click(up)
  await check(move(1))
  selected(0)
  order(1, 3, 9, 0, 2, 4, 5, 6)
  cmd('k')
  boundaries(true, false)
  click(down)
  await check(move(1))
  selected(1)
  alt('Up')
  await check(move(1))
  selected(0)
  cmd('k')
  click('unpin-recent')
  await check(['set_recent_file_pinned', files[1].path])
  order(3, 9, 0, 1, 2, 4, 5, 6)
  selected(3)
  alt('Up')
  await check()
  selected(3)
  cmd('k')
  assert.ok(!item(up) && !item(down))
  click('pin-recent')
  await check(['set_recent_file_pinned', files[1].path])
  order(3, 9, 1, 0, 2, 4, 5, 6)
  selected(2)

  // Swap visible neighbors. Hidden pins keep their slots, even after a reload.
  await recent(9, 3, 1)
  cmd('3')
  order(9, 1, 0, 2, 4, 5, 6)
  alt('Down')
  await check(move(9))
  selected(1, q)
  cmd('k')
  boundaries(false, true)
  key('Escape')
  cmd('1')
  order(1, 3, 9, 0, 2, 4, 5, 6)
  emit('app://query', '')
  await settle()
  order(1, 3, 9, 0, 2, 4, 5, 6)
  row(0).focus()
  mock.opened = history(9, 3, 1)
  await emit('app://recent-files')
  order(9, 3, 1, 0, 2, 4, 5, 6)
  selected(2)

  // A rank-only notification must also refresh an open menu's bounds.
  cmd('k')
  boundaries(false, true)
  key('End')
  key('ArrowUp')
  key('ArrowUp')
  assert.equal(active(), up)
  mock.opened = history(1, 9, 3)
  await emit('app://recent-files')
  boundaries(true, false)
  assert.ok(menu.contains(document.activeElement) && !document.activeElement.disabled)
  key('Escape')
  selected(0)
  cmd('k')
  alt('Down')
  await check(move(1))
  assert.ok(menu.hidden)
  selected(1)
  order(9, 1, 3, 0, 2, 4, 5, 6)
  assert.equal(status.textContent, translations.en.quick_move_success(2))

  // Index refreshes replace the DOM but must keep the moved file actionable.
  mock.indexed = files.map(f => ({ ...f, parent: '/Refreshed' }))
  await emit('index://changed')
  await settle()
  assert.ok(list.html.includes('/Refreshed'))
  selected(1)
  assert.ok(alt('Down'))
  await check(move(1))
  selected(2)

  const failedSnapshot = mock.pendingSnapshot = Promise.withResolvers()
  const failedRefresh = emit('index://changed')
  mock.pendingSnapshot = null
  failedSnapshot.reject(new Error('synthetic snapshot failure'))
  await failedRefresh
  selected(2)

  // A cross-window change can supersede either read in a background refresh.
  // Preserve the path across the replacement, then ignore the obsolete reply.
  for (const stage of ['pendingRecent', 'pendingIndexed']) {
    await recent(1, 3, 9)
    row(0).focus()
    alt('Down')
    await check(move(1))
    selected(1)
    const obsolete = mock[stage] = Promise.withResolvers()
    await emit('index://changed')
    await settle()
    mock[stage] = null
    assert.equal(requests.at(-1)[0], stage === 'pendingRecent' ? 'recent_files' : 'recently_opened')
    mock.opened = history(3, 9, 1)
    await emit('app://recent-files')
    order(3, 9, 1, 0, 2, 4, 5, 6)
    selected(2)
    const current = row(2)
    obsolete.resolve(history(1, 3, 9))
    await settle()
    assert.ok(current === row(2))
    selected(2)
    assert.ok(alt('Up'))
    await check(move(1))
    selected(1)
  }

  // Keep input focus when the shortcut was used while editing the query.
  await recent(1, 3, 9)
  alt('Down')
  await check(move(1))
  await emit('index://changed')
  await settle()
  selected(1, q)

  // The footer handles plain arrows by reopening the menu. After a move,
  // the next Alt+Arrow should instead operate directly on the moved row.
  toggle().focus()
  toggle().listeners.click()
  click(down)
  await check(move(1))
  selected(2)
  assert.ok(alt('Up'))
  await check(move(1))
  assert.ok(menu.hidden)
  selected(1)
  order(3, 1, 9, 0, 2, 4, 5, 6)

  // Another window can move the source while its neighbor stays put.
  // Even if they now appear in reverse order, our requested ranks are stale.
  await recent(1, 3, 9)
  row(0).focus()
  const delayed = mock.pause = Promise.withResolvers()
  alt('Down')
  mock.pause = null
  mock.opened = history(9, 3, 1)
  const change = emit('app://recent-files')
  delayed.resolve()
  await change
  await check(move(1))
  order(9, 3, 1, 0, 2, 4, 5, 6)
  selected(2)
  assert.equal(status.textContent, translations.en.quick_move_error)
  alt('Up')
  await check(move(1))
  selected(1)
  order(9, 1, 3, 0, 2, 4, 5, 6)
  // A fresh summon starts at the top, unlike a background refresh.
  emit('quick://show')
  await settle()
  selected(0, q)

  // The eighth visible pin is a boundary, even with more in history.
  await recent(9, 8, 7, 6, 5, 4, 3, 2, 1, 0)
  order(9, 8, 7, 6, 5, 4, 3, 2)
  row(0).focus()
  key('End')
  selected(7)
  alt('Down')
  await check()
  cmd('k')
  boundaries(false, true)
  key('Escape')
  alt('Up')
  await check(move(2))
  selected(6)
  order(9, 8, 7, 6, 5, 4, 2, 3)
  key('Delete')
  await check(['delete_recent_file', files[2].path])
  order(9, 8, 7, 6, 5, 4, 3, 1)
  // Delete returns no list. The next move can reach the backend before
  // the removal notification, including a pin just promoted into slot 8.
  selected(6)
  assert.ok(alt('Down'))
  await check(move(3))
  order(9, 8, 7, 6, 5, 4, 1, 3)
  selected(7)
  cmd('k')
  boundaries(false, true)
  key('Escape')

  // Compact the full pin order on removal, including filtered-out pins.
  await recent(1, 9, 3, 2)
  cmd('3')
  key('Delete')
  await check(['delete_recent_file', files[1].path])
  selected(0, q)
  alt('Down')
  await check(move(9))
  order(2, 9, 0, 4, 5, 6, 7)
  selected(1, q)
  cmd('1')
  order(2, 3, 9, 0, 4, 5, 6, 7)

  // A language redraw can happen while a move is in flight. Keep the
  // original keyboard target and use the new language for the result.
  await recent(1, 3, 9)
  row(0).focus()
  const localizing = mock.pause = Promise.withResolvers()
  alt('Down')
  mock.pause = null
  emit('app://language', 'zh-TW')
  localizing.resolve()
  await check(move(1))
  selected(1)
  assert.equal(status.textContent, translations['zh-TW'].quick_move_success(2))
  emit('app://language', 'en')
  selected(1)
  cmd('k')
  await emit('index://changed')
  await settle()
  assert.ok(menu.hidden)
  selected(1)
  alt('Up')
  await check(move(1))
  selected(0)

  // Localizing an open menu replaces the footer too. Return to the new
  // instance of the original control, then keep keyboard moves available.
  for (const origin of [() => row(0), toggle, () => q]) {
    origin().focus()
    cmd('k')
    assert.ok(!menu.hidden)
    emit('app://language', 'zh')
    assert.ok(menu.hidden)
    selected(0, origin())
    emit('app://language', 'en')
    selected(0, origin())
  }
  toggle().focus()
  key('ArrowDown')
  boundaries(true, false)
  alt('Down')
  await check(move(1))
  selected(1)
  alt('Up')
  await check(move(1))
  selected(0)

  for (const [lang, higher, lower] of [
    ['zh', '上移', '下移'], ['zh-TW', '上移', '下移'], ['en', 'Move up', 'Move down'],
  ]) {
    emit('app://language', lang)
    await recent(3)
    cmd('k')
    boundaries(true, true)
    assert.ok(menu.html.includes(higher) && menu.html.includes(lower))
    key('Escape')
    await recent(3, 1)
    row(0).focus()
    mock.failure = 'synthetic failure'
    alt('Down')
    await check(move(3))
    mock.failure = null
    order(3, 1, 0, 2, 4, 5, 6, 7)
    selected(0)
    assert.ok(translations[lang].quick_move_error)
    assert.equal(status.textContent, translations[lang].quick_move_error)
  }

  for (const extra of [{ repeat: true }, { metaKey: true }, { shiftKey: true }, { ctrlKey: true }, { isComposing: true }]) {
    alt('Down', extra)
  }
  await check()
  selected(0)
  const writing = mock.pause = Promise.withResolvers()
  alt('Down')
  mock.pause = null
  alt('Down')
  const notification = emit('app://recent-files')
  writing.resolve()
  await notification
  await check(move(3))
  selected(1)
  order(1, 3, 0, 2, 4, 5, 6, 7)
  // A response for an old query must never redraw over new search results.
  const stale = mock.pause = Promise.withResolvers()
  alt('Up')
  mock.pause = null
  emit('app://query', 'pdf')
  await settle()
  const result = row(0)
  stale.resolve()
  await check(move(3))
  assert.ok(result === row(0) && !list.headings.length)
  assert.equal(status.textContent, '')
  alt('Down')
  cmd('k')
  assert.ok(!item(up) && !item(down))
  key('Escape')
  await check()
  console.log('Quick pin order OK — keys, menu bounds, focus, dates, cap, filters, re-pin, sync, errors and 3 locales')
} finally {
  clock.timers.reset()
}
