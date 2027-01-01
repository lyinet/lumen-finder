// Virtual pins, a memory-only preview and the real Favorites dialog handlers.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'
import { normalizeFavoriteGroups } from '../app/ui/favorites.js'

assert.equal(LANG, 'en')
const key = 'lumen.preview.favorites', storage = new Map()
const a = '/virtual/z/Notes.pdf', b = '/virtual/a/Notes.pdf', c = '/virtual/Photo.jpg'
const paths = [c, a, b]
let failWrite = false, deliver = false, copied, delayed
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: {
  async writeText(value) { copied = value },
} } })
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => storage.get(k) ?? null,
  setItem(k, value) {
    if (k === key && failWrite) throw new Error('synthetic storage failure')
    storage.set(k, value)
  },
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
await api.on('app://favorites', () => {
  if (delayed) delayed.push(ui.refreshFavorites)
  else if (deliver) return ui.refreshFavorites()
})
api.checkFavoritePaths = async batch => batch.map(p => p === a ? 'missing' : 'present')
const snapshot = () => api.favorites({ withGroups: true })
const click = button => button.onclick({ stopPropagation() {} })
const confirm = async button => { await click(button); await click(button) }
async function open() {
  click(ui.searchHistoryView().querySelector('.favorites-trigger'))
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const list = modal.querySelector('.recent-files-list')
  const group = get('favorites-group'), editor = get('favorites-group-editor')
  const displayed = () => Array.from(list.innerHTML.matchAll(/<code>(.*?)<\/code>/gs), m => m[1])
  return {
    group, editor, list, displayed, status: modal.querySelector('[role="status"]'),
    sort: index => click(modal.querySelectorAll('[data-order]')[index]),
    clear: get('recent-files-clear'), cleanup: get('favorites-cleanup'), undo: get('favorites-undo'),
    rename: get('favorites-group-rename'), remove: get('favorites-group-delete'),
    close: () => click(get('recent-files-close')),
    async copy() {
      copied = null
      await click(get('favorites-copy-markdown'))
      return copied
    },
    filter(value) { group.value = value; group.onchange() },
    search(value) { const field = get('file-list-filter'); field.value = value; field.oninput() },
    escape() { modal.handlers.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} }) },
    save(name, rename = false) {
      click(get(rename ? 'favorites-group-rename' : 'favorites-group-new'))
      assert.equal(editor.hidden, false)
      return this.submit(name)
    },
    submit(name) {
      get('favorites-group-name').value = name
      return editor.onsubmit({ preventDefault() {} })
    },
    async move(path, name) {
      const i = displayed().indexOf(path)
      assert.ok(i >= 0 && list.innerHTML.includes('data-a="group"'))
      const row = { dataset: { i } }
      const picker = { dataset: { a: 'group' }, value: name ? 'g:' + name : '', closest: () => row }
      // A click on the select must not fall through to the unpin action.
      await list.onclick({ target: { closest: () => picker }, detail: 1 })
      assert.ok((await api.favorites()).includes(path))
      await list.onchange({ target: picker })
    },
  }
}

assert.deepEqual(normalizeFavoriteGroups([
  { name: '  A ', paths: [a, a, '/virtual/stale'] }, { name: 'A', paths: [b] },
  null, { name: ' ', paths: [b] }, { name: 'B', paths: [a, c] },
], paths), [{ name: 'A', paths: [a] }, { name: 'B', paths: [c] }])

