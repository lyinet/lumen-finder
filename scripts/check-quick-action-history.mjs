// Virtual panel, settings and clipboard only.
import assert from 'node:assert/strict'
import { setImmediate as settle, setTimeout as wait } from 'node:timers/promises'
import { T } from '../app/ui/i18n.js'
import { el, q, menu, status, mock, emit, files, key, cmd, active, sizes } from './quick-fixture.mjs'

const actions = () => menu.children.map(child => child.dataset.action)
async function choose(id) {
  if (menu.hidden) cmd('k')
  assert.ok(!menu.hidden)
  for (let i = 0; i < menu.children.length && active() !== id; i++) key('ArrowDown')
  assert.equal(active(), id)
  key('Enter')
  await settle()
}
mock.hits = []
emit('app://query', 'empty')
await settle()
cmd('k')
assert.ok(menu.hidden)
mock.hits = files
emit('app://query', 'pdf')
await settle()
cmd('k')
const initial = ['open', 'reveal', 'copy', 'preview', 'favorite', 'rename']
assert.deepEqual(actions(), initial)
await choose('copy')
cmd('k')
assert.equal(active(), 'copy')
assert.equal(actions().at(-1), 'clear-actions')
mock.actionHistory = ['open', 'copy']
await choose('clear-actions')
assert.equal(status.textContent, T.quick_action_changed)
assert.deepEqual(mock.actionHistory, ['open', 'copy'])
mock.actionFailure = true
await choose('clear-actions')
assert.equal(status.textContent, T.quick_clear_error)
await choose('preview')
assert.equal(status.textContent, T.quick_action_error)
mock.actionFailure = false
await choose('clear-actions')
assert.equal(status.textContent, T.quick_action_cleared)
cmd('k')
assert.deepEqual(actions(), initial)
key('Escape')
mock.fileAction = () => false
key('Enter')
await settle()
assert.equal(status.textContent, T.recent_files_unsaved)
assert.deepEqual(mock.actionHistory, ['open'])
mock.fileAction = null
await choose('clear-actions')
key('ArrowDown', { shiftKey: true })
let paths
mock.favorite = () => { throw new Error('unavailable') }
await choose('favorite')
assert.equal(status.textContent, T.favorites_error)
assert.deepEqual(mock.actionHistory, [])
mock.favorite = items => {
  paths = items
  return { added: 1, skipped: 1, overLimit: 0 }
}
await choose('favorite')
assert.deepEqual(paths, files.slice(0, 2).map(f => f.path))
assert.equal(status.textContent, T.favorites_import_result(1, 1, 0))
let preview
mock.preview = items => {
  preview = items
  return { revision: 1, statuses: ['conflict', 'conflict'] }
}
await choose('rename')
await wait(220)
assert.deepEqual(preview.map(f => f.path), paths)
assert.equal(sizes.at(-1), 600)
assert.ok(el('rename-apply').disabled)
assert.ok(el('rename-list').html.includes(T.rename.conflict))
assert.ok(!el('rename-list').html.includes('<draft>'))
let request
mock.renameRegex = args => {
  request = args
  return ['item-One', 'item-two']
}
el('rename-regex').checked = true
el('rename-find').value = '^(.+)$'
el('rename-replacement').value = 'item-$1'
el('rename-template').value = '{seq}-{parent}-{name}'
el('rename-fields').oninput()
await wait(220)
assert.deepEqual(request, { stems: files.slice(0, 2).map(f => f.name.slice(0, -4)), find: '^(.+)$', replacement: 'item-$1' })
assert.deepEqual(preview.map(f => f.name), ['001-Fixture-item-One.pdf', '002-Fixture-item-two.pdf'])
assert.equal(el('rename-apply').disabled, true)
el('rename-close').onclick()
assert.equal(document.activeElement, q)
cmd('k')
assert.deepEqual(actions().slice(0, 2), ['rename', 'favorite'])
key('Escape')
emit('app://activity', 'cleared')

globalThis.window = {}
const store = new Map()
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
const { api } = await import('../app/ui/bridge.js?quick-history')
assert.deepEqual(await api.quickActions(), [])
store.set('lumen.preview.quick_actions', '["open",null,"future","open","copy"]')
assert.deepEqual(await api.quickActions(), ['open', 'copy'])
await assert.rejects(api.quickActions('unknown'))
for (const id of ['rename', 'reveal', 'rename', 'preview']) await api.quickActions(id)
const { api: restarted } = await import('../app/ui/bridge.js?quick-restart')
const recent = ['preview', 'rename', 'reveal']
assert.deepEqual(await restarted.quickActions(), recent)
assert.deepEqual(await api.quickActions(null, ['open']), recent)
assert.deepEqual(await restarted.quickActions(null, recent), [])
assert.deepEqual(await api.quickActions(), [])
console.log('Quick action history OK — empty, MRU, stale clear, failed writes, favorites, rename conflicts and restart')
