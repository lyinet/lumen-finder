import { bytes, esc } from './common.js'
import { LANG, T } from './i18n.js'

export function inModifiedRange(seconds, range) {
  return (range?.after == null || seconds >= range.after) && (range?.before == null || seconds < range.before)
}

// Construct each local midnight separately. Two successive days can be
// 23 or 25 hours long, and a zone can even skip a calendar date.
function midnight(date, day = date.getDate()) {
  const local = new Date(date)
  local.setDate(day)
  local.setHours(0, 0, 0, 0)
  return local.getTime() / 1000
}

export function summarizeDays(hits) {
  const days = new Map()
  for (const { mtime, size } of hits) {
    const key = midnight(new Date(mtime * 1000))
    const row = days.get(key) ?? { first: mtime, last: mtime, count: 0, bytes: 0 }
    row.first = Math.min(row.first, mtime)
    row.last = Math.max(row.last, mtime)
    row.count++
    row.bytes += size
    days.set(key, row)
  }
  return [...days.values()].sort((a, b) => b.first - a.first)
}

export const periods = ['future', 'today', 'week', 'month', 'earlier']
function periodGroups(now) {
  const today = midnight(now)
  const tomorrow = midnight(now, now.getDate() + 1)
  const monday = midnight(now, now.getDate() - (now.getDay() + 6) % 7)
  // This week takes priority over this month, including across New Year.
  const bounds = [null, tomorrow, today, monday, Math.min(monday, midnight(now, 1)), null]
  return periods.map((key, i) => ({
    key, range: { after: bounds[i + 1], before: bounds[i] }, count: 0, bytes: 0,
  }))
}

// Only relative periods roll over. A specific day remains pinned. Keep
// zero-length periods too, e.g. "This week" just after midnight on Monday.
export function refreshPeriod(group, now = new Date()) {
  if (!group?.key) return group
  const { range } = periodGroups(now).find(row => row.key === group.key)
  return range.after === group.range.after && range.before === group.range.before
    ? group : { key: group.key, range }
}

export function timelineGroups(rows, now = new Date()) {
  const groups = periodGroups(now)
  const days = new Map()
  for (const row of rows) {
    const { first, last, count, bytes } = row
    const date = new Date(first * 1000)
    const after = midnight(date), before = midnight(date, date.getDate() + 1)
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(bytes) || bytes < 0 ||
        !(after <= first && first <= last && last < before)) throw new Error('Invalid local day')
    const day = days.get(after) ?? { range: { after, before }, count: 0, bytes: 0 }
    const period = groups.find(group => inModifiedRange(first, group.range))
    for (const group of [day, period]) {
      group.count += count
      group.bytes += bytes
    }
    days.set(after, day)
  }
  return {
    periods: groups.filter(group => group.count),
    days: [...days.values()].sort((a, b) => b.range.after - a.range.after),
  }
}

export function timelineMarkup() {
  const t = T.result_timeline
  return `<section id="timeline-panel" class="folder-summary" aria-label="${esc(t.title)}" hidden>
    <div class="folder-heading">
      <button type="button" class="btn small" id="timeline-clear" hidden>← ${esc(t.clear)}</button>
      <span id="timeline-status" role="status"></span>
      <button type="button" class="btn small" id="timeline-retry" hidden>${esc(T.retry)}</button>
      <button type="button" class="btn small" id="timeline-mode" hidden></button>
    </div>
    <div id="timeline-list"></div>
    <div class="folder-pages" id="timeline-pages" hidden>
      <button type="button" class="btn small" id="timeline-prev">${esc(T.folder_summary.previous)}</button>
      <span id="timeline-page" aria-live="polite"></span>
      <button type="button" class="btn small" id="timeline-next">${esc(T.folder_summary.next)}</button>
    </div>
  </section>`
}

