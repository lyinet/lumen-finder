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

// Only a single Command or Control modifier can claim a numbered shortcut.
export function shortcutNumber(key, event) {
  if (!/^[1-9]$/.test(key) || event.altKey || event.shiftKey ||
      !!event.metaKey === !!event.ctrlKey) return 0
  return Number(key)
}

export function commandShortcut(event) {
  return !event.isComposing && !event.defaultPrevented && !!event.shiftKey && !event.altKey &&
    !!event.metaKey !== !!event.ctrlKey && event.key.toLowerCase() === 'p'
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

function hasQuery(input, quick) {
  return quick ? !!input.value.trim() : !!input.value
}

// Only file results participate. In the field, Space still types and
// Shift+Space still previews. The first range moves focus into the list.
export function quickSelectionAction(event, onRow, selecting) {
  if (event.metaKey || event.ctrlKey || event.altKey) return null
  if (event.key === ' ' && onRow && (selecting || event.shiftKey)) return 'toggle'
  if (!event.shiftKey) return null
  if (event.key === 'ArrowDown') return 'extend-next'
  if (event.key === 'ArrowUp') return 'extend-previous'
  return null
}

// Only text editing and query-dependent commands need the input's DOM state.
export function searchKeyAction(event, input, hasSelection, quick = false, selection = null, key = event.key) {
  const { target } = event
  // Only the option itself is known to be a row. Its controls keep their keys.
  if (target !== input && key !== 'Escape' && target !== selection?.row &&
      target?.closest?.('button, a, select, textarea, [contenteditable="true"]')) return null
  const move = movementAction(key, event)
  if (move) return move
  if (key === 'Home' || key === 'End') {
    return jumpAction(key, hasSelection, hasSelection && searchHasFocus(event, input, selection))
  }
  if (key === ' ') {
    if (!hasSelection) return null
    if (event.shiftKey || !searchHasFocus(event, input, selection) || input.selectionStart === 0) return 'preview'
    return hasQuery(input, quick) ? null : 'preview'
  }
  if (key === 'Escape') return hasQuery(input, quick) ? 'clear-query' : 'close'
  const action = shortcutAction(key, event, hasSelection, quick)
  return action === 'show-all' && !hasQuery(input, quick) ? null : action
}

export function keyboardAction(event, options = {}) {
  const { key } = event
  if (key === 'Escape') return options.hasQuery ? 'clear-query' : 'close'
  if (options.targetIsControl) return null
  if (key === 'Home' || key === 'End') return jumpAction(key, options.hasSelection, options.targetIsSearch)
  if (key === ' ') {
    const editing = options.targetIsSearch && options.hasQuery && !options.cursorAtStart
    return options.hasSelection && (event.shiftKey || !editing) ? 'preview' : null
  }
  const action = movementAction(key, event) || shortcutAction(key, event, options.hasSelection, options.quick)
  return action === 'show-all' && !options.hasQuery ? null : action
}

function shortcutAction(key, event, hasSelection, quick) {
  if (quick && hasSelection && (key === 'ContextMenu' || (key === 'F10' && event.shiftKey))) return 'actions'
  const metaKey = event.metaKey
  if (key === 'Enter') return hasSelection ? (metaKey ? 'reveal' : 'open') : null
  if (!metaKey) return null
  const letter = key.toLowerCase()
  if (quick && letter === 'k' && hasSelection) return 'actions'
  if (quick && letter === 'o') return 'show-all'
  if (letter === 'c' && hasSelection) return 'copy'
  if (quick && letter === 'y' && hasSelection) return 'preview'
  return null
}
