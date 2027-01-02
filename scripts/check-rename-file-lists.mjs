// Reproduce the interaction through the actual preview bridge. Use only
// synthetic catalog rows and memory storage, including a pinned recent file.
import assert from 'node:assert/strict'
const store = new Map(), events = []
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k,v) }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js')
const { hits: [a,b,c] } = await api.search({ query:'Lumen-sample', sort:'name' })
for (const path of [a.path,a.path,b.path]) await api.open(path)
for (const path of [a.path,b.path]) {
  await api.setRecentFilePinned(path,true)
  await api.setFavorite(path,true)
}
const paths = [b.path,a.path], groups = [{ name:'Review', paths:[a.path,b.path] }]
await api.replaceFavoritesIfUnchanged(paths,paths,{expected:[],next:groups})
await api.saveSearchHistory({ query:'Lumen-sample', kinds:[], sort:'name', semantic:false, pinned:true, name:'Keep query' })
const before = await api.recentFiles(), history = await api.searchHistory()
assert.equal(before[1].openCount,2)
assert.equal(before[1].pinOrder,0)
const favorites = () => api.favorites({withGroups:true})
assert.deepEqual(await favorites(),{paths,groups})
for (const event of ['app://recent-files','app://favorites']) await api.on(event,()=>events.push(event))
const name = 'after-'+a.name, to = a.parent+'/'+name
const preview = await api.previewRename([{...a,name},{...b,name:c.name}])
assert.deepEqual(preview.statuses,['ready','conflict'])
const result = await api.commitRename(preview.revision,false)
assert.deepEqual(result.statuses,['done','conflict'])
const recent = await api.recentFiles(), fav = await favorites()
assert.deepEqual({
  recorded: recent[1].path === to, pinned: recent[1].pinned === true,
  favorite: fav.paths[1] === to, grouped: fav.groups[0].paths[0] === to,
}, { recorded:true,pinned:true,favorite:true,grouped:true })
assert.deepEqual(recent,[before[0],{...before[1],path:to}])
assert.deepEqual(fav,{paths:[b.path,to],groups:[{name:'Review',paths:[to,b.path]}]})
assert.deepEqual(events.sort(),['app://favorites','app://recent-files'])
assert.deepEqual(await api.searchHistory(),history)
assert.deepEqual((await api.commitRename(preview.revision,true)).statuses,['restored','conflict'])
assert.deepEqual(await api.recentFiles(),before)
assert.deepEqual(await favorites(),{paths,groups})
assert.deepEqual(await api.searchHistory(),history)
// The target can be absent on disk but still have a bookmark. Recheck
// after review, including a change imported from another workspace.
const pending = await api.previewRename([{...a,name}])
const snapshot = await api.workspaceSnapshot()
await api.importWorkspace(snapshot,{...snapshot, favorites:[...snapshot.favorites,to]})
assert.deepEqual((await api.commitRename(pending.revision,false)).statuses,['conflict'])
assert.deepEqual((await api.previewRename([{...a,name}])).statuses,['conflict'])
assert.deepEqual(await api.recentFiles(),before)
await api.setFavorite(to,false)
const next = await api.previewRename([{...a,name}])
await api.commitRename(next.revision,false)
assert.deepEqual((await api.workspaceSnapshot()).groups[0].paths,[to,b.path])
// Opening the renamed file increments the same entry. Undo keeps that new
// activity and the original pin rank instead of restoring a stale snapshot.
await api.open(to)
const reopened = (await api.recentFiles())[0]
assert.equal(reopened.openCount,3)
assert.equal(reopened.pinOrder,0)
await api.commitRename(next.revision,true)
assert.deepEqual((await api.recentFiles())[0],{...reopened,path:a.path})
assert.deepEqual(await favorites(),{paths,groups})

// A storage failure after a successful move must not lose the undo action.
const write=localStorage.setItem
localStorage.setItem=()=>{throw new Error('synthetic disk full')}
const blocked=await api.previewRename([{...a,name}])
const warned=await api.commitRename(blocked.revision,false)
assert.equal(warned.listsFailed,true)
assert.equal(warned.undoable,true)
localStorage.setItem=write
assert.deepEqual((await api.commitRename(blocked.revision,true)).statuses,['restored'])
assert.deepEqual(await favorites(),{paths,groups})
assert.equal((await api.recentFiles())[0].pinOrder,0)
console.log('Rename and undo keep recent pins, counts, timestamps, favorites and groups aligned. Conflicts and history unchanged.')
