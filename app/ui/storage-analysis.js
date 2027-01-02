import { api } from './bridge.js'
import { bytes, esc } from './common.js'
import { h } from './dialog.js'
import { LANG, T } from './i18n.js'

const pageSize = 8
const sameFile = (a, b) => a.id === b.id && a.size === b.size && a.mtime === b.mtime

// A normal page keeps the search shortcut and sidebar usable during a scan.
// Candidate paths live only in this view. There is no cleanup command here.
export function viewStorage(view) {
  const t = T.storage_analysis
  const revision = view.dataset.r
  const active = () => view.dataset.r === revision
  const date = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium', timeStyle: 'short' })
  const percent = new Intl.NumberFormat(LANG, { style: 'percent', maximumFractionDigits: 1 })
  const number = n => n.toLocaleString(LANG)
  const tabs = ['largest', 'oldest', 'candidates']
  const page = h(`<div class="scroll storage-page">
    <div class="head"><div><h1>${esc(t.title)}</h1><p>${esc(t.intro)}</p></div>
      <button class="btn primary" id="sa-refresh">${esc(t.refresh)}</button></div>
    <div class="sa-controls">
      <label>${esc(t.scope)}<select id="sa-root"><option value="">${esc(t.all)}</option></select></label>
      <label>${esc(t.minimum)}<select id="sa-min">
        ${[1, 10, 50, 100, 500, 1024].map(n => `<option value="${n}">${number(n)}</option>`).join('')}
      </select></label>
    </div>
    <p id="sa-status" role="status"></p><p id="sa-error" role="alert"></p>
    <div id="sa-report" hidden>
      <div class="sa-breakdown">
        <section><div class="sa-section"><h2>${esc(t.folders)}</h2>
          <div id="sa-paging"><button class="btn small" id="sa-prev" aria-label="${esc(t.previous)}">‹</button>
            <span id="sa-range"></span><button class="btn small" id="sa-next" aria-label="${esc(t.next)}">›</button></div>
        </div><div id="sa-folders"></div></section>
        <section><div class="sa-section"><h2>${esc(t.kinds)}</h2></div><div id="sa-kinds"></div></section>
      </div>
      <div class="sa-section sa-actions">
        <div role="group" aria-label="${esc(t.lists)}">${tabs.map(key =>
          `<button class="btn small" id="sa-${key}" aria-controls="sa-files">${esc(t[key])}</button>`).join('')}</div>
        <strong id="sa-estimate" aria-live="polite"></strong>
      </div>
      <p id="sa-note"></p>
      <div class="sa-section"><span id="sa-hint"></span>
        <button class="btn small" id="sa-clear" hidden>${esc(t.clear)}</button></div>
      <div id="sa-files"></div>
    </div>
  </div>`)
  view.append(page)
  const el = key => page.querySelector('#sa-' + key)
  const root = el('root'), minimum = el('min'), refresh = el('refresh')
  const candidates = new Map()
  let report, tab = 'largest', visibleFiles = [], offset = 0, pending = false
  root.value = ''
  minimum.value = '50'

  function groupRows(groups, folders) {
    return groups.map(({ key, files, bytes: size }, i) => {
      const share = report.bytes ? size / report.bytes : 0
      const name = folders
        ? `<button class="sa-path" data-folder="${offset + i}" aria-label="${esc(T.menu_reveal)} · ${esc(key)}" title="${esc(key)}"><bdi>${esc(key)}</bdi></button>`
        : `<strong>${esc(T.kind[key])}</strong>`
      return `<div class="sa-group"><div>${name}<span>${bytes(size)}</span></div>
        <div class="sa-meter"><i style="width:${share * 100}%"></i></div>
        <small>${esc(T.file_transfer.fileCount(number(files)))} · ${percent.format(share)}</small></div>`
    }).join('')
  }

  function paintFolders() {
    const n = report.folders.length
    el('folders').innerHTML = groupRows(report.folders.slice(offset, offset + pageSize), true)
    el('paging').hidden = n <= pageSize
    el('range').textContent = `${number(offset + 1)}–${number(Math.min(n, offset + pageSize))} / ${number(n)}`
    el('prev').disabled = !offset
    el('next').disabled = offset + pageSize >= n
  }

  function paintFiles() {
    const preview = tab === 'candidates'
    for (const key of tabs) el(key).setAttribute('aria-pressed', String(key === tab))
    const selected = [...candidates.values()]
    visibleFiles = preview ? selected : report[tab]
    el('estimate').textContent = t.estimate(number(selected.length), bytes(selected.reduce((sum, row) => sum + row.size, 0)))
    el('clear').hidden = !preview || !selected.length
    el('note').textContent = preview ? t.preview : t.access
    el('hint').textContent = preview ? (selected.length ? '' : t.noCandidates)
      : tab === 'oldest' ? t.ranking(number(visibleFiles.length), number(report.largeFiles), number(report.unknownAccess))
        : t.showing(number(visibleFiles.length), number(report.files))
    el('files').innerHTML = visibleFiles.map((file, i) => {
      const picked = candidates.has(file.path)
      const at = file.accessed ? date.format(file.accessed * 1000) : t.unknown
      return `<div class="sa-file"><div>
        <bdi>${esc(file.path)}</bdi>
        <small>${esc(T.kind[file.kind])} · ${esc(t.lastAccess)} ${esc(at)}</small>
      </div><strong>${bytes(file.size)}</strong>
      <button class="btn small" data-reveal="${i}">${esc(T.menu_reveal)}</button>
      <button class="btn small" data-pick="${i}" aria-pressed="${picked}">${esc(picked ? t.remove : t.add)}</button></div>`
    }).join('')
  }

  async function reveal(path) {
    el('error').textContent = ''
    try { await api.reveal(path) }
    catch { if (active()) el('error').textContent = t.unavailable }
  }

  el('folders').onclick = event => {
    const index = event.target.closest('[data-folder]')?.dataset.folder
    if (!pending && report?.folders[index]) return reveal(report.folders[index].key)
  }
  el('files').onclick = event => {
    if (pending || !report) return
    const button = event.target.closest('button')
    if (!button) return
    const { reveal: index, pick } = button.dataset
    if (visibleFiles[index]) return reveal(visibleFiles[index].path)
    const file = visibleFiles[pick]
    if (!file) return
    if (candidates.has(file.path)) candidates.delete(file.path)
    else candidates.set(file.path, file)
    paintFiles()
    const next = Math.min(Number(pick), visibleFiles.length - 1)
    if (next < 0) el(tab).focus()
    else el('files').querySelector(`[data-pick="${next}"]`)?.focus()
  }
  el('clear').onclick = () => { candidates.clear(); paintFiles(); el('candidates').focus() }
  for (const key of tabs) el(key).onclick = () => {
    if (!report || pending) return
    tab = key
    paintFiles()
  }
  el('prev').onclick = () => { if (offset) { offset -= pageSize; paintFolders() } }
  el('next').onclick = () => { if (offset + pageSize < report.folders.length) { offset += pageSize; paintFolders() } }

  async function load() {
    if (pending || !active()) return
    pending = refresh.disabled = root.disabled = minimum.disabled = true
    el('report').hidden = true
    el('status').textContent = t.loading
    el('error').textContent = ''
    const selected = root.value
    try {
      const next = await api.storageAnalysis(selected || null, Number(minimum.value))
      if (!active()) return
      report = next
      const available = new Map([...report.largest, ...report.oldest].map(file => [file.path, file]))
      for (const [path, file] of candidates) {
        const updated = available.get(path)
        if (updated && sameFile(file, updated)) candidates.set(path, updated)
        else candidates.delete(path)
      }
      root.innerHTML = `<option value="">${esc(t.all)}</option>` +
        report.roots.map(path => `<option value="${esc(path)}">${esc(path)}</option>`).join('')
      root.value = selected
      el('status').textContent = report.files ? t.total(number(report.files), bytes(report.bytes)) : t.empty
      if (report.files) {
        offset = 0
        paintFolders()
        el('kinds').innerHTML = groupRows(report.kinds, false)
        paintFiles()
        el('report').hidden = false
      }
    } catch (e) {
      if (!active()) return
      report = null
      el('status').textContent = ''
      el('error').textContent = e === 'busy' ? t.busy : e === 'scope' ? t.scopeChanged : t.failed
      if (e === 'scope') {
        candidates.clear()
        root.innerHTML = `<option value="">${esc(t.all)}</option>`
        root.value = ''
      }
    } finally {
      pending = refresh.disabled = root.disabled = minimum.disabled = false
    }
  }
  root.onchange = minimum.onchange = refresh.onclick = load
  return load()
}
