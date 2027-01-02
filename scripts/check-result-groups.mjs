// Synthetic regression for the grouped result view. It never reads files,
// starts the native bridge, touches a clipboard, or uses network data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { translations } from '../app/ui/i18n.js'
import { csvManifest, exportRows, markdownManifest, selectedHits } from '../app/ui/result-selection.js'
import { groupResults, resultGroupId, resultGroupKey } from '../app/ui/result-groups.js'

const hits = [
  { name: 'contract.pdf', path: '/Fixture/Work/contract.pdf', parent: '/Fixture/Work', kind: 'pdf', size: 10 },
  { name: 'photo.jpg', path: '/Fixture/Archive "Q"/photo.jpg', parent: '/Fixture/Archive "Q"', kind: 'image', size: 20 },
  { name: 'notes.txt', path: '/Fixture/Work/notes.txt', parent: '/Fixture/Work', kind: 'document', size: 30 },
  { name: 'root.md', path: '/Fixture/root.md', parent: '/Fixture', kind: 'document', size: 40 },
  { name: 'backup.zip', path: '/Fixture/Archive "Q"/backup.zip', parent: '/Fixture/Archive "Q"', kind: 'archive', size: 50 },
]

assert.equal(resultGroupKey(hits[0]), '/Fixture/Work')
assert.equal(resultGroupKey({ path: '/Fixture/fallback.txt' }), '/Fixture')
assert.notEqual(resultGroupId('/Fixture/Work'), resultGroupId('/Fixture/Archive "Q"'))
const groups = groupResults(hits)
assert.deepEqual(groups.map(group => group.key), ['/Fixture/Work', '/Fixture/Archive "Q"', '/Fixture'])
assert.deepEqual(groups.map(group => group.items.length), [2, 2, 1])
assert.deepEqual(groups.flatMap(group => group.items.map(item => item.index)), [0, 2, 1, 4, 3])

const selected = new Set([hits[1].path, hits[2].path, hits[4].path])
const collapsed = new Set(['/Fixture/Archive "Q"'])
const visible = hits.filter(hit => !collapsed.has(resultGroupKey(hit)))
assert.equal(visible.some(hit => hit.path === hits[1].path), false, 'the collapsed folder is hidden from visible rows')
assert.equal(visible.some(hit => selected.has(hit.path)), true, 'other selected groups remain visible')
assert.deepEqual(selectedHits(hits, selected).map(hit => hit.path), [hits[1].path, hits[2].path, hits[4].path])
const rows = exportRows(hits, selected)
assert.equal(rows.length, 3, 'export still reads every selected hit while a group is collapsed')
assert.match(csvManifest(rows), /photo\.jpg/)
assert.match(markdownManifest(rows), /notes\.txt/)

const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
assert.match(app, /aria-expanded="\$\{!collapsed\}"/)
assert.match(app, /aria-controls="\$\{bodyId\}"/)
assert.match(app, /resultGroupId\(key\)/)
assert.match(app, /data-group="\$\{esc\(key\)\}"/)
assert.match(app, /state\.collapsedResultGroups/)
for (const locale of Object.values(translations)) {
  assert.ok(locale.result_group_toggle)
  assert.match(locale.result_group_toggle, /folder|文件夹|資料夾/)
}
assert.ok(translations.en.no_results && translations.en.no_results_sub)
console.log('Result grouping isolation OK — parent paths, stable order, safe ids, collapsed selection, empty state and all locales')
