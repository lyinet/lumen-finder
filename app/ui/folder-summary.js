import { bytes, esc } from './common.js'
import { LANG, T } from './i18n.js'
import { resultGroupKey } from './result-groups.js'

// Semantic search returns a bounded set of suggestions. Browser preview also
// has every matching record before slicing its page. Only those two callers
// can derive complete folder totals locally.
export function summarizeFolders(hits) {
  const byParent = new Map()
  for (const hit of hits) {
    const parent = resultGroupKey(hit)
    let group = byParent.get(parent)
    if (!group) {
      group = { parent, count: 0, bytes: 0, latest: hit.mtime ?? 0 }
      byParent.set(parent, group)
    }
    group.count++
    group.bytes += hit.size ?? 0
    group.latest = Math.max(group.latest, hit.mtime ?? 0)
  }
  return [...byParent.values()]
}

const pageSize = 50
export const folderMetrics = ['count', 'bytes', 'latest', 'parent']
export function folderMarkup() {
  const t = T.folder_summary
  return `<section class="folder-summary" id="folders-panel" aria-label="${esc(t.title)}" hidden>
    <div class="folder-heading">
      <button class="btn small" type="button" id="folders-clear" hidden>← ${esc(t.clear)}</button>
      <bdi id="folders-active" hidden></bdi>
      <span role="status" id="folders-status"></span>
      <button class="btn small" type="button" id="folders-retry" hidden>${esc(T.retry)}</button>
      <select id="folders-sort" aria-label="${esc(t.sort)}">
        ${folderMetrics.map(key => `<option value="${key}">${esc(t[key])}</option>`).join('')}
      </select>
    </div>
    <div id="folders-list"></div>
    <div class="folder-pages" id="folders-pages" hidden>
      <button type="button" class="btn small" id="folders-prev">${esc(t.previous)}</button>
      <span id="folders-page" aria-live="polite"></span>
      <button type="button" class="btn small" id="folders-next">${esc(t.next)}</button>
    </div>
  </section>`
}

function valid(groups) {
  return Array.isArray(groups) && groups.every(item => item && typeof item.parent === 'string' &&
    Number.isSafeInteger(item.count) && item.count > 0 && Number.isFinite(item.bytes) &&
    item.bytes >= 0 && Number.isFinite(item.latest)) &&
    new Set(groups.map(item => item.parent)).size === groups.length
}

export function folderPanel({ read, select, parent, semantic, layout, onChange }) {
  const t = T.folder_summary
  const el = id => document.getElementById('folders-' + id)
  const panel = el('panel'), toggle = el('toggle'), active = el('active'), clear = el('clear')
  const status = el('status'), list = el('list'), sort = el('sort'), retry = el('retry')
  const number = new Intl.NumberFormat(LANG).format
  const percent = new Intl.NumberFormat(LANG, { style: 'percent', maximumFractionDigits: 1 }).format
  const date = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium', timeStyle: 'short' })
  const collator = new Intl.Collator(LANG, { numeric: true })
  let expanded = parent() != null || !!layout?.expanded, phase = 'pending', ticket = 0
  let page = 0, total = 0, groups = []
  sort.value = layout?.sort ?? 'count'

  function paint() {
    const start = page * pageSize
    const pages = Math.ceil(groups.length / pageSize)
    el('pages').hidden = pages < 2
    el('prev').disabled = page === 0
    el('next').disabled = page + 1 >= pages
    el('page').textContent = pages ? number(page + 1) + ' / ' + number(pages) : ''
    list.scrollTop = 0
    list.innerHTML = groups.slice(start, start + pageSize).map((group, i) => {
      const { parent, count, latest } = group
      const modified = new Date(latest * 1000)
      const stamp = Number.isNaN(modified.getTime()) ? '—' : date.format(modified)
      return `<button class="folder-hit" type="button" data-folder="${start + i}" aria-controls="results">
        <bdi title="${esc(parent)}">${esc(parent || '/')}</bdi>
        <span class="folder-share"><progress aria-hidden="true" max="${total}" value="${count}"></progress>
          <strong>${esc(number(count))}</strong> · ${esc(percent(count / total))}</span>
        <span>${esc(bytes(group.bytes))}</span>
        <span title="${esc(t.latest)}">${esc(stamp)}</span>
      </button>`
    }).join('')
  }

  function order() {
    const key = sort.value
    groups.sort((a, b) => (key === 'parent' ? 0 : b[key] - a[key]) || collator.compare(a.parent, b.parent))
    page = 0
    paint()
  }

  // A query edit invalidates the old request immediately, even during the
  // debounce before search starts. Loading a second file page does not.
  function reset(failed = false) {
    phase = failed ? 'failed' : 'pending'
    redraw()
  }

  function redraw() {
    ticket++
    groups = []
    const path = parent()
    const drilled = path != null
    toggle.hidden = drilled
    toggle.setAttribute('aria-expanded', String(expanded || drilled))
    panel.hidden = !expanded && !drilled
    active.hidden = clear.hidden = !drilled
    active.textContent = drilled ? path || '/' : ''
    active.title = active.textContent
    sort.hidden = retry.hidden = el('pages').hidden = true
    list.innerHTML = ''
    status.textContent = drilled ? t.temporary : phase === 'failed' ? t.failed : t.loading
  }

  async function load() {
    if (!expanded || phase !== 'ready' || parent() != null) return
    const id = ++ticket
    retry.hidden = true
    status.textContent = t.loading
    try {
      const result = await read()
      if (ticket !== id) return
      if (!valid(result)) throw new Error()
      groups = result.slice()
      total = groups.reduce((sum, group) => sum + group.count, 0)
      status.textContent = total ? t.summary(number(groups.length), number(total)) +
        (semantic() ? ' · ' + t.semantic : '') : t.empty
      sort.hidden = !total
      order()
    } catch {
      if (ticket !== id) return
      status.textContent = t.failed
      retry.hidden = false
    }
  }

  toggle.onclick = () => {
    if (parent() != null) return
    expanded = !expanded
    redraw()
    onChange?.()
    return load()
  }
  list.onclick = event => {
    const button = event.target.closest('[data-folder]')
    const row = button && groups[Number(button.dataset.folder)]
    if (!row || !expanded || phase !== 'ready' || parent() != null) return
    const result = select(row.parent)
    clear.focus()
    return result
  }
  clear.onclick = () => {
    if (parent() == null) return
    const result = select(null)
    toggle.focus()
    return result
  }
  retry.onclick = load
  sort.onchange = () => { order(); onChange?.() }
  for (const [name, step] of [['prev', -1], ['next', 1]]) el(name).onclick = () => {
    if (el(name).disabled || !groups.length) return
    page += step
    paint()
  }
  return {
    layout: () => ({ expanded, sort: sort.value }),
    reset,
    ready() { phase = 'ready'; return load() },
    dispose() { ticket++; phase = 'closed' },
  }
}
