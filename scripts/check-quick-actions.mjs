// Exercise the actual Quick Search handlers against the synthetic panel.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { translations } from '../app/ui/i18n.js'
import { el, q, menu, list, status, handlers, sizes, files, mock, emit, key, cmd, row, toggle, active, check } from './quick-fixture.mjs'

const path = files[1].path, hide = ['quick_hide', undefined]
assert.equal(document.documentElement.lang, 'en')
assert.equal(document.activeElement, q)
assert.match(el('qfoot').html, /Actions/)
assert.equal(key('k', { metaKey: true, isComposing: true }), false)
assert.equal(key('Enter', { defaultPrevented: true }), true)
key('Enter', { repeat: true })
await check()

// Recent files use exactly the same commands as regular search results.
key('ArrowDown')
assert.equal(q.getAttribute('aria-activedescendant'), row(1).id)
key('Enter')
await check(['open_path', path], hide)
cmd('Enter')
await check(['reveal', path], hide)
cmd('Y')
await check(['quick_look', path])
cmd('c')
await check(['copy', path])
assert.equal(status.textContent, translations.en.copied)
list.listeners.mousemove({ target: row(0) })
assert.ok(document.activeElement === q, 'hover must not steal the search caret')

emit('app://query', '  draft  ')
await settle()
key('ArrowDown')
q.select()
assert.equal(cmd('c'), false)
q.selectionStart = q.selectionEnd
assert.equal(key(' '), false)
key(' ', { shiftKey: true })
await check(['quick_look', path])
cmd('o')
await check(['show_in_main', 'draft'])

function focusCommand(action) {
  key('Home')
  for (let i = 0; i < menu.children.length && active() !== action; i++) key('ArrowDown')
  assert.equal(active(), action)
}
// Every locale redraws the trigger and all six labels, including after a live switch.
for (const [locale, t] of Object.entries(translations)) {
  emit('app://language', locale)
  assert.ok(el('qfoot').html.includes(t.quick_actions))
  assert.ok(cmd('k'))
  assert.equal(menu.hidden, false)
  assert.equal(toggle().getAttribute('aria-expanded'), 'true')
  assert.equal(menu.getAttribute('aria-label'), t.aria_menu + ' · ' + files[1].name)
  assert.ok(!menu.html.includes('<draft>'))
  for (const label of [t.menu_open, t.menu_reveal, t.menu_copy, t.menu_ql, t.favorite_add, t.rename.title, t.quick_clear_actions, t.quick_action_recent]) assert.ok(menu.html.includes(label))
  assert.deepEqual(menu.children.map(b => b.getAttribute('aria-keyshortcuts')), ['Meta+y', 'Enter', 'Meta+Enter', 'Meta+c', null, null, null])
  assert.equal(active(), 'preview')
  key('ArrowLeft'); assert.equal(active(), 'clear-actions')
  key('ArrowDown'); assert.equal(active(), 'preview')
  key('End'); key('ArrowUp'); assert.equal(active(), 'rename')
  key('Home'); key('ArrowRight'); assert.equal(active(), 'open')
  key('Escape')
  key('Escape', { repeat: true })
  assert.equal(q.value, '  draft  ')
  assert.equal(document.activeElement, q)
  assert.equal(toggle().getAttribute('aria-expanded'), 'false')
  assert.deepEqual(sizes.slice(-2), [200, 160])
}
emit('app://language', 'en')
for (const [i, command] of ['open_path', 'reveal', 'copy', 'quick_look'].entries()) {
  cmd('k')
  list.listeners.mousemove({ target: row(0) })
  focusCommand(['open', 'reveal', 'copy', 'preview'][i])
  key(i % 2 ? ' ' : 'Enter')
  assert.ok(menu.hidden)
  await check([command, path], ...i < 2 ? [hide] : [])
}

