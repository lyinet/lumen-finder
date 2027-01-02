import { api } from './bridge.js'
import { esc, bytes } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'

const pageSize = 50
const fold = value => value.normalize('NFC').toLowerCase()

export async function showZip({ id, path }, onClose) {
  const t = T.zip_browser
  const format = new Intl.NumberFormat(LANG, { maximumFractionDigits: 2 }).format
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="zip-title">
    <div class="modal-card matches-card transfer-card zip-card">
      <div class="matches-head"><h3 id="zip-title">${esc(t.title)}</h3>
        <button class="btn small" id="zip-close">${esc(T.share_close)}</button></div>
      <bdi class="zip-path">${esc(path)}</bdi>
      <input type="search" class="tagin" id="zip-search" aria-label="${esc(t.search)}" placeholder="${esc(t.search)}" autocomplete="off">
      <div id="zip-count" role="status">${esc(t.loading)}</div>
      <div id="zip-scroll" tabindex="0" hidden>
        <table><thead><tr><th scope="col">${esc(t.name)}</th><th scope="col">${esc(t.size)}</th>
          <th scope="col" title="${esc(t.ratioHint)}">${esc(t.ratio)}</th><th scope="col">${esc(t.action)}</th></tr></thead>
          <tbody id="zip-rows"></tbody></table>
      </div>
      <div class="matches-head" id="zip-pages" hidden>
        <button class="btn small" id="zip-prev">${esc(T.folder_summary.previous)}</button>
        <span id="zip-page" aria-live="polite"></span>
        <button class="btn small" id="zip-next">${esc(T.folder_summary.next)}</button>
      </div>
      <p>${esc(t.help)}</p>
      <div id="zip-status" role="status"></div>
      <div id="zip-error" role="alert"></div>
    </div></div>`)
  document.body.append(modal)
  const el = key => modal.querySelector('#zip-' + key)
  const search = el('search'), rows = el('rows'), error = el('error'), status = el('status')
  let revision, entries = [], matches = [], page = 0, busy = false, closed = false
  const message = key => Object.hasOwn(t, key) ? t[key] : t.invalid
  function close() {
    if (busy || closed) return
    closed = true
    release()
    modal.remove()
    onClose()
  }
  const release = trapFocus(modal, close, '#zip-search')
  el('close').onclick = close

  function draw() {
    const pages = Math.ceil(matches.length / pageSize)
    el('count').textContent = !entries.length ? t.empty : !matches.length ? t.noMatches
      : t.count(format(matches.length), format(entries.length))
    el('pages').hidden = pages < 2
    el('page').textContent = pages ? `${format(page + 1)} / ${format(pages)}` : ''
    el('prev').disabled = page === 0
    el('next').disabled = page + 1 >= pages
    el('scroll').hidden = !matches.length
    el('scroll').scrollTop = 0
    rows.innerHTML = matches.slice(page * pageSize, (page + 1) * pageSize).map(index => {
      const { name, size, compressed, issue } = entries[index]
      const ratio = compressed && size ? format(size / compressed) + '×' : '—'
      const action = issue ? `<span class="zip-issue">${esc(message(issue))}</span>`
        : `<button class="btn small" data-zip="${index}" aria-label="${esc(t.extract + ' · ' + name)}">${esc(t.extract)}</button>`
      return `<tr><td><bdi>${esc(name)}</bdi></td><td>${bytes(size)}</td><td title="${esc(t.packed)} · ${bytes(compressed)}">${ratio}</td><td>${action}</td></tr>`
    }).join('')
  }

  function filter() {
    const query = fold(search.value.trim())
    matches = []
    entries.forEach(({ name }, index) => { if (!query || fold(name).includes(query)) matches.push(index) })
    page = 0
    draw()
  }
  el('prev').onclick = () => { if (!busy && page > 0) { page--; draw() } }
  el('next').onclick = () => { if (!busy && (page + 1) * pageSize < matches.length) { page++; draw() } }
  rows.onclick = async event => {
    const button = event.target.closest('[data-zip]')
    if (busy || closed || !button) return
    const index = Number(button.dataset.zip)
    if (!entries[index] || entries[index].issue) return
    busy = search.disabled = el('close').disabled = true
    el('scroll').setAttribute('aria-busy', 'true')
    error.textContent = status.textContent = ''
    let picked = false
    try {
      const directory = await api.pickFolder()
      if (!directory) return
      picked = true
      status.textContent = t.extracting
      const result = await api.browseZip({ id, path, extract: { revision, index, directory } })
      status.textContent = t.saved(result.path)
    } catch (reason) {
      status.textContent = ''
      error.textContent = picked ? message(reason) : t.write
    } finally {
      busy = search.disabled = el('close').disabled = false
      el('scroll').setAttribute('aria-busy', 'false')
      button.focus()
    }
  }
  try {
    const reply = await api.browseZip({ id, path })
    if (closed) return
    revision = reply.revision
    entries = reply.entries
    search.oninput = filter
    filter()
  } catch (reason) {
    if (!closed) {
      search.disabled = true
      el('count').textContent = ''
      error.textContent = message(reason)
      el('close').focus()
    }
  }
}
