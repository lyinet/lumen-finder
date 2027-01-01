// Drive the real Quick panel with independent, synthetic config and index data.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { translations } from '../app/ui/i18n.js'
import { el, q, menu, list, status, files, mock, requests, emit, key, cmd, row, toggle, check } from './quick-fixture.mjs'

const [first, middle, last] = files
const deleted = file => ['delete_recent_file', file.path]
async function recent(saved, indexed = saved) {
  mock.opened = saved
  mock.indexed = indexed
  q.focus()
  emit('app://query', '')
  await settle()
}
function selected(index, length) {
  assert.equal(list.children.length, length)
  assert.equal(q.getAttribute('aria-activedescendant'), row(index).id)
  for (let i = 0; i < length; i++) {
    assert.equal(row(i).getAttribute('aria-selected'), String(i === index))
    assert.equal(row(i).getAttribute('tabindex'), i === index ? '0' : '-1')
  }
}
function empty(t) {
  assert.equal(row(0), undefined)
  assert.equal(q.getAttribute('aria-activedescendant'), null)
  assert.ok(el('qfoot').hidden)
  assert.ok(list.html.includes(t.quick_recent_empty))
  assert.ok(list.html.includes('role="status"'))
  assert.equal(document.activeElement, q)
}

assert.equal(document.documentElement.lang, 'en')
// The index has a different order, and keeps the removed entry after refresh.
await recent(files, [last, first, middle])
assert.deepEqual(requests.slice(-2), [['recent_files', undefined], ['recently_opened', { limit: 8 }]])
for (const extra of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { isComposing: true }]) {
  assert.equal(key('Backspace', extra), false)
}
toggle().focus()
assert.equal(key('Delete'), false)
q.focus()
key('ArrowDown')
assert.ok(key('Delete'))
await check(deleted(middle))
selected(1, 2)
assert.equal(document.activeElement, q)
assert.deepEqual(mock.opened, [first, last])
assert.ok(!list.html.includes('draft'))
assert.equal(status.textContent, translations.en.recent_files_removed)
assert.ok(key('Delete', { repeat: true }))
cmd('c')
await check(['copy', last.path])
emit('quick://show')
await settle()
selected(0, 2)
assert.ok(!list.html.includes('draft'))

// Offline rows can be removed. Keep focus on the previous row at the end.
key('ArrowDown')
row(1).focus()
assert.ok(key('Backspace'))
await check(deleted(last))
selected(0, 1)
assert.equal(document.activeElement, row(0))
assert.ok(key('Delete'))
await check(deleted(first))
empty(translations.en)
assert.equal(key('Backspace'), false)
emit('quick://show')
await settle()
empty(translations.en)
await check()

// A path missing from the index remains removable. The menu and empty
// state follow live language changes without creating a second delete.
for (const [lang, t] of Object.entries(translations)) {
  emit('app://language', lang)
  await recent([middle], [first])
  assert.ok(list.html.includes('draft') && !list.html.includes('<draft>'))
  assert.doesNotMatch(list.html, /NaN|Invalid Date|undefined/)
  list.listeners.contextmenu({ target: row(0), preventDefault() {} })
  const remove = menu.children.at(-1)
  assert.ok(menu.html.includes(t.quick_remove_recent))
  assert.equal(remove.getAttribute('aria-keyshortcuts'), 'Delete Backspace')
  if (lang === 'en') menu.listeners.click({ target: remove })
  else { key('End'); key('Enter') }
  await check(deleted(middle))
  assert.ok(menu.hidden)
  empty(t)
  assert.equal(status.textContent, t.recent_files_removed)
}
emit('app://language', 'en')

// Delete acts on the selected file even when another menu item has focus.
// Repeats must remain harmless after the menu closes and focus moves back.
for (const shortcut of ['Delete', 'Backspace']) {
  await recent(files)
  key('ArrowDown')
  if (shortcut === 'Delete') cmd('k')
  else list.listeners.contextmenu({ target: row(1), preventDefault() {} })
  assert.equal(document.activeElement, menu.children[0])
  q.focus()
  assert.equal(key(shortcut), false)
  menu.children[0].focus()
  for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey', 'isComposing']) {
    assert.equal(key(shortcut, { [modifier]: true }), false)
  }
  assert.ok(key(shortcut, { repeat: true }))
  assert.ok(!menu.hidden)
  await check()
  assert.ok(key(shortcut))
  assert.ok(menu.hidden)
  assert.ok(key(shortcut, { repeat: true }))
  await check(deleted(middle))
  selected(1, 2)
  assert.equal(document.activeElement, shortcut === 'Delete' ? q : row(1))
  assert.ok(key(shortcut, { repeat: true }))
  await check()
}

