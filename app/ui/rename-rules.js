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

const token = /\{(name|parent|seq|date|modified)\}/g

export function ruleError({ find, replacement, regex, template = '', numbering, start = 1, width = 3 }, count) {
  if ((regex || replacement) && !find) return 'needFind'
  if (template && (!template.trim() || /[{}]/.test(template.replace(token, '')))) return 'badTemplate'
  const numbered = template ? template.includes('{seq}') : numbering
  if (numbered && (!digits(start) || Number(start) + count - 1 > 999999999 || !/^[1-9]$/.test(String(width)))) {
    return 'badNumber'
  }
  return ''
}

function parts(path) {
  const slash = path.lastIndexOf('/')
  const original = path.slice(slash + 1)
  const dot = original.lastIndexOf('.')
  const end = dot > 0 && dot < original.length - 1 ? dot : original.length
  return { stem: original.slice(0, end), extension: original.slice(end),
    parent: slash > 0 ? path.slice(path.lastIndexOf('/', slash - 1) + 1, slash) : '' }
}

export function renameStems(files) {
  return files.map(file => parts(file.path).stem)
}

// The browser fixture uses JS regexes on synthetic names only. The desktop
// dialog always supplies replacements from Rust's bounded regex compiler.
export function previewRegex(stems, find, replacement) {
  let pattern, groups
  try {
    if (!find || /\(\?(?:[=!]|<[=!])|\\[1-9]/.test(find)) throw new Error()
    pattern = new RegExp(find, 'gu')
    groups = new RegExp('(?:' + find + ')|', 'u').exec('').length
  } catch { throw new RangeError('badRegex') }
  const reference = /\$(\$|[0-9]+)?/g
  for (const [, key] of replacement.matchAll(reference)) {
    if (!key || (key !== '$' && Number(key) >= groups)) throw new RangeError('badCapture')
  }
  return stems.map(stem => {
    let end = -1
    return stem.replace(pattern, (...match) => {
      const offset = match[groups]
      // regex::captures_iter skips an empty match adjacent to the previous one.
      if (!match[0] && offset === end) return ''
      end = offset + match[0].length
      return replacement.replace(reference, (_, key) => key === '$' ? '$' : match[Number(key)] ?? '')
    })
  })
}

export function renameItems(files, rules, now = new Date(), replaced) {
  const { prefix = '', suffix = '', find = '', replacement = '', caseMode, dateMode, dateFormat,
    template = '', numbering, start = 1, width = 3 } = rules
  const error = ruleError(rules, files.length)
  if (error) throw new RangeError(error)
  if (rules.regex) {
    replaced ??= previewRegex(renameStems(files), find, replacement)
    if (replaced.length !== files.length) throw new RangeError('error')
  }
  const compact = dateFormat === 'compact'
  const today = datePart(now, compact)
  const useSequence = template ? template.includes('{seq}') : numbering
  const useModified = template ? template.includes('{modified}') : dateMode === 'modified'
  return files.map(({ id, path, mtime }, index) => {
    const { stem, extension, parent } = parts(path)
    const name = transform(rules.regex ? replaced[index] : find ? stem.split(find).join(replacement) : stem, caseMode)
    const seq = useSequence ? String(Number(start) + index).padStart(Number(width), '0') : ''
    const modified = useModified && Number.isFinite(mtime) ? datePart(new Date(mtime * 1000), compact) : null
    const date = dateMode === 'today' ? today : dateMode === 'modified' ? modified : ''
    const values = { name, parent, seq, date: today, modified }
    let issue = ''
    // Expand once. Braces and dollar signs from a capture or folder are data.
    const body = template ? template.replace(token, (_, key) => {
      if (key === 'parent' && !parent) issue = 'noParent'
      if (values[key] === null) issue = 'noDate'
      return values[key] ?? ''
    }) : [name, date, numbering && seq].filter(Boolean).join('-')
    if (!template && date === null) issue = 'noDate'
    if (issue) return { id, path, name: '', issue }
    const next = prefix + body + suffix
    return { id, path, name: next.trim() ? next + extension : '' }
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
