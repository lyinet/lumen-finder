// Run Favorites handlers with memory-only preview storage and synthetic files.
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { setTimeout as wait } from 'node:timers/promises'
import { LANG, T, setLanguage, translations } from '../app/ui/i18n.js'
import { FAVORITES_LIMIT } from '../app/ui/favorites.js'
import { favoriteGroupExport } from '../app/ui/favorite-group-transfer.js'

assert.equal(LANG, 'en')
const key = 'lumen.preview.favorites', storage = new Map()
let writes = 0, failWrite = false, failDownload = false
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
globalThis.localStorage = {
  getItem: k => storage.get(k) ?? null,
  setItem(k, value) {
    assert.equal(k, key)
    if (failWrite) throw new Error('synthetic write error')
    writes++
    storage.set(k, value)
  },
}
const { api } = await import('../app/ui/bridge.js')
const favorites = api.favorites
let events = 0
await api.on('app://favorites', () => events++)
const fixture = await import('./file-list-fixture.mjs')
const { ui } = fixture
const downloads = []
const { createElement } = document, { append } = document.body
document.createElement = tag => tag !== 'a' ? createElement(tag) : {
  tag, remove() {},
  click() {
    if (failDownload) throw new Error('synthetic download error')
    downloads.push({ name: this.download, blob: resolveObjectURL(this.href) })
  },
}
document.body.append = node => { if (node.tag !== 'a') append(node) }
api.checkFavoritePaths = async paths => paths.map(() => 'present')
const snapshot = () => api.favorites({ withGroups: true })
const click = button => button.onclick({ stopPropagation() {} })
const group = (name, ...paths) => ({ name, paths })
const file = data => new File([data], 'synthetic.json')
const backup = groups => file(favoriteGroupExport(groups))
const old = '/virtual/old', loose = '/virtual/loose', fresh = '/virtual/new🌿'
async function open() {
  click(ui.searchHistoryView().querySelector('.favorites-trigger'))
  await wait(0)
  const { modal } = fixture
  const get = id => modal.querySelector('#' + id)
  const picker = () => get('favorites-group-import-file')
  const status = modal.querySelector('[role="status"]')
  const exp = get('favorites-group-export'), imp = get('favorites-group-import')
  const hint = get('favorites-group-transfer-hint')
  assert.ok(modal.html.includes(T.favorites_group_export) && modal.html.includes(T.favorites_group_import))
  assert.match(modal.html, /id="favorites-group-import-file" accept="\.json,application\/json" hidden/)
  let opened = 0
  // Each picker can still receive events after a later click opened another.
  function observe(node) {
    node.click = () => opened++
    node.cloneNode = () => observe(fixture.element())
    return node
  }
  observe(picker())
  const choose = () => {
    const before = opened
    click(imp)
    assert.equal(opened, before + 1)
    const target = picker()
    const finish = value => {
      target.files = value ? [value] : []
      target.value = 'synthetic.json'
      const pending = target.onchange()
      assert.equal(target.value, '')
      return pending
    }
    finish.cancel = () => target.oncancel()
    return finish
  }
  const select = value => {
    if (!imp.disabled) return choose()(value)
    picker().files = [value]
    return picker().onchange()
  }
  return { get, exp, imp, hint, status, choose, select, close: () => click(get('recent-files-close')) }
}

