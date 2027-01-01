import { favoriteGroupFor } from './favorites.js'

// These rules run on saved paths, including imports outside the search index.
// Keep the suffixes local to the filename so a dotted parent cannot affect it.
const suffixes = {
  document: 'pdf doc docx docm dotx dotm odt ott rtf txt md markdown pages tex wps org rst xls xlsx xlsm xltx xltm csv tsv numbers ods ots et ppt pptx pptm potx potm ppsx ppsm key odp otp dps epub mobi azw azw3 djvu fb2 cbz cbr',
  image: 'jpg jpeg png heic heif gif webp tiff tif bmp raw cr2 cr3 nef arw dng orf raf svg avif ico jxl',
  audio: 'mp3 flac wav aac m4a aiff aif ogg opus wma alac ape dsf mid midi m4b oga',
  video: 'mp4 mov mkv avi m4v webm wmv flv mpg mpeg 3gp rmvb vob m2ts mts ogv',
  archive: 'zip rar 7z tar gz tgz bz2 xz dmg iso zst lz lzma tbz2 txz jar',
  code: 'js jsx mjs cjs ts tsx mts cts vue svelte html htm xhtml css scss sass less py pyw ipynb rs c h cc cpp cxx hpp m mm swift go java kt kts scala rb php cs fs dart lua r jl pl sh bash zsh fish ps1 bat sql json jsonc xml yaml yml toml graphql gradle zig ex exs erl hs sol',
  design: 'psd ai sketch fig xd indd afdesign afphoto procreate blend c4d',
}
const types = new Map(Object.entries(suffixes).flatMap(([type, list]) =>
  list.split(' ').map(ext => [ext, type])))

export const fileTypes = [...Object.keys(suffixes), 'other']
export const modifiedPeriods = ['today', 'week', 'month', 'earlier']
export const largeBytes = 100 * 1024 ** 2

function fileType(path) {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (['makefile', 'dockerfile', 'cmakelists.txt'].includes(name)) return 'code'
  const dot = name.lastIndexOf('.')
  return dot > 0 ? types.get(name.slice(dot + 1)) ?? 'other' : 'other'
}

export const facets = { kind: fileTypes, modified: modifiedPeriods, size: ['large'] }
export const emptyFacets = { kind: 'all', modified: 'all', size: 'all' }
export const needsMetadata = rule => rule.modified !== 'all' || rule.size !== 'all'

const validText = value => typeof value === 'string' && !/[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(value)
const validName = value => validText(value) && !!value && value.trim() === value

// Preserve null (all pins) vs '' (ungrouped). Do not discard a group when
// it disappears: a missing group must match zero pins, never every pin.
export function normalizeFileCollections(values) {
  const rules = [], ids = new Set(), names = new Set()
  if (!Array.isArray(values)) return rules
  for (const value of values) {
    const { id, name, kind, modified, size, query, group, favorites } = value ?? {}
    if (!validName(id) || !validName(name) || name !== name.normalize('NFC') ||
        ids.has(id) || names.has(name) || typeof favorites !== 'boolean' ||
        typeof query !== 'string' || /[\r\n\0\uD800-\uDFFF]/u.test(query) ||
        !(group === null || group === '' || validName(group)) ||
        !Object.entries(facets).every(([key, options]) => value[key] === 'all' || options.includes(value[key]))) continue
    ids.add(id)
    names.add(name)
    rules.push({ id, name, kind, modified, size, query, group, favorites })
  }
  return rules
}

export function sameFileCollections(a, b) {
  return a.length === b.length && a.every((rule, i) =>
    ['id', 'name', 'kind', 'modified', 'size', 'query', 'group', 'favorites'].every(key => rule[key] === b[i][key]))
}

export function saveFileCollection(rules, rule, input) {
  const name = validText(input) ? input.trim().normalize('NFC') : ''
  if (!name) throw new Error('invalid_collection_name')
  if (rules.some(item => item.id !== rule.id && item.name === name)) throw new Error('duplicate_collection')
  if (rule.id) {
    if (!rules.some(item => item.id === rule.id)) throw new Error('file_collections_changed')
    return rules.map(item => item.id === rule.id ? { ...item, name } : item)
  }
  const id = globalThis.crypto?.randomUUID?.() ?? `files-${Date.now()}-${Math.random().toString(36).slice(2)}`
  return [...rules, { ...rule, id, name }]
}

// Recent files have no manual groups. Both lists use the exact saved path
// substring, including leading/trailing whitespace.
export function filterFileList(files, rule, groups) {
  const query = rule.query.normalize('NFC').toLowerCase()
  return files.filter(({ path }) =>
    (!groups || rule.group === null || favoriteGroupFor(groups, path) === rule.group) &&
    (!query || path.normalize('NFC').toLowerCase().includes(query)))
}

// Count each option with the other two facets still applied.
export function collectFiles(files, metadata, rule, now = new Date()) {
  const counts = Object.fromEntries([...fileTypes, ...modifiedPeriods, 'large'].map(key => [key, 0]))
  counts.kind = counts.modified = counts.size = 0
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const week = new Date(today)
  week.setDate(week.getDate() - (today.getDay() + 6) % 7)
  const month = new Date(now.getFullYear(), now.getMonth(), 1)
  let unavailable = 0
  const matches = files.filter(({ path }) => {
    const kind = fileType(path), periods = []
    const { size, mtime } = metadata.get(path) ?? {}
    const dated = Number.isFinite(mtime) && Math.abs(mtime) <= 8.64e12
    const sized = Number.isFinite(size) && size >= 0
    if (!dated || !sized) unavailable++
    const large = sized && size >= largeBytes
    // Both bridges report modification time in Unix seconds. Recent-file
    // lastOpened is an unrelated timestamp in milliseconds.
    const time = mtime * 1000
    if (dated && time <= now) {
      if (time >= today) periods.push('today')
      if (time >= week) periods.push('week')
      periods.push(time >= month ? 'month' : 'earlier')
    }
    const typeMatch = rule.kind === 'all' || rule.kind === kind
    const dateMatch = rule.modified === 'all' || periods.includes(rule.modified)
    const sizeMatch = rule.size === 'all' || large
    if (dateMatch && sizeMatch) {
      counts.kind++
      counts[kind]++
    }
    if (typeMatch && sizeMatch) {
      counts.modified++
      for (const period of periods) counts[period]++
    }
    if (typeMatch && dateMatch) {
      counts.size++
      if (large) counts.large++
    }
    return typeMatch && dateMatch && sizeMatch
  })
  return { counts, matches, unavailable }
}
