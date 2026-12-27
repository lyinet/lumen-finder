// Pure regression checks for the search empty-state decision tree.
import assert from 'node:assert/strict'
import { deriveEmptyState } from '../app/ui/empty-state.js'
import { setLanguage, T } from '../app/ui/i18n.js'

globalThis.document = { documentElement: {} }

const task = (status = 'idle', extra = {}) => ({ status, ...extra })
const snapshot = (overrides = {}) => ({
  status: { files: 12, content_files: 12 },
  config: { content_search: true, semantic: true },
  fullDiskAccess: true, semanticReady: true, semanticFiles: 12,
  ...overrides,
})
const state = (overrides = {}) => ({ snapshot: snapshot(), tasks: { scan: task(), content: task(), semantic: task() }, ...overrides })
const id = input => deriveEmptyState(input)?.id

assert.equal(id(state({ snapshot: snapshot({ status: { files: 0, content_files: 0 } }) })), 'index-empty')
assert.equal(id(state({ snapshot: snapshot({ status: { files: 0, content_files: 0 }, scanning: true }), tasks: { scan: task('running', { progress: { files_indexed: 0 } }) } })), 'scanning')
assert.equal(id(state({ snapshot: snapshot({ status: { files: 0, content_files: 0 } }), tasks: { scan: task('failed') } })), 'scan-error')
assert.equal(id(state({ snapshot: snapshot({ status: { files: 0, content_files: 0 }, fullDiskAccess: false }) })), 'permission')
assert.equal(id(state({ snapshot: snapshot({ status: { files: 0, content_files: 0 }, config: { semantic: false } }) })), 'index-empty')
assert.equal(id(state({ snapshot: snapshot({ config: { scope_needs_review: true } }) })), 'scope')
assert.equal(id({ ...state({ query: 'new file' }), snapshot: snapshot({ scanning: true }), tasks: { scan: task('running', { progress: { files_indexed: 4 } }), content: task(), semantic: task() } }), 'scanning')

const indexed = state({ query: 'contract', snapshot: snapshot({ status: { files: 12, content_files: 0 } }), tasks: { scan: task(), content: task('running'), semantic: task() } })
assert.equal(id(indexed), 'content-pending')
assert.deepEqual(deriveEmptyState(indexed).actions, ['progress'])
assert.deepEqual(deriveEmptyState({ ...indexed, tasks: { ...indexed.tasks, content: task() } }).actions, ['retry-index'])
assert.equal(id({ ...indexed, tasks: { ...indexed.tasks, content: task('failed') } }), 'content-error')

const meaningPending = state({ semantic: true, query: 'a contract', snapshot: snapshot({ semanticFiles: 0 }), tasks: { scan: task(), content: task(), semantic: task('running') } })
assert.equal(id(meaningPending), 'semantic-pending')
assert.deepEqual(deriveEmptyState({ ...meaningPending, tasks: { ...meaningPending.tasks, semantic: task() } }).actions, ['retry-index'])
assert.equal(id({ ...meaningPending, tasks: { ...meaningPending.tasks, semantic: task('failed') } }), 'semantic-error')
assert.equal(id({ ...meaningPending, snapshot: snapshot({ semanticReady: false }) }), 'semantic-unavailable')
assert.equal(id({ ...meaningPending, snapshot: snapshot({ semanticFiles: 12 }), tasks: { scan: task(), content: task(), semantic: task('done') } }), 'semantic-no-results')

const filtered = state({ query: 'contract', hasFilter: true })
assert.equal(id(filtered), 'no-results')
assert.deepEqual(deriveEmptyState(filtered).actions, ['clear-filters', 'clear-query'])
assert.deepEqual(deriveEmptyState(state({ query: 'contract' })).actions, ['clear-query'])
assert.equal(id({ ...state({ query: 'contract' }), error: true }), 'search-error')
assert.equal(id(state()), undefined)

for (const language of ['en', 'zh', 'zh-TW']) {
  setLanguage(language)
  for (const key of ['index_empty_title', 'scanning_empty_sub', 'permission_empty_sub', 'content_pending_title', 'semantic_pending_sub', 'state_action_progress', 'offline_action']) {
    assert.ok(T[key], `${language}.${key} must be translated`)
  }
}

console.log('Empty, scanning, permission, content, semantic, filter and retry state transitions OK')
