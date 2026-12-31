// Synthetic lists, File objects, storage and dialog. Never access the listed files.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { FAVORITES_LIMIT, mergeFavorites, parseFavoriteImport } from '../app/ui/favorites.js'
import { markdownLinks, textPaths } from '../app/ui/result-selection.js'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
assert.equal(FAVORITES_LIMIT, 100)
const paths = [
  '/virtual/one/A', '/virtual/two/A', '/virtual/one/a', '/virtual/ a ', '/virtual/a',
  '/virtual/Café/資料 🗂', '/virtual/Cafe\u0301/資料 🗂', '/virtual/%2F + ?#()!*.txt',
  '/virtual/\t[link](file-other)<tag>&"\'~|_\\].md', '/virtual/\\n\\r',
  '/virtual/a\nb', '/virtual/a\rb', '/virtual/\r\n"quoted"\\\n', '/virtual/\u2028\u2029',
]
const rows = paths.map(path => ({ path }))
const txt = textPaths(rows), md = markdownLinks(rows)
for (const text of [txt, md]) {
  for (const ending of ['\n', '\r\n', '\r']) {
    assert.deepEqual(parseFavoriteImport('\uFEFF' + text.replaceAll('\n', ending)), { paths, skipped: 0 })
  }
}
const bad = [
  'garbage', ' /leading', 'relative', '/', '/x/', '/x//y', '/x/..', '/./y', '/x\0y',
  '"/unclosed', '"/bad\\q"', '"/bad\\ud800"', '["/path"]', '"../relative"', 'file:///raw',
  '- [web](https://example.invalid/path)', '- [host](file://server/path)', '- [empty](file:///)',
  '- [bad](file:///a%zz)', '- [bad](file:///a%C0)', '- [dot](file:///a/%2e%2e/b)',
  '- [slash](file:///a%2Fb)', '- [nul](file:///a%00b)', '- [fragment](file:///a#b)',
  '- [query](file:///a?b)', '- [a](file:///a) trailing', '- [a](file:///a) [b](file:///b)',
]
assert.deepEqual(parseFavoriteImport(bad.join('\n')), { paths: [], skipped: bad.length })
assert.deepEqual(parseFavoriteImport('\uFEFF\n\t \r\n'), { paths: [], skipped: 0 })
const many = Array.from({ length: 105 }, (_, i) => '/virtual/pin-' + i)
const prior = Object.freeze(many.slice(0, 97))
assert.deepEqual(mergeFavorites(prior, [...many, many[100], 'bad']), {
  paths: many.slice(0, 100), added: 3, skipped: 99, overLimit: 5,
})

const pins = 'lumen.preview.favorites', recent = 'lumen.preview.recent_files'
const history = JSON.stringify([{ path: '/virtual/history', openCount: 2, lastOpened: 123 }])
const storage = new Map([[recent, history]])
let failWrite = false, writes = 0, events = 0, opened = 0
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) {
    assert.equal(key, pins)
    if (failWrite) throw new Error('synthetic write failure')
    writes++
    storage.set(key, value)
  },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
