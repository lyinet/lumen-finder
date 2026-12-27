// Simulate OCR and meaning-index lifecycle states without a DOM, a Mac model
// or a native build. The fixture fails each background stage once, then the
// stage-specific retry must recover it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setLanguage, T, translations } from '../app/ui/i18n.js'
import { taskView } from '../app/ui/tasks.js'

globalThis.window = {}
globalThis.location = { hash: '#ocr-fail-once-semantic-fail-once' }
globalThis.document = { documentElement: {} }
globalThis.localStorage = { getItem: () => null, setItem: () => {} }
globalThis.addEventListener = () => {}
let clock = 0
Date.now = () => clock
const timers = new Set()
globalThis.setInterval = fn => { timers.add(fn); return fn }
globalThis.clearInterval = fn => timers.delete(fn)
const tick = (ms = 120) => {
  clock += ms
  for (const fn of [...timers]) fn()
}

const { api } = await import('../app/ui/bridge.js?ocr-semantic')
const events = []
await api.on('tasks://changed', tasks => events.push(tasks))

await api.startScan()
for (let i = 0; i < 74; i++) tick(90)
let snapshot = await api.snapshot()
assert.equal(snapshot.tasks.content.status, 'running')
assert.ok(snapshot.tasks.content.progress.images_total > 0)

for (let i = 0; i < 16; i++) tick()
snapshot = await api.snapshot()
assert.equal(snapshot.tasks.content.report.ocr_failed, 2)
assert.equal(snapshot.tasks.content.report.failed, 2)
assert.ok(snapshot.tasks.content.progress === null || snapshot.tasks.content.progress.images_done <= snapshot.tasks.content.progress.images_total)
const failedContent = taskView({ ...snapshot.tasks, semantic: { status: 'idle' } }, null, snapshot.config)
assert.equal(failedContent.retryJob, 'content')
assert.equal(failedContent.retry, true)
assert.match(failedContent.line, /OCR|图片文字|圖片文字/u)

for (let i = 0; i < 24; i++) tick()
snapshot = await api.snapshot()
assert.equal(snapshot.tasks.semantic.report.failed, 3)
assert.equal(snapshot.tasks.semantic.status, 'done')
const failedMeaning = taskView(snapshot.tasks, null, snapshot.config)
assert.equal(failedMeaning.retryJob, 'content')
assert.ok(failedMeaning.error)
const semanticOnly = taskView({ ...snapshot.tasks, content: { status: 'done', report: { failed: 0 } } }, null, snapshot.config)
assert.equal(semanticOnly.retryJob, 'semantic')

await api.retryIndexing('content')
for (let i = 0; i < 16; i++) tick()
for (let i = 0; i < 24; i++) tick()
snapshot = await api.snapshot()
assert.equal(snapshot.tasks.content.report.failed, 0)
assert.equal(snapshot.tasks.content.report.ocr_failed, 0)
assert.equal(snapshot.tasks.semantic.report.failed, 0)
assert.equal(snapshot.tasks.semantic.status, 'done')

const result = await api.semantic({ query: '北海道雪景视频', limit: 10 })
assert.ok(result.hits.length)
assert.ok(result.hits.every(hit => hit.evidence && Number.isFinite(hit.evidence.semantic) && Number.isFinite(hit.evidence.keyword)))
assert.ok(result.hits.every(hit => hit.text === undefined && hit.ocr === undefined))

for (const locale of ['en', 'zh', 'zh-TW']) {
  setLanguage(locale)
  assert.ok(T.bg_ocr_failed('2'))
  assert.ok(T.retry_content)
  assert.ok(T.retry_semantic)
  assert.ok(T.sem_why)
  assert.ok(T.sem_evidence(82, 30))
  assert.ok(T.bg_model_failed('3'))
}
assert.notEqual(translations.en.sem_evidence(82, 30), translations.zh.sem_evidence(82, 30))
assert.notEqual(translations.en.sem_evidence(82, 30), translations['zh-TW'].sem_evidence(82, 30))

const bridge = readFileSync(new URL('../app/ui/bridge.js', import.meta.url), 'utf8')
const app = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
const core = readFileSync(new URL('../crates/lumen-core/src/semantic.rs', import.meta.url), 'utf8')
const swift = readFileSync(new URL('../app/ocr/main.swift', import.meta.url), 'utf8')
const shell = readFileSync(new URL('../app/src-tauri/src/main.rs', import.meta.url), 'utf8')
assert.match(bridge, /retryIndexing: stage => invoke\('retry_indexing'/u)
assert.match(app, /state\.retryJob === 'content' \? T\.retry_content/u)
assert.match(app, /T\.sem_evidence\(Math\.round\(Number\(evidence\.semantic\)/u)
assert.match(core, /length\(v\.vec\) = 0/u)
assert.match(core, /pub evidence: SemanticEvidence/u)
// Streaming clients wait for each answer with stdin open, including empty lines.
const loop = swift.slice(swift.indexOf('func embedLoop()'), swift.indexOf('if CommandLine.arguments.count'))
assert.match(loop, /print\(out\)[\s\S]*fflush\(stdout\)/u)
assert.match(shell, /fn retry_indexing\(/u)

console.log('OCR progress, OCR/semantic failure reports, stage retries, recovery, evidence audit and zh/en/zh-TW copy OK')
