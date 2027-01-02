// Synthetic result pages, in-memory local storage and the real preview
// metadata journal. No filesystem or archive operations.
import assert from 'node:assert/strict'
import { LANG, translations } from '../app/ui/i18n.js'
import { mockTransfers } from '../app/ui/file-transfer.js'
import { mockFileTags, taggedPaths } from '../app/ui/file-tags-preview.js'
import { lanes, parseTags, remainingTriageHits, triageColumns, triageStore } from '../app/ui/result-triage.js'

assert.equal(LANG, 'en')
assert.deepEqual(lanes.map(key => translations.en.triage[key]), ['To review', 'Keep', 'Archive', 'Later'])
for (const { triage } of Object.values(translations)) {
  for (const lane of lanes) assert.ok(triage.moved('2', triage[lane]).includes(triage[lane]))
  assert.ok(triage.loaded('3', '11').includes('11'))
}

const values = new Map()
let fail = false
const storage = globalThis.localStorage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => {
    if (fail) throw new Error('quota')
    values.set(key, value)
  },
}
const files = Array.from({ length: 1081 }, (_, id) => ({
  id, name: 'Résumé.txt', path: '/Virtual/' + id + '/Résumé.txt', text: 'sample-' + id, size: 8,
}))
const bytes = new Map(files.map(f => [f.path, f.text]))
const original = structuredClone({ files, bytes })
const [a, b, c, d] = files.map(f => f.path)
const initial = files.slice(0, 80)
const offsets = [], progress = []
const page = async offset => {
  offsets.push(offset)
  return { hits: files.slice(offset, offset + 500), total: files.length }
}
const full = await remainingTriageHits(initial, files.length, page, () => true, n => progress.push(n))
assert.deepEqual(offsets, [80, 580, 1080])
assert.deepEqual(progress, [580, 1080, 1081])
assert.deepEqual(full, files)
assert.equal(initial.length, 80)
for (const result of [
  { total: 1081, hits: [files[0]] }, { total: 1079, hits: [files[81]] }, { total: 1081, hits: [] },
]) {
  await assert.rejects(remainingTriageHits(initial, files.length, () => result, () => true, assert.fail), /changed/)
}
let active = true
assert.equal(await remainingTriageHits(initial, files.length, offset => {
  active = false
  return page(offset)
}, () => active, assert.fail), null)

const history = []
const board = triageStore(storage, history)
assert.equal(board.lane(a), 'review')
assert.equal(board.move([a, a, b], 'keep'), 2)
assert.equal(board.move([c], 'later'), 1)
assert.equal(board.move([d], 'archive'), 1)
assert.equal(board.move([d], 'archive'), 0)
assert.throws(() => board.move([b, 'relative'], 'review'), /invalid/)
assert.throws(() => board.move([b], '__proto__'), /invalid/)
assert.equal(history.length, 3)
const reopened = triageStore(storage, history)
const { columns, paths } = triageColumns([...full, files[1]], reopened, {
  keep: '/1/', archive: 're\u0301sume\u0301', later: 'absent',
})
assert.deepEqual(lanes.map(lane => columns.get(lane).total), [1077, 2, 1, 1])
assert.deepEqual(lanes.map(lane => columns.get(lane).hits.length), [1077, 1, 1, 0])
assert.equal(columns.get('keep').hits[0].path, b)
assert.equal(paths.size, 1081)
assert.equal(reopened.move([a, c, d], 'review'), 3)
assert.equal(reopened.undoKind(new Set([a, d])), undefined)
await assert.rejects(reopened.undo({}, new Set([a, d])), /conflict/)
assert.equal((await reopened.undo({}, paths)).count, 3)
assert.deepEqual([a, b, c, d].map(reopened.lane), ['keep', 'keep', 'later', 'archive'])
assert.ok(![...values.values()].some(text => text.includes('sample-')))
const backup = [...values]
fail = true
assert.throws(() => reopened.move([a, b], 'later'), /quota/)
await assert.rejects(reopened.undo({}, paths), /quota/)
fail = false
assert.deepEqual([...values], backup)
assert.equal(reopened.lane(a), 'keep')
assert.equal(reopened.undoKind(paths), 'move')
const other = triageStore(storage)
other.move([b], 'later')
assert.throws(() => reopened.move([a, b], 'archive'), /conflict/)
assert.equal(triageStore(storage).lane(a), 'keep')
other.move([d], 'keep')
await assert.rejects(reopened.undo({}, paths), /conflict/)
assert.equal(triageStore(storage).lane(d), 'keep')
reopened.move([a], 'later')
assert.equal(triageStore(storage).lane(b), 'later')
for (const raw of ['not JSON', '{}', '[["/bad","deleted"]]', '[["/a","keep"],["/a","later"]]']) {
  assert.throws(() => triageStore({ getItem: () => raw }))
}

