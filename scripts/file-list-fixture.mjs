// Import after installing the synthetic preview storage and window.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

export let modal
export function element(html = '') {
  const nodes = new Map(), classes = new Set()
  const item = {
    html, dataset: {}, style: {}, handlers: {}, innerHTML: '', parentElement: null,
    classList: { add: k => classes.add(k), remove: k => classes.delete(k), contains: k => classes.has(k) },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 160, height: 180 }),
    getAttribute(k) { return this[k] },
    setAttribute(k, v) { this[k] = v },
    querySelector(k) {
      if (!nodes.has(k)) nodes.set(k, element())
      nodes.get(k).parentElement = this
      return nodes.get(k)
    },
    querySelectorAll(k) {
      if (k !== '[data-order]' || !html.includes('data-order=')) return []
      return ['recent', 'frequent'].map(order => {
        const btn = item.querySelector(`[data-order="${order}"]`)
        btn.dataset.order = order
        return btn
      })
    },
    closest: () => null,
    addEventListener(k, listener) { this.handlers[k] = listener },
    removeEventListener(k) { delete this.handlers[k] },
    remove() { modal = null },
    focus() { document.activeElement = this },
  }
  return item
}
globalThis.document = {
  body: { classList: { add() {} }, append(node) { modal = node } }, documentElement: {},
  querySelector: () => null, getElementById: () => null,
  createElement: () => ({ set innerHTML(html) { this.content = { firstElementChild: element(html) } } }),
}
const app = new URL('../app/ui/app.js', import.meta.url)
const hooks = registerHooks({
  load(url, context, next) {
    if (url !== app.href) return next(url, context)
    const source = readFileSync(app, 'utf8')
    const end = source.indexOf('\nstartupFrame()')
    assert.ok(end > 0)
    return { format: 'module', shortCircuit: true, source: source.slice(0, end) + `
      export { searchHistoryView, fileListDialog, refreshFavorites, bindRows, rowHTML, state, act }
      export const notices = []
      toast = text => notices.push(text)
    ` }
  },
})
export const ui = await import(app).finally(() => hooks.deregister())
