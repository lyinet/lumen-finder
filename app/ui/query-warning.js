import { T } from './i18n.js'
import { analyzeQuery } from './query-syntax.js'

export function syntaxIssueText(issue) {
  if (issue.type === 'expression') return T.builder[issue.code] || T.builder.syntax
  if (issue.type === 'unknown_key') return T.syntax_unknown(issue.key)
  if (issue.type === 'kind_value') return T.syntax_kind_invalid(issue.value)
  if (issue.type === 'ext_value') return T.syntax_ext_invalid(issue.value)
  if (issue.type === 'date_value') return T.syntax_date_invalid(issue.value)
  if (issue.type === 'size_value') return T.syntax_size_invalid(issue.token)
  if (issue.type === 'quotes') return T.syntax_quotes_invalid
  return T.syntax_missing_value(issue.key)
}

export function showQueryWarning(panel, input, query, openHelp) {
  if (!panel) return
  const issue = analyzeQuery(query)
  panel.replaceChildren()
  panel.hidden = !issue
  input?.setAttribute('aria-invalid', String(!!issue))
  if (!issue) return

  const text = document.createElement('span')
  text.textContent = syntaxIssueText(issue)
  panel.append(text)
  function action(label, run) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.onclick = run
    panel.append(button)
  }
  if (input) {
    // Count characters for display, retain UTF-16 offsets for DOM selection.
    const position = [...query.slice(0, issue.start)].length + 1
    action(T.syntax_locate(position), () => {
      if (input.value !== query) return
      input.focus()
      input.setSelectionRange(issue.start, issue.end)
    })
  }
  if (openHelp) action(T.syntax_help, openHelp)
}
