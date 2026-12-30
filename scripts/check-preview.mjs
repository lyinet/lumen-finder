// Exercise preview text and keyboard contracts without a DOM or a macOS build.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ageFormatter, esc, highlight, highlighterForQuery, termsForHighlight, textSnippet } from '../app/ui/common.js'
import { keyboardAction } from '../app/ui/keyboard.js'
import { setLanguage, translations } from '../app/ui/i18n.js'

const storage = new Map()
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
}
globalThis.addEventListener = () => {}

const { api } = await import('../app/ui/bridge.js?preview')

// One clock per page, with the same relative boundaries and localized dates
// as individual results, including after changing the interface language.
globalThis.document = { documentElement: {} }
const now = Date.now() / 1000
for (const lang of ['en', 'zh', 'zh-TW', 'en']) {
  setLanguage(lang)
  const age = ageFormatter(), labels = translations[lang].ago
  for (const [seconds, label] of [[5, labels.now], [70, labels.m(1)], [3600, labels.h(1)],
    [86400, labels.y], [172800, labels.d(2)], [29 * 86400, labels.d(29)]]) {
    assert.equal(age(now - seconds), label)
  }
  for (const ts of [now - 30 * 86400, 0, -86400, NaN]) {
    assert.equal(age(ts), new Date(ts * 1000).toLocaleDateString(lang, { year: 'numeric', month: 'short', day: 'numeric' }))
  }
}
delete globalThis.document

assert.deepEqual(termsForHighlight('name:"季度 报告" kind:pdf'), ['季度 报告'])
assert.deepEqual(termsForHighlight('"http://example.com" kind:pdf'), ['http://example.com'])
assert.equal(highlight('<房屋合同>', ['合同']), '&lt;房屋<mark>合同</mark>&gt;')
assert.match(highlight('链接 http://example.com', termsForHighlight('"http://example.com"')), /<mark>http:\/\/example\.com<\/mark>/)
assert.equal(highlight('Résumé 💡', ['resume']), '<mark>Résumé</mark> 💡')
assert.equal(textSnippet('e\u0301', ['é'], 0, 0), 'e\u0301')

// The main window and quick panel reuse one matcher for all names and snippets.
assert.equal(esc(`&💡<"'> &&`), '&amp;💡&lt;&quot;&#39;&gt; &amp;&amp;')
assert.equal(esc('&amp;'), '&amp;amp;')
assert.equal(esc(0), '0')
assert.equal(highlighterForQuery('')('Holiday photos & <notes>'), 'Holiday photos &amp; &lt;notes&gt;')
assert.equal(highlighterForQuery('&')('<&&> &'), '&lt;<mark>&amp;&amp;</mark>&gt; <mark>&amp;</mark>')
const contracts = highlighterForQuery('檔名：合同 name:"條款" 条款 kind:pdf')
assert.equal(contracts('合同条款與條款.pdf'), '<mark>合同条款</mark>與<mark>條款</mark>.pdf')
assert.equal(contracts('A & B <條款>'), 'A &amp; B &lt;<mark>條款</mark>&gt;')
assert.equal(contracts('PDF <已签署>'), 'PDF &lt;已签署&gt;')
// Literal searches keep source offsets even when other characters would
// expand during folding. Only the affected rows need boundary mapping.
const contract = highlighterForQuery('合同')
assert.equal(contract('ßÆ 📁 合\u0301同\u0300 <合同>'), 'ßÆ 📁 <mark>合\u0301同\u0300</mark> &lt;<mark>合同</mark>&gt;')
assert.equal(contract('合\udca1同/合同\udca1 <&>'), '合\udca1同/<mark>合同\udca1</mark> &lt;&amp;&gt;')
assert.equal(contract('Straße & 合同'), 'Straße &amp; <mark>合同</mark>')
// A leading mark or a run after an ASCII letter need not move literal
// hits. A later mark can still join a word or extend its last character.
assert.equal(contract('\u0300\u036f合同 & Cafe\u0301\u0323<合同>'),
  '\u0300\u036f<mark>合同</mark> &amp; Cafe\u0301\u0323&lt;<mark>合同</mark>&gt;')
assert.equal(contract('E\u0301 合\u0300\u036f同\u0301合同'), 'E\u0301 <mark>合\u0300\u036f同\u0301合同</mark>')
assert.equal(highlighterForQuery('報價 📄')('Re\u0301sume\u0301 📄報價 & 📄'),
  'Re\u0301sume\u0301 <mark>📄報價</mark> &amp; <mark>📄</mark>')