// A held menu key repeats on the restored control. It must not type into
// the query, click Actions again or reopen the menu that was just closed.
cmd('k')
focusCommand('preview')
key(' ')
assert.equal(document.activeElement, q)
const stoppedSpace = key(' ', { repeat: true })
await check(['quick_look', path])
assert.equal(key(' '), false)
assert.equal(key(' ', { repeat: true }), false)
toggle().focus()
cmd('k')
focusCommand('preview')
key('Enter')
assert.equal(document.activeElement, toggle())
const stoppedEnter = key('Enter', { repeat: true })
await check(['quick_look', path])
cmd('k')
cmd('k')
assert.ok(key('k', { metaKey: true, repeat: true }))
assert.deepEqual({ stoppedSpace, stoppedEnter, closed: menu.hidden },
  { stoppedSpace: true, stoppedEnter: true, closed: true })

row(1).focus()
key('F10', { shiftKey: true })
assert.equal(active(), 'preview')
assert.equal(key('Tab'), false)
assert.equal(document.activeElement, row(1))
key('ContextMenu')
cmd('k')
assert.ok(menu.hidden)
toggle().listeners.click()
key('Escape')
assert.equal(document.activeElement, toggle())
key('ArrowUp')
assert.equal(active(), 'clear-actions')
handlers.pointerdown({ target: q })
assert.ok(menu.hidden)
q.focus()
list.listeners.contextmenu({ target: row(2), preventDefault() {} })
menu.listeners.click({ target: menu.children.find(item => item.dataset.action === 'copy') })
await check(['copy', files[2].path])
assert.equal(document.activeElement, row(2))
key('Enter'); cmd('Enter')
assert.equal(status.textContent, translations.en.offline_action)
key(' ')
assert.equal(status.textContent, translations.en.offline_preview)
await check()

// After a context action, the focused row must still match the next command.
list.listeners.mousemove({ target: row(1) })
assert.equal(q.getAttribute('aria-activedescendant'), row(1).id)
assert.ok(document.activeElement === row(1), 'hover left keyboard focus on the previous file')
cmd('k')
key('Escape')
assert.ok(document.activeElement === row(1))
cmd('c')
await check(['copy', path])
key('ArrowDown')

// Failures stay local. A retry uses the same row. Older completions cannot
// hide a new panel, display the wrong error or change a newer selection.
key('ArrowUp')
mock.failure = 'denied'
cmd('c')
await check(['copy', path])
assert.equal(status.textContent, translations.en.action_error)
cmd('y')
await check(['quick_look', path])
assert.equal(el('qerror').hidden, false)
el('quick-preview-retry').focus()
el('quick-preview-retry').listeners.click()
await check(['quick_look', path])
assert.ok(document.activeElement === el('quick-preview-retry'), 'a failed retry must keep keyboard focus')
mock.failure = null
el('quick-preview-retry').listeners.click()
await check(['quick_look', path])
assert.ok(el('qerror').hidden)
assert.equal(document.activeElement, q)

// A drive may disconnect after the result was indexed. The new reason
// replaces the old preview failure, including its focused retry button.
mock.failure = 'preview_unavailable'
cmd('y')
await check(['quick_look', path])
el('quick-preview-retry').focus()
mock.failure = 'offline'
el('quick-preview-retry').listeners.click()
await check(['quick_look', path])
assert.equal(status.textContent, translations.en.offline_preview)
assert.ok(el('qerror').hidden, 'offline retry left a stale Quick Look error')
assert.equal(document.activeElement, q)
cmd('Enter')
await check(['reveal', path])
assert.equal(status.textContent, translations.en.offline_action)
mock.failure = null
cmd('c')
await check(['copy', path])
assert.equal(status.textContent, translations.en.copied)

mock.pause = Promise.withResolvers()
cmd('y'); key('ArrowUp')
mock.pause.reject('preview_unavailable')
await check(['quick_look', path])
assert.ok(el('qerror').hidden)
key('ArrowDown')
mock.pause = Promise.withResolvers()
key('Enter')
emit('quick://show')
mock.pause.resolve()
await check(['open_path', path])
mock.pause = null
mock.failure = 'moved'
cmd('Enter')
await check(['reveal', files[0].path])
assert.equal(status.textContent, translations.en.moved)