// Opening any menu entry must supersede an in-flight index snapshot. The
// menu keeps the selected row, and both removal keys use that frozen row.
for (const [entry, open] of [
  ['keyboard', () => { q.focus(); cmd('k') }],
  ['context', () => list.listeners.contextmenu({ target: row(1), preventDefault() {} })],
  ['button', () => { toggle().focus(); toggle().listeners.click({}) }],
]) {
  for (const shortcut of ['Delete', 'Backspace']) {
    await recent(files)
    key('ArrowDown')
    const old = mock.pendingSnapshot = Promise.withResolvers()
    const refresh = emit('index://changed')
    mock.pendingSnapshot = null
    open()
    assert.ok(!menu.hidden, entry + ' menu opened')
    old.resolve({ config: {}, status: { files: 0 } })
    await refresh
    await settle()
    selected(1, 3)
    assert.ok(!menu.hidden, entry + ' menu stayed open')
    assert.ok(key(shortcut))
    await check(deleted(middle))
    assert.deepEqual(mock.opened, [first, last])
    assert.ok(menu.hidden)
  }
}

// With no index yet, the last removal still announces the empty list
// alongside the usual indexing guidance. A failed history read can retry.
await recent([first], [])
mock.indexFiles = 0
await emit('index://changed')
await settle()
key('Delete')
await check(deleted(first))
empty(translations.en)
assert.ok(list.html.includes(translations.en.index_empty_title))
mock.indexFiles = 3
await emit('index://changed')
await settle()
const unavailable = mock.pendingRecent = Promise.withResolvers()
emit('app://query', '')
unavailable.reject('synthetic read failure')
await settle()
mock.pendingRecent = null
assert.ok(list.html.includes(translations.en.recent_files_error))
assert.equal(key('Delete'), false)
mock.opened = files
await el('quick-retry').onclick()
selected(0, 3)

// Backfill the eighth slot, and keep the filtered selection relative to
// visible rows even when other types occur between them.
const batch = Array.from({ length: 10 }, (_, i) => {
  const name = 'sample-' + i + (i % 2 ? '.jpg' : '.pdf')
  return { ...first, name, path: '/Fixture/' + name }
})
await recent(batch)
row(0).focus()
key('End')
key('Delete')
await check(deleted(batch[7]))
selected(7, 8)
assert.ok(list.html.includes(batch[8].name) && !list.html.includes(batch[9].name))
cmd('4')
key('ArrowDown')
key('Backspace')
await check(deleted(batch[3]))
selected(1, 3)
assert.equal(el('qtypes').children[3].getAttribute('aria-pressed'), 'true')
assert.deepEqual([...el('qtypes').html.matchAll(/<small>(\d+)<\/small>/g)].map(m => Number(m[1])), [8, 0, 5, 3, 0, 0, 0])
cmd('c')
await check(['copy', batch[5].path])
await recent([batch[0], batch[1]])
key('Delete')
await check(deleted(batch[1]))
assert.ok(list.html.includes(translations.en.quick_type_reset))
assert.ok(!list.html.includes(translations.en.quick_recent_empty))
assert.equal(key('Backspace'), false)
cmd('1')
selected(0, 1)

// Returning to a filter during the write should not restore its old index.
await recent(batch)
key('ArrowDown')
const filteredWrite = mock.pause = Promise.withResolvers()
key('Backspace')
mock.pause = null
cmd('4')
cmd('1')
filteredWrite.resolve()
await check(deleted(batch[1]))
selected(0, 8)
assert.equal(status.textContent, '')

// A rejected write must leave the same entry available for a retry.
await recent(files)
key('ArrowDown')
mock.failure = 'synthetic write failure'
key('Backspace')
await check(deleted(middle))
mock.failure = null
assert.equal(status.textContent, translations.en.recent_files_error)
assert.deepEqual(mock.opened, files)
assert.equal(q.getAttribute('aria-activedescendant'), row(1).id)
const preview = mock.pause = Promise.withResolvers()
cmd('y')
mock.pause = null
key('Delete')
await check(['quick_look', middle.path], deleted(middle))
preview.reject('preview_unavailable')
await settle()
assert.ok(el('qerror').hidden)
selected(1, 2)
assert.equal(status.textContent, translations.en.recent_files_removed)