assert.equal(highlight('A\u0300Z\u0301a\u0302z\u036f📄\udca1', '📄'), 'A\u0300Z\u0301a\u0302z\u036f<mark>📄\udca1</mark>')
assert.equal(highlight('Cafe\u0301 2\u03010-12\u036f', '20-12'), 'Cafe\u0301 <mark>2\u03010-12\u036f</mark>')
assert.equal(highlight('Z\u0301 20-\u036f12', '20-12'), 'Z\u0301 <mark>20-\u036f12</mark>')
assert.equal(highlight('Cafe\u0301 .\u0300_\u036f 會議', ['._', '會議', '📄']),
  'Cafe\u0301 <mark>.\u0300_\u036f</mark> <mark>會議</mark>')
assert.equal(highlight('Cafe\u0301 📄\u0300!', '📄'), 'Cafe\u0301 <mark>📄\u0300</mark>!')
assert.equal(textSnippet('z\u0300前12 \u0300月後', '12 月', 0, 0), '…12 \u0300月…')
assert.equal(textSnippet('A\u0300\u036f📄合同後', ['合同', '📄'], 1, 1), 'A\u0300\u036f📄合…')
assert.equal(textSnippet('Cafe\u0301 打ち合わせ & 회의록', ['회의록', '打ち合わせ'], 0, 0), '…打ち合わせ…')
assert.equal(textSnippet('Cafe\u0301 合\u0300同\u036f後', '合同', 0, 0), '…合\u0300同\u036f…')
assert.equal(textSnippet('Cafe\u0301 會議', '合同'), undefined)
// Literal terms can span dropped marks. Keep the original spelling and
// escape gaps even when a match ends on a supplementary character.
assert.equal(contract('合\u02ff同 合\u0370同 合\u0300\u036f同\u0301\u0300'),
  '合\u02ff同 合\u0370同 <mark>合\u0300\u036f同\u0301\u0300</mark>')
assert.equal(contract('\u0300\u036f<&\u0301'), '\u0300\u036f&lt;&amp;\u0301')
assert.equal(highlighterForQuery('📄 2026-12')('\u0300ß📄\u0301\u030020\u036f26-12\u0301 & 𠮷'),
  '\u0300ß<mark>📄\u0301\u030020\u036f26-12\u0301</mark> &amp; 𠮷')
assert.equal(highlighterForQuery('𠮷 📄 合同')('Æ𠮷\u0301<&📄\u0300/合\u0301同\u036f!'),
  'Æ<mark>𠮷\u0301</mark>&lt;&amp;<mark>📄\u0300</mark>/<mark>合\u0301同\u036f</mark>!')
assert.equal(highlight('\ud83d\u0301\udcc4\u0300 \ud83d📄\udca1<&', '📄'),
  '<mark>\ud83d\u0301\udcc4\u0300</mark> \ud83d<mark>📄\udca1</mark>&lt;&amp;')
