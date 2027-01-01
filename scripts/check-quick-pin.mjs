// Virtual DOM and IPC only. History and the metadata index deliberately disagree.
import assert from 'node:assert/strict'
import { mock as clock } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { translations } from '../app/ui/i18n.js'
import { el, q, menu, list, status, mock, requests, emit, key, cmd, row, toggle, check } from './quick-fixture.mjs'

const midnight = new Date(2027, 0, 2).getTime()
const files = Array.from({ length: 10 }, (_, i) => {
  const name = i + (i % 2 ? '.png' : '.pdf')
  return Object.freeze({ name, path: '/Fixture/' + name, parent: '/Fixture', kind: 'document',
    lastOpened: i === 0 ? midnight : i < 3 ? midnight - i : 100 - i })
})
const pinned = i => ({ ...files[i], pinned: true })
const write = i => ['set_recent_file_pinned', files[i].path]
async function recent(saved) {
  mock.opened = saved
  mock.indexed = files.slice(0, 7).reverse().map(f => ({ ...f, pinned: true, lastOpened: 1 }))
  q.focus()
  emit('app://query', '')
  await settle()
}
function groups(...expected) {
  const actual = [...list.html.matchAll(/role="group" aria-label="([^"]+)"|class="qn">([^<]+)</g)]
  assert.deepEqual(actual.map(([, label, file]) => label ?? file),
    expected.map(value => typeof value === 'number' ? files[value].name : value))
  assert.equal(list.children.length, expected.filter(x => typeof x === 'number').length)
  for (const heading of list.headings) {
    assert.equal(heading.getAttribute('tabindex'), null)
    assert.equal(heading.dataset.i, undefined)
  }
}
function selected(i, focus = row(i)) {
  assert.equal(q.getAttribute('aria-activedescendant'), row(i).id)
  assert.ok(document.activeElement === focus, 'menu focus did not follow its origin')
  assert.deepEqual(list.children.filter(item => item.tabIndex === 0).map(item => item.id), [row(i).id])
  assert.equal(row(i).getAttribute('aria-selected'), 'true')
}
function choose(pin, click = false) {
  const action = pin ? 'pin-recent' : 'unpin-recent'
  const item = menu.children.find(b => b.dataset.action === action)
  assert.ok(item, action)
  assert.equal(item.getAttribute('aria-keyshortcuts'), null)
  assert.equal(menu.children.at(-1).dataset.action, 'remove-recent')
  if (click) menu.listeners.click({ target: item })
  else {
    key('End')
    key('ArrowUp')
    assert.equal(document.activeElement, item)
    key('Enter')
  }
  assert.ok(menu.hidden)
}

