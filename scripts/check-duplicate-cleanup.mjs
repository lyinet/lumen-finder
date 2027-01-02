// Real sidebar handlers and operation dialogs. All files live on the preview disk.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { LANG, setLanguage, T } from '../app/ui/i18n.js'
import { bytes, esc } from '../app/ui/common.js'
import { keeperPath } from '../app/ui/result-duplicates.js'
import { mockTransfers } from '../app/ui/file-transfer.js'

assert.equal(LANG, 'en')
globalThis.window = {}
globalThis.location = { hash: '' }
globalThis.addEventListener = () => {}
const store = new Map()
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }
const { api } = await import('../app/ui/bridge.js')
const { duplicatePlan } = await import('../app/ui/duplicate-cleanup.js')
const fixture = await import('./file-list-fixture.mjs')
const { ui, element } = fixture

const members = [
  { path: '/Archive-old/a', size: 7, mtime: 11 },
  { path: '/Archive/x/b', size: 7, mtime: 20 },
  { path: '/Archive/x/a', size: 7, mtime: 20 },
]
assert.equal(keeperPath(members, 'newest'), members[2].path)
assert.equal(keeperPath(members, 'oldest'), members[0].path)
assert.equal(keeperPath(members, 'largest'), members[0].path)
assert.equal(keeperPath([...members, { ...members[1], size: 9 }], 'largest'), members[1].path)
assert.equal(keeperPath(members, 'folder', '/Archive/'), members[2].path)
assert.equal(keeperPath(members, 'folder', '/Missing'), members[0].path)
const groups = [{ size: 7, files: members }]
const choices = [{ group: 0, keep: 1 }]
const plan = duplicatePlan(groups, choices)
choices[0].keep = 2
assert.equal(plan.choices[0].keep, 1)
assert.deepEqual(plan.sections[0].targets, [members[0].path, members[2].path])
assert.equal(plan.size, 14)
for (const invalid of [[], [{ group: 0, keep: 3 }], [...choices, ...choices], [{ group: 9, keep: 0 }]]) {
  assert.equal(duplicatePlan(groups, invalid), null)
}
assert.equal(duplicatePlan([{ ...groups[0], done: true }], choices), null)
assert.equal(duplicatePlan([{ ...groups[0], size: 9 }], choices), null)

// Stand in for DOM layout and class toggles, leaving the real click handlers in place.
const page = element()
document.querySelector = selector => selector === '#view' ? page : null
let scan, header, cards, notice, refreshed, calls = 0
const nativeScan = api.duplicates, trash = api.trashDuplicates
api.duplicates = () => (refreshed = nativeScan().then(data => (scan = data)))
api.trashDuplicates = (...args) => { calls++; return trash(...args) }
function toggleable() {
  const node = element()
  node.classList.toggle = (k, on) => on ? node.classList.add(k) : node.classList.remove(k)
  return node
}
page.append = node => {
  if (node.html.includes('dupe-log')) header = node
  if (node.html.includes('dupe-notice')) notice = node
  if (!node.html.includes('dupe-stop')) return
  node.querySelectorAll = selector => {
    assert.equal(selector, '.dupe')
    cards = scan.groups.map((group, i) => {
      const card = node.querySelector(`.dupe[data-g="${i}"]`)
      card.dataset.g = String(i)
      const rows = group.files.map(toggleable)
      const buttons = group.files.map((_, j) => Object.assign(toggleable(), { dataset: { keep: j } }))
      const head = card.querySelector('.dupe-head')
      head.firstElementChild = element()
      head.after = issue => { card.issue = issue.textContent }
      card.querySelectorAll = what => what === '.row' ? rows : buttons
      return card
    })
    return cards
  }
}
const el = id => fixture.modal.querySelector('#' + id)
const click = id => el(id).onclick()
const all = () => header.querySelector('#dupe-total').querySelector('#dupe-all').onclick()
const openOne = i => cards[i].querySelector('[data-trash]').onclick()
const disk = async () => (await api.largest(10000)).map(f => f.path).sort()
const before = await disk()
const rule = value => {
  el('dc-rule').value = value
  el('dc-rule').onchange()
}
const preview = action => Array.from(el('dc-list').innerHTML.matchAll(
  new RegExp('data-action="' + action + '">\\s*<strong>[^<]*</strong><bdi>([^<]*)</bdi>', 'g')), m => m[1])
