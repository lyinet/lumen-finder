import { api } from './bridge.js'
import { bytes, esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'
import { lanes, remainingTriageHits, triageColumns, triageStore } from './result-triage.js'

const pageSize = 30
// Metadata revisions are meaningful only during this app session.
const history = []

export function showTriageBoard({ opener, hits, total, query, selected, readPage, onTagsChanged }) {
  const t = T.triage
  const number = new Intl.NumberFormat(LANG).format
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="tr-title" aria-describedby="tr-help">
    <div class="modal-card matches-card tr-card">
      <div class="matches-head"><h3 id="tr-title">${esc(t.title)}</h3>
        <bdi class="tr-query" title="${esc(query)}">${esc(query)}</bdi>
        <span id="tr-total"></span>
        <button class="btn small" id="tr-load">${esc(t.load)}</button>
        <button class="btn small" id="tr-close">${esc(T.share_close)}</button>
      </div>
      <div id="tr-help">${esc(t.help)}</div>
      <div class="tr-tools">
        <strong id="tr-count" role="status"></strong>
        <button class="btn small" id="tr-clear">${esc(T.selection_clear)}</button>
        <span class="grow"></span><span>${esc(t.move)}</span>
        ${lanes.map((lane, i) => `<button class="btn small" id="tr-move-${lane}" aria-keyshortcuts="${i + 1}"><kbd>${i + 1}</kbd>${esc(t[lane])}</button>`).join('')}
      </div>
      <div class="tr-columns" id="tr-columns">${lanes.map(lane => `
        <section class="tr-column" data-lane="${lane}" aria-labelledby="tr-head-${lane}">
          <div class="tr-heading"><h4 id="tr-head-${lane}">${esc(t[lane])}</h4><span id="tr-size-${lane}"></span></div>
          <input class="tagin" type="search" id="tr-filter-${lane}" aria-label="${esc(t.filter + ' · ' + t[lane])}" placeholder="${esc(t.filter)}">
          <div class="tr-pager">
            <button class="btn small" id="tr-all-${lane}">${esc(t.all)}</button>
            <button class="btn small" id="tr-prev-${lane}" aria-label="${esc(T.board.previous + ' · ' + t[lane])}">‹</button>
            <span id="tr-page-${lane}"></span>
            <button class="btn small" id="tr-next-${lane}" aria-label="${esc(T.board.next + ' · ' + t[lane])}">›</button>
          </div>
          <div class="tr-list" id="tr-list-${lane}" role="list"></div>
        </section>`).join('')}</div>
      <div class="tr-tools">
        <input id="tr-tags" class="tagin" autocomplete="off" aria-label="${esc(T.file_tags.add)}" placeholder="${esc(T.file_tags.add)}">
        <button class="btn primary small" id="tr-tag">${esc(t.tag)}</button>
        <span class="grow"></span><button class="btn small" id="tr-undo">${esc(t.undo)}</button>
      </div>
      <div id="tr-status" tabindex="-1" role="status" aria-live="polite"></div>
    </div></div>`)
  const el = id => modal.querySelector('#tr-' + id)
  const status = el('status'), tag = el('tags'), undo = el('undo'), load = el('load')
  const picked = new Set(selected), filters = {}, pages = {}
  let files = hits.slice(), store, columns, paths, visible, generation = 0
  let busy = false, closed = false, loading = false, changedTags = false

  function close() {
    if (busy || closed) return
    closed = true
    release()
    modal.remove()
    if (changedTags) onTagsChanged()
    if (opener?.isConnected === false || opener?.disabled) document.querySelector('#q')?.focus()
    else opener?.focus()
  }
  document.body.append(modal)
  const release = trapFocus(modal, close, '#tr-filter-review')
  el('close').onclick = close

  function controls() {
    const lock = busy || loading || !store
    el('close').disabled = busy
    el('columns').inert = lock
    tag.disabled = lock
    el('tag').disabled = lock || !picked.size || !tag.value.trim()
    el('clear').disabled = lock || !picked.size
    for (const lane of lanes) el('move-' + lane).disabled = lock || !picked.size
    el('count').textContent = T.selection_count(number(picked.size))
    const kind = store?.undoKind(paths)
    undo.disabled = lock || !kind
    undo.textContent = kind === 'tag' ? t.undoTag : t.undo
    load.hidden = !readPage || files.length >= total
    load.disabled = busy || !store
    load.textContent = loading ? T.cancel : t.load
  }
  function card(file, lane, key) {
    const checked = picked.has(file.path), name = file.name || file.path.split('/').at(-1)
    return `<div class="tr-item" role="listitem">
      <button class="tr-pick" data-pick="${key}" aria-pressed="${checked}" title="${esc(file.path)}">
        <strong><span aria-hidden="true">${checked ? '✓' : '○'}</span> <bdi>${esc(name)}</bdi></strong>
        <bdi class="tr-path">${esc(file.path)}</bdi>
        <span>${esc(bytes(file.size))}</span>
      </button>
      <select class="tagin" data-move="${key}" aria-label="${esc(t.move + ' · ' + file.path)}">
        ${lanes.map(value => `<option value="${value}" ${value === lane ? 'selected' : ''}>${esc(t[value])}</option>`).join('')}
      </select>
    </div>`
  }
  function render(focusPath) {
    generation++
    const data = triageColumns(files, store, filters)
    columns = data.columns
    paths = data.paths
    visible = new Map()
    const matching = new Set()
    for (const { hits } of columns.values()) for (const hit of hits) matching.add(hit.path)
    for (const path of picked) if (!matching.has(path)) picked.delete(path)
    el('total').textContent = t.loaded(number(paths.size), number(total))
    let focusKey
    for (const lane of lanes) {
      const { hits, total } = columns.get(lane)
      const list = el('list-' + lane)
      const last = Math.max(0, Math.ceil(hits.length / pageSize) - 1)
      const index = focusPath ? hits.findIndex(hit => hit.path === focusPath) : -1
      const page = pages[lane] = index < 0 ? Math.min(pages[lane] || 0, last) : Math.floor(index / pageSize)
      el('size-' + lane).textContent = filters[lane]?.trim() ? number(hits.length) + ' / ' + number(total) : number(total)
      el('prev-' + lane).disabled = !page
      el('next-' + lane).disabled = page >= last
      el('page-' + lane).textContent = (page + 1) + ' / ' + (last + 1)
      const all = el('all-' + lane)
      all.disabled = !hits.length
      const checked = !!hits.length && hits.every(hit => picked.has(hit.path))
      all.textContent = checked ? t.none : t.all
      all.setAttribute('aria-label', all.textContent + ' · ' + t[lane])
      list.innerHTML = hits.slice(page * pageSize, (page + 1) * pageSize).map(file => {
        const key = generation + '-' + visible.size
        visible.set(key, file.path)
        if (file.path === focusPath) focusKey = key
        return card(file, lane, key)
      }).join('') || `<div class="tr-empty">${esc(total ? t.noMatch : t.empty)}</div>`
    }
    controls()
    if (focusKey) modal.querySelector('[data-pick="' + focusKey + '"]')?.focus()
    else if (focusPath) el('clear').disabled ? el('filter-review').focus() : el('clear').focus()
  }
  function move(targets, lane, focus) {
    if (!store || closed || busy || loading || !targets.size) return
    try {
      const count = store.move(targets, lane)
      status.textContent = count ? t.moved(number(count), t[lane]) : t.unchanged
    } catch (error) {
      status.textContent = error.message === 'conflict' ? t.conflict : t.storage
    }
    render(focus)
  }

  async function runBatch(undoing) {
    if (closed || busy || loading || !store) return
    const tagging = !undoing || store.undoKind(paths) === 'tag'
    if (undoing ? undo.disabled : el('tag').disabled) return
    busy = true
    status.focus()
    controls()
    status.textContent = T.quick_batch_busy
    try {
      const result = undoing ? await store.undo(api, paths) : await store.tag(api, picked, tag.value)
      if (tagging && result.count) changedTags = true
      if (!undoing) tag.value = ''
      status.textContent = result.storageFailed ? T.file_transfer.storageFailed : undoing ? t.undone(number(result.count))
        : result.count ? t.tagged(number(result.count)) : t.unchanged
    } catch (error) {
      const code = error?.message ?? error
      status.textContent = !tagging ? (code === 'conflict' ? t.conflict : t.storage)
        : code === 'invalid' ? T.file_tags.invalid : code === 'stale' ? (undoing ? T.metadata.undoConflict : T.metadata.stale)
          : T.file_tags.storage
    } finally {
      busy = false
      render()
      if (document.activeElement === status) (undoing && !undo.disabled ? undo : tag).focus()
    }
  }

  let request = 0
  load.onclick = async () => {
    if (busy || closed || !readPage || !store) return
    const id = ++request
    if (loading) {
      loading = false
      status.textContent = ''
      controls()
      return
    }
    loading = true
    controls()
    const active = () => !closed && id === request
    const progress = count => { status.textContent = t.loading(number(count), number(total)) }
    progress(files.length)
    try {
      const next = await remainingTriageHits(files, total, readPage, active, progress)
      if (next && active()) {
        files = next
        status.textContent = ''
      }
    } catch {
      if (active()) status.textContent = t.changed
    } finally {
      if (active()) {
        loading = false
        render()
      }
    }
  }

  el('clear').onclick = () => { picked.clear(); render() }
  tag.oninput = controls
  el('tag').onclick = () => runBatch(false)
  undo.onclick = () => runBatch(true)
  for (const lane of lanes) {
    el('move-' + lane).onclick = () => move(picked, lane)
    const filter = el('filter-' + lane)
    filter.oninput = () => {
      filters[lane] = filter.value
      pages[lane] = 0
      render()
    }
    el('all-' + lane).onclick = () => {
      const { hits } = columns.get(lane)
      const all = hits.every(hit => picked.has(hit.path))
      for (const { path } of hits) all ? picked.delete(path) : picked.add(path)
      render()
    }
    for (const [key, delta] of [['prev', -1], ['next', 1]]) {
      el(key + '-' + lane).onclick = () => {
        pages[lane] += delta
        render()
        el('list-' + lane).scrollTop = 0
      }
    }
    const list = el('list-' + lane)
    list.onclick = event => {
      const path = visible.get(event.target.closest('[data-pick]')?.dataset.pick)
      if (!path || busy || loading) return
      if (picked.has(path)) picked.delete(path)
      else picked.add(path)
      render(path)
    }
    list.onchange = event => {
      const path = visible.get(event.target.dataset.move)
      if (path) move(new Set([path]), event.target.value, path)
    }
  }
  modal.onkeydown = event => {
    if (!store || busy || closed || loading || event.isComposing || event.repeat || event.altKey ||
        ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return
    const path = visible.get(event.target.dataset.pick)
    if (event.target.dataset.pick && !path) return
    if (event.metaKey || event.ctrlKey) {
      if (!event.shiftKey && event.key.toLowerCase() === 'z' && !undo.disabled) {
        event.preventDefault()
        return runBatch(true)
      }
      return
    }
    const lane = lanes[Number(event.key) - 1]
    if (!lane || (!path && !picked.size)) return
    event.preventDefault()
    move(path && !picked.has(path) ? new Set([path]) : picked, lane, path)
  }
  try {
    store = triageStore(globalThis.localStorage, history)
  } catch {
    controls()
    status.textContent = t.storage
    el('close').focus()
    return
  }
  render()
}