for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  deliver = locale !== 'en'
  storage.set(key, JSON.stringify(paths)) // Original array, no group fields.
  assert.deepEqual(await snapshot(), { paths, groups: [] })
  let dialog = await open()
  assert.ok(dialog.group.innerHTML.includes(T.favorites_all))
  assert.ok(dialog.group.innerHTML.includes(T.favorites_ungrouped))
  dialog.filter('')
  assert.deepEqual(dialog.displayed(), paths)
  assert.ok(dialog.clear.hidden && dialog.cleanup.hidden && dialog.remove.hidden)
  dialog.escape()
  assert.equal(dialog.group.value, 'all')
  assert.equal(dialog.cleanup.hidden, false)
  await dialog.save('   ')
  assert.equal(dialog.status.textContent, T.favorites_group_invalid)
  dialog.escape()
  assert.ok(dialog.editor.hidden)
  await dialog.save('  Work  ')
  assert.equal(dialog.status.textContent, T.favorites_group_created)
  await dialog.save('Work')
  assert.equal(dialog.status.textContent, T.favorites_group_duplicate)
  dialog.escape()
  await dialog.save('all')
  await dialog.move(a, 'Work')
  assert.ok(dialog.list.innerHTML.includes('value="g:Work" selected'))
  assert.ok(dialog.list.innerHTML.includes('aria-label="' + T.favorites_group_move + ' · ' + a + '"'))
  await dialog.move(c, 'all')
  dialog.filter('g:Work')
  await click(dialog.remove)
  dialog.search('notes')
  assert.ok(!dialog.remove.classList.contains('armed'))
  dialog.escape()
  assert.deepEqual(dialog.displayed(), [a])
  assert.ok(dialog.clear.hidden && dialog.cleanup.hidden && !dialog.rename.hidden)
  dialog.search('Photo')
  assert.deepEqual(dialog.displayed(), [])
  dialog.escape()
  assert.deepEqual(dialog.displayed(), [a])
  await dialog.save('all', true)
  assert.equal(dialog.status.textContent, T.favorites_group_duplicate)
  dialog.escape()
  const name = '試用 & <Notes>'
  await dialog.save(name, true)
  assert.equal(dialog.group.value, 'g:' + name)
  assert.ok(dialog.list.innerHTML.includes('試用 &amp; &lt;Notes&gt;'))
  assert.ok(!dialog.group.innerHTML.includes('<Notes>'))
  assert.deepEqual(dialog.displayed(), [a])
  dialog.close()

  const groups = [{ name, paths: [a] }, { name: 'all', paths: [c] }]
  const { api: restarted } = await import('../app/ui/bridge.js?groups=' + locale)
  assert.deepEqual(await restarted.favorites({ withGroups: true }), { paths, groups })
  assert.deepEqual((await restarted.snapshot()).config.favorite_groups, groups)
  for (const view of ['settings', 'quick']) assert.ok(!('favorite_groups' in (await restarted.snapshot(view)).config))
  dialog = await open()
  dialog.filter('g:all')
  assert.deepEqual(dialog.displayed(), [c])
  await dialog.move(c, name)
  assert.deepEqual(dialog.displayed(), [])
  dialog.filter('g:' + name)
  assert.deepEqual(dialog.displayed(), [c, a])
  await dialog.sort(1)
  assert.deepEqual(dialog.displayed(), [a, c])
  await dialog.sort(0)
  assert.deepEqual(dialog.displayed(), [c, a])
  dialog.search('notes')
  assert.equal(await dialog.copy(), '- [Notes.pdf](file:///virtual/z/Notes.pdf)')
  dialog.escape()
  await dialog.move(c, '')
  dialog.filter('')
  assert.deepEqual(dialog.displayed(), [c, b])
  dialog.search('notes')
  assert.deepEqual(dialog.displayed(), [b])
  assert.equal(await dialog.copy(), '- [Notes.pdf](file:///virtual/a/Notes.pdf)')
  dialog.escape()
  dialog.escape()
  failWrite = true
  await dialog.move(b, name)
  assert.equal(dialog.status.textContent, T.favorites_error)
  failWrite = false
  const before = await snapshot()
  assert.deepEqual(before.groups[0].paths, [a])
  for (const action of [dialog.cleanup, dialog.clear]) {
    assert.equal(action.hidden, false)
    await confirm(action)
    assert.equal(dialog.undo.hidden, false)
    assert.deepEqual((await snapshot()).groups[0].paths, [])
    await click(dialog.undo)
    assert.deepEqual(await snapshot(), before)
  }
  await dialog.move(b, 'all')
  dialog.filter('g:' + name)
  await click(dialog.remove)
  assert.equal(dialog.remove.innerHTML, T.favorites_group_confirm)
  dialog.filter('g:all')
  assert.ok(!dialog.remove.classList.contains('armed'))
  dialog.filter('g:' + name)
  await confirm(dialog.remove)
  assert.equal(dialog.status.textContent, T.favorites_group_deleted)
  assert.equal(document.activeElement, dialog.group)
  assert.equal(dialog.group.value, 'all')
  assert.deepEqual(dialog.displayed(), paths)
  dialog.filter('')
  assert.deepEqual(dialog.displayed(), [c, a])
  assert.deepEqual(await snapshot(), { paths, groups: [{ name: 'all', paths: [b] }] })
  dialog.filter('g:all')
  assert.deepEqual(dialog.displayed(), [b])
  await dialog.move(b, '')
  assert.deepEqual(await snapshot(), { paths, groups: [{ name: 'all', paths: [] }] })
  dialog.close()
}