for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  storage.set(key, JSON.stringify([old, loose]))
  writes = 0
  const dialog = await open()
  const { exp, imp, status, select, get, hint } = dialog
  assert.ok(exp.disabled && !imp.disabled)
  assert.equal(hint.textContent, T.favorites_group_export_empty)
  const before = downloads.length
  await click(exp)
  assert.equal(downloads.length, before)
  await select(null)
  for (const [bad, message] of [
    [file('{'), T.favorites_group_import_invalid_json],
    [file(new Uint8Array([0xff, 0xfe])), T.favorites_group_import_read_failed],
    [file('{"format":"lumen-finder.favorite-groups","version":2,"groups":[]}'), T.favorites_group_import_invalid_format],
    [file('{"format":"lumen-finder.smart-collections","version":1,"groups":[]}'), T.favorites_group_import_invalid_format],
    [backup([]), T.favorites_group_import_result(0, 0, 0, 0, 0, 0)],
    [backup([group('Bad', fresh, '../bad')]), T.favorites_group_import_result(0, 0, 1, 0, 0, 0)],
  ]) {
    await select(bad)
    assert.equal(status.textContent, message)
    assert.ok(exp.disabled && !imp.disabled)
  }
  const local = group('Café', old)
  failWrite = true
  await select(backup([group('No save', fresh)]))
  assert.equal(status.textContent, T.favorites_error)
  assert.equal(writes, 0)
  assert.deepEqual(await snapshot(), { paths: [old, loose], groups: [] })
  failWrite = false
  await select(backup([local]))
  assert.ok(!exp.disabled && !imp.disabled)
  assert.equal(hint.textContent, T.favorites_group_transfer_hint)
  // The loose pin is present in the list but must not leak into the backup.
  await click(exp)
  assert.equal(await downloads.at(-1).blob.text(), favoriteGroupExport([local]))
  const filter = get('file-list-filter')
  filter.value = 'no matches'
  filter.oninput()
  assert.ok(get('favorites-export-text').disabled && !exp.disabled)
  const input = backup([group(' Cafe\u0301 ', '/virtual/ignored'), group('Bad', '/x/../y'),
    group(' A <&> ', loose, old, fresh, fresh), group('A <&>', '/virtual/ignored'), group('Empty')])
  imp.focus()
  const importing = select(input)
  assert.equal(document.activeElement, get('favorites-group'))
  assert.ok(imp.disabled && exp.disabled)
  assert.equal(status.textContent, T.favorites_group_importing)
  await select(backup([group('Concurrent')]))
  await importing
  assert.equal(status.textContent, T.favorites_group_import_result(2, 2, 1, 2, 2, 0))
  assert.ok(get('favorites-group').innerHTML.includes('A &lt;&amp;&gt;'))
  assert.equal(filter.value, 'no matches')
  const groups = [local, group('A <&>', loose, fresh), group('Empty')]
  const saved = { paths: [old, loose, fresh], groups }
  assert.deepEqual(await snapshot(), saved)
  assert.deepEqual([...ui.state.favorites], saved.paths)
  assert.deepEqual(ui.state.favoriteGroups, groups)
  await select(input)
  assert.equal(status.textContent, T.favorites_group_import_result(0, 4, 1, 0, 0, 0))
  assert.equal(writes, 2)
  failDownload = true
  await click(exp)
  assert.equal(status.textContent, T.favorites_group_export_failed)
  failDownload = false
  await click(exp)
  const { name, blob } = downloads.at(-1)
  assert.equal(name, 'lumen-favorite-groups.json')
  assert.equal(blob.type, 'application/json;charset=utf-8')
  assert.equal(await blob.text(), favoriteGroupExport(groups))
  assert.equal(status.textContent, T.favorites_group_exported(3))
  assert.equal(writes, 2)
  dialog.close()

  // Restore the actual download into an empty store, then reopen.
  storage.set(key, '[]')
  const target = await open()
  await target.select(blob)
  assert.deepEqual(await snapshot(), saved)
  assert.equal(target.status.textContent, T.favorites_group_import_result(3, 0, 0, 3, 0, 0))
  target.close()
  const reopened = await open()
  assert.deepEqual(ui.state.favoriteGroups, groups)
  assert.ok(!reopened.exp.disabled)
  reopened.close()
}

// A full list still permits an existing ungrouped pin to join. Count each
// distinct overflow path once, with repeated occurrences counted as skipped.
const full = Array.from({ length: FAVORITES_LIMIT }, (_, i) => '/virtual/full/' + i)
storage.set(key, JSON.stringify(full))
const capped = await open()
await capped.select(backup([group('At capacity', fresh, full[0], fresh, old)]))
assert.deepEqual(await snapshot(), { paths: full, groups: [group('At capacity', full[0])] })
assert.equal(capped.status.textContent, T.favorites_group_import_result(1, 0, 0, 1, 1, 2))
capped.close()

