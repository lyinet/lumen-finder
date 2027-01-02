// Mirror file_relations.rs on the browser's visible index. No file contents
// or annotation data are used to infer a connection.
import { compareMetadataText as compare } from './metadata.js'

const pageSize = 40
const suffix = /(?:[ ._-]+(?:exported|export|final|edited|edit|copy|converted|preview|resized|v(?:ersion)?[ _-]?[0-9]+(?:\.[0-9]+)*|导出|導出|輸出|副本|终版|終版|修改版)(?:[ _-]?[0-9]+)?| *[(（][0-9]+[)）]|@[1-9][0-9]*x)$/u
const formats = [
  ['doc docx pages ppt pptx key odt md', 'pdf'],
  ['xlsx xls numbers', 'pdf csv'],
  ['psd ai svg fig sketch raw dng', 'pdf png jpg jpeg webp'],
  ['wav aiff flac', 'mp3 aac m4a'],
  ['mov prproj fcpxml', 'mp4 webm'],
].map(pair => pair.map(list => new Set(list.split(' '))))
const exportsTo = (from, to) => formats.some(([sources, outputs]) => sources.has(from) && outputs.has(to))
const valid = path => typeof path === 'string' && path.startsWith('/') && !path.includes('\0') &&
  path.slice(1).split('/').every(part => part && part !== '.' && part !== '..')

function describe(path) {
  const slash = path.lastIndexOf('/')
  const parent = path.slice(0, slash).normalize('NFC')
  const name = path.slice(slash + 1).normalize('NFC').toLowerCase()
  const dot = name.lastIndexOf('.')
  const end = dot > 0 && dot < name.length - 1 ? dot : name.length
  const stem = name.slice(0, end)
  const ancestors = []
  let root = stem
  for (;;) {
    const next = root.replace(suffix, '')
    if (!next.trim() || next === root) break
    ancestors.push(next)
    root = next
  }
  return { parent, stem, root, ancestors, ext: name.slice(end + 1) }
}

function direction(from, to) {
  if (from.root !== to.root) return null
  if (from.stem !== to.stem) {
    // Compare whole intermediate stems, including versions such as Plan-v2.
    if (to.ancestors.includes(from.stem)) return 'output'
    if (from.ancestors.includes(to.stem)) return 'source'
    return 'version'
  }
  if (exportsTo(from.ext, to.ext)) return 'output'
  if (exportsTo(to.ext, from.ext)) return 'source'
  return null
}

export function previewRelations(files, request) {
  const { path, filter = 'all', page = 0 } = request
  const counts = { all: 0, format: 0, derived: 0, folder: 0 }
  if (!Object.hasOwn(counts, filter) || !Number.isInteger(page) || page < 0 || page > 0xffffffff ||
      Object.keys(request).some(k => !['path', 'filter', 'page'].includes(k))) throw 'invalid'
  if (!valid(path) || !files.some(file => file.path === path)) throw 'missing'
  const anchor = describe(path)
  const seen = new Set([path]), matches = []
  for (const file of files) {
    if (seen.has(file.path) || !valid(file.path)) continue
    seen.add(file.path)
    const other = describe(file.path)
    const format = anchor.stem === other.stem && !!anchor.ext && !!other.ext && anchor.ext !== other.ext
    const derived = direction(anchor, other)
    const folder = anchor.parent === other.parent
    if (!format && !derived && !folder) continue
    counts.all++
    if (format) counts.format++
    if (derived) counts.derived++
    if (folder) counts.folder++
    const row = { path: file.path, format, derived, folder, cloud: !!file.cloud, offline: !!file.offline }
    if (filter === 'all' || row[filter]) matches.push(row)
  }
  matches.sort((a, b) => b.format - a.format || !!b.derived - !!a.derived || b.folder - a.folder || compare(a.path, b.path))
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1))
  return { counts, rows: matches.slice(current * pageSize, (current + 1) * pageSize), page: current, pageSize }
}
