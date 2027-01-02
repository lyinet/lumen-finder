import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { LANG, T } from './i18n.js'

const pageSize = 30
const fields = ['title', 'tags', 'extensions', 'name', 'path', 'min', 'max']
const split = value => value.split(/[,，]/).map(item => item.trim()).filter(Boolean)
const bound = value => {
  if (!value.trim()) return null
  if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(Number(value))) throw 'invalid'
  return Number(value)
}

export async function showTagRules(onClose) {
  const t = T.tag_rules
  const number = new Intl.NumberFormat(LANG).format
  const date = new Intl.DateTimeFormat(LANG, { dateStyle: 'medium', timeStyle: 'short' })
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="tr-heading">
    <div class="modal-card tag-rules-card">
      <header><h3 id="tr-heading">${esc(t.heading)}</h3>
        <button class="btn small" id="tr-close">${esc(T.share_close)}</button></header>
      <p>${esc(t.help)}</p>
      <div id="tr-status" role="status"></div><div id="tr-error" role="alert"></div>
      <fieldset id="tr-controls">
        <button class="btn small" id="tr-reload" hidden>${esc(T.retry)}</button>
        <button class="btn" id="tr-new">${esc(t.create)}</button>
        <form id="tr-form" hidden>
          <p>${esc(t.conditions)}</p>
          ${fields.map(key => `<label>${esc(t[key])}
            <input class="tagin" autocomplete="off" id="tr-${key}" ${['min','max'].includes(key) ? 'inputmode="numeric"' : ''}>
          </label>`).join('')}
          <div class="tr-actions">
            <button type="button" class="btn" id="tr-cancel">${esc(T.cancel)}</button>
            <button type="submit" class="btn primary">${esc(t.save)}</button>
          </div>
        </form>
        <section id="tr-preview" hidden>
          <h4 id="tr-summary" tabindex="-1"></h4>
          <div id="tr-paths"></div>
          <div class="folder-pages" id="tr-pages" hidden>
            <button class="btn small" id="tr-prev">${esc(T.folder_summary.previous)}</button>
            <span id="tr-page" aria-live="polite"></span>
            <button class="btn small" id="tr-next">${esc(T.folder_summary.next)}</button>
          </div>
          <div class="tr-actions">
            <button class="btn" id="tr-back">${esc(T.cancel)}</button>
            <button class="btn primary" id="tr-apply">${esc(t.apply)}</button>
          </div>
        </section>
        <div id="tr-list"></div>
        <h4>${esc(t.history)}</h4>
        <div id="tr-log"></div>
      </fieldset>
    </div></div>`)
  document.body.append(modal)
  const el = key => modal.querySelector('#tr-' + key)
  const form = el('form'), preview = el('preview'), status = el('status'), error = el('error')
  let busy = false, closed = false, changed = false, pending = null, page = 0, deleting = null
  let rules = [], history = []
  function close() {
    if (closed || busy) return
    closed = true
    release()
    modal.remove()
    onClose(changed)
  }
  const release = trapFocus(modal, close, '#tr-close')
  el('close').onclick = close

  function describe(rule) {
    return [rule.extensions.join(', '), rule.name && t.name + ' · ' + rule.name,
      rule.path && t.path + ' · ' + rule.path, rule.min != null && '≥ ' + number(rule.min) + ' B',
      rule.max != null && '≤ ' + number(rule.max) + ' B'].filter(Boolean).join(' · ')
  }
  function action(kind, id, label, disabled = false) {
    return `<button class="btn small" data-rule="${kind}" data-id="${id}" ${disabled ? 'disabled' : ''}>${esc(label)}</button>`
  }
  function render() {
    el('list').innerHTML = rules.map(({ id, enabled, rule }) => `<article>
      <bdi>${esc(rule.title)} → ${esc(rule.tags.join(', '))}</bdi>
      <p>${esc(describe(rule))}</p>
      <div class="tr-actions">${deleting === id
        ? esc(t.keep) + action('cancel', id, T.cancel) + action('delete', id, t.confirm)
        : action('preview', id, t.preview, !enabled) + action('enable', id, enabled ? t.disable : t.enable) +
          action('ask', id, t.remove)}</div></article>`).join('') || `<p>${esc(t.empty)}</p>`
    el('log').innerHTML = history.map(batch => `<article>
      <bdi>${esc(batch.title)} → ${esc(batch.tags.join(', '))}</bdi>
      <p>${esc(date.format(batch.applied * 1000))} · ${esc(T.files(number(batch.matched)))} · ${esc(t.added(number(batch.added)))}</p>
      ${batch.undone ? esc(t.undone) : batch.added ? action('undo', batch.id, t.undo) : esc(t.already)}
    </article>`).join('') || `<p>${esc(t.noHistory)}</p>`
  }

  function hidePreview() {
    pending = null
    preview.hidden = true
    el('paths').innerHTML = ''
  }
  function showPage() {
    const start = page * pageSize, paths = pending.paths
    const pages = Math.ceil(paths.length / pageSize)
    el('paths').innerHTML = paths.slice(start, start + pageSize).map(path => `<bdi>${esc(path)}</bdi>`).join('')
    el('paths').scrollTop = 0
    el('pages').hidden = pages < 2
    el('prev').disabled = page === 0
    el('next').disabled = page + 1 >= pages
    el('page').textContent = pages ? number(page + 1) + ' / ' + number(pages) : ''
  }
  for (const [key, step] of [['prev', -1], ['next', 1]]) el(key).onclick = () => {
    if (!pending || el(key).disabled) return
    page += step
    showPage()
  }
  el('back').onclick = () => { hidePreview(); el('new').focus() }

  async function send(request) {
    if (busy || closed) return
    const { kind, id } = request
    busy = el('controls').disabled = el('close').disabled = true
    status.textContent = t.working
    error.textContent = ''
    el('reload').hidden = true
    deleting = null
    hidePreview()
    try {
      const response = await api.tagRules(request)
      rules = response.rules
      history = response.history
      if (kind === 'apply' || kind === 'undo') changed = true
      render()
      if (kind === 'create') closeEditor()
      if (kind === 'preview') {
        const { rule } = rules.find(row => row.id === id)
        pending = { id, paths: response.paths }
        page = 0
        preview.hidden = false
        el('apply').disabled = !pending.paths.length
        el('summary').textContent = [rule.title, rule.tags.join(', '), pending.paths.length
          ? T.files(number(pending.paths.length)) : t.noMatches].join(' · ')
        showPage()
      }
      status.textContent = kind === 'apply' ? t.added(number(history[0].added)) :
        kind === 'undo' ? t.undone : kind === 'create' ? t.saved : ''
    } catch (e) {
      status.textContent = ''
      error.textContent = e === 'invalid' ? t.invalid : e === 'stale' ? t.stale : t.storage
      el('reload').hidden = e === 'invalid'
    } finally {
      busy = el('controls').disabled = el('close').disabled = false
      if (!preview.hidden) el('summary').focus()
      else if (kind !== 'list' && form.hidden) el('new').focus()
    }
  }

  function closeEditor() {
    form.hidden = true
    el('new').hidden = false
    for (const key of fields) el(key).value = ''
  }
  el('new').onclick = () => {
    hidePreview()
    form.hidden = false
    el('new').hidden = true
    status.textContent = error.textContent = ''
    el('title').focus()
  }
  el('cancel').onclick = () => {
    closeEditor()
    error.textContent = ''
    el('new').focus()
  }
  form.onsubmit = event => {
    event.preventDefault()
    const rule = Object.fromEntries(fields.map(key => [key, el(key).value]))
    try {
      rule.min = bound(rule.min)
      rule.max = bound(rule.max)
    } catch { error.textContent = t.invalid; return }
    rule.tags = split(rule.tags)
    rule.extensions = split(rule.extensions)
    return send({ kind: 'create', rule })
  }
  el('list').onclick = el('log').onclick = event => {
    const button = event.target.closest('[data-rule]')
    if (!button || busy || button.disabled) return
    const id = Number(button.dataset.id), kind = button.dataset.rule
    const saved = rules.find(row => row.id === id)
    if (kind === 'enable') return send({ kind, id, enabled: !saved.enabled })
    if (kind === 'ask' || kind === 'cancel') {
      hidePreview()
      deleting = kind === 'ask' ? id : null
      render()
      el('list').querySelector(`[data-rule="${deleting ? 'cancel' : 'ask'}"][data-id="${id}"]`)?.focus()
      return
    }
    if (kind === 'preview') {
      form.hidden = true
      el('new').hidden = false
    }
    return send({ kind, id })
  }
  el('apply').onclick = () => {
    if (pending?.paths.length) return send({ kind: 'apply', ...pending })
  }
  el('reload').onclick = () => send({ kind: 'list' })
  return send({ kind: 'list' })
}
