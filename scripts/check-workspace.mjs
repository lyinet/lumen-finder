// Virtual settings UI, JSON blobs and in-memory stores only. No system paths.
import assert from 'node:assert/strict'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { workspacePlan, parseWorkspace, exportWorkspace } from '../app/ui/workspace.js'
import { smartCollectionExport } from '../app/ui/smart-collection-transfer.js'

assert.equal(LANG, 'en')
const storage = new Map(), writes = [], events = []
let reject = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: k => storage.get(k) ?? null,
  setItem(k, v) {
    if (reject) throw new Error('synthetic quota failure')
    writes.push(k)
    storage.set(k, String(v))
  },
}
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js')
const { ui, captureFileDownloads } = await import('./file-list-fixture.mjs')
const downloads = captureFileDownloads()
const empty = { collections: [], searches: [], history: [], favorites: [], groups: [] }
const common = { query: 'old', kinds: [], sort: 'recent', semantic: false }
const old = {
  collections:[{...common,id:'old-c',name:'Café'}],
  searches:[{...common,id:'old-s',name:'<Draft>',useCount:2}],
  history:[{...common,name:'Local'}],
  favorites:['/virtual/a'],
  groups:[{name:'Local', paths:['/virtual/a']}],
}
const group = { mode:'or', conditions:[{field:'name',value:'A'}, {field:'size',min:'1',max:''}] }
const incoming = {
  collections:[{...common,query:'',group,id:'private-id',name:'Cafe\u0301'}, {...common,name:'Café (2)'}],
  searches:[{...common,name:'<Draft>',pinned:true,pinOrder:0,lastUsedAt:500,useCount:42}],
  history:[{...common,name:'Remote',pinned:true}, {...common,query:'new',name:'重要',pinned:true}],
  favorites:['/virtual/a','/virtual/b'],
  groups:[{name:'Team',paths:['/virtual/a','/virtual/b']}],
}
const text = exportWorkspace({...incoming,theme:'dark',recent_files:[{path:'/virtual/omit'}]})
assert.doesNotMatch(text,/private-id|lastUsedAt|useCount|theme|recent_files|virtual\/omit/)
assert.throws(()=>parseWorkspace(smartCollectionExport(old.collections)),/workspace_invalid/)
const data = parseWorkspace('\ufeff'+text)
assert.deepEqual(data.collections[0].group, group)
for (const patch of [{version:2},{history:[{...common,name:'\n'}]},{favorites:['../bad']},
  {collections:[{...common,name:'bad',group:{...group,mode:'bad'}}]},
  {searches:[{...common,name:'bad',kinds:['retired']}]},{groups:[{name:'x',paths:['/unknown']}]}]) {
  assert.throws(()=>parseWorkspace(JSON.stringify({...JSON.parse(text), ...patch})), /workspace_invalid/)
}
const skip = workspacePlan(old,data,'skip'), rename = workspacePlan(old,data,'rename')
assert.equal(skip.conflicts.length,2)
assert.deepEqual(skip.next.collections.map(c=>c.name),['Café','Café (2)'])
assert.deepEqual(skip.next.searches,old.searches)
assert.deepEqual(rename.next.collections.map(c=>c.name),['Café','Café (3)','Café (2)'])
assert.equal(rename.next.searches[1].name,'<Draft> (2)')
assert.equal(rename.next.searches[1].pinned,true)
assert.equal(rename.next.history[0].pinned,true)
assert.equal(rename.next.history[0].name,'Local')
assert.equal(rename.next.history[1].name,'重要')
assert.deepEqual(rename.next.groups,[old.groups[0],{name:'Team',paths:['/virtual/b']}])
assert.deepEqual(rename.next.favorites,incoming.favorites)
assert.equal(old.history[0].pinned,undefined)
for (const [key,max] of [['history',20],['searches',1000],['favorites',100]]) {
  const rows=Array.from({length:max},(_,i)=>key==='favorites'?'/virtual/'+i:{...common,id:'id'+i,query:'q'+i,name:'n'+i})
  assert.equal(workspacePlan({...empty,[key]:rows},data,'rename').limit,key)
}
const seed=()=>{
  storage.clear()
  for (const [k,v] of Object.entries({user_collections:old.collections,saved_searches:old.searches,
    search_history:old.history,favorites:{paths:old.favorites,groups:old.groups}})) {
    storage.set('lumen.preview.'+k,JSON.stringify(v))
  }
  writes.length=0
  events.length=0
}
for (const name of ['app://presets','app://favorites','app://search-history']) await api.on(name,()=>events.push(name))
for (const locale of ['en','zh','zh-TW']) {
  storage.clear()
  setLanguage(locale)
  const t = T.workspace
  const root = ui.workspaceField()
  assert.ok(root.html.includes(t.title))
  const el = k=>root.querySelector('#workspace-'+k)
  const status = ()=>el('status').textContent
  const load=async content=>{
    el('file').files = [new Blob([content])]
    await el('file').onchange()
  }
  await el('export').onclick()
  assert.equal(status(),t.empty)
  await load(exportWorkspace(empty))
  assert.equal(status(),t.emptyFile)
  await load('{')
  assert.equal(status(),t.invalid)
  assert.equal(el('apply').disabled,true)
  seed()
  await load(text)
  assert.equal(el('counts').textContent,t.counts(2,1,2,2,1))
  assert.equal(el('conflicts').textContent,t.conflicts(2))
  assert.match(el('list').innerHTML,/&lt;Draft&gt;/)
  assert.equal(writes.length,0)
  el('cancel').onclick()
  assert.ok(el('preview').hidden)
  assert.equal(writes.length,0)
  await load(text)
  await api.setFavorite('/virtual/later',true)
  await el('apply').onclick()
  assert.equal(status(),t.changed)
  assert.deepEqual((await api.workspaceSnapshot()).favorites,['/virtual/later',...old.favorites])
  seed()
  await load(text)
  if (locale !== 'zh') {
    el('strategy').value='rename'
    el('strategy').onchange()
    assert.match(el('list').innerHTML,/Café \(3\)/)
  }
  const original=new Map(storage)
  reject=true
  await el('apply').onclick()
  reject=false
  assert.equal(status(),t.failed)
  assert.deepEqual(storage,original)
  assert.deepEqual(events,[])
  assert.deepEqual(await api.workspaceSnapshot(),old)
  await el('apply').onclick()
  assert.equal(el('apply').disabled,true)
  assert.deepEqual(writes,['lumen.preview.workspace'])
  assert.equal(events.length,4)
  const chosen=locale==='zh'?skip:rename
  assert.equal(status(),t.done(chosen.added,chosen.updated))
  const reopened=(await import('../app/ui/bridge.js?workspace-'+locale)).api
  const snap=await reopened.workspaceSnapshot()
  assert.equal(exportWorkspace(snap),exportWorkspace(chosen.next))
  assert.deepEqual(await reopened.userCollections(),snap.collections)
  assert.deepEqual(await reopened.savedSearches(),snap.searches)
  assert.deepEqual(await reopened.searchHistory(),snap.history)
  assert.deepEqual(await reopened.favorites({withGroups:true}),{paths:snap.favorites,groups:snap.groups})
  await el('export').onclick()
  assert.equal(status(),t.started)
  const download=downloads.downloads.at(-1)
  assert.equal(download.name,'lumen-workspace.json')
  assert.equal(await download.blob.text(),exportWorkspace(snap))
  await reopened.setFavorite('/virtual/another',true)
  await reopened.saveSearchHistory({...common,query:'later'})
  await reopened.saveUserCollection({...common,name:'another'},snap.collections)
  await reopened.saveSavedSearch({...common,name:'more'})
  const changed=await api.workspaceSnapshot()
  assert.equal(changed.collections.length,snap.collections.length+1)
  assert.equal(changed.searches.length,snap.searches.length+1)
  assert.equal(changed.history[0].query,'later')
  assert.equal(changed.favorites[0],'/virtual/another')
}
// The disk write is already final when views are notified. A stale listener
// must not make the caller retry a successful import and duplicate the rows.
seed()
await api.on('app://presets', () => { throw new Error('synthetic detached view') })
await api.importWorkspace(old, rename.next)
assert.equal(writes.length, 1)
assert.equal(events.length, 4)
assert.equal(exportWorkspace(await api.workspaceSnapshot()), exportWorkspace(rename.next))

const calls=[]
window.__TAURI__={core:{invoke:async(...args)=>calls.push(args)},event:{}}
const native=(await import('../app/ui/bridge.js?workspace-native')).api
await native.workspaceSnapshot()
await native.importWorkspace(old,rename.next)
await native.downloadWorkspace(text)
assert.deepEqual(calls,[['workspace_snapshot'],['import_workspace',{expected:old,next:rename.next}],['download_workspace',{json:text}]])
console.log('Workspace OK — UI × 3 locales, old stores, preview, skip/rename, stale state, limits, quota rollback, reload, single edits, JSON and IPC')
