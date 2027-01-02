// Lightweight client-side diagnostics for the shared query language.
// Native search remains the source of truth. These checks only explain input
// that the native parser deliberately keeps as ordinary text.

const KIND_VALUES = new Set([
  'document', 'doc', 'docs', 'text', '文档', '文件',
  'spreadsheet', 'sheet', 'xls', '表格', '試算表',
  'presentation', 'slides', 'ppt', 'keynote', '幻灯片', '演示', '簡報', '投影片',
  'pdf',
  'ebook', 'book', 'books', '电子书', '书', '電子書', '書',
  'audio', 'music', 'song', 'songs', '音乐', '音频', '音樂', '音訊',
  'video', 'videos', 'movie', 'movies', '视频', '电影', '影片', '視頻', '電影',
  'image', 'images', 'photo', 'photos', 'picture', '图片', '照片', '圖片', '相片',
  'archive', 'zip', '压缩包', '壓縮包', '壓縮檔',
  'design', '设计', '設計',
])

const FILTER_KEYS = new Set([
  'kind', 'type', 'is', '类型', '類型',
  'name', '名', '文件名', '檔名', '檔案名稱',
  'ext', '后缀', '後綴', '副檔名',
  'in', 'folder', '在', '資料夾',
  'cloud', '云盘', '雲碟', '雲端', '雲端硬碟', '云', '雲',
  'after', 'since', '之后', '之後', 'before', 'until', '之前',
])

const DATE_KEYS = new Set(['after', 'since', '之后', '之後', 'before', 'until', '之前'])
const KIND_KEYS = new Set(['kind', 'type', 'is', '类型', '類型'])
const EXT_KEYS = new Set(['ext', '后缀', '後綴', '副檔名'])
const URL_KEYS = new Set(['http', 'https', 'file', 'mailto'])

// Keep each original spelling when editing a saved query. In particular a
// quoted literal like "in:Drafts" must never become an executable filter.
export function tokensFor(query, withSource = false) {
  const tokens = []
  let value = '', raw = '', literal = false, opened = false
  const push = () => {
    if (value || opened) {
      const token = { value: value.normalize('NFC'), literal, closed: !opened }
      if (withSource) token.raw = raw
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
        push()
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
  }
  push()
  return tokens
}

function validDate(value) {
  if (!/^\d{4}([./-]\d{1,2}){0,2}$/u.test(value)) return false
  const [y, m = 1, d = 1] = value.split(/[./-]/u).map(Number)
  if (y < 1970 || y > 2100) return false
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() + 1 === m && date.getUTCDate() === d
}

function validSize(value) {
  return /^[=＝]?\d+(?:\.\d+)?(?:b|kb|k|mb|m|gb|g|tb|t)?$/iu.test(value)
    || /^[=＝]?\.\d+(?:b|kb|k|mb|m|gb|g|tb|t)?$/iu.test(value)
}

/** Return the first actionable syntax issue, or null for a valid query. */
export function analyzeQuery(query) {
  for (const token of tokensFor(query)) {
    if (!token.closed) return { type: 'quotes', token: token.value }
    if (token.literal) continue
    const match = token.value.match(/^([^:：]+)[:：](.*)$/u)
    if (match) {
      const key = match[1].toLowerCase(), value = match[2]
      if (!value) return { type: 'missing_value', token: token.value, key }
      if (!FILTER_KEYS.has(key)) {
        if (!URL_KEYS.has(key)) return { type: 'unknown_key', token: token.value, key }
        continue
      }
      if (KIND_KEYS.has(key) && !KIND_VALUES.has(value.toLowerCase())) return { type: 'kind_value', token: token.value, value }
      if (EXT_KEYS.has(key) && !/^\.?[\p{L}\p{N}_-]+$/u.test(value)) return { type: 'ext_value', token: token.value, value }
      if (DATE_KEYS.has(key) && !validDate(value)) return { type: 'date_value', token: token.value, value }
      continue
    }
    const operator = token.value.match(/^[<>＜＞](.*)$/u)
    if (operator && !validSize(operator[1])) return { type: 'size_value', token: token.value }
  }
  return null
}
