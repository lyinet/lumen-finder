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
const scoped = await api.snapshot({ since: boot.settingsRevision })
const reused = await api.snapshot({ since: patch.settingsRevision })
assert.deepEqual(missed.config, { ...full, theme: 'dark' })
const { roots, excluded_paths, excluded_names, ...preferences } = missed.config
assert.deepEqual(scoped, { ...missed, config: preferences })
assert.deepEqual(reused, { ...missed, config: null })
await api.setRoots(['/Documents/New'])
await api.cancelScan()
const allLists = await api.snapshot({ knownSettings: patch.settingsRevision })
const oneList = await api.snapshot({ since: patch.settingsRevision })
assert.deepEqual(allLists.config, { ...missed.config, roots: ['/Documents/New'] })
assert.deepEqual(oneList, { ...allLists, config: { ...preferences, roots: ['/Documents/New'] } })
const fullBytes = Buffer.byteLength(JSON.stringify({ ...full, theme: 'dark' }))
const patchBytes = Buffer.byteLength(JSON.stringify(patch))

const batch = 1200
const measure = value => {
  const start = performance.now()
  for (let i = 0; i < batch; i++) JSON.stringify(value)
  return (performance.now() - start) * 1000 / batch
}
const cases = [missed.config, patch, missed, scoped, reused, allLists, oneList].map(value => ({ value, times: [] }))
const reverse = [...cases].reverse()
for (let round = -2; round < 9; round++) {
  for (const { value, times } of round % 2 === 0 ? cases : reverse) {
    const us = measure(value)
    if (round >= 0) times.push(us)
  }
}
const [fullUs, patchUs, missedUs, scopedUs, reusedUs, allUs, oneUs] =
  cases.map(({ times }) => times.sort((a, b) => a - b)[Math.floor(times.length / 2)])
console.log(`settings sync JSON (full vs patch) n=128 bytes ${fullBytes} -> ${patchBytes} (${(fullBytes / patchBytes).toFixed(1)}x smaller) `
  + `encode ${fullUs.toFixed(3)} -> ${patchUs.toFixed(3)} us (${(fullUs / patchUs).toFixed(2)}x)`)
console.log(`settings refresh JSON (full / reuse lists / reuse all) n=128 bytes `
  + [missed, scoped, reused].map(v => Buffer.byteLength(JSON.stringify(v))).join(' / ')
  + ` encode ${[missedUs, scopedUs, reusedUs].map(us => us.toFixed(3)).join(' / ')} us`)
console.log(`settings missed root edit JSON (all lists / roots only) n=128 bytes `
  + [allLists, oneList].map(v => Buffer.byteLength(JSON.stringify(v))).join(' / ')
  + ` encode ${[allUs, oneUs].map(us => us.toFixed(3)).join(' / ')} us`)