// A malformed backup leaves undo available. An import that actually changes
// groups retires the old snapshot, even with no newly pinned paths.
storage.set(key, JSON.stringify([old]))
const undoDialog = await open()
const clear = undoDialog.get('recent-files-clear'), undo = undoDialog.get('favorites-undo')
await click(clear)
await click(clear)
assert.ok(!undo.hidden)
await undoDialog.select(file('{'))
assert.ok(!undo.hidden)
await undoDialog.select(backup([group('Empty')]))
assert.ok(undo.hidden && !undoDialog.exp.disabled)
undoDialog.exp.focus()
storage.set(key, '[]')
await ui.refreshFavorites()
assert.ok(undoDialog.exp.disabled)
assert.equal(document.activeElement, undoDialog.get('favorites-group'))
undoDialog.close()

// A slow TXT picker must not overwrite the newer group import feedback.
// If the post-write read fails, the successfully written snapshot still wins.
const mixed = await open()
click(mixed.get('favorites-import-toggle'))
const txt = mixed.get('favorites-import-file'), text = mixed.get('favorites-import-text')
const late = Promise.withResolvers()
txt.files = [{ arrayBuffer: () => late.promise }]
const loading = txt.onchange()
const beforeSave = writes
api.favorites = async options => {
  if (writes > beforeSave) throw new Error('synthetic refresh failure')
  return favorites(options)
}
try { await mixed.select(backup([group('Restored', fresh)])) }
finally { api.favorites = favorites }
late.resolve(await file(old).arrayBuffer())
await loading
assert.equal(text.value, '')
assert.equal(text.readOnly, false)
assert.equal(mixed.get('favorites-import-apply').disabled, false)
assert.equal(mixed.status.textContent, T.favorites_group_import_result(1, 0, 0, 1, 0, 0))
assert.deepEqual([...ui.state.favorites], [fresh])
assert.deepEqual(ui.state.favoriteGroups, [group('Restored', fresh)])
assert.deepEqual(await snapshot(), { paths: [fresh], groups: [group('Restored', fresh)] })
mixed.close()

const initial = { paths: [old, loose], groups: [group('Local', old)] }
const removedGroup = { paths: initial.paths, groups: [] }
const removedPin = { paths: [old], groups: initial.groups }
const put = value => storage.set(key, JSON.stringify(value))
const effects = () => ({ writes, events, downloads: downloads.length })
async function assertConflict(dialog, expected, before, message = T.favorites_changed) {
  assert.deepEqual(effects(), before)
  assert.equal(dialog.status.textContent, message)
  assert.deepEqual(await snapshot(), expected)
  assert.deepEqual([...ui.state.favorites], expected.paths)
  assert.deepEqual(ui.state.favoriteGroups, expected.groups)
  assert.equal(dialog.exp.disabled, !expected.groups.length)
  assert.equal(dialog.imp.disabled, false)
}

// Hold one snapshot read. Subsequent reads use the real preview bridge,
// even if they finish before this older response arrives.
async function holdSnapshot(start) {
  const started = Promise.withResolvers(), slow = Promise.withResolvers()
  api.favorites = () => { started.resolve(); return slow.promise }
  try {
    const pending = start()
    await started.promise
    return async value => {
      if (value instanceof Error) slow.reject(value)
      else slow.resolve(value)
      await pending
    }
  } finally { api.favorites = favorites }
}

