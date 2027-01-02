// Synthetic index + real preview bridge. Never touches a real user's storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { previewSubscriptions } from '../app/ui/subscriptions-preview.js'

assert.equal(LANG, 'en')
const memory = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => memory.get(key) ?? null,
  setItem: (key, value) => memory.set(key, value),
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { showSubscriptions, subscriptionsChanged } = await import('../app/ui/subscriptions-dialog.js')
const source = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
assert.ok(source.includes("$('#index-subscriptions').onclick = () => showSubscriptions"))
assert.ok(source.includes('subscriptionsChanged()'))
const el = key => fixture.modal.querySelector('#sub-' + key)
const click = key => el(key).onclick()
const choose = (key, value) => { el(key).value = value; return el(key).onchange() }
const folder = await api.pickFolder()
await showSubscriptions(() => {})
await click('add')
const [sample] = (await api.search({ query: 'Lumen-sample', sort: 'name' })).hits
const plan = await api.previewTransfer([sample], folder, 'copy', 'skip')
await api.commitTransfer(plan.revision, false)
await click('refresh')
assert.equal(el('added').textContent, 'Added 1')
await click('seen')
await api.commitTransfer(plan.revision, true)
await click('refresh')
assert.equal(el('deleted').textContent, 'Deleted 1')
click('close')

for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.subscriptions
  const file = (tail, kind = 'pdf') => ({ path: folder + tail, size: 10, mtime: 20, kind })
  const rows = [file('/keep'), file('/nest/gone', 'image'), file('/x'), file('/nest/y'), file('2/sibling')]
  const reopen = () => { api.indexSubscriptions = previewSubscriptions(lang, () => rows, p => p === folder) }
  reopen()
  await showSubscriptions(() => {})
  assert.ok(fixture.modal.html.includes(t.title))
  assert.equal(el('status').textContent, t.empty)
  await click('add')
  assert.ok(el('seen').disabled)
  await click('add')
  assert.equal(el('error').textContent, t.duplicate)
  click('close')
  rows[2].mtime++
  rows[3].size++
  rows[4].size++
  rows.splice(1, 1)
  rows.push(file('/<new>', 'image'))
  reopen()
  await showSubscriptions(() => {})
  const view = await api.indexSubscriptions({ action: 'view' })
  assert.deepEqual(view.changes.map(c => [c.path.slice(folder.length), c.event, c.before, c.after]).sort(), [
    ['/<new>', 'added', null, 10], ['/nest/gone', 'deleted', 10, null],
    ['/nest/y', 'modified', 10, 11], ['/x', 'modified', 10, 10],
  ])
  assert.ok(el('list').innerHTML.includes('&lt;new&gt;'))
  choose('kind', 'image')
  assert.ok(el('all').textContent.endsWith(' 2'))
  choose('folder', folder + '/nest')
  assert.ok(el('list').innerHTML.includes('/nest/gone'))
  assert.ok(el('all').textContent.endsWith(' 1'))
  click('modified')
  assert.equal(el('list').innerHTML, '')
  rows.push(file('/late'))
  await click('seen')
  assert.equal(el('error').textContent, t.stale)
  await click('refresh')
  subscriptionsChanged()
  assert.ok(el('seen').disabled)
  await click('refresh')
  assert.ok(el('all').textContent.endsWith(' 5'))
  choose('kind', 'pdf')
  await click('seen')
  click('close')
  reopen()
  await showSubscriptions(() => {})
  assert.ok(el('status').textContent.endsWith(t.same))
  rows.push(...Array.from({ length: 51 }, (_, i) => file('/p' + i)))
  await click('refresh')
  click('next')
  assert.equal(el('page').textContent, '51–51 / 51')

  // Another client removes the open subscription. A stale acknowledgement
  // must not advance its replacement, and Refresh must recover in place.
  const peer = previewSubscriptions(lang, () => rows, p => p === folder)
  await peer({ action: 'remove', id: view.id })
  const replacement = await peer({ action: 'add', root: folder })
  rows.push(file('/replacement-only.zip', 'archive'))
  await click('seen')
  assert.equal(el('error').textContent, t.stale)
  assert.ok(el('seen').disabled)
  await click('refresh')
  assert.equal(el('error').textContent, '', 'Refresh must recover from a removed subscription')
  assert.equal(el('scope').value, String(replacement.id))
  assert.equal(el('page').textContent, '1–1 / 1')
  assert.ok(el('list').innerHTML.includes('replacement-only.zip'))
  assert.deepEqual((await peer({ action: 'view' })).changes.map(c => c.path), [folder + '/replacement-only.zip'])

  await peer({ action: 'remove', id: replacement.id })
  await click('refresh')
  assert.equal(el('error').textContent, '')
  assert.equal(el('status').textContent, t.empty)
  assert.ok(el('seen').disabled && el('remove').disabled)
  await click('add')
  click('remove')
  await click('remove')
  assert.equal(el('status').textContent, t.empty)
  click('close')
}
console.log('Change subscriptions OK · default en, 3 locales, local reopen, net diff, drill-down, stale and seen, pagination, remove')
