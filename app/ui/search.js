// Both windows send the original filter syntax to the same native parser.
export function keywordRequest(query, limit, { kinds = [], sort = 'relevance', offset = 0, group } = {}) {
  return { query: query.trim(), kinds: [...kinds], sort, limit, offset, ...(group ? { group } : {}) }
}

// Opening an external query starts a new search. In particular, "See all"
// from the quick panel must not inherit a previous sort, filter or mode.
export function externalSearch({ query = '', mode = 'search' }) {
  return { query: query.trim(), semantic: mode === 'ask', kinds: new Set(), sort: 'relevance', offset: 0 }
}