// A chooser result is single-use, even if an old change or cancel arrives
// after a new operation. Observe reads independently of storage effects.
for (const reason of ['cancel', 'empty', 'consumed', 'export', 'import', 'refresh']) {
  put(initial)
  const dialog = await open()
  await click(dialog.exp)
  const late = dialog.choose()
  let retry
  if (reason === 'cancel') late.cancel()
  if (reason === 'empty') await late(null)
  if (reason === 'consumed') await late(backup(initial.groups))
  if (reason === 'export') await click(dialog.exp)
  if (reason === 'import') retry = dialog.choose()
  if (reason === 'refresh') {
    await ui.refreshFavorites()
    assert.equal(dialog.status.textContent, T.favorites_group_transfer_changed)
    retry = dialog.choose()
  }
  const before = effects(), message = dialog.status.textContent
  let reads = 0
  const incoming = backup([group('New', fresh)])
  await late({ arrayBuffer() { reads++; return incoming.arrayBuffer() } })
  late.cancel()
  assert.equal(reads, 0, reason + ': stale file read')
  assert.deepEqual(effects(), before, reason)
  assert.deepEqual(await snapshot(), initial)
  assert.equal(dialog.status.textContent, message)
  assert.ok(!dialog.exp.disabled && !dialog.imp.disabled)
  await (retry ?? dialog.choose())(incoming)
  assert.equal(dialog.status.textContent, T.favorites_group_import_result(1, 0, 0, 1, 0, 0))
  assert.deepEqual(effects(), { ...before, writes: before.writes + 1, events: before.events + 1 })
  assert.deepEqual(await snapshot(), { paths: [...initial.paths, fresh], groups: [...initial.groups, group('New', fresh)] })
  dialog.close()
}

// Hold the retry too. Neither completion path of the abandoned operation
// can take the controls or feedback away from the new owner.
for (const stage of ['file', 'snapshot', 'import-snapshot']) {
  for (const fail of [false, true]) {
    put(initial)
    const dialog = await open()
    const before = effects()
    const incoming = backup([group('Old request', fresh)])
    let finish
    if (stage === 'file') {
      const slow = Promise.withResolvers()
      const pending = dialog.select({ arrayBuffer: () => slow.promise })
      finish = async () => {
        if (fail) slow.reject(new Error('obsolete file'))
        else slow.resolve(await incoming.arrayBuffer())
        await pending
      }
    } else {
      const end = await holdSnapshot(() => stage === 'snapshot' ? click(dialog.exp) : dialog.select(incoming))
      finish = () => end(fail ? new Error('obsolete snapshot') : initial)
    }
    assert.ok(dialog.imp.disabled && dialog.exp.disabled)
    const refresh = await holdSnapshot(() => ui.refreshFavorites())
    assert.ok(!dialog.imp.disabled && !dialog.exp.disabled, stage + ': release on refresh start')
    assert.equal(dialog.status.textContent, T.favorites_group_transfer_changed)
    await refresh(initial)
    await assertConflict(dialog, initial, before, T.favorites_group_transfer_changed)
    const retry = await holdSnapshot(() => dialog.select(backup([group('Retry', fresh)])))
    await finish()
    assert.deepEqual(effects(), before)
    assert.ok(dialog.imp.disabled && dialog.exp.disabled, stage + ': retry still busy')
    assert.equal(dialog.status.textContent, T.favorites_group_importing)
    await retry(initial)
    assert.ok(!dialog.imp.disabled && !dialog.exp.disabled)
    assert.equal(dialog.status.textContent, T.favorites_group_import_result(1, 0, 0, 1, 0, 0))
    assert.deepEqual(effects(), { ...before, writes: before.writes + 1, events: before.events + 1 })
    assert.deepEqual(await snapshot(), { paths: [...initial.paths, fresh], groups: [...initial.groups, group('Retry', fresh)] })
    dialog.close()
  }
}

// Identical contents do not mean this is still the view the user acted on.
// The same guard must cover downloads, merges and duplicate-only results.
for (const locale of Object.keys(translations)) {
  setLanguage(locale)
  put(initial)
  const dialog = await open()
  const before = effects()
  const incoming = backup([group('New', fresh)])
  for (const start of [() => click(dialog.exp), () => dialog.select(incoming), () => dialog.select(backup(initial.groups))]) {
    const finish = await holdSnapshot(start)
    await ui.refreshFavorites()
    await finish(initial)
    await assertConflict(dialog, initial, before, T.favorites_group_transfer_changed)
  }
  // Retry against the refreshed list. A superseded response that is never
  // applied must not invalidate the new export.
  const obsolete = await holdSnapshot(() => ui.refreshFavorites())
  await ui.refreshFavorites()
  const retry = await holdSnapshot(() => click(dialog.exp))
  await obsolete(removedGroup)
  await retry(initial)
  assert.equal(downloads.length, before.downloads + 1)
  assert.equal(await downloads.at(-1).blob.text(), favoriteGroupExport(initial.groups))
  assert.equal(dialog.status.textContent, T.favorites_group_exported(1))
  await dialog.select(incoming)
  assert.equal(dialog.status.textContent, T.favorites_group_import_result(1, 0, 0, 1, 0, 0))
  assert.deepEqual(await snapshot(), { paths: [...initial.paths, fresh], groups: [...initial.groups, group('New', fresh)] })
  dialog.close()
}

