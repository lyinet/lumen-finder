// Pure keyboard rules shared by the main window and the quick panel.
// Keeping the decision table free of DOM calls makes keyboard regressions
// testable in Node without a browser or a native Tauri window.
export function moveSelection(index, count, delta) {
  if (!count) return 0
  return Math.max(0, Math.min(count - 1, index + delta))
}

export function rovingTabIndex(count, selected) {
  return Array.from({ length: count }, (_, index) => index === selected ? 0 : -1)
}

export function keyboardAction({ key, metaKey = false, ctrlKey = false, shiftKey = false }, {
  hasSelection = false, hasQuery = false, targetIsSearch = false, cursorAtStart = false, quick = false,
} = {}) {
  if (key === 'Escape') return hasQuery ? 'clear-query' : 'close'
  if (key === 'ArrowDown' || (ctrlKey && key.toLowerCase() === 'n')) return 'next'
  if (key === 'ArrowUp' || (ctrlKey && key.toLowerCase() === 'p')) return 'previous'
  if (key === ' ' && hasSelection && (!targetIsSearch || !hasQuery || shiftKey || cursorAtStart)) return 'preview'
  if (key === 'Enter') return hasSelection ? (metaKey ? 'reveal' : 'open') : null
  if (quick && metaKey && key.toLowerCase() === 'o') return hasQuery ? 'show-all' : null
  if (metaKey && key.toLowerCase() === 'c' && hasSelection) return 'copy'
  if (quick && metaKey && key.toLowerCase() === 'y' && hasSelection) return 'preview'
  return null
}
