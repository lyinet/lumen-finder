// Synthetic panel, in-memory preview bridge and captured native IPC.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'
import {
  SEARCH_HISTORY_LIMIT, editSearchHistory, normalizeSearchHistory, rememberSearchHistory,
  searchHistoryKey, visibleSearchHistory,
} from '../app/ui/search-history.js'

const rule = query => ({ query, kinds: ['pdf'], sort: 'name', semantic: false })
const newest = rule('First'), middle = { ...rule('Invoices <2027>'), kinds: ['document', 'pdf'], sort: 'recent' }
const oldest = { ...rule(''), kinds: ['image'] }
const original = [newest, middle, oldest]
const label = 'Café & <2027>'
const allPins = Array.from({ length: SEARCH_HISTORY_LIMIT }, (_, i) => ({ ...rule('term-' + i), pinned: true }))
assert.deepEqual(rememberSearchHistory(allPins, rule('overflow')), allPins)
assert.deepEqual(normalizeSearchHistory([rule('overflow'), ...allPins]), allPins)
const changed = editSearchHistory(allPins, allPins[3], { pinned: false })
assert.equal(changed[3].pinned, undefined)
assert.equal(allPins[3].pinned, true)
assert.deepEqual(rememberSearchHistory(changed, newest), [newest, ...allPins.filter((_, i) => i !== 3)])
const named = { ...middle, name: label, pinned: true }
assert.equal(searchHistoryKey(named), searchHistoryKey(middle))
assert.deepEqual(rememberSearchHistory([newest, named, oldest], middle), [named, newest, oldest])
assert.deepEqual(normalizeSearchHistory([{ ...middle, name: '  ' }, middle]), [middle])
assert.deepEqual(visibleSearchHistory([newest, named, oldest], 'cafe\u0301'), [named])

assert.equal(LANG, 'en')
const key = 'lumen.preview.search_history'
let bytes, fail = false, writes = 0
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => k === key ? bytes : null,
  setItem(k, value) {
    assert.equal(k, key)
    if (fail) throw new Error('synthetic storage failure')
    writes++
    bytes = String(value)
  },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { element, ui } = fixture
