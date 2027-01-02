// No native bridge or real user files. The dialog runs on the virtual catalog.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { mockRename } from '../app/ui/batch-rename.js'
import { invalidCharacters, nameIssue, renameItems, ruleError } from '../app/ui/rename-rules.js'

assert.equal(LANG, 'en')
const fixed = new Date(2027, 0, 2, 23, 59)
const leap = new Date(2024, 1, 29, 0, 15).getTime() / 1000
const file = (name, id) => ({ id, name, path: '/virtual/' + name, mtime: leap })
const source = ['a.md', 'b.txt', 'MiX.tar.gz', '.draft', '测试_über'].map(file)
const rules = { prefix: 'run-', suffix: '-final', caseMode: 'upper', dateMode: 'today',
  dateFormat: 'compact', numbering: true, start: 7, width: 3 }
const names = (rows, rule) => renameItems(rows, rule, fixed).map(item => item.name)
// Use a local date so the documented compact example survives UTC offsets.
const example = { ...rules, find: 'Memo', replacement: 'draft', dateMode: 'modified' }
const memo = { ...file('Memo_A.txt', 1), mtime: new Date(2026, 2, 5, 0, 5).getTime() / 1000 }
assert.deepEqual(names([memo], example), ['run-DRAFT_A-20260305-007-final.txt'])
assert.deepEqual(names(source, rules), [
  'run-A-20270102-007-final.md', 'run-B-20270102-008-final.txt', 'run-MIX.TAR-20270102-009-final.gz',
  'run-.DRAFT-20270102-010-final', 'run-测试_ÜBER-20270102-011-final',
])
assert.deepEqual(names([file('MiXeD-aa-aa.TXT', 8)], { find: 'aa', replacement: '$&Test',
  caseMode: 'lower', dateMode: 'modified', numbering: true, start: 0, width: 2 }), ['mixed-$&test-$&test-2024-02-29-00.TXT'])
assert.deepEqual(names([file('hELLO wOrld-été.tXt', 5)], { caseMode: 'titleCase' }), ['Hello World-Été.tXt'])
assert.deepEqual(names(source.slice(0, 2), { numbering: true, start: 99, width: 2 }), ['a-99.md', 'b-100.txt'])
for (const bad of [{ width: 0 }, { width: 10 }, { start: '' }, { start: -1 }, { start: '1e2' }, { start: 999999999 }]) {
  assert.equal(ruleError({ ...rules, ...bad }, 2), 'badNumber')
  assert.throws(() => names(source, { ...rules, ...bad }), RangeError)
}
assert.equal(ruleError({ replacement: 'x' }, 1), 'needFind')
assert.equal(invalidCharacters('a/b:cc/\u0007?'), '/ : U+0007 ?')
assert.equal(nameIssue('年'.repeat(85)), '')
assert.equal(nameIssue('年'.repeat(86)), 'tooLong')
assert.equal(nameIssue(names(source.slice(0, 1), { find: 'a' })[0]), 'emptyName')
for (const ch of '/\\:*?"<>|\n\0') assert.equal(nameIssue('a' + ch + 'b'), 'characters')

// Verify duplicate proposals, stale commits, protected bytes, and retrying
// undo when a different file has taken the original name.
const disk = structuredClone(source)
const bytes = new Map(disk.map(f => [f.path, 'bytes-' + f.id]))
const before = new Map(bytes)
const engine = mockRename(disk, bytes)
const proposals = renameItems(source, rules, fixed)
const repeated = await engine.previewRename([proposals[0], { ...proposals[0], name: 'other.md' }])
assert.deepEqual(repeated.statuses, ['conflict', 'conflict'])
const occupied = file(proposals[1].name, 40)
disk.push(occupied)
const preview = await engine.previewRename(proposals)
assert.deepEqual(preview.statuses, ['ready', 'conflict', 'ready', 'ready', 'ready'])
await assert.rejects(engine.commitRename(repeated.revision, false), /stale_rename/)
const late = file(proposals[3].name, 41)
disk.push(late)
const applied = await engine.commitRename(preview.revision, false)
assert.deepEqual(applied.statuses, ['done', 'conflict', 'done', 'conflict', 'done'])
assert.equal(disk[2].name, 'run-MIX.TAR-20270102-009-final.gz')
assert.equal(bytes.get(disk[2].path), 'bytes-2')
disk.push(file(source[2].name, 42))
const partial = await engine.commitRename(preview.revision, true)
assert.deepEqual(partial.statuses, ['restored', 'conflict', 'conflict', 'conflict', 'restored'])
assert.equal(partial.undoable, true)
disk.pop()
assert.equal((await engine.commitRename(preview.revision, true)).undoable, false)
assert.deepEqual(disk.slice(0, source.length), source)
assert.deepEqual(bytes, before)
const caseOnly = await engine.previewRename(renameItems(source.slice(0, 1), { caseMode: 'upper' }))
assert.deepEqual(caseOnly.statuses, ['ready'])
await engine.commitRename(caseOnly.revision, false)
assert.equal(disk[0].name, 'A.md')
await engine.commitRename(caseOnly.revision, true)
assert.deepEqual(disk[0], source[0])

