// Keep the preview index and the editor aligned with config/index_exclusions.rs.
const asciiLower = text => text.replace(/[A-Z]/g, ch => ch.toLowerCase())
export function prepareExclusions(rules) {
  const seen = new Set()
  return rules.map(rule => {
    const kind = rule?.kind
    let value = typeof rule?.value === 'string' ? rule.value.trim().normalize('NFC') : ''
    if (!value || /[\p{Cc}\p{Cs}]/u.test(value)) throw new Error('invalid_exclusion')
    if (kind === 'path') {
      if (value.includes('//')) throw new Error('invalid_exclusion')
      if (value !== '/') value = value.replace(/\/$/, '')
      if (!value.startsWith('/') || (value !== '/' && value.slice(1).split('/').some(p => !p || p === '.' || p === '..'))) {
        throw new Error('invalid_exclusion')
      }
    } else if (kind === 'folder') {
      if (['.', '..'].includes(value) || /[/*\\]/.test(value)) throw new Error('invalid_exclusion')
    } else if (kind === 'extension') {
      value = asciiLower(value.replace(/^\*?\./, ''))
      if (!value || /[./*\\\s]/.test(value)) throw new Error('invalid_exclusion')
    } else throw new Error('invalid_exclusion')
    const key = kind + ':' + value
    if (seen.has(key)) throw new Error('duplicate_exclusion')
    seen.add(key)
    return { kind, value }
  })
}

export function indexExcluded(rules, raw, directory = false) {
  if (!rules.length) return false
  const path = raw.normalize('NFC')
  const parts = path.split('/')
  const name = directory ? '' : parts.pop().replace(/^\.([^.].*)\.icloud$/, '$1')
  const logical = directory ? path : parts.join('/') + '/' + name
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? asciiLower(name.slice(dot + 1)) : ''
  return rules.some(({ kind, value }) => kind === 'path'
    ? value === '/' || path === value || logical === value || path.startsWith(value + '/')
    : kind === 'folder' ? parts.includes(value) : ext === value)
}

// Simulate pruning the first matching directory in each virtual branch.
// Count its descendants only when the containing folder would be visited.
export function previewExclusionHits(rules, files) {
  if (!rules.length) return 0
  const skipped = new Set()
  let count = 0
  for (const { path } of files) {
    let dir = '/'
    const parts = path.split('/').slice(1, -1)
    for (const part of parts) {
      dir = dir === '/' ? '/' + part : dir + '/' + part
      if (indexExcluded(rules, dir, true)) {
        skipped.add(dir)
        break
      }
    }
    if (!skipped.has(dir) && indexExcluded(rules, path)) count++
  }
  return count + skipped.size
}

export function previewExclusionStore(key, visible, publish, storage = globalThis.localStorage) {
  let nextTicket = 0, review
  const read = () => prepareExclusions(JSON.parse(storage.getItem(key) ?? '[]'))
  const impact = rules => visible().filter(file => indexExcluded(rules, file.path)).length
  const check = expected => {
    if (JSON.stringify(read()) !== JSON.stringify(expected)) throw new Error('exclusions_changed')
  }
  return {
    read,
    async previewExclusions(expected, draft) {
      check(expected)
      const rules = prepareExclusions(draft), count = impact(rules)
      review = { expected: structuredClone(expected), rules, count, ticket: ++nextTicket }
      return { ticket: review.ticket, count }
    },
    async applyExclusions(ticket) {
      const apply = () => {
        if (!review || review.ticket !== ticket) throw new Error('exclusion_preview_changed')
        const { expected, rules, count } = review
        check(expected)
        if (impact(rules) !== count) {
          review = null
          throw new Error('exclusion_preview_changed')
        }
        storage.setItem(key, JSON.stringify(rules))
        review = null
        return publish(rules)
      }
      return globalThis.navigator?.locks?.request ? navigator.locks.request(storage.lockKey || key, async () => apply()) : apply()
    },
  }
}
