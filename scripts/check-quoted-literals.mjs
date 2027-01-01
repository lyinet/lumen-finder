// Exercise the diagnostics and the actual main-window warning with synthetic input.
import assert from 'node:assert/strict'
import { analyzeQuery } from '../app/ui/query-syntax.js'
import { previewSearch } from '../app/ui/preview-search.js'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'

assert.equal(LANG, 'en')
for (const query of [
  '"kind:unknown"', '“笔记：草稿”', '"kind:pdf"', '“類型：隨筆”', '"after:2025-02-30"',
  '"ext:" "foo:bar" ">big"', 'note"part: one"', 'name:"part: one" 在：“草稿：二”',
]) {
  assert.equal(analyzeQuery(query), null, query)
}
for (const [query, issue] of [
  ['kind:"unknown"', 'kind_value'], ['類型：“隨筆”', 'kind_value'],
  ['"kind:unknown"foo:"bar"', 'unknown_key'], ['“笔记：草稿”kind:"unknown"', 'kind_value'],
  ['kind: "unknown"', 'missing_value'], ['name:""', 'missing_value'],
  ['after:"2025-02-30"', 'date_value'], ['ext:"pdf,doc"', 'ext_value'],
  ['"kind:unknown', 'quotes'], ['“笔记：草稿', 'quotes'], ['kind:“unknown', 'quotes'], ['"', 'quotes'],
]) {
  assert.equal(analyzeQuery(query)?.type, issue, query)
}

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = { getItem: () => null, setItem() {} }
globalThis.addEventListener = () => {}
const { ui } = await import('./file-list-fixture.mjs')
const children = []
const warning = { replaceChildren() { children.length = 0 }, append(node) { children.push(node) } }
document.querySelector = selector => selector === '#syntax-warning' ? warning : null
document.createElement = () => ({})
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  for (const [query, message] of [
    ['kind:"unknown"', T.syntax_kind_invalid('unknown')],
    ['"kind:unknown"', null],
    ['“笔记：草稿', T.syntax_quotes_invalid],
    ['“笔记：草稿”', null],
  ]) {
    ui.state.query = query
    ui.renderSyntaxWarning()
    assert.equal(warning.hidden, message === null, query)
    assert.deepEqual(children.map(node => node.textContent), message ? [message, T.syntax_help] : [], query)
  }
}

// The preview must preserve token boundaries even when there is no whitespace.
assert.deepEqual(previewSearch({ query: '"kind:unknown" “笔记：草稿”' }).terms, ['kind:unknown', '笔记：草稿'])
assert.deepEqual(previewSearch({ query: 'note"part: one"' }).terms, ['note', 'part: one'])
const parsed = previewSearch({ query: 'kind:pdf“笔记：草稿”' })
assert.deepEqual(parsed.terms, ['笔记：草稿'])
assert.equal(parsed.matchKind({ kind: 'image' }), false)
assert.equal(parsed.matchKind({ kind: 'pdf' }), true)
assert.equal(previewSearch({ query: 'kind:"pdf"' }).matchKind({ kind: 'image' }), false)
console.log('Quoted literals OK — main-window warnings in 3 locales, quoted filters, unclosed quotes and preview terms')
