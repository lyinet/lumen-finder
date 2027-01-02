// Check the translated Settings controls against the synthetic browser index.
// All changes are confined to this in-memory preview.
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'
import { activeScope, indexScope, scopeChanges, scopeFilter } from '../app/ui/scope-presets.js'

assert.equal(LANG, 'en')
const storage = new Map()
let failWrite = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem(key, value) {
    if (failWrite) throw new Error('synthetic quota')
    storage.set(key, String(value))
  },
}
mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1700000000000 })
const { api } = await import('../app/ui/bridge.js')
const { ui, element } = await import('./file-list-fixture.mjs')
const chrome = element()
document.querySelector = selector => {
  const node = chrome.querySelector(selector)
  node.classList.toggle = () => {}
  return node
}
async function settings() {
  const fields = []
  const add = node => {
    fields.push(node)
    node.replaceWith = next => { fields[fields.indexOf(node)] = next }
  }
  ui.state.view = 'settings'
  await ui.viewSettings({
    dataset: { r: '1' },
    append(node) {
      if (!node.html.includes('class="scroll"')) return
      const form = node.querySelector('.form')
      form.append = form.prepend = form.insertBefore = add
    },
  })
  await settle()
  const field = fields.find(f => f.html.includes('id="scope-title"'))
  const exclusion = fields.find(f => f.html.includes('id="ex-title"'))
  for (const label of [T.scope_presets.title, T.scope_presets.current, T.scope_presets.save,
    T.scope_presets.choose, T.scope_presets.apply, T.scope_presets.reload]) assert.ok(field.html.includes(label))
  return { el: id => field.querySelector('#scope-' + id), exclusion }
}
const config = async () => (await api.snapshot('settings')).config
const initial = await config()
const home = initial.roots[0]
const preview = api.previewScopePreset
let counts
api.previewScopePreset = async (...args) => (counts = await preview(...args))
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  const t = T.scope_presets
  const name = 'Café <A>'
  const { el: first } = await settings()
  assert.equal(first('status').textContent, t.empty)
  assert.equal(first('current').textContent, t.custom)
  assert.ok(first('apply').disabled)
  first('name').value = '  '
  await first('save').onclick()
  assert.equal(first('error').textContent, t.invalid)
  first('name').value = name
  await first('save').onclick()
  assert.equal(first('current').textContent, name)
  assert.equal(first('status').textContent, t.saved)
  assert.ok(first('select').innerHTML.includes('&lt;A&gt;'))
  first('name').value = name.normalize('NFD')
  await first('save').onclick()
  assert.equal(first('error').textContent, t.duplicateName)
  first('name').value = 'Same scope'
  await first('save').onclick()
  assert.equal(first('error').textContent, t.duplicate)
  const [preset] = await api.scopePresets()
  await api.setRoots([home + '/Documents/Lumen'])
  await api.setExcluded([home + '/Documents/Lumen/<Private>'])
  await api.setExcludedNames(['Temp', '*.zip'])
  const pending = await api.previewExclusions([], [{ kind: 'extension', value: 'pdf' }])
  await api.applyExclusions(pending.ticket)
  const before = indexScope(await config())
  const { el, exclusion } = await settings()
  assert.equal(el('current').textContent, t.custom)
  el('select').value = '0'
  await el('select').onchange()
  const diff = el('diff').innerHTML
  for (const label of [T.set_roots, T.set_excl, T.set_skip, T.exclusions.title, T.exclusions.extension, t.add, t.drop]) {
    assert.ok(diff.includes(label), locale + ' missing ' + label)
  }
  assert.ok(diff.includes('&lt;Private&gt;'))
  assert.ok(!diff.includes('undefined'))
  assert.equal(el('status').textContent, t.impact(counts.total.toLocaleString(locale), counts.outside.toLocaleString(locale)))
  assert.deepEqual(indexScope(await config()), before)
  exclusion.querySelector('#ex-input').value = 'draft'
  await el('apply').onclick()
  assert.equal(el('error').textContent, t.draft)
  exclusion.querySelector('#ex-reset').onclick()
  failWrite = true
  await el('apply').onclick()
  assert.equal(el('error').textContent, t.failed)
  assert.deepEqual(indexScope(await config()), before)
  failWrite = false
  await el('apply').onclick()
  await settle()
  assert.equal(el('status').textContent, t.applied)
  assert.equal(el('current').textContent, name)
  assert.deepEqual(indexScope(await config()), preset.scope)
  assert.deepEqual(indexScope((await (await import('../app/ui/bridge.js?scope-' + locale)).api.snapshot('settings')).config), preset.scope)
  el('select').value = '0'
  await el('select').onchange()
  assert.equal(el('status').textContent, t.already)
  assert.ok(el('apply').disabled)
  await el('remove').onclick()
  assert.equal(el('remove').textContent, t.confirm)
  await el('remove').onclick()
  assert.equal(el('current').textContent, t.custom)
  assert.equal(el('status').textContent, t.empty)
  assert.deepEqual(indexScope(await config()), preset.scope)

  // Check a real nonzero estimate and a stale selection after another edit.
  await api.setRoots([home + '/Documents/Lumen'])
  const narrow = { name: 'Narrow', scope: indexScope(await config()) }
  await api.editScopePreset(narrow, false)
  await api.setRoots(initial.roots)
  mock.timers.tick(6800)
  const { el: stale } = await settings()
  stale('select').value = '0'
  await stale('select').onchange()
  assert.ok(counts.total > counts.outside && counts.outside > 0)
  assert.equal(stale('status').textContent, t.impact(counts.total.toLocaleString(locale), counts.outside.toLocaleString(locale)))
  await api.editScopePreset(narrow, true)
  await stale('apply').onclick()
  assert.equal(stale('error').textContent, t.changed)
  assert.ok(stale('apply').disabled && !stale('reload').hidden)
  assert.deepEqual(indexScope(await config()), indexScope(initial))
}
// A directory picker or an older config can keep a trailing slash, repeated
// separators or a current-directory component. No real paths are consulted.
const docs = home + '/Documents'
const samples = docs + '/Lumen'
const spelling = docs + '//./Lumen/'
await api.setRoots([spelling], true)
const variant = { name: 'Samples', scope: indexScope(await config()) }
await api.editScopePreset(variant, false)
await api.setRoots([home], true)
mock.timers.tick(6800)
const matches = () => api.search({ query: 'Lumen-sample', kinds: [], limit: 10, offset: 0 })
assert.equal((await matches()).total, 5)
const impact = await api.previewScopePreset(indexScope(await config()), variant)
assert.equal(impact.total - impact.outside, 5, 'preview must keep the five files under the equivalent root')
await api.applyScopePreset(impact.ticket)
mock.timers.tick(6800)
assert.equal((await matches()).total, 5, 'completed scan must agree with preview')
assert.deepEqual((await config()).roots, [spelling], 'matching must preserve the original stored spelling')
await api.setRoots([samples], true)
assert.equal((await settings()).el('current').textContent, variant.name)
await assert.rejects(api.editScopePreset({ name: 'Alias', scope: indexScope(await config()) }, false), /duplicate_scope/)

const excluded = { ...variant.scope, roots: [docs], excluded_paths: [spelling] }
const canonical = { ...excluded, roots: [docs + '/.'], excluded_paths: [samples] }
assert.deepEqual(scopeChanges(excluded, canonical), [])
assert.equal(activeScope([{ name: 'Excluded', scope: canonical }], excluded)?.name, 'Excluded')
const accepts = scopeFilter(excluded, {}, home)
assert.equal(accepts({ path: samples + '/a.txt' }), false, 'an equivalent excluded folder must still block its files')
assert.equal(accepts({ path: samples + '-old/a.txt' }), true, 'a sibling sharing a prefix is outside the exclusion')
assert.equal(scopeFilter({ ...excluded, roots: ['//./'] }, {}, home)({ path: '/virtual/a.txt' }), true)
assert.throws(() => indexScope({ ...excluded, roots: [docs + '/../Lumen'] }), /invalid_scope_preset/)
assert.equal(scopeChanges(excluded, { ...excluded, excluded_names: ['.git'] })[0].key, 'excluded_names')
mock.timers.reset()
console.log('Scope preset labels OK — real Settings entry, all four lists, localized counts, drafts, failures, conflicts, restart and deletion in 3 locales')
