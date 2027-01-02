// Offline integration: real dialog, sidebar and storage bridge on virtual paths.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { mock } from 'node:test'
import { largeBytes, normalizeFileCollections, saveFileCollection } from '../app/ui/file-collections.js'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
const storage = new Map(), handlers = {}
const pins = 'lumen.preview.favorites', recent = 'lumen.preview.recent_files', key = 'lumen.preview.file_collections'
let writeFailure = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = (event, handler) => { handlers[event] ??= handler }
globalThis.localStorage = {
  getItem: name => storage.get(name) ?? null,
  setItem(name, value) {
    if (writeFailure) throw new Error('preview storage unavailable')
    storage.set(name, String(value))
  },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui, element } = fixture
const sidebar = element(), collectionsNav = element()
document.querySelector = selector => {
  if (selector === '#saved-file-collections') return sidebar
  if (selector === '#nav [data-view="collections"]') return collectionsNav
  return null
}
await ui.bindFileListEvents()
const tick = () => new Promise(resolve => setImmediate(resolve))
const click = item => item.onclick({ stopPropagation() {} })
const button = (list = 'default', i = 0) => sidebar.querySelector(`[data-list="${list}"][data-rule="${i}"]`)
const count = (list, i = 0) => button(list, i).querySelector('span').textContent
const get = id => fixture.modal.querySelector('#' + id)
const change = (id, value) => { const field = get(id); field.value = value; field.onchange() }
const search = value => { const field = get('file-list-filter'); field.value = value; field.oninput() }
const begin = (rename = false) => click(get(rename ? 'file-rule-rename' : 'file-rule-save'))
const submit = name => {
  get('file-rule-name').value = name
  return get('file-rule-editor').onsubmit({ preventDefault() {} })
}
const feedback = () => get('file-rule-feedback').textContent
const close = () => click(get('recent-files-close'))
const esc = () => fixture.modal.handlers.keydown({ key: 'Escape', stopPropagation() {}, preventDefault() {} })
const results = () => [...fixture.modal.querySelector('.recent-files-list').innerHTML.matchAll(/<code>(.*?)<\/code>/g)].map(m => m[1])
const open = async item => { click(item); await wait(0) }
const store = (k, value, notify = true) => {
  storage.set(k, JSON.stringify(value))
  if (notify) handlers.storage({ key: k, newValue: storage.get(k) })
}
const a = '/virtual/ Cafe\u0301 A.pdf', b = '/virtual/ Café B.pdf', c = '/virtual/ Café C.png'
const d = '/virtual/ Café D.pdf', e = '/virtual/ Café E.pdf', f = '/virtual/Café F.pdf'
const paths = [a, b, c, d, e, f]
const snapshot = { paths, groups: [{ name: 'all', paths: [a, c, d, e, f] }] }
const history = paths.map((path, i) => ({ path, lastOpened: Date.now() - i, openCount: i + 1 }))
const values = paths.map(path => ({
  path, mtime: path === d ? 1 : Math.floor(Date.now() / 1000), size: path === e ? largeBytes - 1 : largeBytes,
}))
api.fileListMetadata = async () => values
api.checkFavoritePaths = async batch => batch.map(() => 'present')
const condition = { kind: 'document', modified: 'today', size: 'large', query: ' CAFÉ ', group: 'all', favorites: true }
const rule = { ...condition, id: 'saved-A', name: 'Café' }
const malformed = [null, {}, { ...rule, name: ' ' }, { ...rule, modified: 'future' }, { ...rule, size: 'tiny' },
  { ...rule, kind: 'unknown' }, { ...rule, group: false }, { ...rule, query: '\n' }, { ...rule, favorites: 0 }]
assert.deepEqual(normalizeFileCollections([...malformed, rule, { ...rule, name: 'Other' }, { ...rule, id: 'other' }]), [rule])
assert.throws(() => saveFileCollection([], rule, 'stale'), /file_collections_changed/)
assert.throws(() => saveFileCollection([], condition, '\u0000'), /invalid_collection_name/)
await assert.rejects(api.replaceFileCollectionsIfUnchanged([], [rule, rule]), /invalid_file_collection/)
assert.ok(!storage.has(key))

