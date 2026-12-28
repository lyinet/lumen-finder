// Keyboard rules shared by the main window and the quick panel.
// Keeping the decision table free of DOM calls makes keyboard regressions
// testable in Node without a browser or a native Tauri window.
export function moveSelection(index, count, delta) {
  if (!count) return 0
  return Math.max(0, Math.min(count - 1, index + delta))
}

export function rovingTabIndex(count, selected) {
  return Array.from({ length: count }, (_, index) => index === selected ? 0 : -1)
}

// Resolve repeated movement before assembling the text-editing options.
function movementAction(key, event) {
  if (key === 'ArrowDown') return 'next'
  if (key === 'ArrowUp') return 'previous'
  if (event.ctrlKey) {
    if (key === 'n' || key === 'N') return 'next'
    if (key === 'p' || key === 'P') return 'previous'
  }
  return null
}

// Only text editing and query-dependent commands need the input's DOM state.
export function searchKeyAction(event, input, hasSelection, quick = false) {
  const { key, target } = event
  if (key !== 'Escape' && target !== input && target?.closest?.('button, a, select, textarea, [contenteditable="true"]')) return null
  const move = movementAction(key, event)
  if (move) return move
  const checkFocus = key === 'Home' || key === 'End' || key === ' '
  const checkQuery = key === 'Escape' || key === ' ' || (quick && event.metaKey && key.toLowerCase() === 'o')
  return commandAction(event, {
    hasSelection, quick,
    targetIsSearch: checkFocus && input.ownerDocument.activeElement === input,
    hasQuery: checkQuery && (quick ? !!input.value.trim() : !!input.value),
    cursorAtStart: key === ' ' && input.selectionStart === 0,
  })
}

export function keyboardAction(event, options = {}) {
  if (event.key !== 'Escape' && options.targetIsControl) return null
  return movementAction(event.key, event) || commandAction(event, options)
}

function commandAction({ key, metaKey = false, shiftKey = false }, {
  hasSelection = false, hasQuery = false, targetIsSearch = false, cursorAtStart = false, quick = false,
}) {
  if (key === 'Escape') return hasQuery ? 'clear-query' : 'close'
  // Home and End move within the text field while it owns focus. A focused
  // result is a roving list item, so those keys can jump to the first or last
  // result without stealing normal text-editing behavior.
  if (key === 'Home' && !targetIsSearch && hasSelection) return 'first'
  if (key === 'End' && !targetIsSearch && hasSelection) return 'last'
  if (key === ' ' && hasSelection && (!targetIsSearch || !hasQuery || shiftKey || cursorAtStart)) return 'preview'
  if (key === 'Enter') return hasSelection ? (metaKey ? 'reveal' : 'open') : null
  if (quick && metaKey && key.toLowerCase() === 'o') return hasQuery ? 'show-all' : null
  if (metaKey && key.toLowerCase() === 'c' && hasSelection) return 'copy'
  if (quick && metaKey && key.toLowerCase() === 'y' && hasSelection) return 'preview'
  return null
}