deliver = false
const old = await snapshot()
const edit = { expected: old.groups, next: [{ name: 'all', paths: [b] }] }
const stale = await open()
await api.replaceFavoritesIfUnchanged(paths, paths, edit)
await stale.move(a, 'all')
assert.equal(stale.status.textContent, T.favorites_changed)
assert.deepEqual(ui.state.favoriteGroups, edit.next)
stale.close()
await assert.rejects(api.clearFavorites(old.groups), /favorites_changed/)
await assert.rejects(api.replaceFavoritesIfUnchanged(paths, paths, {
  expected: edit.next, next: [{ name: 'all', paths: ['/virtual/not-pinned'] }],
}), /invalid_favorite/)
await api.importFavorites([b, '/virtual/new'])
assert.deepEqual((await snapshot()).groups, edit.next)
await api.setFavorite(b, false)
await api.setFavorite(b, true)
assert.deepEqual((await snapshot()).groups, old.groups)

// A successful edit is authoritative even if the follow-up read fails.
const fallback = await open()
const read = api.favorites
api.favorites = async () => { throw new Error('synthetic read failure') }
await fallback.save('Saved')
api.favorites = read
assert.equal(fallback.status.textContent, T.favorites_group_created)
assert.deepEqual(ui.state.favoriteGroups, (await snapshot()).groups)
assert.ok(fallback.group.innerHTML.includes('g:Saved'))
// A remote deletion while editing must not recreate a removed group.
fallback.filter('g:Saved')
await click(fallback.rename)
const current = await snapshot()
await api.replaceFavoritesIfUnchanged(current.paths, current.paths, { expected: current.groups, next: old.groups })
await ui.refreshFavorites()
assert.ok(fallback.editor.hidden)
assert.equal(fallback.group.value, 'all')
assert.equal(fallback.status.textContent, T.favorites_changed)
fallback.close()