globalThis.window = {}
globalThis.location = { hash: '' }
const store = new Map()
globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { showRenameDialog } = await import('../app/ui/rename-dialog.js')
const search = async query => (await api.search({ query, sort: 'name' })).hits
const originals = await search('Lumen-sample')
assert.equal(originals.length, 5)
const el = key => fixture.modal.querySelector('#rename-' + key)
const localDay = sec => {
  const date = new Date(sec * 1000)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('')
}
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.rename
  let log
  const open = previous => showRenameDialog(originals, previous, () => {}, event => { log = event })
  open()
  for (const key of ['upper', 'lower', 'titleCase', 'numbering', 'start', 'width', 'today', 'modified', 'dateFormat']) {
    assert.ok(fixture.modal.html.includes(t[key]), key)
  }
  assert.equal(el('start').disabled, true)
  el('numbering').checked = true
  el('width').value = '0'
  el('fields').oninput()
  assert.equal(el('status').textContent, t.badNumber)
  assert.equal(el('apply').disabled, true)
  await el('apply').onclick()
  assert.equal(log, undefined)
  for (const [key, value] of Object.entries({ ...rules, find: 'sample', replacement: 'note', dateMode: 'modified' })) {
    if (key !== 'numbering') el(key).value = String(value)
  }
  el('prefix').value = '<bad>'
  el('fields').oninput()
  await wait(215)
  assert.equal(el('apply').disabled, true)
  assert.ok(el('list').innerHTML.includes(t.characters))
  assert.ok(el('list').innerHTML.includes('&lt;bad&gt;'))
  assert.ok(el('list').innerHTML.includes('<bdi>&lt; &gt;</bdi>'))
  el('prefix').value = 'run-'
  el('fields').oninput()
  await wait(215)
  assert.equal(el('status').textContent, t.summary(5, 0))
  const expected = originals.map((f, i) => 'run-LUMEN-NOTE-' + 'ABCDE'[i] + '-' + localDay(f.mtime) + '-' +
    String(7 + i).padStart(3, '0') + '-final.txt')
  for (const name of expected) assert.ok(el('list').innerHTML.includes('<bdi>' + name + '</bdi>'), name)
  assert.deepEqual(await search('Lumen-sample'), originals)
  const apply = el('apply').onclick()
  assert.equal(el('fields').disabled, true)
  await apply
  assert.equal(log.report.undoable, true)
  assert.deepEqual(log.items.map(i => i.name), expected)
  assert.deepEqual((await search('run-LUMEN-NOTE')).map(f => f.name), expected)
  const record = el('record').textContent
  assert.ok(record && !el('record').hidden)
  el('close').onclick()
  open(log)
  assert.equal(el('record').textContent, record)
  assert.equal(el('fields').hidden, true)
  await el('undo').onclick()
  assert.equal(el('status').textContent, t.undone(5, false))
  assert.deepEqual(await search('Lumen-sample'), originals)
  assert.equal((await search('run-LUMEN-NOTE')).length, 0)
  el('close').onclick()
}
console.log('Rename rules OK · five transformations, preview, collisions, partial undo, exact restoration, dialog × 3')