// A refresh can start during the transfer or start earlier and apply its
// result during the transfer. Neither boundary requires different contents.
for (const refreshFirst of [true, false]) {
  put(initial)
  const dialog = await open()
  const before = effects()
  const refresh = () => holdSnapshot(() => ui.refreshFavorites())
  const transfer = () => holdSnapshot(() => click(dialog.exp))
  const first = await (refreshFirst ? refresh() : transfer())
  const second = await (refreshFirst ? transfer() : refresh())
  await first(initial)
  await second(initial)
  await assertConflict(dialog, initial, before, T.favorites_group_transfer_changed)
  dialog.close()
}

// A failed, superseded read must not replace the conflict with an I/O error.
put(initial)
const staleDialog = await open()
const beforeStale = effects()
const endRead = await holdSnapshot(() => staleDialog.select(backup([group('New', fresh)])))
await ui.refreshFavorites()
await endRead(new Error('obsolete read failure'))
await assertConflict(staleDialog, initial, beforeStale, T.favorites_group_transfer_changed)
staleDialog.close()

// A missed notification can leave a deleted group looking like a duplicate.
// Even a change to just the ungrouped paths invalidates a transfer.
for (const other of [removedGroup, removedPin]) {
  for (const action of ['export', 'duplicate']) {
    put(initial)
    const dialog = await open()
    const before = effects()
    put(other)
    if (action === 'export') {
      dialog.exp.focus()
      await click(dialog.exp)
      if (dialog.exp.disabled) assert.equal(document.activeElement, dialog.get('favorites-group'))
    } else await dialog.select(backup(initial.groups))
    await assertConflict(dialog, other, before)
    if (action === 'duplicate' && other === removedGroup) {
      // Only a deliberate retry against the refreshed list can restore it.
      await dialog.select(backup(initial.groups))
      assert.equal(dialog.status.textContent, T.favorites_group_import_result(1, 0, 0, 1, 0, 0))
      assert.deepEqual(await snapshot(), initial)
    }
    dialog.close()
  }
}

// Delete during the chooser or a slow file read. Restoring the original
// group before the file arrives must not make the old import valid again.
for (const other of [removedGroup, removedPin, initial]) {
  for (const stage of ['picker', 'file']) {
    put(initial)
    const dialog = await open()
    const before = effects()
    const finish = dialog.choose()
    const slow = Promise.withResolvers()
    const input = backup([...initial.groups, group('New', loose)])
    const reading = stage === 'file' && finish({ arrayBuffer: () => slow.promise })
    if (other === initial) {
      put(removedGroup)
      await ui.refreshFavorites()
    }
    put(other)
    await ui.refreshFavorites()
    if (reading) {
      assert.equal(dialog.imp.disabled, false)
      assert.equal(dialog.exp.disabled, !other.groups.length)
      slow.resolve(await input.arrayBuffer())
      await reading
    } else await finish(input)
    await assertConflict(dialog, other, before, other === initial ? T.favorites_group_transfer_changed : T.favorites_changed)
    dialog.close()
  }
}

