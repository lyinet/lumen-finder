// A group is an additional constraint on the existing keyword and type scope.
// String bounds keep empty ends distinct from zero throughout editing and JSON.
export const conditionFields = ['extension', 'size', 'modified', 'path', 'name']
export const maxConditions = 32
export const rangeField = field => field === 'size' || field === 'modified'
export const KINDS = new Set(['document', 'pdf', 'spreadsheet', 'presentation', 'image', 'video', 'audio', 'ebook', 'design', 'archive'])
export const previewBuiltins = new Map([
  ['invoices', /发票|invoice|收据/i], ['contracts', /合同|协议|contract/i],
  ['ids', /证件|护照|passport|身份证/i], ['screenshots', /^(Screenshot|截屏)/], ['resumes', /简历|resume/i],
])
export const setModes = ['intersection', 'union', 'difference']
export const isSetGroup = group => setModes.includes(group?.mode)

// A set stores only the membership rules, never IDs, pin order or usage.
// Keep the depth limit in sync with lumen-core's valid_group.
export function validOperand(row, depth = 1) {
  if (row?.field === 'builtin') return previewBuiltins.has(row.id)
  return row?.field === 'rule' && !row.semantic && typeof row.name === 'string' && !!row.name.trim() &&
    [...row.name].length <= 120 && !/[\r\n\0\uD800-\uDFFF]/u.test(row.name) &&
    typeof row.query === 'string' && [...row.query].length <= 2000 && !/[\0\uD800-\uDFFF]/u.test(row.query) &&
    Array.isArray(row.kinds) && row.kinds.length <= KINDS.size && row.kinds.every(k => KINDS.has(k)) &&
    !!(row.query.trim() || row.kinds.length || row.group) && !groupIssue(row.group, depth)
}

export function portableGroup({ mode, conditions }) {
  return { mode, conditions: conditions.map(({ field, min, max, value, id, name, query, kinds, group }) => {
    if (field === 'builtin') return { field, id }
    if (field === 'rule') return { field, name, query, kinds: [...kinds], ...(group ? { group: portableGroup(group) } : {}) }
    return rangeField(field) ? { field, min, max } : { field, value }
  }) }
}

function dateSeconds(text) {
  if (!/^\d{4}-\d\d-\d\d$/.test(text) || text < '1970-01-01' || text > '2100-12-31') return NaN
  const ms = Date.parse(text + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(text) ? ms / 1000 : NaN
}
const bytes = text => /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : NaN

export function groupIssue(group, depth = 0) {
  if (group === undefined) return
  if (isSetGroup(group)) {
    if (depth >= 3 || !Array.isArray(group.conditions) || group.conditions.length !== 2 ||
        !group.conditions.every(row => validOperand(row, depth + 1))) return { index: 0, code: 'invalid' }
    return
  }
  if (!group || !['and', 'or'].includes(group.mode) || !Array.isArray(group.conditions) ||
      !group.conditions.length || group.conditions.length > maxConditions) return { index: 0, code: 'invalid' }
  for (const [index, row] of group.conditions.entries()) {
    if (!conditionFields.includes(row?.field)) return { index, code: 'invalid' }
    const { field, value, min, max } = row
    if (rangeField(field)) {
      const parse = field === 'size' ? bytes : dateSeconds
      if (![min, max].every(v => typeof v === 'string' && v.length <= 16 && (!v || Number.isFinite(parse(v)))) ||
          (!min && !max)) return { index, code: field === 'size' ? 'badSize' : 'badDate' }
      if (min && max && parse(min) > parse(max)) return { index, code: 'reversed' }
    } else {
      if (typeof value !== 'string' || !value.trim() || [...value].length > 255 ||
          /[\p{Cc}\uD800-\uDFFF]/u.test(value)) return { index, code: 'invalid' }
      if (field === 'extension' && !/^\.?[a-z0-9_+-]+$/i.test(value)) return { index, code: 'badExtension' }
    }
  }
}

export function conditionFilter(group) {
  if (isSetGroup(group) || groupIssue(group)) return () => false
  const tests = group.conditions.map(({ field, value, min, max }) => {
    if (rangeField(field)) {
      const date = field === 'modified', parse = date ? dateSeconds : bytes
      const from = min ? parse(min) : -Infinity, to = max ? parse(max) + (date ? 86399 : 0) : Infinity
      return file => {
        const n = date ? file.mtime : file.size
        return n >= from && n <= to
      }
    }
    if (field === 'extension') {
      const ext = value.replace(/^\./, '').toLowerCase()
      return file => file.ext.toLowerCase() === ext
    }
    // Mirror SQLite instr(lower(...)) for literal substrings, including % and _.
    const fold = s => s.normalize('NFC').replace(/[A-Z]/g, ch => ch.toLowerCase())
    const part = fold(value)
    return file => fold(field === 'path' ? file.parent : file.name).includes(part)
  })
  return group.mode === 'and' ? file => tests.every(test => test(file)) : file => tests.some(test => test(file))
}

// Migrate only legacy filters whose exact semantics survive the conversion.
// Free text, pinyin, compound syntax and type chips stay in their original fields.
export function editCollectionFields(fields) {
  if (fields.group) return fields
  const ext = /^ext:(\.?[a-z0-9_+-]+)$/i.exec(fields.query)
  if (!ext) return fields
  return { ...fields, query: '', group: { mode: 'and', conditions: [{ field: 'extension', value: ext[1] }] } }
}
