// Run from the repository root with Node.js 22.7+. No app data or network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { previewSearch } from '../app/ui/preview-search.js'
import { externalSearch, keywordRequest } from '../app/ui/search.js'

const store = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
}
globalThis.addEventListener = () => {}
globalThis.setInterval = () => 0 // don't run the preview scanner
Date.now = () => Date.UTC(2026, 11, 27)
const { api } = await import('../app/ui/bridge.js')
const ids = res => res.hits.map(h => h.id)
const find = q => api.search(keywordRequest(q, 80))

// Match the native relevance checks, including an older preferred file.
for (const [query, preferred, other] of [
  ['plan', 'Plan-Q3.pdf', 'Planet-Q3.pdf'],
  ['name:resume', '2026_Résumé.pdf', '2026_presumed.pdf'],
  ['文件名：合同', '合同（草稿）.pdf', '合同书.pdf'],
  ['檔名：預算', '年度【預算】.pdf', '年度預算表.pdf'],
  ['alpha beta', 'alpha-beta.pdf', 'alpha-betamax.pdf'],
  ['beta alpha', 'alpha-beta.pdf', 'alpha-betamax.pdf'],
  ['art', 'cart-art.pdf', 'cartography.pdf'],
  ['"a-a"', 'za-a-a.pdf', 'za-ax.pdf'],
  ['road', 'road.pdf', 'road-map.pdf'],
  ['draft', 'draft-01.pdf', '01-draft.pdf'],
  ['tax form', 'old tax form.pdf', 'tax.pdf'],
]) {
  const { matchFilters, matchText, compare } = previewSearch({ query })
  const files = [other, preferred].map((name, id) => ({ name, id, parent: '/Docs', text: 'form', mtime: 2 - id }))
  assert.ok(files.every(f => matchFilters(f) && matchText(f, true)), query)
  assert.equal(files.sort(compare)[0].name, preferred, query)
}

const stale = { semantic: true, offset: 80, sort: 'largest', kinds: new Set(['image']) }
for (const query of [
  '  名：NZZJ  ', 'laodonghetong', '合同', '工作', 'Re\u0301sume\u0301', 'cafe', 'Q3 subscriptions',
  '類型：文件 副檔名:md', 'kind:pdf in:Downloads <1mb', 'after:2025-01 before:2026 >10mb', 'cloud:dropbox',
]) {
  const main = { ...stale, ...externalSearch({ query }) }
  assert.equal(main.semantic, false)
  const full = await api.search(keywordRequest(main.query, 80, main))
  const quick = await api.search(keywordRequest(query, 8))
  assert.ok(full.total, query)
  assert.deepEqual(ids(quick), ids(full).slice(0, 8), query)
  assert.equal(quick.total, full.total)
  assert.deepEqual(quick.kind_counts, full.kind_counts)
}
assert.equal(externalSearch({ mode: 'ask', query: '  snow ' }).semantic, true)
assert.deepEqual(ids(await find('文件名：nzzj')), ids(await find('檔名:年终总结')))
assert.deepEqual(ids(await find('name:ldht')), ids(await find('name:劳动合同')))
assert.deepEqual(ids(await find('résumé')), ids(await find('RESUME')))
assert.equal((await find('name:Downloads')).total, 0)
assert.equal((await find('\u0301')).total, 0)
assert.equal((await find('name:合同')).hits.every(f => f.name.includes('合同')), true)
assert.equal((await find('name:subscriptions')).total, 0)
const drive = await find('in:"My Drive"')
assert.ok(drive.total && drive.hits.every(f => f.parent.includes('My Drive')))
assert.equal((await find('name:Quarterly >380000')).total, 0)
assert.equal((await find('name:Quarterly >=380000 <=380000')).total, 1)
assert.equal((await find('name:Quarterly before:2026-02-30')).total, 0)
assert.equal((await find('name:Quarterly before:2026 after:2026-01')).total, 1)
assert.equal((await find('name:Quarterly before:2025')).total, 0)
assert.equal((await find('name:Quarterly after:2026 before:2025')).total, 0)
assert.deepEqual(ids(await find('kind:video')), ids(await find('類型：影片')))
assert.deepEqual(ids(await find('类型:视频')), ids(await find('type:video')))
assert.deepEqual(ids(await find('in:Downloads ext:.PDF')), ids(await find('在：Downloads 後綴:pdf')))
const meaning = await api.semantic({ query: 'snow 類型:影片 ext:mov >1gb', limit: 1 })
assert.equal(meaning.hits.length, 1)
assert.ok(meaning.hits[0].size > 1024 ** 3 && meaning.hits[0].ext === 'mov')
assert.deepEqual((await api.semantic({ query: 'snow kind:pdf >10gb' })).hits, [])

