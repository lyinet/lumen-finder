// Exercise the panel's real input, selection and IPC handlers with virtual data.
import assert from 'node:assert/strict'
import { setImmediate as settle, setTimeout as wait } from 'node:timers/promises'
import { translations } from '../app/ui/i18n.js'
import { esc } from '../app/ui/common.js'
import { el, q, list, status, menu, mock, requests, files, emit, key, cmd, row, toggle, active, check } from './quick-fixture.mjs'

const en = translations.en, back = el('quick-back'), foot = el('qfoot')
const keyword = Object.freeze({ id: 'a', name: 'Plans & <draft> "A"', query: '  <team> after:2025  ',
  kinds: ['pdf', 'obsolete', 'pdf', 'document'], sort: 'newest-legacy' })
const types = Object.freeze({ id: 'b', name: 'Pictures', query: '', kinds: ['image'], sort: 'largest' })
const meaning = Object.freeze({ id: 'c', name: 'Ideas', query: 'cloud shapes', semantic: true, kinds: ['pdf'] })
const saved = [keyword, types, meaning]
const search = (query, kinds = [], sort = 'relevance') => ['search', { req: { query, kinds, sort, offset: 0, limit: 8 } }]
const countSearches = () => requests.filter(([name]) => ['search', 'semantic'].includes(name)).length
const notify = () => emit('app://presets', { kind: 'saved_searches', source: 'main' })
const click = target => list.listeners.click({ target })
async function landing(searches = saved, opened = files) {
  mock.searches = searches
  mock.opened = opened
  mock.hits = files
  emit('app://query', '')
  await check()
  assert.equal(back.hidden, true)
}
function selected(i) {
  assert.equal(q.getAttribute('aria-activedescendant'), row(i).id)
  assert.deepEqual(list.children.filter(r => r.getAttribute('aria-selected') === 'true'), [row(i)])
  assert.deepEqual(list.children.filter(r => r.tabIndex === 0 && r.getAttribute('role') === 'option'), [row(i)])
}
async function escapeTo(i) {
  assert.ok(key('Escape'))
  assert.ok(key('Escape', { repeat: true }))
  await check()
  assert.equal(q.value, '')
  assert.ok(back.hidden)
  assert.ok(document.activeElement === q)
  selected(i)
}

