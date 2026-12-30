// Run with Node.js 22.7+ from the repository root. This is a deterministic
// startup model, not a claim about a particular Mac. It measures the relative
// cost of the old duplicate integrity pass and the optimized first-frame path
// over a synthetic SQLite-sized byte buffer, then checks the lazy and bounded
// invariants in source.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'

const INDEX_MB = Number(process.env.STARTUP_INDEX_MB || 32)
const TRIALS = Number(process.env.STARTUP_TRIALS || 5)
const INDEX_BYTES = INDEX_MB * 1024 * 1024
const VECTOR_COUNT = Number(process.env.STARTUP_VECTORS || 100_000)
const VECTOR_BYTES = 516 // 512 quantized dimensions plus the f32 scale.
const CACHE_LIMIT = 32 * 1024 * 1024
const MAX_SEMANTIC_HITS = 200

assert.ok(Number.isInteger(INDEX_MB) && INDEX_MB > 0)
assert.ok(Number.isInteger(TRIALS) && TRIALS >= 3)

const indexBytes = Buffer.alloc(INDEX_BYTES)
for (let i = 0; i < indexBytes.length; i += 4096) indexBytes[i] = i & 0xff

function integrityCheck() {
  return createHash('sha256').update(indexBytes).digest()[0]
}

function openIndex() {
  // Touch representative pages to model schema/index loading without
  // pretending that a JavaScript hash is SQLite's PRAGMA quick_check.
  let pages = 0
  for (let i = 0; i < indexBytes.length; i += 4096) pages ^= indexBytes[i]
  return pages
}