api.open = async () => { opened++ }
await api.on('app://favorites', () => events++)
const click = button => button.onclick({ stopPropagation() {} })
const read = () => JSON.parse(storage.get(pins))
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  storage.set(pins, '[]')
  const before = writes
  const section = ui.searchHistoryView()
  click(section.querySelector('.favorites-trigger'))
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#favorites-import-' + id)
  const toggle = get('toggle'), panel = get('panel'), input = get('text'), picker = get('file')
  const choose = get('choose'), apply = get('apply'), status = modal.querySelector('[role="status"]')
  const filter = modal.querySelector('#file-list-filter'), clear = modal.querySelector('#recent-files-clear')
  const list = modal.querySelector('.recent-files-list')
  const paste = text => { input.value = text; input.oninput() }
  const select = file => { picker.files = file ? [file] : []; return picker.onchange() }
  const submit = async text => { paste(text); await click(apply) }
  const message = (added, skipped, over) => assert.equal(status.textContent, T.favorites_import_result(added, skipped, over))
  for (const label of [T.favorites_import, T.favorites_import_hint, T.favorites_import_choose, T.favorites_import_apply]) {
    assert.ok(modal.html.includes(label))
  }
  assert.match(modal.html, /aria-expanded="false" aria-controls="favorites-import-panel"/)
  assert.match(modal.html, /<label for="favorites-import-text">/)
  assert.match(modal.html, /type="file" id="favorites-import-file" accept="[^"]*\.txt,\.md/)
  assert.ok(panel.hidden)
  click(toggle)
  assert.equal(toggle['aria-expanded'], 'true')
  assert.equal(document.activeElement, input)
  apply.focus()
  let wrapped = false
  modal.handlers.keydown({ key: 'Tab', stopPropagation() {}, preventDefault() { wrapped = true } })
  assert.ok(wrapped)
  assert.equal(document.activeElement, modal.querySelector('#recent-files-close'))
  await submit(' \n\t\r')
  assert.equal(status.textContent, T.favorites_import_empty)
  await submit(bad.join('\n'))
  assert.ok(status.textContent.includes(T.favorites_import_invalid))
  assert.ok(status.textContent.includes(T.favorites_import_result(0, bad.length, 0)))
  assert.equal(writes, before)
  assert.deepEqual(read(), [])

  // Choosing a file always allows review and editing before a single write.
  let picks = 0
  picker.click = () => { picks++ }
  click(choose)
  assert.equal(picks, 1)
  await select(new File([''], 'empty.txt'))
  assert.equal(status.textContent, T.favorites_import_empty)
  paste('draft')
  await select(null)
  assert.equal(input.value, 'draft')
  await select(new File([Uint8Array.of(0xff)], 'bad.txt'))
  assert.equal(status.textContent, T.favorites_import_read_failed)
  assert.equal(input.value, 'draft')
  let finish
  const pending = select({ arrayBuffer: () => new Promise(resolve => { finish = resolve }) })
  assert.ok(apply.disabled)
  paste('/virtual/edited')
  finish(new TextEncoder().encode('/virtual/late'))
  await pending
  assert.equal(input.value, '/virtual/edited')
  await select(new File(['\uFEFF' + txt], 'lumen-favorites.txt'))
  assert.equal(input.value, txt)
  assert.equal(picker.value, '')
  assert.equal(writes, before)
  apply.focus()
  failWrite = true
  await click(apply)
  failWrite = false
  assert.equal(status.textContent, T.favorites_error)
  assert.equal(document.activeElement, input)
  assert.equal(input.value, txt)
  assert.deepEqual(read(), [])
  assert.equal(events, before)
  await click(apply)
  message(paths.length, 0, 0)
  assert.deepEqual(read(), paths)
  assert.deepEqual([...ui.state.favorites], paths)
  assert.equal(writes, before + 1)
  assert.equal(events, writes)
  assert.ok(panel.hidden)
  assert.equal(document.activeElement, toggle)
  assert.ok(list.innerHTML.includes('&lt;tag&gt;'))
  assert.ok(!list.innerHTML.includes('<tag>'))

  await click(clear)
  assert.ok(clear.classList.contains('armed'))
  click(toggle)
  assert.ok(!clear.classList.contains('armed'))
  await select(new File([md], 'links.md'))
  apply.focus()
  await click(apply)
  message(0, paths.length, 0)
  assert.equal(document.activeElement, input)
  assert.equal(writes, before + 1)
  assert.deepEqual(read(), paths)

  // A concurrent pin is kept even when the current filter hides all rows.
  filter.value = 'no-match'
  filter.oninput()
  storage.set(pins, JSON.stringify([many[0], paths[2]]))
  await submit(md + '\n' + txt + '\ninvalid\n' + many[0])
  message(paths.length - 1, paths.length + 3, 0)
  assert.equal(filter.value, 'no-match')
  assert.ok(clear.hidden)
  assert.deepEqual(read(), [many[0], paths[2], ...paths.filter(path => path !== paths[2])])
  assert.deepEqual([...ui.state.favorites], read())
  assert.equal(writes, before + 2)

  storage.set(pins, JSON.stringify(prior))
  click(toggle)
  await submit([...many, 'bad', many[101]].join('\n'))
  message(3, 99, 5)
  assert.deepEqual(read(), many.slice(0, 100))
  click(toggle)
  await submit([...many, many[104]].join('\r\n'))
  message(0, 101, 5)
  assert.equal(writes, before + 3)
  assert.equal(events, writes)
  assert.deepEqual(read(), many.slice(0, 100))

  // A successful write can be followed by a failed refresh. Keep its counts
  // and never issue a second write or steal focus back from the filter.
  storage.set(pins, '[]')
  const favorites = api.favorites
  api.favorites = async () => { throw new Error('synthetic refresh failure') }
  paste(md)
  const save = click(apply)
  assert.ok(apply.disabled && input.readOnly)
  filter.focus()
  await click(apply)
  await save
  api.favorites = favorites
  assert.equal(document.activeElement, filter)
  assert.equal(status.textContent, T.favorites_import_result(paths.length, 0, 0) + ' ' + T.favorites_import_refresh_failed)
  assert.equal(writes, before + 4)
  assert.equal(events, writes)
  assert.deepEqual(read(), paths)
  assert.equal(opened, 0)
  assert.equal(storage.get(recent), history)
  click(toggle)
  const late = select({ arrayBuffer: () => new Promise(resolve => { finish = resolve }) })
  click(modal.querySelector('#recent-files-close'))
  finish(new TextEncoder().encode('/late'))
  await late
  assert.notEqual(input.value, '/late')
  assert.equal(fixture.modal, null)
  click(section.querySelector('.recent-files-trigger'))
  await wait(0)
  assert.doesNotMatch(fixture.modal.html, /id="favorites-import-/)
  click(fixture.modal.querySelector('#recent-files-close'))
}

const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => calls.push([cmd, args]) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?favorites=import')
await native.importFavorites(paths)
assert.deepEqual(calls, [['import_favorites', { paths }]])
console.log('Favorites import OK — TXT and Markdown, three locales, file review, order, counts, rollback, IPC and unchanged recent files')
