// Both windows send the original filter syntax to the same native parser.
export function keywordRequest(query, limit, { kinds = [], sort = 'relevance', offset = 0, group, matchMode, matchCase, wholeWord } = {}) {
  const scope = matchMode === 'text' ? { text_match: { case_sensitive: !!matchCase, whole_word: !!wholeWord } }
    : matchMode === 'names' ? { names_only: true } : {}
  return { query: query.trim(), ...scope, kinds: [...kinds], sort, limit, offset, ...(group ? { group } : {}) }
}

// Opening an external query starts a new search. In particular, "See all"
// from the quick panel must not inherit a previous sort, filter or mode.
export function externalSearch({ query = '', mode = 'search' }) {
  return { query: query.trim(), semantic: mode === 'ask', kinds: new Set(), sort: 'relevance', offset: 0 }
}
