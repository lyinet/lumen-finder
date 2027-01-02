// Only virtual catalog entries, synthetic paths and in-memory history.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { mockRename } from '../app/ui/batch-rename.js'
import { previewRegex, renameItems, ruleError, nameIssue } from '../app/ui/rename-rules.js'

assert.equal(LANG, 'en')
const opened = new Date(2027, 0, 2, 23, 59)
const mtime = new Date(2024, 1, 29, 0, 5).getTime() / 1000
const source = ['Art/Img_12-A.JPG', 'Art/Img_09-b.JPG', '草稿/图{seq}.tar.gz', 'Art/.draft']
  .map((p, id) => ({ id, path: '/virtual/' + p, mtime }))
// Keep the three README examples and the two-file R2 checklist executable.
const art = ['Img_12-A.JPG', 'Img_34-B.JPG'].map((name, id) => ({ id, path: '/Art/' + name, mtime }))
const example = { regex: true, find: '^Img_([0-9]+)-([A-Z])$', replacement: '$2_$1', caseMode: 'lower',
  dateFormat: 'compact', start: 9, width: 2, template: '{parent}_{modified}_{seq}_{name}' }
assert.deepEqual(renameItems(art, example, opened).map(item => item.name),
  ['Art_20240229_09_a_12.JPG', 'Art_20240229_10_b_34.JPG'])
assert.throws(() => renameItems(art, { ...example, replacement: '$3' }, opened), /badCapture/)
const rules = { regex: true, find: '^Img_([0-9]+)-([a-zA-Z])$', replacement: '$2_$1',
  caseMode: 'lower', template: '{parent}_{seq}_{name}_{date}_{modified}', width: 2, start: 9,
  dateFormat: 'compact', numbering: true, dateMode: 'today', prefix: '[', suffix: ']' }
assert.deepEqual(renameItems(source, rules, opened).map(i => i.name), [
  '[Art_09_a_12_20270102_20240229].JPG', '[Art_10_b_09_20270102_20240229].JPG',
  '[草稿_11_图{seq}.tar_20270102_20240229].gz', '[Art_12_.draft_20270102_20240229]',
])
assert.deepEqual(previewRegex(['图12-a3', 'other'], '(\\p{L})([0-9]+)', '$2_$1-$$-$0'),
  ['12_图-$-图12-3_a-$-a3', 'other'])
assert.deepEqual(previewRegex(['x', ''], '^|$', '_'), ['_x_', '_'])
assert.deepEqual(previewRegex(['aaab'], 'a*', '_'), ['_b_'])
assert.deepEqual(previewRegex(['a-b'], '([a-z])(-)?', '$1$2'), ['a-b'])
assert.deepEqual(previewRegex(['a'], 'a', ''), [''])
for (const find of ['[', '(?=a)', '(a)\\1']) assert.throws(() => previewRegex(['a'], find, ''), /badRegex/)
for (const value of ['$', '$x', '$2']) assert.throws(() => previewRegex(['b'], '(a)', value), /badCapture/)
for (const template of ['{oops}', '{{name}', '{seq}}', '  ', '{NAME}']) {
  assert.equal(ruleError({ template }, 1), 'badTemplate')
}
assert.equal(ruleError({ regex: true }, 1), 'needFind')
assert.equal(ruleError({ template: '{seq}', start: 999999999 }, 2), 'badNumber')
assert.equal(ruleError({ template: '{name}', numbering: true, start: '' }, 1), '')
assert.equal(renameItems([{ path: '/a.zip' }], { template: '{parent}-{name}' })[0].issue, 'noParent')
assert.equal(renameItems([{ path: '/a.zip' }], { template: '{modified}-{name}' })[0].issue, 'noDate')
assert.equal(nameIssue(renameItems(source, { template: '{name}'.repeat(32) })[0].name), 'tooLong')
const disk = source.slice(0, 2)
const engine = mockRename(disk, new Map(), () => ({ conflicts: (_, to) => to.endsWith('pinned.JPG') }))
const review = async template => engine.previewRename(renameItems(disk, { template }))
assert.deepEqual((await review('equal')).reasons, { 0: 'duplicateTarget', 1: 'duplicateTarget' })
assert.deepEqual((await review('pinned')).reasons, { 0: 'listConflict', 1: 'listConflict' })
assert.deepEqual((await review('Img_12-A')).reasons, { 1: 'occupied' })
assert.deepEqual((await review('/bad')).statuses, ['invalid', 'invalid'])

