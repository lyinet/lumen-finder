import { conditionFields, groupIssue, isSetGroup, maxConditions, rangeField, setModes } from './collection-conditions.js'
import { esc, operandName } from './common.js'
import { T } from './i18n.js'

export function conditionEditor(root, initial, update) {
  if (isSetGroup(initial) && groupIssue(initial)) {
    root.textContent = T.conditions.invalid
    return { read: () => ({ group: initial }), focusIssue: () => false }
  }
  if (isSetGroup(initial)) {
    const sources = structuredClone(initial.conditions)
    const labels = T.search_sets
    root.innerHTML = `<legend>${labels.title}</legend><p></p>
      <select class="tagin" aria-label="${labels.operation}" data-mode>${setModes.map(key =>
        `<option value="${key}">${labels[key]}</option>`).join('')}</select>
      <button type="button" class="btn small" data-swap>${labels.swap}</button>`
    const mode = root.querySelector('[data-mode]')
    mode.value = initial.mode
    const show = () => {
      root.querySelector('p').textContent = [labels.left, labels.right]
        .map((label, i) => label + ' · ' + operandName(sources[i])).join(' / ')
    }
    show()
    root.querySelector('[data-swap]').onclick = () => { sources.reverse(); show(); update() }
    return {
      read: () => ({ group: { mode: mode.value, conditions: structuredClone(sources) } }),
      focusIssue: () => false,
    }
  }
  const t = T.conditions
  const rows = structuredClone(initial?.conditions || [])
  root.innerHTML = `<legend>${t.title}</legend><p>${t.help}</p>
    <select class="tagin" aria-label="${t.title}" data-mode><option value="and">${t.and}</option><option value="or">${t.or}</option></select>
    <div data-conditions></div><button type="button" class="btn small" data-add>${t.add}</button>`
  const get = selector => root.querySelector(selector)
  const mode = get('[data-mode]'), add = get('[data-add]'), list = get('[data-conditions]')
  mode.value = initial?.mode || 'and'
  const read = () => rows.length ? { group: { mode: mode.value, conditions: structuredClone(rows) } } : {}
  const blank = field => rangeField(field) ? { field, min: '', max: '' } : { field, value: '' }
  const input = (row, i, key) => {
    const label = key === 'value' ? t[row.field] : t[key]
    const attr = row.field === 'modified' ? 'type="date" min="1970-01-01" max="2100-12-31"'
      : row.field === 'size' ? 'inputmode="numeric" maxlength="16"' : 'maxlength="255"'
    return `<label><span>${label}</span><input class="tagin" ${attr} data-part="${key}-${i}" value="${esc(row[key])}"></label>`
  }
  function draw(focus) {
    list.innerHTML = rows.map((row, i) => `<div class="condition-row">
      <select class="tagin" data-field="${i}" aria-label="${t.field(i+1)}">${conditionFields.map(k =>
        `<option value="${k}" ${row.field === k ? 'selected' : ''}>${t[k]}</option>`).join('')}</select>
      <div>${rangeField(row.field) ? input(row, i, 'min') + input(row, i, 'max') : input(row, i, 'value')}</div>
      <button class="btn small" type="button" data-remove="${i}" aria-label="${t.remove(i+1)}">×</button></div>`).join('')
    mode.disabled = rows.length < 2
    add.disabled = rows.length >= maxConditions
    rows.forEach((row, i) => {
      const field = get(`[data-field="${i}"]`)
      field.onchange = () => { rows[i] = blank(field.value); draw(i); update() }
      get(`[data-remove="${i}"]`).onclick = () => { rows.splice(i, 1); draw(Math.min(i, rows.length - 1)); update() }
      for (const key of rangeField(row.field) ? ['min', 'max'] : ['value']) {
        const control = get(`[data-part="${key}-${i}"]`)
        control.oninput = control.onchange = e => { row[key] = control.value; update(e) }
        control.oncompositionend = () => { row[key] = control.value; update() }
      }
    })
    if (focus != null) (focus < 0 ? add : get(`[data-field="${focus}"]`)).focus()
  }
  mode.onchange = () => update()
  add.onclick = () => { if (!add.disabled) { rows.push(blank('extension')); draw(rows.length - 1); update() } }
  draw()
  return {
    read,
    focusIssue() {
      const issue = groupIssue(read().group)
      if (!issue) return false
      const i = issue.index
      get(`[data-part="${rangeField(rows[i]?.field) ? 'min' : 'value'}-${i}"]`)?.focus()
      return true
    },
  }
}