// The fixture's system locale is zh-TW. New installs still start in English.
assert.equal(document.documentElement.lang, 'en')
assert.ok(list.html.includes(en.quick_saved_empty))
selected(0)
await landing([], [])
for (const [locale, t] of Object.entries(translations)) {
  emit('app://language', locale)
  assert.ok(list.html.includes(t.saved_searches_title))
  assert.ok(list.html.includes(t.quick_saved_empty))
  assert.ok(list.html.includes(t.quick_recent_empty))
  assert.equal(q.getAttribute('aria-activedescendant'), null)
  assert.equal(key('Enter'), false)
}
emit('app://language', 'en')
await landing()
assert.equal(countSearches(), 0)
assert.ok(list.html.includes(esc(keyword.name)) && list.html.includes(esc(keyword.query.trim())))
assert.doesNotMatch(list.html, /<team>|<draft>|obsolete|undefined/)
assert.equal(list.children.length, 6)
assert.match(el('qtypes').html, /All <small>3<\/small>/)
assert.ok(foot.html.includes(en.saved_search_run))
assert.ok(row(0).getAttribute('aria-label').includes(en.saved_search_run))
selected(0)
for (const extra of [{ isComposing: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
  key('Enter', extra)
}
for (const k of ['Delete', 'Backspace', ' ']) assert.equal(key(k), false)
for (const [k, extra] of [['ContextMenu'], ['F10', { shiftKey: true }]]) {
  assert.ok(key(k, extra))
  assert.equal(active(), 'open')
  key('Escape')
}
for (const k of ['c', 'y']) assert.equal(cmd(k), false)
assert.ok(cmd('k'))
assert.deepEqual(menu.children.map(i => i.dataset.action), ['open', 'pin-saved'])
assert.ok(key('Escape'))
list.listeners.contextmenu({ target: row(0), preventDefault() {} })
assert.equal(active(), 'open')
key('Escape')
q.focus()
key('Enter', { repeat: true })
assert.ok(menu.hidden)
assert.equal(countSearches(), 0)
await check()

// Jump across the group boundary with the same roving option and file menu.
key('ArrowUp')
selected(0)
key('ArrowDown')
key('n', { ctrlKey: true })
selected(2)
key('ArrowDown')
selected(3)
assert.ok(foot.html.includes(en.quick_actions))
cmd('k')
assert.ok(!menu.hidden)
key('Escape')
key('ArrowUp')
selected(2)
assert.ok(row(2).scrolled)
row(2).focus()
key('Home')
selected(0)
assert.ok(document.activeElement === row(0))
key('Enter')
await check()
assert.deepEqual(requests.at(-1), search(keyword.query.trim(), ['pdf', 'document']))
assert.equal(q.value, keyword.query.trim())
assert.deepEqual(mock.savedUses, [keyword], 'send the original shortcut, before filter normalization')
assert.ok(document.activeElement === q)
assert.ok(!back.hidden && back.html.includes(esc(keyword.name)))
assert.ok(!list.html.includes(en.saved_searches_title))
assert.ok(!el('qall'))
assert.equal(cmd('o'), false, 'a plain-text handoff would lose the saved rule')
cmd('k')
key('Escape')
assert.ok(menu.hidden && !back.hidden)
await escapeTo(0)

// Filter-only rules have an empty input even while results are visible.
key('ArrowDown')
key('Enter')
await check()
assert.equal(q.value, '')
assert.deepEqual(requests.at(-1), search('', ['image'], 'largest'))
assert.ok(!back.hidden)
assert.equal(key('Delete'), false)
const before = [requests.length, mock.savedReads]
await emit('app://recent-files')
await notify()
assert.deepEqual([requests.length, mock.savedReads], before)
await emit('index://changed')
await settle()
assert.deepEqual(requests.at(-1), search('', ['image'], 'largest'))
assert.deepEqual(mock.savedUses, [keyword, types], 'an index refresh must not count as another run')
mock.searches = [types, keyword, meaning]
await escapeTo(0)
assert.ok(row(0).getAttribute('aria-label').includes(types.name))
mock.hits = []
click(row(0))
await check()
assert.ok(list.html.includes(en.no_results))
assert.ok(!list.html.includes(en.quick_recent_empty))
back.listeners.click()
await check()
selected(0)

// Meaning searches preserve kinds and never fall back to a keyword query.
await landing(saved, [])
click(row(2))
await check()
assert.deepEqual(requests.at(-1), ['semantic', { req: { query: meaning.query, kinds: ['pdf'], limit: 8 } }])
for (const [locale, t] of Object.entries(translations)) {
  emit('app://language', locale)
  assert.ok(back.html.includes(t.quick_saved_back) && back.html.includes(t.sem_btn))
  assert.ok(back.html.includes(meaning.name))
  selected(0)
}
emit('app://language', 'en')
await escapeTo(2)
const beforeUnavailable = countSearches()
assert.deepEqual(mock.savedUses, [keyword, types, types, meaning], 'count filter-only and semantic launches once')
// Returning while the capability check is pending cancels the semantic IPC.
const capability = mock.pendingSnapshot = Promise.withResolvers()
key('Enter')
mock.pendingSnapshot = null
await escapeTo(2)
capability.resolve({ config: { semantic: true }, semanticReady: true, status: { files: 3 } })
await check()
assert.equal(countSearches(), beforeUnavailable)
selected(2)
mock.semantic = false
key('Enter')
await check()
assert.ok(list.html.includes(en.semantic_unavailable_title))
assert.equal(countSearches(), beforeUnavailable)
mock.semantic = true
await escapeTo(2)

// A rule without any remaining conditions must not enumerate the index.
await landing([{ ...types, kinds: ['retired'] }])
key('Enter')
await check()
assert.equal(status.textContent, en.preset_conditions)
assert.equal(countSearches(), beforeUnavailable)

assert.deepEqual(mock.savedUses, [keyword, types, types, meaning], 'no usage for canceled, unavailable or empty rules')

// Esc must wait for this launch to finish saving before reading shortcuts.
// A late failure cannot take over the next selection's feedback.
await landing([keyword], [])
const savingUse = mock.pendingUse = Promise.withResolvers()
key('Enter')
await check()
assert.equal(q.value, keyword.query.trim())
const beforeReturn = mock.savedReads
key('Escape')
await check()
assert.equal(mock.savedReads, beforeReturn)
mock.pendingUse = null
savingUse.reject(new Error('synthetic write failure'))
await check()
assert.equal(mock.savedReads, beforeReturn + 1)
assert.notEqual(status.textContent, en.saved_search_usage_error)
selected(0)
const failedUse = mock.pendingUse = Promise.withResolvers()
key('Enter')
await check()
failedUse.reject(new Error('synthetic write failure'))
mock.pendingUse = null
await check()
assert.equal(status.textContent, en.saved_search_usage_error)
assert.equal(q.value, keyword.query.trim())
assert.deepEqual(mock.savedUses.slice(4), [keyword, keyword])
await escapeTo(0)

const executed = countSearches()
assert.equal(executed, beforeUnavailable + 2, 'failed usage writes must not cancel either search')

// A preset edit follows the selected ID, even if its row moved. Ignore
// changes to collections, detached options and late saved-list responses.
await landing()
key('ArrowDown')
row(1).focus()
const prior = row(1), reads = mock.savedReads
await emit('app://presets', { kind: 'user_collections' })
assert.equal(mock.savedReads, reads)
const stale = mock.pendingSaved = Promise.withResolvers()
const old = notify()
await settle()
assert.equal(mock.savedReads, reads + 1)
mock.pendingSaved = null
mock.searches = [meaning, keyword, { ...types, name: 'Latest' }]
key('Enter')
click(prior)
assert.equal(countSearches(), executed)
await notify()
selected(2)
assert.ok(document.activeElement === row(2))
assert.ok(list.html.includes('Latest'))
const current = row(2)
stale.resolve([])
await old
assert.ok(row(2) === current)
click(prior)
await check()
assert.equal(countSearches(), executed)
assert.ok(back.hidden)

// An index snapshot taken before activation cannot replace the new rule,
// restart its request or wipe out the selected result.
const snapshot = mock.pendingSnapshot = Promise.withResolvers()
const updating = emit('index://changed')
mock.pendingSnapshot = null
key('Enter')
await check()
key('ArrowDown')
const activeResult = row(1)
const requestCount = requests.length
snapshot.resolve({ config: {}, status: { files: 0 } })
await updating
await check()
assert.equal(requests.length, requestCount)
assert.ok(!back.hidden && activeResult === row(1))
selected(1)
await escapeTo(2)

// During typing and after a same-text external query neither the old
// shortcut nor a pending request can start or overwrite the new search.
const delayed = mock.pendingSaved = Promise.withResolvers()
const refresh = notify()
await settle()
mock.pendingSaved = null
q.focus()
q.value = 'typed'
q.listeners.input()
key('Enter')
click(current)
await wait(55)
assert.deepEqual(requests.at(-1), search('typed'))
delayed.reject(new Error('obsolete list'))
await refresh
assert.ok(!list.html.includes(en.quick_saved_error))
assert.ok(!list.html.includes(en.saved_searches_title))
await escapeTo(0)
const pending = mock.pendingSearch = Promise.withResolvers()
click(row(1))
assert.deepEqual(requests.at(-1), search(keyword.query.trim(), ['pdf', 'document']))
mock.pendingSearch = null
emit('app://query', keyword.query.trim())
await settle()
assert.deepEqual(requests.at(-1), search(keyword.query.trim()))
pending.resolve({ hits: [], total: 0, took_us: 9 })
await check()
assert.ok(back.hidden && list.html.includes(files[0].name))
await escapeTo(0)
const late = mock.pendingSemantic = Promise.withResolvers()
key('Enter')
await settle()
mock.pendingSemantic = null
await escapeTo(0)
late.reject(new Error('obsolete meaning search'))
await check()
assert.ok(!list.html.includes(en.search_error_title))
selected(0)

// Direct edits exit saved mode, including a filter-only rule. A fresh
// empty query restores shortcuts without overriding IME or modifier keys.
click(row(2))
await check()
q.value = 'editing'
q.listeners.input()
await wait(55)
assert.deepEqual(requests.at(-1), search('editing'))
assert.ok(back.hidden)
q.value = '  '
q.listeners.input()
await wait(55)
selected(0)
assert.ok(list.html.includes(en.saved_searches_title))
assert.equal(key('Delete'), false)
q.value = ''

// Storage failures are separate from empty lists. Failed preset execution
// offers the normal retry, preserving conditions and sort.
const broken = mock.pendingSaved = Promise.withResolvers()
const failed = notify()
await settle()
mock.pendingSaved = null
broken.reject(new Error('saved list unavailable'))
await failed
assert.ok(list.html.includes(en.quick_saved_error))
assert.ok(!list.html.includes(en.quick_saved_empty))
selected(0)
cmd('c')
await check(['copy', files[0].path])
const missing = mock.pendingRecent = Promise.withResolvers()
emit('quick://show')
mock.pendingRecent = null
missing.reject(new Error('history unavailable'))
await check()
assert.ok(list.html.includes(en.recent_files_error))
assert.ok(list.html.includes('Latest'))
const failure = mock.pendingSearch = Promise.withResolvers()
click(row(2))
mock.pendingSearch = null
failure.reject(new Error('search unavailable'))
await check()
assert.ok(list.html.includes(en.search_error_title))
await el('quick-retry').onclick()
assert.deepEqual(requests.at(-1), search('', ['image'], 'largest'))
await escapeTo(2)

// The two lists are independent. A history failure during Esc, a retry or
// a later recovery must still restore a saved rule by ID, even after a move.
async function failHistory(start) {
  const read = mock.pendingRecent = Promise.withResolvers()
  start()
  mock.pendingRecent = null
  read.reject(new Error('synthetic history failure'))
  await check()
  assert.ok(list.html.includes(en.recent_files_error))
}
await landing()
key('ArrowDown')
key('Enter')
await check()
mock.searches = [keyword, meaning, types]
await failHistory(() => key('Escape'))
selected(2)
assert.ok(row(2).getAttribute('aria-label').includes(types.name))
for (const recover of [() => el('quick-retry').onclick(), () => emit('index://changed'), () => emit('app://recent-files')]) {
  row(2).focus()
  await recover()
  await check()
  assert.ok(!list.html.includes(en.recent_files_error))
  selected(2)
  assert.ok(document.activeElement === row(2))
  await failHistory(notify)
  selected(2)
}
await el('quick-retry').onclick()

// Removing the final shortcut in the group must not make the next Return
// open a recent file while there are still other shortcuts to select.
mock.searches = [keyword, meaning]
await notify()
selected(1)
assert.ok(document.activeElement === row(1))
key('Enter')
await check()
assert.equal(requests.at(-1)[0], 'semantic')
await escapeTo(1)

// A replacement read inherits the pending Escape destination. An older
// response cannot replace it or refocus the first shortcut.
const abandoned = mock.pendingSaved = Promise.withResolvers()
key('Enter')
await check()
key('Escape')
await settle()
mock.pendingSaved = null
mock.searches = [keyword, types, meaning]
await emit('app://content-search', false)
await settle()
selected(2)
const returned = row(2)
abandoned.resolve([keyword])
await check()
assert.ok(row(2) === returned)
returned.focus()
await emit('app://content-search', true)
await check()
selected(2)
assert.ok(document.activeElement === row(2))

// During debounce the old shortcut is inert. It must not suppress the
// shortcut for handing a newly typed query to the main window.
q.focus()
q.value = '  new text  '
q.listeners.input()
assert.equal(key('Enter'), false)
assert.ok(cmd('o'))
await check(['show_in_main', 'new text'])

// When there are no files, task progress and locale changes still redraw
// empty-state copy without dropping the focus of a distant shortcut.
const many = Array.from({ length: 18 }, (_, i) => ({ ...keyword, id: 's-' + i, name: 'Rule ' + i }))
await landing(many, [])
row(0).focus()
key('End')
selected(17)
assert.ok(row(17).scrolled)
emit('tasks://changed', { scan: { status: 'running' } })
for (const [locale, t] of Object.entries(translations)) {
  emit('app://language', locale)
  selected(17)
  assert.ok(document.activeElement === row(17))
  assert.ok(foot.html.includes(t.saved_search_run))
  assert.ok(list.html.includes(t.saved_searches_title))
}
emit('app://language', 'en')
q.focus()
emit('quick://show')
await check()
selected(0)
assert.equal(list.scrollTop, 0)

// Shortcuts never consume the eight recent slots or shift a pin's rank.
const pinned = Array.from({ length: 10 }, (_, i) => ({
  ...files[0], name: i + '.pdf', path: '/Fixture/' + i + '.pdf', pinned: true, pinOrder: i,
}))
await landing(saved, pinned)
assert.equal(list.children.length, 11)
list.listeners.mousemove({ target: row(3) })
selected(3)
assert.ok(key('ArrowDown', { altKey: true }))
await check(['move_recent_file_pin', pinned[0].path])
assert.equal(status.textContent, en.quick_move_success(2))
selected(4)
const writing = mock.pause = Promise.withResolvers()
assert.ok(key('ArrowUp', { altKey: true }))
mock.pause = null
mock.searches = [...saved, { ...keyword, name: 'Another shortcut', id: 'd' }]
const refreshing = notify()
writing.resolve()
await refreshing
await check(['move_recent_file_pin', pinned[0].path])
assert.ok(list.html.includes('Another shortcut'))
assert.ok(row(4).getAttribute('aria-label').includes(pinned[0].name))
selected(4)
cmd('4')
assert.ok(list.html.includes(en.quick_type_reset))
selected(0)
key('Enter')
await check()
selected(0)
await escapeTo(0)
assert.ok(list.html.includes(en.quick_type_reset))
key('Escape')
await check(['quick_hide', undefined])
// Pin in reverse order. Neither subgroup may follow click order or consume
// a file slot. The native command receives the untouched legacy rule.
const pinCall = (search, pinned) => ['set_saved_search_pinned', search, pinned]
const order = (...rules) => rules.forEach((s, i) => {
  const label = row(i).getAttribute('aria-label')
  assert.ok(label.includes(esc(s.name)), label)
  assert.equal(label.includes(en.quick_pinned), s.pinned === true)
})
function choosePin(action) {
  assert.ok(cmd('k'))
  assert.equal(active(), 'open')
  assert.ok(key('ArrowDown'))
  assert.equal(active(), action)
  assert.ok(key('Enter'))
  assert.ok(menu.hidden)
}
emit('app://language', 'en')
const fourth = { ...meaning, id: 'd', name: 'Fourth' }
const pinnedC = { ...meaning, pinned: true }, pinnedA = { ...keyword, pinned: true }
await landing([...saved, fourth], [])
key('ArrowDown')
key('ArrowDown')
row(2).focus()
// With no recent files, background indexing can refresh the empty-state
// copy between keystrokes. Keep the menu, target and focused action.
assert.ok(cmd('k'))
key('ArrowDown')
emit('tasks://changed', { scan: { status: 'running' } })
assert.equal(active(), 'pin-saved')
assert.ok(key(' '))
assert.ok(key(' ', { repeat: true }))
await check(pinCall(meaning, true))
order(pinnedC, keyword, types, fourth)
selected(0)
assert.equal(document.activeElement, row(0))
assert.equal(status.textContent, en.quick_saved_pinned)
key('ArrowDown')
choosePin('pin-saved')
await check(pinCall(keyword, true))
order(pinnedA, pinnedC, types, fourth)
assert.deepEqual(mock.searches, [pinnedA, types, pinnedC, fourth])
selected(0)
for (const [locale, t] of Object.entries(translations)) {
  emit('app://language', locale)
  assert.ok(row(0).getAttribute('aria-label').includes(t.quick_pinned))
  assert.ok(el('qfoot').html.includes(t.quick_actions))
  assert.ok(cmd('k'))
  assert.ok(menu.html.includes(t.quick_unpin_saved))
  key('Escape')
}
emit('app://language', 'en')
toggle().focus()
key('ArrowUp')
assert.equal(active(), 'unpin-saved')
key('Enter')
await check(pinCall(pinnedA, false))
order(pinnedC, keyword, types, fourth)
selected(1)
assert.equal(document.activeElement, toggle())
assert.equal(status.textContent, en.quick_saved_unpinned)

// A menu detached by a cross-window edit must never target its replacement.
q.focus()
key('ArrowDown')
assert.ok(cmd('k'))
const detached = menu.children[1], oldRow = row(2), oldToggle = toggle()
const renamed = { ...types, name: 'Renamed' }
mock.searches = [renamed, fourth, pinnedC]
await notify()
assert.ok(menu.hidden)
order(pinnedC, renamed, fourth)
selected(1)
list.listeners.contextmenu({ target: oldRow })
key('k', { metaKey: true, target: oldRow })
oldToggle.listeners.click()
assert.ok(menu.hidden)
cmd('k')
key('ArrowDown')
assert.equal(active(), 'pin-saved')
menu.listeners.click({ target: detached })
for (const target of [detached, oldRow, oldToggle]) {
  key('Enter', { target })
  assert.ok(!menu.hidden, 'a detached control must not submit the current pin action')
}
key('Escape')
await check()

// Assistive activation can deliver click without pointerdown. An obsolete
// type-only shortcut cannot run, so no new search will close the old menu.
const retired = { ...types, name: 'Retired', kinds: ['obsolete'] }
await landing([keyword, retired], [])
assert.ok(cmd('k'))
const previousPin = menu.children[1]
click(row(1))
selected(1)
menu.listeners.click({ target: previousPin })
await check()
assert.ok(menu.hidden)
assert.ok(mock.searches.every(s => !s.pinned))

// An assistive click can cross from a recent file to an obsolete shortcut
// while Actions has focus. Replacing the footer must not strand focus.
await landing([retired], files)
assert.ok(cmd('1'))
list.listeners.mousemove({ target: row(1) })
selected(1)
toggle().focus()
toggle().listeners.click()
assert.equal(active(), 'open')
const oldFileCommand = menu.children[0]
click(row(0))
selected(0)
assert.ok(menu.hidden)
assert.equal(toggle().getAttribute('aria-expanded'), 'false')
assert.equal(status.textContent, en.preset_conditions)
assert.ok(document.activeElement === row(0), 'lost focus after replacing the Actions trigger')
menu.listeners.click({ target: oldFileCommand })
await check()

// The store can change before the notification arrives. Neither a rename
// nor a deletion followed by a different rule with the same ID is an upsert.
for (const replacement of [{ ...renamed, name: 'Elsewhere' }, { ...renamed, query: 'new' }, null]) {
  await landing([renamed, fourth], [])
  mock.searches = replacement ? [replacement, fourth] : [fourth]
  choosePin('pin-saved')
  await check(pinCall(renamed, true))
  order(...mock.searches)
  assert.ok(mock.searches.every(s => !s.pinned))
  assert.equal(status.textContent, en.quick_saved_pin_error)
}

await landing([keyword, types], [])
mock.failure = new Error('simulated write failure')
choosePin('pin-saved')
await check(pinCall(keyword, true))
mock.failure = null
order(keyword, types)
assert.equal(status.textContent, en.quick_saved_pin_error)
// A successful write can be followed by a different rule with the same
// ID before the refresh finishes. Its pin is not our success to announce.
const afterPin = mock.pendingSaved = Promise.withResolvers()
choosePin('pin-saved')
await check(pinCall(keyword, true))
mock.pendingSaved = null
const replacement = { ...pinnedA, query: 'other', name: 'Replacement' }
mock.searches = [replacement, types]
afterPin.resolve(mock.searches)
await check()
order(replacement, types)
assert.equal(status.textContent, '')

// Local echoes do not dismiss the menu. A remote edit while the write is
// waiting must win, even if Quick Search reopens before the reply arrives.
await landing([keyword, types], [])
const heldPin = mock.pause = Promise.withResolvers()
const beforePin = mock.savedReads
choosePin('pin-saved')
await emit('app://presets', { kind: 'saved_searches', source: 'quick' })
assert.equal(mock.savedReads, beforePin)
mock.searches = [types, { ...keyword, name: 'Other window' }]
const remoteEdit = notify()
emit('quick://show')
cmd('k')
assert.ok(menu.hidden)
await check(pinCall(keyword, true))
assert.equal(mock.savedReads, beforePin)
heldPin.resolve()
mock.pause = null
await remoteEdit
await check()
order(...mock.searches)
selected(0)
assert.ok(mock.searches.every(s => !s.pinned))
assert.equal(status.textContent, '')

await landing([keyword, types], [])
const pinReply = mock.pause = Promise.withResolvers()
choosePin('pin-saved')
cmd('k')
assert.ok(menu.hidden)
emit('app://query', 'fresh')
await check(pinCall(keyword, true))
assert.equal(q.value, 'fresh')
const newList = list.html, newStatus = status.textContent
pinReply.resolve()
mock.pause = null
await check()
assert.equal(list.html, newList)
assert.equal(status.textContent, newStatus)
await landing(mock.searches, [])
order(pinnedA, types)
choosePin('unpin-saved')
await check(pinCall(pinnedA, false))
order(keyword, types)

// A batch from the main window can put the selected rule in a different
// slot. Follow its ID, and model the normalized ranks returned by storage.
{
  await landing([keyword, types], [])
  const first = { ...types, pinned: true, pinOrder: 0 }
  const second = { ...keyword, pinned: true, pinOrder: 1 }
  mock.searches = [second, first]
  await notify()
  order(first, second)
  selected(1)
  assert.equal(row(1).getAttribute('aria-keyshortcuts'), 'Meta+2 Control+2')
  for (const pinned of [false, true]) {
    const read = mock.pendingSaved = Promise.withResolvers()
    choosePin(pinned ? 'pin-saved' : 'unpin-saved')
    await check(pinCall(pinned ? keyword : second, pinned))
    mock.searches = [pinned ? second : keyword, first]
    mock.pendingSaved = null
    read.resolve(mock.searches)
    await check()
    selected(1)
    assert.equal(row(1).getAttribute('aria-keyshortcuts'), pinned ? 'Meta+2 Control+2' : null)
    assert.equal(status.textContent, pinned ? en.quick_saved_pinned : en.quick_saved_unpinned)
  }
  mock.searches = [keyword, types]
  await notify()
  selected(0)
  assert.equal(row(0).getAttribute('aria-keyshortcuts'), null)
  assert.equal(key('1', { ctrlKey: true }), false)
}

// Deleting two pins in the main window promotes the surviving third pin.
// Its old shortcut must no longer launch anything.
{
  const first = { ...meaning, pinned: true, pinOrder: 0 }
  const second = { ...types, pinned: true, pinOrder: 1 }
  const third = { ...keyword, pinned: true, pinOrder: 2 }
  await landing([third, second, first], [])
  order(first, second, third)
  assert.equal(row(2).getAttribute('aria-keyshortcuts'), 'Meta+3 Control+3')
  const survivor = { ...third, pinOrder: 0 }
  mock.searches = [survivor]
  await notify()
  order(survivor)
  assert.equal(row(0).getAttribute('aria-keyshortcuts'), 'Meta+1 Control+1')
  assert.equal(key('3', { ctrlKey: true }), false)
  const count = mock.savedUses.length
  assert.ok(key('1', { ctrlKey: true }))
  await check()
  assert.deepEqual(mock.savedUses.slice(count), [survivor])
  await escapeTo(0)
}

// Pin numbers belong to the empty-field list. A launch uses the original
// snapshot and returns the digit to type filtering on the results screen.
{
  const first = { ...types, pinned: true, pinOrder: 0 }
  const second = { ...keyword, pinned: true, pinOrder: 1 }
  const typesBar = el('qtypes')
  await landing([meaning, second, first])
  const count = mock.savedUses.length
  // The old pins remain painted during debounce, but the typed query
  // already owns its type shortcuts, including numbers shared with pins.
  q.value = 'new typed query'
  q.listeners.input()
  assert.equal(key('2', { ctrlKey: true }), false)
  assert.ok(cmd('2'))
  assert.equal(typesBar.children[1].getAttribute('aria-pressed'), 'true')
  assert.equal(typesBar.children[1].getAttribute('aria-keyshortcuts'), 'Meta+2')
  assert.equal(row(1).getAttribute('aria-keyshortcuts'), null)
  await wait(55)
  assert.equal(typesBar.children[1].getAttribute('aria-pressed'), 'true')
  assert.equal(mock.savedUses.length, count)
  assert.deepEqual(requests.at(-1), search('new typed query'))
  assert.ok(cmd('1'))
  await landing([meaning, second, first])
  for (const locale of ['en', 'zh', 'zh-TW']) {
    emit('app://language', locale)
    assert.equal(row(0).getAttribute('title'), translations[locale].saved_search_shortcut(1))
    assert.equal(row(1).getAttribute('aria-keyshortcuts'), 'Meta+2 Control+2')
    assert.equal(row(2).getAttribute('aria-keyshortcuts'), null)
    assert.ok(list.html.includes('⌘2 / Ctrl+2'))
    assert.equal(typesBar.children[1].getAttribute('aria-keyshortcuts'), null)
    assert.equal(typesBar.children[2].getAttribute('aria-keyshortcuts'), 'Meta+3')
  }
  assert.equal(key('3', { ctrlKey: true }), false)
  assert.ok(key('2', { ctrlKey: true, repeat: true }))
  assert.ok(cmd('k'))
  key('2', { ctrlKey: true })
  key('Escape')
  assert.equal(mock.savedUses.length, count)
  assert.ok(cmd('2'))
  await check()
  assert.deepEqual(mock.savedUses.slice(count), [second])
  assert.deepEqual(requests.at(-1), search(keyword.query.trim(), ['pdf', 'document']))
  assert.equal(typesBar.children[1].getAttribute('aria-keyshortcuts'), 'Meta+2')
  assert.ok(cmd('2'))
  assert.equal(typesBar.children[1].getAttribute('aria-pressed'), 'true')
  await escapeTo(1)
  assert.ok(key('1', { ctrlKey: true }))
  await check()
  assert.deepEqual(requests.at(-1), search('', ['image'], 'largest'))
  assert.deepEqual(mock.savedUses.slice(count), [second, first])
  await escapeTo(0)
  const reading = mock.pendingSaved = Promise.withResolvers()
  const reload = notify()
  await settle()
  assert.ok(key('1', { ctrlKey: true }))
  assert.ok(cmd('2'))
  assert.equal(typesBar.children[0].getAttribute('aria-pressed'), 'true')
  assert.equal(mock.savedUses.length, count + 2)
  reading.resolve([second, types])
  await reload
  mock.pendingSaved = null
  assert.equal(row(1).getAttribute('aria-keyshortcuts'), null)
  assert.ok(cmd('1'))
  await check()
  assert.deepEqual(mock.savedUses.slice(count), [second, first, second])
}

// Error spans refer to the raw field, even though IPC trims outer whitespace.
for (const [locale, t] of Object.entries(translations)) {
  emit('app://language', locale)
  const prefix = '  📝 résumé '
  emit('app://query', prefix + 'date:0d size:>1MB')
  await check()
  const warning = el('quick-syntax')
  assert.equal(warning.hidden, false)
  assert.equal(warning.children[0].textContent, t.syntax_date_invalid('0d'))
  warning.children[1].onclick()
  assert.equal(document.activeElement, q)
  assert.equal(q.value.slice(q.selectionStart, q.selectionEnd), 'date:0d')
  const valid = 'film type:video ext:mov size:>1MB date:7d'
  emit('app://query', valid)
  await check()
  assert.equal(warning.hidden, true)
  assert.deepEqual(requests.at(-1), search(valid))
}

console.log('Quick saved searches OK — locales, rules, recents, numbered pins, focus, cross-window edits and stale replies')