// Keep editing whitespace, typed text, search rows and the old batch
// during debounce. The search result can even have the same path.
for (const value of ['   ', 'draft']) {
  emit('app://query', value)
  await settle()
  assert.equal(key('Backspace'), false)
  assert.equal(key('Delete'), false)
  row(0).focus()
  assert.equal(key('Delete'), false)
  cmd('k')
  assert.ok(!menu.html.includes('remove-recent'))
  assert.equal(key('Delete'), false)
  assert.equal(key('Backspace'), false)
  assert.ok(!menu.hidden)
  key('Escape')
  q.focus()
}
q.value = ''
q.listeners.input()
key('Delete')
key('Backspace')
await check()

// A delayed history read or write must never redraw a newer search,
// replace its selection/status, or send a second command on key repeat.
const read = mock.pendingRecent = Promise.withResolvers()
emit('app://query', '')
mock.pendingRecent = null
emit('app://query', 'new')
await settle()
read.resolve([])
await settle()
selected(0, 3)
assert.ok(el('qall'))
for (const success of [true, false]) {
  await recent(files)
  const write = mock.pause = Promise.withResolvers()
  key('Delete')
  key('Delete', { repeat: true })
  key('Backspace')
  mock.pause = null
  await check(deleted(first))
  emit('app://query', 'new')
  await settle()
  key('ArrowDown')
  cmd('c')
  await check(['copy', middle.path])
  const before = list.html
  if (success) write.resolve()
  else write.reject('synthetic late failure')
  await check()
  assert.equal(q.value, 'new')
  assert.equal(list.html, before)
  assert.equal(q.getAttribute('aria-activedescendant'), row(1).id)
  assert.equal(status.textContent, translations.en.copied)
}

// Return to an empty query before the old write finishes. The next read
// must not reintroduce the just-removed path from the unchanged index.
await recent(files)
const pending = mock.pause = Promise.withResolvers()
key('Backspace')
mock.pause = null
emit('app://query', 'new')
await settle()
emit('app://query', '')
pending.resolve()
await check(deleted(first))
selected(0, 2)
assert.ok(!list.html.includes(first.name))
assert.equal(status.textContent, '')

// Isolate changes of query and action independently. A current failure
// must still reach the status region for each of the three panel commands.
for (const command of ['quick_resize', 'quick_hide', 'show_in_main']) {
  for (const next of ['query', 'copy', 'remove', 'none']) {
    const late = Promise.withResolvers()
    if (command === 'quick_resize') mock.pendingResize = late
    await recent(files)
    mock.pendingResize = null
    if (command === 'show_in_main') {
      emit('app://query', 'draft')
      await settle()
    }
    if (command !== 'quick_resize') {
      mock.pause = late
      if (command === 'quick_hide') key('Escape')
      else cmd('o')
      mock.pause = null
      await check([command, command === 'quick_hide' ? undefined : 'draft'])
    }
    let expected = translations.en.action_error
    if (next === 'query') {
      emit('app://query', 'other')
      await settle()
      expected = ''
    } else if (next === 'copy') {
      cmd('c')
      await check(['copy', first.path])
      expected = translations.en.copied
    } else if (next === 'remove') {
      if (q.value) await recent(files)
      key('Delete')
      await check(deleted(first))
      expected = translations.en.recent_files_removed
    }
    late.reject('panel command failed')
    await check()
    assert.equal(status.textContent, expected, command + ' followed by ' + next)
  }
}

// Hiding or switching windows again supersedes the previous command even
// when neither the query nor the selected result changed.
for (const [command, query, send] of [
  ['quick_hide', '', () => key('Escape')],
  ['show_in_main', 'draft', () => cmd('o')],
]) {
  emit('app://query', query)
  await settle()
  const prior = mock.pause = Promise.withResolvers()
  send()
  mock.pause = null
  send()
  const call = [command, query || undefined]
  await check(call, call)
  prior.reject('superseded command')
  await check()
  assert.equal(status.textContent, '')
}

// Closing a failed preview resizes the old view during invalidation.
await recent(files)
mock.failure = 'preview_unavailable'
cmd('y')
await check(['quick_look', first.path])
mock.failure = null
assert.ok(!el('qerror').hidden)
const closing = mock.pendingResize = Promise.withResolvers()
key('Delete')
mock.pendingResize = null
await check(deleted(first))
closing.reject('stale preview resize')
await check()
assert.ok(el('qerror').hidden)
assert.equal(status.textContent, translations.en.recent_files_removed)

