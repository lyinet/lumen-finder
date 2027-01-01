// Exercise the real Quick Search panel against in-memory results and IPC.
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { translations } from '../app/ui/i18n.js'
import { esc } from '../app/ui/common.js'
import { el, q, menu, list, files, mock, requests, emit, key, cmd, row, check } from './quick-fixture.mjs'

const bar = el('qtypes')
const types = ['all', 'folder', 'document', 'image', 'media', 'code', 'other']
const button = type => bar.children[types.indexOf(type)]
const click = type => bar.listeners.click({ target: button(type) })
const file = (name, attrs = {}) => ({
  ...files[0], kind: 'document', name, path: '/Fixture/' + name, ...attrs,
})
const batch = [
  file('Album.JPG', { is_dir: true, ext: 'jpg' }),
  file('report.PDF'), file('song.m4a'), file('photo', { ext: '.HeIC' }),
  file('bundle.zip'), file('Dockerfile'), file('clip.MOV'), file('sheet.xlsx'),
]
const counts = [8, 1, 2, 1, 2, 1, 1], zeros = types.map(() => 0)
const hide = ['quick_hide', undefined]
const opened = Array.from({ length: 10 }, (_, i) => file(`opened-${i}.pdf`, {
  path: `/Fixture/opened-${i}.pdf`, mtime: 100 - i,
}))
const names = rows => rows.map(f => f.name)
function assertTypes(active, expected, t = translations.en) {
  assert.equal(bar.hidden, false)
  assert.equal(bar.getAttribute('aria-label'), t.quick_type_filter)
  assert.deepEqual(bar.children.map(b => b.dataset.type), types)
  assert.deepEqual([...bar.html.matchAll(/<small>(\d+)<\/small>/g)].map(m => Number(m[1])), expected)
  assert.equal(expected[0], expected.slice(1).reduce((a, b) => a + b))
  for (const [i, type] of types.entries()) {
    const b = button(type)
    assert.equal(b.getAttribute('aria-pressed'), String(type === active))
    assert.equal(b.getAttribute('tabindex'), type === active ? '0' : '-1')
    assert.equal(b.getAttribute('aria-controls'), 'ql')
    assert.equal(b.getAttribute('aria-keyshortcuts'), 'Meta+' + (i + 1))
    assert.ok(bar.html.includes('>' + esc(t.quick_types[type]) + ' <small>' + expected[i] + '</small>'))
  }
}
function assertRows(rows) {
  assert.deepEqual([...list.html.matchAll(/class="qn">([^<]+)<\/div>/g)].map(m => m[1]), names(rows))
  assert.equal(q.getAttribute('aria-activedescendant'), rows.length ? row(0).id : null)
  assert.equal(el('qfoot').hidden, !rows.length)
  if (rows.length) assert.equal(row(0).getAttribute('aria-selected'), 'true')
}
async function query(value, hits) {
  mock.hits = hits
  if (!value.trim()) mock.opened = hits
  emit('app://query', value)
  await settle()
}

assert.equal(document.documentElement.lang, 'en')
assert.deepEqual(requests.at(-1), ['recently_opened', { limit: 8 }])
assertTypes('all', [3, 0, 3, 0, 0, 0, 0])
await query('', opened)
assert.deepEqual(requests.at(-1), ['recently_opened', { limit: 8 }])
assertRows(opened.slice(0, 8))
assert.ok(!list.html.includes(opened[8].name), 'empty Quick Search must cap recent files at eight')
assert.ok(list.html.includes(translations.en.quick_recent))
list.listeners.click({ target: row(2) })
await check(['open_path', opened[2].path], hide)
mock.total = 91
await query('  lookup  ', batch)
assert.deepEqual(requests.at(-1), ['search', { req: { query: 'lookup', kinds: [], limit: 8, sort: 'relevance', offset: 0 } }])
const originalRequests = requests.length
const groups = [batch, [batch[0]], [batch[1], batch[7]], [batch[3]], [batch[2], batch[6]], [batch[5]], [batch[4]]]
for (const [i, type] of types.entries()) {
  click(type)
  assertTypes(type, counts)
  assertRows(groups[i])
  assert.ok(el('qfoot').html.includes(translations.en.quick_all('91')))
  assert.equal(document.activeElement, q)
}
for (const [i, type] of types.entries()) {
  assert.ok(cmd(String(i + 1)))
  assertTypes(type, counts)
  assertRows(groups[i])
}
for (const extra of [{}, { ctrlKey: true }, { metaKey: true, altKey: true }, { metaKey: true, shiftKey: true },
  { metaKey: true, ctrlKey: true }, { metaKey: true, isComposing: true }]) assert.equal(key('2', extra), false)
assert.equal(cmd('8'), false)
assert.ok(key('2', { metaKey: true, repeat: true }))
assertTypes('other', counts)
cmd('k')
assert.equal(cmd('2'), false)
assert.ok(!menu.hidden)
key('Escape')
assertTypes('other', counts)

