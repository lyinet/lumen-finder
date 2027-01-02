export const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild }
const focusable = root => [...root.querySelectorAll('button:not(:disabled):not([hidden]), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])')]
  .filter(item => !item.closest('[hidden]'))
export function trapFocus(root, close, initial) {
  const onKey = e => {
    e.stopPropagation()
    if (e.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      if (!e.repeat) close()
      return
    }
    if (e.key !== 'Tab') return
    const items = focusable(root)
    if (!items.length) return
    const first = items[0], last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }
  root.addEventListener('keydown', onKey)
  const items = focusable(root)
  setTimeout(() => (initial ? root.querySelector(initial) : items[0])?.focus(), 0)
  return () => root.removeEventListener('keydown', onKey)
}
