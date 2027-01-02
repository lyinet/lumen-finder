// Real collection views, controls, storage and events. Only synthetic rules,
// empty search results, a memory-backed store and an isolated DOM.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { mock } from 'node:test'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'
import { duplicateSmartCollection, smartCollectionName } from '../app/ui/smart-collections.js'

assert.equal(LANG, 'en')
const storageKey = 'lumen.preview.user_collections'
let bytes = '[]', fail = false, writes = 0
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => key === storageKey ? bytes : null,
  setItem(key, value) {
    assert.equal(key, storageKey)
    if (fail) throw new Error('synthetic write failure')
    bytes = String(value)
    writes++
  },
}
const { api } = await import('../app/ui/bridge.js')
const { api: peer } = await import('../app/ui/bridge.js?management-peer')
const fixture = await import('./file-list-fixture.mjs')
const { element, ui } = fixture, { state } = ui
api.search = async () => ({ hits: [], total: 0 })
api.collections = async () => []
api.collectionSummaries = async () => []

// Keep the real render() path. Replacing the view disconnects its controls.
function container(html = '') {
  const node = element(html)
  node.children = []
  node.append = (...items) => node.children.push(...items)
  node.isConnected = true
  return node
}
const view = container()
Object.defineProperty(view, 'innerHTML', { set() {
  for (const node of view.children) {
    node.isConnected = false
    for (const child of node.children) child.isConnected = false
  }
  view.children = []
} })
document.createElement = () => ({ set innerHTML(html) {
  this.content = { firstElementChild: container(html) }
} })
const scroll = () => view.children.at(-1)
const get = id => {
  const node = [...view.children, ...(scroll()?.children || [])].find(n => n.html.includes(`id="${id}"`))
  return node?.querySelector('#' + id)
}
document.querySelector = key => key === '#view' ? view : get(key.slice(1)) ?? null
const click = async button => {
  assert.ok(button && !button.disabled && button.onclick)
  button.focus()
  await button.onclick({ stopPropagation() {} })
  await settle()
}
const field = id => fixture.modal.querySelector('#preset-' + id)
const save = async name => {
  field('name').value = name
  await fixture.modal.querySelector('form').onsubmit({ preventDefault() {} })
  await settle()
}
const error = () => fixture.modal.querySelector('.preset-error').textContent
const show = async (rows, id) => {
  bytes = JSON.stringify(rows)
  state.userCollections = await api.userCollections()
  Object.assign(state, { view: 'collections', ready: true, customCollection: id, collection: null })
  view.innerHTML = ''
  await ui.viewCollections(view)
}
const rule = (id, name) => ({ id, name, query: 'invoice', kinds: ['image', 'pdf'], sort: 'oldest', semantic: false })
const source = rule('b', 'Café <B>'), first = rule('a', 'First'), last = rule('c', 'Last')
const original = [first, source, last]
const long = rule('long', '📂'.repeat(120))
const copy = duplicateSmartCollection([long], long, 'copy')
assert.equal([...copy.name].length, 120)
assert.ok(copy.name.endsWith(' copy'))
assert.notEqual(copy.id, long.id)
copy.kinds.pop()
assert.deepEqual(long.kinds, ['image', 'pdf'])
assert.throws(() => duplicateSmartCollection([first], long, 'copy'), /user_collections_changed/)
assert.throws(() => smartCollectionName(original, 'X'.repeat(121)), /invalid_collection_name/)
assert.throws(() => smartCollectionName(original, ' Cafe\u0301 <B> '), /duplicate_collection/)

