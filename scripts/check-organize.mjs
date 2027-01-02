import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { mockOrganize } from '../app/ui/organize-preview.js'
import { mockTransfers } from '../app/ui/file-transfer.js'

assert.equal(LANG, 'en')
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
const store = new Map()
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
fixture.ui.state.view = 'fixture'
assert.ok(readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8').includes("$('#organize').onclick = organizeDialog"))
const el = k => fixture.modal.querySelector('#org-' + k)
const xf = k => fixture.modal.querySelector('#xf-' + k)
const click = k => el(k).onclick()
const fill = (key, value) => {
  el(key)[typeof value === 'boolean' ? 'checked' : 'value'] = value
  el(key).oninput()
}
const requests = []
const original = api.organize
api.organize = async req => { requests.push(req); return original(req) }
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  store.clear()
  const t = T.organize_rules
  await fixture.ui.organizeDialog()
  assert.ok(fixture.modal.html.includes(t.title))
  fill('name', 'others')
  fill('target', 'General')
  fill('enabled', false)
  click('add')
  fill('name', '<Text>')
  fill('target', 'Text')
  fill('extensions', '.TXT, md')
  fill('kind', 'document')
  fill('min', '6')
  fill('max', '6')
  fill('since', '2000-01-01')
  fill('until', '2099-12-31')
  fill('pattern', '[')
  fill('regex', true)
  await click('save')
  assert.equal(el('error').textContent, t.patternInvalid)
  fill('pattern', '^lumen-sample-[abc]')
  click('up')
  await click('save')
  assert.equal(el('status').textContent, t.saved)
  click('close')
  await fixture.ui.organizeDialog()
  assert.equal(el('name').value, '<Text>')
  assert.equal(el('until').value, '2099-12-31')
  assert.equal(el('preview').disabled, true)
  await click('source')
  await click('preview')
  assert.ok(el('list').innerHTML.includes('&lt;Text&gt;'))
  assert.ok(el('list').innerHTML.includes(t.unmatched))
  click('edit')
  assert.equal(el('commit').hidden, true)
  const rules = await api.organize({ action: 'load' })
  assert.equal(rules[1].enabled, false)
  const plan = await api.organize({ action: 'preview', rules, source: await api.pickFolder('source') })
  assert.deepEqual(plan.rows.map(r => r.status), ['ready', 'ready', 'ready', 'unmatched', 'unmatched'])
  await click('preview')
  await click('commit')
  assert.deepEqual(Object.keys(requests.at(-1)).sort(), ['action', 'revision'])
  const [batch] = await api.transferLog()
  assert.equal(batch.operation, 'organize')
  assert.deepEqual(batch.rows.map(r => r.to), plan.rows.map(r => r.to))
  const paths = async () => (await api.search({ query: 'Lumen-sample', limit: 100 })).hits.map(f => f.path).sort()
  assert.deepEqual(await paths(), plan.rows.map(r => r.to || r.from).sort())
  click('undo')
  await xf('undo').onclick()
  assert.equal(xf('status').textContent, T.file_transfer.undoMove)
  await xf('undo').onclick()
  assert.deepEqual(await paths(), plan.rows.map(r => r.from).sort())
  xf('close').onclick()
}
const files = ['x', 'y', 'z'].map((name, id) => ({ id, path: '/d/' + name, parent: '/d', name, ext: '', size: 1, mtime: 1 }))
const bytes = new Map(files.map(f => [f.path, f.name]))
const lists = () => ({ conflicts: () => false, follow: () => false })
const transfers = mockTransfers(files, bytes, lists, () => {})
const run = mockOrganize(files, bytes, lists, transfers.recordArchive)
const rules = [{ name: 'any', target: 'out', pattern: '', extensions: '', enabled: true }]
const { revision } = await run({ action: 'preview', source: '/d', rules })
files[1].mtime++
files.push({ path: '/d/out/x' })
bytes.set('/d/out/x', 'keep')
const batch = await run({ action: 'commit', revision })
assert.deepEqual(batch.rows.map(r => r.status), ['conflict', 'changed', 'done'])
assert.equal(bytes.get('/d/out/x'), 'keep')
await assert.rejects(run({ action: 'commit', revision }), e => e === 'staleTransfer')
await transfers.commitTransfer(batch.revision, true)
assert.equal(bytes.get('/d/z'), 'z')
console.log('Smart organize passed · rule order, persistence, preview, safe moves and shared undo · en/zh/zh-TW')
