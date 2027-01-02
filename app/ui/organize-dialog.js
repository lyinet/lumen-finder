import { api } from './bridge.js'
import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { T } from './i18n.js'
import { showTransferDialog } from './transfer-dialog.js'

const fields = ['name', 'target', 'extensions', 'kind', 'min', 'max', 'since', 'until', 'pattern', 'regex', 'enabled']
const blank = () => Object.fromEntries(fields.map(k => [k, k === 'enabled' ? true : k === 'regex' ? false : '']))
const dateText = seconds => {
  if (seconds == null) return ''
  const d = new Date(seconds * 1000)
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}
const numeric = value => {
  if (value === '') return null
  if (!Number.isSafeInteger(+value) || +value < 0) throw 'ruleInvalid'
  return +value
}
const serialize = r => ({
  ...r, name: r.name.trim(), target: r.target.trim(), kind: r.kind || null, min: numeric(r.min), max: numeric(r.max),
  since: r.since ? new Date(r.since + 'T00:00:00').getTime() / 1000 : null,
  until: r.until ? new Date(r.until + 'T23:59:59').getTime() / 1000 : null,
})

export async function showOrganize(onClose, onChange) {
  const t = T.organize_rules, xf = T.file_transfer, cold = T.cold_archive
  const message = code => [t, xf, T.folder_sync].find(group => Object.hasOwn(group, code))?.[code] ?? xf.failed
  const input = (name, label, type = 'text') => `<label>${esc(label)}<input id="org-${name}" type="${type}" ${type === 'number' ? 'min="0" step="1"' : ''}></label>`
  const button = (id, text, style = 'small') => `<button class="btn ${style}" id="org-${id}">${esc(text)}</button>`
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="org-title">
    <div class="modal-card matches-card snapshot-card transfer-card plan-card">
      <div class="matches-head"><h3 id="org-title">${esc(t.title)}</h3><div class="modal-acts">
      ${button('log', xf.log)}${button('close', T.share_close)}</div></div>
      <div class="plan-folders">${button('source', T.folder_sync.source)}<bdi id="org-path"></bdi></div>
      <section id="org-editor"><p>${esc(t.help)}</p>
        <div class="modal-acts"><select id="org-order" aria-label="${esc(t.priority)}"></select>
          ${button('add', t.add)}${button('up', t.up)}${button('down', t.down)}${button('remove', t.remove)}</div>
        <div class="xf-controls" id="org-fields">
          ${input('name', t.name)}${input('target', t.target)}${input('extensions', t.extensions)}
          <label>${esc(cold.type)}<select id="org-kind"><option value="">${esc(T.all)}</option>
          ${Object.entries(T.kind).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
          ${input('min', cold.min, 'number')}${input('max', cold.max, 'number')}
          ${input('since', t.since, 'date')}${input('until', t.until, 'date')}
          ${input('pattern', t.pattern)}${input('regex', t.regex, 'checkbox')}${input('enabled', t.enabled, 'checkbox')}
        </div>
      </section>
      <div role="status" id="org-status"></div><div role="alert" id="org-error"></div>
      <div class="plan-list" id="org-list" tabindex="0" aria-label="${esc(t.preview)}"></div>
      <div class="modal-acts">${button('prev', T.folder_summary.previous)}<span id="org-page"></span>${button('next', T.folder_summary.next)}
        <span class="grow"></span>${button('save', t.save)}${button('edit', t.edit)}${button('preview', t.preview, 'primary')}
        ${button('commit', t.commit, 'primary')}${button('undo', T.archives.undo)}</div>
    </div></div>`)
  document.body.append(modal)
  const el = k => modal.querySelector('#org-' + k)
  const release = trapFocus(modal, () => close(), '#org-source')
  let rules = [], index = 0, source = '', page = 0, plan, batch, busy = false, closed = false, loaded = false
  function close(log = false) {
    if (busy || closed) return
    closed = true
    release()
    modal.remove()
    if (log) showTransferDialog([], true, onClose, onChange, log === true ? undefined : log)
    else onClose()
  }
  function controls() {
    for (const k of ['log', 'close', 'source', 'edit', 'undo', 'prev', 'next']) el(k).disabled = busy
    for (const k of [...fields, 'add', 'order', 'remove', 'save']) el(k).disabled = busy || !loaded
    el('up').disabled = busy || !index
    el('down').disabled = busy || index >= rules.length - 1
    el('remove').disabled = el('order').disabled = busy || !rules.length
    el('fields').hidden = !rules.length
    el('editor').hidden = el('save').hidden = el('preview').hidden = !!plan
    el('edit').hidden = el('list').hidden = !plan
    el('preview').disabled = busy || !source || !rules.some(r => r.enabled)
    el('commit').hidden = !plan || !!batch
    el('commit').disabled = busy || !!batch || !plan?.rows.some(r => r.status === 'ready')
    el('undo').hidden = !batch?.rows.some(r => r.undoable)
    for (const k of ['prev', 'next', 'page']) el(k).hidden = !(plan?.rows.length > 50)
    el('prev').disabled = busy || !page
    el('next').disabled = busy || (page + 1) * 50 >= (plan?.rows.length ?? 0)
  }
  function order() {
    el('order').innerHTML = rules.map((r, i) => `<option value="${i}">${i + 1} · ${esc(r.name || t.name)}${r.enabled ? '' : ' · ' + esc(t.off)}</option>`).join('')
    el('order').value = String(index)
  }
  const prop = k => ['enabled', 'regex'].includes(k) ? 'checked' : 'value'
  function edit() {
    plan = batch = null
    el('status').textContent = el('error').textContent = ''
    order()
    if (rules.length) for (const k of fields) el(k)[prop(k)] = rules[index][k] ?? ''
    controls()
  }
  function render() {
    const rows = plan.rows, start = page * 50
    const statuses = batch?.rows ?? rows
    const n = statuses.filter(r => r.status === (batch ? 'done' : 'ready')).length
    el('status').textContent = (batch ? xf.result : xf.preview)(n, rows.length - n) +
      ' · ' + xf.conflicts + ' ' + statuses.filter(r => r.status === 'conflict').length
    el('error').textContent = [batch?.listsFailed && xf.listsFailed, batch?.delayed && T.rename.delayed].filter(Boolean).join(' ')
    el('list').innerHTML = rows.slice(start, start + 50).map((r, i) => {
      const code = statuses[start + i].status
      return `<div class="ds-row"><div class="ds-meta"><bdi>${esc(r.from)}</bdi>
        ${r.to ? '<bdi>→ ' + esc(r.to) + '</bdi>' : ''}</div>
        <div class="ds-kind"><strong>${esc(r.rule ?? '—')}</strong><span class="${code === 'conflict' ? 'org-conflict' : ''}">${esc(code === 'done' ? xf.moved : message(code))}</span></div></div>`
    }).join('')
    el('list').scrollTop = 0
    el('page').textContent = `${start + 1}–${Math.min(rows.length, start + 50)} / ${rows.length}`
    controls()
  }
  async function run(action) {
    if (busy || closed || (action !== 'load' && (el(action).disabled || el(action).hidden))) return
    busy = true
    controls()
    el('error').textContent = ''
    el('status').textContent = T.quick_batch_busy
    try {
      if (action === 'load') {
        rules = (await api.organize({ action })).map(r => ({ ...r, since: dateText(r.since), until: dateText(r.until) }))
        if (!rules.length) rules.push(blank())
        loaded = true
        edit()
      } else if (action === 'source') {
        source = await api.pickFolder('source') || source
        el('path').textContent = source
        edit()
      } else if (action === 'save') {
        await api.organize({ action, rules: rules.map(serialize) })
        el('status').textContent = t.saved
      } else {
        if (action === 'preview') plan = await api.organize({ action, source, rules: rules.map(serialize) })
        else {
          batch = await api.organize({ action, revision: plan.revision })
          onChange()
        }
        page = 0
        render()
      }
    } catch (error) {
      edit()
      el('error').textContent = error === 'staleTransfer' ? xf.stale : message(error)
    } finally { busy = false; controls() }
  }
  for (const k of fields) el(k).oninput = () => {
    if (busy || !rules.length) return
    rules[index][k] = el(k)[prop(k)]
    el('status').textContent = ''
    if (k === 'name' || k === 'enabled') order()
    controls()
  }
  el('order').onchange = () => { index = Number(el('order').value); edit() }
  el('add').onclick = () => { index = rules.push(blank()) - 1; edit() }
  el('remove').onclick = () => { rules.splice(index, 1); index = Math.max(0, index - 1); edit() }
  for (const [k, step] of [['up', -1], ['down', 1]]) el(k).onclick = () => {
    if (el(k).disabled) return
    const [rule] = rules.splice(index, 1)
    index += step
    rules.splice(index, 0, rule)
    edit()
  }
  el('edit').onclick = edit
  el('prev').onclick = () => { page--; render() }
  el('next').onclick = () => { page++; render() }
  el('close').onclick = () => close()
  el('log').onclick = () => close(true)
  el('undo').onclick = () => close(batch)
  for (const k of ['source', 'save', 'preview', 'commit']) el(k).onclick = () => run(k)
  await run('load')
}