mock.timers.enable({ apis: ['setTimeout'] })
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  const suffix = T.collection_copy_suffix
  const reserved = rule('reserved', `Cafe\u0301 <B> ${suffix}`)
  const rows = [...original, reserved]
  await show(rows, source.id)
  assert.ok(scroll().querySelector('#list').innerHTML.includes(T.collection_empty_title))
  for (const label of [T.collection_duplicate, T.collection_rename, T.collection_delete]) {
    assert.ok(view.children[0].html.includes(label))
  }
  const button = get('duplicate-collection')
  const before = writes
  const pending = click(button)
  assert.equal(button.disabled, true)
  await button.onclick()
  await pending
  assert.equal(writes, before + 2, 'one rule write and one baseline when its detail opens')
  const duplicate = state.userCollections.at(-1)
  assert.deepEqual(await peer.collectionHistory(duplicate.id, duplicate), { revision: 1, latest: null })
  assert.equal(writes, before + 2, 'history read must not write')
  assert.deepEqual(duplicate, { ...source, id: duplicate.id, name: `${source.name} ${suffix} 2` })
  assert.equal(new Set(state.userCollections.map(c => c.id)).size, 5)
  assert.equal(state.customCollection, duplicate.id)
  assert.equal(ui.notices.at(-1), T.collection_duplicated(duplicate.name))
  assert.notEqual(state.userCollections[1].kinds, duplicate.kinds)
  assert.ok(view.children[0].html.includes('Café &lt;B&gt;'))
  await click(get('rename-collection'))
  assert.ok(!fixture.modal.html.includes('id="preset-query"'))
  await save(' \t ')
  assert.equal(error(), T.preset_name_required)
  await save(' Cafe\u0301 <B> ')
  assert.equal(error(), T.collection_name_taken)
  assert.equal(document.activeElement, field('name'))
  assert.equal(writes, before + 2, 'one rule write and one baseline when its detail opens')
  fail = true
  await save('Renamed')
  assert.equal(error(), T.action_error)
  assert.deepEqual(await api.userCollections(), [...rows, duplicate])
  fail = false
  await save('  Renamed  ')
  assert.equal(fixture.modal, null)
  assert.deepEqual(await peer.userCollections(), [...rows, { ...duplicate, name: 'Renamed' }])
  assert.equal(state.customCollection, duplicate.id)
  await click(get('edit-collection'))
  field('query').value = 'modified'
  field('sort').value = 'largest'
  await save('First')
  assert.equal(error(), T.collection_name_taken)
  await save('Renamed')
  assert.equal(state.userCollections.at(-1).query, 'modified')
  assert.deepEqual(state.userCollections[1], source)

  await show(original, source.id)
  const remove = get('delete-collection')
  await click(remove)
  assert.deepEqual(await api.userCollections(), original)
  assert.ok(remove.classList.contains('armed'))
  await click(remove)
  assert.deepEqual(await peer.userCollections(), [first, last])
  assert.equal(state.customCollection, null)
  const undo = get('collection-undo')
  assert.ok(scroll().children.some(row => row.html.includes(T.collection_undo) && row.html.includes('&lt;B&gt;')))
  fail = true
  await click(undo)
  assert.equal(ui.notices.at(-1), T.action_error)
  assert.deepEqual(await api.userCollections(), [first, last])
  fail = false
  await click(undo)
  assert.equal(ui.notices.at(-1), T.collection_restored)
  assert.deepEqual(await peer.userCollections(), original)
  assert.deepEqual(state.userCollections, original)
  assert.equal(get('collection-undo'), undefined)
  const cards = scroll().children.find(node => node.html.includes('custom-cols'))
  assert.equal(cards.children.length, 3)
  assert.ok(cards.children[1].html.includes('Café &lt;B&gt;'))

  // The existing editor delete button must also offer undo for the last rule.
  await show([source], source.id)
  await click(get('edit-collection'))
  const del = fixture.modal.querySelector('[data-a="delete"]')
  await click(del)
  await click(del)
  assert.equal(fixture.modal, null)
  assert.deepEqual(await api.userCollections(), [])
  assert.ok(scroll().children.some(row => row.html.includes(T.collection_custom_empty)))
  await click(get('collection-undo'))
  assert.deepEqual(await api.userCollections(), [source])
}

// No storage event is delivered between the stale view and these writes.
await show(original, source.id)
await click(get('rename-collection'))
const changed = await peer.saveUserCollection({ ...source, query: 'new rule' })
await save('Stale rename')
assert.equal(error(), T.file_rule_changed)
assert.deepEqual(state.userCollections, changed)
await click(fixture.modal.querySelector('[data-a="cancel"]'))
const del = get('delete-collection')
await click(del)
await click(del)
const external = await peer.saveUserCollection({ ...source, name: 'Replacement' })
await click(get('collection-undo'))
assert.equal(ui.notices.at(-1), T.file_rule_changed)
assert.deepEqual(await api.userCollections(), external)
assert.deepEqual(state.userCollections, external)
assert.equal(get('collection-undo'), undefined)
await assert.rejects(api.saveUserCollection({ ...first, name: ' Last ' }), /duplicate_collection/)
await assert.rejects(api.saveUserCollection(rule('new', 'New'), external, 99), /user_collections_changed/)
await assert.rejects(api.deleteUserCollection(source.id, original), /user_collections_changed/)
assert.deepEqual(await api.userCollections(), external)
mock.timers.reset()

// Native bridge carries both the comparison snapshot and original position.
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?management-native')
await native.deleteUserCollection(source.id, original)
await native.saveUserCollection(source, [first, last], 1)
assert.deepEqual(calls, [
  ['delete_user_collection', { id: source.id, expected: original }],
  ['save_user_collection', { collection: source, expected: [first, last], insertAt: 1 }],
])
console.log('Smart collection management OK — duplicate, Unicode names, edits, confirmation, undo, order, empty states, conflicts, retry, 3 locales and IPC')
