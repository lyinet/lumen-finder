// The same explicit group grammar is used in search/query/expression.rs.
// Only opt in for structured queries. Ordinary words, quoted literals and
// the original multi-extension syntax keep their existing search semantics.
import { readFilter } from './query-syntax.js'

export const queryFields = ['name', 'ext', 'size', 'date', 'after', 'before', 'tag', 'content', 'word']
export const operators = ['AND', 'OR', 'NOT']
export const newCondition = () => ({ field: 'name', value: '' })
export const newGroup = (op = 'AND') => ({ op, items: [newCondition()] })

export function isExpression(text) {
  return /^\s*(?:(?:AND|OR|NOT)\s*\(|(?:tag|content|word):|NOT\s+(?:name|ext|size|date|after|before|tag|content|word):|\(+\s*(?:name|ext|size|date|after|before|tag|content|word):)/i.test(text) ||
    /^\s*(?:name|ext|size|date|after|before):/i.test(text) &&
    (/\\["\\]/.test(text) || /\s(?:AND|OR|NOT)\s|\s(?:content|tag|word):/i.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '')))
}

export function formatExpression(node) {
  return node.items ? node.op + '(' + node.items.map(formatExpression).join(', ') + ')'
    : node.field + ':' + JSON.stringify(node.value)
}

function fail(code) { throw new Error(code) }

export function validateExpression(root) {
  let count = 0
  function visit(node, depth) {
    if (++count > 64 || depth > 12) fail('limits')
    if (node.items) {
      if (!operators.includes(node.op)) fail('syntax')
      if (!node.items.length) fail('empty')
      for (const child of node.items) visit(child, depth + 1)
      return
    }
    const { field, value } = node
    if (!queryFields.includes(field)) fail('syntax')
    if (!value.trim() || /\p{Cc}/u.test(value)) fail('missing')
    if (field === 'tag') {
      if ([...value.trim()].length > 64 || /[,，]/u.test(value)) fail('badTag')
    } else if (field !== 'content' && field !== 'word') {
      const result = readFilter({ value: field + ':' + value, closed: true }, Date.now())
      if (result?.error) fail(result.error)
    }
  }
  visit(root, 0)
  if ([...formatExpression(root)].length > 2000) fail('limits')
}

// Named groups preserve single-child AND/OR and NOT over a conjunction.
// Also accept infix notation with NOT > AND > OR and implicit conjunction.
export function parseExpression(text) {
  if ([...text].length > 2000) fail('limits')
  let pos = 0
  function take(re) {
    while (/\s/u.test(text[pos] || '')) pos++
    const match = re.exec(text.slice(pos))
    if (match) pos += match[0].length
    return match?.[0]
  }
  function atom(depth) {
    if (depth > 12) fail('limits')
    const call = take(/^(?:AND|OR|NOT)\s*\(/i)
    if (call) {
      const op = call.slice(0, -1).trim().toUpperCase()
      if (take(/^\)/)) fail('empty')
      const items = [any(depth + 1)]
      while (take(/^,/)) items.push(any(depth + 1))
      if (!take(/^\)/)) fail('syntax')
      return { op, items }
    }
    if (take(/^NOT\b/i)) return { op: 'NOT', items: [atom(depth + 1)] }
    if (take(/^\(/)) {
      const part = any(depth + 1)
      if (!take(/^\)/)) fail('syntax')
      return part
    }
    const key = take(/^[^\s(),":]+:/u)
    const field = key ? key.slice(0, -1).toLowerCase() : 'word'
    let value
    if (take(/^"/)) {
      value = ''
      while (pos < text.length && text[pos] !== '"') {
        if (text[pos] === '\\' && !['"', '\\'].includes(text[++pos])) fail('quotes')
        value += text[pos++]
      }
      if (text[pos++] !== '"') fail('quotes')
    } else {
      value = take(/^[^\s(),":]+/u)
      if (!value || (!key && /^(?:AND|OR)$/i.test(value))) fail('syntax')
    }
    if (pos < text.length && !/[\s,)]/u.test(text[pos])) fail('syntax')
    return { field, value }
  }
  function all(depth) {
    const items = [atom(depth)]
    while (true) {
      const explicit = take(/^AND(?=\s|$)/i)
      if (!explicit && (pos === text.length || /^(?:[,)]|OR(?:\s|$))/i.test(text.slice(pos)))) break
      items.push(atom(depth))
    }
    return items.length === 1 ? items[0] : { op: 'AND', items }
  }
  function any(depth) {
    const items = [all(depth)]
    while (take(/^OR(?=\s|$)/i)) items.push(all(depth))
    return items.length === 1 ? items[0] : { op: 'OR', items }
  }
  if (!text.trim()) fail('empty')
  const node = any(0)
  if (pos !== text.length) fail('syntax')
  const root = node.items ? node : { op: 'AND', items: [node] }
  // Repeated legacy ext: filters are a union.
  if (!isExpression(text)) {
    const extensions = root.items.filter(item => item.field === 'ext')
    if (extensions.length > 1) {
      root.items = root.items.filter(item => item.field !== 'ext')
      root.items.push({ op: 'OR', items: extensions })
    }
  }
  validateExpression(root)
  return root
}

// A target must belong to this tree and be outside the moved subtree.
export function moveNode(root, node, target, index = target?.items?.length) {
  if (!Array.isArray(target?.items) || !Number.isInteger(index) || index < 0 || index > target.items.length) return false
  function parent(group, child) {
    if (group.items?.includes(child)) return group
    for (const item of group.items || []) {
      const found = parent(item, child)
      if (found) return found
    }
  }
  const source = parent(root, node)
  if (!source || target === node || parent(node, target) || (target !== root && !parent(root, target))) return false
  source.items.splice(source.items.indexOf(node), 1)
  target.items.splice(index, 0, node)
  return true
}
