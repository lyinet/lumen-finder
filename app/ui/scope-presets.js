// The four explicit lists are one unit. Automatic drives and content settings
// stay global, including when a named scope is restored.
import { indexExcluded, prepareExclusions } from './index-exclusions.js'

export const scopeKeys = ['roots', 'excluded_paths', 'excluded_names', 'index_exclusions']
const fail = code => { throw new Error(code) }
const validPath = path => typeof path === 'string' && path.startsWith('/') &&
  !/[\0\p{Cs}]/u.test(path) && !path.split('/').includes('..')
const validSkip = name => typeof name === 'string' && name && name === name.trim() &&
  (name.startsWith('*.') ? /^\*\.[^./\\*\s\0]+$/.test(name) :
    !['.', '..'].includes(name) && !/[/\\*\0]/.test(name))

export function scopeName(value) {
  const name = typeof value === 'string' && value.trim().normalize('NFC')
  if (!name || [...name].length > 80 || /[\p{Cc}\p{Cs}]/u.test(name)) fail('invalid_scope_name')
  return name
}

export function indexScope(config) {
  const { roots, excluded_paths, excluded_names, index_exclusions = [] } = config
  if (config.scope_needs_review || !Array.isArray(roots) || !roots.length || !roots.every(validPath) ||
      !Array.isArray(excluded_paths) || !excluded_paths.every(validPath) ||
      !Array.isArray(excluded_names) || !excluded_names.every(validSkip) ||
      !Array.isArray(index_exclusions)) fail('invalid_scope_preset')
  const rules = prepareExclusions(index_exclusions)
  if (rules.some((r, i) => r.value !== index_exclusions[i].value)) fail('invalid_scope_preset')
  return { roots: [...roots], excluded_paths: [...excluded_paths], excluded_names: [...excluded_names], index_exclusions: rules }
}

// Match Rust Path components without changing the strings stored in presets
// and settings snapshots. Parent traversal is rejected by validPath above.
const directoryKey = path => '/' + path.split('/').filter(part => part && part !== '.').join('/')
const ruleKey = item => typeof item === 'string' ? item : JSON.stringify([item.kind, item.value])
function difference(rows, other, keyFor) {
  const keys = new Set(other.map(keyFor))
  return rows.filter(row => !keys.has(keyFor(row)))
}

export function scopeChanges(before, after) {
  return scopeKeys.flatMap(key => {
    const keyFor = key === 'roots' || key === 'excluded_paths' ? directoryKey : ruleKey
    const added = difference(after[key], before[key], keyFor)
    const removed = difference(before[key], after[key], keyFor)
    return added.length || removed.length ? [{ key, added, removed }] : []
  })
}

export const activeScope = (rows, current) => rows.find(p => !scopeChanges(current, p.scope).length)

export function checkedPreset(row) {
  if (scopeName(row.name) !== row.name || !row.scope?.index_exclusions) fail('invalid_scope_preset')
  return { name: row.name, scope: indexScope(row.scope) }
}

const within = (path, root) => root === '/' || path === root || path.startsWith(root + '/')

// Mirror the preview's virtual drives and the scan filter's explicit nested
// root exception. Structured exclusions always take priority.
export function scopeFilter(scope, options, home) {
  const roots = scope.roots.map(directoryKey)
  const excluded = scope.excluded_paths.map(directoryKey)
  const auto = []
  if (options.include_external) auto.push('/Volumes')
  if (options.include_icloud) auto.push(home + '/Library/Mobile Documents/com~apple~CloudDocs')
  if (options.include_cloud_storage) auto.push(home + '/Library/CloudStorage')
  roots.push(...auto.filter(root => !excluded.some(p => within(root, p))))
  roots.sort((a, b) => b.length - a.length)
  const names = new Set(scope.excluded_names)
  const exts = new Set(scope.excluded_names.filter(n => n.startsWith('*.')).map(n => n.slice(2).toLowerCase()))
  return file => {
    const path = file.path
    const root = roots.find(r => within(path, r))
    if (!root || indexExcluded(scope.index_exclusions, path) ||
        excluded.some(p => within(path, p) && !within(root, p))) return false
    const parts = path.slice(root.length).split('/')
    const name = parts.pop().replace(/^\.(.+)\.icloud$/, '$1')
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
    return !exts.has(ext) && !parts.some(part => names.has(part))
  }
}