// A moved file refreshes the list and replaces both possible menu origins.
list.listeners.contextmenu({ target: row(0), preventDefault() {} })
mock.hits = files.slice(1)
cmd('Enter')
await check(['reveal', files[0].path])
assert.equal(status.textContent, translations.en.moved)
assert.ok(document.activeElement === q, 'moved file refresh lost focus from the result row')
toggle().focus()
cmd('k')
mock.hits = files.slice(2)
focusCommand('open')
key('Enter')
await check(['open_path', path])
assert.equal(status.textContent, translations.en.moved)
assert.ok(document.activeElement === q, 'moved file refresh lost focus from the Actions button')
mock.failure = null
mock.hits = files

// An unsuccessful refresh hides the footer. Retrying replaces the alert.
toggle().focus()
mock.pendingSearch = Promise.withResolvers()
emit('app://query', 'draft')
mock.pendingSearch.reject('unavailable')
await settle()
assert.ok(el('qfoot').hidden)
assert.ok(document.activeElement === q, 'failed refresh left focus inside the hidden footer')
mock.pendingSearch = null
el('quick-retry').focus()
await el('quick-retry').onclick()
assert.ok(document.activeElement === q, 'successful search retry lost focus')

cmd('k')
q.listeners.input()
assert.ok(menu.hidden)
key('Enter'); cmd('k'); cmd('c'); cmd('y')
list.listeners.click({ target: row(0) })
const oldSearch = Promise.withResolvers()
mock.pendingSearch = oldSearch
emit('app://query', 'slow')
mock.pendingSearch = null
mock.hits = []
emit('app://query', 'absent')
await settle()
oldSearch.resolve({ hits: files, total: files.length, took_us: 1000 })
await settle()
assert.equal(q.getAttribute('aria-activedescendant'), null)
assert.ok(el('qfoot').hidden)
assert.equal(cmd('k'), false)
key('Enter'); cmd('c'); cmd('y')
await check()
key('Escape')
await settle()
assert.equal(q.value, '')
key('Escape', { repeat: true })
await check()
key('Escape')
await check(hide)

// A settled, deliberately selected file is recorded once. Clear notifications
// must also cancel pending writes in a hidden Quick Search window.
mock.hits = files
emit('app://query', 'virtual')
await settle()
key('ArrowDown')
await new Promise(resolve => setTimeout(resolve, 650))
await check(['record_search_result', files[1].path])
emit('app://query', 'abandoned')
await settle()
emit('app://activity', 'cleared')
await new Promise(resolve => setTimeout(resolve, 650))
await check()

// Returning to the original file via two type changes must not revive an
// earlier preview. Its rejection belongs to the old view of that same row.
const image = { ...files[0], path: '/Fixture/photo.png', name: 'photo.png', kind: 'image' }
mock.hits = [files[0], image]
emit('app://query', 'mixed')
await settle()
mock.pause = Promise.withResolvers()
cmd('y')
cmd('4')
cmd('1')
mock.pause.reject('preview_unavailable')
mock.pause = null
await check(['quick_look', files[0].path])
assert.ok(el('qerror').hidden)
assert.equal(status.textContent, '')

// Change type during the debounce and let the history delay expire while
// IPC is pending. Only the filtered row of the new query may be recorded.
const next = mock.pendingSearch = Promise.withResolvers()
q.value = 'fresh'
q.listeners.input()
cmd('4')
key('Enter')
cmd('c')
await new Promise(resolve => setTimeout(resolve, 650))
await check()
const fresh = { ...image, path: '/Fixture/new.png', name: 'new.png' }
next.resolve({ hits: [files[1], fresh], total: 2, took_us: 1000 })
mock.pendingSearch = null
await settle()
assert.equal(q.getAttribute('aria-activedescendant'), row(0).id)
assert.equal(row(1), undefined)
await new Promise(resolve => setTimeout(resolve, 650))
await check(['record_search_result', fresh.path])
key('Enter')
await check(['open_path', fresh.path], hide)
console.log('Quick Search actions OK — keyboard, menus, focus, three locales, editing, offline, retry and stale results')
