import { esc } from './common.js'
import { h, trapFocus } from './dialog.js'
import { T, LANG } from './i18n.js'
import { formatExpression, moveNode, newCondition, newGroup, operators, parseExpression, queryFields, validateExpression } from './query-expression.js'

export function showQueryBuilder({ opener, query, saved, preview, apply, save }) {
  const t = T.builder
  const modal = h(`<div class="modal-bg" role="dialog" aria-modal="true" aria-labelledby="qb-title">
    <div class="modal-card qb-card">
      <div class="matches-head"><h3 id="qb-title">${esc(t.title)}</h3><span class="grow"></span>
        <button class="btn small" id="qb-reset">${esc(t.reset)}</button>
        <button class="btn small" id="qb-close">${esc(T.cancel)}</button></div>
      <div class="qb-help">${esc(t.help)}</div>
      <div id="qb-tree"></div>
      <label for="qb-text">${esc(t.text)}</label>
      <textarea id="qb-text" rows="3" dir="ltr" spellcheck="false"></textarea>
      <div class="qb-actions"><span role="status" id="qb-status"></span>
        <button class="btn primary" id="qb-apply">${esc(t.run)}</button></div>
      <div class="qb-actions"><input id="qb-name" maxlength="120" aria-label="${esc(t.savedName)}" placeholder="${esc(t.savedName)}">
        <button class="btn" id="qb-save">${esc(saved ? t.update : t.save)}</button></div>
    </div></div>`)
  const el = id => modal.querySelector('#qb-' + id)
  const tree = el('tree'), text = el('text'), status = el('status'), name = el('name')
  name.value = saved?.name || ''
  let root, rows, timer, revision = 0, closed = false, busy = false, valid = false
  function close() {
    if (busy || closed) return
    closed = true
    cancelPreview()
    release()
    modal.remove()
    opener?.focus()
  }
  document.body.append(modal)
  const release = trapFocus(modal, close, '#qb-text')
  el('close').onclick = close
  function cancelPreview() {
    clearTimeout(timer)
    revision++
  }
  function controls() {
    el('save').disabled = el('apply').disabled = busy || !valid
    el('reset').disabled = el('close').disabled = name.disabled = text.disabled = busy
    tree.inert = busy
  }
  function check(fromText = false) {
    cancelPreview()
    valid = false
    if (!fromText) text.value = formatExpression(root)
    try {
      if (fromText) {
        root = parseExpression(text.value)
        render()
      }
      validateExpression(root)
      valid = true
    } catch (e) {
      if (fromText) {
        tree.innerHTML = ''
        rows = []
      }
      status.textContent = t[e.message] || t.syntax
    }
    controls()
    text.setAttribute('aria-invalid', String(!valid))
    if (!valid) return
    status.textContent = t.loading
    const current = revision, value = formatExpression(root)
    timer = setTimeout(async () => {
      try {
        const { total } = await preview(value)
        if (revision === current) status.textContent = t.matches(total.toLocaleString(LANG))
      } catch {
        if (revision === current) status.textContent = T.search_error
      }
    }, 120)
  }

  function render() {
    rows = []
    function row(node, parent, index, depth) {
      const id = rows.push({ node, parent, index, depth }) - 1
      const button = (action, label, icon = label, disabled = false) =>
        `<button class="btn small" data-row="${id}" data-action="${action}" title="${esc(label)}" aria-label="${esc(label)}" ${disabled ? 'disabled' : ''}>${esc(icon)}</button>`
      const select = (values, selected, label) => `<select data-row="${id}" aria-label="${esc(label)}">${values.map(key =>
        `<option value="${key}" ${key === selected ? 'selected' : ''}>${esc(t[key])}</option>`).join('')}</select>`
      const siblings = parent?.node.items
      const move = !parent ? '' : `<span class="qb-move">
        ${button('up', t.up, '↑', !index)}${button('down', t.down, '↓', index === siblings.length - 1)}
        ${button('out', t.out, '←', !parent.parent)}
        ${button('in', t.into, '→', !(siblings[index - 1]?.items || siblings[index + 1]?.items))}
        ${button('remove', t.remove, '×')}</span>`
      if (!node.items) return `<div class="qb-row">${select(queryFields, node.field, t.field)}
        <input data-row="${id}" aria-label="${esc(t[node.field])}" placeholder="${esc(t.examples[node.field] || t[node.field])}"
          value="${esc(node.value)}">${move}</div>`
      const info = rows[id]
      return `<fieldset class="qb-group"><legend>${esc(t.group)} ${id + 1}</legend>
        <div class="qb-row">${select(operators, node.op, t.join)}
          ${button('condition', t.add, t.add, rows.length >= 64 || depth >= 12)}
          ${button('group', t.addGroup, t.addGroup, depth >= 11)}${move}</div>
        ${node.items.map((child, i) => row(child, info, i, depth + 1)).join('')}</fieldset>`
    }
    tree.innerHTML = row(root, null, 0, 0)
  }
  tree.oninput = event => {
    const { target } = event
    if (busy || target.tagName !== 'INPUT') return
    const item = rows[target.dataset.row]
    if (!item || item.node.items) return
    item.node.value = target.value
    check()
  }
  tree.onchange = ({ target }) => {
    if (busy || target.tagName !== 'SELECT') return
    const item = rows[target.dataset.row]
    if (!item) return
    if (item.node.items) item.node.op = target.value
    else item.node.field = target.value
    render()
    check()
    tree.querySelector('select[data-row="' + target.dataset.row + '"]')?.focus()
  }
  tree.onclick = ({ target }) => {
    const { action, row } = target.dataset
    if (busy || !action || target.disabled || !rows[row]) return
    const { node, parent, index } = rows[row]
    const siblings = parent?.node.items
    if (action === 'condition' || action === 'group') {
      if (rows.length + (action === 'group' ? 2 : 1) > 64) {
        status.textContent = t.limits
        return
      }
      node.items.push(action === 'group' ? newGroup(node.op === 'AND' ? 'OR' : 'AND') : newCondition())
    } else if (action === 'remove') siblings.splice(index, 1)
    else if (action === 'up' || action === 'down') moveNode(root, node, parent.node, index + (action === 'up' ? -1 : 1))
    else if (action === 'out') moveNode(root, node, parent.parent.node, parent.index + 1)
    else if (action === 'in') moveNode(root, node, siblings[index - 1]?.items ? siblings[index - 1] : siblings[index + 1])
    render()
    check()
    const focus = action === 'remove' ? parent.node : ['group', 'condition'].includes(action) ? node.items.at(-1) : node
    const id = rows.findIndex(entry => entry.node === focus)
    tree.querySelector((focus.items ? 'select' : 'input') + '[data-row="' + id + '"]')?.focus()
  }
  text.oninput = () => check(true)
  el('reset').onclick = () => {
    root = newGroup()
    render()
    check()
    tree.querySelector('input')?.focus()
  }
  el('apply').onclick = () => {
    if (!valid || busy || closed) return
    close()
    apply(formatExpression(root))
  }
  el('save').onclick = async () => {
    if (!valid || busy || closed) return
    cancelPreview()
    if (!name.value.trim()) {
      status.textContent = T.preset_name_required
      return name.focus()
    }
    busy = true
    controls()
    const query = formatExpression(root)
    try {
      const next = await save(query, name.value.trim())
      busy = false
      close()
      apply(query, next)
    } catch (error) {
      status.textContent = error?.message || T.action_error
      busy = false
      controls()
    }
  }
  if (query.trim()) {
    text.value = query
    check(true)
  } else el('reset').onclick()
}
