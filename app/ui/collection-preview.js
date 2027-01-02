import { groupIssue } from './collection-conditions.js'
import { esc } from './common.js'
import { T, LANG } from './i18n.js'
import { hasPresetConditions, presetRequest } from './presets.js'
import { analyzeQuery, tokensFor } from './query-syntax.js'

const SAMPLE_LIMIT = 3
const DEBOUNCE_MS = 250

// Search accepts malformed filters as plain text. For a persistent rule, show
// the exact filter and let the user quote it if they intended a literal.
export function collectionRuleError(rule, describeIssue) {
  const problem = groupIssue(rule.group)
  if (problem) return T.conditions.error(problem.index + 1, T.conditions[problem.code])
  if (!hasPresetConditions(rule)) return T.conditions.empty
  const issue = analyzeQuery(rule.query)
  if (issue) {
    if (issue.type === 'unknown_key') return T.collection_preview_unknown(issue.token)
    if (issue.type === 'missing_value') return T.collection_preview_missing(issue.token)
    return T.collection_preview_invalid(issue.token || '"', describeIssue(issue))
  }
  const tokens = tokensFor(rule.query)
  const blankFilter = tokens.find(t => !t.literal && /^[^:：]+[:：]\s*$/u.test(t.value))
  if (blankFilter) return T.collection_preview_missing(blankFilter.value.trim())
  if (rule.query && !tokens.some(token => token.value.trim())) return T.collection_preview_blank
  return ''
}

// Each dialog owns its timer and revision. Invalidate at input time, not
// when the next search starts, so an older reply cannot fill the debounce gap.
export function collectionPreview(panel, search) {
  const status = panel.querySelector('.preview-status')
  const samples = panel.querySelector('.preview-samples')
  const retry = panel.querySelector('button')
  let timer, revision = 0, previous

  function cancel() {
    clearTimeout(timer)
    revision++
    previous = undefined
  }

  function show(message, state, hits = []) {
    panel.dataset.state = state
    status.textContent = message
    retry.hidden = state !== 'failed'
    samples.innerHTML = hits.slice(0, SAMPLE_LIMIT).map(hit =>
      `<li><bdi>${esc(hit.name)}</bdi><code dir="auto">${esc(hit.path)}</code></li>`
    ).join('')
  }

  function update(rule, error = '') {
    if (!rule) {
      cancel()
      panel.hidden = true
      return
    }
    panel.hidden = false
    const request = presetRequest(rule, SAMPLE_LIMIT)
    const key = JSON.stringify(request)
    if (previous === key) return
    cancel()
    previous = key
    if (error) {
      show(error, rule.query || rule.group ? 'invalid' : 'empty')
      return
    }
    const id = revision
    show(T.collection_preview_loading, 'loading')
    retry.onclick = () => {
      previous = undefined
      update(rule)
    }
    timer = setTimeout(async () => {
      if (id !== revision || panel.isConnected === false) return
      try {
        const { total, hits } = await search(request)
        if (id !== revision || panel.isConnected === false) return
        if (total === 0) show(T.collection_preview_zero, 'zero')
        else show(T.collection_preview_count(Number(total).toLocaleString(LANG)), 'ready', hits)
      } catch {
        if (id === revision && panel.isConnected !== false) show(T.collection_preview_failed, 'failed')
      }
    }, DEBOUNCE_MS)
  }

  return { update, cancel }
}