export function timelinePanel({ current, read, select, semantic, layout, onChange }) {
  const el = name => document.getElementById('timeline-' + name)
  const toggle = el('toggle'), status = el('status'), clear = el('clear'), mode = el('mode'), list = el('list')
  const t = T.result_timeline
  let format = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium' })
  let day = midnight(new Date())
  const number = new Intl.NumberFormat(LANG).format
  const date = seconds => format.format(seconds * 1000)
  const label = group => group.key ? t[group.key] : date(group.range.after)
  const limit = 40
  let expanded = !!current() || !!layout?.expanded, daily = !!layout?.daily
  let ready = false, ticket = 0, page = 0, data = null
  function paint() {
    const rows = daily ? data.days : data.periods
    const pages = Math.ceil(rows.length / limit)
    mode.hidden = !rows.length
    mode.textContent = daily ? t.periods : t.days
    el('pages').hidden = pages < 2
    el('page').textContent = number(page + 1) + ' / ' + number(pages)
    el('prev').disabled = page === 0
    el('next').disabled = page + 1 >= pages
    list.scrollTop = 0
    const total = rows.reduce((sum, group) => sum + group.count, 0)
    status.textContent = total ? t.local + (semantic() ? ' · ' + T.folder_summary.semantic : '') : t.empty
    list.innerHTML = rows.slice(page * limit, (page + 1) * limit).map((group, i) =>
      `<button class="timeline-hit" type="button" data-time="${i}" aria-controls="results">
        <strong>${esc(label(group))}</strong>
        <progress aria-hidden="true" max="${total}" value="${group.count}"></progress>
        <span>${esc(T.files(number(group.count)))}</span>
        <span title="${esc(number(group.bytes))} B">${esc(bytes(group.bytes))}</span>
      </button>`).join('')
  }

  function redraw(failed = false) {
    ticket++
    data = null
    page = 0
    list.innerHTML = ''
    const active = current()
    toggle.hidden = !!active
    toggle.setAttribute('aria-expanded', String(expanded || !!active))
    el('panel').hidden = !expanded && !active
    clear.hidden = !active
    mode.hidden = el('pages').hidden = el('retry').hidden = true
    status.textContent = active ? label(active) : failed ? t.failed : t.loading
  }

  async function load() {
    if (!expanded || !ready || current()) return
    const id = ++ticket
    el('retry').hidden = true
    status.textContent = t.loading
    try {
      const rows = await read()
      if (ticket !== id) return
      data = timelineGroups(rows)
      paint()
    } catch {
      if (ticket !== id) return
      status.textContent = t.failed
      el('retry').hidden = false
    }
  }

  toggle.onclick = () => {
    expanded = !expanded
    redraw()
    onChange?.()
    return load()
  }
  el('retry').onclick = load
  mode.onclick = () => { daily = !daily; page = 0; paint(); onChange?.() }
  for (const [key, step] of [['prev', -1], ['next', 1]]) el(key).onclick = () => {
    if (!data || el(key).disabled) return
    page += step
    paint()
  }
  list.onclick = event => {
    const button = event.target.closest('[data-time]')
    if (!data || !button) return
    const group = (daily ? data.days : data.periods)[page * limit + Number(button.dataset.time)]
    if (!group) return
    // A click may arrive before the midnight/wake callback.
    const result = select(refreshPeriod({ key: group.key, range: group.range }))
    clear.focus()
    return result
  }
  clear.onclick = () => {
    const result = select(null)
    toggle.focus()
    return result
  }
  return {
    layout: () => ({ expanded, daily }),
    syncDay() {
      const now = new Date()
      if (midnight(now) === day) return
      day = midnight(now)
      format = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium' })
      const active = current()
      const next = refreshPeriod(active, now)
      if (next !== active) return select(next)
      if (expanded && ready && !active) {
        redraw()
        return load()
      }
    },
    reset(failed) { ready = false; redraw(failed) },
    ready() { ready = true; return load() },
    dispose() { ready = false; ticket++ },
  }
}
