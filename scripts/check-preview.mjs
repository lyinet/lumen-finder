// Exercise preview text and keyboard contracts without a DOM or a macOS build.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { highlight, termsForHighlight, textSnippet } from '../app/ui/common.js'
import { keyboardAction } from '../app/ui/keyboard.js'

const storage = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
globalThis.addEventListener = () => {}

const { api } = await import('../app/ui/bridge.js?preview')

assert.deepEqual(termsForHighlight('name:"季度 报告" kind:pdf'), ['季度 报告'])
assert.deepEqual(termsForHighlight('"http://example.com" kind:pdf'), ['http://example.com'])
assert.equal(highlight('<房屋合同>', ['合同']), '&lt;房屋<mark>合同</mark>&gt;')
assert.match(highlight('链接 http://example.com', termsForHighlight('"http://example.com"')), /<mark>http:\/\/example\.com<\/mark>/)
assert.equal(highlight('Résumé 💡', ['resume']), '<mark>Résumé</mark> 💡')
assert.equal(textSnippet('e\u0301', ['é'], 0, 0), 'e\u0301')

const body = '前置说明😀'.repeat(12) + '房屋租赁合同，承租方签字。' + '后置说明'.repeat(12)
const snippet = textSnippet(body, ['承租方'], 4, 4)
assert.match(snippet, /承租方/)
assert.match(highlight(snippet, ['承租方']), /<mark>承租方<\/mark>/)
for (let i = 0; i < snippet.length; i++) {
  const code = snippet.charCodeAt(i)
  if (code >= 0xd800 && code <= 0xdbff) {
    assert.ok(snippet.charCodeAt(++i) >= 0xdc00 && snippet.charCodeAt(i) <= 0xdfff, 'snippet split a surrogate pair')
  } else assert.ok(code < 0xdc00 || code > 0xdfff, 'snippet contains a lone low surrogate')
}

const result = await api.search({ query: '承租方', limit: 20 })
const chinese = result.hits.find(file => file.name === 'Scan_20250312.pdf')
assert.ok(chinese?.snippet, 'Chinese content hit must carry a snippet')
assert.match(highlight(chinese.snippet, termsForHighlight('承租方')), /<mark>承租方<\/mark>/)
assert.equal(chinese.ocr, true)

const offline = (await api.search({ query: '北海道旅行 原片', limit: 20 })).hits.find(file => file.offline)
assert.ok(offline, 'mock index must expose an offline preview fixture')
await assert.rejects(api.quickLook(offline.path), /offline/)
for (const kind of ['image', 'audio', 'document', 'pdf']) {
  const file = (await api.recent(10000)).find(item => item.kind === kind && !item.offline)
  assert.ok(file, `mock index must expose an online ${kind} fixture`)
  await api.quickLook(file.path)
}

assert.equal(keyboardAction({ key: ' ' }, { hasSelection: true, quick: false }), 'preview')
assert.equal(keyboardAction({ key: ' ' }, { hasSelection: true, quick: true }), 'preview')
assert.equal(keyboardAction({ key: ' ' }, { hasSelection: true, hasQuery: true, targetIsSearch: true, cursorAtStart: false }), null)

const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
const quick = readFileSync(new URL('../app/ui/quick.js', import.meta.url), 'utf8')
const native = readFileSync(new URL('../app/src-tauri/src/main.rs', import.meta.url), 'utf8')
assert.match(app, /api\.quickLook\(path\)/)
assert.match(quick, /api\.quickLook\(f\.path\)/)
assert.match(app, /what === 'ql' \? T\.offline_preview/u)
assert.match(quick, /preview \? T\.offline_preview : T\.offline_action/u)
assert.match(native, /volume_offline\(Path::new\(path\)\)/u)
assert.match(native, /qlmanage/u)

console.log('Preview snippets, Chinese highlighting, media Quick Look routing, offline guard and Space key parity OK')
