// Only persist search predicates. Page offsets, selections, hit counts and
// expansion state belong to a window, never to a dynamic collection.
import { resultTypes } from './result-types.js'
import { periods, refreshPeriod } from './result-timeline.js'

const text = value => typeof value === 'string' && !/[\0\uD800-\uDFFF]/u.test(value)
const bound = value => Number.isSafeInteger(value) && Math.abs(value) <= 8640000000000

export function validTime(time) {
  if (time === null) return true
  const range = time?.range
  if (!range) return false
  if (time.key !== undefined) return periods.includes(time.key) &&
    [range.after, range.before].every(n => n === null || bound(n))
  return bound(range.after) && bound(range.before) && range.after < range.before
}

export function hasResultFilters(scope) {
  return !!scope && (scope.resultType !== 'all' || scope.resultParent != null ||
    !!scope.resultTag || !!scope.resultTime)
}

export function collectionScope({
  matchMode = 'all', matchCase = false, wholeWord = false,
  resultType = 'all', resultParent = null, resultTag = '', resultTime = null,
} = {}) {
  if (!['all', 'names', 'text'].includes(matchMode) || typeof matchCase !== 'boolean' ||
      typeof wholeWord !== 'boolean' || !['all', ...resultTypes].includes(resultType) ||
      !text(resultTag) || !(resultParent === null || text(resultParent)) || !validTime(resultTime)) {
    throw new Error('invalid_preset')
  }
  const scope = {
    matchMode, matchCase: matchMode === 'text' && matchCase, wholeWord: matchMode === 'text' && wholeWord,
    resultType, resultParent, resultTag, resultTime: null,
  }
  if (resultTime) {
    const { key, range: { after, before } } = resultTime
    scope.resultTime = { ...(key && { key }), range: { after, before } }
  }
  return scope
}

export function collectionOptions(row) {
  const options = row.pinned === true ? { pinned: true } : {}
  if (row.scope !== undefined) {
    if (!row.scope || typeof row.scope !== 'object' || Array.isArray(row.scope)) throw new Error('invalid_preset')
    const scope = collectionScope(row.scope)
    if (scope.matchMode !== 'all' || hasResultFilters(scope)) options.scope = scope
  }
  return options
}

export function liveScope(scope) {
  const fields = collectionScope(scope)
  fields.resultTime = refreshPeriod(fields.resultTime)
  return fields
}

export function searchCollection(api, request, scope) {
  if (!hasResultFilters(scope)) return api.search(request)
  const { resultType, resultParent, resultTag, resultTime } = liveScope(scope)
  return api.search(request, resultType, resultParent, resultTag, resultTime?.range)
}