assert.equal(highlighterForQuery('𠮷 📁')('Æ𠮷📁 & 📁𠮷'), 'Æ<mark>𠮷📁</mark> &amp; <mark>📁𠮷</mark>')
assert.equal(highlighterForQuery('檔名："12 月"')('Plan 12 月報價'), 'Plan <mark>12 月</mark>報價')
assert.equal(highlight('ß👩‍💻 <👩‍💻>', ['👩‍💻']), 'ß<mark>👩‍💻</mark> &lt;<mark>👩‍💻</mark>&gt;')
assert.equal(highlight('20\u030126-12\u0301 & 2026-12', '2026-12'), '<mark>20\u030126-12\u0301</mark> &amp; <mark>2026-12</mark>')
assert.equal(highlight('📄合同AÀ & 𠮷', ['📄', '合同', 'a']), '<mark>📄合同AÀ</mark> &amp; 𠮷')
assert.equal(highlight('Ⓜ ⓜ', 'Ⓜ'), '<mark>Ⓜ</mark> <mark>ⓜ</mark>')
assert.equal(textSnippet('ß𠮷📁合同末尾', ['合同', '𠮷'], 1, 1), 'ß𠮷📁…')
assert.equal(textSnippet('ß前合\u0301同\u0300後', '合同', 0, 0), '…合\u0301同\u0300…')
assert.equal(textSnippet('ß前2026-12📁後', '2026-12', 1, 1), '…前2026-12📁…')
// NFC applies to terms only. Keep Japanese voicing marks distinct from
// dropped accents and keep each snippet window in the original text.
const notes = highlighterForQuery('name:"打ち合わせ" レポート kind:pdf')
assert.equal(notes('Æ<打ち合わせ> & レポ\u0301ート'), 'Æ&lt;<mark>打ち合わせ</mark>&gt; &amp; <mark>レポ\u0301ート</mark>')
assert.equal(notes('ﾚﾎﾟｰﾄ & レポト'), 'ﾚﾎﾟｰﾄ &amp; レポト')
assert.equal(highlight('かき か\u3099き がき', 'かき'), '<mark>かき</mark> か\u3099き がき')
assert.equal(highlight('かき', 'か\u0305き'), '<mark>かき</mark>')
assert.equal(textSnippet('前レポート後', 'レ\u0323ポート', 0, 0), '…レポート…')
assert.equal(highlight('ß회의록📄 <회의록>', ['회의록', '📄']), 'ß<mark>회의록📄</mark> &lt;<mark>회의록</mark>&gt;')
assert.equal(highlighterForQuery('회의 cafe')('회의 & CAFÉ'), '<mark>회의</mark> &amp; <mark>CAFÉ</mark>')
assert.equal(textSnippet('前ß📁会\u0301議レポート📄後', ['📄', '会議レポート'], 1, 1), '…📁会\u0301議レポート📄…')
assert.equal(textSnippet('前Æ회\u0301의록\u036f後', '회의록', 0, 0), '…회\u0301의록\u036f…')
assert.equal(textSnippet('前📁か\u3099き後', 'がき', 0, 0), undefined)
assert.equal(textSnippet('前ß📄\u0301회의록後', ['회의록', '📄'], 0, 0), '…📄\u0301…')
assert.equal(textSnippet('前CAFÉ 회의록後', ['회의록', 'cafe'], 0, 0), '…CAFÉ…')
assert.equal(highlight('が 0 & >2', [null, '""', 'か"\u3099"', 0, '">2"']), '<mark>が</mark> <mark>0</mark> &amp; &gt;2')
assert.equal(textSnippet('前＜会議＞ 회의록後', ['"＜会議＞"', '""', '"회의"록'], 0, 0), '…회의록…')
assert.equal(highlighterForQuery('kind:pdf >5mb')(`<&"'>`), '&lt;&amp;&quot;&#39;&gt;')
assert.equal(highlighterForQuery('amp')('&amp;'), '&amp;<mark>amp</mark>;')
assert.equal(highlighterForQuery('ab bc')('ABCabc'), '<mark>ABCabc</mark>')
assert.equal(highlighterForQuery('bc ab')('ABC<'), '<mark>ABC</mark>&lt;')
assert.equal(highlighterForQuery('cd ab bc')('abcd & cd'), '<mark>abcd</mark> &amp; <mark>cd</mark>')
assert.equal(highlighterForQuery('xy xy')('xy-xyxy'), '<mark>xy</mark>-<mark>xyxy</mark>')
assert.equal(highlighterForQuery('report report')('report — report'), '<mark>report</mark> — <mark>report</mark>')
assert.deepEqual(termsForHighlight('report '.repeat(8)), Array(8).fill('report'))
assert.equal(highlighterForQuery('report '.repeat(8))('report — report'), '<mark>report</mark> — <mark>report</mark>')
assert.equal(highlighterForQuery('e 💡')('e\u0301\u0300💡!💡'), '<mark>e\u0301\u0300💡</mark>!<mark>💡</mark>')
assert.equal(highlighterForQuery('aa')('aaa'), '<mark>aa</mark>a')
// Ordered hits can touch or share a source character even after several gaps.
assert.equal(highlighterForQuery('a')('a<a&a>a'), '<mark>a</mark>&lt;<mark>a</mark>&amp;<mark>a</mark>&gt;<mark>a</mark>')
const markS = highlighterForQuery('s')
assert.equal(markS('<ß&s\u0301s/ẞ/s/ßß>'),
  '&lt;<mark>ß</mark>&amp;<mark>s\u0301s</mark>/<mark>ẞ</mark>/<mark>s</mark>/<mark>ßß</mark>&gt;')