for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  store(pins, snapshot, false)
  store(recent, history, false)
  store(key, [], false)
  await ui.savedFiles.refresh()
  await ui.savedFiles.render()
  assert.ok(sidebar.hidden)
  await open(ui.searchHistoryView().querySelector('.favorites-trigger'))
  change('favorites-group', 'g:all')
  search(condition.query)
  change('file-list-collection', condition.kind)
  change('file-list-modified', condition.modified)
  change('file-list-size', condition.size)
  assert.deepEqual(results(), [a])
  assert.ok(get('file-list-collection').innerHTML.includes(T.file_collections.image + ' · 1'))
  assert.ok(get('file-list-modified').innerHTML.includes(T.file_collections.earlier + ' · 1'))
  assert.ok(get('file-list-size').innerHTML.includes(T.file_any.size + ' · 2'))
  assert.ok(get('favorites-cleanup').hidden && get('recent-files-clear').hidden)
  begin()
  assert.equal(document.activeElement, get('file-rule-name'))
  await submit(' \uFEFF ')
  assert.equal(feedback(), T.file_rule_invalid)
  assert.ok(!get('file-rule-editor').hidden)
  esc()
  assert.ok(get('file-rule-editor').hidden)
  assert.equal(document.activeElement, get('file-rule-save'))
  assert.deepEqual(results(), [a])
  begin()
  writeFailure = true
  try { await submit('fail') } finally { writeFailure = false }
  assert.equal(feedback(), T.file_rule_error)
  assert.deepEqual(await api.fileCollections(), [])
  await submit('  Cafe\u0301  ')
  await tick()
  assert.equal(feedback(), T.collection_saved)
  const [saved] = await api.fileCollections()
  assert.ok(saved.id)
  assert.deepEqual(saved, { ...rule, id: saved.id })
  assert.equal(sidebar.hidden, false)
  assert.equal(sidebar['aria-label'], T.file_saved)
  assert.equal(count('pins'), '1')
  assert.equal(count('recent'), '2')
  assert.ok(button('recent')['aria-label'].includes(T.recent_files_title))
  begin()
  await submit(' Café ')
  assert.equal(feedback(), T.file_rule_duplicate)
  esc()
  close()

  // New bridge instance, same in-memory disk. A full snapshot must also seed the UI.
  const { api: restarted } = await import('../app/ui/bridge.js?restart-' + locale)
  assert.deepEqual(await restarted.fileCollections(), [saved])
  assert.deepEqual((await restarted.snapshot()).config.file_collections, [saved])
  await open(button())
  assert.equal(get('file-list-filter').value, condition.query)
  assert.equal(get('favorites-group').value, 'g:all')
  assert.equal(get('file-list-modified').value, 'today')
  assert.equal(get('file-list-size').value, 'large')
  assert.equal(get('file-list-collection').value, 'document')
  assert.deepEqual(results(), [a])
  assert.ok(T.file_rule_rename && T.file_rule_rename !== T.favorites_group_rename)
  assert.ok(fixture.modal.html.includes('id="file-rule-rename" aria-controls="file-rule-editor">' + T.file_rule_rename + '</button>'))
  begin(true)
  await submit(' <A & B> ')
  await tick()
  assert.equal(feedback(), T.file_rule_renamed)
  assert.equal(document.activeElement, get('file-rule-rename'))
  const renamed = { ...saved, name: '<A & B>' }
  assert.deepEqual(await api.fileCollections(), [renamed])
  assert.ok(sidebar.innerHTML.includes('&lt;A &amp; B&gt;') && !sidebar.innerHTML.includes('<A & B>'))
  button().isConnected = false
  close()
  assert.equal(document.activeElement, button())
  await open(button('recent'))
  assert.deepEqual(results(), [a, b])
  assert.ok(!fixture.modal.html.includes('id="favorites-group"'))
  begin()
  await submit('Recent')
  await tick()
  const second = (await api.fileCollections())[1]
  assert.equal(second.favorites, false)
  assert.equal(second.group, null)
  assert.equal(count('pins', 1), '2')
  begin(true)
  await submit('<A & B>')
  assert.equal(feedback(), T.file_rule_duplicate)
  esc()
  close()
  await open(button('default', 1))
  assert.deepEqual(results(), [a, b])
  assert.ok(!fixture.modal.html.includes('id="favorites-group"'))
  assert.ok(fixture.modal.html.includes('id="file-rule-duplicate">' + T.collection_duplicate))
  assert.ok(get('file-rule-undo').hidden)
  const duplicate = get('file-rule-duplicate')
  writeFailure = true
  await click(duplicate)
  assert.equal(feedback(), T.file_rule_error)
  assert.deepEqual(await api.fileCollections(), [renamed, second])
  writeFailure = false
  await click(duplicate)
  const copy = (await api.fileCollections())[2]
  assert.notEqual(copy.id, second.id)
  assert.deepEqual(copy, { ...second, id: copy.id, name: second.name + ' ' + T.collection_copy_suffix })
  assert.equal(feedback(), T.collection_duplicated(copy.name))
  assert.equal(get('file-rule-current').textContent, copy.name)
  assert.deepEqual(results(), [a, b])
  close()
  await open(button('default', 1))
  await click(get('file-rule-duplicate'))
  const copy2 = (await api.fileCollections())[3]
  assert.equal(copy2.name, copy.name + ' 2')
  assert.notEqual(copy2.id, copy.id)
  close()
  await open(button('default', 1))
  const erase = get('file-rule-delete')
  await click(erase)
  await click(erase)
  const undo = get('file-rule-undo')
  assert.ok(!undo.hidden)
  assert.deepEqual(await api.fileCollections(), [renamed, copy, copy2])
  writeFailure = true
  await click(undo)
  assert.equal(feedback(), T.file_rule_error)
  assert.ok(!undo.hidden)
  writeFailure = false
  search('different filter')
  await click(undo)
  assert.equal(feedback(), T.collection_restored)
  assert.ok(undo.hidden && get('file-rule-actions').hidden)
  assert.equal(get('file-list-filter').value, 'different filter')
  assert.deepEqual(await api.fileCollections(), [renamed, second, copy, copy2])
  close()
  await open(button('default', 2))
  await click(get('file-rule-delete'))
  await click(get('file-rule-delete'))
  // A newer list without a storage event must survive a stale undo.
  store(key, [renamed, second], false)
  await click(get('file-rule-undo'))
  assert.equal(feedback(), T.file_rule_changed)
  assert.ok(get('file-rule-undo').hidden)
  assert.deepEqual(await api.fileCollections(), [renamed, second])
  close()
  await open(button('pins'))
  // Removing the underlying group never broadens a saved view.
  await api.replaceFavoritesIfUnchanged(paths, paths, { expected: snapshot.groups, next: [] })
  await tick()
  assert.equal(count('pins'), '0')
  assert.equal(count('recent'), '2')
  assert.deepEqual(results(), [])
  assert.ok(get('favorites-group').innerHTML.includes(T.file_group_missing('all')))
  assert.ok(get('favorites-group-rename').hidden && get('recent-files-clear').hidden)
  await api.replaceFavoritesIfUnchanged(paths, paths, { expected: [], next: snapshot.groups })
  await tick()
  assert.equal(count('pins'), '1')
  assert.deepEqual(results(), [a])
  await api.deleteRecentFile(a)
  await tick()
  assert.equal(count('recent'), '1')
  assert.equal(count('pins'), '1')

  // An edit without a delivered event must still fail the storage comparison.
  begin(true)
  const external = { ...renamed, name: 'External' }
  store(key, [external, second], false)
  await submit('stale')
  assert.equal(feedback(), T.file_rule_changed)
  assert.equal(get('file-rule-current').textContent, external.name)
  assert.deepEqual(await api.fileCollections(), [external, second])
  // A delivered change between clicks must not authorize a stale deletion.
  const remove = get('file-rule-delete')
  await click(remove)
  assert.ok(remove.classList.contains('armed'))
  store(key, [renamed, second])
  await tick()
  assert.equal(get('file-rule-current').textContent, renamed.name)
  await click(remove)
  assert.equal(feedback(), T.file_rule_changed)
  assert.deepEqual(await api.fileCollections(), [renamed, second])
  await click(remove)
  await click(remove)
  assert.equal(feedback(), T.collection_deleted)
  assert.equal(document.activeElement, get('file-rule-save'))
  assert.ok(get('file-rule-actions').hidden)
  assert.deepEqual(await api.fileCollections(), [second])
  await click(get('file-rule-undo'))
  assert.deepEqual(await api.fileCollections(), [renamed, second])
  assert.equal(get('file-rule-current').textContent, renamed.name)
  assert.equal(document.activeElement, get('file-rule-rename'))
  assert.ok(get('file-rule-undo').hidden)
  await click(remove)
  await click(remove)
  assert.deepEqual(await api.fileCollections(), [second])
  assert.deepEqual(await api.favorites({ withGroups: true }), snapshot)
  assert.deepEqual(await api.recentFiles(), history.slice(1))
  close()
  await open(button('pins'))
  change('favorites-group', '')
  assert.deepEqual(results(), [b])
  begin()
  await submit('No group')
  await tick()
  assert.equal((await api.fileCollections())[1].group, '')
  assert.equal(count('pins', 1), '1')
  close()
  await open(button('pins', 1))
  assert.equal(get('favorites-group').value, '')
  assert.deepEqual(results(), [b])
  close()

  // A delivery while the new-name form is open invalidates the original snapshot.
  await open(button('recent'))
  begin()
  const before = await api.fileCollections()
  store(key, [...before, renamed])
  await tick()
  await submit('Do not overwrite')
  assert.equal(feedback(), T.file_rule_changed)
  assert.deepEqual(await api.fileCollections(), [...before, renamed])
  close()

  // A different window can delete and recreate a collection with the same
  // name. Neither the open editor nor an armed delete may target its successor.
  for (const action of ['rename', 'edit', 'delete', 'filter']) {
    const opener = button('pins', 2)
    await open(opener)
    const remove = get('file-rule-delete')
    if (action === 'rename') get('file-rule-rename').focus()
    if (action === 'edit') begin(true)
    if (action === 'delete') {
      remove.focus()
      await click(remove)
      assert.ok(remove.classList.contains('armed'))
    }
    if (action === 'filter') get('file-list-filter').focus()
    const shown = results()
    const replacement = { ...renamed, id: 'replacement-' + action }
    store(key, [...before, replacement])
    await tick()
    assert.equal(feedback(), T.file_rule_changed)
    assert.ok(get('file-rule-actions').hidden && get('file-rule-editor').hidden)
    assert.ok(!remove.classList.contains('armed'))
    assert.equal(document.activeElement, get(action === 'filter' ? 'file-list-filter' : 'file-rule-save'))
    assert.deepEqual(results(), shown)
    assert.deepEqual(await api.fileCollections(), [...before, replacement])
    opener.isConnected = false
    close()
    assert.equal(document.activeElement, collectionsNav)
  }
}

