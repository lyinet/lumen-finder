// Shared by the main window and the quick-search panel.
import { LANG, T } from './i18n.js'
import { presetFields } from './presets.js'
import { groupIssue, isSetGroup } from './collection-conditions.js'

export function savedSearchKeycap(number) {
  if (!number) return { attrs: '', hint: '' }
  return {
    attrs: ` aria-keyshortcuts="Meta+${number} Control+${number}" title="${esc(T.saved_search_shortcut(number))}"`,
    hint: `<kbd class="saved-key" aria-hidden="true">⌘${number} / Ctrl+${number}</kbd>`,
  }
}

export function operandName(row) {
  return row.field === 'builtin' ? T.col[row.id][0] : row.name
}

export function presetSummary(preset, type) {
  const { query, kinds, sort, semantic, group } = presetFields(preset, type)
  const types = kinds.map(k => T.kind[k]).filter(Boolean).join(', ')
  // A partially migrated or damaged rule must not hide the other cards.
  if (groupIssue(group)) return T.conditions.invalid
  const description = isSetGroup(group)
    ? [T.search_sets[group.mode], ...group.conditions.map(operandName)].join(' · ')
    : group && T.conditions.summary(T.conditions[group.mode], group.conditions.length)
  return [query, types, description, semantic ? T.sem_btn : T.sort[sort]].filter(Boolean).join(' · ')
}

