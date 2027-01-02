import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'

const filters = ['all', 'format', 'derived', 'folder']
const leaf = path => path.slice(path.lastIndexOf('/') + 1)
const fileText = path => esc(path).replaceAll('\r', '&#13;')

function fileNode(row, index, generation) {
  const t = T.relations
  const badges = [
    row.format && t.format, row.derived && t[row.derived], row.folder && t.folder,
    row.offline && t.offline, row.cloud && T.cloud,
  ].filter(Boolean)
  const action = (name, label) => `<button type="button" class="btn small" data-edge="${index}"
    data-generation="${generation}" data-action="${name}" aria-label="${fileText(label + ' · ' + row.path)}"
    ${row.offline && name !== 'explore' ? 'disabled' : ''}>${esc(label)}</button>`
  return `<div class="relation-node" role="listitem">
    <div class="relation-file">
      <strong><bdi>${fileText(leaf(row.path))}</bdi></strong>
      <bdi class="relation-path">${fileText(row.path)}</bdi>
      <div class="relation-badges">${badges.map(text => `<span>${esc(text)}</span>`).join('')}</div>
    </div>
    <div class="relation-actions">${action('explore', t.explore)}${action('reveal', T.menu_reveal)}${action('open', T.menu_open)}</div>
  </div>`
}

// Changing the center of the graph never changes the search or its selection.
// Use the original path in commands, including when two files share a name.
export function showFileRelations(path, opener, act) {
  const t = T.relations
  const number = new Intl.NumberFormat(LANG).format
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="fr-title" aria-describedby="fr-help">
    <div class="modal-card matches-card relation-card">
      <div class="matches-head">
        <h3 id="fr-title">${esc(t.title)}</h3>
        <button class="btn small" id="fr-back">${esc(T.aria_back)}</button>
        <button class="btn small" id="fr-refresh">${esc(T.board.refresh)}</button>
        <button class="btn small" id="fr-close">${esc(T.share_close)}</button>
      </div>
      <div id="fr-help">${esc(t.help)}</div>
      <div class="relation-filters" role="group" aria-label="${esc(t.filter)}">
        ${filters.map(key => `<button class="btn small" id="fr-${key}" aria-controls="fr-list">${esc(t[key])}</button>`).join('')}
      </div>
      <div id="fr-root" tabindex="-1"></div>
      <div id="fr-list" role="list" aria-label="${esc(t.title)}"></div>
      <div class="modal-acts">
        <span id="fr-status" role="status" tabindex="-1"></span>
        <span class="grow"></span>
        <div id="fr-pages">
          <button class="btn small" id="fr-prev">${esc(T.board.previous)}</button>
          <span id="fr-page"></span>
          <button class="btn small" id="fr-next">${esc(T.board.next)}</button>
        </div>
      </div>
    </div>
  </div>`)
  const el = key => modal.querySelector('#fr-' + key)
  const list = el('list'), root = el('root'), status = el('status')
  const back = el('back'), prev = el('prev'), next = el('next')
  const history = []
  let current = { path, filter: 'all', page: 0 }
  let rows = [], generation = 0, closed = false
  const close = () => {
    if (closed) return
    closed = true
    generation++
    release()
    modal.remove()
    if (opener?.isConnected !== false && !opener?.disabled) opener?.focus()
    else document.querySelector('#q')?.focus()
  }
  document.body.append(modal)
  const release = trapFocus(modal, close, '#fr-all')
  el('close').onclick = close

  function buttons(counts) {
    for (const key of filters) {
      const button = el(key)
      button.setAttribute('aria-pressed', String(current.filter === key))
      button.textContent = counts ? t.count(t[key], number(counts[key])) : t[key]
    }
  }

  async function load(paging) {
    if (closed) return
    const id = ++generation
    if (paging) status.focus()
    rows = []
    list.innerHTML = ''
    list.setAttribute('aria-busy', 'true')
    el('pages').hidden = prev.disabled = next.disabled = true
    back.disabled = history.length === 0
    buttons()
    root.innerHTML = `<strong><bdi>${fileText(leaf(current.path))}</bdi></strong><bdi class="relation-path">${fileText(current.path)}</bdi>`
    status.textContent = t.loading
    try {
      const data = await api.fileRelations({ ...current })
      if (id !== generation) return
      const { counts, page, pageSize } = data
      rows = data.rows
      current.page = page
      buttons(counts)
      const count = counts[current.filter], pages = Math.ceil(count / pageSize)
      status.textContent = !counts.all ? t.empty : !count ? t.noMatches :
        T.tl_range(number(page * pageSize + 1), number(page * pageSize + rows.length), number(count))
      el('pages').hidden = pages < 2
      el('page').textContent = T.board.page(number(page + 1), number(pages))
      prev.disabled = !page
      next.disabled = page + 1 >= pages
      list.innerHTML = rows.map((row, index) => fileNode(row, index, id)).join('')
      list.scrollTop = 0
      if (paging && document.activeElement === status) {
        const opposite = paging === next ? prev : next
        ;(!paging.disabled ? paging : !opposite.disabled ? opposite : el(current.filter)).focus()
      }
    } catch (error) {
      if (id !== generation) return
      status.textContent = error === 'missing' ? t.missing : t.error
    } finally {
      if (id === generation) list.setAttribute('aria-busy', 'false')
    }
  }
  for (const filter of filters) {
    el(filter).onclick = () => {
      current = { ...current, filter, page: 0 }
      return load()
    }
  }
  back.onclick = () => {
    if (!history.length) return
    current = history.pop()
    root.focus()
    return load()
  }
  el('refresh').onclick = () => load()
  prev.onclick = () => { if (!prev.disabled) { current.page--; return load(prev) } }
  next.onclick = () => { if (!next.disabled) { current.page++; return load(next) } }
  list.onclick = async event => {
    const button = event.target.closest('button[data-edge]')
    if (!button || button.disabled || closed || Number(button.dataset.generation) !== generation) return
    const { action, edge } = button.dataset
    const row = rows[Number(edge)]
    if (!row) return
    if (action === 'explore') {
      history.push(current)
      current = { path: row.path, filter: 'all', page: 0 }
      root.focus()
      return load()
    }
    if (row.offline || !['open', 'reveal'].includes(action)) return
    button.disabled = true
    try { await act(action, row.path) } finally { button.disabled = false }
  }
  return load()
}
