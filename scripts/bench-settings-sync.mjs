// Short wire-payload benchmark for settings commands. It measures JSON
// serialization only, so it does not claim to cover Tauri IPC or disk writes.
import { strict as assert } from 'node:assert'
import { performance } from 'node:perf_hooks'

globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.localStorage = (() => {
  const values = new Map()
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) }
})()
globalThis.addEventListener = () => {}
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}

const { api } = await import('../app/ui/bridge.js?settings-bench')
const paths = Array.from({ length: 128 }, (_, i) => `/Users/lin/Documents/folder-${i}/ignore`)
const names = Array.from({ length: 128 }, (_, i) => `cache-${i}`)
await api.setExcluded(paths)
await api.setExcludedNames(names)
await api.cancelScan()

const boot = await api.snapshot()
assert.equal((await api.snapshot('settings', boot.settingsRevision)).config, null)
const full = (await api.snapshot('settings')).config
const patch = await api.setOptions({ theme: 'dark' })
assert.deepEqual(patch, { theme: 'dark', settingsRevision: boot.settingsRevision + 1 })
const missed = await api.snapshot('settings', boot.settingsRevision)
const reused = await api.snapshot('settings', patch.settingsRevision)
assert.deepEqual(missed.config, { ...full, theme: 'dark' })
assert.deepEqual(reused, { ...missed, config: null })
const fullBytes = Buffer.byteLength(JSON.stringify({ ...full, theme: 'dark' }))
const patchBytes = Buffer.byteLength(JSON.stringify(patch))

const batch = 1200
const measure = value => {
  const start = performance.now()
  for (let i = 0; i < batch; i++) JSON.stringify(value)
  return (performance.now() - start) * 1000 / batch
}
const fullTimes = [], patchTimes = [], missedTimes = [], reusedTimes = []
for (let round = 0; round < 9; round++) {
  if (round % 2 === 0) {
    fullTimes.push(measure({ ...full, theme: 'dark' }))
    patchTimes.push(measure(patch))
    missedTimes.push(measure(missed))
    reusedTimes.push(measure(reused))
  } else {
    reusedTimes.push(measure(reused))
    missedTimes.push(measure(missed))
    patchTimes.push(measure(patch))
    fullTimes.push(measure({ ...full, theme: 'dark' }))
  }
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
console.log(`settings sync JSON (full vs patch) n=128 bytes ${fullBytes} -> ${patchBytes} (${(fullBytes / patchBytes).toFixed(1)}x smaller) `
  + `encode ${median(fullTimes).toFixed(3)} -> ${median(patchTimes).toFixed(3)} us (${(median(fullTimes) / median(patchTimes)).toFixed(2)}x)`)
console.log(`settings refresh JSON (miss vs hit) n=128 bytes ${Buffer.byteLength(JSON.stringify(missed))} -> ${Buffer.byteLength(JSON.stringify(reused))} `
  + `encode ${median(missedTimes).toFixed(3)} -> ${median(reusedTimes).toFixed(3)} us`)
