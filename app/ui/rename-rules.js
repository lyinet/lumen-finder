// All names for one review use the same local calendar day and the selection's
// original order. A skipped row keeps its number so later names cannot drift.
const digits = value => /^[0-9]{1,9}$/.test(String(value))
const pad = value => String(value).padStart(2, '0')

function datePart(date, compact) {
  const year = date.getFullYear()
  if (!Number.isFinite(year) || year < 0 || year > 9999) return null
  return [String(year).padStart(4, '0'), pad(date.getMonth() + 1), pad(date.getDate())].join(compact ? '' : '-')
}

function transform(stem, mode) {
  if (mode === 'upper') return stem.toUpperCase()
  if (mode === 'lower') return stem.toLowerCase()
  if (mode === 'titleCase') return stem.toLowerCase().replace(/\p{L}[\p{L}\p{M}\p{N}]*/gu, word => {
    const first = String.fromCodePoint(word.codePointAt(0))
    return first.toUpperCase() + word.slice(first.length)
  })
  return stem
}

export function ruleError({ find, replacement, numbering, start = 1, width = 3 }, count) {
  if (replacement && !find) return 'needFind'
  if (numbering && (!digits(start) || Number(start) + count - 1 > 999999999 || !/^[1-9]$/.test(String(width)))) {
    return 'badNumber'
  }
  return ''
}

export function renameItems(files, rules, now = new Date()) {
  const { prefix = '', suffix = '', find = '', replacement = '', caseMode, dateMode, dateFormat,
    numbering, start = 1, width = 3 } = rules
  const error = ruleError(rules, files.length)
  if (error) throw new RangeError(error)
  const compact = dateFormat === 'compact'
  const today = datePart(now, compact)
  return files.map(({ id, path, mtime }, index) => {
    const original = path.slice(path.lastIndexOf('/') + 1)
    const dot = original.lastIndexOf('.')
    const end = dot > 0 && dot < original.length - 1 ? dot : original.length
    const stem = original.slice(0, end)
    const base = transform(find ? stem.split(find).join(replacement) : stem, caseMode)
    const date = dateMode === 'today' ? today : dateMode === 'modified'
      ? (Number.isFinite(mtime) ? datePart(new Date(mtime * 1000), compact) : null) : ''
    const number = numbering ? String(Number(start) + index).padStart(Number(width), '0') : ''
    const body = [base, date, number].filter(Boolean).join('-')
    const next = prefix + body + suffix
    return { id, path, name: date !== null && next.trim() ? next + original.slice(end) : '' }
  })
}

const invalidCharacter = /[\p{Cc}/\\:*?"<>|]/u

export function invalidCharacters(name) {
  return [...new Set([...name].filter(ch => invalidCharacter.test(ch)))].map(ch =>
    /\p{Cc}/u.test(ch) ? 'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') : ch
  ).join(' ')
}

export function nameIssue(name) {
  if (!name.trim() || ['.', '..'].includes(name.trim())) return 'emptyName'
  if (invalidCharacter.test(name)) return 'characters'
  if (new TextEncoder().encode(name).length > 255) return 'tooLong'
  return ''
}