// A successful export and an all-duplicate import require only read access.
// Neither may use a conditional write as a substitute for reading a snapshot.
put(initial)
const readOnly = await open()
const replaceGroups = api.replaceFavoritesIfUnchanged
const beforeRead = effects()
let attempts = 0
api.replaceFavoritesIfUnchanged = async () => { attempts++; throw new Error('read only') }
try {
  await click(readOnly.exp)
  assert.equal(await downloads.at(-1).blob.text(), favoriteGroupExport(initial.groups))
  await readOnly.select(backup(initial.groups))
  assert.equal(readOnly.status.textContent, T.favorites_group_import_result(0, 1, 0, 0, 0, 0))
  api.favorites = async () => { throw new Error('synthetic read failure') }
  await click(readOnly.exp)
  assert.equal(readOnly.status.textContent, T.favorites_error)
  await readOnly.select(backup([group('New', fresh)]))
  assert.equal(readOnly.status.textContent, T.favorites_error)
  assert.deepEqual(effects(), { ...beforeRead, downloads: beforeRead.downloads + 1 })
  assert.equal(attempts, 0)
  assert.ok(!readOnly.exp.disabled && !readOnly.imp.disabled)
} finally {
  api.replaceFavoritesIfUnchanged = replaceGroups
  api.favorites = favorites
  readOnly.close()
}

// A late response can still match the old view after a newer refresh. Closing
// and reopening also invalidates the request without stealing the new focus.
for (const action of ['refresh', 'close-export', 'close-import']) {
  put(initial)
  const dialog = await open()
  const before = effects()
  const slow = Promise.withResolvers()
  let reads = 0, transfer
  api.favorites = () => { reads++; return slow.promise }
  try {
    dialog.exp.focus()
    transfer = action === 'close-import' ? dialog.select(backup([group('Later', fresh)])) : click(dialog.exp)
    await wait(0)
    assert.ok(dialog.imp.disabled && dialog.exp.disabled)
    assert.equal(document.activeElement, dialog.get('favorites-group'))
    await click(dialog.exp)
    assert.equal(reads, 1)
  } finally { api.favorites = favorites }
  let current = dialog
  if (action === 'refresh') {
    put(removedGroup)
    await ui.refreshFavorites()
  } else {
    // Reopen with identical data so the close guard alone prevents the action.
    dialog.close()
    current = await open()
  }
  const filter = current.get('file-list-filter')
  filter.focus()
  const message = current.status.textContent
  slow.resolve(initial)
  await transfer
  assert.deepEqual(effects(), before)
  assert.equal(document.activeElement, filter)
  if (action === 'refresh') await assertConflict(current, removedGroup, before)
  else assert.equal(current.status.textContent, message)
  current.close()
}

// A change between validation and persistence must preserve the other writer.
for (const other of [{ paths: [old], groups: [group('New', old)] }, { paths: [old, loose], groups: [] }]) {
  storage.set(key, JSON.stringify([old]))
  const dialog = await open()
  const replace = api.replaceFavoritesIfUnchanged
  api.replaceFavoritesIfUnchanged = (...args) => {
    storage.set(key, JSON.stringify(other))
    return replace(...args)
  }
  try { await dialog.select(backup([group('New', fresh)])) }
  finally { api.replaceFavoritesIfUnchanged = replace }
  assert.equal(dialog.status.textContent, T.favorites_changed)
  assert.deepEqual(await snapshot(), other)
  assert.deepEqual(ui.state.favoriteGroups, other.groups)
  assert.deepEqual([...ui.state.favorites], other.paths)
  dialog.close()
}

// Close during a slow read. It must not save into a reopened dialog.
storage.set(key, '[]')
const closed = await open()
const pending = Promise.withResolvers()
const read = closed.select({ arrayBuffer: () => pending.promise })
closed.close()
const active = await open()
pending.resolve(await backup([group('Too late', fresh)]).arrayBuffer())
await read
assert.deepEqual(await snapshot(), { paths: [], groups: [] })
assert.ok(active.exp.disabled && !active.imp.disabled)
await active.select(backup([group('Empty')]))
assert.ok(!active.exp.disabled)
assert.deepEqual(await snapshot(), { paths: [], groups: [group('Empty')] })
active.close()

