import { isExpression, parseExpression } from './query-expression.js'
// The preview, diagnostics and highlighter share the same token grammar.
// Keep bounds and raw UTF-16 positions aligned with search/query.rs.
const aliases = new Map()
for (const group of [
  'document doc docs text 文档 文件', 'spreadsheet sheet xls 表格 試算表', 'presentation slides ppt keynote 幻灯片 演示 簡報 投影片',
  'pdf', 'ebook book books 电子书 书 電子書 書', 'audio music song songs 音乐 音频 音樂 音訊',
  'video videos movie movies 视频 电影 影片 視頻 電影', 'image images photo photos picture 图片 照片 圖片 相片',
  'archive zip 压缩包 壓縮包 壓縮檔', 'design 设计 設計',
]) {
  const [kind, ...rest] = group.split(' ')
  for (const alias of [kind, ...rest]) aliases.set(alias, kind)
}

const DATE_KEYS = new Set(['after', 'since', '之后', '之後', 'before', 'until', '之前'])
const KIND_KEYS = new Set(['kind', 'type', 'is', '类型', '類型'])
const EXT_KEYS = new Set(['ext', '后缀', '後綴', '副檔名'])
const SIZE_KEYS = new Set(['size', '大小', '文件大小', '檔案大小'])
const URL_KEYS = new Set(['http', 'https', 'file', 'mailto'])

// Keep each original spelling when editing a saved query. In particular a
// quoted literal like "in:Drafts" must never become an executable filter.
export function tokensFor(query, withSource = false) {
  const tokens = []
  let value = '', raw = '', literal = false, opened = false, offset = 0
  const push = (end = offset) => {
    if (value || opened) {
      const token = { value: value.normalize('NFC'), literal, closed: !opened }
      if (withSource) Object.assign(token, { raw, start: end - raw.length, end })
      tokens.push(token)
    }
    value = ''; raw = ''; literal = false
  }
  for (const char of String(query || '')) {
    if (char === '"' || char === '“' || char === '”') {
      // Match lumen-core's tokenizer. Only a colon immediately BEFORE
      // the opening quote introduces a quoted filter value.
      if (opened) {
        if (withSource) raw += char
        opened = false
        push(offset + char.length)
      } else {
        if (!/[:：]$/u.test(value)) { push(); literal = true }
        if (withSource) raw += char
        opened = true
      }
    } else if (/\s/u.test(char) && !opened) push()
    else {
      if (withSource) raw += char
      value += char
    }
    offset += char.length
  }
  push()
  return tokens
}

function dateBound(value, end) {
  if (!/^\d{4}([./-]\d{1,2}){0,2}$/.test(value)) return
  const [y, m, d] = value.split(/[./-]/).map(Number)
  const day = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1))
  if (y < 1970 || y > 2100 || day.getUTCFullYear() !== y || day.getUTCMonth() + 1 !== (m ?? 1) || day.getUTCDate() !== (d ?? 1)) return
  if (end) {
    if (!m) day.setUTCFullYear(y + 1)
    else if (!d) day.setUTCMonth(m)
    else day.setUTCDate(d + 1)
  }
  return day.getTime() / 1000
}

function dateWindow(value, nowMs) {
  const relative = /^-?(\d+)(?:d|天)$/u.exec(value)
  if (relative) {
    const n = Number(relative[1])
    if (!n || n > 0xffffffff) return
    const end = (Math.floor(nowMs / 86400000) + 1) * 86400
    return [end - n * 86400, end]
  }
  const parts = value.split('..')
  if (parts.length > 2) return
  const start = dateBound(parts[0], false), end = dateBound(parts.at(-1), true)
  if (start < end) return [start, end]
}

// Files have whole-byte sizes. Convert strict comparisons to inclusive
// integer bounds exactly as the native SQL builder does.
function sizeRange(value) {
  // Match byte_count's unit.trim() without changing the original token span.
  const match = /^([<>＜＞]?)([=＝]?)(\d+(?:\.\d+)?|\.\d+)\s*(b|[kmgt]b?)?$/u.exec(value.trimEnd())
  if (!match) return
  const [, op, equal, n, unit = 'b'] = match
  const bytes = Number(n) * 1024 ** 'bkmgt'.indexOf(unit[0])
  if (bytes >= 2 ** 63) return
  if (!op) return Number.isInteger(bytes) ? [bytes, bytes] : undefined
  if (op === '>' || op === '＞') return [equal ? Math.ceil(bytes) : Math.floor(bytes) + 1, Infinity]
  return [-Infinity, equal ? Math.floor(bytes) : Math.ceil(bytes) - 1]
}

export function readFilter(token, nowMs) {
  if (!token.closed) return { error: 'quotes' }
  if (token.literal) return null
  const text = token.value
  const match = /^([^:：]+)[:：]([\s\S]*)$/u.exec(text)
  const bareSize = /^[<>＜＞]/u.test(text)
  if (!match && !bareSize) return null
  const key = bareSize ? 'size' : match[1].toLowerCase()
  const value = bareSize ? text : match[2]
  if (!value.trim()) return { error: 'missing_value', key }
  const lower = value.toLowerCase()
  if (SIZE_KEYS.has(key)) {
    const range = sizeRange(lower)
    return range ? { field: 'size', range } : { error: 'size_value' }
  }
  if (key === 'date' || key === '日期') {
    const range = dateWindow(lower, nowMs)
    return range ? { field: 'date', range } : { error: 'date_value', value }
  }
  if (DATE_KEYS.has(key)) {
    const end = /^(before|until|之前)$/u.test(key), t = dateBound(value, end)
    if (t === undefined) return { error: 'date_value', value }
    return { field: 'date', range: end ? [-Infinity, t] : [t, Infinity] }
  }
  if (KIND_KEYS.has(key)) {
    return aliases.has(lower) ? { field: 'kind', value: aliases.get(lower) } : { error: 'kind_value', value }
  }
  if (EXT_KEYS.has(key)) {
    if (!/^\.?[\p{L}\p{N}_-]+$/u.test(lower)) return { error: 'ext_value', value }
    return { field: 'ext', value: lower.replace(/^\./, '') }
  }
  if (/^(name|名|文件名|檔名|檔案名稱)$/u.test(key)) return { field: 'name', value }
  if (/^(in|folder|在|資料夾)$/u.test(key)) return { field: 'folder', value: lower }
  if (/^(cloud|云盘|雲碟|雲端|雲端硬碟|云|雲)$/u.test(key)) return { field: 'cloud', value: lower }
  return URL_KEYS.has(key) ? null : { error: 'unknown_key', key }
}

/** Return the first actionable syntax issue, or null for a valid query. */
export function analyzeQuery(query) {
  if (isExpression(query)) {
    try { parseExpression(query); return null }
    catch (error) { return { type: 'expression', code: error.message, start: 0, end: query.length } }
  }
  const now = Date.now()
  for (const token of tokensFor(query, true)) {
    const filter = readFilter(token, now)
    if (filter?.error) {
      const { error: type, ...detail } = filter
      return { type, token: token.value, start: token.start, end: token.end, ...detail }
    }
  }
  return null
}