ui.state.view = 'dupes'
page.dataset.r = '1'
await ui.viewDupes(page)
for (const lang of ['en', 'zh', 'zh-TW']) {
  setLanguage(lang)
  const t = T.duplicate_cleanup, log = T.file_transfer
  const { groups } = scan
  const i = 1, card = cards[i]
  card.handlers.click({ target: { closest: () => card.querySelectorAll('[data-keep]')[1] }, stopPropagation() {} })
  openOne(i)
  assert.ok(fixture.modal.html.includes(t.title))
  click('dc-next')
  assert.deepEqual(preview('keep'), [esc(groups[i].files[1].path)])
  click('dc-close')
  assert.equal(fixture.modal, null)
  const count = (await api.transferLog()).length
  all()
  assert.ok(fixture.modal.html.includes(t.largest) && fixture.modal.html.includes(t.folder))
  rule('newest')
  click('dc-next')
  assert.deepEqual(preview('keep'), groups.map(g => esc(keeperPath(g.files, 'newest'))))
  assert.ok(el('dc-status').textContent.includes(t.warning))
  click('dc-back')
  rule('largest')
  click('dc-next')
  assert.deepEqual(preview('keep'), groups.map(g => esc(g.files[0].path)))
  click('dc-back')
  await click('dc-folder')
  const preferred = el('dc-path').textContent
  assert.ok(preferred)
  click('dc-next')
  assert.ok(preview('keep').every(p => p.startsWith(preferred + '/')))
  click('dc-back')
  el('dc-list').onchange({ target: { dataset: { index: '0' }, value: '0' } })
  click('dc-next')
  const moves = preview('trash'), keepers = preview('keep')
  assert.equal(keepers[0], groups[0].files[0].path)
  assert.equal(keepers.length, groups.length)
  assert.equal(moves.length, groups.reduce((n, g) => n + g.files.length - 1, 0))
  assert.ok(el('dc-status').textContent.includes(bytes(groups.reduce((n, g) => n + g.wasted, 0))))
  assert.deepEqual(await disk(), before)
  assert.equal((await api.transferLog()).length, count)
  const commit = el('dc-confirm').onclick
  const prev = calls
  await commit({ detail: 2 })
  assert.equal(calls, prev)
  const pending = commit()
  await commit()
  click('dc-close')
  await pending
  assert.equal(calls, prev + 1)
  assert.ok(el('xf-status').textContent.includes(log.duplicates))
  assert.equal(el('xf-target').textContent, log.trash)
  assert.ok(el('xf-list').innerHTML.includes(log.trashed))
  const history = await api.transferLog()
  assert.equal(history.length, count + 1)
  assert.deepEqual(history[0].rows.map(row => row.from), moves)
  assert.deepEqual(await disk(), before.filter(path => !moves.includes(path)))
  click('xf-close')
  header.querySelector('#dupe-log').onclick()
  await settle()
  assert.ok(el('xf-history').innerHTML.includes(log.duplicates))
  await click('xf-undo')
  assert.equal(el('xf-status').textContent, log.undoTrash)
  await click('xf-undo')
  assert.equal(el('xf-status').textContent, log.undone(moves.length, 0))
  assert.deepEqual(await disk(), before)
  const previous = refreshed
  click('xf-close')
  assert.notEqual(previous, refreshed)
  await refreshed
  await settle()
}

// A timeout after the OS move consumes the group. Reopen the log instead of replaying it.
api.trashDuplicates = async (...args) => { await trash(...args); throw 'lost reply' }
openOne(1)
click('dc-next')
const lost = preview('trash')
await click('dc-confirm')
assert.ok(cards[1].issue.includes(T.dupes_reason.unknown))
assert.equal(notice.hidden, false)
assert.deepEqual(await disk(), before.filter(p => !lost.includes(p)))
all()
click('dc-next')
assert.ok(preview('trash').every(p => !lost.includes(p)))
click('dc-close')
const entry = (await api.transferLog())[0]
await api.commitTransfer(entry.revision, true)
assert.deepEqual(await disk(), before)

// The review owns its snapshot, including the keeper. A changed keeper vetoes the whole group.
const files = members.map(({ path, mtime }, id) => ({ id, path, mtime, size: 1024 ** 2, name: path.split('/').pop() }))
const data = new Map(files.map(f => [f.path, 'same']))
const ops = mockTransfers(files, data, () => {}, () => {})
const check = ops.scanDuplicates()
check.groups[0].files[0].path = '/injected'
data.set(members[0].path, 'edit')
const blocked = ops.trashDuplicates(check.revision, [{ group: 0, keep: 0 }])
assert.equal(blocked.results[0].issue.reason, 'changed')
assert.equal(blocked.batch, null)
assert.equal(files.length, 3)
assert.deepEqual(await ops.transferLog(), [])
// The desktop bridge receives no paths or fingerprints from the wizard.
const commands = []
window.__TAURI__ = { core: { invoke: async (name, args) => commands.push([name, args]) }, event: {} }
const desktop = (await import('../app/ui/bridge.js?duplicate-cleanup')).api
await desktop.trashDuplicates(17, plan.choices)
await desktop.transferLog()
await desktop.commitTransfer(25, true)
assert.deepEqual(commands, [
  ['trash_duplicates', { revision: 17, choices: [{ group: 0, keep: 1 }] }],
  ['transfer_log', undefined], ['commit_transfer', { revision: 25, undo: true }],
])
console.log('Duplicate cleanup OK — sidebar, rules, preview, cancel, log, undo, lost reply, changed keeper, three locales and IPC')
