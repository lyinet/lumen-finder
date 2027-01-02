// A virtual index and a single localStorage record mirror file_tags::rules.
import { cleanTag, loadAnnotations, saveAnnotations } from './file-tags-preview.js'

const comparisonKey = text => text.normalize('NFC').toLowerCase()

function cleanRule(input) {
  const field = (text, max) => {
    const s = text.trim()
    if ([...s].length > max || /\p{Cc}/u.test(s)) throw 'invalid'
    return s
  }
  const unique = items => [...new Set(items)].sort()
  const tags = unique(input.tags.map(cleanTag))
  const extensions = unique(input.extensions.map(text => {
    const ext = comparisonKey(field(text.trim().replace(/^\./, ''), 64))
    if (!ext || /[.,，/\s]/u.test(ext)) throw 'invalid'
    return ext
  }))
  const title = field(input.title, 100), name = field(input.name, 255), path = field(input.path, 4096)
  const { min, max } = input
  if (!title || !tags.length || [min, max].some(n => n != null && (!Number.isSafeInteger(n) || n < 0)) ||
      (min != null && max != null && min > max) || (!name && !path && !extensions.length && min == null && max == null)) throw 'invalid'
  return { title, tags, extensions, min, max, name, path }
}

function matches(files, { name, path, extensions, min, max }) {
  const title = comparisonKey(name), folder = comparisonKey(path)
  const suffixes = new Set(extensions.map(comparisonKey))
  return files.filter(f => (min == null || f.size >= min) && (max == null || f.size <= max) &&
    (!suffixes.size || suffixes.has(comparisonKey(f.ext ?? ''))) &&
    comparisonKey(f.name).includes(title) && comparisonKey(f.path).includes(folder))
    .map(f => f.path).sort()
}

export async function mockTagRules(request, visible) {
  const { kind, id } = request
  const state = loadAnnotations()
  const { files, rules, history } = state
  const saved = rules.find(row => row.id === id)
  let paths = []
  if (kind === 'create') {
    rules.unshift({ id: ++state.lastRule, enabled: true, rule: cleanRule(request.rule) })
  } else if (kind === 'enable' || kind === 'delete') {
    if (!saved) throw 'stale'
    if (kind === 'delete') rules.splice(rules.indexOf(saved), 1)
    else saved.enabled = request.enabled
  } else if (kind === 'preview' || kind === 'apply') {
    if (!saved?.enabled) throw 'stale'
    const found = matches(visible(), saved.rule)
    if (kind === 'preview') paths = found
    else {
      if (found.length !== request.paths.length || found.some((path, i) => path !== request.paths[i])) throw 'stale'
      if (!found.length) throw 'invalid'
      const { title, tags } = saved.rule, changes = []
      for (const path of found) {
        const item = files.get(path) ?? { tags: [], note: null }
        for (const tag of tags) {
          if (item.tags.includes(tag)) continue
          item.tags.push(tag)
          changes.push([path, tag])
        }
        files.set(path, item)
      }
      history.unshift({ id: ++state.lastBatch, title, tags, applied: Math.floor(Date.now() / 1000),
        matched: found.length, added: changes.length, changes, undone: false })
    }
  } else if (kind === 'undo') {
    const batch = history.find(row => row.id === id)
    if (!batch || batch.undone || !batch.added) throw 'stale'
    for (const [path, tag] of batch.changes) {
      const item = files.get(path)
      item.tags = item.tags.filter(t => t !== tag)
      if (!item.tags.length && !item.note && !item.color) files.delete(path)
    }
    batch.undone = true
    batch.changes = []
  } else if (kind !== 'list') throw 'invalid'
  if (kind !== 'list' && kind !== 'preview') saveAnnotations(state)
  return { rules, history: history.map(({ changes, ...row }) => row), paths }
}
