// Shared by the main window and the quick-search panel.
import { LANG, T } from './i18n.js'

export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export function bytes(n) {
  if (n < 1024) return `${n} B`
  const u = ['KB', 'MB', 'GB', 'TB']; let i = -1
  do { n /= 1024; i++ } while (n >= 1024 && i < u.length - 1)
  return `${n >= 100 ? n.toFixed(0) : n.toFixed(1)} ${u[i]}`
}
export function ago(ts) {
  const s = Date.now() / 1000 - ts
  if (s < 60) return T.ago.now
  if (s < 3600) return T.ago.m(Math.floor(s / 60))
  if (s < 86400) return T.ago.h(Math.floor(s / 3600))
  if (s < 172800) return T.ago.y
  if (s < 30 * 86400) return T.ago.d(Math.floor(s / 86400))
  return new Date(ts * 1000).toLocaleDateString(LANG, { year: 'numeric', month: 'short', day: 'numeric' })
}
// Latin letters without accents, lower-cased, as the engine folds names
// (lumen_core::fold); other scripts keep their marks (が stays が).
const SPELLED = { 'ß': 'ss', 'ẞ': 'ss', 'æ': 'ae', 'Æ': 'ae', 'œ': 'oe', 'Œ': 'oe', 'ø': 'o', 'Ø': 'o', 'ł': 'l', 'Ł': 'l', 'đ': 'd', 'Đ': 'd', 'ð': 'd', 'Ð': 'd', 'þ': 'th', 'Þ': 'th', 'ı': 'i', 'ħ': 'h', 'Ħ': 'h' }
export function fold(c) {
  const n = c.codePointAt(0)
  if (n >= 0x300 && n <= 0x36f) return ''
  if (!((n >= 0xc0 && n <= 0x24f) || (n >= 0x1e00 && n <= 0x1eff))) return c.toLowerCase()
  return SPELLED[c] ?? c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}
/** The folded text, and for each of its UTF-16 units the index in `s` of
 * the character it came from. */
function foldMap(s) {
  let text = ''; const from = []
  for (let i = 0; i < s.length;) {
    const c = String.fromCodePoint(s.codePointAt(i)), f = fold(c)
    text += f; for (let k = 0; k < f.length; k++) from.push(i)
    i += c.length
  }
  return { text, from }
}
export function highlight(name, terms) {
  // Matched on the plain name, escaped piece by piece: matching the escaped
  // text marked inside entities ("amp" in &amp;) and inside the <mark> tags
  // an earlier word had added ("mark").
  name = String(name)
  const words = terms.filter(t => !t.includes(':') && !/^[<>]/.test(t)).map(t => t.replace(/"/g, '')).filter(Boolean)
  const on = new Array(name.length).fill(false)
  // Accents do not matter (v0.9: "resume" matches "Résumé"): match on the
  // folded name and mark the original characters each folded one came from.
  const { text, from } = foldMap(name)
  for (const w of words) {
    const fw = foldMap(w).text
    if (!fw) continue
    for (let at = text.indexOf(fw); at !== -1; at = text.indexOf(fw, at + fw.length)) {
      for (let i = from[at]; i < from[at + fw.length - 1] + 1; i++) on[i] = true
    }
  }
  // The rest of a marked character: the second half of a surrogate pair,
  // or an accent stored decomposed after its letter (folded to nothing).
  for (let i = 1; i < name.length; i++) {
    const u = name.charCodeAt(i)
    if (on[i - 1] && !on[i] && ((u >= 0xdc00 && u <= 0xdfff) || (u >= 0x300 && u <= 0x36f))) on[i] = true
  }
  let out = '', i = 0
  while (i < name.length) {
    let j = i; while (j < name.length && on[j] === on[i]) j++
    out += on[i] ? `<mark>${esc(name.slice(i, j))}</mark>` : esc(name.slice(i, j)); i = j
  }
  return out
}
export const kc = k => `var(--k-${k})`

/** A provider's name in the UI's language (v0.9): known services by id,
 * any other File Provider app by its own name. */
export const provName = p => (T.prov && T.prov[p.id]) || p.name
/** "/Library/CloudStorage/OneDrive-Personal/Work" (under home) →
 * "OneDrive › Work"; null for other paths. Known services by the same
 * folder names the engine knows (config::PROVIDERS), so 坚果云's folder reads
 * "Nutstore" in English like its badge. */
export function cloudPath(rest) {
  const m = rest.match(/^\/Library\/CloudStorage\/([^/]+)(.*)$/)
  if (!m) return null
  const id = m[1].toLowerCase(), base = m[1].split('-')[0]
  const known = { dropbox: 'dropbox', onedrive: 'onedrive', googledrive: 'gdrive', box: 'box', baidunetdisk: 'baidu', baidu: 'baidu', nutstore: 'nutstore', '坚果云': 'nutstore' }
  const key = Object.keys(known).find(k => id === k || id.startsWith(k + '-') || id.startsWith(k + ' '))
  return provName({ id: key ? known[key] : '', name: base }) + (m[2] ? ' › ' + m[2].slice(1).replaceAll('/', ' › ') : '')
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
