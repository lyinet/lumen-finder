import { esc } from './common.js'
import { T } from './i18n.js'
import { readFilter, tokensFor } from './query-syntax.js'

const types = new Set(('txt md markdown org rst tex csv tsv rtf html htm xhtml docx docm dotx dotm pptx pptm potx potm ' +
  'ppsx ppsm xlsx xlsm xltx xltm odt ott odp otp ods ots epub pdf').split(' '))

export function scopeMarkup({ matchMode = 'all', matchCase, wholeWord }) {
  const t = T.search_scope
  const option = (id, label) => '<option value="' + id + '"' + (matchMode === id ? ' selected' : '') + '>' + esc(label) + '</option>'
  const check = (id, label, checked) => '<label><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '>' + esc(label) + '</label>'
  return '<div class="search-scope"><label>' + esc(t.title) + '<select id="search-scope">' +
    option('all', t.all) + option('names', t.names) + option('text', t.text) + '</select></label>' +
    (matchMode === 'text' ? check('match-case', t.matchCase, matchCase) + check('whole-word', t.wholeWord, wholeWord) +
      '<span>' + esc(t.limits) + '</span>' : '') + '</div>'
}

const word = ch => !!ch && /[\p{L}\p{N}\p{M}_]/u.test(ch)
const lower = ch => [...ch.toLowerCase()][0]

// Keep the original scalars for clipping and escaping. A rejected occurrence
// may overlap the next one. The native matcher uses the same boundary rule.
function matcher(terms, options) {
  const fold = chars => options.case_sensitive ? chars : chars.map(lower)
  const needles = terms.filter(Boolean).map(term => fold([...term]))
  return (chars, highlight = false, edges) => {
    const hay = fold(chars)
    const spans = []
    for (const needle of needles) {
      let found = false
      for (let start = hay.indexOf(needle[0]); start !== -1; start = hay.indexOf(needle[0], start + 1)) {
        const end = start + needle.length
        if (options.whole_word) {
          const before = start === 0 ? edges?.[0] : word(hay[start - 1])
          const after = end === hay.length ? edges?.[1] : word(hay[end])
          if (before || after) continue
        }
        if (!needle.every((c, i) => hay[start + i] === c)) continue
        spans.push([start, end])
        found = true
        if (!highlight) break
      }
      if (!found && !highlight) return []
    }
    return spans.sort((a, b) => a[0] - b[0])
  }
}

export function textHighlighter(query, options) {
  const terms = tokensFor(query).filter(token => {
    const filter = readFilter(token, Date.now())
    return !filter || filter.error
  }).map(token => token.value)
  const matches = matcher(terms, options)
  return (snippet, edges) => {
    // Only remove the ellipses added by the excerpt builder. An actual
    // ellipsis in the document is still searchable punctuation.
    const left = edges?.[0] != null
    const right = edges?.[1] != null
    const chars = [...snippet.slice(left ? 1 : 0, right ? -1 : undefined)]
    let html = left ? '…' : '', from = 0
    for (const [start, end] of matches(chars, true, edges)) {
      if (end <= from) continue
      if (start > from) html += esc(chars.slice(from, start).join(''))
      html += '<mark>' + esc(chars.slice(Math.max(start, from), end).join('')) + '</mark>'
      from = end
    }
    return html + esc(chars.slice(from).join('')) + (right ? '…' : '')
  }
}

// The browser preview carries synthetic local text only.
export function documentExcerpt(terms, options) {
  const matches = matcher(terms, options)
  return file => {
    if (!file.text || file.ocr || !types.has(file.ext) || !(file.size >= 0 && file.size <= 80 * 1024 * 1024) ||
        file.text.length > 240000 || file.text.includes('\0')) return
    const chars = [...file.text.normalize('NFC')]
    if (chars.length > 120000) return
    const controls = file.text.match(/[\x01-\x08\x0e-\x1f\x7f]/g)
    if (controls && controls.length * 100 > new TextEncoder().encode(file.text).length) return
    const hit = matches(chars)[0]
    if (!hit) return
    const left = Math.max(0, hit[0] - 28), right = hit[1] + 56
    const snippet = (left ? '…' : '') + chars.slice(left, right).join('') + (right < chars.length ? '…' : '')
    if (!left && right >= chars.length) return { snippet }
    return { snippet, snippet_edges: [left ? word(chars[left - 1]) : null, right < chars.length ? word(chars[right]) : null] }
  }
}