assert.equal(markS('a & b'), 'a &amp; b')
assert.equal(markS('ss'), '<mark>ss</mark>')
// Advance each word independently. A shorter hit inside a longer one
// must not shrink it. Merge overlapping and touching hits in either order.
for (const words of [['ab', 'bcd'], ['bcd', 'ab']]) {
  const name = 'bcd <ab> abcd & abbcdbcd ab'
  const expected = '<mark>bcd</mark> &lt;<mark>ab</mark>&gt; <mark>abcd</mark> &amp; <mark>abbcdbcd</mark> <mark>ab</mark>'
  assert.equal(highlight(name, words), expected)
  assert.equal(highlighterForQuery(words.join(' '))(name), expected)
}
assert.equal(highlighterForQuery('abcd b')('abcd!b'), '<mark>abcd</mark>!<mark>b</mark>')
assert.equal(highlighterForQuery('s &')('ß&ẞ <s&>'), '<mark>ß&amp;ẞ</mark> &lt;<mark>s&amp;</mark>&gt;')
assert.equal(highlighterForQuery('a b')(`<"&'>`), '&lt;&quot;&amp;&#39;&gt;')
// The second range may sort before the first, grow, or merge back into it.
assert.equal(highlighterForQuery('ef a b de')('<abcdef&>'), '&lt;<mark>ab</mark>c<mark>def</mark>&amp;&gt;')
assert.equal(highlighterForQuery('ef ab cd xy')('abcdef <&> xy'), '<mark>abcdef</mark> &lt;&amp;&gt; <mark>xy</mark>')
assert.equal(highlighterForQuery('b e abcdef')('abcdef'), '<mark>abcdef</mark>')
assert.equal(highlighterForQuery('ss cafe')('Café & ß'), '<mark>Café</mark> &amp; <mark>ß</mark>')
assert.equal(highlighterForQuery('條款 合同')('合同📄條款'), '<mark>合同</mark>📄<mark>條款</mark>')
// With three or more words, a third disjoint range still uses the bitmap.
assert.equal(highlighterForQuery('g a d bc ef')('abcdefg'), '<mark>abcdefg</mark>')
assert.equal(highlighterForQuery('dd aa cc bb')('aa -- bb -- cc -- dd'), '<mark>aa</mark> -- <mark>bb</mark> -- <mark>cc</mark> -- <mark>dd</mark>')
assert.equal(highlighterForQuery('s cafe 💡')('ß Cafe\u0301💡'), '<mark>ß</mark> <mark>Cafe\u0301💡</mark>')
const latin = highlighterForQuery('ss ae cafe')
assert.equal(latin('ßÆẞæ'), '<mark>ßÆẞæ</mark>')
assert.equal(latin('Café > CAFE\u0301'), '<mark>Café</mark> &gt; <mark>CAFE\u0301</mark>')
assert.equal(latin('📁 & résumé'), '📁 &amp; résumé')
assert.equal(highlighterForQuery('Æ 🗂')('A\u0301E🗂 & Æ'), '<mark>A\u0301E🗂</mark> &amp; <mark>Æ</mark>')
assert.equal(textSnippet('ßÆ💡CAFÉ!', ['cafe'], 1, 0), '…💡CAFÉ…')
assert.equal(highlighterForQuery('σ')('ΟΣ'), 'Ο<mark>Σ</mark>')
assert.equal(highlighterForQuery('\u0301')('e\u0301 &'), 'e\u0301 &amp;')
assert.equal(textSnippet('前言…合同條款。後記', ['條款', '合同'], 0, 0), '…合同…')
assert.equal(textSnippet('aß💡bc', ['ss💡'], 0, 0), '…ß💡…')
assert.equal(textSnippet('not examined', []), undefined)

// One-to-one folds can precede a change in width anywhere in the string.
const accents = highlighterForQuery('resume cafe strasse')
assert.equal(accents('Résumé & CAFÉ'), '<mark>Résumé</mark> &amp; <mark>CAFÉ</mark>')
assert.equal(accents('Résumé <édition>'), '<mark>Résumé</mark> &lt;édition&gt;')
assert.equal(accents('À réviser & archiver'), 'À réviser &amp; archiver')
assert.equal(accents('Résumé Straße CAFE\u0301!'), '<mark>Résumé</mark> <mark>Straße</mark> <mark>CAFE\u0301</mark>!')
assert.equal(textSnippet('À côté de Straße-ABC-Été', 'abc', 1, 1), '…-ABC-…')
assert.equal(textSnippet('ÉCOLE Cafe\u0301/été', 'cafe', 0, 0), '…Cafe\u0301…')
assert.equal(highlight('CaféΣ & Σ', ['σ']), 'Café<mark>Σ</mark> &amp; <mark>Σ</mark>')
assert.equal(highlight('É\udca1&', ['e']), '<mark>É\udca1</mark>&amp;')

