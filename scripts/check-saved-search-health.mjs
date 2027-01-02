// Exercise the real preview store and query parser with virtual rows only.
import assert from 'node:assert/strict'
import { inspectSavedSearch, absoluteFolders } from '../app/ui/saved-search-health.js'
import { presetRequest } from '../app/ui/presets.js'
import { tokensFor } from '../app/ui/query-syntax.js'
import { resolveLanguage, translations } from '../app/ui/i18n.js'

globalThis.window = {}
globalThis.location = { hash: '' }
const store = new Map()
let blocked = false
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null,
  setItem(key, value) {
    if (blocked) throw new Error('virtual write failure')
    store.set(key, String(value))
  },
}
globalThis.addEventListener = () => {}
const { api } = await import('../app/ui/bridge.js?health')
const snapshot = await api.snapshot()
const base = { id: 'health', name: 'Daily <draft>', query: 'subscriptions in:"/Missing <Folder>"',
  kinds: ['pdf'], sort: 'recent', semantic: false }
const saved = (await api.saveSavedSearch(base)).searches[0]
await api.setSavedSearchPinned(saved, true)
const [source] = await api.savedSearches()
const inspect = async row => inspectSavedSearch(api, row, await api.search(presetRequest(row)), snapshot)
const issue = await inspect(source)
assert.equal(issue.reason, 'missing')
assert.deepEqual(issue.change, { query: 'subscriptions', kinds: ['pdf'] })
assert.equal(issue.replaceFolder('/fake/"folder'), null)
assert.equal(issue.replaceFolder('/' + 'x'.repeat(2001)), null)
assert.deepEqual(issue.replaceFolder('/Test Folder'), { query: 'subscriptions in:"/Test Folder"', kinds: ['pdf'] })
assert.deepEqual(await api.savedSearches(), [source], 'inspection must be read-only')
await api.recordSavedSearchUse(source)
blocked = true
await assert.rejects(api.repairSavedSearch(source, issue.change))
blocked = false
assert.equal((await api.savedSearches())[0].query, source.query)
const reply = await api.repairSavedSearch(source, issue.change)
assert.equal(reply.status, 'saved')
assert.equal(reply.searches[0].useCount, 1)
assert.equal(reply.searches[0].pinOrder, 0)
assert.ok(reply.searches[0].pinned)
assert.equal(reply.searches[0].sort, 'recent')
assert.equal(await inspect(reply.searches[0]), null)
const { api: next } = await import('../app/ui/bridge.js?health-next')
assert.deepEqual(await next.savedSearches(), reply.searches)
assert.equal((await api.repairSavedSearch(source, issue.change)).status, 'stale')
await assert.rejects(api.savedSearchFolders(source), /saved_search_changed/)
await assert.rejects(api.repairSavedSearch(reply.searches[0], { query: '', kinds: [] }), /invalid_preset/)
await api.deleteSavedSearch(source.id, reply.searches[0])
assert.equal((await api.repairSavedSearch(reply.searches[0], issue.change)).status, 'stale')
assert.deepEqual(await api.savedSearches(), [])

// The preview picker offers an indexed directory whose current keyword has no matches.
// Replacing a missing folder must not immediately flag it again.
const [brokenFolder] = (await api.saveSavedSearch(base)).searches
const beforePick = await inspect(brokenFolder)
assert.equal(beforePick.reason, 'missing')
const picked = await api.pickFolder()
const repaired = await api.repairSavedSearch(brokenFolder, beforePick.replaceFolder(picked))
assert.equal(repaired.status, 'saved')
const [updated] = repaired.searches
assert.deepEqual(absoluteFolders(updated.query), [picked])
assert.equal((await api.search(presetRequest(updated))).total, 0)
assert.equal((await inspect(updated)).reason, 'restrictive', 'the selected folder exists but the keyword is too restrictive')
const { api: reopened } = await import('../app/ui/bridge.js?empty-folder-reopen')
const [restored] = await reopened.savedSearches()
assert.equal((await reopened.savedSearchFolders(restored))[picked], 'present')
const trailing = (await reopened.saveSavedSearch({ ...restored, query: `in:"${picked}/"` })).searches[0]
assert.equal((await inspect(trailing)).reason, 'types', 'the folder exists but the selected kind has no match')
const neighbor = picked + '-missing'
const nearby = (await reopened.saveSavedSearch({ ...restored, query: `in:"${neighbor}"` })).searches[0]
assert.equal((await inspect(nearby)).reason, 'missing', 'similar names must still be checked')
await reopened.deleteSavedSearch(nearby.id, nearby)