const q = element(), suggestions = element()
let list, filter, clear
document.querySelector = selector => ({
  '#q': q, '#search-suggestions': suggestions, '.search-history-list': list,
})[selector] ?? null
const create = document.createElement
document.createElement = () => ({ set innerHTML(html) {
  const template = create('template')
  template.innerHTML = html
  this.content = template.content
  if (!html.includes('id="history-results"')) return
  const wrap = this.content.firstElementChild
  filter = wrap.querySelector('.search-history-filter')
  clear = wrap.querySelector('.search-history-clear')
  list = wrap.querySelector('.search-history-list')
  list.rows = []
  list.querySelectorAll = selector => {
    assert.equal(selector, '.search-history-item')
    return list.rows
  }
  Object.defineProperty(list, 'innerHTML', {
    get() { return this.markup },
    set(value) {
      this.markup = value
      for (const row of this.rows) row.isConnected = false
      this.rows = [...value.matchAll(/class="search-history-item" data-i="(\d+)">([\s\S]*?)<\/div>/g)]
        .map(([, i, text]) => {
          const row = element(text)
          row.isConnected = true
          row.dataset.i = i
          for (const [, action] of text.matchAll(/data-a="(\w+)"/g)) {
            const button = row.querySelector(`[data-a="${action}"]`)
            button.dataset.a = action
            button.closest = selector => selector === '[data-a]' ? button : row
          }
          return row
        })
    },
  })
} })
const click = (action, index = 0) => {
  const row = list.rows[index]
  assert.ok(row.html.includes(`data-a="${action}"`))
  return list.onclick({ target: row.querySelector(`[data-a="${action}"]`) })
}
const search = value => { filter.value = value; filter.oninput() }
const field = id => fixture.modal.querySelector('#history-' + id)
const submit = name => {
  if (name !== undefined) field('name').value = name
  return fixture.modal.querySelector('form').onsubmit({ preventDefault() {} })
}
const cancel = () => field('cancel').onclick()
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  bytes = JSON.stringify(allPins)
  ui.state.searchHistory = await api.searchHistory()
  const full = ui.searchHistoryView().querySelector('.search-history-full')
  assert.equal(full.hidden, false)
  assert.equal(full.textContent, T.search_history_full(20))
  await click('pin', 5)
  assert.equal(full.hidden, true)
  assert.equal(list.rows[19].html.includes('term-5'), true)
  bytes = JSON.stringify(original)
  ui.state.searchHistory = await api.searchHistory()
  q.focus()
  const panel = ui.searchHistoryView()
  assert.ok(panel.html.includes(T.search_history_filter))
  assert.ok(list.rows[1].html.includes(T.search_history_name))
  assert.ok(list.rows[2].html.includes(T.search_history_type_only))
  assert.equal(clear.disabled, false)
  await click('pin', 1)
  const pinned = { ...middle, pinned: true }
  assert.deepEqual(await api.searchHistory(), [newest, pinned, oldest])
  assert.ok(list.rows[0].html.includes(T.search_history_unpin))
  assert.ok(list.rows[0].html.includes('aria-pressed="true"'))
  assert.ok(list.rows[0].html.includes('Invoices &lt;2027&gt;'))
  assert.ok(suggestions.innerHTML.indexOf('Invoices') < suggestions.innerHTML.indexOf('First'))
  await click('name')
  await wait(0)
  assert.equal(document.activeElement, field('name'))
  const before = writes
  await submit(' \t ')
  assert.equal(field('error').textContent, T.preset_name_required)
  await submit('x'.repeat(121))
  assert.equal(field('error').textContent, T.search_history_invalid_name)
  assert.equal(writes, before)
  fail = true
  await submit('Failed rename')
  assert.equal(field('error').textContent, T.search_history_error)
  assert.deepEqual(await api.searchHistory(), [newest, pinned, oldest])
  fail = false
  await submit(' Cafe\u0301 & <2027> ')
  assert.equal(fixture.modal, null)
  assert.deepEqual(ui.state.searchHistory, [newest, named, oldest])
  const { api: reopened } = await import('../app/ui/bridge.js?history-' + locale)
  assert.deepEqual((await reopened.snapshot()).config.search_history, [newest, named, oldest])
  for (const term of ['CaFe\u0301', 'INVOICES', ' 2027 ']) {
    search(term)
    assert.equal(list.rows.length, 1)
    assert.ok(list.rows[0].html.includes('Café &amp; &lt;2027&gt;'))
    assert.ok(list.rows[0].html.includes('Invoices &lt;2027&gt;'))
    assert.ok(list.rows[0].html.includes(T.search_history_rename))
  }
  await click('name')
  assert.ok(fixture.modal.html.includes('Café &amp; &lt;2027&gt;'))
  await submit('Changed')
  assert.equal(list.rows.length, 1, 'query still matches after renaming')
  search('absent')
  assert.ok(list.innerHTML.includes(T.search_history_no_matches))
  assert.equal(clear.disabled, false)
  await clear.onclick()
  await wait(0)
  assert.ok(fixture.modal.html.includes(T.search_history_confirm_clear(3, 1)))
  assert.equal(document.activeElement, field('cancel'))
  cancel()
  assert.equal((await api.searchHistory()).length, 3)
  search('')
  await click('pin')
  assert.ok(list.rows[0].html.includes('First'))
  assert.ok(list.rows[1].html.includes('Changed'))
  assert.equal((await api.searchHistory())[1].pinned, undefined)
  await click('pin', 1)
  await click('delete')
  assert.ok(fixture.modal.html.includes(T.search_history_confirm_delete))
  assert.ok(fixture.modal.html.includes('Changed'))
  cancel()
  assert.equal((await api.searchHistory()).length, 3)
  await click('delete')
  await submit()
  assert.deepEqual(await api.searchHistory(), [newest, oldest])
  await click('delete')
  assert.equal(fixture.modal, null)
  assert.deepEqual(await api.searchHistory(), [oldest])
  await click('pin')
  await clear.onclick()
  await submit()
  assert.deepEqual(await api.searchHistory(), [])
  assert.ok(filter.disabled && clear.disabled)
  assert.ok(list.innerHTML.includes(T.search_history_empty))
}

// A peer changes the rule before a confirmation. Do not lose the new name.
bytes = JSON.stringify([newest, named])
ui.state.searchHistory = await api.searchHistory()
ui.searchHistoryView()
await click('delete')
const peer = (await import('../app/ui/bridge.js?history-peer')).api
const fresh = await peer.updateSearchHistory(named, { name: 'Elsewhere' })
await submit()
assert.equal(fixture.modal, null)
assert.equal(ui.notices.at(-1), T.search_history_changed)
assert.deepEqual(ui.state.searchHistory, fresh)
assert.ok(list.rows[0].html.includes('Elsewhere'))
await clear.onclick()
const more = await peer.saveSearchHistory(oldest)
await submit()
assert.deepEqual(await api.searchHistory(), more)
assert.deepEqual(ui.state.searchHistory, more)
await assert.rejects(api.clearSearchHistory(), /search_history_changed/)
await assert.rejects(api.deleteSearchHistory(middle), /search_history_changed/)
assert.deepEqual(await api.saveSearchHistory(middle), [fresh[1], oldest, newest])

const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const native = (await import('../app/ui/bridge.js?history-native')).api
await native.updateSearchHistory(middle, { pinned: true })
await native.updateSearchHistory(named, { name: 'Other' })
await native.clearSearchHistory([named])
assert.deepEqual(calls, [
  ['update_search_history', { entry: middle, pinned: true }],
  ['update_search_history', { entry: named, name: 'Other' }],
  ['clear_search_history', { expected: [named] }],
])
console.log('History management OK — pin priority, recency, name/query filters, cap, reruns, confirmations, stale windows, restart, rollback, three locales and IPC')
