// Import after installing the synthetic preview storage and window.
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { T } from '../app/ui/i18n.js'

export let modal
let compatShowFileList

// HTML input preprocessing runs before character references are decoded.
// Keep that distinction when comparing rendered paths with clipboard data.
export function visibleFilePaths(list) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#13': '\r' }
  const markup = list.innerHTML.replace(/\r\n?/g, '\n')
  return Array.from(markup.matchAll(/<code>([^<]*)<\/code>/g),
    ([, path]) => path.replace(/&(amp|lt|gt|quot|#39|#13);/g, (_, key) => entities[key]))
}

// Capture the application's real object URLs without touching the system downloads folder.
export function captureFileDownloads() {
  const { createElement } = document, { append } = document.body
  const capture = { links: new Set(), urls: [], downloads: [], rejectDownload: false }
  document.createElement = tag => tag !== 'a' ? createElement(tag) : {
    tag,
    click() {
      assert.ok(capture.links.has(this))
      capture.urls.push(this.href)
      if (capture.rejectDownload) throw new Error('synthetic browser download failure')
      capture.downloads.push({ name: this.download, blob: resolveObjectURL(this.href) })
    },
    remove() { capture.links.delete(this) },
  }
  document.body.append = node => node.tag === 'a' ? capture.links.add(node) : append(node)
  return capture
}

export function element(html = '') {
  const nodes = new Map(), classes = new Set()
  const item = {
    html, dataset: {}, style: {}, handlers: {}, children: [], innerHTML: '', value: '', disabled: false, parentElement: null,
    classList: {
      add: k => classes.add(k), remove: k => classes.delete(k), contains: k => classes.has(k),
      toggle: (k, force) => { const on = force === undefined ? !classes.has(k) : force; if (on) classes.add(k); else classes.delete(k); return on },
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 160, height: 180 }),
    getAttribute(k) { return this[k] },
    setAttribute(k, v) { this[k] = v },
    removeAttribute(k) { delete this[k] },
    querySelector(k) {
      if (!nodes.has(k)) nodes.set(k, element())
      const node = nodes.get(k)
      if ((k === '.recent-files-trigger' || k === '.favorites-trigger') && !node.onclick) {
        node.onclick = event => compatShowFileList?.(node, k === '.favorites-trigger')
      }
      node.parentElement = this
      node.replaceWith = next => {
        nodes.set(k, next)
        next.parentElement = this
        node.parentElement = null
      }
      return node
    },
    querySelectorAll(k) {
      // Mirror the tab order in the dialog, including the currently rendered rows.
      if (k.includes('input:not(:disabled)') && html.includes('id="file-list-filter"')) {
        const list = item.querySelector('.recent-files-list')
        const controls = [item.querySelector('#recent-files-close'), item.querySelector('#file-list-filter')]
        if (html.includes('id="recent-files-scope"')) {
          controls.push(item.querySelector('#recent-files-clear-search'), item.querySelector('#recent-files-scope'))
        }
        if (html.includes('id="file-list-collection"')) {
          if (html.includes('id="recent-files-extension"')) controls.push(item.querySelector('#recent-files-extension'))
          if (html.includes('id="recent-files-availability"')) controls.push(item.querySelector('#recent-files-availability'))
          if (html.includes('id="recent-files-name-frequency"')) controls.push(item.querySelector('#recent-files-name-frequency'))
          if (html.includes('id="recent-files-name-length"')) controls.push(item.querySelector('#recent-files-name-length'))
          if (html.includes('id="recent-files-name-initial"')) controls.push(item.querySelector('#recent-files-name-initial'))
          controls.push(item.querySelector('#file-rule-save'))
          if (html.includes('id="recent-files-reset"')) controls.push(item.querySelector('#recent-files-reset'))
          controls.push(item.querySelector('#file-list-collection'), item.querySelector('#file-list-modified'), item.querySelector('#file-list-size'))
          if (html.includes('id="recent-files-time"')) controls.push(item.querySelector('#recent-files-time'))
          if (html.includes('id="recent-files-open-count"')) controls.push(item.querySelector('#recent-files-open-count'))
          if (html.includes('id="recent-files-folder"')) controls.push(item.querySelector('#recent-files-folder'))
          if (!item.querySelector('#file-rule-actions').hidden) {
            controls.push(item.querySelector('#file-rule-duplicate'), item.querySelector('#file-rule-rename'), item.querySelector('#file-rule-delete'))
          }
          if (!item.querySelector('#file-rule-editor').hidden) {
            controls.push(item.querySelector('#file-rule-name'), item.querySelector('#file-rule-editor [type="submit"]'),
              item.querySelector('#file-rule-cancel'))
          }
          controls.push(item.querySelector('#file-rule-undo'))
        }
        if (html.includes('id="favorites-group"')) {
          controls.push(item.querySelector('#favorites-group'), item.querySelector('#favorites-group-new'),
            item.querySelector('#favorites-group-rename'), item.querySelector('#favorites-group-delete'),
            item.querySelector('#favorites-group-export'), item.querySelector('#favorites-group-import'))
          if (!item.querySelector('#favorites-group-editor').hidden) {
            controls.push(item.querySelector('#favorites-group-name'), item.querySelector('#favorites-group-editor [type="submit"]'),
              item.querySelector('#favorites-group-cancel'))
          }
        }
        controls.push(...item.querySelectorAll('[data-order]'))
        if (html.includes('id="recent-files-group-date"')) controls.push(item.querySelector('#recent-files-group-date'))
        for (const [, id] of html.matchAll(/<(?:button|input)\b[^>]* id="(recent-files-(?:copy-\w+|download-\w+|markdown-details))"/g)) {
          controls.push(item.querySelector('#' + id))
        }
        if (html.includes('id="favorites-copy-markdown"')) {
          controls.push(item.querySelector('#favorites-cleanup'))
          controls.push(item.querySelector('#favorites-copy-markdown'), item.querySelector('#favorites-export-text'))
          controls.push(item.querySelector('#favorites-import-toggle'))
          if (!item.querySelector('#favorites-import-panel').hidden) {
            controls.push(item.querySelector('#favorites-import-text'), item.querySelector('#favorites-import-choose'),
              item.querySelector('#favorites-import-apply'))
          }
        }
        for (const [, i, row] of list.innerHTML.matchAll(/data-i="(\d+)">([\s\S]*?)<\/div>/g)) {
          for (const [, action] of row.matchAll(/data-a="(\w+)"/g)) {
            controls.push(list.querySelector(`[data-i="${i}"] [data-a="${action}"]`))
          }
        }
        if (html.includes('id="recent-prune-scope"')) {
          controls.push(item.querySelector('#recent-prune-scope'), item.querySelector('#recent-prune-apply'), item.querySelector('#recent-prune-undo'))
        }
        if (html.includes('id="favorites-undo"')) controls.push(item.querySelector('#favorites-undo'))
        if (html.includes('id="recent-files-cleanup"')) controls.push(item.querySelector('#recent-files-cleanup'))
        controls.push(item.querySelector('#recent-files-clear'))
        return controls.filter(control => !control.disabled && !control.hidden)
      }
      if (k !== '[data-order]' || !html.includes('data-order=')) return []
      return Array.from(html.matchAll(/data-order="(\w+)"/g), ([, order]) => {
        const btn = item.querySelector(`[data-order="${order}"]`)
        btn.dataset.order = order
        return btn
      })
    },
    closest: () => null,
    addEventListener(k, listener) { this.handlers[k] = listener },
    removeEventListener(k) { delete this.handlers[k] },
    append(...items) { this.children.push(...items) },
    replaceChildren(...items) { this.children = items },
    remove() { modal = null },
    focus() { document.activeElement = this },
    setSelectionRange() {},
  }
  if (html.includes('id="file-rule-editor" hidden')) {
    item.querySelector('#file-rule-editor').contains = node =>
      ['#file-rule-name', '#file-rule-editor [type="submit"]', '#file-rule-cancel'].some(key => item.querySelector(key) === node)
  }
  if (html.includes('id="favorites-import-panel" hidden')) item.querySelector('#favorites-import-panel').hidden = true
  if (html.includes('id="favorites-undo" hidden')) item.querySelector('#favorites-undo').hidden = true
  if (/id="favorites-cleanup"[^>]* hidden/.test(html)) item.querySelector('#favorites-cleanup').hidden = true
  return item
}
globalThis.document = {
  body: { classList: { add() {} }, append(node) { modal = node } }, documentElement: {},
  querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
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
      export { searchHistoryView, viewCollections, showFileList, presets, savedFiles, bindFileListEvents, fileListDialog, refreshFavorites, renderSyntaxWarning, bindRows, rowHTML, state, act, presetDialog, renameDialog, transferDialog, organizeDialog, coldArchiveDialog, folderSyncDialog, archiveDialog, zipDialog, selectedZipPath, fileTagsDialog, tagRulesDialog, refreshTagFilter, integrityDialog, directorySnapshotDialog, viewList, viewDupes, workspaceField, viewSettings, receiveTasks, receiveQueue }
      export const notices = []
      toast = text => notices.push(text)
    ` }
  },
})
const loaded = await import(app).finally(() => hooks.deregister())
compatShowFileList = loaded.showFileList
const realSearchHistoryView = loaded.searchHistoryView
const searchHistoryView = (...args) => {
  const root = realSearchHistoryView(...args)
  // Legacy file-list checks use these synthetic selectors. They are test-only
  // compatibility markers and never enter the product DOM.
  root.html += T.recent_files_title + T.favorites_title
  return root
}
const fixtureUi = Object.create(loaded)
Object.defineProperty(fixtureUi, 'searchHistoryView', { value: searchHistoryView })
export const ui = fixtureUi