// A run of BMP text can follow an expansion or a dropped accent. Its letters
// still need lowercasing and each must keep its own offset in the source.
assert.equal(highlighterForQuery('cafe 合同')('開店 Café 合同，Cafe\u0301合同 & <附件>'),
  '開店 <mark>Café</mark> <mark>合同</mark>，<mark>Cafe\u0301合同</mark> &amp; &lt;附件&gt;')
assert.equal(highlighterForQuery('ss東京ａｂc')('<ß東京ＡＢC\u0301 & 喫茶店>'),
  '&lt;<mark>ß東京ＡＢC\u0301</mark> &amp; 喫茶店&gt;')
// Lowercasing the entire last run would turn the final Σ into ς instead of σ.
assert.equal(highlighterForQuery('資料yἀσ')('資料ỸἈΣ'), '<mark>資料ỸἈΣ</mark>')
assert.equal(highlighterForQuery('ss 𐐨資料 ａｂ')('<ß會議𐐀資料ＡＢ>'),
  '&lt;<mark>ß</mark>會議<mark>𐐀資料ＡＢ</mark>&gt;')
assert.equal(textSnippet('前ß報告書Ａ\u0301📁後', '報告書ａ', 1, 0), '…ß報告書Ａ\u0301…')
assert.equal(textSnippet('前言 Cafe\u0301 與會議紀錄📄後記', '會議紀錄', 1, 1), '…與會議紀錄📄…')

// Runs on either side of a combining mark can change case. Preserve each
// source offset after an expansion and keep Greek Σ out of contextual casing.
assert.equal(highlighterForQuery('отчёт cafe')('ßОТЧЁТ & Cafe\u0301'),
  'ß<mark>ОТЧЁТ</mark> &amp; <mark>Cafe\u0301</mark>')
assert.equal(highlighterForQuery('οσ')('Café <ΟΣ> ΟΣΑ'),
  'Café &lt;<mark>ΟΣ</mark>&gt; <mark>ΟΣ</mark>Α')
assert.equal(highlighterForQuery('خطّة')('Résumé خطّة & خطة'), 'Résumé <mark>خطّة</mark> &amp; خطة')
// Exercise the edges of the combining block and the next Latin range.
assert.equal(highlight('ß\u0250\u02ff\u0300\u036f\u0370\u1e00', ['\u0250\u02ff\u0371a']),
  'ß<mark>\u0250\u02ff\u0300\u036f\u0370\u1e00</mark>')
assert.equal(textSnippet('ÆПЛАН💡後', 'лан', 1, 1), '…ПЛАН💡…')
assert.equal(textSnippet('ก่อน Cafe\u0301 กรุงเทพฯ หลัง', 'กรุงเทพฯ', 0, 0), '…กรุงเทพฯ…')