// Legacy storage may omit optional fields, retain unrecognized rows or
// contain ambiguous IDs. Repair must preserve unrelated raw data and pins.
const key = 'lumen.preview.saved_searches'
const old = { id: 'legacy', query: 'subscriptions in:/Gone', name: 'Legacy', extra: 'unchanged' }
const hidden = { id: 'retired', obsolete: true }
store.set(key, JSON.stringify([old, hidden]))
const [legacy] = await api.savedSearches()
const legacyIssue = await inspect(legacy)
assert.deepEqual(legacyIssue.change, { query: 'subscriptions', kinds: [] })
const legacyReply = await api.repairSavedSearch(legacy, legacyIssue.change)
assert.equal(legacyReply.status, 'saved')
assert.deepEqual(JSON.parse(store.get(key)), [{ ...old, ...legacyIssue.change }, hidden])
assert.equal(await inspect(legacyReply.searches[0]), null)
store.set(key, JSON.stringify([old, { id: old.id, obsolete: true }]))
const ambiguous = store.get(key)
assert.equal((await api.repairSavedSearch(old, legacyIssue.change)).status, 'stale')
assert.equal(store.get(key), ambiguous)
store.set(key, JSON.stringify([old]))
assert.ok(await next.setSavedSearchPinned(old, true))
const pinned = store.get(key)
assert.equal((await api.repairSavedSearch(old, legacyIssue.change)).status, 'stale')
assert.equal(store.get(key), pinned)
const [newPin] = await api.savedSearches()
await next.saveSavedSearch({ ...newPin, query: 'newer search' })
assert.equal((await api.repairSavedSearch(newPin, legacyIssue.change)).status, 'stale')
assert.equal((await api.savedSearches())[0].query, 'newer search')
store.clear()

const empty = { total: 0, kind_counts: {} }
const rule = (query, kinds = []) => ({ ...base, query, kinds })
const fake = { savedSearchFolders: async () => ({ '/Gone Here': 'missing' }) }
const quoted = '“in:/Keep” 在：“/Gone Here” name:"Q4  draft" ext:pdf folder:"/Gone Here"'
assert.deepEqual(absoluteFolders(quoted), ['/Gone Here'])
assert.deepEqual(absoluteFolders('資料夾：/甲 folder:/乙 in:partial "in:/literal"'), ['/甲', '/乙'])
assert.deepEqual(tokensFor('e\u0301 in:"unclosed', true).map(t => t.raw), ['e\u0301', 'in:"unclosed'])
const removed = await inspectSavedSearch(fake, rule(quoted), empty)
assert.equal(removed.change.query, '“in:/Keep” name:"Q4  draft" ext:pdf')
const only = await inspectSavedSearch(fake, rule('in:"/Gone Here"'), empty)
assert.equal(only.change, null)
const onlyTypes = await inspectSavedSearch(api, rule('', ['audio']), { total: 0, kind_counts: { pdf: 3 } })
assert.equal(onlyTypes.reason, 'types')
assert.equal(onlyTypes.change, null, 'never erase the only criterion')
const legacyType = await inspectSavedSearch(api, rule('subscriptions', ['image', 'retired']), { total: 0 })
assert.deepEqual(legacyType.change, { query: 'subscriptions', kinds: [] })
assert.equal(only.replaceFolder('/Here').query, 'in:"/Here"')
for (const reason of ['offline', 'unknown']) {
  const finding = await inspectSavedSearch({ savedSearchFolders: async () => ({ '/drive': reason }) },
    rule('in:/drive words'), { total: 1 })
  assert.equal(finding.reason, reason)
  assert.ok(!finding.change && !finding.replaceFolder)
}
const typo = await inspectSavedSearch(api, rule('name:"Q4  notes" after:2025-99'), empty)
assert.equal(typo.reason, 'syntax')
assert.equal(typo.change.query, 'name:"Q4  notes"')
const quote = await inspectSavedSearch(api, rule('in:"two words'), empty)
assert.equal(quote.action, 'closeQuote')
assert.equal(quote.change.query, 'in:"two words"')
const noFolder = await inspect(rule('subscriptions folder:NeverIndexedFolder'))
assert.equal(noFolder.reason, 'unmatched')
assert.equal(noFolder.change.query, 'subscriptions')
const types = await inspect(rule('subscriptions kind:audio', ['image']))
assert.equal(types.reason, 'types')
assert.deepEqual(types.change, { query: 'subscriptions', kinds: [] })
assert.equal((await inspect(rule('subscriptions ext:zip'))).reason, 'restrictive')
assert.equal((await inspectSavedSearch(api, rule('absent'), empty, { status: { files: 0 } })).title, 'index_empty_title')
assert.equal((await inspectSavedSearch(api, rule('absent'), empty)).reason, 'empty')
assert.equal((await inspectSavedSearch(api, { ...rule('absent'), semantic: true }, empty)).reason, 'semantic')
await assert.rejects(inspectSavedSearch({ collectionSummaries: async () => [null] }, rule('in:Test'), empty))
assert.equal(resolveLanguage(undefined, 'zh-TW'), 'en')
for (const t of Object.values(translations)) {
  assert.ok(t.saved_health.missing && t.saved_health.clearTypes && t.saved_health.stale)
}
console.log('Saved search health OK — path states, quoted filters, causes, guarded repairs, restart and rollback')