// A later resize in the same action owns feedback from an earlier resize.
await recent(files)
const staleCopyResize = Promise.withResolvers(), currentCopyResize = Promise.withResolvers()
mock.resizeQueue = [staleCopyResize, currentCopyResize]
cmd('k')
key('Escape')
currentCopyResize.resolve()
await settle()
cmd('c')
await check(['copy', first.path])
assert.equal(status.textContent, translations.en.copied)
staleCopyResize.reject('stale menu resize')
await check()
assert.equal(status.textContent, translations.en.copied)
mock.resizeQueue = null

// The same protection applies while removal is pending and localization
// redraws the panel. The latest resize failure still reports an error.
await recent(files)
key('ArrowDown')
const staleRemoveResize = Promise.withResolvers()
mock.resizeQueue = [staleRemoveResize, Promise.resolve(), Promise.resolve(), Promise.resolve()]
cmd('k')
const write = mock.pause = Promise.withResolvers()
key('Delete')
mock.pause = null
emit('app://language', 'zh')
write.resolve()
await check(deleted(middle))
const localizedRemoved = translations.zh.recent_files_removed
assert.equal(status.textContent, localizedRemoved)
staleRemoveResize.reject('stale removal resize')
await check()
assert.equal(status.textContent, localizedRemoved)
mock.resizeQueue = null

const currentResize = Promise.withResolvers()
mock.resizeQueue = [currentResize]
emit('app://language', 'en')
currentResize.reject('current resize failure')
await settle()
assert.equal(status.textContent, translations.en.action_error)
mock.resizeQueue = null

// A refresh started before removal must not reload the list or steal focus,
// even if it fails. A change during the write must not supersede the write.
for (const success of [true, false]) {
  await recent(files)
  key('ArrowDown')
  row(1).focus()
  const old = mock.pendingSnapshot = Promise.withResolvers()
  const refresh = emit('index://changed')
  mock.pendingSnapshot = null
  const write = mock.pause = Promise.withResolvers()
  key('Delete')
  mock.pause = null
  const beforeChange = requests.length
  await emit('index://changed')
  assert.equal(requests.length, beforeChange, 'recents refresh must not race the pending write')
  write.resolve()
  await check(deleted(middle))
  selected(1, 2)
  assert.equal(status.textContent, translations.en.recent_files_removed)
  const focused = row(1), count = requests.length
  if (success) old.resolve({ config: {}, status: { files: 0 } })
  else old.reject('stale snapshot')
  await refresh
  await check()
  assert.equal(requests.length, count)
  assert.equal(document.activeElement, focused)
  selected(1, 2)
  assert.equal(status.textContent, translations.en.recent_files_removed)
}

// A newer action can own the status without changing the search sequence.
await recent(files)
key('ArrowDown')
const beforeCopy = mock.pendingSnapshot = Promise.withResolvers()
const copyRefresh = emit('index://changed')
mock.pendingSnapshot = null
cmd('c')
await check(['copy', middle.path])
beforeCopy.resolve({ config: {}, status: { files: 0 } })
await copyRefresh
await check()
selected(1, 3)
assert.equal(status.textContent, translations.en.copied)

// While a newer snapshot is pending, even an earlier response arriving
// first must not start a history read. The newest response must still apply.
await recent([])
assert.ok(!list.html.includes(translations.en.index_empty_title))
const older = mock.pendingSnapshot = Promise.withResolvers()
const firstRefresh = emit('index://changed')
const newer = mock.pendingSnapshot = Promise.withResolvers()
const lastRefresh = emit('index://changed')
mock.pendingSnapshot = null
const requestCount = requests.length
older.resolve({ config: {}, status: { files: 3 } })
await firstRefresh
await settle()
assert.equal(requests.length, requestCount)
newer.resolve({ config: {}, status: { files: 0 } })
await lastRefresh
await settle()
assert.ok(list.html.includes(translations.en.index_empty_title))
// The same ordering rule applies when the older request finishes last.
const stale = mock.pendingSnapshot = Promise.withResolvers()
const staleRefresh = emit('index://changed')
mock.pendingSnapshot = null
await emit('index://changed')
await settle()
assert.ok(!list.html.includes(translations.en.index_empty_title))
stale.resolve({ config: {}, status: { files: 0 } })
await staleRefresh
emit('tasks://changed', {})
await settle()
assert.ok(!list.html.includes(translations.en.index_empty_title))
console.log('Quick Search removal OK — exact entry, selection, menu keys, filters, locales, editing and stale callbacks')