// Both notifications read the final snapshot. A still exists by name, but
// it now refers to the former B. Submitting must not start a fresh edit.
const initial = [{ name: 'A', paths: [a] }, { name: 'B', paths: [b] }]
const renamed = [{ name: 'C', paths: [a] }, initial[1]]
const reused = [renamed[0], { name: 'A', paths: [b] }]
async function checkReusedName(action, notified) {
  const label = LANG + ' stale ' + action + (notified ? ' after refresh' : ' before refresh')
  storage.set(key, JSON.stringify({ paths, groups: initial }))
  const dialog = await open()
  dialog.filter('g:A')
  assert.deepEqual(dialog.displayed(), [a])
  const start = () => click(action === 'delete' ? dialog.remove : dialog.rename)
  const submit = () => action === 'delete' ? click(dialog.remove) : dialog.submit('D')
  await start()
  const notifications = []
  delayed = notifications
  await api.replaceFavoritesIfUnchanged(paths, paths, { expected: initial, next: renamed })
  await api.replaceFavoritesIfUnchanged(paths, paths, { expected: renamed, next: reused })
  delayed = null
  assert.equal(notifications.length, 2)
  assert.deepEqual(ui.state.favoriteGroups, initial)
  async function replay() {
    for (const notify of notifications) await notify()
  }
  if (notified) {
    await replay()
    assert.deepEqual(ui.state.favoriteGroups, reused)
  }

  // A known conflict must stop locally. Before delivery the bridge has to
  // reject the stale snapshot, even though the ordered pins still match.
  const replace = api.replaceFavoritesIfUnchanged, attempts = []
  api.replaceFavoritesIfUnchanged = (expected, next, edit) => {
    attempts.push(edit.expected)
    return replace(expected, next, edit)
  }
  try { await submit() } finally { api.replaceFavoritesIfUnchanged = replace }
  assert.deepEqual(await snapshot(), { paths, groups: reused }, label)
  assert.deepEqual(attempts, notified ? [] : [initial], label)
  assert.deepEqual(ui.state.favoriteGroups, reused, label)
  assert.equal(dialog.status.textContent, T.favorites_changed, label)
  assert.equal(dialog.group.value, 'all', label)
  assert.ok(dialog.editor.hidden && !dialog.remove.classList.contains('armed'), label)

  // A fresh operation on the new A survives duplicate, unchanged snapshots.
  dialog.filter('g:A')
  assert.deepEqual(dialog.displayed(), [b])
  await start()
  if (notified) await ui.refreshFavorites()
  else await replay()
  await submit()
  const groups = action === 'delete' ? [reused[0]] : [reused[0], { name: 'D', paths: [b] }]
  assert.deepEqual(await snapshot(), { paths, groups }, label)
  dialog.close()
}

// If the intermediate C/B snapshot arrives, A disappears immediately.
// Invalidating an older cleanup undo must not erase the cancellation notice.
async function checkIntermediateRename(action, submitting) {
  storage.set(key, JSON.stringify({ paths, groups: initial }))
  const dialog = await open()
  await confirm(dialog.cleanup)
  assert.equal(dialog.undo.hidden, false)
  dialog.filter('g:A')
  await click(action === 'delete' ? dialog.remove : dialog.rename)
  const { paths: pins, groups } = await snapshot()
  const next = [{ ...groups[0], name: 'C' }, groups[1]]
  const final = [next[0], { ...groups[1], name: 'A' }]
  const replace = api.replaceFavoritesIfUnchanged
  async function renameBoth() {
    await replace(pins, pins, { expected: groups, next })
    await ui.refreshFavorites()
    await replace(pins, pins, { expected: next, next: final })
    await ui.refreshFavorites()
  }
  if (submitting) {
    // Both changes land between dispatch and the bridge's comparison.
    api.replaceFavoritesIfUnchanged = async (...args) => {
      await renameBoth()
      return replace(...args)
    }
    try {
      if (action === 'delete') await click(dialog.remove)
      else await dialog.submit('D')
    } finally { api.replaceFavoritesIfUnchanged = replace }
  } else await renameBoth()
  assert.deepEqual(await snapshot(), { paths: pins, groups: final })
  assert.ok(dialog.undo.hidden && dialog.editor.hidden && !dialog.remove.classList.contains('armed'))
  assert.equal(dialog.group.value, 'all')
  assert.equal(dialog.status.textContent, T.favorites_changed)
  dialog.close()
}
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  for (const action of ['delete', 'rename']) {
    await checkReusedName(action, true)
    await checkReusedName(action, false)
    await checkIntermediateRename(action, false)
    await checkIntermediateRename(action, true)
  }
}

const calls = []
window.__TAURI__ = { core: { invoke: async (cmd, args) => calls.push([cmd, args]) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?groups=native')
await native.favorites({ withGroups: true })
await native.replaceFavoritesIfUnchanged(paths, paths, edit)
await native.clearFavorites(edit.next)
assert.deepEqual(calls, [
  ['favorite_snapshot', undefined],
  ['replace_favorites_if_unchanged', { expected: paths, paths, groupEdit: edit }],
  ['clear_favorites', { expectedGroups: edit.next }],
])
console.log('Favorite groups OK — legacy data, editing, moves, filters, restart, undo, rollback, conflicts, delayed delete/rename, 3 locales and IPC')