clock.timers.enable({ apis: ['Date', 'setTimeout'], now: midnight })
try {
  assert.equal(document.documentElement.lang, 'en')
  // Promote from outside the first eight, then fill exactly seven more places.
  await recent([...files.slice(0, 9), pinned(9)])
  groups('Pinned', 9, 'Today', 0, 'Yesterday', 1, 2, 'Earlier', 3, 4, 5, 6)
  row(0).focus()
  key('ArrowDown')
  selected(1)
  key('ArrowUp')
  selected(0)
  cmd('k')
  choose(false)
  await check(write(9))
  groups('Today', 0, 'Yesterday', 1, 2, 'Earlier', 3, 4, 5, 6, 7)
  selected(0)
  list.listeners.contextmenu({ target: row(5), preventDefault() {} })
  choose(true, true)
  await check(write(5))
  groups('Pinned', 5, 'Today', 0, 'Yesterday', 1, 2, 'Earlier', 3, 4, 6, 7)
  selected(0)
  cmd('c')
  await check(['copy', files[5].path])
  toggle().focus()
  cmd('k')
  choose(false)
  await check(write(5))
  selected(5, toggle())
  groups('Today', 0, 'Yesterday', 1, 2, 'Earlier', 3, 4, 5, 6, 7)
  q.focus()
  cmd('k')
  choose(true)
  await check(write(5))
  selected(0, q)
  emit('quick://show')
  await settle()
  groups('Pinned', 5, 'Today', 0, 'Yesterday', 1, 2, 'Earlier', 3, 4, 6, 7)
  cmd('3')
  groups('Today', 0, 'Yesterday', 2, 'Earlier', 4, 6)
  cmd('4')
  groups('Pinned', 5, 'Yesterday', 1, 'Earlier', 3, 7)
  key('ArrowDown')
  cmd('k')
  choose(true)
  await check(write(1))
  groups('Pinned', 5, 1, 'Earlier', 3, 7)
  selected(1, q)
  cmd('1')
  key('ArrowDown')
  key('Delete')
  await check(['delete_recent_file', files[1].path])
  groups('Pinned', 5, 'Today', 0, 'Yesterday', 2, 'Earlier', 3, 4, 6, 7, 8)
  assert.ok(!mock.opened.some(f => f.path === files[1].path))
  assert.ok(el('qtypes').html.includes('<small>8</small>'))

  for (const [lang, title, pin, unpin] of [
    ['zh', '已置顶', '置顶', '取消置顶'], ['zh-TW', '已置頂', '置頂', '取消置頂'], ['en', 'Pinned', 'Pin', 'Unpin'],
  ]) {
    emit('app://language', lang)
    const t = translations[lang]
    for (const add of [true, false]) {
      await recent([add ? files[0] : pinned(0)])
      groups(add ? t.recent_files_groups.today : title, 0)
      row(0).focus()
      cmd('k')
      assert.ok(menu.html.includes('>' + (add ? pin : unpin) + '<'))
      mock.failure = 'synthetic write failure'
      choose(add)
      await check(write(0))
      mock.failure = null
      groups(add ? t.recent_files_groups.today : title, 0)
      selected(0)
      const error = add ? t.quick_pin_error : t.quick_unpin_error
      assert.ok(error)
      assert.equal(status.textContent, error)
    }
  }

  // Older snapshots and resizes cannot undo or obscure a successful edit.
  await recent(files)
  const snapshot = mock.pendingSnapshot = Promise.withResolvers()
  const refresh = emit('index://changed')
  mock.pendingSnapshot = null
  const resize = mock.pendingResize = Promise.withResolvers()
  key('ArrowDown')
  cmd('k')
  mock.pendingResize = null
  const pending = mock.pause = Promise.withResolvers()
  choose(true)
  mock.pause = null
  const reads = requests.length
  await emit('index://changed')
  const acknowledging = emit('app://recent-files')
  key('Delete')
  cmd('k')
  assert.ok(menu.hidden)
  assert.equal(requests.length, reads)
  pending.resolve()
  await acknowledging
  await check(write(1))
  const saved = row(0)
  snapshot.resolve({ config: {}, status: {} })
  await refresh
  resize.reject(new Error('late resize'))
  await settle()
  assert.ok(row(0) === saved)
  assert.equal(status.textContent, translations.en.quick_pin_success)
  groups('Pinned', 1, 'Today', 0, 'Yesterday', 2, 'Earlier', 3, 4, 5, 6, 7)

  const late = mock.pause = Promise.withResolvers()
  cmd('k')
  choose(false)
  mock.pause = null
  emit('app://query', 'typed')
  await settle()
  cmd('k')
  assert.ok(!menu.html.includes('pin-recent'))
  key('Escape')
  late.reject(new Error('late unpin'))
  await check(write(1))
  assert.equal(status.textContent, '')
  assert.equal(list.headings.length, 0)

  // A main-window reopen can land on either side of the deletion IPC.
  // Collect all three results without summoning the panel again.
  const reopenEight = () => {
    mock.opened = [{ ...files[8], lastOpened: midnight + 1 },
      ...mock.opened.filter(file => file.path !== files[8].path)]
    return emit('app://recent-files')
  }
  const backfill = {}
  for (const timing of ['before', 'during', 'after']) {
    await recent([...files.slice(0, 9), pinned(9)])
    groups('Pinned', 9, 'Today', 0, 'Yesterday', 1, 2, 'Earlier', 3, 4, 5, 6)
    if (timing === 'before') await reopenEight()
    const removal = mock.pause = timing === 'during' ? Promise.withResolvers() : null
    assert.ok(key('Delete'))
    mock.pause = null
    if (removal) {
      const start = requests.length
      const changed = reopenEight()
      assert.equal(requests.length, start, 'the refresh must wait for deletion')
      removal.resolve()
      await changed
    }
    await check(['delete_recent_file', files[9].path])
    if (timing === 'after') await reopenEight()
    backfill[timing] = [...list.html.matchAll(/class="qn">([^<]+)</g)].map(match => match[1])
    assert.equal(status.textContent, translations.en.recent_files_removed)
  }
  const expected = [8, 0, 1, 2, 3, 4, 5, 6].map(i => files[i].name)
  assert.deepEqual(backfill, { before: expected, during: expected, after: expected })

  // The notification can precede Delete even if its stale reply (still
  // containing the pin) arrives last. Don't wait for it to fill the gap.
  await recent([...files.slice(0, 9), pinned(9)])
  const readStart = requests.length
  const delayed = mock.pendingRecent = Promise.withResolvers()
  const reordering = reopenEight()
  const reopened = mock.opened
  mock.pendingRecent = null
  assert.deepEqual(requests.slice(readStart).map(([cmd]) => cmd), ['recent_files'])
  key('Delete')
  await check(['delete_recent_file', files[9].path])
  groups('Today', 8, 0, 'Yesterday', 1, 2, 'Earlier', 3, 4, 5, 6)
  delayed.resolve(reopened)
  await reordering
  groups('Today', 8, 0, 'Yesterday', 1, 2, 'Earlier', 3, 4, 5, 6)

  // When the target leaves the eight slots, the old menu must not act on
  // the file that took its place.
  await recent([...files.slice(0, 9), pinned(9)])
  list.listeners.contextmenu({ target: row(7), preventDefault() {} })
  const obsoleteRemove = menu.children.at(-1)
  await reopenEight()
  groups('Pinned', 9, 'Today', 8, 0, 'Yesterday', 1, 2, 'Earlier', 3, 4, 5)
  assert.ok(menu.hidden)
  selected(7, q)
  menu.listeners.click({ target: obsoleteRemove })
  await check()

  // Equal timestamps still have a stable history order. Keep the menu on
  // the same path and return focus to its new row when the order changes.
  const tied = { ...files[1], lastOpened: midnight }
  await recent([files[0], tied])
  list.listeners.contextmenu({ target: row(0), preventDefault() {} })
  const menuItem = document.activeElement
  mock.opened = [tied, files[0]]
  await emit('app://recent-files')
  groups('Today', 1, 0)
  assert.ok(!menu.hidden)
  selected(1, menuItem)
  key('Escape')
  selected(1)

  // Reopening the first file can change only its date group.
  await recent([files[1], files[2]])
  row(0).focus()
  mock.opened = [tied, files[2]]
  await emit('app://recent-files')
  groups('Today', 1, 'Yesterday', 2)
  selected(0)

  // The panel's own open emits a change before its IPC resolves. Moving
  // the selected path must still let the successful open hide the panel.
  key('ArrowDown')
  const opening = mock.pause = Promise.withResolvers()
  key('Enter')
  mock.pause = null
  mock.opened = [{ ...files[2], lastOpened: midnight + 1 }, tied]
  await emit('app://recent-files')
  groups('Today', 2, 1)
  selected(0)
  opening.resolve(true)
  await check(['open_path', files[2].path], ['quick_hide', undefined])

  // The main window can delete or clear pins while Quick Search is visible.
  await recent([files[0], pinned(1), ...files.slice(2)])
  const old = mock.pendingRecent = Promise.withResolvers()
  const oldChange = emit('app://recent-files')
  mock.pendingRecent = null
  mock.opened = [files[0], ...files.slice(2)]
  await emit('app://recent-files')
  await settle()
  groups('Today', 0, 'Yesterday', 2, 'Earlier', 3, 4, 5, 6, 7, 8)
  old.resolve([pinned(1)])
  await oldChange
  await settle()
  groups('Today', 0, 'Yesterday', 2, 'Earlier', 3, 4, 5, 6, 7, 8)

  await recent(files.map((_, i) => pinned(i)))
  groups('Pinned', 0, 1, 2, 3, 4, 5, 6, 7)
  cmd('k')
  mock.opened = []
  await emit('app://recent-files')
  await settle()
  assert.ok(menu.hidden)
  assert.ok(!row(0))
  assert.ok(document.activeElement === q)

  // Clear in the main window while re-entry is waiting on either IPC.
  // Prove the first read started and the replacement finished before replying.
  for (const stage of ['pendingRecent', 'pendingIndexed']) {
    await recent([files[0], pinned(1)])
    groups('Pinned', 1, 'Today', 0)
    const start = requests.length
    const obsolete = mock[stage] = Promise.withResolvers()
    emit('quick://show')
    await settle()
    mock[stage] = null
    const reads = stage === 'pendingRecent' ? ['recent_files'] : ['recent_files', 'recently_opened']
    const commands = () => requests.slice(start).map(([name]) => name)
    assert.deepEqual(commands(), reads)
    mock.opened = []
    await emit('app://recent-files')
    assert.deepEqual(commands(), [...reads, 'recent_files'])
    groups()
    obsolete.resolve([pinned(1)])
    await settle()
    assert.deepEqual(commands(), [...reads, 'recent_files'])
    groups()
    assert.equal(q.getAttribute('aria-activedescendant'), null)
    assert.ok(list.html.includes(translations.en.quick_recent_empty))
  }

  // Opening the menu while the main window's clear notification is being
  // read must not keep the stale file actionable.
  await recent([pinned(0)])
  const cleared = mock.pendingRecent = Promise.withResolvers()
  mock.opened = []
  const clearing = emit('app://recent-files')
  mock.pendingRecent = null
  cmd('k')
  assert.ok(!menu.hidden)
  cleared.resolve([])
  await clearing
  assert.ok(menu.hidden, 'a menu action discarded the main window clear')
  groups()
  assert.equal(document.activeElement, q)

  // Deletion returns no list. A concurrent clear must supersede local backfill.
  await recent([pinned(0), files[1]])
  key('ArrowDown')
  const deleting = mock.pause = Promise.withResolvers()
  key('Delete')
  mock.pause = null
  mock.opened = []
  const changed = emit('app://recent-files')
  deleting.resolve()
  await changed
  await check(['delete_recent_file', files[1].path])
  assert.ok(!row(0), 'a pending removal restored a cleared pin')

  // A notification for our own write must not reset selection or feedback.
  await recent([files[0], pinned(1), files[2]])
  key('ArrowDown')
  key('ArrowDown')
  selected(2, q)
  cmd('k')
  choose(true)
  await check(write(2))
  const committed = row(1)
  await emit('app://recent-files')
  await settle()
  assert.ok(row(1) === committed, 'a write acknowledgement replaced the selected row')
  selected(1, q)
  assert.equal(status.textContent, translations.en.quick_pin_success)
  groups('Pinned', 1, 2, 'Today', 0)
  // A failed unpin spanning midnight must restore the pin and advance dates.
  row(1).focus()
  const slow = mock.pause = Promise.withResolvers()
  cmd('k')
  choose(false)
  mock.pause = null
  clock.timers.tick(new Date(2027, 0, 3).getTime() - midnight)
  groups('Pinned', 1, 2, 'Today', 0)
  slow.reject(new Error('late failure'))
  await check(write(2))
  groups('Pinned', 1, 2, 'Yesterday', 0)
  selected(1)
  assert.equal(status.textContent, translations.en.quick_unpin_error)

  // Re-entry during a write waits for the committed state.
  const writing = mock.pause = Promise.withResolvers()
  cmd('k')
  choose(false)
  mock.pause = null
  emit('app://query', 'typed')
  await settle()
  const before = requests.length
  emit('app://query', '')
  await settle()
  assert.equal(requests.length, before)
  writing.resolve()
  await check(write(2))
  groups('Pinned', 1, 'Yesterday', 0, 'Earlier', 2)
  assert.equal(status.textContent, '')

  // A removal in another window wins if it races the menu command.
  const race = mock.pause = Promise.withResolvers()
  key('ArrowDown')
  cmd('k')
  choose(true)
  mock.pause = null
  mock.opened = [pinned(1), files[2]]
  race.resolve()
  await check(write(0))
  groups('Pinned', 1, 'Earlier', 2)
  assert.equal(status.textContent, translations.en.recent_files_removed)
  await recent([])
  console.log('Quick Search pin groups, cap, menu focus, filters, failures and stale callbacks OK.')
} finally {
  clock.timers.reset()
}
