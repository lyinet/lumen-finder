// Offline regression for result selection and manifest formatting.
// All paths and metadata below are fictional. No clipboard, download, file or
// network API is touched by this check.
import assert from 'node:assert/strict'
import { translations } from '../app/ui/i18n.js'
import {
  addRange, csvCell, csvManifest, exportRows, exportTime, markdownCell, markdownManifest,
  selectedHits, selectionKey, togglePath,
} from '../app/ui/result-selection.js'

const hits = [
  { name: 'Quarterly, "Q".pdf', path: '/Fixture/Quarterly, "Q".pdf', size: 2048, mtime: 1735689600 },
  { name: 'notes|draft*.md', path: '/Fixture/notes|draft*.md', size: 7, mtime: 1735689661 },
  { name: 'line\nbreak.md', path: '/Fixture/line\nbreak.md', size: 0, mtime: 1735689722 },
  { name: 'plain.txt', path: '/Fixture/plain.txt', size: 42, mtime: 1735689783 },
]

let selected = new Set()
selected = togglePath(selected, hits[0].path)
assert.deepEqual([...selected], [hits[0].path], 'single selection should contain one path')
selected = addRange(selected, hits, hits[0].path, hits[2].path)
assert.deepEqual([...selected], hits.slice(0, 3).map(hit => hit.path), 'range selection should include earlier and later pages')
selected = togglePath(selected, hits[1].path)
assert.equal(selected.has(hits[1].path), false, 'toggling a selected result should remove it')

const rows = exportRows(hits, selected)
assert.deepEqual(rows.map(row => row.name), [hits[0].name, hits[2].name])
assert.equal(rows[0].modified, '2025-01-01T00:00:00.000Z')
assert.equal(exportRows(hits, new Set()).length, 0, 'empty selection should export no rows')

const labels = { name: 'File name', path: 'Path', size: 'Size (bytes)', modified: 'Modified' }
const csv = csvManifest(rows, labels)
assert.match(csv, /^"File name","Path","Size \(bytes\)","Modified"\r\n/)
assert.match(csv, /"Quarterly, ""Q""\.pdf","\/Fixture\/Quarterly, ""Q""\.pdf","2048","2025-01-01T00:00:00\.000Z"/)
assert.match(csv, /"line\nbreak\.md","\/Fixture\/line\nbreak\.md","0"/)

const markdown = markdownManifest(rows, labels)
assert.match(markdown, /^\| File name \| Path \| Size \(bytes\) \| Modified \|\n\| --- \| --- \| ---: \| --- \|\n/)
assert.ok(markdown.includes('Quarterly, "Q".pdf'))
assert.ok(markdownCell('a|b\\c*d_[x]\nline').includes('a\\|b\\\\c\\*d\\_\\[x\\]'))
assert.ok(markdown.includes('line<br>break.md'))

// Append in a separate step. Overlap and reverse pick order must not affect
// the number of paths copied or the order of manifest rows.
const firstPage = hits.slice(0, 2)
const firstPick = togglePath(new Set(), hits[1].path)
const loaded = [...firstPage, ...hits.slice(1)]
const reverse = addRange(firstPick, loaded, hits[3].path, hits[0].path)
assert.deepEqual([...firstPick], [hits[1].path])
assert.deepEqual(selectedHits(firstPage, firstPick), [hits[1]])
assert.deepEqual(selectedHits(loaded, reverse), hits)
assert.deepEqual(exportRows(loaded, reverse).map(row => row.path), hits.map(hit => hit.path))
assert.equal(reverse.size, 4)
assert.deepEqual(addRange(firstPick, loaded, hits[1].path, '/Missing'), firstPick)
assert.deepEqual(addRange(firstPick, loaded, '/Missing', hits[3].path), new Set([hits[1].path, hits[3].path]))

const criteria = { query: 'fixture', kinds: new Set(['pdf', 'image']), sort: 'name', semantic: false }
const scope = selectionKey(criteria)
assert.equal(scope, selectionKey({ ...criteria, offset: 80, kinds: new Set(['image', 'pdf']) }))
for (const change of [{ query: 'other' }, { kinds: new Set() }, { sort: 'recent' },
  { semantic: true }, { snapshot: { config: { content_search: false } } }]) {
  assert.notEqual(scope, selectionKey({ ...criteria, ...change }))
}

assert.equal(exportTime(0), '1970-01-01T00:00:00.000Z')
assert.equal(exportTime(1735689600000), rows[0].modified)
for (const value of [null, undefined, '', NaN, Infinity, 'no date', 1e20]) assert.equal(exportTime(value), '')
assert.deepEqual(exportRows([{ path: '/Fixture/資料', size: null }], new Set(['/Fixture/資料'])),
  [{ name: '資料', path: '/Fixture/資料', size: '', modified: '' }])
for (const name of ['=1+1', '+42', '-1', '@test', '\t=2', '＝2']) {
  assert.equal(csvCell(name), `"'${name}"`)
}
assert.equal(csvCell('a"b,\r\nc'), '"a""b,\r\nc"')
assert.equal(markdownCell('<a> &amp;\r\nb\rc'), '\\<a\\> &amp;amp;<br>b<br>c')
for (const { export_columns: columns } of Object.values(translations)) {
  const expected = [columns.name, columns.path, columns.size, columns.modified]
  assert.equal(csvManifest([], columns), expected.map(csvCell).join(',') + '\r\n')
  assert.equal(markdownManifest(rows, columns).split('\n')[0], '| ' + expected.join(' | ') + ' |')
}
console.log('Result selection isolation OK — pages, ranges, order, scope, metadata, CSV and Markdown in all three locales')
