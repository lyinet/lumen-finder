import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { T, setLanguage } from '../app/ui/i18n.js'
import { groupIssue, editCollectionFields, conditionFilter } from '../app/ui/collection-conditions.js'
import { sameSmartCollections } from '../app/ui/smart-collections.js'
import { smartCollectionExport, parseSmartCollectionImport } from '../app/ui/smart-collection-transfer.js'
import { presetRequest, collectionCards } from '../app/ui/presets.js'
import { keywordRequest } from '../app/ui/search.js'
const mem = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k,v) => mem.set(k,v) }
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const ext = { field:'extension', value:'.TXT' }
const name = { field:'name', value:'sample-a' }
const size = { field:'size', min:'6', max:'6' }
const path = { field:'path', value:'/documents/lumen' }
const date = { field:'modified', min:'2024-02-29', max:'2024-02-29' }
const rule = (mode, ...conditions) => ({ mode, conditions })
const group = rule('and', ext, name, size, path, date)
const matches = conditionFilter(group)
const hit = { name:'Sample-a.txt', ext:'txt', parent:'/Documents/Lumen', size:6, mtime:Date.parse('2024-02-29T23:59:59Z')/1000 }
assert.ok(matches(hit))
for (const change of [{size:7},{name:'b'},{ext:'pdf'},{parent:'/empty'},{mtime:hit.mtime+1}]) assert.ok(!matches({...hit,...change}))
assert.equal(groupIssue(rule('and',{...size, min:'7'})).code, 'reversed')
assert.equal(groupIssue(rule('or',{...date,max:'2023-02-29'})).code, 'badDate')
assert.equal(groupIssue(rule('or',{...size,min:'',max:''})).code, 'badSize')
assert.equal(editCollectionFields({query:'ext:.TXT'}).group.conditions[0].value, '.TXT')
assert.equal(editCollectionFields({query:'old query'}).query, 'old query')
const old = {name:'old',query:'ext:txt',kinds:[],sort:'name'}
const entry = {...old, query:'',group:rule('and', ext, name, size, path)}
assert.equal((await api.search(presetRequest(entry))).total,1)
const either = {...entry,group:rule('or',name,{...name,value:'sample-b'})}
assert.equal((await api.search(keywordRequest('',80,either))).total,2)
assert.deepEqual((await collectionCards(api,[entry,either])).map(c=>c.total),[1,2])
assert.equal(sameSmartCollections([entry],[either]),false)
assert.deepEqual(parseSmartCollectionImport(smartCollectionExport([entry])).collections[0].group,entry.group)
assert.equal(parseSmartCollectionImport(smartCollectionExport([{...old,group:rule('bad',ext)}])).invalid,1)

for (const locale of ['en','zh','zh-TW']) {
  setLanguage(locale)
  ui.state.view = 'fixture'
  ui.presetDialog('collection')
  const modal = fixture.modal, root = modal.querySelector('.condition-editor')
  const el = s => root.querySelector(s)
  assert.equal(root.hidden,false)
  modal.querySelector('#preset-name').value = locale
  const panel = modal.querySelector('.collection-preview')
  const status = panel.querySelector('.preview-status')
  const set = (key,value) => { const node=el(key); node.value=value; node.onchange({}) }
  for (let i=0; i<2; i++) {
    el('[data-add]').onclick()
    assert.ok(status.textContent.includes(T.conditions.invalid))
    set(`[data-field="${i}"]`, 'name')
    set(`[data-part="value-${i}"]`, 'sample-' + 'ab'[i])
  }
  await wait(275)
  assert.equal(status.textContent,T.collection_preview_zero)
  set('[data-mode]','or')
  await wait(275)
  assert.equal(status.textContent,T.collection_preview_count('2'))
  el('[data-add]').onclick()
  set('[data-field="2"]','size')
  set('[data-part="min-2"]','9')
  set('[data-part="max-2"]','2')
  await modal.querySelector('form').onsubmit({preventDefault(){}})
  assert.ok(modal.querySelector('.preset-error').textContent.includes(T.conditions.reversed))
  el('[data-remove="2"]').onclick()
  await modal.querySelector('form').onsubmit({preventDefault(){}})
  assert.equal(fixture.modal,null)
  const saved=(await api.userCollections()).find(c=>c.name===locale)
  assert.deepEqual(saved.group,either.group)
  ui.presetDialog('collection',saved)
  assert.equal(fixture.modal.querySelector('.condition-editor').querySelector('[data-mode]').value,'or')
  fixture.modal.querySelector('[data-a="cancel"]').onclick()
}
// Reopen a real v1 row. The migration stays in the draft until save.
const legacy = {...old, id:'old-ext', semantic:false}
ui.state.userCollections = await api.saveUserCollection(legacy)
ui.presetDialog('collection',legacy)
const dialog = fixture.modal, root = dialog.querySelector('.condition-editor')
assert.match(root.querySelector('[data-conditions]').innerHTML,/value="txt"/)
assert.equal((await api.userCollections()).at(-1).query,'ext:txt')
dialog.querySelector('#preset-name').value = legacy.name
dialog.querySelector('#preset-sort').value = legacy.sort
await dialog.querySelector('form').onsubmit({preventDefault(){}})
const migrated=(await api.userCollections()).at(-1)
assert.equal(migrated.id,legacy.id)
assert.equal(migrated.query,'')
assert.deepEqual(migrated.group,rule('and',{field:'extension',value:'txt'}))
assert.equal((await api.search(presetRequest(migrated))).total,(await api.search(presetRequest(legacy))).total)
console.log('Compound rules OK — five fields, AND/OR, UTC, migration, editor, counts, persistence, JSON and 3 locales')
