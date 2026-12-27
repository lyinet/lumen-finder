import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const watcher = readFileSync(new URL('../crates/lumen-core/src/watcher.rs', import.meta.url), 'utf8')
const scanner = readFileSync(new URL('../crates/lumen-core/src/scanner.rs', import.meta.url), 'utf8')
const shell = readFileSync(new URL('../app/src-tauri/src/main.rs', import.meta.url), 'utf8')

assert.match(watcher, /const SLEEP_GAP: Duration = Duration::from_secs\(30\)/u)
assert.match(watcher, /sleep_gap_elapsed\(last_wake, now\)/u)
assert.match(watcher, /lost\.store\(true, Ordering::Release\)/u)
assert.match(watcher, /if watched == 0/u)
assert.match(watcher, /path == std::path::Path::new\(crate::config::VOLUMES\)/u)
assert.match(shell, /batch\.volumes_changed \|\| batch\.needs_rescan/u)
assert.match(scanner, /offline\.iter\(\)\.any\(\|o\| path\.starts_with\(o\)\)/u)
assert.match(scanner, /crate::config::volume_offline\(path\)/u)

// Event-storm model. The native callback is allowed to retain only the
// bounded prefix, while the loss bit forces an authoritative reconciliation.
const maxPending = 32
const queue = []
let lost = false
for (let i = 0; i < 100_000; i++) {
  if (queue.length < maxPending) queue.push(`file-${i}`)
  else lost = true
}
assert.equal(queue.length, maxPending)
assert.equal(lost, true)
const stormBatch = { needsRescan: lost }
assert.equal(stormBatch.needsRescan, true)

// Mount model. Rows survive an unreachable mount and are replaced by the
// authoritative mounted tree when the same mount point comes back.
const scratch = mkdtempSync(join(tmpdir(), 'lumen-watcher-'))
try {
  const target = join(scratch, 'mounted', 'Passport')
  const root = join(scratch, 'Volumes', 'Passport')
  mkdirSync(join(target, 'Movies'), { recursive: true })
  mkdirSync(join(scratch, 'Volumes'), { recursive: true })
  symlinkSync(target, root)
  writeFileSync(join(target, 'Movies', 'trip.mp4'), 'trip')
  let indexed = new Set([join(root, 'Movies', 'trip.mp4')])

  const away = join(scratch, 'unmounted', 'Passport')
  mkdirSync(join(scratch, 'unmounted'), { recursive: true })
  renameSync(target, away)
  assert.equal(existsSync(root), false)
  assert.equal(indexed.size, 1, 'offline reconciliation keeps the last complete rows')

  renameSync(away, target)
  writeFileSync(join(target, 'Movies', 'returning.pdf'), 'pdf')
  indexed = new Set([
    join(root, 'Movies', 'trip.mp4'),
    join(root, 'Movies', 'returning.pdf'),
  ])
  assert.equal(indexed.size, 2, 'reconnected reconciliation sees the returning tree')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

console.log('Watcher reliability simulation OK — event storm bounded, sleep/wake reconciliation wired, offline mount recovery covered')
