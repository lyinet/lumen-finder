// Synthetic text, browser fixtures and in-memory preferences only.
import assert from 'node:assert/strict'
import { LANG, T, setLanguage } from '../app/ui/i18n.js'
import { documentExcerpt, scopeMarkup, textHighlighter } from '../app/ui/content-search.js'
import { keywordRequest } from '../app/ui/search.js'
import { previewSearch } from '../app/ui/preview-search.js'
import { selectionKey } from '../app/ui/result-selection.js'

assert.equal(LANG, 'en')
globalThis.document = { documentElement: {} }
const state = { matchMode: 'text', matchCase: true, wholeWord: true, kinds: [] }
const req = (query, options) => keywordRequest(query, 80, { ...state, ...options })
const flags = req('cat').text_match
assert.deepEqual(flags, { case_sensitive: true, whole_word: true })
assert.notEqual(selectionKey(state), selectionKey({ ...state, matchCase: false }))
assert.notEqual(selectionKey(state), selectionKey({ ...state, matchMode: 'names' }))
for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  assert.match(T.search_ph_text, /cat ext:txt/)
  assert.notEqual(T.search_ph_text, T.search_ph2)
  const html = scopeMarkup(state)
  for (const label of Object.values(T.search_scope)) assert.ok(html.includes(label), label)
  assert.match(html, /value="text" selected/)
  assert.equal(html.match(/ checked/g).length, 2)
  assert.doesNotMatch(scopeMarkup({ matchMode: 'names' }), /checkbox/)
}
setLanguage('en')
const file = (name, text, props = {}) => ({ name, text, parent: '/virtual', kind: 'document', ext: name.split('.').pop(), size: 200, ...props })
const rows = [file('a.md', 'A cat, CAT and a catfish.'), file('b.txt', 'Cat_2 bobcat 🐈'),
  file('c.txt', '合同 <CAT> café x+y'), file('cat.txt', 'title only')]
for (const [matchCase, wholeWord, ids] of [[false, false, [0, 1, 2]], [true, false, [0, 1]], [false, true, [0, 2]], [true, true, [0]]]) {
  const rule = previewSearch(req('cat', { matchCase, wholeWord }))
  assert.deepEqual(rows.filter(f => rule.matchText(f, true)), ids.map(i => rows[i]))
  for (const row of rows) assert.equal(rule.excerpt(row)?.snippet, ids.includes(rows.indexOf(row)) ? row.text : undefined)
}
// The README and Q2 use the same synthetic line and filters in all locales.
const sample = 'CAT catfish cat_2 cat'
const example = req('cat ext:txt')
const body = previewSearch(example).excerpt(file('note.txt', sample)).snippet
assert.equal(body, sample)
assert.equal(textHighlighter(example.query, example.text_match)(body), 'CAT catfish cat_2 <mark>cat</mark>')
const mark = textHighlighter('cat ext:md', flags)
assert.equal(mark('A cat, CAT and a catfish. <cat> cat_1'), 'A <mark>cat</mark>, CAT and a catfish. &lt;<mark>cat</mark>&gt; cat_1')
assert.equal(textHighlighter('"x+y" 合同', {})(rows[2].text), '<mark>合同</mark> &lt;CAT&gt; café <mark>x+y</mark>')
assert.equal(textHighlighter('cat', {})('İ🙂 CAT'), 'İ🙂 <mark>CAT</mark>')
const sentence = 'CAT catfish ' + 'İ'.repeat(70) + '🙂 cat ' + '後'.repeat(70)
const excerpt = documentExcerpt(['cat'], flags)
const clipped = excerpt(file('note.txt', sentence)).snippet
assert.equal(clipped, '…' + 'İ'.repeat(26) + '🙂 cat ' + '後'.repeat(55) + '…')
assert.equal(mark(clipped), clipped.replace('cat', '<mark>cat</mark>'))
// Clipping through bobcat and catfish must not make either a whole word.
// Both near misses touch the excerpt edges. Only the middle cat is eligible.
const leftPart = ' ' + '前'.repeat(23) + ' '
const rightPart = ' ' + '🙂'.repeat(51) + ' '
const edges = 'bobcat' + leftPart + 'cat' + rightPart + 'catfish'
const cut = excerpt(file('edge.md', edges))
const highlight = hit => mark(hit.snippet, hit.snippet_edges)
assert.equal(highlight(cut).split('<mark>').length - 1, 1, 'whole words must use original neighbors at both clip boundaries')
assert.equal(highlight(cut), '…cat' + leftPart + '<mark>cat</mark>' + rightPart + 'cat…')
const lastWhole = excerpt(file('edge.md', edges.slice(0, -4) + '!'))
assert.equal(lastWhole.snippet, cut.snippet)
assert.deepEqual(lastWhole.snippet_edges, [true, false])
assert.equal(highlight(lastWhole), '…cat' + leftPart + '<mark>cat</mark>' + rightPart + '<mark>cat</mark>…')
const ellipsis = textHighlighter('…', {})
assert.equal(ellipsis(cut.snippet, cut.snippet_edges), cut.snippet)
assert.equal(ellipsis('…cat…'), '<mark>…</mark>cat<mark>…</mark>')
for (const f of [file('p.exe', 'cat'), file('z.txt', 'cat\0'), file('a.pdf', 'cat', { ocr: true }),
  file('k.txt', 'cat', { size: 80 * 1024 ** 2 + 1 }), file('c.md', 'cat ' + 'a'.repeat(120000))]) {
  assert.equal(excerpt(f), undefined)
}
assert.equal(excerpt(file('ok.txt', 'cat', { size: 80 * 1024 ** 2 })).snippet, 'cat')
globalThis.window = {}
globalThis.location = { hash: '' }
const store = new Map()
globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js?text')
const hit = await api.search(req('revenue'), 'documents')
assert.deepEqual(hit.hits.map(f => [f.name, f.snippet]), [
  ['Quarterly report Q3.pdf', 'Quarterly revenue grew 42% year over year, led by subscriptions in Japan …'],
])
assert.equal(hit.hits[0].text, undefined)
assert.deepEqual(hit.hits[0].snippet_edges, [null, true])
assert.equal((await api.search(req('revenue', { matchMode: 'names' }))).total, 0)
assert.equal((await api.search(req('revenue', { matchMode: 'all' }))).total, 1)
assert.equal((await api.search(req('Revenue'))).total, 0)
assert.equal((await api.search(req('Quarterly'))).hits[0].snippet.startsWith('Quarterly'), true)
assert.equal((await api.search(req('合', { wholeWord: false }))).total, 4)
assert.equal((await api.search(req('ext:txt'))).total, 0)
assert.equal((await api.searchTimeline(req('revenue')))[0].count, 1)
assert.equal((await api.searchFolders(req('revenue')))[0].count, 1)
await api.setOptions({ contentSearch: false })
assert.equal((await api.search(req("revenue"))).total, 0)
console.log('Content search OK · scopes, four flag combinations, excerpts, escaped highlights, guards, counts and three locales')
