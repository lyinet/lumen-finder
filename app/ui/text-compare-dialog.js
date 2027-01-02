import { api, isApp } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { T } from './i18n.js'
import { compareText, comparisonReport, maxFileBytes, maxLines, readTextFile, TextDiffError } from './text-diff.js'

const pageSize = 80
const previewLength = 480
const signs = { added: '+', removed: '−', changed: '~', equal: '=' }

// Show the first difference even if it occurs far into a long line.
// Avoid cutting a surrogate pair at either edge of the preview.
function excerpt(text, difference) {
  if (text.length <= previewLength) return text
  let start = Math.max(0, Math.min(difference - 100, text.length - previewLength))
  let end = start + previewLength
  if (/[\uDC00-\uDFFF]/.test(text[start])) start--
  if (/[\uDC00-\uDFFF]/.test(text[end])) end++
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

// Match compareText's whitespace rule while retaining each original offset.
// A shared index loses the edit when one side has extra indentation or tabs.
function differenceOffsets(a, b, ignoreWhitespace) {
  let i = 0, j = 0
  const space = /\s/u
  while (i < a.length || j < b.length) {
    if (ignoreWhitespace) {
      while (i < a.length && space.test(a[i])) i++
      while (j < b.length && space.test(b[j])) j++
    }
    if (i === a.length || j === b.length || a[i] !== b[j]) break
    i++
    j++
  }
  return [i, j]
}

function rowHtml({ kind, left, right }, t, ignoreWhitespace) {
  const [leftOffset, rightOffset] = kind === 'changed' && Math.max(left.text.length, right.text.length) > previewLength
    ? differenceOffsets(left.text, right.text, ignoreWhitespace) : [0, 0]
  function cell(line, offset) {
    if (!line) return '<td class="tc-absent"></td>'
    const text = excerpt(line.text, offset)
    const marker = line.terminated ? '' : `<small>${esc(t.noNewline)}</small>`
    return `<td><div><span class="tc-number">${line.number}</span><code>${esc(text)}</code></div>${marker}</td>`
  }
  return `<tr class="tc-${kind}"><th scope="row" title="${esc(t[kind])}" aria-label="${esc(t[kind])}">${signs[kind]}</th>${cell(left, leftOffset)}${cell(right, rightOffset)}</tr>`
}

export function showTextCompare(opener, downloadFile) {
  const t = T.text_compare
  const picker = (id, label) => `<div class="tc-picker">
    <button class="btn small" id="tc-pick-${id}" aria-describedby="tc-name-${id}">${esc(label)}</button>
    <input type="file" hidden id="tc-file-${id}">
    <bdi id="tc-name-${id}"></bdi></div>`
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="tc-title" aria-describedby="tc-help">
    <div class="modal-card tc-card">
      <div class="matches-head"><h3 id="tc-title">${esc(t.title)}</h3>
        <button class="btn small" id="tc-close">${esc(t.close)}</button></div>
      <div id="tc-help">${esc(t.help(maxFileBytes / 1048576, maxLines))}</div>
      <div class="tc-pickers">${picker('left', t.chooseOriginal)}${picker('right', t.chooseRevised)}</div>
      <div class="tc-controls">
        <label><input id="tc-ignore" type="checkbox"> ${esc(t.ignore)}</label>
        <label><input id="tc-changes" type="checkbox"> ${esc(t.changesOnly)}</label>
        <button class="btn small primary" id="tc-save" disabled>${esc(t.save)}</button>
      </div>
      <div id="tc-summary" aria-live="polite"></div>
      <div id="tc-status" role="status"></div>
      <div id="tc-results" hidden tabindex="0" role="region" aria-label="${esc(t.title)}">
        <table><thead><tr><th scope="col">Δ</th><th scope="col">${esc(t.original)}</th><th scope="col">${esc(t.revised)}</th></tr></thead>
        <tbody id="tc-rows"></tbody></table>
      </div>
      <div id="tc-clipped" hidden>${esc(t.clipped)}</div>
      <div class="tc-controls" id="tc-pages" hidden>
        <button class="btn small" id="tc-prev">${esc(t.previous)}</button>
        <span id="tc-page" aria-live="polite"></span>
        <button class="btn small" id="tc-next">${esc(t.next)}</button>
      </div>
    </div></div>`)
  const el = id => modal.querySelector('#tc-' + id)
  const status = el('status'), save = el('save'), changes = el('changes')
  const files = { left: null, right: null }
  let result, visible = [], page = 0, closed = false

  function renderPage() {
    const start = page * pageSize
    const rows = visible.slice(start, start + pageSize)
    el('results').hidden = !rows.length
    el('rows').innerHTML = rows.map(row => rowHtml(row, t, result.ignoreWhitespace)).join('')
    el('results').scrollTop = 0
    el('clipped').hidden = !rows.some(({ left, right }) =>
      left?.text.length > previewLength || right?.text.length > previewLength)
    el('pages').hidden = visible.length <= pageSize
    el('prev').disabled = page === 0
    el('next').disabled = start + rows.length >= visible.length
    el('page').textContent = t.page(page + 1, Math.ceil(visible.length / pageSize))
  }

  function filter() {
    page = 0
    visible = result?.rows || []
    if (changes.checked) visible = visible.filter(row => row.kind !== 'equal')
    renderPage()
  }

  function errorText(error) {
    return error instanceof TextDiffError ? t[error.message] : t.readError
  }

  function refresh() {
    result = null
    const { left, right } = files
    const failed = left?.error ? left : right?.error ? right : null
    if (failed) status.textContent = t.fileError(failed.name, failed.error)
    else if (left?.pending || right?.pending) status.textContent = t.reading
    else if (!left || !right) status.textContent = t.chooseBoth
    else {
      try {
        result = compareText(left.text, right.text, el('ignore').checked)
        status.textContent = Object.values(result.counts).some(Boolean) ? '' : t.noChanges
      } catch (error) {
        status.textContent = errorText(error)
      }
    }
    el('summary').textContent = result ? t.summary(result.counts) : ''
    changes.disabled = save.disabled = !result
    filter()
  }

  for (const side of ['left', 'right']) {
    const input = el('file-' + side)
    el('pick-' + side).onclick = () => input.click()
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      input.value = ''
      const choice = { name: file.name, pending: true }
      files[side] = choice
      el('name-' + side).textContent = file.name
      refresh()
      try {
        choice.text = await readTextFile(file)
      } catch (error) {
        choice.error = errorText(error)
      }
      choice.pending = false
      if (!closed && files[side] === choice) refresh()
    }
  }
  el('ignore').onchange = refresh
  changes.onchange = filter
  el('prev').onclick = () => { page--; renderPage() }
  el('next').onclick = () => { page++; renderPage() }
  save.onclick = async () => {
    if (save.disabled || !result) return
    const snapshot = result
    save.disabled = true
    status.textContent = t.saving
    let message
    try {
      const report = comparisonReport(snapshot, files.left.name, files.right.name, t)
      if (isApp) message = t.saved(await api.downloadTextDiff(report))
      else {
        downloadFile(report, 'text/plain;charset=utf-8', 'lumen-text-diff.txt')
        message = t.started
      }
    } catch {
      message = t.saveError
    }
    if (!closed && snapshot === result) {
      status.textContent = message
      save.disabled = false
    }
  }
  function close() {
    closed = true
    release()
    modal.remove()
    opener?.focus()
  }
  el('close').onclick = close
  document.body.append(modal)
  const release = trapFocus(modal, close, '#tc-pick-left')
  refresh()
}
