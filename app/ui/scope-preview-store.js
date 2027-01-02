import { activeScope, checkedPreset, indexScope, scopeFilter, scopeKeys } from './scope-presets.js'

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const changed = () => { throw new Error('scope_preset_changed') }

// Migrate only on the first switch. A single localStorage write publishes all
// four lists, and later edits via the original controls update that record.
export function scopePreviewStore(keyFor, defaults, home, visible, settings, publish) {
  const key = keyFor('active_scope')
  const presetsKey = keyFor('scope_presets')
  const lock = run => globalThis.navigator?.locks?.request ? navigator.locks.request(key, async () => run()) : run()
  function stored() {
    const raw = localStorage.getItem(key)
    if (raw == null) return null
    const data = JSON.parse(raw)
    if (!Array.isArray(data?.index_exclusions)) changed()
    return indexScope(data)
  }
  function current() {
    const data = stored()
    if (data) return data
    return indexScope(Object.fromEntries(scopeKeys.map(k => {
      const raw = localStorage.getItem(keyFor(k))
      return [k, raw == null ? defaults[k] : JSON.parse(raw)]
    })))
  }
  const read = () => JSON.parse(localStorage.getItem(presetsKey) ?? '[]').map(checkedPreset)
  const writeScope = scope => localStorage.setItem(key, JSON.stringify(scope))
  function saveList(k, values) {
    const scope = stored()
    if (scope) writeScope(indexScope({ ...scope, [k]: values }))
    else localStorage.setItem(keyFor(k), JSON.stringify(values))
  }
  const check = expected => {
    if (settings().scope_needs_review || !same(current(), expected)) changed()
  }
  const requirePreset = preset => {
    if (!read().some(p => same(p, preset))) changed()
  }
  const impact = scope => {
    const files = visible(), matches = scopeFilter(scope, settings(), home)
    return { total: files.length, outside: files.filter(file => !matches(file)).length, unavailable: [] }
  }
  let review, ticket = 0
  return {
    key, stored, saveList, lock,
    exclusionStorage: {
      getItem: k => {
        const scope = stored()
        return scope ? JSON.stringify(scope.index_exclusions) : localStorage.getItem(k)
      },
      setItem: (_, raw) => saveList('index_exclusions', JSON.parse(raw)),
      lockKey: key,
    },
    async scopePresets() { return read() },
    async editScopePreset(input, remove) {
      const preset = checkedPreset(input)
      return lock(() => {
        const rows = read()
        if (remove) {
          const index = rows.findIndex(p => same(p, preset))
          if (index < 0) changed()
          rows.splice(index, 1)
        } else {
          check(preset.scope)
          if (rows.some(p => p.name === preset.name)) throw new Error('duplicate_scope_name')
          if (activeScope(rows, preset.scope)) throw new Error('duplicate_scope')
          rows.push(preset)
        }
        localStorage.setItem(presetsKey, JSON.stringify(rows))
        review = null
        return rows
      })
    },
    async previewScopePreset(expected, input) {
      const preset = checkedPreset(input)
      check(expected)
      requirePreset(preset)
      if (activeScope([preset], expected)) changed()
      const result = impact(preset.scope)
      review = { preset, expected: structuredClone(expected), result, ticket: ++ticket }
      return { ...structuredClone(result), ticket }
    },
    async applyScopePreset(id) {
      return lock(() => {
        if (!review || id !== review.ticket) changed()
        const { preset, expected, result } = review
        check(expected)
        requirePreset(preset)
        if (!same(impact(preset.scope), result)) { review = null; changed() }
        writeScope(preset.scope)
        review = null
        return publish(preset.scope)
      })
    },
  }
}
