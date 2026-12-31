// Run with Node 24, offline. Only the browser's in-memory search fixtures
// and a recording Tauri substitute are used. No user files are opened.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { translations } from '../app/ui/i18n.js'
import { duplicateCandidates, duplicateGroups } from '../app/ui/result-duplicates.js'
import { csvManifest, exportRows, markdownManifest } from '../app/ui/result-selection.js'

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: () => null, setItem: () => {} }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js?result-duplicates')
const page = offset => api.search({ query: 'Lumen-sample', sort: 'name', limit: 2, offset })
const first = await page(0), second = await page(2), last = await page(4)
assert.equal(first.total, 5)
const files = [...first.hits, ...second.hits, ...last.hits]
const paths = files.map(f => f.path)
assert.equal(new Set(files.map(f => f.size)).size, 1)
assert.equal(new Set(paths).size, 5)
assert.deepEqual(await api.resultDuplicates(paths.slice(0, 2)), [], 'same size with different bytes')
assert.deepEqual(await api.resultDuplicates([paths[0], paths[0]]), [], 'repeated path')
const scope = duplicateCandidates([...files, ...first.hits,
  { ...files[0], path: '/Fixture/offline', offline: true },
  { ...files[0], path: '/Fixture/cloud', cloud: true },
  { ...files[0], path: '/Fixture/unique', size: 800 },
  ...[0, -2, null, undefined, Infinity, NaN, 1.2].flatMap(size =>
    ['a', 'b'].map(id => ({ path: '/Fixture/' + size + id, size }))),
])
assert.deepEqual([...scope.keys()], paths)
const raw = await api.resultDuplicates([...scope.keys()])
const groups = duplicateGroups(scope, raw)
const members = list => list.map(g => g.files.map(f => f.path))
assert.deepEqual(members(groups), [[paths[0], paths[2]], [paths[1], paths[3]]])
assert.deepEqual(members(duplicateGroups(duplicateCandidates(files.slice(0, 3)), raw)), [[paths[0], paths[2]]])
assert.ok(files.every(f => !('duplicateGroup' in f)))
assert.deepEqual(members(duplicateGroups(scope, [...raw, ...raw])), members(groups))
for (const change of [{ id: -1 }, { path: '/Fixture/other' }, { size: 99 }, { mtime: 0 }, { offline: true }, { cloud: true }]) {
  const stale = { ...files[2], ...change }
  assert.deepEqual(duplicateGroups(scope, [{ size: files[0].size, files: [files[0], files[0], stale] }]), [])
}
// Even a partial selection retains the original group number. Column names
// are localized, ordinary exports stay unchanged, and escaping is shared.
const hits = groups.flatMap(g => g.files)
const rows = exportRows(hits, new Set([paths[3], paths[2]]))
assert.deepEqual(rows.map(row => [row.group, row.path]), [[1, paths[2]], [2, paths[3]]])
const special = exportRows([{ ...hits[3], name: '=A1|"x"' }], new Set([paths[3]]))
for (const locale of ['en', 'zh', 'zh-TW']) {
  const t = translations[locale], columns = t.export_columns
  assert.ok(t.matches_scope('5', '80').includes('BLAKE3'))
  assert.ok(t.matches_group(2).includes('2'))
  const csv = csvManifest(special, columns), md = markdownManifest(special, columns)
  assert.ok(csv.startsWith(`"${columns.group}","${columns.name}",`))
  assert.ok(csv.includes(`\r\n"2","'=A1|""x""",`))
  assert.ok(md.startsWith(`| ${columns.group} | ${columns.name} |`))
  assert.ok(md.includes('| 2 | =A1\\|"x" |'))
  assert.ok(csvManifest(exportRows(files, new Set(paths)), columns).startsWith(`"${columns.name}",`))
}

// The read-only command never issues a cleanup review or asks for all files.
const calls = []
window.__TAURI__ = { core: { invoke: async (name, args) => { calls.push([name, args]); return raw } }, event: {} }
const native = (await import('../app/ui/bridge.js?record-result-duplicates')).api
assert.deepEqual(await native.resultDuplicates(paths), raw)
assert.deepEqual(calls, [['result_duplicates', { paths }]])
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const main = read('app/src-tauri/src/main.rs')
const command = main.slice(main.indexOf('async fn result_duplicates('), main.indexOf('async fn duplicates('))
assert.match(command, /index\.duplicates_for_paths\(&paths, &cancel\)/)
assert.doesNotMatch(command, /dup_review|cleanup|trash_duplicates/)
assert.match(main, /\n\s+result_duplicates,\n/)
for (const [locale, file] of [['en', 'README.md'], ['zh', 'README.zh-CN.md']]) {
  const docs = read(file)
  assert.ok(docs.includes(translations[locale].find_duplicates))
  assert.match(docs, /BLAKE3.*Markdown.*CSV/)
}
console.log('Search duplicates OK — virtual content, loaded scope, stale paths, read-only bridge and grouped exports in three locales')
