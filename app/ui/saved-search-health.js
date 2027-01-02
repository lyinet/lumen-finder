// Diagnose only the saved rule that was actually launched. Temporary result
// filters, pagination and other saved searches don't participate in repairs.
import { analyzeQuery, tokensFor } from './query-syntax.js'
import { hasPresetConditions, presetFields } from './presets.js'
import { deriveEmptyState } from './empty-state.js'

const folder = /^(?:in|folder|在|資料夾)[:：](.+)$/iu
const kind = /^(?:kind|type|is|类型|類型)[:：]/iu
const filter = /^(?:[<>＜＞]|[\p{L}]+[:：])/u

function folderValue(token) {
  return !token.literal && token.closed && token.value.match(folder)?.[1]
}

export function absoluteFolders(query) {
  return [...new Set(tokensFor(query).map(folderValue).filter(value => value && value.startsWith('/')))]
}

// The original tokens carry their own quotes, including quoted filter values.
// A replacement can remove only the selected condition, never the entire rule.
function rewrite(rule, tokens, drop, replacement = '', kinds = rule.kinds) {
  const query = tokens.map(t => drop(t) ? replacement : t.raw).filter(Boolean).join(' ')
  if (!hasPresetConditions({ ...rule, query, kinds }) || [...query].length > 2000) return null
  return { query, kinds }
}

function folderIssue(reason, rule, tokens, token) {
  const value = folderValue(token)
  const matches = t => folderValue(t) === value
  const issue = { reason, detail: value }
  if (reason === 'offline' || reason === 'unknown') return issue
  issue.change = rewrite(rule, tokens, matches)
  issue.replaceFolder = path => {
    if (!path?.startsWith('/') || /["“”\0\r\n]/u.test(path)) return null
    return rewrite(rule, tokens, matches, `in:"${path}"`)
  }
  return issue
}

const blocked = {
  scope: 'scope_empty_title', permission: 'permission_empty_title', scanning: 'scanning_empty_title',
  'scan-error': 'scan_error_title', 'index-empty': 'index_empty_title',
  'semantic-error': 'semantic_error_title', 'semantic-pending': 'semantic_pending_title',
  'semantic-unavailable': 'semantic_unavailable_title',
}

export async function inspectSavedSearch(api, source, result, snapshot, tasks) {
  const rule = presetFields(source)
  const tokens = tokensFor(rule.query, true)
  const folders = tokens.filter(folderValue)
  if (folders.some(t => folderValue(t).startsWith('/'))) {
    const states = await api.savedSearchFolders(source)
    for (const token of folders) {
      const value = folderValue(token)
      if (!value.startsWith('/')) continue
      const state = states[value]
      if (!['present', 'missing', 'unknown', 'offline'].includes(state)) throw new Error('folder_check')
      if (state !== 'present') return folderIssue(state, rule, tokens, token)
    }
  }
  if ((result.total ?? result.hits.length) > 0) return null

  const bad = tokens.find(t => analyzeQuery(t.raw))
  if (bad) {
    const close = !bad.closed && !analyzeQuery(bad.raw + '"')
    return { reason: 'syntax', detail: bad.raw, action: close ? 'closeQuote' : 'remove',
      change: rewrite(rule, tokens, t => t === bad, close ? bad.raw + '"' : '') }
  }
  const state = deriveEmptyState({ snapshot, tasks, query: rule.query, hasFilter: !!rule.kinds.length, semantic: rule.semantic })
  if (snapshot?.status && blocked[state?.id]) return { reason: 'blocked', title: blocked[state.id] }

  // Kind chips and inline kind: terms form one union. Its unfiltered counts
  // already tell us whether removing it would restore matches.
  const isKind = t => !t.literal && kind.test(t.value)
  const hasKinds = rule.kinds.length || tokens.some(isKind)
  const withoutKinds = hasKinds ? rewrite(rule, tokens, isKind, '', []) : null
  const typesIssue = { reason: 'types', action: 'clearTypes', change: withoutKinds }
  if (!rule.semantic && hasKinds && Object.values(result.kind_counts ?? {}).some(n => n > 0)) return typesIssue

  // Test each folder in isolation. A path fragment with no indexed matches
  // is not evidence that a directory was deleted.
  const unique = [...new Map(folders.map(t => [folderValue(t), t])).values()]
  const probes = unique.map(t => ({ query: t.raw, kinds: [] }))
  const alternatives = []
  if (!rule.semantic) {
    if (withoutKinds && !result.kind_counts) alternatives.push(typesIssue)
    // Bound speculative queries for long imported rules. Each offered edit
    // has been verified against the index with every other constraint held.
    for (const token of tokens) {
      if (alternatives.length >= 8) break
      if (token.literal || isKind(token) || !filter.test(token.value) || /^(https?|file|mailto):/i.test(token.value)) continue
      const change = rewrite(rule, tokens, t => t === token)
      if (change) alternatives.push({ reason: 'restrictive', detail: token.raw, change })
    }
    probes.push(...alternatives.map(a => a.change))
  }
  if (probes.length) {
    const summaries = await api.collectionSummaries(probes)
    if (probes.some((_, i) => !Number.isSafeInteger(summaries?.[i]?.total))) throw new Error('summary_check')
    const unmatched = unique.find((_, i) => summaries[i].total === 0)
    if (unmatched) return folderIssue('unmatched', rule, tokens, unmatched)
    const restored = alternatives.find((_, i) => summaries[unique.length + i].total > 0)
    if (restored) return restored
  }
  if (state?.id === 'content-pending' || state?.id === 'content-error') {
    return { reason: 'blocked', title: state.id === 'content-error' ? 'content_error_title' : 'content_pending_title' }
  }
  return { reason: rule.semantic ? 'semantic' : 'empty' }
}
