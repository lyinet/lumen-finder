// Exercise the shared dialog with in-memory preview data and a synthetic opener.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const pins = 'lumen.preview.favorites', recent = 'lumen.preview.recent_files'
const storage = new Map()
let writes = 0, opened
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) { writes++; storage.set(key, String(value)) },
}
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js')
api.open = async path => { opened = path; return true }
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const other = '/virtual/Other/Notes.txt'
const first = '/virtual/Track One/Report[7].PDF'
const second = '/virtual/資料/Cafe\u0301/report[7].pdf'
const paths = [other, first, second]
const records = paths.map((path, i) => ({ path, openCount: i + 1, lastOpened: 300 - i }))
const click = button => button.onclick({ stopPropagation() {} })

async function checkDialog(favorites) {
  storage.set(pins, JSON.stringify(favorites ? paths : [first]))
  storage.set(recent, JSON.stringify(records))
  const before = new Map(storage), saved = writes
  await ui.refreshFavorites()
  const trigger = ui.searchHistoryView().querySelector(favorites ? '.favorites-trigger' : '.recent-files-trigger')
  click(trigger)
  await wait(0)
  const { modal } = fixture
  const input = modal.querySelector('#file-list-filter'), count = modal.querySelector('#file-list-count')
  const list = modal.querySelector('.recent-files-list'), clear = modal.querySelector('#recent-files-clear')
  const close = modal.querySelector('#recent-files-close')
  assert.equal(document.activeElement, input)
  assert.equal(input.value, '')
  const field = modal.html.match(/<input\b[^>]*id="file-list-filter"[^>]*>/)[0]
  assert.ok(field.includes('aria-label="' + (favorites ? T.file_list_filter : T.recent_files_search) + '"'))
  assert.doesNotMatch(field, /\bdisabled\b|tabindex="-1"/)
  assert.match(modal.html, /id="file-list-count" aria-live="polite"/)
  function view(expected, total = 3) {
    const rows = [...list.innerHTML.matchAll(/<code>(.*?)<\/code>/g)]
    assert.deepEqual(rows.map(row => row[1]), expected)
    assert.deepEqual([...list.innerHTML.matchAll(/data-i="(\d+)"/g)].map(m => Number(m[1])), [...expected.keys()])
    assert.equal(count.textContent, T.file_list_count(String(expected.length), String(total)))
    assert.ok(count.textContent.includes(expected.length + ' / ' + total))
  }
  function filter(value) {
    input.focus()
    input.value = value
    list.scrollTop = 70
    input.oninput()
    assert.equal(list.scrollTop, 0)
    assert.equal(document.activeElement, input)
  }
  function key(key, options = {}) {
    let stopped = false, prevented = false
    modal.handlers.keydown({ key, ...options, stopPropagation() { stopped = true }, preventDefault() { prevented = true } })
    assert.ok(stopped)
    if (key === 'Escape') assert.equal(prevented, !options.isComposing)
    return prevented
  }
  function checkTabWrap(last) {
    last.focus()
    assert.ok(key('Tab'))
    assert.equal(document.activeElement, close)
    assert.ok(key('Tab', { shiftKey: true }))
    assert.equal(document.activeElement, last)
  }
  function action(a, i) {
    const button = list.querySelector(`[data-i="${i}"] [data-a="${a}"]`)
    button.dataset.a = a
    button.closest = selector => selector === '[data-a]' ? button : { dataset: { i } }
    button.focus()
    return list.onclick({ target: button })
  }

  view(paths)
  assert.equal(key('Tab'), false)
  checkTabWrap(clear)
  await click(clear)
  assert.ok(clear.classList.contains('armed'))
  filter('ePORt[7].p')
  assert.ok(clear.hidden && !clear.classList.contains('armed'))
  view([first, second])
  checkTabWrap(favorites ? list.querySelector('[data-i="1"] [data-a="remove"]') : modal.querySelector('#recent-prune-apply'))
  if (!favorites) {
    assert.deepEqual([...list.innerHTML.matchAll(/data-a="favorite"[^>]*aria-pressed="(true|false)"/g)].map(m => m[1]), ['true', 'false'])
    const [recentOrder, frequent] = modal.querySelectorAll('[data-order]')
    click(frequent)
    view([second, first])
    await ui.fileListDialog.recentChanged()
    view([second, first])
    click(recentOrder)
    view([first, second])
  }
  // Spaces are literal, including at the edges and when they are the entire query.
  filter(' ')
  view([first])
  filter(' One')
  view([first])
  filter('Track ')
  view([first])
  filter(' report')
  view([])
  filter('report ')
  view([])
  filter('TRack oNe/r')
  view([first])
  // Change the input while a refresh from another window is in flight.
  const refresh = () => favorites ? ui.refreshFavorites() : ui.fileListDialog.recentChanged()
  const keyName = favorites ? pins : recent
  storage.set(keyName, JSON.stringify((favorites ? paths : records).slice(1)))
  const pending = refresh()
  filter('資料/CAFÉ')
  await pending
  view([second], 2)
  storage.set(keyName, before.get(keyName))
  await refresh()
  view([second])
  filter('.*')
  view([])
  assert.ok(list.innerHTML.includes(T.file_list_no_matches))
  assert.ok(!list.innerHTML.includes(favorites ? T.favorites_empty : T.recent_files_empty))
  checkTabWrap(modal.querySelector(favorites ? '#favorites-import-toggle' : '#recent-prune-apply'))
  input.focus()
  key('Escape', { isComposing: true })
  assert.equal(input.value, '.*')
  close.focus()
  key('Escape')
  assert.equal(fixture.modal, modal)
  assert.equal(document.activeElement, input)
  assert.equal(input.value, '')
  assert.equal(clear.hidden, false)
  // Holding the same key after clearing must not close the dialog.
  key('Escape', { repeat: true })
  assert.equal(fixture.modal, modal, 'repeated Escape closed the dialog')
  assert.equal(document.activeElement, input)
  view(paths)
  assert.equal(writes, saved)
  assert.deepEqual(storage, before)
  assert.deepEqual([...ui.state.favorites], JSON.parse(before.get(pins)))

  // The only visible row was originally third. Each action must use its exact path.
  filter('café')
  key('Escape', { repeat: true })
  assert.equal(input.value, 'café')
  opened = null
  await action('open', 0)
  assert.equal(opened, second)
  view([second])
  if (!favorites) {
    await action('favorite', 0)
    assert.deepEqual(await api.favorites(), [second, first])
    assert.ok(list.innerHTML.includes('aria-pressed="true"'))
  }
  await action('remove', 0)
  view([], 2)
  assert.equal(document.activeElement, input)
  assert.equal(input.value, 'café')
  assert.ok(list.innerHTML.includes(T.file_list_no_matches))
  assert.deepEqual(await api.favorites(), favorites ? [other, first] : [second, first])
  assert.deepEqual(await api.recentFiles(), favorites ? records : records.slice(0, 2))
  key('Escape')
  view([other, first], 2)
  key('Escape')
  assert.equal(fixture.modal, null)
  assert.equal(document.activeElement, trigger)

  storage.set(favorites ? pins : recent, '[]')
  click(trigger)
  await wait(0)
  const empty = fixture.modal
  assert.equal(empty.querySelector('#file-list-filter').value, '')
  assert.equal(empty.querySelector('#file-list-count').textContent, T.file_list_count('0', '0'))
  assert.ok(empty.querySelector('.recent-files-list').innerHTML.includes(favorites ? T.favorites_empty : T.recent_files_empty))
  click(empty.querySelector('#recent-files-close'))
  assert.equal(fixture.modal, null)
}

for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  await checkDialog(true)
  await checkDialog(false)
}
console.log('File list filters OK — both dialogs, 3 locales, literal paths and spaces, counts, sorting, focus, Escape repeat, filtered actions and storage')