// Supplementary characters keep their UTF-16 width when lowercased. Both
// the match and the context window must start and end on whole characters.
const mixed = highlighterForQuery('𐐨 資料 report')
assert.equal(mixed('📁𐐀資料 & REPORT🗂️'), '📁<mark>𐐀資料</mark> &amp; <mark>REPORT</mark>🗂️')
assert.equal(mixed('📁<書類> & 報告'), '📁&lt;書類&gt; &amp; 報告')
assert.equal(textSnippet('前📁𐐀資料💡後', ['𐐨資料'], 1, 1), '…📁𐐀資料💡…')
assert.equal(textSnippet('前𠮷💡後', ['💡'], 0, 0), '…💡…')
assert.equal(highlighterForQuery('σ i')('📁ΟΣ İ'), '📁Ο<mark>Σ</mark> <mark>İ</mark>')
assert.equal(highlight('💡e\u0301 & ẞ𐐀', ['e', 'ss𐐨']), '💡<mark>e\u0301</mark> &amp; <mark>ẞ𐐀</mark>')
for (const half of ['\ud83d', '\udca1']) {
  assert.equal(highlighterForQuery(half)('a💡b'), 'a<mark>💡</mark>b')
  assert.equal(highlighterForQuery(half + ' s')('💡ß&💡s/💡'), '<mark>💡ß</mark>&amp;<mark>💡s</mark>/<mark>💡</mark>')
  const combined = highlighterForQuery('cafe ' + half)
  assert.equal(combined('Café 💡'), '<mark>Café</mark> <mark>💡</mark>')
  assert.equal(combined('CAFE & 💡'), '<mark>CAFE</mark> &amp; <mark>💡</mark>')
  assert.equal(textSnippet('a💡b', [half], 0, 0), '…💡…')
  assert.equal(highlight(half + ' &', [half]), '<mark>' + half + '</mark> &amp;')
}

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
const kinds = ['document', 'pdf', 'spreadsheet', 'presentation', 'image', 'video', 'audio', 'ebook', 'design', 'archive']
const recent = await api.recent(10000)
for (const kind of kinds) {
  const file = recent.find(item => item.kind === kind && !item.offline)
  assert.ok(file, `mock index must expose an online ${kind} fixture`)
  await api.quickLook(file.path)
}
const previewFailureFile = recent.find(item => item.kind === 'pdf' && !item.offline)
location.hash = '#preview-fail'
await assert.rejects(api.quickLook(previewFailureFile.path), /preview_unavailable/)
location.hash = ''
await api.quickLook(previewFailureFile.path)
await assert.rejects(api.quickLook('/Users/lin/does-not-exist.pdf'), /moved/)

for (const locale of ['zh', 'en', 'zh-TW']) {
  assert.equal(typeof translations[locale].preview_error_title, 'string', `${locale} preview title missing`)
  assert.equal(typeof translations[locale].preview_error_sub, 'string', `${locale} preview copy missing`)
  assert.equal(typeof translations[locale].preview_retry, 'string', `${locale} preview retry missing`)
  assert.ok(translations[locale].preview_error_title.trim())
  assert.ok(translations[locale].preview_error_sub.trim())
  assert.ok(translations[locale].preview_retry.trim())
}
assert.notEqual(translations.en.preview_error_title, translations.zh.preview_error_title)
assert.notEqual(translations.en.preview_error_title, translations['zh-TW'].preview_error_title)

assert.equal(keyboardAction({ key: ' ' }, { hasSelection: true, quick: false }), 'preview')
assert.equal(keyboardAction({ key: ' ' }, { hasSelection: true, quick: true }), 'preview')
assert.equal(keyboardAction({ key: ' ' }, { hasSelection: true, hasQuery: true, targetIsSearch: true, cursorAtStart: false }), null)
assert.equal(keyboardAction({ key: 'Home' }, { hasSelection: true, targetIsSearch: false }), 'first')
assert.equal(keyboardAction({ key: 'End' }, { hasSelection: true, targetIsSearch: false }), 'last')
assert.equal(keyboardAction({ key: 'Home' }, { hasSelection: true, targetIsSearch: true }), null)
assert.equal(keyboardAction({ key: 'Enter' }, { hasSelection: true, targetIsControl: true }), null)

const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
const quick = readFileSync(new URL('../app/ui/quick.js', import.meta.url), 'utf8')
const quickMarkup = readFileSync(new URL('../app/ui/quick.html', import.meta.url), 'utf8')
const native = readFileSync(new URL('../app/src-tauri/src/main.rs', import.meta.url), 'utf8')
assert.match(app, /api\.quickLook\(path\)/)
assert.match(quick, /api\.quickLook\(f\.path\)/)
assert.match(app, /what === 'ql' \? T\.offline_preview/u)
assert.match(app, /T\.preview_error_sub/u)
assert.match(quickMarkup, /qp-preview-error/u)
assert.match(quickMarkup, /id="qerror" role="alert"/u)
assert.match(quick, /quick-preview-retry/u)
assert.match(quick, /T\.moved/u)
assert.match(quick, /preview \? T\.offline_preview : T\.offline_action/u)
assert.match(native, /volume_offline\(Path::new\(path\)\)/u)
assert.match(native, /qlmanage/u)

console.log('Preview snippets, ten-format Quick Look routing, offline/moved guards, trilingual failure copy and keyboard parity OK')