function simulateStartup(duplicateCheck, reuseProbe) {
  const started = performance.now()
  const events = []
  let integrityPasses = 0
  const startupConnections = reuseProbe ? 1 : 2
  integrityCheck()
  integrityPasses++
  events.push('integrity-gate')
  openIndex()
  events.push('index-open')
  if (duplicateCheck) {
    integrityCheck()
    integrityPasses++
    events.push('duplicate-integrity-pass')
  }
  const firstFrame = performance.now() - started
  events.push('first-frame')
  // The model is deliberately untouched here. The real helper only discovers
  // a language model from a background semantic pass or the first meaning
  // query, after the first frame.
  const semanticModelLoadsBeforeFirstFrame = 0
  const recheckStarted = performance.now()
  integrityCheck()
  const recheckMs = performance.now() - recheckStarted
  events.push('background-recheck')
  return { firstFrame, integrityPasses, startupConnections, recheckMs, semanticModelLoadsBeforeFirstFrame, events }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

const baseline = Array.from({ length: TRIALS }, () => simulateStartup(true, false))
const optimized = Array.from({ length: TRIALS }, () => simulateStartup(false, true))
const baselineFrame = median(baseline.map(x => x.firstFrame))
const optimizedFrame = median(optimized.map(x => x.firstFrame))
const saved = baselineFrame > 0 ? (1 - optimizedFrame / baselineFrame) * 100 : 0

assert.equal(optimized.every(x => x.integrityPasses === 1), true)
assert.equal(baseline.every(x => x.startupConnections === 2), true)
assert.equal(optimized.every(x => x.startupConnections === 1), true)
assert.equal(optimized.every(x => x.semanticModelLoadsBeforeFirstFrame === 0), true)
assert.equal(optimized.every(x => x.recheckMs >= 0), true)
assert.equal(optimized.every(x => x.events.indexOf('first-frame') < x.events.indexOf('background-recheck')), true)
assert.equal(optimized.every(x => x.events.indexOf('integrity-gate') < x.events.indexOf('first-frame')), true)
assert.ok(optimizedFrame <= baselineFrame * 1.1, `${optimizedFrame}ms exceeded baseline ${baselineFrame}ms`)

// 64-bit CachedFile plus estimated UTF-8 metadata. The scoring estimate
// includes one 48-byte heap entry per hit and the last blob for each model.
const estimatedSemanticBytes = VECTOR_COUNT * (VECTOR_BYTES + 72 + 80 + 80 + 80)
const cacheMode = estimatedSemanticBytes <= CACHE_LIMIT ? 'bounded cache' : 'streaming scorer'
const retainedBytes = cacheMode === 'bounded cache' ? estimatedSemanticBytes : 0
const workingSetBytes = retainedBytes + MAX_SEMANTIC_HITS * 48 + 2 * VECTOR_BYTES
assert.ok(retainedBytes <= CACHE_LIMIT)

const indexSource = readFileSync(new URL('../crates/lumen-core/src/index.rs', import.meta.url), 'utf8')
const semanticSource = readFileSync(new URL('../crates/lumen-core/src/semantic.rs', import.meta.url), 'utf8')
const mainSource = readFileSync(new URL('../app/src-tauri/src/main.rs', import.meta.url), 'utf8')
const appSource = readFileSync(new URL('../app/ui/app.js', import.meta.url), 'utf8')
const quickSource = readFileSync(new URL('../app/ui/quick.js', import.meta.url), 'utf8')
const integrityGate = indexSource.indexOf('match check_startup(path)')
const indexOpen = indexSource.indexOf('let index = match Self::open_with_probe(path, probe)')
assert.ok(integrityGate >= 0 && integrityGate < indexOpen, 'complete integrity gate must precede Index::open')
const probe = indexSource.slice(indexSource.indexOf('fn check_startup('), indexSource.indexOf('fn prefetch_for_check('))
assert.equal(probe.match(/open_startup_probe\(path\)/g)?.length, 1, 'one connection for version and integrity')
assert.match(probe, /RecoveryReason::VersionMismatch[\s\S]*check_integrity_conn\(&conn\)/)
assert.match(indexSource, /query_row\("PRAGMA quick_check\(1\)"/)
assert.match(indexSource, /one synchronous safety gate/)
assert.match(indexSource, /READER_CACHE_KIB: i64 = 32_768/)
assert.match(indexSource, /WRITER_CACHE_KIB: i64 = 8_192/)
assert.match(semanticSource, /SEMANTIC_CACHE_BYTES: i64 = 32 \* 1024 \* 1024/)
assert.match(semanticSource, /MAX_SEMANTIC_HITS: usize = 200/)
assert.match(semanticSource, /req\.limit\.min\(MAX_SEMANTIC_HITS\)/)
assert.match(semanticSource, /best: BinaryHeap::with_capacity\(limit\)/)
assert.match(indexSource, /SEMANTIC_PAGE_CACHE_KIB: i64 = 192/)
assert.match(indexSource, /fn open_semantic_reader\([^)]*\) [^{]*\{\s*open_read_only\(path, SEMANTIC_PAGE_CACHE_KIB\)/)
assert.match(semanticSource, /open_semantic_reader\(index\.path\(\)\)/)
assert.match(mainSource, /fn schedule_integrity_recheck\(app: AppHandle, state: State<AppState>\)/)
assert.match(mainSource, /if index\.ocr_enabled\(\) != config\.ocr/)
const frameCall = appSource.lastIndexOf('\nstartupFrame()')
assert.ok(frameCall > appSource.indexOf('async function boot'))
assert.ok(frameCall < appSource.indexOf('boot().catch'))
assert.match(appSource, /startup-frame.*T\.boot_loading/)
assert.match(appSource, /requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => api\.scheduleIntegrityRecheck\(\)/)
assert.match(quickSource, /q\.placeholder = T\.quick_ph/)

console.log(`Startup simulation OK — synthetic index ${INDEX_MB} MiB, ${TRIALS} trials`)
console.log(`first frame median: baseline ${baselineFrame.toFixed(2)} ms → optimized ${optimizedFrame.toFixed(2)} ms (${saved.toFixed(1)}% lower in this run)`)
console.log(`optimized sequence: ${optimized[0].events.join(' → ')}`)
console.log(`SQLite startup probe connections: baseline ${baseline[0].startupConnections} → optimized ${optimized[0].startupConnections} (validated probe reused)`)
console.log(`integrity: startup gate 1 pass, diagnostic recheck ${median(optimized.map(x => x.recheckMs)).toFixed(2)} ms after first frame`)
console.log(`semantic: ${optimized[0].semanticModelLoadsBeforeFirstFrame} model loads before first frame, estimated ${ (estimatedSemanticBytes / 1024 / 1024).toFixed(2) } MiB, ${cacheMode}, estimated cache and scorer state ${(workingSetBytes / 1024 / 1024).toFixed(2)} MiB`)
console.log('memory policy: SQLite reader cache ≤ 32.00 MiB per connection, writer cache ≤ 8.00 MiB per connection, semantic retained cache ≤ 32.00 MiB')