// A card already in the destination on a reopened board can have changed
// elsewhere. It is still a batch target, even if the local view would skip it.
{
  let saved = null, writes = 0
  const local = { getItem: () => saved, setItem: (_, value) => { saved = value; writes++ } }
  const actions = []
  triageStore(local, actions).move([a], 'keep')
  const session = triageStore(local, actions)
  const second = triageStore(local)
  second.move([a], 'archive')
  const before = saved
  assert.throws(() => session.move([a, b, a], 'keep'), /conflict/, 'stale destination card must veto the batch')
  assert.throws(() => session.move([a], 'keep'), /conflict/)
  assert.equal(saved, before)
  assert.equal(writes, 2)
  assert.equal(actions.length, 1)
  const fresh = triageStore(local, actions)
  assert.deepEqual([a, b].map(fresh.lane), ['archive', 'review'])
  assert.equal(fresh.move([a], 'archive'), 0)
  assert.equal(writes, 2)
  assert.equal(fresh.move([a, b], 'archive'), 1)
  assert.equal((await fresh.undo({}, new Set([b]))).count, 1)
  assert.deepEqual([a, b].map(fresh.lane), ['archive', 'review'])
}

const transfers = mockTransfers(files, bytes, assert.fail, assert.fail)
const api = { previewMetadata: transfers.previewMetadata, commitMetadata: transfers.commitMetadata, undoMetadata: transfers.undoMetadata }
assert.deepEqual(parseTags(' One, 二，One, ,three '), ['One', '二', 'three'])
for (const text of [',，', 'x'.repeat(65), 'two\nlines']) assert.throws(() => parseTags(text), /invalid/)
const edit = (path, add, remove = [], note) => mockFileTags({ kind: 'edit', paths: [path], add, remove, note })
const annotations = path => mockFileTags({ kind: 'read', paths: [path] })
await edit(a, ['old', 'Test'], [], 'leave intact')
await edit(b, ['existing'])
const previous = [await annotations(a), await annotations(b)]
assert.equal((await reopened.tag(api, [a, a, b], 'Test， Test, Later')).count, 2)
assert.equal((await reopened.tag(api, [a, b], 'Test')).count, 0)
assert.equal(reopened.undoKind(paths), 'tag')
assert.equal(taggedPaths('Test').size, 2)
assert.equal((await annotations(a)).note, 'leave intact')
await edit(b, ['external'])
await assert.rejects(reopened.undo(api, paths), error => error === 'stale')
assert.equal(taggedPaths('Later').size, 2)
assert.equal(reopened.undoKind(paths), 'tag')
await edit(b, [], ['external'])
assert.equal((await reopened.undo(api, paths)).count, 2)
assert.deepEqual([await annotations(a), await annotations(b)], previous)
assert.equal(reopened.undoKind(paths), 'move')
assert.deepEqual({ files, bytes }, original)
console.log('Result triage OK — 1,081 synthetic paths, four lanes, filters, restoration, atomic selection and metadata undo, stale batches, storage failures, unchanged files and bytes')