// Arrow keys stay in the type group across redraws. Native button activation
// must not open or preview a file. The main window receives the full query.
button('other').focus()
for (const [k, type] of [['ArrowRight', 'all'], ['ArrowLeft', 'other'], ['Home', 'all'], ['End', 'other'], ['ArrowLeft', 'code']]) {
  assert.ok(key(k))
  assert.equal(document.activeElement, button(type))
  assertTypes(type, counts)
}
assert.equal(key('Enter'), false)
assert.equal(key(' '), false)
assert.ok(cmd('o'), 'Show in main must work after navigating the type buttons')
await check(['show_in_main', 'lookup'])
assert.equal(requests.length, originalRequests)
assert.equal(q.value, '  lookup  ')

// With all eight rows and a preview error, a capped native window may have
// less space than the Actions menu needs. Its focused buttons must be visible.
cmd('1')
mock.failure = 'preview_unavailable'
cmd('y')
await check(['quick_look', batch[0].path])
mock.failure = null
assert.ok(!el('qerror').hidden)
const panel = el('qp')
Object.assign(panel, { clientHeight: 638, scrollHeight: 666, scrollTop: 0 })
cmd('k')
assert.equal(document.activeElement, menu.children[0])
assert.equal(panel.scrollTop + panel.clientHeight, panel.scrollHeight)
key('Escape')
panel.scrollHeight = panel.clientHeight
cmd('6')
assert.ok(el('qerror').hidden)
button('code').focus()

// Counts change with each batch, including extensionless names, directory
// flags and the fallback group. No result in a type is different from no hits.
mock.total = undefined
const other = [file('art.psd'), file('unknown'), file('archive.tar.gz')]
const more = [file('a.md', { isDir: true }), ...other, file('dir.pdf', { kind: 'directory' }), file('lib.RS')]
await query('more', more)
assertTypes('code', [6, 2, 0, 0, 0, 1, 3])
assertRows([more[5]])
assert.equal(document.activeElement, button('code'))
click('other')
assertRows(other)
click('image')
const beforeEmpty = requests.length
assert.ok(cmd('o'))
await check(['show_in_main', 'more'])
for (const [lang, t] of Object.entries(translations)) {
  emit('app://language', lang)
  assertTypes('image', [6, 2, 0, 0, 0, 1, 3], t)
  assertRows([])
  assert.ok(list.html.includes(esc(t.quick_type_empty(t.quick_types.image))))
  assert.ok(list.html.includes(t.quick_type_reset))
  const reset = el('quick-empty-action')
  reset.focus()
  emit('tasks://changed', { scan: { status: 'running' } })
  assert.equal(document.activeElement, reset)
  assert.equal(el('quick-empty-action'), reset)
  reset.onclick()
  assertTypes('all', [6, 2, 0, 0, 0, 1, 3], t)
  assertRows(more)
  assert.equal(document.activeElement, q)
  assert.equal(q.value, 'more')
  cmd('4')
}
assert.equal(requests.length, beforeEmpty)
emit('tasks://changed', {})
emit('app://language', 'en')
await query('miss', [])
assertTypes('image', zeros)
assert.ok(list.html.includes(translations.en.no_results))
assert.ok(!list.html.includes(translations.en.quick_type_reset))
for (const [lang, t] of Object.entries(translations)) {
  await query('', [])
  emit('app://language', lang)
  assertTypes('image', zeros, t)
  assert.ok(list.html.includes(t.quick_recent_empty))
}
emit('app://language', 'en')
await query('', batch.slice(0, 6))
assertTypes('image', [6, 1, 1, 1, 1, 1, 1])
assertRows([batch[3]])
assert.equal(el('qall'), undefined)
assert.equal(cmd('o'), false)

// An in-flight search is allowed to update counts, never the user's choice.
const slow = mock.pendingSearch = Promise.withResolvers()
emit('app://query', 'slow')
cmd('5')
key('Enter')
cmd('c')
await check()
mock.pendingSearch = null
await query('fast', batch)
assertTypes('media', counts)
assertRows(groups[4])
slow.resolve({ hits: other, total: 3, took_us: 1000 })
await settle()
assertTypes('media', counts)
assertRows(groups[4])
key('ArrowDown')
cmd('c')
await check(['copy', batch[6].path])
click('document')
cmd('y')
await check(['quick_look', batch[1].path])

// Failure clears counts and action targets. Changing the filter or receiving
// task progress must leave Retry usable, including after a language change.
const failed = mock.pendingSearch = Promise.withResolvers()
emit('app://query', 'retry')
failed.reject('synthetic error')
await settle()
mock.pendingSearch = null
click('media')
emit('app://language', 'zh-TW')
emit('tasks://changed', { scan: { status: 'running' } })
assertTypes('media', zeros, translations['zh-TW'])
assertRows([])
assert.ok(list.html.includes(translations['zh-TW'].search_error_title))
await el('quick-retry').onclick()
assertTypes('media', counts, translations['zh-TW'])
assertRows(groups[4])
emit('app://activity', 'cleared')
await check()
console.log('Quick Search types OK — seven filters, counts, shortcuts, focus, no extra searches, three locales, current rows, stale responses and retry')