// Simulate a previous lock holder committing while each writer is queued.
// Reads outside the shared lock would see the wrong pins or group assignments.
const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
const setLocks = value => Object.defineProperty(navigator, 'locks', { value, configurable: true })
const setItem = localStorage.setItem
const winner = { paths: [loose], groups: [group('Winner', loose)] }
const replace = () => api.replaceFavoritesIfUnchanged(initial.paths, initial.paths,
  { expected: initial.groups, next: [] })
try {
  const locks = []
  setLocks({
    async request(name, run) {
      locks.push(name)
      put(winner)
      return run()
    },
  })
  put(initial)
  const beforeLock = effects()
  await assert.rejects(replace(), /favorites_changed/)
  assert.deepEqual(await snapshot(), winner)
  put(initial)
  await assert.rejects(api.clearFavorites(initial.groups), /favorites_changed/)
  assert.deepEqual(effects(), beforeLock)
  put(initial)
  await api.setFavorite(fresh, true)
  assert.deepEqual(await snapshot(), { ...winner, paths: [fresh, loose] })
  put(initial)
  assert.equal((await api.importFavorites([loose, fresh])).added, 1)
  assert.deepEqual(await snapshot(), { ...winner, paths: [loose, fresh] })
  put(initial)
  assert.deepEqual(await api.clearFavorites(), winner.paths)
  assert.deepEqual(await snapshot(), { paths: [], groups: [group('Winner')] })
  assert.deepEqual(locks, Array(5).fill(key))

  // Without Web Locks another tab can replace the value immediately after
  // setItem. Never undo its edit, publish a local success or report additions.
  setLocks(undefined)
  let overwrite = winner
  localStorage.setItem = (name, value) => {
    setItem(name, value)
    put(overwrite)
  }
  for (const edit of [replace, () => api.setFavorite(fresh, true),
    () => api.importFavorites([fresh]), () => api.clearFavorites()]) {
    put(initial)
    const before = effects()
    await assert.rejects(edit(), /favorites_changed/)
    assert.deepEqual(effects(), { ...before, writes: before.writes + 1 })
    assert.deepEqual(await snapshot(), winner)
  }
  put(initial)
  const lost = await open()
  const before = effects()
  // A paths-only verification would miss this lost membership change.
  overwrite = { paths: initial.paths, groups: [group('Winner', loose)] }
  await lost.select(backup([group('Lost', loose)]))
  await assertConflict(lost, overwrite, { ...before, writes: before.writes + 1 })
  lost.close()
} finally {
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks)
  else delete navigator.locks
  localStorage.setItem = setItem
}

// Once a merge reaches the bridge, its own change event and the post-save
// refresh must not turn a successful write into a cancellation.
put(initial)
const notified = await open()
const beforeNotify = effects()
let ownRefresh
await api.on('app://favorites', () => { ownRefresh = ui.refreshFavorites() })
const saving = Promise.withResolvers(), release = Promise.withResolvers()
api.replaceFavoritesIfUnchanged = async (...args) => {
  saving.resolve()
  await release.promise
  return replaceGroups(...args)
}
try {
  const pending = notified.select(backup([group('New', fresh)]))
  await saving.promise
  await ui.refreshFavorites()
  assert.ok(notified.imp.disabled && notified.exp.disabled, 'refresh cannot unlock a pending save')
  assert.equal(notified.status.textContent, T.favorites_group_importing)
  assert.deepEqual(effects(), beforeNotify)
  release.resolve()
  await pending
} finally { api.replaceFavoritesIfUnchanged = replaceGroups }
assert.ok(ownRefresh)
await ownRefresh
assert.ok(!notified.imp.disabled && !notified.exp.disabled)
assert.deepEqual(effects(), { ...beforeNotify, writes: beforeNotify.writes + 1, events: beforeNotify.events + 1 })
assert.equal(notified.status.textContent, T.favorites_group_import_result(1, 0, 0, 1, 0, 0))
assert.deepEqual(ui.state.favoriteGroups, [...initial.groups, group('New', fresh)])
notified.close()
console.log('Favorite group UI OK — 3 locales, read-only transfers, counts, focus, single-use pickers, stale reads, immediate retry, close, Web Locks and lost writes')