const needsEscape = /[&<>"']/
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export function esc(value) {
  const s = String(value)
  return needsEscape.test(s) ? escapeSpecial(s) : s
}
function escapeSpecial(s) {
  const special = /[&<>"']/g
  let out = '', last = 0
  while (special.test(s)) {
    const at = special.lastIndex - 1
    out += s.slice(last, at) + entities[s[at]]
    last = at + 1
  }
  return last ? out + s.slice(last) : s
}

const sizeUnits = ['KB', 'MB', 'GB', 'TB']
export function bytes(n) {
  if (n < 1024) return `${n} B`
  let i = -1
  do { n /= 1024; i++ } while (n >= 1024 && i < sizeUnits.length - 1)
  return `${n >= 100 ? n.toFixed(0) : n.toFixed(1)} ${sizeUnits[i]}`
}
// Scope the clock and lazy formatter to one render so the next page picks up
// language and time zone changes. Recent files never need an Intl formatter.
export function ageFormatter() {
  const now = Date.now() / 1000
  let dates
  return ts => {
    const s = now - ts
    if (s < 60) return T.ago.now
    if (s < 3600) return T.ago.m(Math.floor(s / 60))
    if (s < 86400) return T.ago.h(Math.floor(s / 3600))
    if (s < 172800) return T.ago.y
    if (s < 30 * 86400) return T.ago.d(Math.floor(s / 86400))
    const date = new Date(ts * 1000)
    if (Number.isNaN(date.getTime())) return date.toLocaleDateString(LANG)
    dates ??= new Intl.DateTimeFormat(LANG, { year: 'numeric', month: 'short', day: 'numeric' })
    return dates.format(date)
  }
}
export function ago(ts) {
  return ageFormatter()(ts)
}

// Replace all row references together. Look up only the selected option on
// redraw, even when the quick panel restores a selection in the middle.
export function initOptionSelection(input, prefix, index, count) {
  const id = prefix + index
  input.setAttribute('aria-activedescendant', id)
  const row = input.ownerDocument.getElementById(id)
  return { input, prefix, row, first: index === 0 ? row : null, last: index === count - 1 ? row : null }
}

export function optionAt(selection, from, to, count) {
  const current = selection.row
  if (current) {
    const delta = to - from
    if (delta === 0) return current
    const sibling = delta === 1 ? current.nextElementSibling : delta === -1 ? current.previousElementSibling : null
    // The first option in a day group has a non-selectable title before it.
    if (sibling?.id === selection.prefix + to) return sibling
  }
  if (to === 0 && selection.first) return selection.first
  if (to === count - 1 && selection.last) return selection.last
  // Resolve jumps and group boundaries by option ID.
  const row = selection.input.ownerDocument.getElementById(selection.prefix + to)
  if (to === 0) selection.first = row
  if (to === count - 1) selection.last = row
  return row
}

// In a multi-select listbox, moving focus must not change the checked set.
export function selectOption(input, row, previous = null, { multi = false } = {}) {
  if (!previous) {
    const previousId = input.getAttribute('aria-activedescendant')
    if (previousId === row.id) return
    previous = previousId && input.ownerDocument.getElementById(previousId)
  }
  if (previous) {
    previous.tabIndex = -1
    if (!multi) previous.setAttribute('aria-selected', 'false')
  }
  row.tabIndex = 0
  if (!multi) row.setAttribute('aria-selected', 'true')
  input.setAttribute('aria-activedescendant', row.id)
}
// Latin letters without accents, lower-cased, as the engine folds names
// (lumen_core::fold); other scripts keep their marks (が stays が).
const SPELLED = { 'ß': 'ss', 'ẞ': 'ss', 'æ': 'ae', 'Æ': 'ae', 'œ': 'oe', 'Œ': 'oe', 'ø': 'o', 'Ø': 'o', 'ł': 'l', 'Ł': 'l', 'đ': 'd', 'Đ': 'd', 'ð': 'd', 'Ð': 'd', 'þ': 'th', 'Þ': 'th', 'ı': 'i', 'ħ': 'h', 'Ħ': 'h' }
// Key by code point, limited to the 656 characters in the two Latin ranges.
const latinFolds = new Map()
export function fold(c) {
  const n = c.codePointAt(0)
  if (n >= 0x300 && n <= 0x36f) return ''
  if (!((n >= 0xc0 && n <= 0x24f) || (n >= 0x1e00 && n <= 0x1eff))) return c.toLowerCase()
  const known = latinFolds.get(n)
  if (known !== undefined && c.length === 1) return known
  const f = SPELLED[c] ?? c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  if (c.length === 1) latinFolds.set(n, f)
  return f
}
// Latin folding, combining marks and context-sensitive Greek Σ need
// per-character handling even when the text is well-formed.
const needsIndividualFold = /[\u00c0-\u024f\u0300-\u036f\u03a3\u1e00-\u1eff]/
// Older WebViews need a Unicode regex to distinguish lone halves from pairs.
const hasLoneSurrogate = String.prototype.isWellFormed
  ? s => !s.isWellFormed()
  : s => /[\ud800-\udfff]/u.test(s)
// Batch BMP runs between the ranges in needsIndividualFold. Stop at either
// surrogate so both halves of a pair can map to the same source offset.
function canFoldTogether(n) {
  if (n < 0xc0) return true
  if (n > 0x1eff) return n <= 0xffff && (n < 0xd800 || n > 0xdfff)
  return n > 0x24f && n < 0x1e00 && (n < 0x300 || n > 0x36f) && n !== 0x3a3
}
function foldMap(s, partialQuery) {
  // A query containing a lone half can match inside a valid pair.
  // Otherwise well-formed pairs keep their width when lowercased.
  if (!needsIndividualFold.test(s) && (partialQuery ? !/[\ud800-\udfff]/.test(s) : !hasLoneSurrogate(s))) {
    return { text: s.toLowerCase() }
  }
  let text = '', from
  for (let i = 0; i < s.length;) {
    const start = i
    const n = s.codePointAt(i)
    const batch = canFoldTogether(n)
    let part
    if (batch) {
      do { i++ } while (i < s.length && canFoldTogether(s.charCodeAt(i)))
      part = s.slice(start, i).toLowerCase()
    } else {
      const c = n > 0xffff ? String.fromCodePoint(n) : s[i]
      part = fold(c)
      i += c.length
      // Café keeps its offsets. Start mapping at the first expansion,
      // dropped mark or surrogate, where a hit may need extending.
      if (!from && (part.length !== 1 || (n >= 0xd800 && n <= 0xdfff))) {
        from = new Array(s.length)
        for (let j = 0; j < start; j++) from[j] = j
      }
    }
    if (from) {
      for (let k = 0; k < part.length; k++) from[text.length + k] = batch ? start + k : start
    }
    text += part
  }
  return { text, from }
}
function normalizedTerms(terms) {
  const words = []
  for (const raw of (Array.isArray(terms) ? terms : [terms])) {
    let term = String(raw ?? '')
    if (term.includes('"')) term = term.replaceAll('"', '')
    term = term.normalize('NFC')
    if (term && !/^[<>＜＞]/.test(term)) words.push(term)
  }
  return words
}
/** Terms shown in a result are the free-text part of the query. Name filters
 * keep their value because that value is visible in the filename. */
export function termsForHighlight(query) {
  const tokens = String(query ?? '').normalize('NFC').replace(/[“”]/g, '"').match(/(?:[^"\s]+)?"[^"]*"?|[^"\s]+/g) || []
  const terms = []
  for (const token of tokens) {
    const plain = token.replaceAll('"', '')
    if (!plain) continue
    const keyed = plain.match(/^([^:：]+)[:：](.*)$/)
    if (keyed) {
      if (/^(name|名|文件名|檔名|檔案名稱)$/i.test(keyed[1]) && keyed[2]) terms.push(keyed[2])
      else if (/^(kind|type|类型|類型|is|ext|后缀|後綴|副檔名|in|folder|在|資料夾|cloud|云盘|雲碟|雲端|雲端硬碟|云|雲|after|since|之后|之後|before|until|之前)$/i.test(keyed[1])) continue
      else terms.push(plain)
      continue
    }
    terms.push(plain)
  }
  return normalizedTerms(terms)
}
function foldedWords(terms) {
  return terms.map(t => foldMap(t).text).filter(Boolean)
}

// Folding never changes or produces these characters. List shared kana marks
// explicitly: Script_Extensions=Katakana includes dropped U+0305 and U+0323.
const literalTerm = /^[0-9._ \p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3099-\u309c・ー\uff65\uff70\uff9e\uff9f\u{1f300}-\u{1faff}\u200d\ufe0f-]+$/u
// Literal terms contain no ASCII letters. A run of dropped marks at the
// start or after such a letter can neither split a hit nor extend its end.
const marksMayAffectLiteral = /[^A-Za-z\u0300-\u036f][\u0300-\u036f]/
function literalMap(s) {
  if (marksMayAffectLiteral.test(s) || hasLoneSurrogate(s)) return literalWithOffsets(s)
  return { text: s }
}
function literalWithOffsets(s) {
  // Only dropped marks can join literal characters. Keep UTF-16 offsets
  // for extendMark, even when a lone surrogate is the only exception.
  const from = new Array(s.length)
  let text = '', start = 0, offset = 0
  for (let i = 0; i < s.length; i++) {
    if (combiningMarkAt(s, i)) {
      text += s.slice(start, i)
      start = i + 1
    } else {
      from[offset++] = i
    }
  }
  return { text: text + s.slice(start), from }
}
function prepareTerms(terms) {
  if (terms.every(t => literalTerm.test(t))) return { words: terms, mapText: literalMap }
  const words = foldedWords(terms)
  return { words, mapText: words.some(hasLoneSurrogate) ? s => foldMap(s, true) : foldMap }
}

// Compile once per result list. Never retain a query or file across renders.
export function highlighterForQuery(query) {
  return query === '' ? esc : highlighter(termsForHighlight(query))
}
export function highlight(name, terms) {
  return highlighter(normalizedTerms(terms))(name)
}
function highlighter(terms) {
  if (terms.length === 2 && terms[0] === terms[1]) terms = [terms[0]]
  else if (terms.length === 3 && (terms[0] === terms[1] || terms[0] === terms[2] || terms[1] === terms[2])) terms = [...new Set(terms)]
  else if (terms.length > 3) terms = [...new Set(terms)]
  const { words, mapText } = prepareTerms(terms)
  if (!words.length) return esc
  if (words.length === 1) return name => markSingleWord(String(name), words[0], mapText)
  if (words.length === 2) return name => markPair(String(name), words[0], words[1], mapText)
  return name => markWords(String(name), words, mapText)
}
function markWords(name, words, mapText) {
  const { text, from } = mapText(name)
  // Keep up to two disjoint ranges in source order, even if the query
  // lists the later word first. A third range switches to a bitmap.
  let start = -1, end = 0, nextStart = -1, nextEnd = 0, on
  for (const word of words) {
    for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + word.length)) {
      const lo = from ? from[at] : at
      const hi = from ? extendMark(name, from[at + word.length - 1] + 1) : at + word.length
      if (start === -1) {
        start = lo
        end = hi
      } else if (on) {
        on.fill(1, lo, hi)
      } else if (lo <= end && hi >= start) {
        start = Math.min(start, lo)
        end = Math.max(end, hi)
        // This word can bridge both ranges.
        if (nextStart >= 0 && end >= nextStart) {
          end = Math.max(end, nextEnd)
          nextStart = -1
        }
      } else if (nextStart < 0) {
        if (lo < start) {
          nextStart = start
          nextEnd = end
          start = lo
          end = hi
        } else {
          nextStart = lo
          nextEnd = hi
        }
      } else if (lo <= nextEnd && hi >= nextStart) {
        nextStart = Math.min(nextStart, lo)
        nextEnd = Math.max(nextEnd, hi)
      } else {
        on = new Uint8Array(name.length).fill(1, start, end).fill(1, nextStart, nextEnd)
        on.fill(1, lo, hi)
      }
    }
  }
  if (start === -1) return esc(name)
  // Escape only after matching so a query cannot mark part of an HTML entity.
  const encode = needsEscape.test(name) ? escapeSpecial : String
  if (!on) {
    const first = encode(name.slice(0, start)) + '<mark>' + encode(name.slice(start, end)) + '</mark>'
    if (nextStart < 0) return first + encode(name.slice(end))
    return first + encode(name.slice(end, nextStart)) + '<mark>' + encode(name.slice(nextStart, nextEnd))
      + '</mark>' + encode(name.slice(nextEnd))
  }
  let out = '', i = 0
  while (i < name.length) {
    let j = i + 1
    while (j < name.length && on[j] === on[i]) j++
    const piece = encode(name.slice(i, j))
    out += on[i] ? `<mark>${piece}</mark>` : piece
    i = j
  }
  return out
}
// Test for special characters once, but escape only after matching.
function encodePiece(s, escape) {
  return escape && s ? escapeSpecial(s) : s
}
function markedRun(name, escape, last, start, end) {
  return encodePiece(name.slice(last, start), escape)
    + '<mark>' + encodePiece(name.slice(start, end), escape) + '</mark>'
}
function markSingleWord(name, word, mapText) {
  const { text, from } = mapText(name)
  let at = text.indexOf(word)
  const escape = needsEscape.test(name)
  if (at === -1) return encodePiece(name, escape)
  // For one word, hits and their source offsets are already in order.
  // Two hits can map to the same letter (both s's in ß) or touch after
  // a combining mark. Finish each run before writing its HTML.
  let out = '', last = 0
  while (at !== -1) {
    const start = from ? from[at] : at
    let end
    do {
      const after = at + word.length
      end = from ? extendMark(name, from[after - 1] + 1) : after
      at = text.indexOf(word, after)
    } while (at !== -1 && (from ? from[at] : at) <= end)
    out += markedRun(name, escape, last, start, end)
    last = end
  }
  return out + encodePiece(name.slice(last), escape)
}
// Advance only the earlier hit. The other word may overlap it or start
// at the same offset and extend it. A gap closes the current run.
function markPair(name, first, second, mapText) {
  const { text, from } = mapText(name)
  let a = text.indexOf(first), b = text.indexOf(second)
  const escape = needsEscape.test(name)
  if (a === -1 && b === -1) return encodePiece(name, escape)
  let out = '', last = 0, start = -1, end = 0
  while (a !== -1 || b !== -1) {
    let at, after
    if (b === -1 || (a !== -1 && a <= b)) {
      at = a
      after = a + first.length
      a = text.indexOf(first, after)
    } else {
      at = b
      after = b + second.length
      b = text.indexOf(second, after)
    }
    const lo = from ? from[at] : at
    const hi = from ? extendMark(name, from[after - 1] + 1) : after
    if (start < 0) start = lo
    else if (lo > end) {
      out += markedRun(name, escape, last, start, end)
      last = end
      start = lo
    }
    end = Math.max(end, hi)
  }
  out += markedRun(name, escape, last, start, end)
  return out + encodePiece(name.slice(end), escape)
}
// Keep surrogate pairs and decomposed accents with their marked base.
function extendMark(name, end) {
  while (end < name.length) {
    const u = name.charCodeAt(end)
    if (!((u >= 0xdc00 && u <= 0xdfff) || (u >= 0x300 && u <= 0x36f))) break
    end++
  }
  return end
}
function stepBack(text, index, count) {
  while (index > 0 && count-- > 0) {
    const low = text.charCodeAt(index - 1)
    index -= low >= 0xdc00 && low <= 0xdfff ? 2 : 1
  }
  return index
}
function stepForward(text, index, count) {
  while (index < text.length && count-- > 0) index += text.codePointAt(index) > 0xffff ? 2 : 1
  return index
}
function combiningMarkAt(text, index) {
  const code = text.codePointAt(index)
  return code >= 0x300 && code <= 0x36f
}
/** Build a bounded snippet around the earliest folded text match. All window
 * offsets are mapped back to the original UTF-16 string before slicing, so a
 * composed accent, CJK text or an emoji cannot be cut in the middle. */
export function textSnippet(body, terms, before = 18, after = 36) {
  body = String(body ?? '')
  const { words, mapText } = prepareTerms(normalizedTerms(terms))
  if (!words.length) return undefined
  const { text, from } = mapText(body)
  let match = null
  for (const needle of words) {
    const at = text.indexOf(needle)
    if (at === -1) continue
    const start = from ? from[at] : at
    const endSource = from ? from[at + needle.length - 1] : at + needle.length - 1
    if (!match || start < match.start) match = { start, end: endSource + (body.codePointAt(endSource) > 0xffff ? 2 : 1) }
  }
  if (!match) return undefined
  let start = stepBack(body, match.start, before)
  let end = stepForward(body, match.end, after)
  // Keep decomposed accents attached to their base character when a strict
  // context limit lands on either side of the combining mark.
  while (start > 0 && combiningMarkAt(body, start)) start = stepBack(body, start, 1)
  while (end < body.length && combiningMarkAt(body, end)) end = stepForward(body, end, 1)
  let result = body.slice(start, end).trim()
  if (start > 0) result = '…' + result
  if (end < body.length) result += '…'
  return result
}
export const kc = k => `var(--k-${k})`

/** A provider's name in the UI's language (v0.9): known services by id,
 * any other File Provider app by its own name. */
export const provName = p => (T.prov && T.prov[p.id]) || p.name
const cloudFolders = { dropbox: 'dropbox', onedrive: 'onedrive', googledrive: 'gdrive', box: 'box', baidunetdisk: 'baidu', baidu: 'baidu', nutstore: 'nutstore', '坚果云': 'nutstore' }
const cloudFolderNames = Object.keys(cloudFolders)
/** "/Library/CloudStorage/OneDrive-Personal/Work" (under home) →
 * "OneDrive › Work"; null for other paths. Known services by the same
 * folder names the engine knows (config::PROVIDERS), so 坚果云's folder reads
 * "Nutstore" in English like its badge. */
export function cloudPath(rest) {
  const m = rest.match(/^\/Library\/CloudStorage\/([^/]+)(.*)$/)
  if (!m) return null
  const id = m[1].toLowerCase(), base = m[1].split('-')[0]
  const key = cloudFolderNames.find(k => id === k || id.startsWith(k + '-') || id.startsWith(k + ' '))
  return provName({ id: key ? cloudFolders[key] : '', name: base }) + (m[2] ? ' › ' + m[2].slice(1).replaceAll('/', ' › ') : '')
}

function decorativeIcons(value) {
  if (typeof value === 'string') return value.replaceAll('<svg ', '<svg aria-hidden="true" focusable="false" ')
  if (Array.isArray(value)) return value.map(decorativeIcons)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, decorativeIcons(child)]))
  return value
}
const ICON = decorativeIcons({
  timeline: '<svg viewBox="0 0 24 24"><path d="M12 3v18"/><circle cx="12" cy="7" r="2"/><circle cx="12" cy="16" r="2"/><path d="M14 7h6M4 16h6"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>',
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/></svg>',
  collections: '<svg viewBox="0 0 24 24"><path d="M12 3 3 7.5l9 4.5 9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 18 9 12l6-6"/></svg>',
  c: {
    invoices: '<svg viewBox="0 0 24 24"><path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/></svg>',
    contracts: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8 17c1.5-2 2.5-2 3 0s1.5 1 2.5-1M8 12h5"/></svg>',
    ids: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="9" cy="11" r="2.2"/><path d="M5.8 16c.6-1.6 1.8-2.4 3.2-2.4s2.6.8 3.2 2.4M14.5 10h4M14.5 13.5h3"/></svg>',
    screenshots: '<svg viewBox="0 0 24 24"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><rect x="8" y="8" width="8" height="8" rx="1.5"/></svg>',
    resumes: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><circle cx="12" cy="11" r="2.3"/><path d="M8.5 17c.7-1.7 2-2.5 3.5-2.5s2.8.8 3.5 2.5"/></svg>',
  },
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  recent: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  insights: '<svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  dupes: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  forgotten: '<svg viewBox="0 0 24 24"><path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4"/></svg>',
  large: '<svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
  shield: '<svg viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
  settings: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  cloud: '<svg viewBox="0 0 24 24"><path d="M7 18h10.5a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.4 9.6 4.2 4.2 0 0 0 7 18Z"/><path d="M12 11v5m-2.2-2.2L12 16l2.2-2.2"/></svg>',
  drive: '<svg viewBox="0 0 24 24"><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M5 13 7.5 5h9L19 13M7 16.5h.01"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  k: {
    document: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
    pdf: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8.5 16c2-1 5-5 4-7.5s-2 1-1 3.5 3.5 4 4.5 3.5"/></svg>',
    spreadsheet: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/></svg>',
    presentation: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8M8 12l3-3 2 2 3-3"/></svg>',
    image: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-9 9"/></svg>',
    video: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="14" height="14" rx="2.5"/><path d="m17 10 4-2.5v9L17 14"/></svg>',
    audio: '<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
    ebook: '<svg viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/></svg>',
    design: '<svg viewBox="0 0 24 24"><path d="m12 19 7-7 3 3-7 7z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18z"/><circle cx="11" cy="11" r="2"/></svg>',
    archive: '<svg viewBox="0 0 24 24"><path d="M21 8v13H3V8"/><path d="M1 3h22v5H1zM12 12v6M10 12h4"/></svg>',
  },
})
export { ICON }

/** "auto" follows macOS; "light" / "dark" pin the palette (styles.css). */
export function applyTheme(theme) {
  const el = document.documentElement
  if (theme === 'light' || theme === 'dark') el.dataset.theme = theme
  else delete el.dataset.theme
}

/** Smart collections in display order, each with its hue. */
export const COLLECTIONS = [
  ['invoices', '#fbbf24'], ['contracts', '#60a5fa'], ['ids', '#34d399'], ['screenshots', '#22d3ee'], ['resumes', '#f472b6'],
]