assert.equal((await api.snapshot()).config.language, 'en')
await api.setRoots(['/Users/lin/Documents/工作'], true)
await api.setExcluded(['/Users/lin/Documents/工作/Private'])
await api.setExcludedNames(['*.log', 'cache'])
await api.setPaused(true)
await api.setOptions({ theme: 'dark', language: 'zh-TW', contentSearch: false, semantic: false, ocr: false })
const { api: reopened } = await import('../app/ui/bridge.js?reopen')
const snapshot = await reopened.snapshot()
assert.deepEqual(snapshot.config, (await api.snapshot()).config)
assert.equal(snapshot.config.theme, 'dark')
assert.equal(snapshot.config.language, 'zh-TW')
assert.equal(snapshot.hold, 'user')
assert.equal(snapshot.semanticReady, false)
assert.equal((await reopened.search({ query: 'subscriptions' })).total, 0)
assert.deepEqual((await reopened.semantic({ query: 'snow' })).hits, [])
store.set('lumen.preview.theme', 'unknown')
store.set('lumen.language', 'missing')
store.set('lumen.preview.semantic', 'bad')
const { api: damaged } = await import('../app/ui/bridge.js?damaged')
const { config } = await damaged.snapshot()
assert.equal(config.language, 'en')
assert.equal(config.theme, 'auto')
assert.equal(config.semantic, false)
assert.equal(config.content_search, false)
assert.deepEqual(config.roots, snapshot.config.roots)

// Both webviews route through the native bridge without changing the tokens.
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native-search')
const query = '檔名：“年终总结” >=1kb in:"Work papers"'
await native.search(keywordRequest(query, 8))
await native.showInMain(query)
await native.search(keywordRequest(query, 80, externalSearch({ query })))
assert.deepEqual(calls, [
  ['search', { req: { query, kinds: [], sort: 'relevance', limit: 8, offset: 0 } }],
  ['show_in_main', { query }],
  ['search', { req: { query, kinds: [], sort: 'relevance', limit: 80, offset: 0 } }],
])

// The watcher must launch semantic refresh without waiting for content/OCR,
// and the Rust cache must observe a same-count row replacement.
const shell = readFileSync(new URL('../app/src-tauri/src/main.rs', import.meta.url), 'utf8')
const semanticSource = readFileSync(new URL('../crates/lumen-core/src/semantic.rs', import.meta.url), 'utf8')
assert.match(shell, /if left \|\| failed > 0\s*\{[\s\S]*?Job::Content[\s\S]*?\}\s*\/\/ Do not make semantic search wait[\s\S]*?Job::Semantic/)
assert.match(semanticSource, /"PRAGMA data_version"/)
assert.match(semanticSource, /Arc::ptr_eq\(&reader\.identity, &c\.owner\)/)
assert.match(semanticSource, /c\.revision == revision\s+&& c\.data_version == data_version\s+&& c\.content == content/)
assert.match(semanticSource, /SEMANTIC_WEIGHT: f32 = 0\.75/)
assert.match(semanticSource, /KEYWORD_WEIGHT: f32 = 0\.25/)
console.log('Quick/main parity, filters, pinyin, Unicode, meaning search, settings reload and IPC OK')