globalThis.window = {}
globalThis.location = { hash: '' }
const store = new Map()
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js')
const fixture = await import('./file-list-fixture.mjs')
const { showRenameDialog } = await import('../app/ui/rename-dialog.js')
const search = async query => (await api.search({ query, sort: 'name' })).hits
const originals = await search('Lumen-sample')
assert.equal(originals.length, 5)
const el = id => fixture.modal.querySelector('#rename-' + id)
async function change(key, value) {
  el(key).value = value
  el('fields').oninput()
  assert.equal(el('apply').disabled, true)
  await wait(215)
}
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.rename
  let record
  const open = previous => showRenameDialog(originals.slice(0, 2), previous, () => {}, v => { record = v })
  open()
  for (const key of ['regex', 'template', 'parent', 'date', 'seq', 'modified', 'name']) {
    assert.ok(fixture.modal.html.includes(t[key]), key)
  }
  el('regex').checked = true
  await change('find', '[')
  assert.equal(el('status').textContent, t.badRegex)
  el('find').value = '^Lumen-sample-([a-z])$'
  await change('replacement', '$2')
  assert.equal(el('status').textContent, t.badCapture)
  el('replacement').value = 'work-$1'
  await change('template', '{bad}')
  assert.equal(el('status').textContent, t.badTemplate)
  await change('template', '{parent}-same')
  assert.ok(el('list').innerHTML.includes(t.duplicateTarget))
  await change('template', 'Lumen-sample-c')
  assert.ok(el('list').innerHTML.includes(t.occupied))
  await change('template', '{name}/<bad>')
  assert.ok(el('list').innerHTML.includes(t.characters))
  assert.ok(el('list').innerHTML.includes('&lt;bad&gt;'))
  await el('apply').onclick()
  assert.equal(record, undefined)
  const input = el('template')
  Object.assign(input, { value: 'replace-{seq}-{name}', selectionStart: 0, selectionEnd: 7, maxLength: 255,
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end) } })
  el('caseMode').value = 'upper'
  el('insert-parent').onclick()
  assert.equal(input.value, '{parent}-{seq}-{name}')
  assert.equal(document.activeElement, input)
  assert.equal(el('dateMode').disabled, true)
  assert.equal(el('numbering').disabled, true)
  assert.equal(el('width').disabled, false)
  assert.equal(el('dateFormat').disabled, true)
  await wait(215)
  const expected = ['Lumen-001-WORK-A.txt', 'Lumen-002-WORK-B.txt']
  for (const name of expected) assert.ok(el('list').innerHTML.includes(name))
  assert.equal(el('status').textContent, t.summary(2, 0))
  assert.deepEqual(await search('Lumen-sample'), originals)
  await el('apply').onclick()
  assert.deepEqual(record.report.statuses, ['done', 'done'])
  assert.deepEqual(record.items.map(i => i.name), expected)
  assert.equal((await search('Lumen-sample')).length, 3)
  el('close').onclick()
  open(record)
  await el('undo').onclick()
  assert.deepEqual(record.report.statuses, ['restored', 'restored'])
  assert.deepEqual(await search('Lumen-sample'), originals)
  el('close').onclick()
}

// A late regex result must never replace a newer review in the native slot.
const replace = api.renameRegex
let finish
api.renameRegex = () => new Promise(resolve => { finish = resolve })
showRenameDialog(originals, null, () => {}, () => {})
el('regex').checked = true
await change('find', 'delay')
el('regex').checked = false
await change('find', '')
await change('prefix', 'safe-')
finish(originals.map(() => 'late'))
await wait(5)
assert.ok(el('list').innerHTML.includes('safe-Lumen-sample'))
await el('apply').onclick()
assert.equal(el('status').textContent, T.rename.result(5, 0))
await el('undo').onclick()
assert.deepEqual(await search('Lumen-sample'), originals)
el('close').onclick()
api.renameRegex = replace
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const native = (await import('../app/ui/bridge.js?regex-native')).api
await native.renameRegex(['a'], '(a)', '$1')
assert.deepEqual(calls, [['rename_regex', { stems: ['a'], find: '(a)', replacement: '$1' }]])
console.log('Rename engine OK · regex captures, templates, row reasons, dialog × 3, apply, undo, stale response and IPC')
