import { groupIssue, portableGroup } from './collection-conditions.js'
import { KINDS, SORTS } from './presets.js'
import { transferNameKey } from './named-transfer.js'
import { resultTypes } from './result-types.js'
import { periods, refreshPeriod } from './result-timeline.js'
import { folderMetrics } from './folder-summary.js'

// Window state is local to this installation. Keep it separate from the
// portable workspace package and from the frequently updated resume point.
const namedKey = 'lumen.workspace-sessions.v1'
const lastKey = 'lumen.last-session.v1'
const text = value => typeof value === 'string' && !/[\0\uD800-\uDFFF]/u.test(value)
const paths = values => Array.isArray(values) && values.every(path => text(path) && path)
const validName = name => text(name) && name.trim() && !/\p{Cc}/u.test(name) && [...name].length <= 120
const bound = value => Number.isSafeInteger(value) && Math.abs(value) <= 8640000000000

function validTime(time) {
  if (time === null) return true
  const range = time?.range
  if (!range) return false
  if (time.key !== undefined) return periods.includes(time.key) &&
    [range.after, range.before].every(n => n === null || bound(n))
  return bound(range.after) && bound(range.before) && range.after < range.before
}

function checked(s) {
  if (!s || !text(s.query) || !Array.isArray(s.kinds) || !s.kinds.every(k => KINDS.has(k)) ||
      !SORTS.has(s.sort) || groupIssue(s.group) || !['all', 'names', 'text'].includes(s.matchMode) ||
      ![s.semantic, s.matchCase, s.wholeWord, s.timeline?.expanded, s.timeline?.daily,
        s.folders?.expanded].every(v => typeof v === 'boolean') || !folderMetrics.includes(s.folders.sort) ||
      !['all', ...resultTypes].includes(s.resultType) || !text(s.resultTag) ||
      !(s.resultParent === null || text(s.resultParent)) || !validTime(s.resultTime) ||
      !['list', 'grouped'].includes(s.resultLayout) || !paths(s.collapsed) || !paths(s.selected) ||
      ![s.active, s.anchor].every(p => p === null || text(p)) ||
      !Number.isSafeInteger(s.depth) || s.depth < 0) throw new Error('invalid_session')
  return s
}

export function captureSession(state, timeline, folders, current) {
  const { query, sort, semantic, group, matchMode, matchCase, wholeWord,
    resultType, resultParent, resultTime, resultTag, resultLayout } = state
  return checked({
    query, kinds: [...state.kinds], sort, semantic, group: group && portableGroup(group),
    matchMode, matchCase, wholeWord, resultType, resultParent, resultTime, resultTag,
    resultLayout, collapsed: [...state.collapsedResultGroups], timeline, folders,
    selected: current ? [...state.selectedPaths] : [],
    anchor: current ? state.selectionAnchor : null,
    active: current ? state.hits[state.sel]?.path ?? null : null,
    depth: current ? state.hits.length : 0,
  })
}

// Explicit allowlist. Never assign arbitrary storage fields to application state.
export function sessionFields(session) {
  const { query, kinds, sort, semantic, group, matchMode, matchCase, wholeWord,
    resultType, resultParent, resultTime, resultTag, resultLayout, collapsed } = checked(session)
  return {
    query, kinds: new Set(kinds), sort, semantic, group: group && portableGroup(group),
    matchMode, matchCase, wholeWord, resultType, resultParent, resultTime: refreshPeriod(resultTime),
    resultTag, resultLayout, collapsedResultGroups: new Set(collapsed),
  }
}

export function sessionSelection(session, hits) {
  const live = new Set(hits.map(hit => hit.path))
  return {
    selectedPaths: new Set(session.selected.filter(path => live.has(path))),
    selectionAnchor: live.has(session.anchor) ? session.anchor : null,
    sel: Math.max(0, hits.findIndex(hit => hit.path === session.active)),
  }
}

export function sessionStore(storage = () => globalThis.localStorage) {
  function list() {
    const rows = JSON.parse(storage().getItem(namedKey) ?? '[]')
    const names = new Set()
    if (!Array.isArray(rows)) throw new Error('invalid_sessions')
    for (const row of rows) {
      if (!validName(row?.name) || names.has(transferNameKey(row.name))) throw new Error('invalid_sessions')
      names.add(transferNameKey(row.name))
      checked(row.session)
    }
    return rows
  }
  // Re-read on mutation so an open dialog cannot overwrite unrelated saves.
  function change(previous, name, session) {
    const rows = list()
    const index = rows.findIndex(row => row.name === previous)
    if (previous !== null && index < 0) throw new Error('missing_session')
    if (name === null) rows.splice(index, 1)
    else {
      if (!validName(name.trim())) throw new Error('invalid_name')
      const key = transferNameKey(name)
      if (rows.some((row, i) => i !== index && transferNameKey(row.name) === key)) throw new Error('duplicate_name')
      const row = { name: name.trim(), session: checked(session ?? rows[index].session) }
      if (index < 0) rows.unshift(row)
      else rows[index] = row
    }
    storage().setItem(namedKey, JSON.stringify(rows))
    return rows
  }
  return {
    list,
    save: (name, session) => change(null, name, session),
    rename: (previous, name) => change(previous, name),
    remove: name => change(name, null),
    enabled: () => storage().getItem(lastKey) !== 'false',
    last() {
      const raw = storage().getItem(lastKey)
      if (raw === null) return null
      return raw === 'false' ? false : checked(JSON.parse(raw))
    },
    remember: session => storage().setItem(lastKey, JSON.stringify(session === false ? false : checked(session))),
  }
}
