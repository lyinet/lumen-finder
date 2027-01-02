// Search result actions, the real ZIP dialog, a virtual destination and mocked IPC.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { mockZip } from '../app/ui/zip-preview.js'

assert.equal(LANG, 'en')
const store = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const source = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
assert.ok(source.includes("$('#browse-zip').onclick = () => zipDialog()"))
assert.ok(source.includes('data-a="zip"'))
const el = key => fixture.modal.querySelector('#zip-' + key)
const click = key => el(key).onclick()
const filter = value => { el('search').value = value; el('search').oninput() }
const extract = index => el('rows').onclick({ target: { closest: () => ({ dataset: { zip: String(index) }, focus() {} }) } })
const original = api.browseZip, pick = api.pickFolder
const directory = await pick()
const zip = (await api.search({ query: 'ext:zip', sort: 'name', limit: 80 })).hits.find(f => !f.offline && !f.cloud)
assert.ok(zip?.path.endsWith('.zip'))
const { id, path } = zip
ui.state.hits = [zip]
ui.state.selectedPaths = new Set([path, '/virtual/two.zip'])
assert.equal(ui.selectedZipPath(), null)
ui.state.selectedPaths = new Set(['/virtual/not.zip.txt'])
assert.equal(ui.selectedZipPath(), null)
ui.state.selectedPaths = new Set([path])
assert.equal(ui.selectedZipPath(), path)
await ui.zipDialog()
filter('readME')
assert.ok(el('rows').innerHTML.includes('docs/Readme.txt'))
await extract(1)
assert.ok(el('status').textContent.includes(directory + '/Readme.txt'))
const found = await api.search({ query: 'Readme', sort: 'name', limit: 200 }, 'all', directory)
assert.equal(found.hits.filter(f => f.path === directory + '/Readme.txt').length, 1)
await extract(1)
assert.equal(el('error').textContent, T.zip_browser.exists)
click('close')

for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  const t = T.zip_browser
  const files = [structuredClone(zip)], calls = []
  const run = mockZip(files, new Map(), directory, () => {})
  api.browseZip = async request => { calls.push(request); return run(request) }
  await ui.act('zip', path)
  assert.deepEqual(calls[0], { id, path })
  assert.ok(fixture.modal.html.includes(t.ratio))
  assert.ok(el('rows').innerHTML.includes('12 B') && el('rows').innerHTML.includes('2×'))
  assert.ok(el('rows').innerHTML.includes(t.unsafe) && el('rows').innerHTML.includes(t.limit))
  assert.ok(!el('rows').innerHTML.includes('data-zip="3"'))
  assert.equal(el('page').textContent, '1 / 2')
  click('next')
  assert.equal(el('page').textContent, '2 / 2')
  assert.equal((el('rows').innerHTML.match(/data-zip=/g) || []).length, 3)
  filter('No-Match')
  assert.equal(el('count').textContent, t.noMatches)
  assert.equal(el('rows').innerHTML, '')
  filter('资料')
  assert.equal(el('count').textContent, t.count('1', '53'))
  assert.ok(el('rows').innerHTML.includes('data-zip="2"'))
  api.pickFolder = async () => null
  await extract(2)
  assert.equal(calls.length, 1)
  api.pickFolder = pick
  await extract(2)
  assert.equal(calls[1].extract.index, 2)
  assert.equal(calls[1].extract.directory, directory)
  assert.equal(el('status').textContent, t.saved(directory + '/资料.txt'))
  await extract(2)
  assert.equal(el('error').textContent, t.exists)
  assert.equal(files.length, 2)
  filter('Note-48')
  assert.ok(el('rows').innerHTML.includes('data-zip="52"'))
  files[0].mtime++
  await extract(52)
  assert.equal(el('error').textContent, t.changed)
  assert.equal(files.length, 2)
  click('close')
  api.browseZip = async () => { throw 'invalid' }
  await ui.zipDialog()
  assert.equal(el('error').textContent, t.invalid)
  click('close')
  api.browseZip = async () => ({ revision: 'fixture', entries: [{ name: '<file>&.txt', size: 0, compressed: 0 }] })
  await ui.zipDialog()
  assert.ok(el('rows').innerHTML.includes('&lt;file&gt;&amp;.txt'))
  assert.doesNotMatch(el('rows').innerHTML, /NaN|Infinity/)
  click('close')
  api.browseZip = async () => ({ revision: 'fixture', entries: [] })
  await ui.zipDialog()
  assert.equal(el('count').textContent, t.empty)
  click('close')
}
api.browseZip = original
const ipc = []
window.__TAURI__ = { core: { invoke: async (...args) => ipc.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-zip')
const requests = [{ id, path }, { id, path, extract: { revision: 'fixture', index: 2, directory } }]
for (const request of requests) await native.browseZip(request)
assert.deepEqual(ipc, requests.map(request => ['browse_zip', { request }]))
console.log('ZIP OK — en/zh/zh-TW, toolbar, menu, paging, name filtering, ratios, picker cancel, extraction, conflict, stale, IPC')
