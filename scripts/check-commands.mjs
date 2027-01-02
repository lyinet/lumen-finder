// Node 24, synthetic action IDs and saved searches. No user storage.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { actionHistory, commandEntries, currentCommandPreset, matchingCommands } from '../app/ui/commands.js'
import { commandShortcut } from '../app/ui/keyboard.js'
import { LANG, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
for (const modifier of ['metaKey', 'ctrlKey']) {
  const shortcut = { key: 'P', shiftKey: true, [modifier]: true }
  assert.equal(commandShortcut(shortcut), true)
  for (const extra of [{ key: 'k' }, { shiftKey: false }, { ctrlKey: true, metaKey: true },
    { altKey: true }, { defaultPrevented: true }, { isComposing: true }]) {
    assert.equal(commandShortcut({ ...shortcut, ...extra }), false)
  }
}
const actions = [{ id: 'search', title: 'Search' }, { id: 'settings', title: 'Settings' }]
const ids = actions.map(a => a.id)
let stored = 'bad json'
globalThis.localStorage = { getItem: () => stored, setItem: (_, value) => { stored = value } }
assert.equal(actionHistory(ids).last('settings'), 0)
stored = JSON.stringify([['unknown', 11], null, ['settings', -1], ['search', 'bad']])
const history = actionHistory(ids)
assert.equal(history.last('unknown'), 0)
assert.equal(history.last('settings'), 0)
const preset = { id: 'search', name: 'Search', query: 'invoice', kinds: [], sort: 'recent', lastUsedAt: 42 }
const rows = [
  { ...preset, id: 'draft', name: 'Résumé Draft', query: 'Q4 Budget', lastUsedAt: 101 },
  { ...preset, id: 'photo', name: '旅行照片', query: '夏季', lastUsedAt: 200 },
  { ...preset, id: 'travel', name: '暑假旅行', query: 'Archive', lastUsedAt: 999 },
  preset,
]
const before = structuredClone(rows)
const { entries, skipped } = commandEntries(actions, rows, history)
const keys = input => matchingCommands(entries, input).map(row => row.key)
assert.equal(skipped, 0)
assert.deepEqual(keys('   '), ['saved:travel', 'saved:photo', 'saved:draft', 'saved:search', 'action:search', 'action:settings'])
assert.deepEqual(keys('search'), ['saved:search', 'action:search'], 'action and saved IDs are independent')
assert.deepEqual(keys('ＳＴＧＳ'), ['action:settings'])
assert.deepEqual(keys('  re\u0301sume\u0301   bgt '), ['saved:draft'])
assert.deepEqual(keys('旅行'), ['saved:photo', 'saved:travel'], 'prefix beats a more recent substring')
assert.deepEqual(keys('旅片 夏'), ['saved:photo'])
assert.deepEqual(keys('nvc'), ['saved:search'])
assert.deepEqual(keys('zzz'), [])
assert.deepEqual(rows, before)
assert.equal(currentCommandPreset(preset, []), null)
assert.equal(currentCommandPreset(preset, [preset, preset]), null)
assert.equal(currentCommandPreset(preset, [{ ...preset, query: 'changed' }]), null)
const pinned = { ...preset, pinned: true, pinOrder: 1, useCount: 8 }
assert.equal(currentCommandPreset(preset, [pinned]), pinned)
const invalid = commandEntries(actions, [
  preset, pinned, { ...preset, id: 'bad', query: '', kinds: ['invalid'] }, { ...preset, id: '' },
], history)
assert.equal(invalid.skipped, 4)
assert.equal(invalid.entries.length, actions.length)
const damaged = commandEntries(actions, [null, preset], history)
assert.equal(damaged.skipped, 1)
assert.equal(damaged.entries.at(-1).key, 'saved:search')
const edited = structuredClone(preset)
const displayed = commandEntries([], [edited], history).entries[0].preset
edited.kinds.push('image')
assert.equal(currentCommandPreset(displayed, [edited]), null, 'editing a filter cannot rewrite the displayed snapshot')
history.record('unknown')
history.record('settings')
assert.equal(JSON.parse(stored).length, 1)
assert.equal(JSON.parse(stored)[0][0], 'settings')
const restarted = actionHistory(ids)
const recent = commandEntries(actions, rows, restarted)
assert.equal(matchingCommands(recent.entries, '')[0].key, 'action:settings')
assert.equal(matchingCommands(recent.entries, 'Search')[0].key, 'saved:search')
globalThis.localStorage = { getItem() { throw Error() }, setItem() { throw Error() } }
const blocked = actionHistory(ids)
blocked.record('search')
assert.ok(blocked.last('search') > 0)
for (const [locale, labels] of Object.entries(translations)) {
  assert.ok(labels.command_skipped(4).includes('4'))
  assert.ok(labels.command_help.includes('Esc'))
  if (locale === 'zh-TW') continue
  const docs = readFileSync(new URL('../' + (locale === 'en' ? 'README.md' : 'README.zh-CN.md'), import.meta.url), 'utf8')
  for (const term of [labels.command_open, labels.command_title, '⇧⌘P', 'Ctrl+Shift+P']) assert.ok(docs.includes(term), term)
}
console.log('Commands OK — ranking, Unicode, rules, recency, shortcuts, storage fallback and bilingual guides')
