import { api } from './bridge.js'
import { bytes, esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'
import { showMetadataEditor } from './metadata-dialog.js'
import { metadataColors } from './metadata.js'

const option = (value, text) => `<option value="${esc(value)}">${esc(text)}</option>`
const marker = color => metadataColors.includes(color)
  ? `<span class="metadata-dot" data-marker="${color}">${esc(T.metadata.colors[color])}</span>`
  : esc(T.board.uncolored)

function groupLabel(axis, key) {
  if (key == null) return esc(T.board.all)
  if (axis === 'color') return marker(key)
  if (axis === 'note') return esc(key === 'with' ? T.board.with : T.board.without)
  return key ? `<bdi>#${esc(key)}</bdi>` : esc(T.board.untagged)
}

function fileRow(file, index, checked) {
  const name = file.path.slice(file.path.lastIndexOf('/') + 1)
  const tags = file.tags.map(tag => `<bdi>#${esc(tag)}</bdi>`).join(' ') || esc(T.board.untagged)
  return `<label class="board-row">
    <input type="checkbox" data-file="${index}" ${checked ? 'checked' : ''}>
    <span><strong><bdi>${esc(name)}</bdi></strong><bdi class="board-path">${esc(file.path)}</bdi>
      <span class="board-facts"><span>${tags}</span><span>${marker(file.color)}</span>
      <span>${esc(file.hasNote ? T.board.with : T.board.without)}</span></span></span>
    <span>${esc(bytes(file.size))}</span>
  </label>`
}

// The board owns an independent selection. A path shared by two tags or
// revisited on another page is still one target in the editor.
export function showMetadataBoard(opener, onSaved) {
  const t = T.board
  const number = new Intl.NumberFormat(LANG).format
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="mb-title">
    <div class="modal-card matches-card board-card">
      <div class="matches-head">
        <h3 id="mb-title">${esc(t.title)}</h3>
        <button class="btn small" id="mb-refresh">${esc(t.refresh)}</button>
        <button class="btn small" id="mb-close">${esc(T.share_close)}</button>
      </div>
      <div class="board-filters">
        <label>${esc(t.groupBy)}<select class="tagin" id="mb-axis">
          ${option('tag', T.metadata.tags)}${option('color', T.metadata.color)}${option('note', t.notes)}
        </select></label>
        <label>${esc(T.metadata.tags)}<select class="tagin" id="mb-tag"></select></label>
        <label>${esc(T.metadata.color)}<select class="tagin" id="mb-color">
          ${option('', t.any)}${option('none', t.uncolored)}${metadataColors.map(c => option(c, T.metadata.colors[c])).join('')}
        </select></label>
        <label>${esc(t.notes)}<select class="tagin" id="mb-note">
          ${option('', t.any)}${option('with', t.with)}${option('without', t.without)}
        </select></label>
        <button class="btn small" id="mb-reset">${esc(t.reset)}</button>
      </div>
      <div id="mb-summary" role="status" tabindex="-1"></div>
      <div class="board-body">
        <div id="mb-groups" role="group" aria-label="${esc(t.groups)}"></div>
        <div id="mb-content">
          <div id="mb-page-tools">
            <label><input type="checkbox" id="mb-page-all"> ${esc(t.selectPage)}</label>
            <button class="btn small" id="mb-prev">${esc(t.previous)}</button>
            <span id="mb-page" aria-live="polite"></span>
            <button class="btn small" id="mb-next">${esc(t.next)}</button>
          </div>
          <div id="mb-empty" role="status"></div>
          <div id="mb-files" role="group" aria-label="${esc(t.files)}"></div>
        </div>
      </div>
      <div class="modal-acts">
        <span id="mb-count" role="status"></span>
        <button class="btn small" id="mb-clear">${esc(T.selection_clear)}</button>
        <span class="grow"></span>
        <button class="btn primary" id="mb-edit" aria-haspopup="dialog">${esc(T.metadata.title)}</button>
      </div>
    </div>
  </div>`)
  const el = id => modal.querySelector('#mb-' + id)
  const axis = el('axis'), tag = el('tag'), color = el('color'), note = el('note')
  const groups = el('groups'), files = el('files'), summary = el('summary'), empty = el('empty')
  const edit = el('edit'), clear = el('clear'), pageAll = el('page-all')
  const prev = el('prev'), next = el('next'), refresh = el('refresh')
  const selected = new Set()
  let page = 0, group = null, choices = [], rows = [], generation = 0
  let closed = false, loading = false, editing = false
  axis.value = 'tag'
  color.value = note.value = ''
  // Prefix real tag names so a literal "none" still has its own option.
  function tagOptions(names) {
    const current = tag.value
    const values = new Set(names)
    if (current.startsWith('#')) values.add(current.slice(1))
    tag.innerHTML = option('', t.any) + option('none', t.untagged) +
      [...values].map(name => option('#' + name, '#' + name)).join('')
    tag.value = current
  }
  tagOptions([])
  function close() {
    if (closed || editing) return
    closed = true
    generation++
    release()
    modal.remove()
    opener?.focus()
  }
  document.body.append(modal)
  const release = trapFocus(modal, close, '#mb-axis')
  el('close').onclick = close

  function syncSelection() {
    const count = rows.filter(row => selected.has(row.path)).length
    pageAll.checked = !!count && count === rows.length
    pageAll.indeterminate = count > 0 && count < rows.length
    pageAll.disabled = loading || !rows.length
    el('count').textContent = T.selection_count(number(selected.size))
    clear.disabled = !selected.size
    edit.disabled = loading || !selected.size
    for (const box of files.querySelectorAll('[data-file]')) {
      box.checked = selected.has(rows[Number(box.dataset.file)].path)
    }
  }

  function paint(data) {
    tagOptions(data.tags)
    page = data.page
    rows = data.rows
    choices = [{ key: null, count: data.matched, bytes: data.bytes }, ...data.groups]
    // Keep a group that just lost its last member visible until the user
    // leaves it. Never silently replace it with the entire index.
    if (!choices.some(item => item.key === group)) choices.push({ key: group, count: 0, bytes: 0 })
    const active = choices.find(item => item.key === group)
    summary.textContent = t.summary(number(data.matched), number(data.indexed), number(data.groups.length), bytes(data.bytes))
    groups.innerHTML = choices.map(({ key, count, bytes: size }, index) =>
      `<button type="button" data-group-index="${index}" aria-pressed="${key === group}">
        <span>${groupLabel(axis.value, key)}</span><b>${number(count)}</b><small>${esc(bytes(size))}</small>
      </button>`).join('')
    const pages = Math.ceil(active.count / data.pageSize)
    prev.disabled = page === 0
    next.disabled = page + 1 >= pages
    el('page-tools').hidden = !rows.length
    el('page').textContent = t.page(number(page + 1), number(pages))
    empty.textContent = rows.length ? '' : !data.indexed ? t.empty : !data.matched ? t.noMatches : t.noMembers
    files.innerHTML = rows.map((row, i) => fileRow(row, i, selected.has(row.path))).join('')
    files.scrollTop = 0
    syncSelection()
  }

  async function load(source) {
    if (closed || editing) return
    const id = ++generation
    // The group and paging controls disappear during a request. Keep keyboard
    // focus inside the dialog, unless the user moves to another control.
    if (source) summary.focus()
    loading = true
    rows = choices = []
    groups.innerHTML = files.innerHTML = empty.textContent = ''
    summary.textContent = t.loading
    el('page-tools').hidden = true
    refresh.textContent = t.refresh
    syncSelection()
    const request = {
      groupBy: axis.value, group, page, selected: [...selected],
      tag: tag.value ? tag.value === 'none' ? '' : tag.value.slice(1) : null,
      color: color.value === 'none' ? '' : color.value || null,
      hasNote: note.value ? note.value === 'with' : null,
    }
    try {
      const data = await api.metadataBoard(request)
      if (id !== generation) return
      const retained = new Set(data.retained)
      const previous = selected.size
      for (const path of selected) if (!retained.has(path)) selected.delete(path)
      loading = false
      paint(data)
      if (selected.size !== previous) summary.textContent += ' · ' + t.selectionChanged
      if (source && document.activeElement === summary) {
        if (source === groups) groups.querySelector('[aria-pressed="true"]')?.focus()
        else if (!source.disabled) source.focus()
        else if (!pageAll.disabled) pageAll.focus()
        else refresh.focus()
      }
      return selected.size === request.selected.length
    } catch {
      if (id !== generation) return
      loading = false
      rows = choices = []
      selected.clear()
      summary.textContent = t.error
      refresh.textContent = T.retry
      syncSelection()
    }
  }

  function filter() {
    selected.clear()
    group = null
    page = 0
    return load()
  }
  tag.onchange = color.onchange = note.onchange = filter
  axis.onchange = () => { group = null; page = 0; return load() }
  el('reset').onclick = () => {
    tag.value = color.value = note.value = ''
    return filter()
  }
  refresh.onclick = () => { selected.clear(); return load() }
  groups.onclick = event => {
    const button = event.target.closest('[data-group-index]')
    if (!button || loading || editing) return
    const choice = choices[Number(button.dataset.groupIndex)]
    if (!choice || group === choice.key) return
    group = choice.key
    page = 0
    return load(groups)
  }
  prev.onclick = () => { if (!loading && !prev.disabled) { page--; return load(prev) } }
  next.onclick = () => { if (!loading && !next.disabled) { page++; return load(next) } }

  function toggle(path, checked) {
    if (checked) selected.add(path)
    else selected.delete(path)
  }
  files.onchange = ({ target }) => {
    const row = rows[Number(target.dataset.file)]
    if (!row || loading || editing) return
    toggle(row.path, target.checked)
    syncSelection()
  }
  pageAll.onchange = () => {
    for (const row of rows) toggle(row.path, pageAll.checked)
    syncSelection()
  }
  clear.onclick = () => { selected.clear(); syncSelection() }
  edit.onclick = async () => {
    if (closed || loading || editing || !selected.size) return
    // A scan or another edit may have changed membership since the last
    // page load. Ask the user to review a smaller selection before editing.
    if (!await load(edit) || closed || loading || !selected.size) return
    editing = true
    modal.remove()
    showMetadataEditor([...selected], batch => {
      editing = false
      document.body.append(modal)
      if (!batch) { edit.focus(); return }
      selected.clear()
      refresh.focus()
      onSaved(batch)
      load()
    })
  }
  return load()
}
