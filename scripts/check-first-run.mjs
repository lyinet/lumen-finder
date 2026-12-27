// Run with Node.js 22.7+ from the repository root. Fake only the clock and
// browser APIs. Exercise the preview bridge and the UI's actual task rules.
import assert from 'node:assert/strict'
import { setLanguage, T } from '../app/ui/i18n.js'
import { active, canBrowse, ended, newer, scanLabel, taskView } from '../app/ui/tasks.js'

globalThis.window = {}
globalThis.location = { hash: '#first-nofda' }
globalThis.document = { documentElement: {} }
globalThis.addEventListener = () => {}
const storage = new Map()
globalThis.localStorage = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) }
let clock = 0
Date.now = () => clock
const timers = new Set()
globalThis.setInterval = fn => { timers.add(fn); return fn }
globalThis.clearInterval = fn => timers.delete(fn)
function tick(ms = 120) {
  clock += ms
  for (const fn of [...timers]) fn()
}

const { api } = await import('../app/ui/bridge.js')
const events = []
await api.on('tasks://changed', tasks => events.push(tasks))
const initial = await api.snapshot()
assert.equal(initial.firstRun, true)
assert.equal(initial.fullDiskAccess, false)
assert.equal(initial.config.language, 'en')
assert.equal((await api.search({})).total, 0)
const folder = await api.pickFolder()
const cfg = await api.setRoots([folder], true)
assert.deepEqual(cfg.roots, [folder])
for (const k of ['include_external', 'include_icloud', 'include_cloud_storage']) assert.equal(cfg[k], false)
assert.equal(active(events.at(-1).scan), true)
const walking = await api.snapshot()
assert.equal(canBrowse({ status: 'running', progress: { files_found: 20000, files_indexed: 0 } }), false)
assert.equal(canBrowse({ status: 'running', progress: { files_found: 20000 } }), false)
tick(90)
assert.ok(events.at(-1).scan.progress.files_found > 0)
assert.equal(canBrowse(events.at(-1).scan), false)
tick(500)
const first = events.at(-1)
assert.equal(canBrowse(first.scan), true)
assert.equal((await api.search({})).total, first.scan.progress.files_indexed)
assert.equal(canBrowse({ ...first.scan, status: 'stopping' }), false)
assert.equal(canBrowse({ ...first.scan, progress: { ...first.scan.progress, phase: 'cancelled' } }), false)
const stopping = taskView({ ...first, stopped: true, scan: { ...first.scan, status: 'stopping' } })
assert.equal(stopping.stopping, true)
assert.equal(stopping.retry, false)
assert.equal(newer(first, walking.tasks), false)
assert.equal(newer(first, first), false)
await api.cancelScan()
const stopped = await api.snapshot()
assert.equal(stopped.firstRun, true)
assert.equal(stopped.tasks.scan.report.cancelled, true)
assert.equal(ended(first.scan, stopped.tasks.scan), true)
assert.equal(taskView(stopped.tasks).retry, true)
assert.equal(stopped.status.files, first.scan.progress.files_indexed)
tick(8000)
assert.equal(events.at(-1).revision, stopped.tasks.revision)

await api.startScan()
await api.setPaused(true)
tick(6500)
const paused = await api.snapshot()
assert.equal(paused.firstRun, false)
assert.equal(paused.hold, 'user')
assert.equal(paused.config.background_paused, true)
assert.equal(paused.tasks.scan.status, 'done')
assert.equal(ended(stopped.tasks.scan, paused.tasks.scan), true) // very short scan
assert.equal(ended(paused.tasks.scan, paused.tasks.scan), false)
assert.equal(paused.tasks.content.progress.done, 0)
assert.ok(paused.tasks.content.progress.images_total > 0)
assert.equal(paused.tasks.content.status, 'running')
tick()
assert.deepEqual((await api.snapshot()).tasks, paused.tasks)
await api.setPaused(false)
for (let i = 0; i < 12; i++) tick()
const reading = await api.snapshot()
assert.deepEqual(reading.tasks, events.at(-1))
assert.ok(reading.tasks.content.progress.images_done > 0)
await api.cancelScan()
assert.ok((await api.snapshot()).tasks.content.report.cancelled)
tick()
assert.equal(active(events.at(-1).semantic), false)

await api.startScan()
tick(6500)
for (let i = 0; i < 16; i++) tick()
const learning = await api.snapshot()
assert.equal(learning.tasks.semantic.status, 'running')
assert.ok(learning.tasks.semantic.progress.done > 0)
assert.equal(learning.tasks.content.status, 'done')
assert.equal(newer(learning.tasks, reading.tasks), false)
await api.cancelScan()
assert.ok((await api.snapshot()).tasks.semantic.report.cancelled)
assert.equal(timers.size, 0)
await api.setOptions({ contentSearch: false })
await api.startScan()
tick(6500)
assert.equal(events.at(-1).semantic.status, 'running')
assert.equal(active(events.at(-1).content), false)
for (let i = 0; i < 30; i++) tick()
assert.equal(events.at(-1).semantic.status, 'done')
assert.equal(timers.size, 0)
for (let i = 1; i < events.length; i++) assert.ok(newer(events[i - 1], events[i]))

for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  assert.equal(scanLabel({ phase: 'waiting' }), T.scan_wait)
  assert.ok(scanLabel({ ...first.scan.progress, phase: 'finishing' }).includes(T.scan_finishing))
  assert.ok(taskView(reading.tasks, 'battery').line.includes(T.hold.battery))
  const ocr = reading.tasks.content.progress
  assert.ok(ocr.images_done > 0 && ocr.images_done <= ocr.images_total)
  assert.ok(taskView(reading.tasks).line.includes(T.bg_ocr(String(ocr.images_done), Number(ocr.images_total).toLocaleString(lang))))
  assert.ok(taskView(learning.tasks).line.includes('128/'))
  assert.equal(taskView(stopped.tasks).line, T.bg_stopped)
  const failed = { status: 'failed', id: 1 }
  const message = taskView({ scan: failed, content: failed, semantic: failed, watch_failed: true })
  assert.equal(message.retry, true)
  for (const error of [T.scan_err, T.bg_read_error, T.bg_model_error, T.bg_watch_error]) assert.ok(message.line.includes(error))
  const partial = taskView({ content: { report: { failed: 2 } }, semantic: { report: { failed: 3 } } })
  assert.ok(partial.line.includes(T.bg_read_failed('2')) && partial.line.includes(T.bg_model_failed('3')))
  assert.equal(taskView({ content: failed }, null, { content_search: false }).error, false)
}

// The native bridge sends the scope and auto-discovery choice atomically.
const calls = []
window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) }, event: {} }
const { api: native } = await import('../app/ui/bridge.js?native')
await native.setRoots([folder], true)
await native.setRoots([folder])
await native.cancelScan()
assert.deepEqual(calls, [
  ['set_roots', { roots: [folder], only: true }], ['set_roots', { roots: [folder], only: false }], ['cancel_scan'],
])
console.log('First scan, committed search, scope, stop/resume, OCR, vectors, errors and snapshot order OK')
