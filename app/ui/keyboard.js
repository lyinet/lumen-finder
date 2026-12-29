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
  if (key === 'n' || key === 'N') return event.ctrlKey ? 'next' : null
  if (key === 'p' || key === 'P') return event.ctrlKey ? 'previous' : null
  return null
}

// Home and End edit text while the field owns focus, otherwise they jump
// between the endpoints of the result list.
function jumpAction(key, hasSelection, targetIsSearch) {
  if (!hasSelection || targetIsSearch) return null
  return key === 'Home' ? 'first' : 'last'
}

// A native keydown identifies the focused field or option. Synthetic events
// can be dispatched on a row while the caret is still in the field.
export function searchHasFocus(event, input, selection) {
  if (event.isTrusted) {
    const target = event.target
    if (target === input) return true
    if (target && target === selection?.row) return false
  }
  return input.ownerDocument.activeElement === input
}

// Only text editing and query-dependent commands need the input's DOM state.
export function searchKeyAction(event, input, hasSelection, quick = false, selection = null) {
  const { key, target } = event
  // Only the option itself is known to be a row. Its controls keep their keys.
  if (target !== input && key !== 'Escape' && target !== selection?.row &&
      target?.closest?.('button, a, select, textarea, [contenteditable="true"]')) return null
  const move = movementAction(key, event)
  if (move) return move
  if (key === 'Home' || key === 'End') {
    return jumpAction(key, hasSelection, hasSelection && searchHasFocus(event, input, selection))
  }
  // Leave caret movement, Tab and ordinary typing to the focused control.
  if (key !== ' ' && key !== 'Escape' && key !== 'Enter' && !event.metaKey) return null
  // Only ordinary Space inside the field depends on the query text.
  const targetIsSearch = key === ' ' && hasSelection && !event.shiftKey && searchHasFocus(event, input, selection)
  const cursorAtStart = targetIsSearch && input.selectionStart === 0
  const checkQuery = key === 'Escape' || (targetIsSearch && !cursorAtStart) || (quick && event.metaKey && key.toLowerCase() === 'o')
  return commandAction(event, {
    hasSelection, quick, targetIsSearch, cursorAtStart,
    hasQuery: checkQuery && (quick ? !!input.value.trim() : !!input.value),
  })
}

export function keyboardAction(event, options = {}) {
  if (event.key !== 'Escape' && options.targetIsControl) return null
  if (event.key === 'Home' || event.key === 'End') return jumpAction(event.key, options.hasSelection, options.targetIsSearch)
  return movementAction(event.key, event) || commandAction(event, options)
}

function commandAction({ key, metaKey = false, shiftKey = false }, {
  hasSelection = false, hasQuery = false, targetIsSearch = false, cursorAtStart = false, quick = false,
}) {
  if (key === 'Escape') return hasQuery ? 'clear-query' : 'close'
  if (key === ' ' && hasSelection && (!targetIsSearch || !hasQuery || shiftKey || cursorAtStart)) return 'preview'
  if (key === 'Enter') return hasSelection ? (metaKey ? 'reveal' : 'open') : null
  if (quick && metaKey && key.toLowerCase() === 'o') return hasQuery ? 'show-all' : null
  if (metaKey && key.toLowerCase() === 'c' && hasSelection) return 'copy'
  if (quick && metaKey && key.toLowerCase() === 'y' && hasSelection) return 'preview'
  return null
}
