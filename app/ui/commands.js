import { hasPresetConditions, orderedSavedSearches, presetFields, sameSearchRule, savedSearchUsage } from './presets.js'

const storageKey = 'lumen.command-actions.v1'

// Persist only known action IDs. Saved searches already have cross-window
// usage metadata, so neither search text nor preset IDs belong here.
export function actionHistory(ids) {
  const allowed = new Set(ids), times = new Map()
  try {
    const rows = JSON.parse(localStorage.getItem(storageKey))
    if (Array.isArray(rows)) for (const row of rows) {
      if (!Array.isArray(row)) continue
      const [id, time] = row
      if (allowed.has(id) && Number.isSafeInteger(time) && time > 0 && time <= 8.64e15) times.set(id, time)
    }
  } catch { /* Storage can be disabled or contain an older format. */ }
  return {
    last: id => times.get(id) || 0,
    record(id) {
      if (!allowed.has(id)) return
      times.set(id, Date.now())
      try { localStorage.setItem(storageKey, JSON.stringify([...times])) }
      catch { /* The current window still has its recent actions. */ }
    },
  }
}

const fold = value => value.normalize('NFKC').toLowerCase().trim()

// Match each word independently, including in a different field. Contiguous
// matches beat scattered letters, with labels winning ties over query text.
function quality(text, word) {
  if (text === word) return 4
  if (text.startsWith(word)) return 3
  if (text.includes(word)) return 2
  let pos = 0
  for (const ch of word) {
    const found = text.indexOf(ch, pos)
    if (found < 0) return 0
    pos = found + ch.length
  }
  return 1
}

export function commandEntries(actions, searches, history) {
  const entries = actions.map(action => ({
    key: 'action:' + action.id, title: action.title, action, last: history.last(action.id),
    label: fold(action.title), query: '',
  }))
  const seen = new Set(), duplicates = new Set()
  const records = searches.filter(row => row && typeof row === 'object')
  for (const row of records) {
    if (seen.has(row.id)) duplicates.add(row.id)
    seen.add(row.id)
  }
  let skipped = searches.length - records.length
  for (const row of orderedSavedSearches(records)) {
    const fields = presetFields(row)
    if (typeof row.id !== 'string' || !row.id.trim() || duplicates.has(row.id) ||
        typeof row.name !== 'string' || !row.name.trim() || !hasPresetConditions(fields)) {
      skipped++
      continue
    }
    entries.push({
      key: 'saved:' + row.id, title: row.name, preset: structuredClone(row), last: savedSearchUsage(row).lastUsedAt,
      label: fold(row.name), query: fold(fields.query),
    })
  }
  return { entries, skipped }
}

export function matchingCommands(entries, input) {
  const text = fold(input), words = text ? text.split(/\s+/u) : []
  const matches = []
  for (const entry of entries) {
    let score = 0
    for (const word of words) {
      const label = quality(entry.label, word)
      const best = Math.max(label ? label * 2 + 1 : 0, quality(entry.query, word) * 2)
      if (!best) { score = -1; break }
      score += best
    }
    if (score >= 0) matches.push({ entry, score, exact: !!text && entry.label === text })
  }
  // Stable ties preserve navigation order, then the user's pinned order.
  return matches.sort((a, b) => b.exact - a.exact || b.score - a.score || b.entry.last - a.entry.last)
    .map(match => match.entry)
}

// Revalidate the displayed rule at activation. Pin and usage updates do
// not change what runs. Ambiguous IDs must never select the first row.
export function currentCommandPreset(preset, searches) {
  const matches = searches.filter(row => row?.id === preset.id)
  return matches.length === 1 && sameSearchRule(preset, matches[0]) ? matches[0] : null
}