// Requests may finish out of order, even when the same file is still pinned.
let resolveOld
api.fileListMetadata = () => new Promise(resolve => { resolveOld = resolve })
const late = ui.savedFiles.recount()
await tick()
api.fileListMetadata = async () => []
await ui.savedFiles.recount()
assert.equal(count('pins'), '0')
resolveOld(values)
await late
assert.equal(count('pins'), '0')
api.fileListMetadata = async () => values
ui.savedFiles.indexChanged()
await wait(340)
assert.equal(count('pins'), '2')
store(key, [], false)
await ui.savedFiles.refresh()
assert.ok(sidebar.hidden)

// A stale reload cannot resurrect a deleted rule, even if no event arrives
// for a subsequent local write.
const originalRead = api.fileCollections
let release
api.fileCollections = () => new Promise(resolve => { release = resolve })
const delayed = ui.savedFiles.refresh()
api.fileCollections = originalRead
await ui.savedFiles.refresh()
release([rule])
await delayed
assert.deepEqual(ui.savedFiles.rules, [])
const originalWrite = api.replaceFileCollectionsIfUnchanged
api.replaceFileCollectionsIfUnchanged = async (_, rules) => store(key, rules, false)
await ui.savedFiles.replace([], [rule])
assert.deepEqual(ui.savedFiles.rules, [rule])
api.replaceFileCollectionsIfUnchanged = originalWrite
await ui.savedFiles.replace([rule], [])
await tick()
assert.ok(sidebar.hidden)

const sunday = new Date(2026, 2, 8).getTime(), monday = new Date(2026, 2, 9).getTime()
mock.timers.enable({ apis: ['Date', 'setTimeout'], now: sunday })
try {
  store(key, [rule], false)
  api.fileListMetadata = async () => [{ path: a, size: largeBytes, mtime: sunday / 1000 }]
  await ui.savedFiles.refresh()
  assert.equal(count('pins'), '1')
  mock.timers.tick(monday - sunday)
  await tick()
  assert.equal(count('pins'), '0')
  store(key, [], false)
  await ui.savedFiles.refresh()
} finally { mock.timers.reset() }

const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => calls.push([cmd, args]) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-file-rules')
await native.fileCollections()
await native.replaceFileCollectionsIfUnchanged([], [rule])
assert.deepEqual(calls, [['file_collections', undefined], ['replace_file_collections_if_unchanged', { expected: [], next: [rule] }]])
console.log('Saved file collections OK — combined rules, sidebar, restart, conflicts, rollback, counts, midnight, 3 locales and IPC')
