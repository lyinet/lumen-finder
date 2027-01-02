// Run with Node 24, offline. Only the browser's in-memory search fixtures
// and a recording Tauri substitute are used. No user files are opened.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LANG, translations } from '../app/ui/i18n.js'
import { duplicateCandidates, duplicateGroups, duplicateSummary, keeperPath } from '../app/ui/result-duplicates.js'
import { csvManifest, exportRows, markdownManifest } from '../app/ui/result-selection.js'

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: () => null, setItem: () => {} }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js?result-duplicates')
assert.equal(LANG, 'en')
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
    ['a', 'b'].map(id => ({ ...files[0], path: '/Fixture/' + size + id, size }))),
])
assert.deepEqual([...scope.keys()], paths)
const raw = await api.resultDuplicates([...scope.keys()])
const groups = duplicateGroups(scope, raw)
const members = list => list.map(g => g.files.map(f => f.path))
assert.deepEqual(members(groups), [[paths[0], paths[2]], [paths[1], paths[3]]])
assert.deepEqual(duplicateSummary(groups), { extra: 2, wasted: 12 })
assert.deepEqual(duplicateSummary([]), { extra: 0, wasted: 0 })
assert.deepEqual(members(duplicateGroups(duplicateCandidates(files.slice(0, 3)), raw)), [[paths[0], paths[2]]])
assert.ok(files.every(f => !('duplicateGroup' in f)))
assert.deepEqual(members(duplicateGroups(scope, [...raw, ...raw])), members(groups))
for (const change of [{ id: -1 }, { path: '/Fixture/other' }, { size: 99 }, { mtime: 0 }, { offline: true }, { cloud: true }]) {
  const stale = { ...files[2], ...change }
  assert.deepEqual(duplicateGroups(scope, [{ size: files[0].size, files: [files[0], files[0], stale] }]), [])
}

// Overlapping pages must neither admit the first version by accident nor
// leave the only other member of that size eligible for hashing.
const [a, b, c, d, e] = files
for (const change of [{ id: 42 }, { size: 0 }, { mtime: 2 }, { cloud: true }, { offline: true }]) {
  const conflicts = new Set()
  const candidates = duplicateCandidates([a, c, { ...a, ...change }, a], conflicts)
  assert.equal(candidates.size, 0)
  assert.deepEqual([...conflicts], [a.path])
}
assert.equal(duplicateCandidates([a, { ...c, id: undefined }]).size, 0)
const mutable = { ...a }
const frozenScope = duplicateCandidates([mutable, c])
mutable.mtime++
assert.equal(duplicateGroups(frozenScope, [{ size: a.size, files: [mutable, c] }]).length, 0)

// An ambiguous path is excluded everywhere. Recompute from surviving
// members even when a stale total is supplied by the bridge.
const bucket = (...files) => ({ size: a.size, files, wasted: 999 })
const three = duplicateGroups(scope, [bucket(a, a, b, c), bucket(c, b, a)])
assert.deepEqual(duplicateSummary(three), { extra: 2, wasted: 12 })
assert.equal(three[0].wasted, 12)
for (const replies of [
  [bucket(a, b, c), bucket(c, d, e)],
  [bucket(c, d, e), bucket(a, b, c)],
  [bucket(a, b, c), bucket(c, d, e), bucket(c, e, d)],
]) {
  const conflicts = new Set()
  const clean = duplicateGroups(scope, replies, conflicts)
  assert.deepEqual([...conflicts], [c.path])
  assert.deepEqual(members(clean).flat().sort(), [a.path, b.path, d.path, e.path].sort())
  assert.deepEqual(duplicateSummary(clean), { extra: 2, wasted: 12 })
}
const larger = [a, b, c].map(f => ({ ...f, size: 4096 }))
const mixed = duplicateGroups(duplicateCandidates([...larger, d, e]), [
  { size: 4096, files: larger }, bucket(d, e),
])
assert.deepEqual(duplicateSummary(mixed), { extra: 3, wasted: 8198 })
const oldest = { ...b, mtime: 1 }, latest = { ...c, mtime: 50 }, middle = { ...a, mtime: 2 }
for (const order of [[oldest, latest, middle], [latest, middle, oldest]]) {
  assert.equal(keeperPath(order), a.path)
  assert.equal(keeperPath(order, 'newest'), c.path)
  assert.equal(keeperPath(order, 'oldest'), b.path)
  for (const rule of ['path', 'newest', 'oldest']) {
    assert.equal(keeperPath(order.map(f => ({ ...f, mtime: 10 })), rule), a.path)
  }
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
  assert.ok(t.matches_waste(3, '8 KB').includes('8 KB'))
  assert.ok(t.matches_waste(3, '8 KB').includes('3'))
  assert.ok(t.matches_conflicts(7).includes('7'))
  assert.equal(new Set([t.matches_path, t.matches_newest, t.matches_oldest]).size, 3)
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
const ui = read('app/ui/app.js')
const workbench = ui.slice(ui.indexOf('async function showResultDuplicates()'), ui.indexOf('// ---- recent and frequent'))
assert.deepEqual([...new Set([...workbench.matchAll(/api\.(\w+)/g)].map(match => match[1]))].sort(),
  ['cancelDuplicates', 'resultDuplicates'])
assert.doesNotMatch(workbench, /data-trash|data-rename|bindRows\(/)
assert.match(main, /\n\s+result_duplicates,\n/)
for (const [locale, file] of [['en', 'README.md'], ['zh', 'README.zh-CN.md']]) {
  const docs = read(file)
  for (const key of ['find_duplicates', 'matches_title', 'matches_path', 'matches_newest', 'matches_oldest', 'matches_apply']) {
    assert.ok(docs.includes(translations[locale][key]), `${file} needs ${key}`)
  }
  assert.match(docs, /BLAKE3.*Markdown.*CSV/)
}
console.log('Duplicate workbench OK — virtual content, conflicts, keeper rules, space totals, read-only bridge and three locales')
