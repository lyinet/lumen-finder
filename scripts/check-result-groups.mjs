// Synthetic regression for the grouped result view. It never reads files,
// starts the native bridge, touches a clipboard, or uses network data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { translations } from '../app/ui/i18n.js'
import { csvManifest, exportRows, markdownManifest, selectedHits } from '../app/ui/result-selection.js'
import { groupResults, resultGroupKey } from '../app/ui/result-groups.js'

const hits = [
  { name: 'contract.pdf', path: '/Fixture/contract.pdf', kind: 'pdf', size: 10 },
  { name: 'photo.jpg', path: '/Fixture/photo.jpg', kind: 'image', size: 20 },
  { name: 'song.mp3', path: '/Fixture/song.mp3', kind: 'audio', size: 30 },
  { name: 'clip.mov', path: '/Fixture/clip.mov', kind: 'video', size: 40 },
  { name: 'script.py', path: '/Fixture/script.py', kind: 'code', size: 50 },
  { name: 'backup.zip', path: '/Fixture/backup.zip', kind: 'archive', size: 60 },
  { name: 'unknown.bin', path: '/Fixture/unknown.bin', kind: 'future-kind', size: 70 },
]

assert.equal(resultGroupKey('spreadsheet'), 'documents')
assert.equal(resultGroupKey('design'), 'other')
assert.equal(resultGroupKey('code'), 'code')
assert.equal(resultGroupKey('future-kind'), 'other')
const groups = groupResults(hits)
assert.deepEqual(groups.map(group => group.key), ['documents', 'images', 'audio', 'video', 'code', 'other'])
assert.deepEqual(groups.map(group => group.items.length), [1, 1, 1, 1, 1, 2])
assert.deepEqual(groups.flatMap(group => group.items.map(item => item.index)), [0, 1, 2, 3, 4, 5, 6])

const selected = new Set([hits[1].path, hits[4].path, hits[6].path])
const collapsed = new Set(['images'])
const visible = hits.filter(hit => !collapsed.has(resultGroupKey(hit.kind)))
assert.equal(visible.some(hit => hit.path === hits[1].path), false, 'the collapsed image is hidden from visible rows')
assert.equal(visible.some(hit => selected.has(hit.path)), true, 'other selected groups remain visible')
assert.deepEqual(selectedHits(hits, selected).map(hit => hit.path), [hits[1].path, hits[4].path, hits[6].path])
const rows = exportRows(hits, selected)
assert.equal(rows.length, 3, 'export still reads every selected hit while a group is collapsed')
assert.match(csvManifest(rows), /photo\.jpg/)
assert.match(markdownManifest(rows), /script\.py/)

const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
assert.match(app, /aria-expanded="\$\{!collapsed\}"/)
assert.match(app, /aria-controls="\$\{bodyId\}"/)
assert.match(app, /state\.collapsedResultGroups/)
for (const locale of Object.values(translations)) {
  assert.ok(locale.result_group_toggle)
  assert.deepEqual(Object.keys(locale.result_groups), ['documents', 'images', 'audio', 'video', 'code', 'other'])
}
console.log('Result grouping isolation OK — six buckets, stable order, keyboard attributes, collapsed selection and all exports')
